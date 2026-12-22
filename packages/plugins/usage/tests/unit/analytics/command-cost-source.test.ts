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
  const asked: { ferret: string; fresh: boolean; bytes: number; deadline: number }[] = [];
  const source = foldCommandSource(
    {
      read: async (ferret, _catalog, fresh, budget) => {
        asked.push({ ferret, fresh, bytes: budget.bytes, deadline: budget.deadline });
        if (read instanceof Error) throw read;
        return read;
      },
    },
    async () => [],
    () => 1_000,
  );
  return { source, asked };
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
    ['stopped at a limit with no progress', readOf({ status: 'partial', limited: true, stalled: true }), 'stuck'],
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
