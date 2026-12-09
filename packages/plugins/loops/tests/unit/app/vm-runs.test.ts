import { describe, expect, test } from 'bun:test';
import { foldReport, runRowView, todayOf } from '../../../app/lib/vm-runs.ts';
import { runRow } from '../../support/app-fixtures.ts';

const NOW = Date.parse('2026-12-09T20:00:00.000Z');
const PT = 'America/Los_Angeles';

describe('one run as a row', () => {
  test('a finished run: outcome, round and trigger, when and how long, spend', () => {
    expect(runRowView(runRow(), NOW, PT)).toEqual({
      runId: 'L1:r1',
      what: 'Round 1 · pr:2871',
      state: { label: 'Finished', tone: 'ok' },
      outcome: 'Changed something',
      when: '9:00 AM · 12 min',
      spend: '$0.40',
    });
  });

  test('running, not started, failed with a reason, and with nothing yet', () => {
    expect(runRowView(runRow({ state: 'running', endedAt: null, outcome: null }), NOW, PT)).toMatchObject({
      when: '9:00 AM · running',
      outcome: 'No outcome yet',
      state: { tone: 'accent' },
    });
    expect(
      runRowView(runRow({ state: 'queued', startedAt: null, endedAt: null, outcome: null, usd: null }), NOW, PT),
    ).toMatchObject({
      when: 'Not started',
      spend: 'spend unknown',
    });
    expect(runRowView(runRow({ state: 'failed', outcome: null, reasonClass: 'timeout' }), NOW, PT)).toMatchObject({
      outcome: 'It ran out of time',
      state: { tone: 'err' },
    });
    expect(runRowView(runRow({ state: 'skipped', outcome: null }), NOW, PT).state.tone).toBe('warn');
  });
});

describe('a report folded to a few lines', () => {
  test('short stays whole; long folds', () => {
    expect(foldReport('a\nb')).toEqual({ text: 'a\nb', folded: false });
    const long = Array.from({ length: 10 }, (_, n) => `line ${String(n)}`).join('\n');
    const folded = foldReport(long);
    expect(folded.folded).toBe(true);
    expect(folded.text.split('\n')).toHaveLength(6);
    expect(foldReport(long, 10).folded).toBe(false);
  });
});

describe('today’s numbers from the newest runs', () => {
  const DAY = Date.parse('2026-12-09T08:00:00.000Z');
  test('runs started since the day began, spend summed over the ones that know it', () => {
    const runs = [
      runRow({ runId: 'L1:r3', startedAt: '2026-12-09T18:00:00.000Z', usd: 0.5 }),
      runRow({ runId: 'L1:r2', startedAt: '2026-12-09T17:00:00.000Z', usd: null }),
      runRow({ runId: 'L1:r1', startedAt: '2026-12-08T17:00:00.000Z', usd: 9 }),
      runRow({ runId: 'L1:r4', startedAt: null, endedAt: null, state: 'queued' }),
    ];
    expect(todayOf(runs, DAY)).toEqual({ runsToday: 2, usdToday: 0.5 });
  });

  test('no cost known is unknown, and no runs is zero', () => {
    expect(todayOf([runRow({ usd: null })], DAY)).toEqual({ runsToday: 1, usdToday: null });
    expect(todayOf([], DAY)).toEqual({ runsToday: 0, usdToday: null });
  });
});
