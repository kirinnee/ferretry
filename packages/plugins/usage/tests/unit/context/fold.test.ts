import { describe, expect, test } from 'bun:test';
import type { ContextEvent } from '@ferretry/plugin-conversation/contract';
import {
  emptyFold,
  type Fold,
  foldEvents,
  hasIncompleteUsage,
  KEPT,
  type LoginTimeline,
  OTHER_TOOLS,
  whyOf,
} from '../../../daemon/lib/context/fold.ts';
import { callPricer } from '../../../daemon/lib/context/price.ts';
import {
  at,
  call,
  CATALOG,
  compaction,
  message,
  result,
  settings,
  T0,
  turn,
  usage,
} from '../../support/context-fixtures.ts';

const price = callPricer(CATALOG);
const folded = (events: readonly ContextEvent[], timeline?: LoginTimeline, into: Fold = emptyFold()): Fold => {
  foldEvents(into, events, price, timeline);
  return into;
};
/** One request that wrote `write` tokens to the cache (a Claude 5-minute write). */
const wrote = (seconds: number, write: number, extra: Partial<Extract<ContextEvent, { kind: 'usage' }>> = {}) =>
  usage(seconds, {
    cacheRead: 0,
    input: 10,
    cacheWrite: write,
    cacheWrite5m: write,
    contextTokens: write + 10,
    ...extra,
  });

describe('one ferret’s transcript folded into its numbers', () => {
  test('a turn holds its calls, what they cost at list price, what the cache served and what a read added', () => {
    const fold = folded([
      turn(1, 'started'),
      message(1, 'user', 800),
      call(2, 'c1', 'Read', '/a.ts', 80, 'k'),
      result(3, 'c1', 12_000),
      usage(4),
      turn(5, 'completed'),
    ]);
    expect(fold.totals).toMatchObject({
      turns: 1,
      calls: 1,
      inCache: 9_000,
      inNew: 100,
      out: 200,
      costMicros: 6_000,
      unpricedCalls: 0,
    });
    expect(fold.turns[0]).toMatchObject({
      n: 1,
      calls: 1,
      ctxAfter: 9_100,
      toolCalls: 1,
      startAt: T0 + 1_000,
      endAt: T0 + 5_000,
    });
    expect(fold.turns[0]?.items).toEqual([
      { kind: 'file-read', label: 'Read /a.ts', tokens: { tokens: 3_000, estimated: true } },
    ]);
    expect(fold.tools.Read).toEqual({ calls: 1, errors: 0, bytes: 12_000 });
  });

  test('a record the file repeats replaces its request exactly, in the turn it first ran in', () => {
    const fold = folded([
      turn(1, 'started'),
      usage(2, { messageId: 'm' }),
      turn(3, 'completed'),
      turn(4, 'started'),
      usage(5, { messageId: 'm', output: 50 }),
    ]);
    expect(fold.totals).toMatchObject({ calls: 1, out: 50 });
    expect(fold.turns.map(row => row.calls)).toEqual([1, 0]);
  });

  test('an incomplete record takes its request out of every sum until a complete one restores it', () => {
    const fold = folded([usage(1, { messageId: 'm' }), usage(2, { messageId: 'm', output: undefined })]);
    expect(fold.totals.calls).toBe(0);
    expect(Object.keys(fold.windows)).toEqual([]);
    expect(hasIncompleteUsage(fold)).toBe(true);
    foldEvents(fold, [usage(3, { messageId: 'm', output: 7 })], price);
    expect(fold.totals).toMatchObject({ calls: 1, out: 7 });
    expect(hasIncompleteUsage(fold)).toBe(false);
    expect(folded([usage(1, { output: undefined })]).incompleteUsage).toBe(true);
  });

  test('what came with the conversation is context, never spend', () => {
    const fold = emptyFold();
    fold.spendFromOffset = 2_500;
    folded(
      [usage(1, { messageId: 'old' }), usage(2, { messageId: 'old2' }), usage(3, { messageId: 'mine' })],
      undefined,
      fold,
    );
    expect(fold.totals.calls).toBe(1);
    expect(fold.carriedCalls).toBe(2);
    expect(fold.firstContext).toBe(9_100);
  });

  test('refuses figures it cannot own: no readable time, no creation time, or an elided request identity', () => {
    const open = (): Fold => ({ ...emptyFold(), spendFromOffset: undefined });
    const untimed = { ...usage(1), at: undefined } as unknown as ContextEvent;
    expect(folded([untimed], undefined, { ...open(), ownerCreatedAt: at(0) }).accountingDoubt).toContain(
      'no readable timestamp',
    );
    expect(folded([usage(1)], undefined, open()).accountingDoubt).toContain('no readable original creation time');
    expect(folded([usage(1, { requestIdentityUnavailable: true })]).accountingDoubt).toContain('request identity');
    const back = { ...open(), ownerCreatedAt: at(2) };
    expect(folded([usage(3), usage(1)], undefined, back).accountingDoubt).toContain('cross backwards');
  });

  test('a harness that restates its running total has made no new request', () => {
    const codex = { cachePolicy: 'read-only' as const, reasoning: 5 };
    const fold = folded([
      usage(1, { ...codex, sessionTotal: 100 }),
      usage(2, { ...codex, sessionTotal: 100 }),
      usage(3, { ...codex, sessionTotal: 200 }),
    ]);
    expect(fold.totals.calls).toBe(2);
  });

  test('says why a call has no price and counts it apart, never as free', () => {
    const fold = folded([usage(1, { model: 'nobody-x' }), usage(2, { model: undefined }), usage(3)]);
    expect(fold.totals).toMatchObject({ calls: 3, unpricedCalls: 2 });
    expect(whyOf(fold.totals)).toContain('no price for nobody-x');
    expect(fold.settings).toEqual({});
  });

  test('a settings record names the model a usage record leaves out', () => {
    const fold = folded([settings(1, { model: 'opus-x' }), usage(2, { model: undefined })]);
    expect(fold.turns[0]?.lastModel).toBe('opus-x');
    expect(fold.totals.unpricedCalls).toBe(0);
  });
});

