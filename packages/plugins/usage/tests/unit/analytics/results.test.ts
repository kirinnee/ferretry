import { describe, it } from 'bun:test';
import {
  AnalyticsGroupLimitError,
  type AnalyticsIndexStatus,
  type AnalyticsRawSession,
} from '../../../contract/index.ts';
import should from 'should';
import { queryAnalyticsRecords } from '../../../daemon/lib/analytics/results.ts';

const index: AnalyticsIndexStatus = {
  schemaVersion: 1,
  sessions: 3,
  tokenSessions: 2,
  transcriptSources: 0,
  indexedTranscriptSources: 0,
  pendingTranscriptSources: 0,
  sourceErrors: 0,
  refreshing: false,
};

function record(id: string, patch: Partial<AnalyticsRawSession> = {}): AnalyticsRawSession {
  return {
    id,
    agent: 'codex-auto',
    model: 'gpt-5',
    contextWindow: 1_000_000,
    harness: 'codex',
    mode: 'auto',
    status: 'completed',
    label: 'batch-a',
    cwd: '/work/a',
    parent: null,
    tree: 'root-a',
    day: '2026-07-30',
    week: '2026-07-27',
    createdAt: '2026-07-30T12:00:00.000Z',
    pricingModel: 'gpt-5',
    equivalentApiCostUsdMicros: 20,
    tokens: 100,
    inputTokens: 70,
    outputTokens: 30,
    cachedInputTokens: 5,
    cacheWriteInputTokens: 10,
    cacheWrite5mInputTokens: null,
    cacheWrite1hInputTokens: null,
    reasoningTokens: 12,
    turns: 2,
    durationMs: 1_000,
    activeDurationMs: 500,
    machine: null,
    timeToFirstOutputMs: 100,
    contextEndPercent: 40,
    stalled: false,
    failed: false,
    completed: true,
    ...patch,
  };
}

