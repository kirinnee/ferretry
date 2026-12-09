import { describe, expect, test } from 'bun:test';
import { DEFAULT_MACHINE_LOOP_CEILING, DEFAULT_PROJECT_LOOP_SETTINGS } from '../../../contract/index.ts';
import { actionsFor, limitsOf, loopView } from '../../../app/lib/vm-loop.ts';
import { loopRow, runRow, summary } from '../../support/app-fixtures.ts';

const NOW = Date.parse('2026-12-09T15:00:00.000Z');
const PT = 'America/Los_Angeles';
const limits = (loop = loopRow()) => limitsOf(loop, DEFAULT_PROJECT_LOOP_SETTINGS, DEFAULT_MACHINE_LOOP_CEILING);

describe('which actions fit a state', () => {
  test.each([
    ['on', ['run', 'pause', 'stop', 'edit']],
    ['paused', ['resume', 'stop', 'edit']],
    ['halted', ['resume', 'stop', 'edit']],
    ['done', ['resume', 'edit']],
    ['off', ['edit']],
  ] as const)('%s', (state, actions) => {
    expect(actionsFor({ state })).toEqual(actions);
  });
});

describe('one loop as a screen', () => {
  test('trigger, next time with its zone, stop rule and the three bars with who set each limit', () => {
    const tighter = loopRow({}, { budget: { minutes: 15, runsPerDay: 4 } });
    const view = loopView(tighter, summary(), limits(tighter), [runRow()], NOW, PT);
    expect(view.trigger).toBe('Every weekday at 9:00 AM');
    expect(view.next).toBe('Next run 9:00 AM PST');
    expect(view.stop).toEqual(['At most 5 rounds for one trigger', 'Halts after 2 runs in a row fail the same way']);
    const [runs, time, dollars] = view.bars;
    expect(runs).toMatchObject({
      label: 'Runs today',
      used: '3 of 4',
      fraction: 3 / 4,
      tone: 'ok',
      setBy: "this loop's limit",
    });
    expect(time).toMatchObject({ used: '12 of 15 min', setBy: "this loop's limit" });
    expect(dollars).toMatchObject({ used: '$1.20 of $5', setBy: "your project's limit" });
    expect(view.actions).toEqual(['run', 'pause', 'stop', 'edit']);
    expect(view.note).toBeNull();
  });

  test('spend unknown has no bar fill and says so', () => {
    const view = loopView(loopRow(), summary({ usdToday: null }), limits(), [], NOW, PT);
    expect(view.bars[2]).toMatchObject({ used: 'spend unknown', fraction: null, tone: 'pend' });
    expect(view.bars[1]).toMatchObject({ used: '0 of 30 min' });
  });

  test('a bar fills red at the limit and amber near it, and never past full', () => {
    expect(loopView(loopRow(), summary({ runsToday: 8 }), limits(), [], NOW, PT).bars[0]).toMatchObject({
      fraction: 1,
      tone: 'err',
    });
    expect(loopView(loopRow(), summary({ runsToday: 7 }), limits(), [], NOW, PT).bars[0]?.tone).toBe('warn');
    expect(loopView(loopRow(), summary({ runsToday: 20 }), limits(), [], NOW, PT).bars[0]?.fraction).toBe(1);
  });

  test('no summary counts as nothing today', () => {
    expect(loopView(loopRow(), undefined, limits(), [], NOW, PT).bars[0]).toMatchObject({ used: '0 of 8' });
  });

  test('a loop zone different from the viewer’s is named; the same one is not', () => {
    const tokyo = loopRow({}, { tz: 'Asia/Tokyo' });
    expect(loopView(tokyo, summary(), limits(tokyo), [], NOW, PT).trigger).toBe(
      'Every weekday at 9:00 AM (Asia/Tokyo)',
    );
    const none = loopRow({}, { tz: undefined });
    expect(loopView(none, summary(), limits(none), [], NOW, PT).trigger).toBe('Every weekday at 9:00 AM');
  });

  test('a halted loop says why', () => {
    const halted = loopRow({ state: 'halted', failClass: 'timeout', failStreak: 2 });
    const view = loopView(halted, summary(), limits(halted), [], NOW, PT);
    expect(view.note).toBe('Halted after 2 runs in a row ended with “timeout”.');
    expect(view.next).toBeNull();
    // halted with no class has nothing to say
    expect(loopView(loopRow({ state: 'halted' }), summary(), limits(), [], NOW, PT).note).toBeNull();
  });

  test('the minutes bar reads the newest run that has both ends', () => {
    const unfinished = runRow({ runId: 'L1:r2', endedAt: null });
    const view = loopView(loopRow(), summary(), limits(), [unfinished, runRow()], NOW, PT);
    expect(view.bars[1]?.used).toBe('12 of 30 min');
  });
});
