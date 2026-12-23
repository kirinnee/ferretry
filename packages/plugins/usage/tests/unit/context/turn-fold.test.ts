import { describe, expect, test } from 'bun:test';
import {
  emptyFold,
  type FerretFold,
  KEPT_COMPACTIONS,
  KEPT_MISSES,
  KEPT_PENDING_CALLS,
  KEPT_POINTS,
  KEPT_TOOLS,
  KEPT_TURNS,
  OTHER_TOOLS,
} from '../../../daemon/lib/context/fold-state.ts';
import { estimatedTokens, isFileRead, serverOf } from '../../../daemon/lib/context/tool-kind.ts';
import { foldEvents } from '../../../daemon/lib/context/turn-fold.ts';
import { call, CATALOG, compaction, message, result, settings, turn, usage } from '../../support/context-fixtures.ts';
import type { ContextEvent } from '@ferretry/plugin-conversation/contract';

const run = (events: readonly ContextEvent[], fold: FerretFold = emptyFold()): FerretFold => {
  foldEvents(fold, events, CATALOG);
  return fold;
};

test('a copied compaction resets inherited context without charging a new compaction or turn', () => {
  const fold = emptyFold();
  fold.spendFromOffset = 5_000;
  run([message(1, 'user', 40), compaction(2, { tokensAfter: 100 })], fold);
  expect(fold.buckets.messages).toBe(100);
  expect(fold.compactionBetween).toBe(true);
  run([usage(6, { messageId: 'owned' })], fold);
  expect(fold.compactions).toEqual([]);
  expect(fold.totals).toMatchObject({ calls: 1, turns: 1 });
  expect(fold.sources.messages).toBeGreaterThan(0);
});

describe('folding a Claude-shaped conversation into turns', () => {
  const fold = run([
    message(0, 'user', 400),
    usage(1, {
      messageId: 'm1',
      output: 50,
      cacheRead: 0,
      cacheWrite: 9_000,
      cacheWrite5m: 9_000,
      contextTokens: 9_100,
    }),
    call(2, 'c1', 'Read', '/work/a.ts', 60),
    usage(2, {
      messageId: 'm1',
      output: 80,
      cacheRead: 0,
      cacheWrite: 9_000,
      cacheWrite5m: 9_000,
      contextTokens: 9_100,
    }),
    result(3, 'c1', 40_000),
    call(4, 'c2', 'Bash', 'bun test', 50),
    usage(4, {
      messageId: 'm2',
      cacheRead: 9_000,
      cacheWrite: 1_000,
      cacheWrite5m: 1_000,
      contextTokens: 19_100,
      output: 300,
    }),
    result(5, 'c2', 2_000, true),
    message(6, 'assistant', 800),
    turn(7, 'completed'),
    message(60, 'user', 100),
    usage(61, { messageId: 'm3', contextTokens: 19_300 }),
  ]);

  test('a person’s message opens a turn, and a reply written as several records is one request', () => {
    expect(fold.totals.turns).toBe(2);
    expect(fold.totals.calls).toBe(3);
    const [first, second] = fold.turns;
    expect(first).toMatchObject({ n: 1, calls: 2, out: 380, toolCalls: 2, ctxAfter: 19_100, lastModel: 'sonnet-x' });
    expect(second).toMatchObject({ n: 2, calls: 1, ctxBefore: 19_100, ctxAfter: 19_300 });
  });

  test('a turn’s input is split into what the cache served and what it did not', () => {
    const [first] = fold.turns;
    expect(first).toMatchObject({ inCache: 9_000, inNew: 100 + 9_000 + 100 + 1_000 });
    expect(fold.totals).toMatchObject({ inCache: 9_000 + 9_000, out: 380 + 200 });
  });

  test('a turn lasts from its first event to its last', () => {
    expect(fold.turns[0]).toMatchObject({
      startAt: Date.parse('2026-12-20T09:00:00.000Z'),
      endAt: Date.parse('2026-12-20T09:00:07.000Z'),
    });
  });

  test('prices each request and keeps the total', () => {
    expect(fold.totals.unpricedCalls).toBe(0);
    expect(fold.totals.costMicros).toBeGreaterThan(0);
    expect(fold.turns[0]?.costMicros).toBeGreaterThan(0);
  });

  test('keeps what a turn added by tool result, with the largest first and a file read told from a command', () => {
    const [first] = fold.turns;
    expect(first?.items).toEqual([
      { kind: 'file-read', label: 'Read /work/a.ts', tokens: { tokens: 10_000, estimated: true } },
      { kind: 'tool-result', label: 'Bash bun test', tokens: { tokens: 500, estimated: true } },
    ]);
    expect(first?.messageBytes).toBe(400 + 60 + 50 + 800);
  });

  test('counts tools, their errors and what they returned', () => {
    expect(fold.tools.Read).toEqual({ calls: 1, errors: 0, bytes: 40_000 });
    expect(fold.tools.Bash).toEqual({ calls: 1, errors: 1, bytes: 2_000 });
  });

  test('attributes each request’s input to what was in the context, the rest being the fixed load', () => {
    const total = fold.sources.fixed + fold.sources.fileReads + fold.sources.toolResults + fold.sources.messages;
    // The three requests billed 9,100 + 10,100 + 9,100 of input between them: every billed token has a source.
    expect(Math.round(total)).toBe(28_300);
    expect(fold.sources.fileReads).toBeGreaterThan(0);
    expect(fold.sources.toolResults).toBeGreaterThan(0);
    expect(fold.sources.messages).toBeGreaterThan(0);
    expect(fold.sources.fixed).toBeGreaterThan(0);
  });

  test('keeps the growth, the peak and the largest window', () => {
    expect(fold.growth.map(point => point[1])).toEqual([9_100, 19_100, 19_300]);
    expect(fold.peak).toEqual({ tokens: 19_300, window: 200_000, turn: 2 });
    expect(fold.window).toBe(200_000);
    expect(fold.ctx).toBe(19_300);
  });

  test('the first request of the ferret is its first-call miss; later ones read the cache', () => {
    expect(fold.turns[0]?.miss).toMatchObject({ reason: 'first-call', calls: 1 });
    expect(fold.misses).toHaveLength(1);
    expect(fold.turns[1]?.miss).toBeNull();
  });
});

