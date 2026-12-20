import { describe, expect, test } from 'bun:test';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { Folded } from '../../../daemon/lib/context/assemble.ts';
import {
  BIG_RESULT_TOKENS,
  emptyFold,
  KEPT_BIG_RESULTS,
  KEPT_READ_TURNS,
  KEPT_READS,
} from '../../../daemon/lib/context/fold-state.ts';
import { REPEATS_SHOWN, repeatsOf, UNREFERENCED_SHOWN } from '../../../daemon/lib/context/repeats.ts';
import { SUB_FERRETS_SHOWN, subFerretsOf } from '../../../daemon/lib/context/sub-ferrets.ts';
import { foldEvents } from '../../../daemon/lib/context/turn-fold.ts';
import { call, CATALOG, compaction, message, result, usage } from '../../support/context-fixtures.ts';

const id = (name: string): FerretId => name as FerretId;
const foldOf = (events: Parameters<typeof foldEvents>[1]) => {
  const fold = emptyFold();
  foldEvents(fold, events, CATALOG);
  return fold;
};
const BYTES = 8_000; // 2 000 estimated tokens: a "large" read

describe('reads of the same file, in a fold', () => {
  test('count by the file whole path, not its name, and name the turns', () => {
    const fold = foldOf([
      message(0, 'user', 100),
      call(1, 'a', 'Read', 'same.ts', 80, 'k-one'),
      result(2, 'a', BYTES),
      call(3, 'b', 'Read', 'same.ts', 80, 'k-two'),
      result(4, 'b', BYTES),
      call(5, 'c', 'Read', 'same.ts', 80, 'k-one'),
      result(6, 'c', BYTES),
      usage(7, { messageId: 'u' }),
    ]);
    const rows = Object.values(fold.reads);
    expect(rows.map(row => [row.key, row.count, row.tokens])).toEqual([
      ['k-one', 2, 4_000],
      ['k-two', 1, 2_000],
    ]);
    expect(rows[0]?.reads.map(read => read.turn)).toEqual([1, 1]);
  });

  test('a read after a compaction starts over: the earlier result is gone from the context', () => {
    const fold = foldOf([
      message(0, 'user', 100),
      call(1, 'a', 'Read', 'f.ts', 80, 'k'),
      result(2, 'a', BYTES),
      compaction(3, { trigger: 'auto', tokensBefore: 90_000, tokensAfter: 5_000 }),
      call(4, 'b', 'Read', 'f.ts', 80, 'k'),
      result(5, 'b', BYTES),
    ]);
    expect(Object.values(fold.reads).map(row => row.count)).toEqual([1, 1]);
    expect(repeatsOf([{ id: id('lead'), fold }]).repeats).toEqual([
      expect.objectContaining({ times: 2, avoidable: { tokens: 0, estimated: true } }),
    ]);
  });

  test('a call or a result written twice, or inherited from a fork, counts once or not at all', () => {
    const fold = foldOf([
      call(1, 'a', 'Read', 'f.ts', 80, 'k'),
      call(2, 'a', 'Read', 'f.ts', 80, 'k'),
      result(3, 'a', BYTES),
      result(4, 'a', BYTES),
    ]);
    expect(Object.values(fold.reads).map(row => row.count)).toEqual([1]);
    const forked = emptyFold();
    forked.spendFromOffset = 50_000;
    foldEvents(forked, [call(1, 'a', 'Read', 'f.ts', 80, 'k'), result(2, 'a', BYTES)], CATALOG);
    expect(forked.reads).toEqual({});
    expect(forked.big).toEqual([]);
  });

  test('a shell command or a fetch the reader did not prove a read, and a call with no key, is never a repeated read', () => {
    const fold = foldOf([
      call(1, 'a', 'Bash', 'git', 80, 'k1'),
      result(2, 'a', BYTES),
      call(3, 'b', 'Bash', 'git', 80, 'k1'),
      result(4, 'b', BYTES),
      call(5, 'c', 'Read', 'f.ts'),
      result(6, 'c', BYTES),
    ]);
    expect(fold.reads).toEqual({});
  });

  test('the table is bounded: the smallest rows go first and the drop is counted', () => {
    const events = Array.from({ length: KEPT_READS + 10 }, (_, n) => [
      call(n * 2, `c${String(n)}`, 'Read', `f${String(n)}.ts`, 80, `k${String(n)}`),
      result(n * 2 + 1, `c${String(n)}`, 400 + n),
    ]).flat();
    const fold = foldOf([
      call(0, 'big', 'Read', 'big.ts', 80, 'kb'),
      result(1, 'big', 40_000),
      call(2, 'big2', 'Read', 'big.ts', 80, 'kb'),
      result(3, 'big2', 40_000),
      ...events,
    ]);
    expect(Object.keys(fold.reads)).toHaveLength(KEPT_READS);
    expect(fold.readsDropped).toBe(11);
    expect(Object.values(fold.reads).some(row => row.key === 'kb' && row.count === 2)).toBe(true);
    expect(repeatsOf([{ id: id('lead'), fold }]).partial).toBe(true);
  });

  test('a row names at most a few turns, and an inherited name is not a key', () => {
    const fold = emptyFold();
    const events = Array.from({ length: KEPT_READ_TURNS + 4 }, (_, n) => [
      call(n * 2, `c${String(n)}`, 'Read', 'f.ts', 80, 'k'),
      result(n * 2 + 1, `c${String(n)}`, 400),
    ]).flat();
    foldEvents(fold, events, CATALOG);
    expect(Object.values(fold.reads)[0]?.reads).toHaveLength(KEPT_READ_TURNS);
  });
});

