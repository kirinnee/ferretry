/** The words of a loop's page: every state, trigger and end of a run is said in words a person reads. */
import { describe, expect, it } from 'bun:test';
import { haltedWhy, loopState, loopTrigger, runTone, runWhy, runWords } from '../../../../rounds/app/lib/loop-view.ts';
import { LOOP_STATES, REASON_CLASSES, RUN_OUTCOMES, RUN_STATES } from '../../../contract/index.ts';

const how = (state: (typeof RUN_STATES)[number], outcome: (typeof RUN_OUTCOMES)[number] | null = null) => ({
  state,
  outcome,
  reasonClass: null,
});

describe('the words of a loop', () => {
  it('says each state in its own word', () => {
    expect(LOOP_STATES.map(state => loopState(state).word)).toEqual([
      'Off',
      'On',
      'Paused',
      'Stopped by itself',
      'Done',
    ]);
  });

  it('says why it stopped by itself, and only then', () => {
    expect(haltedWhy({ state: 'halted', failClass: 'timeout', failStreak: 3 })).toBe(
      'The last 3 runs failed: it took too long.',
    );
    expect(haltedWhy({ state: 'halted', failClass: 'budget', failStreak: 1 })).toBe(
      'The last run failed: the budget was used up.',
    );
    expect(haltedWhy({ state: 'halted', failClass: null, failStreak: 0 })).toBeUndefined();
    expect(haltedWhy({ state: 'on', failClass: 'timeout', failStreak: 1 })).toBeUndefined();
  });

  it('says when it runs', () => {
    const clock = (every: string, tz?: string): string =>
      loopTrigger({ on: { every }, ...(tz === undefined ? {} : { tz }) }, 'America/Los_Angeles');
    expect(clock('0 9 * * *', 'America/Los_Angeles')).toBe('Every day at 9:00 AM');
    expect(clock('30 17 * * 1-5', 'Asia/Singapore')).toBe('Monday to Friday at 5:30 PM GMT+8');
    expect(clock('0 9 1 * *', 'Asia/Singapore')).toBe('By the clock (0 9 1 * *, GMT+8)');
    expect(clock('*/15 * * * *')).toBe('Every 15 minutes');
    expect(clock('5 * * * *')).toBe('Every hour, at :05');
    // What people seldom write is shown as it was written.
    for (const timer of ['0 9 1 * *', '0 9 * 2 *', '0 9,17 * * *', '0 9 * * 1,3', '0-10 * * * *'])
      expect(clock(timer)).toBe(`By the clock (${timer})`);
    expect(loopTrigger({ on: { event: 'pr.opened' } as never })).toBe('When pr.opened happens');
    expect(loopTrigger({ on: { after: '30m' } as never })).toBe('30m after the run before');
    expect(loopTrigger({ on: { manual: true } as never })).toBe('When somebody starts it');
  });
});

describe('the words of a run', () => {
  it('says how it stands or ended', () => {
    expect(RUN_STATES.filter(state => state !== 'done').map(state => runWords(how(state)))).toEqual([
      'Waiting',
      'Starting',
      'Running',
      'Failed',
      'Skipped',
      'Stopped',
    ]);
    expect(RUN_OUTCOMES.map(outcome => runWords(how('done', outcome)))).toEqual([
      'Changed something',
      'Nothing to do',
      'Blocked',
      'Needs you',
      'Reached the goal',
      'No report',
    ]);
    expect(runWords(how('done'))).toBe('Finished');
  });

  it('says why it did not do its work, one sentence for each reason', () => {
    const said = REASON_CLASSES.map(reasonClass => runWhy({ reasonClass }));
    expect(new Set(said).size).toBe(REASON_CLASSES.length);
    expect(said[0]).toBe('It took too long.');
    expect(runWhy({ reasonClass: null })).toBeUndefined();
  });

  it('colours a failure, a wait and a good end apart, and leaves the rest without a colour', () => {
    expect(runTone(how('failed'))).toBe('err');
    expect(runTone(how('done', 'blocked'))).toBe('warn');
    expect(runTone(how('done', 'needs-owner'))).toBe('warn');
    expect(runTone(how('done', 'changed'))).toBe('ok');
    expect(runTone(how('running'))).toBeUndefined();
  });
});