describe('folding a Codex-shaped conversation', () => {
  test('carries model and harness settings across pages, preserving partial settings and pricing uncached input once', () => {
    const fold = run([settings(0, { model: 'gpt-x', harness: 'codex', effort: 'high' }), turn(0, 'started')]);
    run(
      [
        settings(1, { harness: 'codex', effort: 'low' }),
        usage(2, {
          harness: 'codex',
          cachePolicy: 'read-only',
          model: undefined,
          input: 100,
          cacheRead: 900,
          cacheWrite: 0,
          output: 20,
          reasoning: 5,
          sessionTotal: 1_020,
        }),
      ],
      fold,
    );
    expect(fold.turns[0]).toMatchObject({ models: ['gpt-x'], lastModel: 'gpt-x', inNew: 100, inCache: 900 });
    expect(fold.totals).toMatchObject({ calls: 1, costMicros: 350, unpricedCalls: 0 });
    run(
      [
        settings(3, { model: 'gpt-noreason', harness: 'codex' }),
        usage(4, {
          model: undefined,
          cachePolicy: 'read-only',
          input: 950,
          cacheRead: 50,
          cacheWrite: 0,
          sessionTotal: 2_220,
        }),
      ],
      fold,
    );
    expect(fold.turns[0]?.miss).toMatchObject({ reason: 'model-switch' });
    expect(fold.last).toMatchObject({ model: 'gpt-noreason', harness: 'codex', writeKnown: false });
  });

  const codex = (seconds: number, total: number, extra = {}) =>
    usage(seconds, {
      model: 'gpt-x',
      cacheWrite: undefined,
      cacheWrite5m: undefined,
      cacheWrite1h: undefined,
      sessionTotal: total,
      input: 500,
      cacheRead: 9_500,
      output: 100,
      contextTokens: 10_100,
      ...extra,
    });

  test('turn markers open and close turns, and a record whose running total did not move is no request', () => {
    const fold = run([
      turn(0, 'started'),
      codex(1, 10_100),
      codex(2, 10_100),
      codex(3, 20_300),
      turn(4, 'completed'),
      message(5, 'user', 10),
      turn(6, 'started'),
      codex(7, 30_500, { cacheRead: 100, input: 9_900 }),
      turn(8, 'aborted'),
    ]);
    expect(fold.totals).toMatchObject({ turns: 2, calls: 3 });
    // A person’s message never opens a turn where the harness writes its own markers.
    expect(fold.turns.map(item => item.calls)).toEqual([2, 1]);
    expect(fold.open).toBe(false);
    expect(fold.turns[1]?.miss).toMatchObject({ reason: 'unknown' });
  });

  test('a harness that states no cache write is read by cache reads alone', () => {
    const fold = run([turn(0, 'started'), codex(1, 1, { cacheRead: 100, input: 9_900 })]);
    expect(fold.turns[0]?.miss).toMatchObject({ reason: 'first-call' });
    expect(fold.turns[0]?.inNew).toBe(9_900);
  });
});

