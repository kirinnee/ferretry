import { describe, expect, test } from 'bun:test';
import { REASON_WORDS, STATE_WORDS, stopWords, triggerWords } from '../../../app/lib/words.ts';

const NOW = Date.parse('2026-12-09T15:00:00.000Z');

describe('a trigger in words', () => {
  test.each([
    [{ every: '0 9 * * 1-5' }, 'Every weekday at 9:00 AM'],
    [{ every: '0 2 * * *' }, 'Every day at 2:00 AM'],
    [{ every: '30 17 * * 1' }, 'Every Monday at 5:30 PM'],
    [{ every: '*/5 * * * *' }, 'On the schedule */5 * * * *'],
    [{ every: '0 9 * * 1,3' }, 'On the schedule 0 9 * * 1,3'],
    [{ every: '0 9 1 * *' }, 'On the schedule 0 9 1 * *'],
    [{ event: 'pr.opened' }, 'When a pull request is opened'],
    [{ event: 'thing.happened' }, 'When the event thing.happened arrives'],
    [{ after: '10m' }, '10 minutes after the last run ends'],
    [{ after: '1h' }, '1 hour after the last run ends'],
    [{ after: '5x' }, '5 minutes after the last run ends'],
    [{ manual: true as const }, 'Only when you press Run now'],
  ])('%j', (on, words) => {
    expect(triggerWords(on)).toBe(words);
  });
});

describe('a stop rule in words', () => {
  test('nothing named: runs until stopped', () => {
    expect(stopWords({}, NOW, 'America/Los_Angeles')).toEqual(['Runs until you stop it']);
  });

  test('every part says itself', () => {
    expect(stopWords({ maxRuns: 5, haltAfter: 2, until: 'outcome.done' }, NOW, 'UTC')).toEqual([
      'Stops when a run reports it is done',
      'At most 5 rounds for one trigger',
      'Halts after 2 runs in a row fail the same way',
    ]);
    expect(stopWords({ until: 'card.shipped' }, NOW, 'UTC')).toEqual(['Stops when its task reaches shipped']);
    expect(stopWords({ until: '2026-12-10T17:00:00.000Z' as never }, NOW, 'America/Los_Angeles')).toEqual([
      'Stops at tomorrow 9:00 AM',
    ]);
  });
});

test('every state and reason has words', () => {
  expect(STATE_WORDS.halted).toBe('Halted');
  expect(REASON_WORDS.timeout).toBe('ran out of time');
});
