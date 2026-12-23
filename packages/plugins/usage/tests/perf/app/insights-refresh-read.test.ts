import { expect, test } from 'bun:test';
import { performance } from 'node:perf_hooks';
import { queryAnalyticsRecords } from '../../../daemon/lib/analytics/results.ts';
import type { AnalyticsRawSession, AnalyticsResponse } from '../../../contract/index.ts';
import { analyticsRangeDays } from '../../../app/features/analytics/analytics-overview.ts';
import { readMachineWindow } from '../../../app/features/analytics/analytics-overview-load.ts';
import { OVERVIEW_REFRESH_MS } from '../../../app/features/analytics/overview-refresh.ts';
import { rawRow } from '../../unit/app/support/analytics-rows.ts';

/**
 * ONE REFRESH OF THE INSIGHTS PAGE, MEASURED: how big and how slow is one whole read of a window of 500 sessions? The page reads
 * again every 30 s while it is looked at; if one whole read is over 300 KB or 300 ms it must read every 60 s instead. The daemon's
 * own query code answers (the real `queryAnalyticsRecords`, with its real page of 100 rows), so the request count, the bytes of
 * each answer and the time are the ones a machine really pays; the transport is not in it (a relay adds its own latency).
 */
const SESSIONS = 500;
const NOW = new Date('2026-12-22T19:00:00Z');
const BYTES_LIMIT = 300 * 1024;
const MS_LIMIT = 300;
const INDEX = {
  schemaVersion: 6,
  sessions: SESSIONS,
  tokenSessions: SESSIONS,
  transcriptSources: SESSIONS,
  indexedTranscriptSources: SESSIONS,
  pendingTranscriptSources: 0,
  sourceErrors: 0,
  refreshing: false,
};

/** 500 sessions spread over the last 30 days, with the strings a real row carries. */
const rows = (): readonly AnalyticsRawSession[] => {
  const days = analyticsRangeDays(30, NOW, 'UTC');
  return Array.from({ length: SESSIONS }, (_, index) => {
    const day = days[index % days.length] as string;
    return rawRow({
      id: `s-${String(index).padStart(4, '0')}-0b6a4d52-91c1-4c1e-8f43-2d6f5e9a7c10`,
      agent: `ferret-${String(index % 37)}`,
      label: `Fix the flaky ${String(index % 53)} test in the usage plugin and write it down`,
      cwd: `/home/kirin/Workspace/personal/ferretry/.worktrees/task-${String(index % 29)}`,
      day,
      week: `2026-W${String(48 + Math.floor((index % 30) / 7))}`,
      createdAt: `${day}T${String(index % 24).padStart(2, '0')}:10:00.000Z`,
      tree: index % 5 === 0 ? `s-${String(index).padStart(4, '0')}` : null,
      parent: index % 5 === 1 ? `s-${String(index - 1).padStart(4, '0')}` : null,
      equivalentApiCostUsdMicros: 100_000 + index * 3_000,
      tokens: 1_000_000 + index * 777,
    });
  });
};

const measure = async (range: number) => {
  const records = rows();
  const days = analyticsRangeDays(range, NOW, 'UTC');
  let requests = 0;
  let bytes = 0;
  let largest = 0;
  const start = performance.now();
  // The wire is JSON both ways: what the daemon answers is written, and what the page gets is parsed.
  const read = async (query: string): Promise<AnalyticsResponse> => {
    const answer = queryAnalyticsRecords(records, query, { index: INDEX, now: NOW.toISOString(), timeZone: 'UTC' });
    const text = JSON.stringify(answer);
    requests += 1;
    bytes += text.length;
    largest = Math.max(largest, text.length);
    return JSON.parse(text) as AnalyticsResponse;
  };
  const window = await readMachineWindow(read, days, { daemonId: 'd1', name: 'studio' });
  const ms = performance.now() - start;
  return { requests, bytes, largest, ms, sessions: window.rows.length };
};

test('one whole read of a window of 500 sessions, and the rhythm it allows', async () => {
  const results = { 7: await measure(7), 14: await measure(14), 30: await measure(30) };
  for (const [range, result] of Object.entries(results))
    console.log(
      `insights read, ${range} days, ${String(SESSIONS)} sessions: ${String(result.requests)} requests, ${String(Math.round(result.bytes / 1024))} KB in all (largest ${String(Math.round(result.largest / 1024))} KB), ${result.ms.toFixed(0)} ms, ${String(result.sessions)} sessions read`,
    );
  // The dearest window a person can choose decides the rhythm.
  const dearest = Object.values(results).reduce((worst, each) => (each.bytes > worst.bytes ? each : worst));
  const slowest = Math.max(...Object.values(results).map(each => each.ms));
  const slow = dearest.bytes > BYTES_LIMIT || slowest > MS_LIMIT;
  expect(OVERVIEW_REFRESH_MS).toBe(slow ? 60_000 : 30_000);
});
