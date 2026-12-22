import { describe, expect, test } from 'bun:test';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { ContextEvent } from '@ferretry/plugin-conversation/contract';
import { ContextAnalysisSchema, type ContextMember } from '../../../contract/index.ts';
import {
  assembleContext,
  COMPACTIONS_SHOWN,
  COSTLIEST_SHOWN,
  type Folded,
  GROWTH_SERIES_SHOWN,
  TURNS_SHOWN,
} from '../../../daemon/lib/context/assemble.ts';
import { emptyFold, KEPT_TURNS } from '../../../daemon/lib/context/fold-state.ts';
import { fixedLoadOf } from '../../../daemon/lib/context/fixed-load.ts';
import { foldEvents } from '../../../daemon/lib/context/turn-fold.ts';
import { call, CATALOG, compaction, message, result, T0, turn, usage } from '../../support/context-fixtures.ts';

const id = (name: string): FerretId => name as FerretId;

const folded = (name: string, events: readonly ContextEvent[]): Folded => {
  const fold = emptyFold();
  foldEvents(fold, events, CATALOG);
  const member: ContextMember = {
    id: id(name),
    name,
    harness: 'claude-code',
    status: 'read',
    turns: fold.totals.turns,
    calls: fold.totals.calls,
  };
  return { member, fold };
};

const assemble = (members: readonly Folded[], partial: Parameters<typeof assembleContext>[0]['partial'] = null) =>
  assembleContext({
    ferret: id('lead'),
    scope: 'pack',
    now: T0 + 3_600_000,
    folded: members,
    partial,
    resultBytes: new Map(),
    packs: [],
    fixedLoad: fixedLoadOf({
      ferret: id('lead'),
      harness: 'claude-code',
      fold: undefined,
      status: 'read',
      launch: undefined,
      why: 'No launch record',
    }),
  });

const lead = (): Folded =>
  folded('lead', [
    message(0, 'user', 400),
    usage(1, { cacheRead: 0, cacheWrite: 9_000, cacheWrite5m: 9_000, contextTokens: 9_100, messageId: 'a' }),
    call(2, 'c1', 'Read', '/work/a.ts'),
    result(3, 'c1', 40_000),
    call(4, 'c2', 'mcp__srv__fetch', 'https://x.test/a'),
    result(5, 'c2', 4_000, true),
    usage(6, { cacheRead: 9_000, contextTokens: 19_100, messageId: 'b', output: 600 }),
    compaction(7, { trigger: 'auto', tokensBefore: 19_100, tokensAfter: 3_000 }),
    message(8, 'assistant', 2_000),
    turn(9, 'completed'),
  ]);