describe('what interrupts the cache', () => {
  test('a compaction between two requests is the reason for the miss that follows, and it resets what the context holds', () => {
    const fold = run([
      message(0, 'user', 10),
      usage(1, { contextTokens: 50_000 }),
      call(2, 'c1', 'Read', '/a', 10),
      result(3, 'c1', 8_000),
      compaction(4, { trigger: 'auto', tokensBefore: 50_000, tokensAfter: 6_000 }),
      usage(5, { cacheRead: 0, cacheWrite: 6_000, cacheWrite5m: 6_000, contextTokens: 6_100 }),
    ]);
    expect(fold.turns[0]).toMatchObject({ compacted: true, miss: { reason: 'compaction', calls: 1 } });
    expect(fold.compactions).toEqual([
      { at: Date.parse('2026-12-20T09:00:04.000Z'), turn: 1, trigger: 'auto', before: 50_000, after: 6_000 },
    ]);
    expect(fold.buckets).toEqual({ fileReads: 0, toolResults: 0, messages: 6_000 });
  });

  test('a compaction with no sizes records none, and a summary seeds the context', () => {
    const fold = run([compaction(1), compaction(2, { trigger: 'manual', tokensAfter: 800 })]);
    expect(fold.compactions.map(item => [item.trigger, item.before, item.after])).toEqual([
      [null, null, null],
      ['manual', null, 800],
    ]);
    expect(fold.buckets.messages).toBe(800);
  });

  test('a settings record that changes model, effort or tier is the reason; the first one changes nothing', () => {
    const fold = run([
      message(0, 'user', 10),
      settings(0, { model: 'sonnet-x', effort: 'high' }),
      usage(1, { cacheRead: 9_000 }),
      settings(2, { model: 'sonnet-x', effort: 'high' }),
      usage(3, { cacheRead: 9_000 }),
      settings(4, { model: 'sonnet-x', effort: 'low' }),
      usage(5, { cacheRead: 0, cacheWrite: 9_000, cacheWrite5m: 9_000 }),
    ]);
    expect(fold.turns[0]?.miss).toMatchObject({ reason: 'settings-change', calls: 1 });
  });

  test('a turn keeps the reason of its largest miss and counts them all', () => {
    const missed = (seconds: number, write: number) =>
      usage(seconds, { model: 'opus-x', cacheRead: 100, cacheWrite: write, cacheWrite5m: write, input: 10 });
    const fold = run([
      message(0, 'user', 10),
      usage(1),
      usage(2, { model: 'opus-x', cacheRead: 100, cacheWrite: 9_000, cacheWrite5m: 9_000 }),
      missed(3, 20_000),
      usage(4, { model: 'sonnet-x', cacheRead: 100, cacheWrite: 5_000, cacheWrite5m: 5_000 }),
    ]);
    expect(fold.turns[0]?.miss).toMatchObject({ reason: 'unknown', calls: 3 });
    expect(fold.turns[0]?.miss?.size).toBe(20_000);
    expect(fold.turns[0]?.models).toEqual(['sonnet-x', 'opus-x']);
  });
});

