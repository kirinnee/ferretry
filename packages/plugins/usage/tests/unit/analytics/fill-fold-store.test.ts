import { describe, expect, test } from 'bun:test';
import { ok } from '@ferretry/std';
import type { ContextEventPage } from '@ferretry/plugin-conversation/contract';
import { FILL_FOLD_LIMITS, FillFoldStore } from '../../../daemon/lib/analytics/fill-fold-store.ts';
import { foldCommandSource } from '../../../daemon/lib/analytics/command-cost-source.ts';
import { MemoryFoldCache } from '../../../daemon/lib/context/fold-cache.ts';
import { FoldReads } from '../../../daemon/lib/context/fold-reads.ts';
import { emptyFold } from '../../../daemon/lib/context/fold-state.ts';
import { call, result, turn, usage } from '../../support/context-fixtures.ts';

const PAGE: ContextEventPage = {
  v: 1,
  spendFromOffset: 0,
  file: 'f',
  checkpoint: 'c',
  from: 0,
  end: 4_000,
  size: 4_000,
  events: [
    turn(1, 'started'),
    call(2, 'c1', 'Bash', 'bun test'),
    result(3, 'c1', 4_000),
    usage(4),
    turn(5, 'completed'),
  ],
};

describe('the filler’s own fold store', () => {
  test('keeps a few folds, the oldest out first, and gives one back as it was written', async () => {
    const store = new FillFoldStore();
    const folds = Array.from({ length: FILL_FOLD_LIMITS.count + 2 }, () => emptyFold());
    for (const [index, fold] of folds.entries()) expect(await store.write(`s${index}`, fold)).toBe(true);

    expect(await store.read('s0')).toBeUndefined();
    expect(await store.read('s1')).toBeUndefined();
    expect(await store.read('s4')).toBe(folds[4]);
    store.remove('s4');
    expect(await store.read('s4')).toBeUndefined();
  });

  test('refuses a fold over the size one fold may have, like the shared cache', async () => {
    const big = emptyFold();
    big.windows = Array.from({ length: 60_000 }, (_, index) => [index, { m: 'x'.repeat(40) }]) as never;
    expect(await new FillFoldStore().write('big', big)).toBe(false);
  });
});

describe('walking many sessions through the filler’s reader', () => {
  test('leaves the shared fold cache exactly as it was: what somebody is looking at stays in it', async () => {
    const shared = new MemoryFoldCache();
    const viewed = emptyFold();
    await shared.write('viewed', viewed);
    const reader = new FoldReads({
      events: async (_ferret, options) =>
        ok(options.from === undefined || options.from === 0 ? PAGE : { ...PAGE, from: options.from, events: [] }),
      store: new FillFoldStore(),
      nowMs: () => Date.now(),
      yieldToLoop: async () => {},
      pageBytes: 1_000_000,
    });
    const source = foldCommandSource(
      reader,
      async () => [],
      () => Date.now(),
    );

    for (let index = 0; index < 50; index += 1) expect((await source.read(`s${index}`)).kind).toBe('whole');

    expect(await shared.read('viewed')).toBe(viewed);
    for (let index = 0; index < 50; index += 1) expect(await shared.read(`s${index}`)).toBeUndefined();
  });
});

describe('a slow moment through the real reader', () => {
  test('is read again and then whole, not stored as an answer: the time ran out before the first page, twice', async () => {
    const asked: number[] = [];
    let slow = true;
    const reader = new FoldReads({
      events: async (_ferret, options) => {
        asked.push(options.from ?? 0);
        return ok(
          options.from === undefined || options.from === 0 ? PAGE : { ...PAGE, from: options.from, events: [] },
        );
      },
      store: new FillFoldStore(),
      // The first bite finds its deadline gone before it begins, as on a machine that slept.
      nowMs: () => (slow ? 5_000 : 0),
      yieldToLoop: async () => {},
      pageBytes: 1_000_000,
    });
    const source = foldCommandSource(
      reader,
      async () => [],
      () => 0,
    );

    const first = await source.read('lead');
    const second = await source.read('lead');
    slow = false;
    const third = await source.read('lead');

    expect([first.kind, second.kind, third.kind]).toEqual(['cut', 'cut', 'whole']);
    expect(asked.filter(from => from === 0).length).toBeGreaterThan(0);
  });
});