describe('assembling the Context answer', () => {
  const answer = assemble([lead()]);

  test('is a document the contract accepts', () => {
    expect(() => ContextAnalysisSchema.parse(answer)).not.toThrow();
    expect(answer.estimatedFields).toContain('tools[].returned');
  });

  test('answers commands: the groups that ran, and with the rest they add up to the input cost the page shows', () => {
    const { parts } = lead().fold.totals;
    const input = parts.cached + parts.rebuilt + parts.fresh;
    expect(input).toBeGreaterThan(0);
    expect(answer.commands.inputUsdMicros).toBe(input);
    expect(answer.commands.rows.map(row => row.group).sort()).toEqual(['mcp', 'read']);
    const explained = answer.commands.rows.reduce((sum, row) => sum + (row.usdFirst ?? 0) + (row.usdCarried ?? 0), 0);
    expect(explained + answer.commands.otherInputUsdMicros).toBe(input);
    expect(answer.estimatedFields).toContain('commands.rows[].usdFirst');
  });

  test('a ferret not read to its end makes its commands a floor and says why', () => {
    const cut = lead();
    const partial = assemble([{ ...cut, member: { ...cut.member, status: 'partial', note: 'Not read to its end.' } }]);
    expect(partial.commands.partial).toEqual({ why: 'Not read to its end.' });
  });

  test('totals what was billed, what the cache served and what it cost', () => {
    expect(answer.kpis).toMatchObject({
      ferrets: 1,
      turns: 1,
      calls: 2,
      tokensIn: 9_100 + 9_000 + 100,
      tokensInNew: 9_100 + 100,
      tokensOut: 200 + 600,
      cacheHitPercent: 49.5,
      inPerTurn: 18_200,
      wallMs: 9_000,
    });
    expect(answer.kpis.cost.usdMicros).toBeGreaterThan(0);
    expect(answer.kpis.cost.unpricedCalls).toBe(0);
    expect(answer.kpis.cost).not.toHaveProperty('why');
    expect<unknown>(answer.kpis.peak).toEqual({ tokens: 19_100, window: 200_000, ferret: 'lead', turn: 1 });
  });

  test('one row per turn: its input split, its latency, what it added and why the cache missed', () => {
    const [row] = answer.turns;
    expect(answer.turnsTotal).toBe(1);
    expect(row).toMatchObject({
      ferret: 'lead',
      n: 1,
      calls: 2,
      inCache: 9_000,
      inNew: 9_200,
      out: 800,
      hitPercent: 49.5,
      durationMs: 9_000,
      model: 'sonnet-x',
      models: 1,
      contextAfter: 19_100,
      contextWindow: 200_000,
      added: 19_100,
      compacted: true,
      toolCalls: 2,
      miss: { reason: 'first-call', calls: 1 },
    });
    expect(row?.items.map(item => item.label)).toEqual([
      'Read /work/a.ts',
      'mcp__srv__fetch https://x.test/a',
      'Messages',
    ]);
    expect(row?.items.every(item => item.tokens.estimated)).toBe(true);
  });

  test('says where each compaction fell and the sizes the harness recorded', () => {
    expect<unknown>(answer.compactions).toEqual([
      { ferret: 'lead', at: '2026-12-20T09:00:07.000Z', turn: 1, trigger: 'auto', before: 19_100, after: 3_000 },
    ]);
  });

  test('ranks tools by what they returned, names their MCP server and flags errors', () => {
    expect(answer.tools).toEqual([
      {
        tool: 'Read',
        server: null,
        calls: 1,
        errors: 0,
        returned: { tokens: 10_000, estimated: true },
        sharePercent: 90.9,
      },
      {
        tool: 'mcp__srv__fetch',
        server: 'srv',
        calls: 1,
        errors: 1,
        returned: { tokens: 1_000, estimated: true },
        sharePercent: 9.1,
      },
    ]);
  });

  test('says where the billed input went, in shares that add to 100', () => {
    const sources = answer.inputSources;
    expect(sources.map(row => row.source)).toEqual(['fixed', 'file-reads', 'tool-results', 'messages']);
    expect(sources.reduce((sum, row) => sum + row.sharePercent, 0)).toBe(100);
    expect(sources.every(row => row.tokens.estimated)).toBe(true);
  });

  test('draws one growth series per ferret and marks the misses', () => {
    expect(answer.growth.window).toBe(200_000);
    expect<unknown>(answer.growth.series).toEqual([
      {
        ferret: 'lead',
        points: [
          [T0 + 1_000, 9_100],
          [T0 + 6_000, 19_100],
        ],
      },
    ]);
    expect<unknown>(answer.growth.misses).toEqual([{ ferret: 'lead', t: T0 + 1_000, tokens: 9_100 }]);
    expect(answer.growth.omittedSeries).toBe(0);
    expect(answer.compactionsTotal).toBe(answer.compactions.length);
  });
});

