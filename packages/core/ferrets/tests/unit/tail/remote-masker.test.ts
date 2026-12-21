import { describe, expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import type { BusPayload, BusResult } from '@ferretry/kernel/contract/bus';
import {
  MASK_CUT_BYTES,
  MASK_CUT_REFUSED,
  MASK_REPROBE_MS,
  MASK_REQUEST_BYTES,
  MASKS_MISSING,
  type MaskTransport,
  createMaskSupply,
} from '../../../tail/lib/remote-masker.ts';

const SECRET = 'sk-live-0123456789abcdef';

/** A daemon that masks one secret, records every request, and can be made to fail or lie. */
function daemon() {
  const asked: { ferret: string; texts: string[] }[] = [];
  const state = { down: false, lie: undefined as BusPayload | undefined };
  const transport: MaskTransport = {
    ask: async (ferret, texts): Promise<BusResult<BusPayload>> => {
      asked.push({ ferret, texts });
      if (state.down) return { ok: false, error: { code: 'closed', sentence: 'closed' } };
      if (state.lie !== undefined) return { ok: true, value: state.lie };
      const masked = texts.map(text => text.replaceAll(SECRET, '[MASKED]'));
      return { ok: true, value: { masked, partial: masked.map(text => text.slice(0, Math.max(0, text.length - 11))) } };
    },
  };
  const time = fixedClock();
  return { asked, state, time, supply: createMaskSupply({ transport, clock: time }) };
}

describe('the Tail host masker', () => {
  test('masks from what the daemon answered for this ingest, per ferret, and never returns an unprepared text as it came', async () => {
    const { supply, asked } = daemon();
    const oak = supply.forFerret('oak');
    expect(await oak.prepare([`use ${SECRET}`, 'plain', 'plain', ''])).toBe(true);
    expect(oak.mask(`use ${SECRET}`)).toBe('use [MASKED]');
    expect(oak.mask('plain')).toBe('plain');
    expect(oak.mask('')).toBe('');
    expect(oak.maskPartial?.(`use ${SECRET}`, 0)).toBe('u');
    expect(oak.mask('never prepared')).toBe(MASKS_MISSING);
    expect(oak.maskPartial?.('never prepared', 0)).toBe('');
    // Duplicates and empty texts are not asked twice, and the request names whose secrets apply.
    expect(asked).toEqual([{ ferret: 'oak', texts: [`use ${SECRET}`, 'plain'] }]);
    expect(supply.forFerret('oak')).toBe(oak);
  });

  test('the next prepare replaces the last answers, so a secret added since can never be missed by an old answer', async () => {
    const { supply } = daemon();
    const oak = supply.forFerret('oak');
    await oak.prepare(['first']);
    await oak.prepare(['second']);
    expect(oak.mask('first')).toBe(MASKS_MISSING);
    expect(oak.mask('second')).toBe('second');
  });

  test('splits a batch into requests under the text and byte limits and gathers the answers', async () => {
    const { supply, asked } = daemon();
    const oak = supply.forFerret('oak');
    const many = Array.from({ length: 300 }, (_, index) => `text ${index}`);
    expect(await oak.prepare(many)).toBe(true);
    expect(asked.map(request => request.texts.length)).toEqual([256, 44]);
    expect(oak.mask('text 299')).toBe('text 299');
    asked.length = 0;
    const heavy = ['a'.repeat(MASK_REQUEST_BYTES / 2 - 4), 'b'.repeat(MASK_REQUEST_BYTES / 2 - 4), 'c']; // 2 fit as sent, the 3rd starts a request
    expect(await oak.prepare(heavy)).toBe(true);
    expect(asked.map(request => request.texts.length)).toEqual([2, 1]);
  });

  test('a text too large for one request is never sent whole: a prefix that fits is (more in the cut tests below)', async () => {
    const { supply, asked } = daemon();
    const oak = supply.forFerret('oak');
    expect(await oak.prepare(['x'.repeat(MASK_REQUEST_BYTES + 1)])).toBe(true);
    expect(asked).toHaveLength(1);
    expect(asked[0]?.texts[0]?.length).toBeLessThan(MASK_REQUEST_BYTES);
  });

  test('a batch is measured as it is SENT: many quotes are over the limit where their raw bytes are not', async () => {
    const { supply, asked } = daemon();
    const oak = supply.forFerret('oak');
    const quotes = '"'.repeat(MASK_REQUEST_BYTES / 2 + 10); // each quote is two bytes on the wire
    expect(await oak.prepare([quotes])).toBe(true);
    expect(oak.cutLength?.(quotes)).toBe(quotes.length);
    asked.length = 0;
    expect(await oak.prepare(['"'.repeat(MASK_REQUEST_BYTES / 4), '"'.repeat(MASK_REQUEST_BYTES / 4 - 1)])).toBe(true);
    expect(asked.map(request => request.texts.length)).toEqual([1, 1]);
  });

  test('a request the daemon calls too large is halved and asked again; one text that is too large alone is stored as a fixed sentence', async () => {
    const asked: number[] = [];
    let limit = 2;
    const transport: MaskTransport = {
      ask: async (_ferret, texts) => {
        asked.push(texts.length);
        if (texts.length > limit) return { ok: false, error: { code: 'too-large', sentence: 'too large' } };
        return { ok: true, value: { masked: texts, partial: texts } };
      },
    };
    const oak = createMaskSupply({ transport, clock: fixedClock() }).forFerret('oak');
    expect(await oak.prepare(['a', 'b', 'c', 'd', 'e'])).toBe(true);
    expect(asked).toEqual([5, 3, 2, 1, 2]);
    expect(oak.mask('e')).toBe('e');
    limit = 0;
    expect(await oak.prepare(['a'])).toBe(true); // nothing short enough is left: a fixed sentence, and the tail goes on
    expect(oak.mask('a')).toBe(MASK_CUT_REFUSED);
  });

  test('a daemon that does not answer, answers no or answers wrongly makes the masks unavailable', async () => {
    const { supply, state } = daemon();
    const oak = supply.forFerret('oak');
    expect(supply.ready()).toBe(false);
    expect(await oak.prepare(['a'])).toBe(true);
    expect(supply.ready()).toBe(true);
    state.down = true;
    expect(await oak.prepare(['a'])).toBe(false);
    expect(supply.ready()).toBe(false);
    expect(oak.mask('a')).toBe(MASKS_MISSING);
    state.down = false;
    for (const lie of [
      null,
      'x',
      { masked: ['a'] },
      { masked: [1], partial: ['a'] },
      { masked: [], partial: [] },
    ] as const) {
      state.lie = lie as BusPayload;
      expect(await oak.prepare(['a'])).toBe(false);
    }
    expect(supply.ready()).toBe(false);
  });

  test('tells a listener when the masks come back, once, until it cancels; the supply itself masks nothing', async () => {
    const { supply, state } = daemon();
    let heard = 0;
    const cancel = supply.onReady(() => (heard += 1));
    state.down = true;
    expect(await supply.probe()).toBe(false);
    state.down = false;
    expect(await supply.probe()).toBe(true);
    expect(await supply.probe()).toBe(true);
    expect(heard).toBe(1);
    cancel();
    state.down = true;
    await supply.probe();
    state.down = false;
    await supply.probe();
    expect(heard).toBe(1);
    expect(supply.mask('anything')).toBe(MASKS_MISSING);
    expect(supply.longest).toBeGreaterThan(0);
  });
});

describe('the masks are asked for again while they are unavailable', () => {
  const turns = async (): Promise<void> => {
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
  };

  test('after a failed ask it probes every 5 s until the daemon answers, then stops asking', async () => {
    const { supply, asked, state, time } = daemon();
    state.down = true;
    expect(await supply.probe()).toBe(false);
    expect(asked).toHaveLength(1);
    await time.advance(MASK_REPROBE_MS - 1);
    await turns();
    expect(asked).toHaveLength(1);
    await time.advance(1);
    await turns();
    expect(asked).toHaveLength(2);
    await time.advance(MASK_REPROBE_MS);
    await turns();
    expect(asked).toHaveLength(3);
    const heard: string[] = [];
    supply.onReady(() => heard.push('ready'));
    state.down = false;
    await time.advance(MASK_REPROBE_MS);
    await turns();
    expect(supply.ready()).toBe(true);
    expect(heard).toEqual(['ready']);
    const before = asked.length;
    await time.advance(MASK_REPROBE_MS * 4);
    await turns();
    expect(asked).toHaveLength(before);
  });

  test('a failed ask during an ingest is mended the same way, and a stopped supply asks no more', async () => {
    const { supply, asked, state, time } = daemon();
    const oak = supply.forFerret('oak');
    expect(await oak.prepare(['a'])).toBe(true);
    state.down = true;
    expect(await oak.prepare(['a'])).toBe(false);
    supply.stop();
    const before = asked.length;
    await time.advance(MASK_REPROBE_MS * 3);
    await turns();
    expect(asked).toHaveLength(before);
    expect(await oak.prepare(['a'])).toBe(false);
    await time.advance(MASK_REPROBE_MS * 3);
    await turns();
    expect(asked).toHaveLength(before + 1);
  });
});

describe('a text too large to mask whole never stops a tail (review of part 2)', () => {
  const big = (secretAt = -1): string => {
    const head = 'a'.repeat(secretAt < 0 ? MASK_REQUEST_BYTES * 2 : secretAt);
    return secretAt < 0 ? head : `${head}${SECRET}${'b'.repeat(MASK_REQUEST_BYTES * 2)}`;
  };

  test('a text over the limit is masked by a prefix that fits, from its PARTIAL only, and is marked as cut', async () => {
    const { supply, asked } = daemon();
    const oak = supply.forFerret('oak');
    const text = big();
    expect(await oak.prepare([text, 'small'])).toBe(true);
    const sent = asked.flatMap(request => request.texts);
    expect(sent.some(item => item.length > MASK_CUT_BYTES)).toBe(false);
    const shown = oak.mask(text);
    expect(shown.length).toBeGreaterThan(1000);
    expect(shown.length).toBeLessThan(MASK_CUT_BYTES);
    expect(text.startsWith(shown)).toBe(true);
    expect(oak.cutLength?.(text)).toBe(text.length);
    expect(oak.cutLength?.('small')).toBeUndefined();
    expect(oak.mask('small')).toBe('small');
  });

  test('a secret that straddles the cut is not in what is shown, whole or in its first half', async () => {
    const { supply } = daemon();
    const oak = supply.forFerret('oak');
    const text = big(MASK_CUT_BYTES - 4 - 10);
    expect(await oak.prepare([text])).toBe(true);
    const shown = oak.mask(text);
    expect(shown).not.toContain(SECRET);
    expect(shown).not.toContain('sk-live');
    expect(shown).not.toContain('[MASKED]'.slice(0, 3) + 'x');
  });

  test('an answer the daemon calls too-large for one text is retried on a shorter prefix, and a text nothing fits says so in a fixed sentence', async () => {
    const asked: number[] = [];
    let limit = 3_000;
    const transport: MaskTransport = {
      ask: async (_ferret, texts) => {
        asked.push(texts[0]?.length ?? 0);
        if (texts.some(item => item.length > limit))
          return { ok: false, error: { code: 'too-large', sentence: 'too large' } };
        return {
          ok: true,
          value: { masked: texts, partial: texts.map(item => item.slice(0, Math.max(0, item.length - 11))) },
        };
      },
    };
    const oak = createMaskSupply({ transport, clock: fixedClock() }).forFerret('oak');
    const text = 'c'.repeat(10_000);
    expect(await oak.prepare([text])).toBe(true);
    expect(oak.cutLength?.(text)).toBe(10_000);
    expect(oak.mask(text).length).toBeLessThanOrEqual(3_000);
    expect(oak.mask(text).length).toBeGreaterThan(0);
    limit = 0;
    expect(await oak.prepare([text])).toBe(true);
    expect(oak.mask(text)).toBe(MASK_CUT_REFUSED);
    expect(oak.cutLength?.(text)).toBe(10_000);
  });

  test('an empty partial leaves the fixed sentence and none of the original; a daemon that does not answer still keeps the place', async () => {
    const { supply, state } = daemon();
    const oak = supply.forFerret('oak');
    const text = 'secretish '.repeat(MASK_REQUEST_BYTES / 5);
    state.lie = undefined;
    const quiet = createMaskSupply({
      transport: { ask: async (_f, texts) => ({ ok: true, value: { masked: texts, partial: texts.map(() => '') } }) },
      clock: fixedClock(),
    }).forFerret('oak');
    expect(await quiet.prepare([text])).toBe(true);
    expect(quiet.mask(text)).toBe(MASK_CUT_REFUSED);
    state.down = true;
    expect(await oak.prepare([text])).toBe(false);
  });

  test('done() lets go of the last ingest: nothing it asked about is kept', async () => {
    const { supply } = daemon();
    const oak = supply.forFerret('oak');
    expect(await oak.prepare(['kept for one ingest'])).toBe(true);
    expect(oak.mask('kept for one ingest')).toBe('kept for one ingest');
    oak.done?.();
    expect(oak.mask('kept for one ingest')).toBe(MASKS_MISSING);
  });
});

test('releasing a ferret clears its prepared text and retires its masker', async () => {
  const { supply } = daemon();
  const oak = supply.forFerret('oak');
  await oak.prepare(['invented text']);
  supply.releaseFerret?.('oak');
  expect(oak.mask('invented text')).toBe(MASKS_MISSING);
  expect(supply.forFerret('oak')).not.toBe(oak);
});

test('a reply arriving after release cannot restore prepared text or mask availability', async () => {
  const reply = Promise.withResolvers<BusResult<BusPayload>>();
  const time = fixedClock();
  const supply = createMaskSupply({ transport: { ask: async () => await reply.promise }, clock: time });
  const oak = supply.forFerret('oak');
  const preparing = oak.prepare(['invented words']);
  supply.releaseFerret?.('oak');
  reply.resolve({ ok: true, value: { masked: ['invented words'], partial: [''] } });
  expect(await preparing).toBe(false);
  expect(oak.mask('invented words')).toBe(MASKS_MISSING);
  expect(supply.ready()).toBe(false);
  expect(time.pending()).toBe(0);
});