describe('what is missing is never made up', () => {
  test('a request with no price is counted as unpriced with the reason, and costs nothing in the total', () => {
    const fold = run([message(0, 'user', 1), usage(1, { model: 'mystery' }), usage(2, { model: 'mystery' })]);
    expect(fold.totals).toMatchObject({ calls: 2, unpricedCalls: 2, costMicros: 0 });
    expect(fold.totals.costWhy).toBe('no price for mystery in the rate catalog at that time');
    expect(fold.turns[0]).toMatchObject({ unpricedCalls: 2, costMicros: 0 });
  });

  test('a repeated record replaces a known price with an explicit unpriced call', () => {
    const fold = run([
      message(0, 'user', 1),
      usage(1, { messageId: 'm', output: 10 }),
      usage(1, { messageId: 'm', output: 20, model: 'mystery' }),
    ]);
    expect(fold.totals.calls).toBe(1);
    expect(fold.last?.costMicros).toBeUndefined();
    expect(fold.totals).toMatchObject({ calls: 1, costMicros: 0, unpricedCalls: 1, out: 20 });
    expect(fold.turns[0]).toMatchObject({ costMicros: 0, unpricedCalls: 1, out: 20 });
  });

  test('missing counters stay partial; an owned request without time has unknown price', () => {
    const noInstant = { ...usage(5), at: undefined } as unknown as ContextEvent;
    const noResultAt = { ...result(9, 'ghost', 4_000), at: undefined } as unknown as ContextEvent;
    const fold = run([
      message(0, 'user', 1),
      usage(1, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }),
      usage(2, { input: undefined, output: undefined, cacheRead: undefined, cacheWrite: undefined }),
      usage(5),
      noResultAt,
      { ...call(6, 'c', 'Read'), at: undefined } as unknown as ContextEvent,
    ]);
    expect(fold.totals.calls).toBe(1);
    expect(fold.growth[0]?.[0]).toBe(Date.parse('2026-12-20T09:00:05.000Z'));
    expect(fold.tools[OTHER_TOOLS]).toEqual({ calls: 0, errors: 0, bytes: 4_000 });
    expect(fold.turns[0]?.items[0]).toMatchObject({ label: 'A tool result' });
    const unknown = run([noInstant]);
    expect(unknown.totals.calls).toBe(1);
    expect(unknown.totals.unpricedCalls).toBe(1);
    expect(unknown.growth).toEqual([]);
    expect(unknown.accountingDoubt).toBeUndefined();
  });

  test('a request with no turn open opens one of its own, and a turn end with none open changes nothing', () => {
    const fold = run([turn(0, 'completed'), usage(5), usage(6)]);
    expect(fold.totals.turns).toBe(1);
    expect(fold.turns[0]).toMatchObject({ calls: 2 });
  });

  test('a result of no size adds no item, and a harness message does not open a turn', () => {
    const fold = run([message(0, 'user', 5, true), call(1, 'c', 'Bash', 'ls'), result(2, 'c', 0)]);
    expect(fold.totals.turns).toBe(0);
    expect(fold.turns).toEqual([]);
    expect(fold.tools.Bash).toEqual({ calls: 1, errors: 0, bytes: 0 });
    run([message(0, 'user', 5), call(1, 'c', 'Bash'), result(2, 'c', 0)]);
  });

  test('a message or tool call before any turn is counted into the context but into no turn', () => {
    const fold = run([message(0, 'assistant', 40), call(1, 'c', 'Bash', undefined, 40)]);
    expect(fold.buckets.messages).toBe(20);
    expect(fold.turns).toEqual([]);
  });
});

