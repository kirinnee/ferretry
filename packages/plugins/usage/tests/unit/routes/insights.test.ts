import { describe, expect, it } from 'bun:test';
import { ApiError, type ApiRequest } from '@ferretry/kernel/contract';
import {
  type AnalyticsIndexStatus,
  type AnalyticsRawSession,
  DEFAULT_SESSION_ANALYTICS_QUERY,
  scopeAnalyticsQuery,
} from '../../../contract/index.ts';
import type { LiveFerret } from '../../../daemon/lib/analytics/running.ts';
import {
  insightsAnswer,
  type InsightsLive,
  insightsForPort,
  scopedInsightsQuery,
  wantsRunning,
} from '../../../daemon/routes/insights.ts';

const status: AnalyticsIndexStatus = {
  schemaVersion: 1,
  sessions: 2,
  tokenSessions: 2,
  transcriptSources: 2,
  indexedTranscriptSources: 2,
  pendingTranscriptSources: 0,
  sourceErrors: 0,
  refreshing: false,
};

const row = (id: string, tokens: number): AnalyticsRawSession => ({
  id,
  agent: 'claude',
  model: 'claude-opus-5-5',
  contextWindow: 1_000_000,
  harness: 'claude',
  mode: 'auto',
  status: 'completed',
  label: id,
  cwd: '/work',
  parent: null,
  tree: null,
  day: '2026-10-30',
  week: '2026-10-26',
  createdAt: '2026-10-30T09:00:00.000Z',
  pricingModel: 'claude-opus-5-5',
  equivalentApiCostUsdMicros: tokens,
  tokens,
  inputTokens: tokens,
  outputTokens: 0,
  cachedInputTokens: 0,
  cacheWriteInputTokens: 0,
  cacheWrite5mInputTokens: null,
  cacheWrite1hInputTokens: null,
  reasoningTokens: null,
  turns: 1,
  durationMs: 1_000,
  activeDurationMs: 500,
  machine: null,
  timeToFirstOutputMs: null,
  contextEndPercent: null,
  stalled: false,
  failed: false,
  completed: true,
});

const subsystem = {
  index: () => ({ rows: [row('alpha', 10), row('beta', 30)], status, now: '2026-10-30T12:00:00.000Z' }),
};

describe('the Usage port insights read', () => {
  it('answers every ferret when no session is named', () => {
    const answer = insightsForPort(subsystem, {}, null);

    expect(answer.scope.matched).toBe(2);
    expect(answer.scope.allSessions).toBe(true);
  });

  it('scopes the answer to the one ferret named by `session`, as the route does', () => {
    const answer = insightsForPort(subsystem, { session: 'beta' }, null);

    expect(answer.scope.matched).toBe(1);
    expect(answer.query).toBe(scopeAnalyticsQuery(undefined, 'beta'));
    expect(answer.kind === 'aggregate' ? answer.results.map(result => result.sessions) : []).toEqual([1]);
  });

  it('scopes a caller-written query too, replacing any id the query names', () => {
    const answer = insightsForPort(subsystem, { query: '{id=alpha}', session: 'beta' }, null);

    expect(answer.scope.matched).toBe(1);
    expect(answer.query).toBe(scopeAnalyticsQuery('{id=alpha}', 'beta'));
  });

  it('refuses a blank `session` instead of reading it as no scope', () => {
    for (const session of ['', '   ']) {
      const refused = (() => {
        try {
          insightsForPort(subsystem, { session }, null);
          return undefined;
        } catch (error) {
          return error;
        }
      })();

      expect(refused).toBeInstanceOf(ApiError);
      expect((refused as ApiError).status).toBe(400);
    }
  });

  it('turns a session into the same query the route reads', () => {
    expect(scopedInsightsQuery(undefined, undefined)).toBeUndefined();
    expect(scopedInsightsQuery('count', undefined)).toBe('count');
    expect(scopedInsightsQuery(undefined, 'beta')).toBe(scopeAnalyticsQuery(undefined, 'beta'));
    expect(DEFAULT_SESSION_ANALYTICS_QUERY.length).toBeGreaterThan(0);
  });
});

const requestOf = (parameters: Record<string, string[]>): ApiRequest =>
  ({ method: 'GET', path: '/v1/usage/insights', query: new Map(Object.entries(parameters)) }) as unknown as ApiRequest;