describe('queryAnalyticsRecords', () => {
  it('should aggregate matched records while preserving unknown measures', () => {
    // Arrange
    const records = [
      record('a'),
      record('b', { label: 'batch-b', tokens: null, inputTokens: null, status: 'failed', failed: true, stalled: true }),
      record('c', { day: '2026-07-31', model: null, contextWindow: null, completed: false }),
    ];

    // Act
    const actual = queryAnalyticsRecords(records, 'sum by (day) {label=batch-*}', { index });

    // Assert
    should(actual).have.property('kind', 'aggregate');
    if (actual.kind !== 'aggregate') throw new Error('expected aggregate result');
    should(actual.query).equal('sum by (day) {label=batch-*}');
    should(actual.scope).deepEqual({
      allSessions: true,
      indexed: 3,
      matched: 3,
      countedOldWay: 0,
      atLeast: 0,
      keepsOldPrice: 0,
    });
    should(actual.results).have.length(2);
    should(actual.results[0]).match({ labels: { day: '2026-07-30' }, sessions: 2 });
    should(actual.results[0]!.rates).deepEqual({ stall: 50, failure: 50, completion: 50 });
    should(actual.results[0]!.tokens).deepEqual({ value: null, known: 1, total: 2, knownSum: 100 });
    should(actual.results[1]!.tokens).deepEqual({ value: 100, known: 1, total: 1 });
  });

  it('leaves running ferrets out of every rate, and gives a group of only running ferrets no rate, never 0', () => {
    // Arrange: one day with two ended (one failed) and one running; another day with only a running ferret
    const records = [
      record('a'),
      record('b', { status: 'failed', failed: true, completed: false }),
      record('c', { status: 'running', completed: false, state: 'running' }),
      record('d', { day: '2026-07-31', status: 'running', completed: false, state: 'running' }),
    ];

    // Act
    const actual = queryAnalyticsRecords(records, 'sum by (day)', { index });

    // Assert
    if (actual.kind !== 'aggregate') throw new Error('expected aggregate result');
    // 1 of the 2 ENDED completed: 50%, not 1 of 3
    should(actual.results[0]!.rates).deepEqual({ stall: 0, failure: 50, completion: 50 });
    should(actual.results[0]).match({ sessions: 3, runningSessions: 1 });
    should(actual.results[1]!.rates).deepEqual({ stall: null, failure: null, completion: null });
    should(actual.results[1]).match({ sessions: 1, runningSessions: 1 });
  });

  it('names no running count when none of the group is running', () => {
    const actual = queryAnalyticsRecords([record('a')], 'count by (day)', { index });
    if (actual.kind !== 'aggregate') throw new Error('expected aggregate result');
    should(actual.results[0]).not.have.property('runningSessions');
    should(actual.results[0]!.rates).deepEqual({ stall: 0, failure: 0, completion: 100 });
  });

  it('should support all aggregate operations and reject excessive groups', () => {
    // Arrange
    const records = [record('a', { tokens: 10 }), record('b', { tokens: 30 }), record('c', { tokens: 20 })];

    // Act
    const avg = queryAnalyticsRecords(records, 'avg by (harness)', { index });
    const min = queryAnalyticsRecords(records, 'min by (harness)', { index });
    const max = queryAnalyticsRecords(records, 'max by (harness)', { index });
    const count = queryAnalyticsRecords(records, 'count by (harness)', { index });
    let limited: unknown;
    try {
      queryAnalyticsRecords(records, 'sum by (id)', { index, groupLimit: 2 });
    } catch (error) {
      limited = error;
    }

    // Assert
    for (const [result, value] of [
      [avg, 20],
      [min, 10],
      [max, 30],
    ] as const) {
      should(result).have.property('kind', 'aggregate');
      if (result.kind === 'aggregate') should(result.results[0]!.tokens.value).equal(value);
    }
    should(count).have.property('kind', 'aggregate');
    if (count.kind === 'aggregate') should(count.results[0]!.tokens).deepEqual({ value: null, known: 0, total: 0 });
    should(limited).be.instanceof(AnalyticsGroupLimitError).and.have.property('limit', 2);
    should((limited as Error).message).containEql('more than 2 groups');
  });

  it('should group and filter by the model a transcript was priced against', () => {
    // THE QUESTION #28 NAMES. `model` is what a person selected and `pricing_model` is what the
    // transcript proves was billed, and they disagree often enough that grouping cost by `model`
    // alone attributes it to the wrong row. Without the second label the disagreement is not even
    // expressible: there is nothing to group the other half of the comparison by.
    // Arrange
    const records = [
      record('agreeing', { model: 'gpt-5', pricingModel: 'gpt-5', equivalentApiCostUsdMicros: 20 }),
      record('disagreeing', { model: 'gpt-5', pricingModel: 'gpt-5-mini', equivalentApiCostUsdMicros: 5 }),
      record('unpriced', { model: 'gpt-5', pricingModel: null, equivalentApiCostUsdMicros: null }),
    ];

    // Act
    const grouped = queryAnalyticsRecords(records, 'sum by (pricing_model)', { index });
    const filtered = queryAnalyticsRecords(records, '{pricing_model=gpt-5-mini}', { index });

    // Assert
    should(grouped).have.property('kind', 'aggregate');
    if (grouped.kind !== 'aggregate') throw new Error('expected aggregate result');
    should(
      grouped.results.map(result => [result.labels.pricing_model, result.equivalentApiCostUsdMicros.value]),
    ).deepEqual([
      ['gpt-5', 20],
      ['gpt-5-mini', 5],
      // A session nobody could price is its own group with an unknown cost, never folded into a total
      // and never counted as zero.
      [null, null],
    ]);
    should(filtered).have.property('kind', 'raw');
    if (filtered.kind === 'raw') should(filtered.results.map(result => result.id)).deepEqual(['disagreeing']);
  });

  it('should aggregate the reasoning measure like every other one', () => {
    // Arrange: one row states a reasoning total and one states none, which is exactly the shape that
    // must come back as a partially-known measure rather than as a sum of the halves it could read.
    const records = [record('a', { reasoningTokens: 12 }), record('b', { reasoningTokens: 30 })];

    // Act
    const summed = queryAnalyticsRecords(records, 'sum by (harness)', { index });
    const partial = queryAnalyticsRecords(
      [record('a', { reasoningTokens: 12 }), record('b', { reasoningTokens: null })],
      'sum by (harness)',
      { index },
    );

    // Assert
    should(summed).have.property('kind', 'aggregate');
    if (summed.kind === 'aggregate') {
      should(summed.results[0]!.reasoningTokens).deepEqual({ value: 42, known: 2, total: 2 });
    }
    should(partial).have.property('kind', 'aggregate');
    if (partial.kind === 'aggregate') {
      should(partial.results[0]!.reasoningTokens).deepEqual({ value: null, known: 1, total: 2, knownSum: 12 });
    }
  });

  it('should return newest raw rows, apply exact and glob filters, and expose truncation', () => {
    // Arrange
    const records = [
      record('old', { createdAt: '2026-07-30T00:00:00.000Z', label: 'literal-*', contextWindow: null, tokens: null }),
      record('new', { createdAt: '2026-07-31T00:00:00.000Z', label: 'batch-a' }),
      record('same-time-b', { createdAt: '2026-07-31T00:00:00.000Z', label: 'batch-b' }),
    ];

    // Act
    const raw = queryAnalyticsRecords(records, '{label=~batch-?, token_data=known}', { index, rawLimit: 1 });
    const exact = queryAnalyticsRecords(records, '{label==literal-*}', { index });
    const nullMatcher = queryAnalyticsRecords(records, '{context_window=1000000}', { index });

    // Assert
    should(raw).have.property('kind', 'raw');
    if (raw.kind === 'raw') {
      should(raw.truncated).be.true();
      should(raw.limit).equal(1);
      should(raw.results.map(result => result.id)).deepEqual(['new']);
    }
    should(exact).have.property('kind', 'raw');
    if (exact.kind === 'raw') should(exact.results.map(result => result.id)).deepEqual(['old']);
    should(nullMatcher).have.property('kind', 'raw');
    if (nullMatcher.kind === 'raw')
      should(nullMatcher.results.map(result => result.id)).deepEqual(['new', 'same-time-b']);
  });
});