describe('canonical requests across the entire transcript', () => {
  test('a replacement corrects context, peak, cache markers and input attribution along with financial figures', () => {
    const fold = run([
      usage(1, {
        messageId: 'changed',
        input: 100,
        cacheRead: 0,
        cacheWrite: 9_000,
        cacheWrite5m: 9_000,
        contextTokens: 9_100,
        output: 80,
      }),
    ]);
    expect(fold.misses).toHaveLength(1);
    run(
      [usage(2, { messageId: 'changed', input: 10, cacheRead: 90, cacheWrite: 0, contextTokens: 100, output: 5 })],
      fold,
    );
    expect(fold.totals).toMatchObject({ calls: 1, inNew: 10, inCache: 90, out: 5, costMicros: 132 });
    expect(fold.ctx).toBe(100);
    expect(fold.peak?.tokens).toBe(100);
    expect(fold.growth.map(point => point[1])).toEqual([100]);
    expect(fold.turns[0]?.ctxAfter).toBe(100);
    expect(fold.turns[0]?.miss).toBeNull();
    expect(fold.misses).toEqual([]);
    expect(Object.values(fold.sources).reduce((sum, value) => sum + value, 0)).toBeCloseTo(100);
  });

  test('zero-input calls can be replaced without retaining output or losing source attribution', () => {
    const fold = run([usage(1, { messageId: 'zero', input: 0, cacheRead: 0, output: 10, contextTokens: 0 })]);
    run([usage(2, { messageId: 'zero', input: 100, cacheRead: 0, output: 0, contextTokens: 100 })], fold);
    expect(fold.totals).toMatchObject({ calls: 1, inNew: 100, inCache: 0, out: 0, costMicros: 300 });
    expect(Object.values(fold.sources).reduce((sum, value) => sum + value, 0)).toBe(100);
  });

  test('legacy Codex copied history uses original birth and retains the first live request only', () => {
    const fold = emptyFold();
    fold.spendFromOffset = undefined;
    fold.ownerCreatedAt = usage(5).at;
    const codex = { harness: 'codex', cachePolicy: 'read-only' as const, model: 'gpt-x', cacheWrite: 0, output: 20 };
    run(
      [
        usage(1, { ...codex, input: 100, cacheRead: 900, sessionTotal: 1_020 }),
        usage(6, { ...codex, input: 200, cacheRead: 800, sessionTotal: 2_040 }),
      ],
      fold,
    );
    expect(fold.carriedCalls).toBe(1);
    expect(fold.accountingDoubt).toBeUndefined();
    expect(fold.totals).toMatchObject({ calls: 1, inNew: 200, inCache: 800, out: 20, costMicros: 440 });
  });

  test('missing birth or a usage timestamp crossing backwards over birth refuses only this fold', () => {
    const noBirth = emptyFold();
    noBirth.spendFromOffset = undefined;
    run([usage(6)], noBirth);
    expect(noBirth.accountingDoubt).toContain('creation time');
    const backwards = emptyFold();
    backwards.spendFromOffset = undefined;
    backwards.ownerCreatedAt = usage(5).at;
    run([usage(6), usage(1)], backwards);
    expect(backwards.accountingDoubt).toContain('backwards');
    const ordinary = emptyFold();
    ordinary.spendFromOffset = undefined;
    ordinary.ownerCreatedAt = usage(0).at;
    run([usage(1), usage(6)], ordinary);
    expect(ordinary.accountingDoubt).toBeUndefined();
    expect(ordinary.totals.calls).toBe(2);
    expect(ordinary.carriedCalls).toBe(0);
  });

  test('an interleaved smaller replacement corrects every token category and cost in its original turn across saved pages', () => {
    const fold = run([
      message(0, 'user', 1),
      usage(1, { messageId: 'first', input: 100, cacheRead: 900, cacheWrite: 1_000, cacheWrite5m: 1_000, output: 80 }),
      message(2, 'user', 1),
      usage(3, { messageId: 'second', input: 1_000, cacheRead: 0, output: 50 }),
    ]);
    const saved = JSON.parse(JSON.stringify(fold)) as FerretFold;
    run(
      [usage(4, { messageId: 'first', input: 10, cacheRead: 20, cacheWrite: 30, cacheWrite5m: 30, output: 5 })],
      saved,
    );
    expect(saved.totals).toMatchObject({ turns: 2, calls: 2, inCache: 20, inNew: 1_040, out: 55, costMicros: 3_974 });
    expect(saved.turns[0]).toMatchObject({ calls: 1, inCache: 20, inNew: 40, out: 5, costMicros: 224 });
    expect(saved.turns[1]).toMatchObject({ calls: 1, inCache: 0, inNew: 1_000, out: 50, costMicros: 3_750 });
    expect(saved.last?.messageId).toBe('second');
    run([usage(5, { messageId: 'first', model: 'mystery', input: 1, cacheRead: 0, output: 2 })], saved);
    expect(saved.totals).toMatchObject({
      calls: 2,
      inNew: 1_001,
      inCache: 0,
      out: 52,
      costMicros: 3_750,
      unpricedCalls: 1,
    });
    expect(saved.totals.costWhy).toContain('mystery');
    run([usage(6, { messageId: 'first', input: 1, cacheRead: 0, output: 1 })], saved);
    expect(saved.totals).toMatchObject({ calls: 2, inNew: 1_001, out: 51, costMicros: 3_768, unpricedCalls: 0 });
    expect(saved.totals.costWhy).toBeUndefined();
    expect(saved.turns[0]?.costWhy).toBeUndefined();
  });

  test('a request identity outlives an evicted turn; hostile object member names remain ordinary ids', () => {
    // The turn is evicted by later turns that made no request: a record is kept for the newest ~115 requests only (a request
    // 300 requests back is a declared gap, see long-ferret.test.ts), so the turns are the ones that go.
    const events: ContextEvent[] = [usage(0, { messageId: '__proto__', output: 100 })];
    for (let n = 1; n <= KEPT_TURNS; n += 1) events.push(turn(n * 2, 'started'));
    const fold = run(events);
    expect(fold.turns.some(row => row.calls > 0)).toBe(false);
    const before = fold.totals.costMicros;
    run([usage(1_000, { messageId: '__proto__', output: 10 })], fold);
    expect(fold.totals.calls).toBe(1);
    expect(fold.totals.out).toBe(10);
    expect(fold.totals.costMicros).toBe(before - 1_350);
    expect(Object.getPrototypeOf(fold.requests)).toBe(Object.prototype);
  });

  test('a trusted copied prefix seeds context and tools without becoming the new ferret’s tokens or cost', () => {
    const fold = emptyFold();
    fold.spendFromOffset = 5_000;
    run(
      [
        message(0, 'user', 40),
        usage(1, { messageId: 'inherited', contextTokens: 8_000 }),
        call(2, 'read', 'Read', '/invented/file'),
        result(3, 'read', 400),
        message(5, 'user', 40),
        usage(6, { messageId: 'fresh', input: 50, cacheRead: 8_000, output: 30 }),
        usage(7, { messageId: 'inherited', output: 80, contextTokens: 8_000 }),
      ],
      fold,
    );
    expect(fold.totals).toMatchObject({
      turns: 1,
      calls: 1,
      inNew: 50,
      inCache: 8_000,
      out: 30,
      unpricedCalls: 0,
      costMicros: 3_000,
    });
    expect(fold.turns[0]?.ctxBefore).toBe(8_000);
    expect(fold.growth.map(point => point[1])).toEqual([8_000, 9_100]);
    expect(fold.tools.Read?.bytes).toBe(400);
  });

  test('capacity refuses further accounting instead of losing old identities', () => {
    const fold = run([
      usage(1, { messageId: 'kept' }),
      usage(2, { messageId: 'x'.repeat(600_000) }),
      usage(3, { messageId: 'never' }),
    ]);
    expect(fold.accountingOverflow).toBe(true);
    expect(fold.canonicalBytes).toBeLessThanOrEqual(512 * 1024);
    expect(Object.keys(fold.requests)).toEqual(['request:kept']);
    expect(fold.totals.calls).toBe(1);
  });
});

