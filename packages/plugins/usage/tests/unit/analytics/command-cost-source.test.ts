import { describe, expect, test } from 'bun:test';
import type { Read } from '../../../daemon/lib/context/fold-reads.ts';
import { foldCommandSource } from '../../../daemon/lib/analytics/command-cost-source.ts';
import { SPEND_LIMITS } from '../../../daemon/lib/context/session-spend.ts';
import { emptyFold } from '../../../daemon/lib/context/fold-state.ts';

/** A read as the Context reader answers it, with the parts a test names. */
const readOf = (over: Partial<Read>): Read => ({
  fold: emptyFold(),
  status: 'read',
  note: undefined,
  limited: false,
  ...over,
});

function sourceOver(read: Read | Error) {
  const forgotten: string[] = [];
  const asked: { ferret: string; fresh: boolean; bytes: number; deadline: number }[] = [];
  const source = foldCommandSource(
    {
      read: async (ferret, _catalog, fresh, budget) => {
        asked.push({ ferret, fresh, bytes: budget.bytes, deadline: budget.deadline });
        if (read instanceof Error) throw read;
        return read;
      },
      forget: ferret => void forgotten.push(ferret),
    },
    async () => [],
    () => 1_000,
  );
  return { source, asked, forgotten };
}

describe('how a read of the Context reader is told to the filler', () => {
  test('asks for one bounded bite from the cache, never a fresh read', async () => {
    const { source, asked } = sourceOver(readOf({}));

    await source.read('lead');

    expect(asked).toEqual([
      { ferret: 'lead', fresh: false, bytes: SPEND_LIMITS.passBytes, deadline: 1_000 + SPEND_LIMITS.passMs },
    ]);
  });

  test.each([
    ['read to its end', readOf({}), 'whole'],
    ['a floor read to its end', readOf({ status: 'partial', note: 'a floor' }), 'whole'],
    ['stopped at a limit', readOf({ status: 'partial', limited: true }), 'cut'],
    ['paused and cannot go on', readOf({ status: 'partial', stalled: true }), 'stuck'],
    [
      'stopped at a limit with no progress (time ran out first)',
      readOf({ status: 'partial', limited: true, stalled: true }),
      'cut',
    ],
    ['no transcript', readOf({ status: 'unreadable' }), 'unreadable'],
  ] as const)('%s is %s', async (_name, read, kind) => {
    expect((await sourceOver(read).source.read('lead')).kind).toBe(kind);
  });

  test('a whole read carries the input dollars Context shows', async () => {
    const fold = emptyFold();
    fold.totals.parts.fresh = 300;
    fold.totals.parts.cached = 20;
    fold.totals.parts.rebuilt = 5;

    const read = await sourceOver(readOf({ fold })).source.read('lead');

    expect(read).toMatchObject({ kind: 'whole', cost: { inputUsdMicros: 325 } });
  });

  test('a read that raises is the caller’s to count: it is not swallowed here', async () => {
    await expect(sourceOver(new Error('disk')).source.read('lead')).rejects.toThrow('disk');
  });
});

describe('what the reader is told afterwards', () => {
  test('a read that ran out of time before its first page is cut, and the reader’s pause is cleared so the next bite is not a hard stop', async () => {
    const { source, forgotten } = sourceOver(readOf({ status: 'partial', limited: true, stalled: true }));

    expect(await source.read('lead')).toMatchObject({ kind: 'cut', stalled: true });
    expect(forgotten).toEqual(['lead']);
  });

  test('a read that moved on and stopped at a limit keeps its fold to be continued', async () => {
    const { source, forgotten } = sourceOver(readOf({ status: 'partial', limited: true }));

    expect(await source.read('lead')).toMatchObject({ kind: 'cut', stalled: false });
    expect(forgotten).toEqual([]);
  });

  test.each([
    ['whole', readOf({})],
    ['stuck', readOf({ status: 'partial', stalled: true })],
  ] as const)('a %s read drops its fold, which nobody will read on', async (_name, read) => {
    const { source, forgotten } = sourceOver(read);

    await source.read('lead');

    expect(forgotten).toEqual(['lead']);
  });
});

describe('what a pass reads under', () => {
  test('the price list is read once for the pass and fingerprinted, and one that cannot be read says so instead of failing every session', async () => {
    let calls = 0;
    const reads = { read: async () => readOf({}), forget: () => undefined };
    const ok = foldCommandSource(
      reads,
      async () => {
        calls += 1;
        return [];
      },
      () => 0,
    );
    const broken = foldCommandSource(
      reads,
      async () => {
        throw new Error('config');
      },
      () => 0,
    );

    const prepared = await ok.prepare?.();
    await ok.read('a');
    await ok.read('b');

    expect(prepared).toEqual({ pricing: expect.any(String) });
    expect(calls).toBe(1);
    expect(await broken.prepare?.()).toBeUndefined();
  });
});
