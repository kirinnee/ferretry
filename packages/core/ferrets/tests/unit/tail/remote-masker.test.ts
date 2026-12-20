import { describe, expect, test } from 'bun:test';
import type { BusPayload, BusResult } from '@ferretry/kernel/contract/bus';
import {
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
  return { asked, state, supply: createMaskSupply({ transport }) };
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
    const heavy = ['a'.repeat(MASK_REQUEST_BYTES / 2), 'b'.repeat(MASK_REQUEST_BYTES / 2), 'c']; // 2 fit, the 3rd starts a request
    expect(await oak.prepare(heavy)).toBe(true);
    expect(asked.map(request => request.texts.length)).toEqual([2, 1]);
  });

  test('a text too large for one request is held, not sent: nothing is masked and nothing is logged', async () => {
    const { supply, asked } = daemon();
    const oak = supply.forFerret('oak');
    expect(await oak.prepare(['x'.repeat(MASK_REQUEST_BYTES + 1)])).toBe(false);
    expect(asked).toEqual([]);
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