describe('a whole pack', () => {
  test('adds the ferrets up, orders turns by when they began and says which ferret peaked', () => {
    const helper = folded('helper', [
      message(100, 'user', 10),
      usage(101, { contextTokens: 120_000, contextWindow: 1_000_000, cacheRead: 100, input: 119_900 }),
    ]);
    const answer = assemble([lead(), helper]);
    expect(answer.kpis).toMatchObject({ ferrets: 2, turns: 2, calls: 3 });
    expect(answer.kpis.peak).toMatchObject({ ferret: 'helper', tokens: 120_000, window: 1_000_000 });
    expect(answer.growth.window).toBe(1_000_000);
    expect<unknown>(answer.turns.map(row => row.ferret)).toEqual(['lead', 'helper']);
    expect<unknown>(answer.members.map(member => member.id)).toEqual(['lead', 'helper']);
  });

  test('shows the newest turns when there are more than a page, and still counts them all', () => {
    const events = (name: number): ContextEvent[] => {
      const out: ContextEvent[] = [];
      for (let n = 0; n < KEPT_TURNS; n += 1) out.push(turn(name + n * 10, 'started'), usage(name + n * 10 + 1));
      return out;
    };
    const answer = assemble([folded('a', events(0)), folded('b', events(5))]);
    expect(answer.turns).toHaveLength(TURNS_SHOWN);
    expect(answer.turnsTotal).toBe(KEPT_TURNS * 2);
  });
});

describe('what is missing is said, not zeroed', () => {
  test('counts unpriced calls and says why the first had no price', () => {
    const answer = assemble([
      folded('lead', [message(0, 'user', 1), usage(1, { model: 'mystery' }), usage(2, { model: 'mystery' })]),
    ]);
    expect(answer.kpis.cost).toEqual({
      usdMicros: 0,
      unpricedCalls: 2,
      why: 'no price for mystery in the rate catalog at that time',
    });
    expect(answer.turns[0]).toMatchObject({
      costUsdMicros: null,
      costWhy: '2 of 2 calls have no price: no price for mystery in the rate catalog at that time',
    });
  });

  test('a turn that billed no input has no hit rate, and a ferret that read nothing has no numbers at all', () => {
    const answer = assemble([
      folded('lead', [
        message(0, 'user', 1),
        usage(1, { input: 0, cacheRead: 0, cacheWrite: 0, output: 50, contextTokens: undefined }),
      ]),
      folded('quiet', []),
    ]);
    expect(answer.turns[0]).toMatchObject({ hitPercent: null, contextAfter: 0 });
    expect<unknown>(answer.growth.series.map(series => series.ferret)).toEqual(['lead']);
    const empty = assemble([folded('quiet', [])]);
    expect(empty.kpis).toMatchObject({
      turns: 0,
      calls: 0,
      tokensIn: 0,
      cacheHitPercent: null,
      inPerTurn: null,
      peak: null,
      wallMs: null,
    });
    expect(empty.inputSources).toEqual([]);
    expect(empty.tools).toEqual([]);
    expect(empty.growth.window).toBeNull();
  });

  test('carries a partial answer’s sentence and counts through unchanged', () => {
    const partial = { why: 'A read limit was reached.', readFerrets: 1, ofFerrets: 3 };
    expect(assemble([lead()], partial).partial).toEqual(partial);
    expect(assemble([lead()]).partial).toBeNull();
  });

  test('a turn with a call that never stated its context has no growth to show', () => {
    const fold = emptyFold();
    foldEvents(fold, [message(0, 'user', 1), compaction(1)], CATALOG);
    const answer = assemble([
      { fold, member: { id: id('x'), name: 'x', harness: 'codex', status: 'read', turns: 1, calls: 0 } },
    ]);
    expect(answer.turns).toEqual([]);
    expect(answer.compactions[0]).toMatchObject({ trigger: null, before: null, after: null });
  });
});

