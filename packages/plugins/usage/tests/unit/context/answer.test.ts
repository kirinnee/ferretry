import { describe, expect, test } from 'bun:test';
import type { FerretId, FerretSummary, LaunchRecord } from '@ferretry/core-ferrets/contract';
import { ApiError } from '@ferretry/kernel/contract';
import type { ContextEvent } from '@ferretry/plugin-conversation/contract';
import { err, ok } from '@ferretry/std';
import { ContextAnalysisSchema } from '../../../contract/index.ts';
import { CONTEXT_LIMITS, contextAnalyzer, packOf } from '../../../daemon/lib/context/answer.ts';
import { endedPacks, type IndexedSession } from '../../../daemon/lib/context/packs.ts';
import { FoldReads, MemoryFoldCache } from '../../../daemon/lib/context/reads.ts';
import { at, call, CATALOG, compaction, message, result, T0, turn, usage } from '../../support/context-fixtures.ts';

const summary = (name: string, parent?: string, extra: object = {}): FerretSummary =>
  ({
    id: name,
    name: `n-${name}`,
    harness: 'claude-code',
    state: 'working',
    createdAt: at(0),
    ...(parent === undefined ? {} : { parent }),
    ...extra,
  }) as unknown as FerretSummary;

/** A pack whose transcripts are `events` by ferret; `gate` holds every read until it is opened. */
function pack(
  events: Record<string, ContextEvent[]>,
  listed: FerretSummary[],
  over: Partial<Parameters<typeof contextAnalyzer>[0]> = {},
  gate?: Promise<void>,
  fault: { throws?: Error; stuck?: boolean } = {},
) {
  const live = { running: 0, most: 0 };
  const reads = new FoldReads({
    events: async ferret => {
      live.running += 1;
      live.most = Math.max(live.most, live.running);
      await gate;
      if (fault.throws !== undefined) throw fault.throws;
      if (fault.stuck)
        return ok({ v: 1 as const, spendFromOffset: 0, file: 'f', from: 0, end: 0, size: 9_000, events: [] });
      live.running -= 1;
      const list = events[ferret];
      if (list === undefined) return err({ code: 'not_found', message: 'none' });
      const size = (list.at(-1)?.offset ?? 0) + 1_000;
      return ok({ v: 1 as const, spendFromOffset: 0, file: 'f', from: 0, end: size, size, events: list });
    },
    store: new MemoryFoldCache(),
    nowMs: () => T0 + 3_600_000,
    yieldToLoop: async () => undefined,
    pageBytes: CONTEXT_LIMITS.pageBytes,
  });
  const analyze = contextAnalyzer({
    reads,
    get: async id => listed.find(row => row.id === id),
    list: async () => listed,
    rates: async () => CATALOG,
    resultBytes: async id => (id === 'helper' ? 2_000 : undefined),
    nowMs: () => T0 + 3_600_000,
    ...over,
  });
  return { analyze, live };
}
const all = () => true;
const lead = [
  turn(1, 'started'),
  message(1, 'user', 800),
  call(2, 'c1', 'Read', '/a.ts', 80, 'k', { file: '/a.ts' }),
  result(3, 'c1', 12_000),
  call(4, 'c2', 'mcp__alpha__go'),
  result(5, 'c2', 4_000, true),
  usage(6, { messageId: 'm1' }),
  turn(7, 'completed'),
  turn(8, 'started'),
  call(9, 'c3', 'Read', '/a.ts', 80, 'k', { file: '/a.ts' }),
  result(10, 'c3', 12_000),
  usage(11, { messageId: 'm2', cacheRead: 0, cacheWrite: 50_000, cacheWrite5m: 50_000, contextTokens: 50_100 }),
  compaction(12, { trigger: 'auto', tokensBefore: 50_100, tokensAfter: 4_000 }),
  usage(13, { messageId: 'm3' }),
  turn(14, 'completed'),
];
const helper = [message(20, 'user', 400), usage(21, { messageId: 'h1', model: 'nobody-x' })];