describe('what counts as a repeated read', () => {
  const reads = (events: Parameters<typeof foldOf>[0]) => Object.values(foldOf(events).reads);

  test('two sections of one file are two reads; the same section twice is a repeat', () => {
    const split = foldOf([
      call(1, 'a', 'Read', 'big.ts', 80, 'k-0-200', { file: 'big' }),
      result(2, 'a', BYTES),
      call(3, 'b', 'Read', 'big.ts', 80, 'k-200-400', { file: 'big' }),
      result(4, 'b', BYTES),
    ]);
    expect(Object.values(split.reads).map(row => row.count)).toEqual([1, 1]);
    expect(repeatsOf([{ id: id('lead'), fold: split }])).toMatchObject({ repeats: [], repeatsTotal: 0, avoidable: 0 });
    const same = foldOf([
      call(1, 'a', 'Read', 'big.ts', 80, 'k-0-200', { file: 'big' }),
      result(2, 'a', BYTES),
      call(3, 'b', 'Read', 'big.ts', 80, 'k-0-200', { file: 'big' }),
      result(4, 'b', BYTES),
    ]);
    expect(repeatsOf([{ id: id('lead'), fold: same }])).toMatchObject({
      repeatsTotal: 1,
      avoidable: 2_000,
      repeats: [expect.objectContaining({ kind: 'file', times: 2 })],
    });
  });

  test('a read of another part of a file still touches the large result of the file', () => {
    const fold = foldOf([
      call(1, 'a', 'Read', 'big.ts', 80, 'k-0-200', { file: 'big' }),
      result(2, 'a', BYTES),
      call(3, 'b', 'Read', 'big.ts', 80, 'k-200-400', { file: 'big' }),
    ]);
    expect(fold.big.map(big => [big.key, big.file, big.touched])).toEqual([['k-0-200', 'big', true]]);
  });

  test('a failed read is no read: a retry after it is not a repeat, and the failure is never avoidable', () => {
    expect(
      reads([
        call(1, 'a', 'Read', 'f.ts', 80, 'k'),
        result(2, 'a', 200, true),
        call(3, 'b', 'Read', 'f.ts', 80, 'k'),
        result(4, 'b', BYTES),
      ]).map(row => row.count),
    ).toEqual([1]);
    const retried = foldOf([
      call(1, 'a', 'Read', 'f.ts', 80, 'k'),
      result(2, 'a', BYTES, true),
      call(3, 'b', 'Read', 'f.ts', 80, 'k'),
      result(4, 'b', BYTES, true),
      call(5, 'c', 'Read', 'f.ts', 80, 'k'),
      result(6, 'c', BYTES),
      call(7, 'd', 'Read', 'f.ts', 80, 'k'),
      result(8, 'd', BYTES),
    ]);
    // Two failures and two successes: the one repeat is of a read that worked.
    expect(repeatsOf([{ id: id('lead'), fold: retried }])).toMatchObject({
      repeatsTotal: 1,
      avoidable: 2_000,
      earnedTotal: 1,
    });
    expect(Object.values(retried.reads)[0]).toMatchObject({ count: 2, tokens: 4_000 });
    expect(foldOf([call(1, 'a', 'Read', 'f.ts', 80, 'k'), result(2, 'a', BYTES, true)]).big).toEqual([]);
  });

  test('a URL fetch or a command the reader proved read-only repeats; a command it did not prove never does', () => {
    const fold = foldOf([
      call(1, 'a', 'WebFetch', undefined, 80, 'ku', { access: 'url' }),
      result(2, 'a', BYTES),
      call(3, 'b', 'WebFetch', undefined, 80, 'ku', { access: 'url' }),
      result(4, 'b', BYTES),
      call(5, 'c', 'Bash', 'rg', 80, 'kc', { access: 'command' }),
      result(6, 'c', BYTES),
      call(7, 'd', 'Bash', 'rg', 80, 'kc', { access: 'command' }),
      result(8, 'd', BYTES),
      call(9, 'e', 'Bash', 'rm', 80, 'kd'),
      result(10, 'e', BYTES),
      call(11, 'f', 'Bash', 'rm', 80, 'kd'),
      result(12, 'f', BYTES),
    ]);
    expect(Object.values(fold.reads).map(row => [row.kind, row.count])).toEqual([
      ['url', 2],
      ['command', 2],
    ]);
    const answer = repeatsOf([{ id: id('lead'), fold }]);
    expect(answer.repeats.map(repeat => [repeat.kind, repeat.label])).toEqual([
      ['command', 'Bash rg'],
      ['url', 'WebFetch'],
    ]);
    expect(answer.avoidable).toBe(4_000);
    // Neither is a file, so neither is a "large file read nothing touched".
    expect(fold.big).toEqual([]);
  });

  test('the evidence is the reads that earned the estimate, largest repeat first; other ferrets and compactions earn nothing', () => {
    const twice = (key: string, bytes: number, from: number) => [
      call(from, `${key}a`, 'Read', key, 80, key),
      result(from + 1, `${key}a`, bytes),
      call(from + 2, `${key}b`, 'Read', key, 80, key),
      result(from + 3, `${key}b`, bytes),
    ];
    const lead = foldOf([...twice('small.ts', 4_000, 1), ...twice('large.ts', 40_000, 10)]);
    const other = foldOf([
      call(1, 'x', 'Read', 'large.ts', 80, 'large.ts'),
      result(2, 'x', 40_000),
      compaction(3, { trigger: 'auto', tokensBefore: 90_000, tokensAfter: 5_000 }),
      call(4, 'y', 'Read', 'large.ts', 80, 'large.ts'),
      result(5, 'y', 40_000),
    ]);
    const answer = repeatsOf([
      { id: id('lead'), fold: lead },
      { id: id('helper'), fold: other },
    ]);
    // The large file is the dearest repeat by "extra" (it was read by two ferrets) but its avoidable part is the lead's alone.
    expect(answer.earnedTotal).toBe(2);
    expect(answer.earned.map(item => [String(item.ferret), item.tokens?.tokens])).toEqual([
      ['lead', 10_000],
      ['lead', 1_000],
    ]);
    expect(answer.earned[0]?.detail).toContain('Read large.ts read again');
    expect(answer.earned.every(item => item.ferret === 'lead')).toBe(true);
  });
});