describe('the fold stays bounded however long the transcript is', () => {
  test('keeps the newest turns, the newest misses and compactions, and totals that outlive them', () => {
    const events: ContextEvent[] = [];
    for (let n = 0; n < KEPT_TURNS + 20; n += 1) events.push(turn(n * 1_000, 'started'), usage(n * 1_000 + 1));
    const fold = run(events);
    expect(fold.turns).toHaveLength(KEPT_TURNS);
    expect(fold.turns[0]?.n).toBe(21);
    expect(fold.totals.turns).toBe(KEPT_TURNS + 20);
    expect(fold.totals.calls).toBe(KEPT_TURNS + 20);

    const many: ContextEvent[] = [];
    for (let n = 0; n < KEPT_MISSES + 5; n += 1)
      many.push(usage(n * 700, { cacheRead: 0, cacheWrite: 9_000, cacheWrite5m: 9_000 }), compaction(n * 700 + 1));
    const missed = run(many);
    expect(missed.misses).toHaveLength(KEPT_MISSES);
    expect(missed.compactions).toHaveLength(Math.min(KEPT_COMPACTIONS, KEPT_MISSES + 5));
  });

  test('thins a long growth series by merging neighbours and keeping the larger, so no peak is lost', () => {
    const events: ContextEvent[] = [];
    for (let n = 0; n < KEPT_POINTS * 2 + 4; n += 1)
      events.push(usage(n + 1, { contextTokens: n === 7 ? 150_000 : 1_000 + n }));
    const fold = run(events);
    expect(fold.growth.length).toBeLessThan(KEPT_POINTS * 2);
    expect(Math.max(...fold.growth.map(point => point[1]))).toBe(150_000);
    expect(fold.peak?.tokens).toBe(150_000);
  });

  test('keeps the most tools it may, folding the rest under one name, and forgets the oldest pending calls', () => {
    const events: ContextEvent[] = [message(0, 'user', 1)];
    for (let n = 0; n < KEPT_TOOLS + 3; n += 1) events.push(call(n + 1, `c${String(n)}`, `tool-${String(n)}`));
    const fold = run(events);
    expect(Object.keys(fold.tools)).toHaveLength(KEPT_TOOLS + 1);
    expect(fold.tools[OTHER_TOOLS]?.calls).toBe(3);

    const pending: ContextEvent[] = [];
    for (let n = 0; n < KEPT_PENDING_CALLS + 5; n += 1) pending.push(call(n, `p${String(n)}`, 'Bash'));
    const held = run(pending);
    expect(Object.keys(held.pending)).toHaveLength(KEPT_PENDING_CALLS);
    expect(held.pending.p0).toBeUndefined();
  });

  test('shows a result of a tool that overflowed into the shared row', () => {
    const events: ContextEvent[] = [];
    for (let n = 0; n < KEPT_TOOLS + 1; n += 1) events.push(call(n, `c${String(n)}`, `tool-${String(n)}`));
    events.push(result(1_000, `c${String(KEPT_TOOLS)}`, 400));
    const fold = run(events);
    expect(fold.tools[OTHER_TOOLS]?.bytes).toBe(400);
  });
});

