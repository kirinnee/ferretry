import { describe, expect, test } from 'bun:test';
import { SpeakerLock } from '../../../daemon/lib/speaker/lock.ts';
import { ASK_COOLDOWN_MS } from '../../../daemon/lib/speaker/thresholds.ts';

/**
 * A TURN OF A VOICE THE PERSON SAID TO IGNORE NEVER COUNTS TOWARD ASKING AGAIN (the final speaker-lock review, P2-1). After "Ignore them" and
 * the cooldown, two dropped turns of that voice plus ONE stray 0.75 s window of anyone else reopened the question: the stray window made
 * the turns' sample "heard", and the turns counted toward the ask. A turn that is mostly the ignored voice counts for nothing, so only a
 * different voice talking for a while asks.
 */

const ME = Float32Array.of(1, 0, 0, 0);
const TV = Float32Array.of(0, 1, 0, 0);
const NEW = Float32Array.of(0, 0, 1, 0);
const STRAY = Float32Array.of(0, 0.3, 0.95, 0);
const HOP = 0.75;

const world = () => {
  let at = 0;
  const lock = new SpeakerLock();
  const win = (embedding: Float32Array, count = 1): void => {
    for (let each = 0; each < count; each += 1) {
      at += HOP * 1_000;
      lock.observe({ embedding, seconds: HOP, atMs: at });
    }
  };
  const drop = () => lock.judge({ hasMe: false, best: 0, seconds: 3, atMs: at, overReply: false, words: 'x' });
  const dropped = (...voices: [Float32Array, number][]) => {
    lock.beginTurn();
    for (const [voice, count] of voices) win(voice, count);
    return drop();
  };
  lock.beginTurn();
  win(ME, 5);
  lock.judge({ hasMe: true, best: 1, seconds: 3, atMs: at, overReply: false, words: 'x' });
  dropped([TV, 4]);
  expect(dropped([TV, 4]).asked).toBe(0);
  expect(lock.answer(0, 'ignore', at)).toBe(true);
  at += ASK_COOLDOWN_MS + 10_000;
  return { lock, dropped };
};

describe('speaker lock: an ignored voice never counts toward asking again', () => {
  test('two turns of it and one stray window beside them ask nothing', () => {
    const { lock, dropped } = world();
    expect(dropped([TV, 4]).asked).toBeUndefined();
    expect(dropped([TV, 3], [STRAY, 1]).asked).toBeUndefined();
    expect(lock.ask).toBeUndefined();
  });

  test('a different voice that talks for a while still asks', () => {
    const { dropped } = world();
    expect(dropped([NEW, 4]).asked).toBeUndefined();
    expect(dropped([NEW, 4]).asked).toBe(1);
  });

  test('a turn with over a second of a different voice counts, whatever ignored window sits in it', () => {
    const { dropped } = world();
    expect(dropped([NEW, 2], [TV, 1]).asked).toBeUndefined();
    expect(dropped([NEW, 2], [TV, 1]).asked).toBe(1);
  });
});