describe('large results and whether the file was touched again', () => {
  test('a later call on the same file touches it; a read that nothing followed stays', () => {
    const fold = foldOf([
      call(1, 'a', 'Read', 'a.ts', 80, 'ka'),
      result(2, 'a', BYTES),
      call(3, 'b', 'Read', 'b.ts', 80, 'kb'),
      result(4, 'b', BYTES),
      call(5, 'c', 'Edit', 'a.ts', 80, 'ka'),
      call(6, 'd', 'Read', 'small.ts', 80, 'ks'),
      result(7, 'd', 100),
    ]);
    expect(fold.big.map(big => [big.key, big.touched])).toEqual([
      ['ka', true],
      ['kb', false],
    ]);
    expect(BIG_RESULT_TOKENS).toBe(1_500);
    expect(repeatsOf([{ id: id('lead'), fold }]).unreferenced).toEqual([
      { ferret: id('lead'), turn: 0, label: 'Read b.ts', tokens: { tokens: 2_000, estimated: true } },
    ]);
  });

  test('a second read of a file asks the question again, and the list keeps the largest', () => {
    const fold = foldOf([
      call(1, 'a', 'Read', 'a.ts', 80, 'ka'),
      result(2, 'a', BYTES),
      call(3, 'b', 'Read', 'a.ts', 80, 'ka'),
      result(4, 'b', BYTES * 2),
    ]);
    expect(fold.big).toHaveLength(1);
    expect(fold.big[0]).toMatchObject({ tokens: 4_000, touched: false });
    const many = foldOf(
      Array.from({ length: KEPT_BIG_RESULTS + 10 }, (_, n) => [
        call(n * 2, `c${String(n)}`, 'Read', `f${String(n)}.ts`, 80, `k${String(n)}`),
        result(n * 2 + 1, `c${String(n)}`, BYTES + n * 100),
      ]).flat(),
    );
    expect(many.big).toHaveLength(KEPT_BIG_RESULTS);
    expect(Math.min(...many.big.map(big => big.tokens))).toBeGreaterThan(2_000);
    const answer = repeatsOf([{ id: id('lead'), fold: many }]);
    expect(answer.unreferenced).toHaveLength(UNREFERENCED_SHOWN);
    expect(answer.unreferenced[0]?.tokens.tokens).toBeGreaterThanOrEqual(answer.unreferenced[1]?.tokens.tokens ?? 0);
  });
});