describe('what the Context view answers for a pack', () => {
  const run = async (over = {}, scope: 'pack' | 'self' = 'pack') =>
    await pack({ lead, helper }, [summary('lead'), summary('helper', 'lead')], over).analyze(
      'lead' as FerretId,
      scope,
      { fresh: false, mayRead: all },
    );

  test('is a document the contract accepts: totals, turns, tools, sources, growth, compaction and helpers', async () => {
    const view = ContextAnalysisSchema.parse(await run());
    expect(view.kpis).toMatchObject({
      ferrets: 2,
      turns: 3,
      calls: 4,
      tokensOut: 800,
      cost: { unpricedCalls: 1 },
      peak: { ferret: 'lead', tokens: 50_100 },
    });
    expect(view.kpis.cost.why).toContain('no price for nobody-x');
    expect(view.turns.map(row => [String(row.ferret), row.n, row.calls])).toEqual([
      ['lead', 1, 1],
      ['lead', 2, 2],
      ['helper', 1, 1],
    ]);
    expect(view.turns[1]).toMatchObject({ compacted: true, miss: { reason: 'unknown', tokens: 50_000 } });
    expect(view.tools.map(row => [row.tool, row.server, row.errors])).toEqual([
      ['Read', null, 0],
      ['mcp__alpha__go', 'alpha', 1],
    ]);
    expect(view.compactions).toMatchObject([{ turn: 2, trigger: 'auto', before: 50_100, after: 4_000 }]);
    expect(view.inputSources.reduce((sum, row) => sum + row.sharePercent, 0)).toBe(100);
    expect(view.growth.series.map(row => String(row.ferret))).toEqual(['lead', 'helper']);
    expect(view.subFerrets).toMatchObject([
      { ferret: 'helper', parent: 'lead', brief: { tokens: 100 }, result: { tokens: 500 }, costUsdMicros: null },
    ]);
    expect(view.members.map(row => [String(row.id), row.status])).toEqual([
      ['lead', 'read'],
      ['helper', 'read'],
    ]);
  });

  test('names a read repeated in one stretch of context and the insight that costs it', async () => {
    const view = await run();
    expect(view.repeats).toMatchObject([{ kind: 'file', times: 2, ferrets: 1, extra: { tokens: 3_000 } }]);
    expect(view.unreferenced).toMatchObject([{ ferret: 'lead', label: 'Read /a.ts', tokens: { tokens: 3_000 } }]);
  });

  test('scope self is the ferret alone, and a ferret reads only the members it may', async () => {
    expect((await run({}, 'self')).members.map(row => String(row.id))).toEqual(['lead']);
    const narrow = await pack({ lead, helper }, [summary('lead'), summary('helper', 'lead')]).analyze(
      'lead' as FerretId,
      'pack',
      { fresh: false, mayRead: id => id === 'lead' },
    );
    expect(narrow.members.map(row => String(row.id))).toEqual(['lead']);
  });

  test('a missing root is a 404; every member unreadable is a 503; one unreadable member is omitted and says so', async () => {
    const refused = async (promise: Promise<unknown>) =>
      await promise.then(
        () => undefined,
        (error: ApiError) => [error.status, error.code],
      );
    expect(await refused(pack({}, []).analyze('ghost' as FerretId, 'self', { fresh: false, mayRead: all }))).toEqual([
      404,
      'not_found',
    ]);
    expect(
      await refused(pack({}, [summary('lead')]).analyze('lead' as FerretId, 'self', { fresh: false, mayRead: all })),
    ).toEqual([503, 'context_unavailable']);
    const view = await pack({ lead }, [summary('lead'), summary('helper', 'lead')]).analyze(
      'lead' as FerretId,
      'pack',
      { fresh: false, mayRead: all },
    );
    expect(view.partial).toMatchObject({
      readFerrets: 1,
      ofFerrets: 2,
      why: expect.stringContaining('1 of 2 ferrets have unknown usage figures'),
    });
    expect(view.members[1]).toMatchObject({ status: 'unreadable' });
  });

  test.each([
    ['a transcript that cannot be read', new Error('disk gone')],
    ['a Conversation that is not there', new ApiError(503, 'no conversation', 'plugin_unavailable')],
  ])('with %s, no member is left with figures and the answer is a 503', async (_name, fault) => {
    const refused = await pack({ lead }, [summary('lead')], {}, undefined, { throws: fault })
      .analyze('lead' as FerretId, 'self', { fresh: false, mayRead: all })
      .then(
        () => undefined,
        (error: ApiError) => [error.status, error.code, error.message],
      );
    expect(refused).toEqual(
      fault instanceof ApiError
        ? [503, 'plugin_unavailable', 'no conversation']
        : [503, 'context_unavailable', 'Its transcript could not be read; its figures are omitted.'],
    );
  });

  test.each([
    [
      'a record with no usage figures',
      [turn(1, 'started'), usage(2, { output: undefined }), usage(3, { messageId: 'a' })],
      undefined,
      'Some requests have incomplete usage records. Figures are a floor for complete requests.',
    ],
    [
      'a read that cannot get past a record',
      [],
      { stuck: true },
      'Reading is paused at an incomplete or oversized record. Figures cover only the validated prefixes; a later request retries after a minute.',
    ],
  ] as const)(
    'says why with %s, and shows a turn that added no message as having no items',
    async (_name, events, fault, why) => {
      const view = await pack({ lead: [...events] }, [summary('lead')], {}, undefined, fault).analyze(
        'lead' as FerretId,
        'self',
        { fresh: false, mayRead: all },
      );
      expect(view.partial).toEqual({ why, readFerrets: 0, ofFerrets: 1 });
      expect(view.turns[0]?.items ?? []).toEqual([]);
    },
  );

  test('refuses a third analysis while two run, and reads at most three ferrets of a pack at once', async () => {
    let open = (): void => undefined;
    const gate = new Promise<void>(resolve => (open = resolve));
    const members = Array.from({ length: 8 }, (_, n) => summary(`m${String(n)}`, n === 0 ? undefined : 'm0'));
    const { analyze, live } = pack(Object.fromEntries(members.map(row => [row.id, lead])), members, {}, gate);
    const first = analyze('m0' as FerretId, 'pack', { fresh: false, mayRead: all });
    const second = analyze('m0' as FerretId, 'self', { fresh: false, mayRead: all });
    const third = await analyze('m0' as FerretId, 'self', { fresh: false, mayRead: all }).then(
      () => undefined,
      (error: ApiError) => error.status,
    );
    expect(third).toBe(429);
    open();
    await Promise.all([first, second]);
    expect(live.most).toBeLessThanOrEqual(CONTEXT_LIMITS.ferrets);
  });
});