describe('why the cache missed', () => {
  const miss = (events: readonly ContextEvent[]) =>
    folded(events).turns.flatMap(row => (row.miss === null ? [] : [row.miss.reason]));
  test('names the first call, a model switch, a compaction, a gap past the cache and a settings change, in that order of rules', () => {
    expect(miss([wrote(1, 50_000)])).toEqual(['first-call']);
    expect(miss([usage(1), wrote(2, 50_000, { model: 'opus-x' })])).toEqual(['model-switch']);
    expect(miss([usage(1), compaction(2), wrote(3, 50_000)])).toEqual(['compaction']);
    expect(miss([usage(1), wrote(2 + 400, 50_000)])).toEqual(['ttl-gap']);
    expect(folded([usage(1), wrote(2 + 3_700, 50_000)]).turns.at(-1)?.miss?.detail).toContain('1h 1m');
    expect(miss([usage(1), settings(2, { effort: 'low' }), settings(3, { effort: 'high' }), wrote(4, 50_000)])).toEqual(
      ['settings-change'],
    );
    expect(miss([usage(1), wrote(2, 50_000)])).toEqual(['unknown']);
  });

  test('a harness that states reads only misses when it read under half, with no inferred cause', () => {
    const codex = { cachePolicy: 'read-only' as const, reasoning: 0 };
    const events = [
      usage(1, { ...codex, sessionTotal: 1, cacheRead: 0 }),
      usage(2, { ...codex, sessionTotal: 2, cacheRead: 0 }),
    ];
    expect(miss(events)).toEqual(['unknown']);
    expect(folded(events).misses).toHaveLength(2);
  });
});

describe('reads, uses and the tables that bound them', () => {
  const read = (seconds: number, id: string, key = 'k') => [
    call(seconds, id, 'Read', '/a.ts', 80, key, { file: '/a.ts' }),
    result(seconds, id, 8_000),
  ];

  test('the same read again in one stretch of context is a repeat; after a compaction it starts over; a failed read is none', () => {
    const fold = folded([
      turn(1, 'started'),
      ...read(2, 'a'),
      ...read(3, 'b'),
      compaction(4),
      ...read(5, 'c'),
      call(6, 'd', 'Read', '/a.ts', 80, 'k'),
      result(6, 'd', 9, true),
    ]);
    expect(Object.values(fold.reads).map(row => [row.epoch, row.count])).toEqual([
      [0, 2],
      [1, 1],
    ]);
  });

  test('a large read nothing touched again is remembered until a call acts on the same file', () => {
    expect(folded(read(1, 'a')).big).toMatchObject([{ file: '/a.ts', touched: false }]);
    expect(
      folded([...read(1, 'a'), call(2, 'e', 'Edit', '/a.ts', 10, 'other', { file: '/a.ts' })]).big[0]?.touched,
    ).toBe(true);
  });

  test('a full table of reads drops the least repeated one and counts it; of large results, the largest are kept', () => {
    const lots = (count: number, bytes: (n: number) => number) =>
      Array.from({ length: count }, (_, n) => [
        call(n, `r${String(n)}`, 'Read', `/f${String(n)}.ts`, 80, `key${String(n)}`, { file: `/f${String(n)}.ts` }),
        result(n, `r${String(n)}`, bytes(n)),
      ]).flat();
    const reads = folded(lots(KEPT.reads + 2, () => 8_000));
    expect([Object.keys(reads.reads).length, reads.readsDropped]).toEqual([KEPT.reads, 2]);
    const big = folded(lots(KEPT.big + 3, n => 8_000 + n * 100));
    expect(big.big).toHaveLength(KEPT.big);
    expect(Math.min(...big.big.map(row => row.tokens))).toBe(Math.ceil((8_000 + 3 * 100) / 4));
  });

  test('counts MCP server and skill calls once per call id, and only the ferret’s own', () => {
    const fold = folded([
      call(1, 'x', 'mcp__Alpha-Srv__go'),
      call(2, 'x', 'mcp__Alpha-Srv__go'),
      call(3, 'y', 'Skill', 'My Skill'),
      call(4, 'z', 'mcp__alpha_srv__run'),
    ]);
    expect(fold.servers.alpha_srv).toMatchObject({ calls: 2, firstAt: T0 + 1_000, lastAt: T0 + 4_000 });
    expect(fold.skills.my_skill?.calls).toBe(1);
    const inherited = emptyFold();
    inherited.spendFromOffset = 99_000;
    expect(folded([call(1, 'q', 'mcp__a__b')], undefined, inherited).servers).toEqual({});
  });

  test('full tables leave a name out and say so; hostile names are never keys; remembered ids are bounded', () => {
    const many = Array.from({ length: KEPT.tools + 5 }, (_, n) => call(n, `c${String(n)}`, `tool${String(n)}`));
    const fold = folded([...many, call(1, '__proto__', 'constructor'), call(2, 'e', '__proto__')]);
    expect(Object.keys(fold.tools)).toHaveLength(KEPT.tools + 1);
    expect(fold.tools[OTHER_TOOLS]?.calls).toBe(7);
    const uses = folded(
      Array.from({ length: KEPT.uses + 1 }, (_, n) => call(n, `u${String(n)}`, `mcp__s${String(n)}__t`)),
    );
    expect(uses.usesFull).toBe(true);
    expect(Object.keys(uses.servers)).toHaveLength(KEPT.uses);
    expect(
      folded(Array.from({ length: KEPT.seen + 9 }, (_, n) => call(n, `s${String(n)}`, 'Bash'))).seenCalls,
    ).toHaveLength(KEPT.seen);
  });
});