describe('repeats across a pack', () => {
  const reader = (name: string, reads: number, key = 'shared') =>
    ({
      id: id(name),
      fold: foldOf(
        Array.from({ length: reads }, (_, n) => [
          call(n * 2, `${name}${String(n)}`, 'Read', 'shared.ts', 80, key),
          result(n * 2 + 1, `${name}${String(n)}`, BYTES),
        ]).flat(),
      ),
    }) as const;

  test('the same file read by several ferrets is one repeat; only reads in one context count as avoidable', () => {
    const answer = repeatsOf([reader('mara', 2), reader('tobi', 1), reader('ines', 1)]);
    expect(answer.repeatsTotal).toBe(1);
    expect(answer.repeats[0]).toMatchObject({
      label: 'Read shared.ts',
      times: 4,
      ferrets: 3,
      extra: { tokens: 6_000, estimated: true },
      avoidable: { tokens: 2_000, estimated: true },
    });
    expect<string[]>(answer.repeats[0]?.turns.map(turn => turn.ferret) ?? []).toEqual(['mara', 'mara', 'tobi', 'ines']);
  });

  test('a file read once is no repeat, and the list is capped with the total kept', () => {
    expect(repeatsOf([reader('mara', 1)]).repeats).toEqual([]);
    const many = Array.from({ length: REPEATS_SHOWN + 3 }, (_, n) => reader(`f${String(n)}`, 2, `key${String(n)}`));
    const answer = repeatsOf(many);
    expect(answer.repeats).toHaveLength(REPEATS_SHOWN);
    expect(answer.repeatsTotal).toBe(REPEATS_SHOWN + 3);
  });
});

describe('sub-ferrets', () => {
  const member = (name: string, parent: string | undefined, fold = emptyFold()): Folded => ({
    fold,
    member: {
      id: id(name),
      ...(parent === undefined ? {} : { parent: id(parent) }),
      name,
      harness: 'claude-code',
      status: 'read',
      turns: fold.totals.turns,
      calls: fold.totals.calls,
    },
  });

  test('lists the helpers with brief, result, turns, cost and peak; the root is not one', () => {
    const kid = foldOf([message(0, 'user', 4_000), usage(1, { contextTokens: 50_000, messageId: 'a' })]);
    const rows = subFerretsOf(
      [member('lead', undefined), member('kid', 'lead', kid), member('quiet', 'lead')],
      new Map([['kid', 2_000]]),
    );
    expect(rows.total).toBe(2);
    expect(rows.rows[0]).toMatchObject({
      ferret: 'kid',
      parent: 'lead',
      brief: { tokens: 1_000, estimated: true },
      result: { tokens: 500, estimated: true },
      turns: 1,
      peak: 50_000,
    });
    expect(rows.rows[0]?.costUsdMicros).not.toBeNull();
    expect(rows.rows[1]).toMatchObject({ ferret: 'quiet', brief: null, result: null, costUsdMicros: null, peak: null });
  });

  test('a brief is the first message a person or parent wrote, never one the harness wrote', () => {
    const fold = foldOf([message(0, 'user', 70, true), message(1, 'user', 900), message(2, 'user', 5_000)]);
    expect(fold.firstUserBytes).toBe(900);
  });

  test('the list is bounded and the total says how many were left out', () => {
    const rows = subFerretsOf(
      Array.from({ length: SUB_FERRETS_SHOWN + 5 }, (_, n) => member(`k${String(n)}`, 'lead')),
      new Map(),
    );
    expect(rows.rows).toHaveLength(SUB_FERRETS_SHOWN);
    expect(rows.total).toBe(SUB_FERRETS_SHOWN + 5);
  });
});

describe('the costliest turns of a long ferret', () => {
  test('a turn that leaves the kept rows stays among the dearest, and the list is bounded', async () => {
    const { KEPT_COSTLY, KEPT_TURNS } = await import('../../../daemon/lib/context/fold-state.ts');
    const fold = emptyFold();
    const events = Array.from({ length: KEPT_TURNS + 40 }, (_, n) => [
      message(n * 4, 'user', 100),
      // Turn 5 is the dearest by far; the rest cost the same.
      usage(n * 4 + 1, { messageId: `u${String(n)}`, input: n === 4 ? 9_000_000 : 100 }),
    ]).flat();
    foldEvents(fold, events, CATALOG);
    expect(fold.turns).toHaveLength(KEPT_TURNS);
    expect(fold.turns[0]?.n).toBeGreaterThan(5);
    expect(fold.costly.length).toBeLessThanOrEqual(KEPT_COSTLY);
    expect(fold.costly[0]?.n).toBe(5);
    const costs = fold.costly.map(turn => turn.costMicros);
    expect([...costs].sort((a, b) => b - a)).toEqual(costs);
  });
});