describe('the fixed load of the ferret the page is on', () => {
  const launch = (entries: object[]): LaunchRecord => ({ at: at(0), entries }) as unknown as LaunchRecord;
  const fixed = async (record: LaunchRecord | undefined, ferrets = [summary('lead')], events = lead) =>
    (
      await pack({ lead: events }, ferrets, {
        ...(record === undefined ? {} : { launchRecord: async () => record }),
      }).analyze('lead' as FerretId, 'self', { fresh: false, mayRead: all })
    ).fixedLoad;

  test('sizes the recorded parts against the first request, and says which loaded server or skill was never used', async () => {
    const view = await pack({ lead }, [summary('lead')], {
      launchRecord: async () =>
        launch([
          { kind: 'mcp', name: 'alpha', bytes: 4_000 },
          { kind: 'mcp', name: 'gamma', bytes: 400 },
          { kind: 'skill', name: 'Beta Skill', bytes: null },
        ]),
    }).analyze('lead' as FerretId, 'self', { fresh: false, mayRead: all });
    expect(view.fixedLoad).toMatchObject({
      record: { status: 'recorded' },
      firstRequest: 9_100,
      recorded: { tokens: 1_100 },
      unrecorded: { tokens: 8_000 },
    });
    expect(view.fixedLoad.rows.map(row => [row.name, row.use, row.calls])).toEqual([
      ['alpha', 'used', 1],
      ['gamma', 'never-used', 0],
      ['Beta Skill', 'never-used', 0],
    ]);
    expect(view.insights.map(insight => insight.id)).toEqual(
      ['repeat-read', 'unused-mcp', 'unused-skill'].filter(
        id => id !== 'repeat-read' || view.insights.some(item => item.id === id),
      ),
    );
  });

  test('says so when there is no launch record, and never puts today’s settings in its place', async () => {
    expect(await fixed(undefined)).toMatchObject({
      record: { status: 'none', why: expect.stringContaining('no launch record') },
      rows: [],
      firstRequest: 9_100,
    });
  });

  test('a ferret resumed after the recorded launch is told what it called since THAT launch only', async () => {
    const view = await fixed(
      launch([{ kind: 'mcp', name: 'alpha', bytes: 4_000 }]),
      [summary('lead')],
      [turn(1, 'started'), call(2, 'x', 'mcp__alpha__go'), usage(3, { messageId: 'z' })],
    );
    expect(view.rows[0]).toMatchObject({ use: 'used' });
    const later = await pack({ lead }, [summary('lead')], {
      launchRecord: async () =>
        ({ at: at(600), entries: [{ kind: 'mcp', name: 'alpha', bytes: 4_000 }] }) as unknown as LaunchRecord,
    }).analyze('lead' as FerretId, 'self', { fresh: false, mayRead: all });
    expect(later.fixedLoad).toMatchObject({ firstRequest: null, rows: [{ use: 'never-used' }] });
  });
});

