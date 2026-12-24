import { describe, expect, test } from 'bun:test';
import { checkNoticeWords, StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { CreateConfigSchema, SPEND_DECISIONS } from '../../contract/index.ts';
import { requestDigest } from '../../daemon/lib/paid-call.ts';
import { approvalFor, dayOf, judgeSpend, SpendLedger } from '../../daemon/lib/spend.ts';

const config = { ...CreateConfigSchema.parse({}), timeZone: 'UTC' };
const facts = (spentToday: number) => ({ spentToday, receiptSequence: 0 });

describe('judgeSpend: the day’s cap is a wall, the one-call limit is a question', () => {
  test('a call under the limit goes', () => {
    expect(judgeSpend(30_000, facts(0), config)).toEqual({ kind: 'go' });
  });
  test('exactly $1 goes; a cent over asks', () => {
    expect(judgeSpend(1_000_000, facts(0), config)).toEqual({ kind: 'go' });
    expect(judgeSpend(1_010_000, facts(0), config)).toEqual({ kind: 'ask', threshold: 1_000_000 });
  });
  test('a call that would pass $5 for the day is refused, and it is refused before it is asked', () => {
    const verdict = judgeSpend(1_200_000, facts(4_000_000), config);
    expect(verdict.kind).toBe('refuse');
    expect(verdict.kind === 'refuse' && verdict.sentence).toContain('$5.00');
  });
  test('exactly reaching $5 is allowed', () => {
    expect(judgeSpend(1_000_000, facts(4_000_000), config).kind).toBe('go');
  });
});

describe('dayOf is the owner’s day', () => {
  test('the same instant is two days in two zones', () => {
    const at = new Date('2026-11-24T03:00:00Z');
    expect(dayOf(at, 'UTC')).toBe('2026-11-24');
    expect(dayOf(at, 'America/Los_Angeles')).toBe('2026-11-23');
  });
});

describe('requestDigest', () => {
  test('is the same for the same words, and differs by model, size and words', () => {
    const base = { prompt: 'a fox', model: 'flux-dev', size: 'square' } as const;
    const digest = (parts: Record<string, string | number | boolean>) => requestDigest('generate_image', parts);
    expect(digest(base)).toBe(digest({ ...base }));
    expect(digest(base)).toMatch(/^[0-9a-f]{16}$/u);
    expect(digest({ ...base, model: 'flux-pro' })).not.toBe(digest(base));
    expect(digest({ ...base, size: 'square_hd' })).not.toBe(digest(base));
    expect(digest({ ...base, prompt: 'a cat' })).not.toBe(digest(base));
  });
  test('does not depend on the order the settings are written in, and differs by tool, number and flag', () => {
    expect(requestDigest('generate_sfx', { prompt: 'a bell', seconds: 5 })).toBe(
      requestDigest('generate_sfx', { seconds: 5, prompt: 'a bell' }),
    );
    expect(requestDigest('generate_sfx', { prompt: 'a bell', seconds: 6 })).not.toBe(
      requestDigest('generate_sfx', { prompt: 'a bell', seconds: 5 }),
    );
    expect(requestDigest('generate_music', { prompt: 'a bell', seconds: 5 })).not.toBe(
      requestDigest('generate_sfx', { prompt: 'a bell', seconds: 5 }),
    );
    expect(requestDigest('generate_music', { prompt: 'x', instrumental: true })).not.toBe(
      requestDigest('generate_music', { prompt: 'x', instrumental: false }),
    );
  });
});

const details = {
  tool: 'generate_image' as const,
  what: 'one picture',
  promptLabel: 'Prompt',
  ferret: 'f1',
  request: 'abcdef0123456789',
  receiptSequence: 0,
  cost: 1_200_000,
  model: 'flux-pro',
  threshold: 1_000_000,
  prompt: 'a fox',
};

/** One machine's agenda (the v2 stub), Create's view of it, and the owner's. */
function world() {
  const store = new StubAsksV2Store();
  const asks = store.view('create');
  const agenda = store.view('agenda');
  let n = 0;
  const owner = (ref: string, effect: 'approve' | 'reject') =>
    agenda.answer(ref as never, { effect }, { requestId: `owner-${n++}`, by: 'host' });
  const ledger = () => new SpendLedger(new MemoryStateFolder().port([SPEND_DECISIONS]));
  const open = async () => (await asks.find({ state: ['open'] })).rows;
  return { store, asks, agenda, owner, open, ledger: ledger() };
}

describe('approvalFor goes through Asks, and only the owner’s answer approves', () => {
  test('the first ask waits; asking again finds the same ask; approve approves; the next time asks again', async () => {
    const w = world();
    const first = await approvalFor(w.asks, details, w.ledger);
    expect(first.kind).toBe('waiting');
    expect(await approvalFor(w.asks, details, w.ledger)).toEqual(first);
    const [open] = await w.open();
    expect(open).toMatchObject({ type: 'permission', from: 'f1', raisedBy: 'daemon' });
    expect(open?.title).toContain('$1.20');
    expect(open?.title).toContain('one picture');
    await w.owner(open!.id, 'approve');
    expect(await approvalFor(w.asks, details, w.ledger)).toEqual({ kind: 'approved' });
    // a paid-for request is a NEW question the next time: the entry carries how many times it was spent
    expect((await approvalFor(w.asks, { ...details, receiptSequence: 1 }, w.ledger)).kind).toBe('waiting');
  });
  test('an approval holds up to the price it was asked at: a higher price asks again, an equal or lower one does not', async () => {
    const w = world();
    await approvalFor(w.asks, details, w.ledger);
    const [open] = await w.open();
    // the price is part of the key the ask is raised under
    const key = (await w.store.view('create').show(open!.id))?.raiseKey;
    expect(key).toMatch(/^create-spend:abcdef0123456789-[a-f0-9]{16}-0-1200000$/u);
    await w.owner(open!.id, 'approve');
    expect(await approvalFor(w.asks, { ...details, cost: 1_100_000 }, w.ledger)).toEqual({ kind: 'approved' });
    expect((await approvalFor(w.asks, { ...details, cost: 1_300_000 }, w.ledger)).kind).toBe('waiting');
    const [dearer] = await w.open();
    expect((await w.asks.show(dearer!.id))?.raiseKey).toMatch(/-0-1300000$/u);
  });
  test('reject declines, and so does asking again', async () => {
    const w = world();
    await approvalFor(w.asks, details, w.ledger);
    const [open] = await w.open();
    await w.owner(open!.id, 'reject');
    expect(await approvalFor(w.asks, details, w.ledger)).toEqual({ kind: 'declined' });
    expect(await approvalFor(w.asks, details, w.ledger)).toEqual({ kind: 'declined' });
    expect(await w.open()).toHaveLength(0);
  });
  test('an ask the owner dismissed stays closed; it is not asked again', async () => {
    const w = world();
    await approvalFor(w.asks, details, w.ledger);
    const [open] = await w.open();
    await w.agenda.close(open!.id, { reason: 'dismissed' }, { requestId: 'd1', by: 'host' });
    expect(await approvalFor(w.asks, details, w.ledger)).toMatchObject({ kind: 'closed', why: 'dismissed' });
    expect(await approvalFor(w.asks, details, w.ledger)).toMatchObject({ kind: 'closed', why: 'dismissed' });
    expect(await w.open()).toHaveLength(0);
  });
  test('an agenda that cannot take the ask means nothing is sent', async () => {
    const w = world();
    const broken = {
      ...w.asks,
      raise: async () => {
        throw new Error('the board is full');
      },
    } as never;
    const result = await approvalFor(broken, details, w.ledger);
    expect(result.kind).toBe('unavailable');
  });
});

describe('how an ask closed decides whether it asks again', () => {
  const closedBy = async (reason: 'expired' | 'withdrawn' | 'superseded' | 'source-gone') => {
    const w = world();
    await approvalFor(w.asks, details, w.ledger);
    const [open] = await w.open();
    await w.asks.close(open!.id, { reason }, { requestId: `close-${reason}` });
    return { w, open: open! };
  };
  test.each(['expired', 'withdrawn', 'superseded', 'source-gone'] as const)(
    'an ask closed as %s raises one successor and reuses it on every retry',
    async reason => {
      const { w, open } = await closedBy(reason);
      const retry = await approvalFor(w.asks, details, w.ledger);
      expect(retry).toMatchObject({ kind: 'renewed', why: reason });
      expect(retry.kind === 'renewed' && retry.ask).not.toBe(open.id);
      expect(await approvalFor(w.asks, details, w.ledger)).toEqual(retry);
      expect(await w.open()).toHaveLength(1);
    },
  );
});

test('the ask to spend reads well with the worst input: a long description, a long model and a long prompt of many lines', async () => {
  const w = world();
  const worst = {
    ...details,
    what: 'a very detailed picture of a fox that goes on and on',
    model: 'a-model-with-a-very-long-name-from-a-maker',
    prompt: `${'a fox in the snow\n'.repeat(60)}the end`,
  };
  await approvalFor(w.asks, worst, w.ledger);
  const [open] = await w.open();
  const shown = await w.store.view('create').show(open!.id);
  expect(shown!.title.length).toBeLessThanOrEqual(50);
  expect(shown!.title).toStartWith('Spend $1.20 on ');
  checkNoticeWords({
    title: shown!.title,
    why: shown!.why ?? '',
    ...(shown!.context === undefined ? {} : { context: shown!.context }),
  });
  // The prompt is cut at a whole line, and the cut says so.
  expect(shown!.context).toContain('a fox in the snow\n…');
  // What the page draws is `why`: the model stands there, under the first line, and is not repeated in the details.
  expect(shown!.why?.split('\n')[1]).toBe('- Made with a-model-with-a-very-long-name-from-a-maker');
  expect(shown!.context).not.toContain('Made with');
});
