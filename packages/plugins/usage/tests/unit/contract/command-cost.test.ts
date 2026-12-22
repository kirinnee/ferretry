import { describe, expect, test } from 'bun:test';
import {
  CommandCostSchema,
  type CommandCost,
  type CommandGroup,
  type CommandGroupRow,
  mergeCommandCosts,
} from '../../../contract/index.ts';

const row = (group: CommandGroup, extra: Partial<CommandGroupRow> = {}): CommandGroupRow => ({
  group,
  runs: 1,
  failed: 0,
  totalMs: 100,
  slowestMs: 100,
  endUnknown: 0,
  outputTokens: { tokens: 10, estimated: true },
  usdFirst: 10,
  usdCarried: 5,
  unpricedRequests: 0,
  ...extra,
});
const cost = (rows: CommandGroupRow[], input = 1_000, other = 800, partial: string | null = null): CommandCost => ({
  rows,
  inputUsdMicros: input,
  otherInputUsdMicros: other,
  partial: partial === null ? null : { why: partial },
});

describe('adding command costs together (a pack, a period, several machines)', () => {
  test('sums runs, time and dollars per group; the slowest is the largest, not the sum', () => {
    const merged = mergeCommandCosts([
      cost([row('test', { slowestMs: 300, totalMs: 400, runs: 2, failed: 1, endUnknown: 1 })]),
      cost([row('test', { slowestMs: 700, totalMs: 700 })]),
    ]);
    expect(CommandCostSchema.parse(merged)).toEqual(merged);
    expect(merged.rows).toEqual([
      row('test', {
        runs: 3,
        failed: 1,
        totalMs: 1_100,
        slowestMs: 700,
        endUnknown: 1,
        outputTokens: { tokens: 20, estimated: true },
        usdFirst: 20,
        usdCarried: 10,
      }),
    ]);
  });

  test('rows plus other stay the input: both sides are summed', () => {
    const merged = mergeCommandCosts([cost([row('git')], 1_000, 985), cost([row('git')], 500, 485)]);
    expect(merged).toMatchObject({ inputUsdMicros: 1_500, otherInputUsdMicros: 1_470 });
    const [git] = merged.rows;
    expect((git?.usdFirst ?? 0) + (git?.usdCarried ?? 0) + merged.otherInputUsdMicros).toBe(1_500);
  });

  test('no price on one side is a floor of the other, and no price on both stays no price', () => {
    const priced = row('build', { usdFirst: 40, usdCarried: 20 });
    const unpriced = row('build', {
      usdFirst: null,
      usdCarried: null,
      unpricedRequests: 2,
      why: '2 of 2 requests have no price: x',
    });
    const [floor] = mergeCommandCosts([cost([priced]), cost([unpriced])]).rows;
    expect(floor).toMatchObject({
      usdFirst: 40,
      usdCarried: 20,
      unpricedRequests: 2,
      why: '2 of 2 requests have no price: x',
    });
    const [none] = mergeCommandCosts([cost([unpriced]), cost([unpriced])]).rows;
    expect(none).toMatchObject({ usdFirst: null, usdCarried: null, unpricedRequests: 4 });
  });

  test('dearest first, then most tokens, then longest, then the fixed order of groups; unpriced last', () => {
    const merged = mergeCommandCosts([
      cost([
        row('git', { usdFirst: 5, usdCarried: 5 }),
        row('test', { usdFirst: 50, usdCarried: 0 }),
        row('search', { usdFirst: 5, usdCarried: 5, outputTokens: { tokens: 99, estimated: true } }),
        row('lint', { usdFirst: 5, usdCarried: 5, totalMs: 9_000 }),
        row('read', { usdFirst: null, usdCarried: null }),
        row('build', { usdFirst: 5, usdCarried: 5 }),
      ]),
    ]);
    expect(merged.rows.map(each => each.group)).toEqual(['test', 'search', 'lint', 'build', 'git', 'read']);
  });

  test('a floor in any part makes the whole a floor, and says which, at most three reasons', () => {
    const merged = mergeCommandCosts([
      cost([], 0, 0, 'cut'),
      cost([], 0, 0, 'cut'),
      cost([], 0, 0, 'two'),
      cost([], 0, 0, null),
      cost([], 0, 0, 'three'),
      cost([], 0, 0, 'four'),
    ]);
    expect(merged.partial).toEqual({ why: 'cut two three' });
    expect(mergeCommandCosts([cost([])]).partial).toBeNull();
    expect(mergeCommandCosts([])).toEqual({ rows: [], inputUsdMicros: 0, otherInputUsdMicros: 0, partial: null });
  });
});