describe('a pack of hundreds of ferrets', () => {
  /** A ferret whose context grew to `peak`, with a cache miss on its first request and one compaction. */
  const ferret = (name: string, peak: number, at: number): Folded =>
    folded(name, [
      message(at, 'user', 10),
      usage(at + 1, {
        cacheRead: 0,
        cacheWrite: 9_000,
        cacheWrite5m: 9_000,
        contextTokens: 9_000,
        messageId: `${name}-a`,
      }),
      usage(at + 2, { contextTokens: peak, messageId: `${name}-b` }),
      compaction(at + 3, { trigger: 'auto', tokensBefore: peak, tokensAfter: 3_000 }),
      turn(at + 4, 'completed'),
    ]);

  const pack = Array.from({ length: 340 }, (_, n) => ferret(`f${String(n)}`, 10_000 + n * 100, n * 10));
  const answer = assemble(pack);

  test('draws only the curves with the largest context, one chart colour each, and counts the rest', () => {
    expect(answer.growth.series.length).toBe(GROWTH_SERIES_SHOWN);
    expect<unknown>(answer.growth.series.map(series => series.ferret)).toEqual([
      'f339',
      'f338',
      'f337',
      'f336',
      'f335',
      'f334',
    ]);
    expect(answer.growth.omittedSeries).toBe(340 - GROWTH_SERIES_SHOWN);
    // Only the curves that are drawn carry their cache-miss marks.
    expect(new Set(answer.growth.misses.map(miss => miss.ferret))).toEqual(
      new Set(answer.growth.series.map(series => series.ferret)),
    );
  });

  test('lists the newest compactions and counts them all', () => {
    expect(answer.compactions.length).toBe(COMPACTIONS_SHOWN);
    expect(answer.compactionsTotal).toBe(340);
    expect(Date.parse(answer.compactions.at(-1)?.at ?? '')).toBeGreaterThan(
      Date.parse(answer.compactions[0]?.at ?? ''),
    );
  });

  test('carries the newest turns and every ferret as a member, whatever is left out of the picture', () => {
    expect(answer.turns.length).toBe(340);
    expect(answer.turnsTotal).toBe(340);
    expect(answer.members.length).toBe(340);
    expect(() => ContextAnalysisSchema.parse(answer)).not.toThrow();
  });

  test('keeps at most 200 cache misses, the newest', () => {
    const many = assemble(
      Array.from({ length: 6 }, (_, n) =>
        folded(
          `m${String(n)}`,
          Array.from({ length: 60 }, (_, call) => [
            message(n * 1_000 + call * 10, 'user', 10),
            usage(n * 1_000 + call * 10 + 1, {
              cacheRead: 0,
              cacheWrite: 9_000,
              cacheWrite5m: 9_000,
              contextTokens: 9_000 + call,
              messageId: `m${String(n)}-${String(call)}`,
            }),
            turn(n * 1_000 + call * 10 + 2, 'completed'),
          ]).flat(),
        ),
      ),
    );
    expect(many.growth.misses.length).toBe(200);
  });
});

describe('the costliest turns of a scope', () => {
  test('are the dearest of every ferret, costliest first, bounded, and name turns the newest rows no longer reach', () => {
    const long = folded(
      'lead',
      Array.from({ length: KEPT_TURNS + 30 }, (_, n) => [
        message(n * 4, 'user', 100),
        usage(n * 4 + 1, { messageId: `u${String(n)}`, input: n === 2 ? 9_000_000 : 100 }),
      ]).flat(),
    );
    const other = folded('kid', [message(0, 'user', 100), usage(1, { messageId: 'k1', input: 500_000 })]);
    const answer = assemble([long, other]);
    expect(answer.turns.length).toBeLessThanOrEqual(TURNS_SHOWN);
    expect(answer.turns.some(row => row.ferret === 'lead' && row.n === 3)).toBe(false);
    expect(answer.costliest.length).toBeLessThanOrEqual(COSTLIEST_SHOWN);
    expect<unknown>(answer.costliest.slice(0, 2).map(row => [row.ferret, row.n])).toEqual([
      ['lead', 3],
      ['kid', 1],
    ]);
    const costs = answer.costliest.map(row => row.costUsdMicros ?? -1);
    expect([...costs].sort((a, b) => b - a)).toEqual(costs);
    expect(ContextAnalysisSchema.parse(answer)).toEqual(answer);
  });
});