describe('the pieces the fold reads tools by', () => {
  test('estimates tokens from bytes, names an MCP server, and tells a file read from any other call', () => {
    expect(estimatedTokens(401)).toBe(101);
    expect(serverOf('mcp__claude-artifacts__publish_version')).toBe('claude-artifacts');
    expect(serverOf('Read')).toBeNull();
    expect(isFileRead('Read')).toBe(true);
    expect(isFileRead('view_file')).toBe(true);
    expect(isFileRead('terminal_read')).toBe(false);
  });
});

describe('names a transcript chooses are never trusted as keys', () => {
  test('a tool or call named like an object’s own members is counted under the shared row and never changes a prototype', () => {
    const fold = run([
      message(0, 'user', 1),
      call(1, '__proto__', '__proto__'),
      result(2, '__proto__', 400),
      call(3, 'c', 'constructor'),
      result(4, 'c', 200),
    ]);
    expect(Object.hasOwn(fold.tools, '__proto__')).toBe(false);
    expect(fold.tools[OTHER_TOOLS]).toEqual({ calls: 2, errors: 0, bytes: 600 });
    expect(Object.getPrototypeOf(fold.tools)).toBe(Object.prototype);
    expect(Object.getPrototypeOf(fold.pending)).toBe(Object.prototype);
    expect(Object.keys(fold.pending)).toEqual([]);
  });
});