describe('what the Context view tells a ferret to change', () => {
  const gap = [
    ...lead,
    turn(30, 'started'),
    usage(31, { messageId: 'g1' }),
    turn(32, 'completed'),
    turn(500, 'started'),
    usage(501, {
      messageId: 'g2',
      cacheRead: 0,
      input: 10,
      cacheWrite: 50_000,
      cacheWrite5m: 50_000,
      contextTokens: 50_010,
    }),
    turn(502, 'completed'),
  ];
  const launch = (names: string[], launchAt: number) => ({
    launchRecord: async () =>
      ({
        at: at(launchAt),
        entries: names.map(name => ({ kind: 'mcp', name, bytes: 400 })),
      }) as unknown as LaunchRecord,
  });

  test('puts the largest saving first: a cache lost to a pause past its life, then the read repeated', async () => {
    const view = await pack({ lead: gap }, [summary('lead')]).analyze('lead' as FerretId, 'self', {
      fresh: false,
      mayRead: all,
    });
    expect(view.insights.map(insight => [insight.id, insight.savings?.tokens])).toEqual([
      ['cache-miss:ttl-gap', 50_000],
      ['repeat-read', 3_000],
    ]);
    expect(view.insights[0]).toMatchObject({
      title: 'Cache missed 1 time: a pause longer than the cache lives',
      detail: '50000 tokens of input were written to the cache again instead of read from it.',
      evidence: [
        {
          ferret: 'lead',
          turn: 4,
          detail: '7m 50s passed since the previous call, longer than the 5 minutes the cache lives.',
          tokens: { tokens: 50_000, estimated: false },
        },
      ],
      evidenceTotal: 1,
    });
  });

  test('names at most six servers that were loaded and never called, and counts the rest', async () => {
    const names = Array.from({ length: 8 }, (_, n) => `srv${String(n)}`);
    const view = await pack({ lead }, [summary('lead')], launch(names, 0)).analyze('lead' as FerretId, 'self', {
      fresh: false,
      mayRead: all,
    });
    expect(view.insights.find(insight => insight.id === 'unused-mcp')).toMatchObject({
      title: '8 MCP servers loaded, never called',
      detail: expect.stringContaining('srv0, srv1, srv2, srv3, srv4, srv5 and 2 more: loaded at launch'),
    });
  });

  test('for a ferret resumed after its launch, counts only calls since it, and says "used" without a count when some were before', async () => {
    const calls = [
      turn(1, 'started'),
      call(4, 'a1', 'mcp__alpha__go'),
      call(24, 'a2', 'mcp__alpha__go'),
      call(25, 'b1', 'mcp__beta__go'),
      call(5, 'c1', 'mcp__gamma__go'),
      usage(26, { messageId: 'z' }),
    ];
    const view = await pack(
      { lead: calls },
      [summary('lead')],
      launch(['alpha', 'beta', 'gamma', 'delta'], 20),
    ).analyze('lead' as FerretId, 'self', { fresh: false, mayRead: all });
    expect(view.fixedLoad.firstRequest).toBeNull();
    expect(view.fixedLoad.rows.map(row => [row.name, row.use, row.calls])).toEqual([
      ['alpha', 'used', null],
      ['beta', 'used', 1],
      ['delta', 'never-used', 0],
      ['gamma', 'never-used', 0],
    ]);
  });
});

