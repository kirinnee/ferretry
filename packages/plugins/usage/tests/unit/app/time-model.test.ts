import { describe, expect, it } from 'bun:test';
import { clockText, formatDuration } from '../../../app/features/time/format.ts';
import {
  costHeadline,
  costRows,
  costTimeline,
  durationHeadline,
  sharesOf,
  spanLabel,
  timeLanes,
  timeRows,
  backgroundFailures,
} from '../../../app/features/time/time-model.ts';
import { timeAnalysis } from './support/time-analysis.ts';

const clock = (offset: number): string => `@${String(Math.round(offset / 60_000))}`;

describe('usage#0 Time page words and numbers', () => {
  it('spells durations as 1 h 37 min, 8.6 min and 40 s, never 60 s or 1 h 60 min', () => {
    expect(formatDuration(40_000)).toBe('40 s');
    expect(formatDuration(59_700)).toBe('1 min');
    expect(formatDuration(8.6 * 60_000)).toBe('8.6 min');
    expect(formatDuration(9.97 * 60_000)).toBe('10 min');
    expect(formatDuration(97 * 60_000)).toBe('1 h 37 min');
    expect(formatDuration(5 * 3_600_000)).toBe('5 h');
    expect(formatDuration(119.6 * 60_000)).toBe('2 h');
  });

  it('writes the day and month in the axis of a ferret that crossed a midnight', () => {
    const at = Date.UTC(2026, 11, 20, 17, 0);
    expect(clockText(at, 'UTC', { seconds: false, day: true })).toBe('Sun 20 Dec, 5:00 PM');
    expect(clockText(at, 'UTC', { seconds: true, day: false })).toBe('5:00:00 PM');
  });

  it('makes shares that add up to 100, with no non-zero part shown as 0%', () => {
    for (const values of [
      [1, 1, 1],
      [97.4, 2.5, 0.1],
      [5, 0, 5],
      [1, 1_000_000],
    ]) {
      const shares = sharesOf(values);
      expect(shares.reduce((sum, share) => sum + share, 0)).toBe(100);
      for (const [index, value] of values.entries()) if (value > 0) expect(shares[index]).toBeGreaterThanOrEqual(1);
    }
    expect(sharesOf([0, 0])).toEqual([0, 0]);
  });

  it('names builds, tests and CI when they are the largest group, and otherwise the honest largest', () => {
    const base = timeAnalysis();
    expect(durationHeadline(base).say).toBe('57 min of 2 h 5 min went on builds, tests and CI.');
    const quiet = {
      ...base,
      totals: [
        { kind: 'ferret' as const, waiting: true, ms: 190 * 60_000 },
        { kind: 'ci' as const, waiting: true, ms: 60 * 60_000 },
        // The totals add up to the whole, as the daemon's always do.
        { kind: 'model' as const, waiting: false, ms: 50 * 60_000 },
      ],
      wallMs: 300 * 60_000,
    };
    expect(durationHeadline(quiet).say).toBe('3 h 10 min of 5 h was spent waiting for another ferret.');
    expect(durationHeadline(quiet).sub).toContain('Builds, tests and CI took 1 h');
    expect(durationHeadline({ ...base, wallMs: 0, totals: [] }).say).toBe('No time has been recorded yet.');
  });

  it('says a cost with its turns and what long waits made it pay, and says when nothing could be priced', () => {
    const base = timeAnalysis();
    expect(costHeadline(base).say).toBe('$3.35 in 4 turns. $0.68 of it was paid because of long waits.');
    const unpriced = {
      ...base,
      cost: {
        usdMicros: 0,
        parts: { cached: 0, rebuilt: 0, fresh: 0, output: 0 },
        unpricedCalls: 9,
        why: 'no rate for this model',
      },
    };
    expect(costHeadline(unpriced)).toEqual({
      say: 'Cost not known.',
      sub: 'no rate for this model',
    });
    // A reason and no amount is never "$0.00 in 0 turns".
    const reasonOnly = { ...unpriced, turns: [], turnsTotal: 0, cost: { ...unpriced.cost, unpricedCalls: 0 } };
    expect(costHeadline(reasonOnly).say).toBe('Cost not known.');
    const noWaits = { ...base, cost: { ...base.cost, parts: { ...base.cost.parts, rebuilt: 0 } } };
    expect(costHeadline(noWaits).say).toBe('$3.35 in 4 turns.');
  });

  it('counts a failed command once, wherever it is marked: its main span, or its row beside the ferret', () => {
    const base = timeAnalysis();
    const unmarked = { ...base, main: base.main.map(({ failed: _failed, ...span }) => span) };
    const beside = (kind: 'build' | 'sleep', failed: boolean) => ({
      kind,
      waiting: kind === 'sleep',
      from: 60_000,
      to: 900_000,
      turn: 2,
      tool: 'Bash',
      target: 'bun',
      offset: 10,
      endKnown: true,
      ...(failed ? { failed: true as const } : {}),
    });
    const failedOf = (analysis: typeof base, key: string): number | undefined =>
      timeRows(analysis).find(row => row.key === key)?.failed;
    // A plain failed command: marked on its main span.
    expect(failedOf(base, 'build')).toBe(1);
    // A failed command left running (Claude's background one, or Codex's): marked on its row beside, and its polls are not.
    expect(failedOf({ ...unmarked, beside: [beside('build', true)], besideTotal: 1 }, 'build')).toBe(1);
    // One that did not fail marks nothing, and each failed one is counted once.
    expect(failedOf({ ...unmarked, beside: [beside('build', false)], besideTotal: 1 }, 'build')).toBe(0);
    expect(failedOf({ ...base, beside: [beside('build', true)], besideTotal: 1 }, 'build')).toBe(2);
    // A kind that failed only in the background and has no time in the totals has no row: it is said apart, not lost.
    const only = { ...unmarked, beside: [beside('sleep', true)], besideTotal: 1 };
    expect(timeRows(only).some(row => row.key === 'sleep')).toBe(false);
    expect(backgroundFailures(only, timeRows(only))).toEqual([{ word: 'Waiting in a sleep', failed: 1 }]);
    expect(backgroundFailures(base, timeRows(base))).toEqual([]);
  });

  it('lists where it went largest first with shares that add up, waiting rows striped', () => {
    const rows = timeRows(timeAnalysis());
    expect(rows.map(row => row.word)).toEqual([
      'Waiting for CI',
      'Waiting for you',
      'Model thinking',
      'Builds and tests here',
      'Other commands and tools',
    ]);
    expect(rows.reduce((sum, row) => sum + row.share, 0)).toBe(100);
    // A failure is told in words in its row, never only by a colour.
    expect(rows.find(row => row.key === 'build')?.failed).toBe(1);
    expect(rows.filter(row => row.failed > 0)).toHaveLength(1);
    expect(rows.map(row => row.striped)).toEqual([true, true, false, false, false]);
    expect(costRows(timeAnalysis()).reduce((sum, row) => sum + row.share, 0)).toBe(100);
  });

  it('puts words on bars, never a command line', () => {
    expect(spanLabel({ kind: 'model', turn: 8 })).toBe('Turn 8');
    expect(spanLabel({ kind: 'build', tool: 'Bash', target: 'bun', command: 'test' })).toBe('Tests (bun)');
    expect(spanLabel({ kind: 'command', tool: 'Bash', target: 'git', command: 'git' })).toBe('git');
    expect(spanLabel({ kind: 'command', tool: 'Read', target: 'time.ts' })).toBe('Read time.ts');
    expect(spanLabel({ kind: 'command', tool: 'Bash', target: 'rg', command: 'search' as never })).toBe('Search (rg)');
    expect(spanLabel({ kind: 'you' })).toBe('Waiting for you');
    expect(spanLabel({ kind: 'command', folded: 40 })).toBe('40 short stretches');
  });

  it('draws background commands in their own lane only when there are some, and says an unknown end', () => {
    const base = timeAnalysis();
    const lanes = timeLanes(base, clock);
    expect(lanes.map(lane => lane.label)).toEqual(['What it was doing', 'In the background, not in the totals']);
    expect(lanes[1]?.short).toBe('Background, not in totals');
    expect(lanes[1]?.bars[0]?.readout).toContain('end not recorded');
    expect(timeLanes({ ...base, beside: [], besideTotal: 0 }, clock)).toHaveLength(1);
    const failed = lanes[0]?.bars.find(bar => bar.failed === true);
    expect(failed?.readout).toContain('1 failed');
    expect(failed?.readout).not.toMatch(/bun test/);
  });

  it('lays the cost on a money axis: a bar per turn and its parts under it, adding up to the turn', () => {
    const base = timeAnalysis();
    const { lanes, length, start } = costTimeline(base, clock);
    expect([length, start]).toEqual([base.cost.usdMicros, 0]);
    const [turns, parts] = lanes;
    expect(turns?.bars).toHaveLength(4);
    // A turn is no category of cost: its colour is none of the four parts'.
    expect(new Set(turns?.bars.map(bar => bar.tone))).toEqual(new Set(['var(--fg-soft)']));
    expect(parts?.bars.some(bar => bar.tone === 'var(--fg-soft)')).toBe(false);
    const first = turns?.bars[0];
    const own = parts?.bars.filter(bar => bar.key.startsWith('p:1:')) ?? [];
    expect(own.reduce((sum, bar) => sum + bar.to - bar.from, 0)).toBe((first?.to ?? 0) - (first?.from ?? 0));
  });
});

describe('a stretch under half a second', () => {
  it('is said as "under 1 s", never "0 s"; nothing at all is still "0 s"', () => {
    expect(formatDuration(300)).toBe('under 1 s');
    expect(formatDuration(499)).toBe('under 1 s');
    expect(formatDuration(500)).toBe('1 s');
    expect(formatDuration(0)).toBe('0 s');
  });
});
