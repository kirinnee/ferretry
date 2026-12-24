/** `tree` in an answer: the VALUE is the root of the pack, the MATCHER keeps a ferret and everything below it. */
import { describe, expect, it } from 'bun:test';
import type { AnalyticsIndexStatus, AnalyticsRawSession } from '../../../contract/index.ts';
import { analyticsQueryUsesTree, queryAnalyticsRecords } from '../../../daemon/lib/analytics/results.ts';
import { treeReader } from '../../../daemon/lib/analytics/tree.ts';

const index: AnalyticsIndexStatus = {
  schemaVersion: 1,
  sessions: 5,
  tokenSessions: 5,
  transcriptSources: 0,
  indexedTranscriptSources: 0,
  pendingTranscriptSources: 0,
  sourceErrors: 0,
  refreshing: false,
};

const row = (id: string, parent: string | null, tokens: number): AnalyticsRawSession =>
  ({
    id,
    agent: 'claude-code',
    model: 'm',
    contextWindow: null,
    harness: 'claude-code',
    mode: 'auto',
    status: 'completed',
    label: null,
    cwd: '/w',
    parent,
    tree: null,
    day: '2026-12-22',
    week: '2026-12-21',
    createdAt: '2026-12-22T12:00:00.000Z',
    pricingModel: null,
    equivalentApiCostUsdMicros: tokens,
    tokens,
    inputTokens: tokens,
    outputTokens: 0,
    cachedInputTokens: 0,
    cacheWriteInputTokens: null,
    cacheWrite5mInputTokens: null,
    cacheWrite1hInputTokens: null,
    reasoningTokens: null,
    equivalentApiCostCurrentUsdMicros: tokens,
    turns: 1,
    durationMs: null,
    activeDurationMs: null,
    timeToFirstOutputMs: null,
    contextEndPercent: null,
    machine: null,
  }) as AnalyticsRawSession;

const ROWS = [
  row('lead', null, 1),
  row('mid', 'lead', 10),
  row('leaf', 'mid', 100),
  row('sib', 'lead', 1000),
  row('alone', null, 10000),
];
const answer = (q: string, withTree = true) =>
  queryAnalyticsRecords(ROWS, q, { index, ...(withTree ? { tree: treeReader(ROWS) } : {}) });

describe('queryAnalyticsRecords with a tree reader', () => {
  it('groups by the root of the pack: one line for the whole pack', () => {
    const result = answer('sum(tokens) by (tree)');

    const lines = result.kind === 'aggregate' ? result.results.map(r => [r.labels.tree, r.sessions]) : [];
    expect(lines).toEqual(
      expect.arrayContaining([
        ['lead', 4],
        ['alone', 1],
      ]),
    );
    expect(lines).toHaveLength(2);
  });

  it('keeps a ferret in the middle and what is below it for {tree=<id>}, not the pack and not its sibling', () => {
    const result = answer('tokens {tree=="mid"}');

    const ids = result.kind === 'raw' ? result.results.map(r => r.id).sort() : [];
    expect(ids).toEqual(['leaf', 'mid']);
  });

  it('keeps the whole pack for the root and one line named after the root for a middle ferret grouped by tree', () => {
    const whole = answer('tokens {tree=="lead"}');
    const grouped = answer('sum(tokens) by (tree) {tree=="mid"}');

    expect(whole.kind === 'raw' ? whole.results.map(r => r.id).sort() : []).toEqual(
      ['leaf', 'lead', 'mid', 'sib'].sort(),
    );
    const lines = grouped.kind === 'aggregate' ? grouped.results.map(r => [r.labels.tree, r.sessions]) : [];
    expect(lines).toEqual([['lead', 2]]);
  });

  it('finds a ferret nobody lists by its own id, and its helpers by their lead that has no row', () => {
    const only = [row('x', 'ghost', 5), row('y', 'ghost', 6)];
    const tree = treeReader(only);
    const own = queryAnalyticsRecords(only, 'tokens {tree=="x"}', { index, tree });
    const pack = queryAnalyticsRecords(only, 'sum(tokens) by (tree) {tree=="ghost"}', { index, tree });

    expect(own.kind === 'raw' ? own.results.map(r => r.id) : []).toEqual(['x']);
    expect(pack.kind === 'aggregate' ? pack.results.map(r => [r.labels.tree, r.sessions]) : []).toEqual([['ghost', 2]]);
  });

  it('does not change the total: grouping by tree only regroups the same sessions', () => {
    const plain = answer('sum(tokens)', false);
    const byTree = answer('sum(tokens) by (tree)');

    const total = (r: ReturnType<typeof answer>) =>
      r.kind === 'aggregate' ? r.results.reduce((sum, line) => sum + (line.tokens.value ?? 0), 0) : -1;
    expect(total(byTree)).toBe(total(plain));
    expect(total(plain)).toBe(11111);
  });

  it('is what it was when no reader is given: the stored tree (none) answers nothing for {tree=}', () => {
    const result = answer('tokens {tree=="lead"}', false);

    expect(result.kind === 'raw' ? result.results : []).toEqual([]);
  });

  it('says which questions need the packs: a filter on tree, a group by tree, or a list of rows', () => {
    expect(analyticsQueryUsesTree('sum(tokens)')).toBe(false);
    expect(analyticsQueryUsesTree('count by (model) {day=="2026-12-01"}')).toBe(false);
    expect(analyticsQueryUsesTree('sum(tokens) by (tree)')).toBe(true);
    expect(analyticsQueryUsesTree('sum(tokens) {tree=="lead"}')).toBe(true);
    expect(analyticsQueryUsesTree('tokens {day=="2026-12-01"}')).toBe(true);
    expect(analyticsQueryUsesTree('sum(')).toBe(true);
  });

  it('asks for no root when the question neither groups nor filters by tree and lists no rows', () => {
    const rows = [row('lead', null, 1), row('kid', 'lead', 2)];
    let asked = 0;
    const real = treeReader(rows);
    const spy = {
      ...real,
      rootOf: (id: string) => {
        asked += 1;
        return real.rootOf(id);
      },
    };
    queryAnalyticsRecords(rows, 'sum(tokens)', { index, tree: spy });
    expect(asked).toBe(0);
    queryAnalyticsRecords(rows, 'sum(tokens) by (tree)', { index, tree: spy });
    expect(asked).toBe(2);
  });
});