for (const harness of ['claude-code', 'codex']) {
  test(`${harness}: incomplete required counters are never priced as zero beside a good request`, () => {
    // Arrange
    const subject = emptyFold();
    const good = usage(1, { harness, reasoning: 0, messageId: 'good' });
    const bad = usage(2, { harness, input: undefined, reasoning: 0, messageId: 'incomplete' });
    // Act
    foldEvents(subject, [good, bad], CATALOG);
    // Assert
    expect(subject.incompleteUsage).toBe(true);
    expect(subject.totals.calls).toBe(1);
    expect(Object.keys(subject.requests)).toEqual(['request:good']);
  });
}

test('a trusted receipt owns an undated copied request independently of pricing and chart time', () => {
  // Arrange
  const subject = emptyFold();
  subject.spendFromOffset = 200;
  // Act
  foldEvents(subject, [usage(1, { at: undefined, offset: 0 }), usage(2, { offset: 100 })], CATALOG);
  // Assert
  expect(subject.accountingDoubt).toBeUndefined();
  expect(subject.carriedCalls).toBe(2);
  expect(subject.totals.calls).toBe(0);
  expect(subject.growth).toHaveLength(1);
});

test('a missing Codex running total cannot turn restated usage into another priced request', () => {
  // Arrange
  const subject = emptyFold();
  const good = usage(1, { cachePolicy: 'read-only', reasoning: 0, messageId: 'good' });
  const incomplete = usage(2, {
    cachePolicy: 'read-only',
    reasoning: 0,
    sessionTotal: undefined,
    messageId: 'unknown',
  });
  // Act
  foldEvents(subject, [good, incomplete], CATALOG);
  // Assert
  expect(subject.incompleteUsage).toBe(true);
  expect(subject.totals.calls).toBe(1);
});

test('copied calls and their replacements never enter the billed-input source totals', () => {
  // Arrange
  const subject = emptyFold();
  subject.spendFromOffset = 50;
  // Act
  foldEvents(
    subject,
    [
      usage(1, { offset: 0, messageId: 'copied' }),
      usage(2, { offset: 100, messageId: 'owned' }),
      usage(3, { offset: 200, messageId: 'copied', input: 500 }),
    ],
    CATALOG,
  );
  // Assert
  expect(subject.totals.calls).toBe(1);
  expect(Object.values(subject.sources).reduce((total, n) => total + n, 0)).toBe(9100);
  expect(subject.totals.inCache + subject.totals.inNew).toBe(9100);
});

describe('the cache writes a fold keeps apart from uncached input', () => {
  test('counts every write in the totals, and takes back a replaced request’s', () => {
    const fold = run([
      usage(1, { messageId: 'w1', input: 100, cacheRead: 0, cacheWrite: 900, contextTokens: 1_000, output: 5 }),
      usage(2, { messageId: 'w2', input: 10, cacheRead: 900, cacheWrite: 40, contextTokens: 950, output: 5 }),
    ]);
    expect(fold.totals).toMatchObject({ calls: 2, inNew: 1_050, inWrite: 940 });

    run([usage(3, { messageId: 'w2', input: 10, cacheRead: 900, cacheWrite: 0, contextTokens: 910, output: 5 })], fold);
    expect(fold.totals).toMatchObject({ calls: 2, inNew: 1_010, inWrite: 900 });
  });

  test('stays unknown on a fold kept before the field, rather than counting only the calls read since', () => {
    const fold = emptyFold();
    delete fold.totals.inWrite;
    run(
      [usage(1, { messageId: 'w1', input: 100, cacheRead: 0, cacheWrite: 900, contextTokens: 1_000, output: 5 })],
      fold,
    );

    expect(fold.totals.inWrite).toBeUndefined();
    expect(fold.totals.inNew).toBe(1_000);
  });

  test('is on no turn row: a turn keeps its own figures as before', () => {
    const fold = run([message(0, 'user', 10), usage(1, { messageId: 'w1', cacheWrite: 900 })]);

    expect(fold.turns[0]).not.toHaveProperty('inWrite');
  });
});
