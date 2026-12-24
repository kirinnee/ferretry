import { describe, expect, test } from 'bun:test';
import { afterBegin, LOOK_AGAIN_MS, type RoundsFacts, roundsStep } from '../../../daemon/lib/work/rounds-step.ts';

const NOW = 1_000_000;
const facts = (over: Partial<RoundsFacts> = {}): RoundsFacts => ({
  now: NOW,
  switchOn: true,
  sameConfig: true,
  version: 2,
  run: 'none',
  may: { start: true, version: 2 },
  lead: 'running',
  ...over,
});

describe('the next step of an order to start rounds', () => {
  test('nothing in its way: Loops is asked', () => {
    expect(roundsStep(facts())).toEqual({ step: 'begin' });
  });

  test('a run that is there is written down first, whatever moved meanwhile', () => {
    const moved = facts({ run: 'had', switchOn: false, sameConfig: false, may: { start: false, why: 'x' } });
    expect(roundsStep(moved)).toEqual({ step: 'record' });
  });

  test('a run nobody can read about is never started a second time', () => {
    expect(roundsStep(facts({ run: 'unknown' }))).toMatchObject({ step: 'later', until: NOW + LOOK_AGAIN_MS });
  });

  test('a task that wants it no more, a newer plan and changed settings end the order', () => {
    expect(roundsStep(facts({ may: { start: false, why: 'a question about it is open' } }))).toEqual({
      step: 'cancel',
      why: 'a question about it is open',
    });
    expect(roundsStep(facts({ may: { start: true, version: 3 } }))).toMatchObject({ step: 'cancel' });
    expect(roundsStep(facts({ sameConfig: false }))).toMatchObject({ step: 'cancel' });
  });

  test('switched off, the order ends: it asks nothing, resumes nobody and holds no place', () => {
    expect(roundsStep(facts({ switchOn: false }))).toMatchObject({ step: 'cancel' });
    expect(roundsStep(facts({ switchOn: false, lead: { do: 'resume' } }))).toMatchObject({ step: 'cancel' });
    expect(roundsStep(facts({ switchOn: false, run: 'unknown' }))).toMatchObject({ step: 'cancel' });
  });

  test('a stopped lead: resumed, looked at again later, or asked about', () => {
    expect(roundsStep(facts({ lead: { do: 'resume' } }))).toEqual({ step: 'resume' });
    expect(roundsStep(facts({ lead: { do: 'wait', why: 'out' } }))).toEqual({
      step: 'later',
      until: NOW + LOOK_AGAIN_MS,
      why: 'out',
    });
    expect(roundsStep(facts({ lead: { do: 'ask', why: 'you stopped it', about: 'lead', code: 'warden' } }))).toEqual({
      step: 'ask',
      why: 'you stopped it',
      about: 'lead',
      code: 'warden',
    });
    expect(roundsStep(facts({ lead: { do: 'ask', why: 'gone', about: 'gone', code: 'gone' } }))).toMatchObject({
      about: 'gone',
    });
  });
});

describe('what Loops answered', () => {
  test('started is written down', () => {
    expect(afterBegin({ said: 'started' }, NOW)).toEqual({ step: 'record' });
  });

  test('later waits until its time; no time, or one that is over, never means at once', () => {
    const until = NOW + 10 * LOOK_AGAIN_MS;
    expect(afterBegin({ said: 'later', until, why: 'w' }, NOW)).toEqual({ step: 'later', until, why: 'w' });
    for (const early of [undefined, NOW - 1, NOW])
      expect(afterBegin({ said: 'later', until: early, why: 'w' }, NOW)).toMatchObject({ until: NOW + LOOK_AGAIN_MS });
    expect(afterBegin({ said: 'unknown', why: 'w' }, NOW)).toMatchObject({ step: 'later', until: NOW + LOOK_AGAIN_MS });
  });

  test('a wait says whether it has an end of its own', () => {
    const open = [
      afterBegin({ said: 'later', why: 'w' }, NOW),
      afterBegin({ said: 'unknown', why: 'w' }, NOW),
      roundsStep(facts({ run: 'unknown' })),
      roundsStep(facts({ lead: { do: 'wait', why: 'w', open: true } })),
    ];
    for (const each of open) expect(each).toMatchObject({ step: 'later', open: true });
    for (const each of [
      afterBegin({ said: 'later', until: NOW - 1, why: 'w' }, NOW),
      roundsStep(facts({ lead: { do: 'wait', why: 'w' } })),
    ])
      expect(each).not.toHaveProperty('open');
  });

  test('what only the owner can lift, and any other no, is one question', () => {
    expect(afterBegin({ said: 'needs-yes', why: 'w' }, NOW)).toEqual({
      step: 'ask',
      why: 'w',
      about: 'start',
      code: 'needs-yes',
    });
    expect(afterBegin({ said: 'refused', why: 'w' }, NOW)).toEqual({
      step: 'ask',
      why: 'w',
      about: 'start',
      code: 'refused',
    });
    // Loops may say which trouble it is; its own word is the name then
    expect(afterBegin({ said: 'refused', why: 'w', code: 'no-second-maker' }, NOW)).toMatchObject({
      code: 'no-second-maker',
    });
  });
});