describe('queryAnalyticsRecords v2', () => {
  const records = [
    record('a', { createdAt: '2026-10-19T12:00:00.000Z', equivalentApiCostUsdMicros: 5, cwd: '/work/a' }),
    record('b', { createdAt: '2026-10-13T12:00:00.000Z', equivalentApiCostUsdMicros: 50, agent: 'claude-auto' }),
    record('c', { createdAt: '2026-10-01T00:00:00.000Z', equivalentApiCostUsdMicros: null }),
    record('d', { createdAt: null }),
  ];
  const now = '2026-10-20T00:00:00.000Z';

  it('should keep only sessions created inside a relative range, and say which instants it meant', () => {
    // Act
    const actual = queryAnalyticsRecords(records, 'sum(cost_usd) [7d]', { index, now });

    // Assert
    should(actual.kind).equal('aggregate');
    should(actual.parsed).deepEqual({
      aggregation: 'sum',
      metric: 'cost_usd',
      groupBy: [],
      matchers: [],
      range: { kind: 'relative', seconds: 604_800 },
    });
    should(actual.scope).deepEqual({
      allSessions: true,
      indexed: index.sessions,
      matched: 2,
      countedOldWay: 0,
      atLeast: 0,
      keepsOldPrice: 0,
      window: { from: '2026-10-13T00:00:00.000Z', to: now },
    });
  });

  it('should read an absolute range half-open and never count a session with no creation instant', () => {
    // Act
    const actual = queryAnalyticsRecords(records, '{} [2026-10-01..2026-10-13]', { index });

    // Assert
    should(actual.kind === 'raw' && actual.results.map(row => row.id)).deepEqual(['b', 'c']);
    should(actual.scope.window).deepEqual({ from: '2026-10-01T00:00:00.000Z', to: '2026-10-14T00:00:00.000Z' });
  });

  it('should refuse a relative range when no answering instant was given', () => {
    // Act
    const run = () => queryAnalyticsRecords(records, '[7d]', { index });

    // Assert
    should(run).throw(/needs the instant the daemon answers at/);
  });

  it('should rank a bare-metric query highest first with unknown values last', () => {
    // Act
    const actual = queryAnalyticsRecords(records, 'cost_usd', { index });

    // Assert
    should(actual.kind === 'raw' && actual.results.map(row => row.id)).deepEqual(['b', 'd', 'a', 'c']);
  });

  it('should stamp the machine and answer the runtime, project, session and machine labels', () => {
    // Act
    const actual = queryAnalyticsRecords(records, 'sum by (machine, runtime) {project=/work/a, session=a}', {
      index,
      machine: 'kirin-box',
    });
    const unnamed = queryAnalyticsRecords(records, '{session=a}', { index, machine: null });
    const raw = queryAnalyticsRecords(records, '{session=a}', { index, machine: 'kirin-box' });

    // Assert
    should(actual.kind === 'aggregate' && actual.results.map(row => row.labels)).deepEqual([
      { machine: 'kirin-box', runtime: 'codex-auto' },
    ]);
    should(actual.kind === 'aggregate' && actual.results[0]!.activeDurationMs).deepEqual({
      value: 500,
      known: 1,
      total: 1,
    });
    should(unnamed.kind === 'raw' && unnamed.results[0]!.machine).be.null();
    should(raw.kind === 'raw' && raw.results[0]!.machine).equal('kirin-box');
  });
});
