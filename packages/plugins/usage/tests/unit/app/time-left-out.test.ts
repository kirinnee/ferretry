import { describe, expect, it } from 'bun:test';
import type { TimeAnalysis } from '../../../contract/index.ts';
import {
  countedMs,
  kindTotals,
  KIND_IN_SENTENCE,
  NOTHING_LEFT_OUT,
  notCounted,
  notCountedLine,
  START_LEFT_OUT,
  withKindLeftOut,
} from '../../../app/features/time/left-out.ts';
import {
  backgroundFailures,
  durationHeadline,
  HOLLOW_KINDS,
  leftOutRows,
  timeLanes,
  timeRows,
  timelineSummary,
  turnsSummary,
  waitsSummary,
  whereSummary,
} from '../../../app/features/time/time-model.ts';
import { timeAnalysis } from './support/time-analysis.ts';

const HOUR = 3_600_000;
const MIN = 60_000;
/** A ferret that sat idle most of the time: 43 h 13 min idle, 1 h 10 min nothing recorded, 2 h of work. */
const idleOvernight = (): TimeAnalysis => {
  const base = timeAnalysis();
  const totals = [
    { kind: 'idle', waiting: true, ms: 43 * HOUR + 13 * MIN },
    { kind: 'none', waiting: true, ms: HOUR + 10 * MIN },
    { kind: 'model', waiting: false, ms: HOUR + 30 * MIN },
    { kind: 'build', waiting: false, ms: 30 * MIN },
  ] as const;
  return {
    ...base,
    wallMs: totals.reduce((sum, total) => sum + total.ms, 0),
    totals,
    main: [
      { kind: 'idle', waiting: true, from: 0, to: 10 },
      { kind: 'model', waiting: false, from: 10, to: 20 },
    ],
  };
};

