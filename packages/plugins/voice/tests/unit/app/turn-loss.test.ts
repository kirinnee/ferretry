import { describe, expect, test } from 'bun:test';
import {
  RECONNECT_ATTEMPTS,
  RESTART_SENTENCE,
  DROPPED_SENTENCE,
  lostATurn,
  lostSentence,
  reconnectDelayMs,
  reconnectFailedSentence,
  shouldReconnect,
  turnInFlight,
  unreachableSentence,
  withRestartNote,
} from '../../../app/lib/voice-mode/turn-loss.ts';

describe('turn-loss', () => {
  test('a normal end or a refusal is never reopened; any other close is', () => {
    expect(shouldReconnect({ code: 1000 })).toBe(false);
    expect(shouldReconnect({ code: 4401 })).toBe(false);
    expect(shouldReconnect({ code: 4403 })).toBe(false);
    // Not enough memory: the person decides when to try again.
    expect(shouldReconnect({ code: 4413 })).toBe(false);
    expect(shouldReconnect({ code: 1006 })).toBe(true);
    expect(shouldReconnect({ code: undefined })).toBe(true);
    // Refused before it opened: a permission is an answer; a busy machine, or one that is starting, is not.
    for (const status of [401, 403]) expect(shouldReconnect({ code: undefined, status })).toBe(false);
    for (const status of [409, 429, 500, 503]) expect(shouldReconnect({ code: undefined, status })).toBe(true);
  });

  test('the reopens outlast a connection limit of 60 s, and never fill one: six at most in any minute', () => {
    const waits = Array.from({ length: RECONNECT_ATTEMPTS }, (_, index) => reconnectDelayMs(index + 1));
    const tries = waits.map((_, index) => waits.slice(0, index + 1).reduce((sum, wait) => sum + wait, 0));
    expect(tries.at(-1)).toBeGreaterThanOrEqual(75_000);
    for (const from of tries)
      expect(tries.filter(at => at >= from && at < from + 60_000).length).toBeLessThanOrEqual(6);
    // The first tries are quick, for a link that only blinked, and no wait is shorter than the one before it.
    expect(tries.slice(0, 3)).toEqual([500, 2_500, 7_500]);
    expect(waits).toEqual([...waits].sort((a, b) => a - b));
    expect(reconnectDelayMs(0)).toBe(waits[0] as number);
    expect(reconnectDelayMs(99)).toBe(waits.at(-1) as number);
  });

  test('a turn is lost only by an abrupt close with a turn open and no sentence of the machine own', () => {
    expect(lostATurn({ code: 1006 }, true)).toBe(true);
    expect(lostATurn({ code: undefined }, true)).toBe(true);
    expect(lostATurn({ code: 1012, sentence: '' }, true)).toBe(true);
    expect(lostATurn({ code: 1006 }, false)).toBe(false);
    expect(lostATurn({ code: 1006, sentence: 'The machine is busy.' }, true)).toBe(false);
    expect(lostATurn({ code: 1000 }, true)).toBe(false);
    expect(lostATurn({ code: 4403 }, true)).toBe(false);
    // A silent page (4408) and audio faster than real time (1008) lose the open turn too, and say so in their own words.
    expect(lostATurn({ code: 4408 }, true)).toBe(true);
    expect(lostATurn({ code: 1008 }, true)).toBe(true);
    expect(lostATurn({ code: 1008, sentence: 'x' }, true)).toBe(true);
    expect(lostATurn({ code: 4429 }, true)).toBe(false);
    expect(lostATurn({ code: 4450 }, true)).toBe(false);
    expect(lostSentence(4408)).toBe(DROPPED_SENTENCE);
    expect(lostSentence(1008)).toBe(DROPPED_SENTENCE);
    expect(lostSentence(1006)).toBe(RESTART_SENTENCE);
  });

  test('the restart note follows the text only when a turn was lost', () => {
    expect(withRestartNote('Stopped.', false)).toBe('Stopped.');
    expect(withRestartNote('Stopped.', true)).toBe(`Stopped. ${RESTART_SENTENCE}`);
  });

  test('a turn is in flight from its start until its own outcome arrives', () => {
    expect(turnInFlight({ turn: 0 })).toBe(false);
    expect(turnInFlight({ turn: 2 })).toBe(true);
    expect(turnInFlight({ turn: 2, last: { turn: 1 } })).toBe(true);
    expect(turnInFlight({ turn: 2, last: { turn: 2 } })).toBe(false);
  });

  test('the sentences name the machine', () => {
    expect(unreachableSentence('Studio')).toContain('Studio cannot be reached');
    expect(reconnectFailedSentence('Studio')).toContain('Lost Studio and could not reconnect');
  });
});