const refusal = (run: () => unknown): ApiError => {
  try {
    run();
  } catch (error) {
    return error as ApiError;
  }
  throw new Error('expected a refusal');
};

const runningFerret = (id: string): LiveFerret => ({
  candidate: { id, createdAt: '2026-10-30T10:00:00.000Z', finishedAt: null, status: 'running', harness: 'claude' },
  running: true,
});

const live = (ids: string[]): InsightsLive => ({
  ferrets: ids.map(runningFerret),
  spend: new Map(
    ids.map(id => [
      id,
      {
        spend: {
          status: 'read' as const,
          turns: 1,
          calls: 1,
          inputTokens: 70,
          cachedInputTokens: 50,
          cacheWriteInputTokens: 10,
          outputTokens: 5,
          cost: { usdMicros: 7, unpricedCalls: 0 },
        },
        model: undefined,
      },
    ]),
  ),
  catalog: [],
});

describe('asking for the running ferrets', () => {
  it('is off when the parameter is absent, and on only for the word true', () => {
    expect(wantsRunning(requestOf({}))).toBe(false);
    expect(wantsRunning(requestOf({ running: ['true'] }))).toBe(true);
    for (const value of ['1', 'false', '', 'TRUE']) {
      const refused = refusal(() => wantsRunning(requestOf({ running: [value] })));
      expect(refused.status).toBe(400);
    }
    expect(refusal(() => wantsRunning(requestOf({ running: ['true', 'true'] }))).status).toBe(400);
  });

  it('gives an old reader exactly the answer it always got, whatever live data is at hand', () => {
    const plain = JSON.parse(insightsAnswer(subsystem, requestOf({ q: ['sum(tokens)'] }), null).body);
    const withLive = JSON.parse(
      insightsAnswer(subsystem, requestOf({ q: ['sum(tokens)'] }), null, undefined, live(['run'])).body,
    );

    expect(withLive).toEqual(plain);
    expect(plain.running).toBeUndefined();
  });

  it('adds one running row to the index’s rows, says what it added, and counts the rows it ran over', () => {
    const answer = JSON.parse(
      insightsAnswer(subsystem, requestOf({ q: ['sum(tokens)'], running: ['true'] }), null, undefined, live(['run']))
        .body,
    );

    expect(answer.running).toEqual({ running: 1, counted: 1, partlyRead: 0, notCounted: 0, ending: 0 });
    expect(answer.scope).toMatchObject({ indexed: 3, matched: 3 });
    expect(answer.index.sessions).toBe(2);
    expect(answer.results[0].tokens).toEqual({ value: 10 + 30 + 75, known: 3, total: 3 });
  });

  it('tells running from ended with the state label', () => {
    const answer = JSON.parse(
      insightsAnswer(
        subsystem,
        requestOf({ q: ['sum(tokens) by (state)'], running: ['true'] }),
        null,
        undefined,
        live(['run']),
      ).body,
    );

    expect(
      answer.results.map((group: { labels: { state: string }; sessions: number }) => [
        group.labels.state,
        group.sessions,
      ]),
    ).toEqual([
      ['ended', 2],
      ['running', 1],
    ]);
    const only = JSON.parse(
      insightsAnswer(
        subsystem,
        requestOf({ q: ['count {state=running}'], running: ['true'] }),
        null,
        undefined,
        live(['run']),
      ).body,
    );
    expect(only.scope.matched).toBe(1);
  });

  it('shows a ferret caller only its own lineage, in the rows and in every count', () => {
    const lineage = { mayRead: (ferret: string) => ferret === 'beta' || ferret === 'run-mine' };
    // The caller (the route) hands over only the running ferrets this lineage may read.
    const answer = JSON.parse(
      insightsAnswer(subsystem, requestOf({ q: ['sum(tokens)'], running: ['true'] }), null, lineage, live(['run-mine']))
        .body,
    );

    expect(answer.running).toEqual({ running: 1, counted: 1, partlyRead: 0, notCounted: 0, ending: 0 });
    expect(answer.scope).toMatchObject({ indexed: 2, matched: 2 });
    expect(answer.results[0].tokens.value).toBe(30 + 75);
  });

  it('refuses a malformed value before it reads anything', () => {
    const refused = refusal(() =>
      insightsAnswer(subsystem, requestOf({ running: ['yes'] }), null, undefined, live(['run'])),
    );
    expect(refused.status).toBe(400);
  });
});