describe('what is left out of the time', () => {
  it('starts with idle and nothing recorded left out, and nothing else', () => {
    expect([...START_LEFT_OUT].sort()).toEqual(['idle', 'none']);
    expect(NOTHING_LEFT_OUT.size).toBe(0);
  });

  it('puts one kind back or leaves it out, and answers with the same set when nothing changes', () => {
    const back = withKindLeftOut(START_LEFT_OUT, 'idle', false);
    expect([...back]).toEqual(['none']);
    expect(withKindLeftOut(back, 'idle', false)).toBe(back);
    expect([...withKindLeftOut(back, 'ci', true)].sort()).toEqual(['ci', 'none']);
    expect(withKindLeftOut(START_LEFT_OUT, 'idle', true)).toBe(START_LEFT_OUT);
  });

  it('adds up what is counted, and lists what is not, largest first, only kinds that have time', () => {
    const analysis = idleOvernight();
    expect(kindTotals(analysis).get('model')).toBe(HOUR + 30 * MIN);
    expect(countedMs(analysis, START_LEFT_OUT)).toBe(2 * HOUR);
    expect(countedMs(analysis, NOTHING_LEFT_OUT)).toBe(analysis.wallMs);
    expect(notCounted(analysis, new Set(['idle', 'none', 'ci'])).map(each => each.kind)).toEqual(['idle', 'none']);
  });

  it('says what was not counted in one line, or nothing', () => {
    const analysis = idleOvernight();
    expect(notCountedLine(analysis, START_LEFT_OUT)).toBe(
      'Not counted: idle 43 h 13 min, nothing recorded 1 h 10 min.',
    );
    expect(notCountedLine(analysis, NOTHING_LEFT_OUT)).toBeUndefined();
    expect(notCountedLine(timeAnalysis(), START_LEFT_OUT)).toBeUndefined();
    expect(Object.keys(KIND_IN_SENTENCE).sort()).toEqual(
      ['build', 'ci', 'command', 'ferret', 'idle', 'model', 'none', 'sleep', 'you'].sort(),
    );
    // Every kind is named inside a sentence, so each name starts in lower case ("CI" stays upper inside it).
    for (const word of Object.values(KIND_IN_SENTENCE)) expect(word.charAt(0)).toBe(word.charAt(0).toLowerCase());
    expect(KIND_IN_SENTENCE.ci).toBe('waiting for CI');
  });

  it('gives the rows and shares of what is counted only, which still add up to 100', () => {
    const analysis = idleOvernight();
    const rows = timeRows(analysis, START_LEFT_OUT);
    expect(rows.map(row => row.key)).toEqual(['model', 'build']);
    expect(rows.map(row => row.share)).toEqual([75, 25]);
    expect(timeRows(analysis).map(row => row.key)).toContain('idle');
    expect(timeRows(analysis, NOTHING_LEFT_OUT)[0]?.key).toBe('idle');
  });

  it('words the headline over what is counted, with the same set', () => {
    const analysis = idleOvernight();
    expect(durationHeadline(analysis, START_LEFT_OUT).say).toBe('1 h 30 min of 2 h was spent on model thinking.');
    expect(durationHeadline(analysis).say).toContain('of 46 h 23 min');
    expect(durationHeadline(analysis, new Set(['idle', 'none', 'model', 'build'])).say).toBe(
      'Every kind of time is left out, so there is nothing to count.',
    );
    expect(durationHeadline({ ...analysis, wallMs: 0 }, START_LEFT_OUT).say).toBe('No time has been recorded yet.');
  });

  it('never tells a kind that is left out as 0, and names only the build kinds that are counted', () => {
    const base = timeAnalysis();
    // Model left out: the model's own sentence is not said at all (not "worked for 0 s").
    const noModel = durationHeadline(base, new Set(['model']));
    expect(noModel.sub).not.toContain('The model itself');
    expect(noModel.sub).toBe('Each minute is counted once.');
    expect(durationHeadline(base).sub).toContain('The model itself worked for');
    // CI left out: the sentence names builds and tests only; build left out: waiting for CI only; both counted: all three.
    expect(durationHeadline(base, new Set(['ci', 'model', 'you'])).say).toBe(
      '6.5 min of 9 min went on builds and tests.',
    );
    expect(durationHeadline(base, new Set(['build', 'you'])).say).toMatch(/was spent waiting for CI\.$/u);
    expect(durationHeadline(base).say).toContain('went on builds, tests and CI.');
    // When another kind is the largest, the group is named by what is counted of it.
    expect(durationHeadline(base, new Set(['ci', 'you'])).sub).toMatch(/^Builds and tests took 6\.5 min\./u);
  });

  it('says a cost that is not known as not known, and counts the stretches the daemon folded', () => {
    const analysis = timeAnalysis();
    expect(timelineSummary({ ...analysis, cost: { ...analysis.cost, usdMicros: 0, unpricedCalls: 3 } }, 'cost')).toBe(
      'Cost not known, 4 turns',
    );
    expect(timelineSummary({ ...analysis, cost: { ...analysis.cost, usdMicros: 0, why: 'no prices' } }, 'cost')).toBe(
      'Cost not known, 4 turns',
    );
    const folded = { ...analysis, main: [{ ...analysis.main[0]!, folded: 6 }, ...analysis.main.slice(1)] };
    expect(timelineSummary(folded, 'time')).toBe('2 h 5 min in all, 19 stretches');
  });

  it('dims the bars of a left-out kind and no other', () => {
    const analysis = idleOvernight();
    const lanes = timeLanes(analysis, offset => String(offset), START_LEFT_OUT);
    const bars = lanes[0]?.bars ?? [];
    expect(bars.map(bar => bar.dim === true)).toEqual([true, false]);
    expect((timeLanes(analysis, offset => String(offset))[0]?.bars ?? []).some(bar => bar.dim === true)).toBe(false);
  });

  it('does not report the failures of a kind that is left out as "in the background"', () => {
    const analysis: TimeAnalysis = {
      ...timeAnalysis(),
      main: [{ kind: 'idle', waiting: true, from: 0, to: 10, failed: true, failures: 2 }],
    };
    expect(backgroundFailures(analysis, []).map(each => each.failed)).toEqual([2]);
    expect(backgroundFailures(analysis, [], START_LEFT_OUT)).toEqual([]);
  });
});

