/**
 * The two plain sums the Board's spend read asks of Usage for one project folder (`packages/plugins/board`,
 * `daemon/adapters/usage-spend.ts`, whose integration test pins these exact query texts). Every ferret works in its own
 * worktree, so a busy project holds more session folders than a grouped answer may have (100): the folder is read as a literal
 * match plus a `<folder>/*` glob, never grouped, and a sibling that shares the prefix is never reached.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import {
  AnalyticsGroupLimitError,
  type AnalyticsIndexStatus,
  type AnalyticsRawSession,
} from '../../../contract/index.ts';
import { queryAnalyticsRecords } from '../../../daemon/lib/analytics/results.ts';
import { storedSession } from '../../support/analytics-fixtures.ts';

const index: AnalyticsIndexStatus = {
  schemaVersion: 1,
  sessions: 0,
  tokenSessions: 0,
  transcriptSources: 0,
  indexedTranscriptSources: 0,
  pendingTranscriptSources: 0,
  sourceErrors: 0,
  refreshing: false,
};
const DAY = '[2026-12-16..2026-12-16]';
const ZONE = 'America/Los_Angeles';

const session = (id: string, cwd: string, micros: number): AnalyticsRawSession => ({
  ...storedSession().raw,
  id,
  cwd,
  day: '2026-12-16',
  createdAt: '2026-12-16T18:00:00.000Z',
  equivalentApiCostUsdMicros: micros,
});

const rows: AnalyticsRawSession[] = [
  ...Array.from({ length: 101 }, (_, n) => session(`w${n}`, `/work/p/.worktrees/w${n}`, 10_000)),
  session('self', '/work/p', 20_000),
  session('sibling', '/work/project2', 9_000_000),
  session('dash', '/work/p-x/sub', 7_000_000),
];

const sum = (query: string): number => {
  const answer = queryAnalyticsRecords(rows, query, { index, timeZone: ZONE });
  if (answer.kind !== 'aggregate') throw new Error('expected an aggregate');
  const first = answer.results[0];
  return first === undefined ? 0 : Math.round(first.equivalentApiCostUsdMicros.value ?? 0);
};

describe('a project folder read as two plain sums', () => {
  it('should add the folder and its 101 worktrees exactly, and never a sibling that shares the prefix', () => {
    const self = sum(`sum(cost_usd) {cwd=="/work/p"} ${DAY}`);
    const below = sum(`sum(cost_usd) {cwd="/work/p/*"} ${DAY}`);
    should(self).equal(20_000);
    should(below).equal(1_010_000);
  });

  it('should answer the machine as one plain sum', () => {
    should(sum(`sum(cost_usd)  ${DAY}`)).equal(1_030_000 + 9_000_000 + 7_000_000);
  });

  it('should refuse the same folder grouped by cwd once it holds over 100 folders: why the read is never grouped', () => {
    should(() =>
      queryAnalyticsRecords(rows, `sum(cost_usd) by (cwd) {cwd="/work/p/*"} ${DAY}`, { index, timeZone: ZONE }),
    ).throw(AnalyticsGroupLimitError);
  });
});