describe('each call is booked to the sign-in in force at its time', () => {
  const timeline: LoginTimeline = {
    first: 'a',
    moves: [
      { at: T0 + 20_000, to: 'b' },
      { at: T0 + 40_000, to: 'c' },
    ],
  };
  const login = (fold: Fold) => Object.keys(fold.windows).map(key => key.split('|')[1]);

  test('a call before the first move runs on the first login, a call AT a move on the one it went to', () => {
    expect(login(folded([usage(10), usage(20), usage(45)], timeline)).sort()).toEqual(['a', 'b', 'c']);
  });

  test('a history that cannot be read is an explicit unknown login, and a bar in a name cannot split a key', () => {
    expect(login(folded([usage(1)]))).toEqual(['']);
    expect(login(folded([usage(1)], { first: 'x|y', moves: [] }))).toEqual(['x/y']);
  });

  test('a repeated record stays on the login its first record ran on', () => {
    const fold = folded([usage(10, { messageId: 'm' }), usage(30, { messageId: 'm', output: 5 })], timeline);
    expect(login(fold)).toEqual(['a']);
    expect(Object.values(fold.windows)).toEqual([{ calls: 1, micros: expect.any(Number) as number, unpricedCalls: 0 }]);
  });

  test('the cell cap drops the oldest buckets and says how far back it lost calls', () => {
    const events = Array.from({ length: KEPT.windowKeys + 3 }, (_, n) =>
      usage(n, { messageId: `m${String(n)}`, model: `model-${String(n)}` }),
    );
    const fold = folded(events);
    expect(Object.keys(fold.windows)).toHaveLength(KEPT.windowKeys);
    expect(fold.windowsEvictedThrough).toBe(Math.floor(T0 / 900_000) * 900_000);
    expect(fold.totals.calls).toBe(KEPT.windowKeys + 3);
  });

  test('a call older than the week is in the totals and in no window', () => {
    const fold = folded([usage(1), usage(9 * 86_400)]);
    expect(Object.keys(fold.windows)).toHaveLength(1);
    expect(fold.totals.calls).toBe(2);
  });
});

describe('the bounded state', () => {
  test('past its request-identity memory a fold refuses more money rather than evict an id', () => {
    const fold = folded(
      Array.from({ length: 4_000 }, (_, n) => usage(n, { messageId: `request-${String(n)}-${'x'.repeat(40)}` })),
    );
    expect(fold.accountingOverflow).toBe(true);
    expect(fold.totals.calls).toBeLessThan(4_000);
  });

  test('the growth curve is thinned by merging neighbours to the larger size, so no peak is lost', () => {
    const events = Array.from({ length: KEPT.points * 2 + 10 }, (_, n) =>
      usage(n, { messageId: `m${String(n)}`, contextTokens: n === 77 ? 999_999 : 1_000 }),
    );
    const fold = folded(events);
    expect(fold.growth.length).toBeLessThanOrEqual(KEPT.points + 10);
    expect(Math.max(...fold.growth.map(point => point[1]))).toBe(999_999);
  });

  test('turns beyond the kept rows live on in the totals and in the costliest few', () => {
    const events = Array.from({ length: KEPT.turns + 5 }, (_, n) => [
      turn(n * 2, 'started'),
      usage(n * 2 + 1, { messageId: `m${String(n)}`, output: n }),
    ]).flat();
    const fold = folded(events);
    expect(fold.turns).toHaveLength(KEPT.turns);
    expect(fold.totals.turns).toBe(KEPT.turns + 5);
    expect(fold.costly).toHaveLength(5);
  });
});