describe('the pack comparison and the packs of a machine', () => {
  const row = (id: string, parent: string | null, finished: string, turns: number): IndexedSession => ({
    id,
    parent,
    finishedAt: finished,
    inputTokens: 100 * turns,
    cachedInputTokens: 900 * turns,
    cacheWriteInputTokens: 0,
    turns,
    costUsdMicros: 10 * turns,
  });

  test('takes the last ended packs newest first, leaves out the one holding the ferret, and never counts a figure a member could not state as zero', () => {
    const rows = [
      row('a', null, '2026-01-02', 10),
      row('a2', 'a', '2026-01-03', 10),
      row('b', null, '2026-01-01', 5),
      { ...row('c', null, '2026-01-04', 5), costUsdMicros: null },
      row('orphan', 'gone', '2026-01-05', 1),
    ];
    const packs = endedPacks(rows, 'b');
    expect(packs).toEqual([
      { inPerTurn: 1_000, cacheHitPercent: 90, costPerTurnUsdMicros: null },
      { inPerTurn: 1_000, cacheHitPercent: 90, costPerTurnUsdMicros: 10 },
    ]);
  });

  test('says there is not enough history under five packs, and the percentiles above', async () => {
    const view = await pack({ lead }, [summary('lead')], { packs: () => [] }).analyze('lead' as FerretId, 'self', {
      fresh: false,
      mayRead: all,
    });
    expect(view.compare).toEqual({ status: 'not-enough', packs: 0, needed: 5 });
    const five = Array.from({ length: 5 }, (_, n) => ({
      inPerTurn: 1_000 * (n + 1),
      cacheHitPercent: 50,
      costPerTurnUsdMicros: null,
    }));
    const compared = await pack({ lead }, [summary('lead')], { packs: () => five }).analyze(
      'lead' as FerretId,
      'self',
      { fresh: false, mayRead: all },
    );
    expect(compared.compare).toMatchObject({
      status: 'ok',
      packs: 5,
      metrics: [
        { key: 'inPerTurn', p25: 2_000, median: 3_000, p75: 4_000 },
        { key: 'cacheHitPercent', median: 50 },
      ],
    });
  });

  test('a pack whose parents loop has no root, so it is in no comparison', () => {
    expect(endedPacks([row('x', 'y', '2026-01-02', 1), row('y', 'x', '2026-01-03', 1)], undefined)).toEqual([]);
  });

  test('a pack is the root and everything under it, newest first, and nothing from another pack', () => {
    const list = [
      summary('r'),
      summary('old', 'r', { createdAt: at(1) }),
      summary('new', 'r', { createdAt: at(5) }),
      summary('deep', 'old', { createdAt: at(9) }),
      summary('other'),
      summary('x', 'other'),
    ];
    expect(packOf(list[0] as FerretSummary, list).map(row => String(row.id))).toEqual(['r', 'deep', 'new', 'old']);
  });
});