describe('the closed line of each section', () => {
  it('says the two largest parts, or why there is none', () => {
    const rows = timeRows(idleOvernight(), START_LEFT_OUT);
    expect(whereSummary(rows, true)).toBe('Model thinking 75%, Builds and tests here 25%');
    expect(whereSummary([], true)).toBe('Only left-out time was recorded.');
    expect(whereSummary([], false)).toBe('Nothing to split yet.');
  });

  it('says how long the timeline is or what it cost, and speaks of what is counted when a kind is left out', () => {
    const analysis = timeAnalysis();
    expect(timelineSummary(analysis, 'time')).toBe('2 h 5 min in all, 14 stretches');
    const sleepy = timeAnalysis({}, [{ kind: 'idle', waiting: true, minutes: 600 }]);
    expect(timelineSummary(sleepy, 'time')).toBe('12 h 5 min in all, 15 stretches');
    expect(timelineSummary(sleepy, 'time', START_LEFT_OUT)).toBe('2 h 5 min counted, 14 stretches');
    expect(timelineSummary(timeAnalysis(), 'time', START_LEFT_OUT)).toBe('2 h 5 min in all, 14 stretches');
    expect(timelineSummary(analysis, 'cost')).toBe('$3.35 over 4 turns');
    expect(timelineSummary({ ...analysis, main: analysis.main.slice(0, 1) }, 'time')).toContain('1 stretch');
    expect(timelineSummary({ ...analysis, turnsTotal: 1 }, 'cost')).toContain('1 turn');
  });

  it('names the longest wait and the dearest turn, or says there is none', () => {
    const analysis = timeAnalysis();
    expect(waitsSummary(analysis)).toBe('Longest: Waiting for you, 38 min');
    expect(waitsSummary({ ...analysis, longestWaits: [] })).toBe('Nothing waited long enough to list.');
    // Idle is left out at the start: it must not name itself every time and hide the waits that are counted.
    const idle = { ...analysis.longestWaits[0]!, kind: 'idle' as const, from: 0, to: 36 * 3_600_000 };
    const withIdle = { ...analysis, longestWaits: [idle, ...analysis.longestWaits] };
    expect(waitsSummary(withIdle, START_LEFT_OUT)).toBe('Longest: Waiting for you, 38 min');
    // Counted again, it is the longest. When only left-out waits exist, the longest of them is named.
    expect(waitsSummary(withIdle, NOTHING_LEFT_OUT)).toContain('36 h');
    expect(waitsSummary({ ...analysis, longestWaits: [idle] }, START_LEFT_OUT)).toContain('36 h');
    expect(turnsSummary(analysis)).toBe('Dearest: Turn 4, $1.08');
    expect(turnsSummary({ ...analysis, turns: [] })).toBe('No turn has a price to list.');
  });
});

describe('the kinds left out as rows', () => {
  it('lists the left-out kinds that have time, largest first, with no share, and draws idle and nothing recorded hollow', () => {
    const analysis = idleOvernight();
    const rows = leftOutRows(analysis, START_LEFT_OUT);
    expect(rows.map(row => row.key)).toEqual(['idle', 'none']);
    expect(rows.every(row => row.share === 0 && row.hollow === true)).toBe(true);
    expect(leftOutRows(analysis, NOTHING_LEFT_OUT)).toEqual([]);
    expect([...HOLLOW_KINDS].sort()).toEqual(['idle', 'none']);
    expect(timeRows(analysis, NOTHING_LEFT_OUT).find(row => row.key === 'idle')?.hollow).toBe(true);
    expect(timeRows(analysis, START_LEFT_OUT).every(row => row.hollow === false)).toBe(true);
  });
});
