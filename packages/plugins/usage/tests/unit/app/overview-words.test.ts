import { describe, expect, it } from 'bun:test';
import { analyticsOverview } from '../../../app/features/analytics/analytics-overview.ts';
import { overTimeSummary, splitSummary, topSessionsSummary } from '../../../app/features/analytics/overview-words.ts';
import { overviewRow } from '../../../app/features/analytics/analytics-overview.ts';
import { rawRow } from './support/analytics-rows.ts';

const MACHINE = { daemonId: 'd1', name: 'studio' };
const rows = [
  overviewRow(
    rawRow({ id: 'a', model: 'claude-opus', equivalentApiCostUsdMicros: 6_000_000, day: '2026-12-21' }),
    MACHINE,
  ),
  overviewRow(
    rawRow({ id: 'b', model: 'claude-opus', equivalentApiCostUsdMicros: 2_000_000, day: '2026-12-22' }),
    MACHINE,
  ),
  overviewRow(
    rawRow({ id: 'c', model: 'claude-haiku', equivalentApiCostUsdMicros: 2_000_000, day: '2026-12-22' }),
    MACHINE,
  ),
  overviewRow(rawRow({ id: 'd', model: 'claude-haiku', equivalentApiCostUsdMicros: null, day: '2026-12-22' }), MACHINE),
];
const overview = analyticsOverview(['2026-12-21', '2026-12-22'], rows, []);

describe('the closed line of an Insights section', () => {
  it('says the period figure of the chosen measure and what is unknown in it', () => {
    expect(overTimeSummary(overview.totals, 'cost', 2)).toBe('Equivalent API cost $10.00 in 2 days, 1 unpriced');
    expect(overTimeSummary(overview.totals, 'turns', 14)).toContain('Turns');
  });

  it('says the largest part of a split, its share of the measure and how many parts there are', () => {
    expect(splitSummary(overview.rows, 'model', 'cost')).toBe('claude-opus 80% of cost · 2 models');
    expect(splitSummary([], 'model', 'cost')).toBe('Nothing in this period.');
    expect(splitSummary(overview.rows.slice(0, 1), 'model', 'cost')).toContain('1 model');
  });

  it('counts the sessions and names the one with the most tokens', () => {
    expect(topSessionsSummary([])).toBe('No sessions in this period.');
    expect(topSessionsSummary(overview.topSessions)).toContain('4 sessions, the most tokens: ');
    expect(topSessionsSummary(overview.topSessions.slice(0, 1))).toContain('1 session, the most tokens');
  });
});
