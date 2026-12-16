import { describe, expect, test } from 'bun:test';
import { SpeakerLock, type TurnSummary } from '../../../daemon/lib/speaker/lock.ts';
import {
  RELEARN_LOUD_ANY_DB,
  RELEARN_LOUD_DB,
  RELEARN_THROWN_SAME,
  SPEAKER_THRESHOLDS,
} from '../../../daemon/lib/speaker/thresholds.ts';

const voice = (degrees: number): Float32Array =>
  Float32Array.of(Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180), 0, 0);

const ME = voice(0);
const TV = voice(180);
const TV_HOST_TWO = voice(90);
const SOMEONE = voice(270);
const cosineTo = (degreesFromTv: number): Float32Array => voice(180 - degreesFromTv);
/** Cosine .45 to the television: a lookalike, over the .40 bar of a thrown print. */
const LOOKALIKE = voice(180 - (Math.acos(0.45) * 180) / Math.PI);
const ROOM = -30;
const HOP = 0.75;

let clock = 0;
const heard = (lock: SpeakerLock, embedding: Float32Array, levelDb: number) => {
  clock += HOP * 1_000;
  return lock.observe({ embedding, seconds: HOP, atMs: clock, levelDb });
};
const run = (lock: SpeakerLock, embedding: Float32Array, levelDb: number, count: number): void => {
  for (let index = 0; index < count; index += 1) heard(lock, embedding, levelDb);
};
const turn = (): TurnSummary => {
  clock += 1_000;
  return { hasMe: true, best: 0.8, seconds: 3, atMs: clock, overReply: false, words: 'hello there' };
};

/** The television enrolled first (a room at -30 dB), its other host was dropped, the person said `me`, and the television goes on. */
const thrownAway = (): SpeakerLock => {
  clock = 0;
  const lock = new SpeakerLock();
  run(lock, TV, ROOM, 5);
  lock.judge(turn());
  run(lock, TV_HOST_TWO, ROOM, 6);
  expect(lock.judge(turn()).asked).toBe(0);
  expect(lock.answer(0, 'me', clock)).toBe(true);
  run(lock, TV, ROOM, 4);
  return lock;
};

describe('speaker lock: re-learning counts a clearly louder voice, even a lookalike of the thrown one', () => {
  test('the numbers: 3 dB over the room with the cosine bar, 6 dB over it whatever the cosine', () => {
    expect([RELEARN_LOUD_DB, RELEARN_LOUD_ANY_DB]).toEqual([3, 6]);
    expect(SPEAKER_THRESHOLDS.relearnLoudDb).toBe(RELEARN_LOUD_DB);
    expect(SPEAKER_THRESHOLDS.relearnLoudAnyDb).toBe(RELEARN_LOUD_ANY_DB);
  });

  test('(a) a loud lookalike window (cosine .45 to the thrown voice, 7 dB over the room) counts', () => {
    const lock = thrownAway();
    expect(lock.label(LOOKALIKE, { db: ROOM + 7, atMs: clock }).label).toBe('me');
    expect(heard(lock, LOOKALIKE, ROOM + 7).label).toBe('me');
  });

  test('the thrown voice itself never counts, however loud: cosine .8 at +10 dB is out, an owner lookalike at cosine .5 and +7 dB is in', () => {
    expect(RELEARN_THROWN_SAME).toBe(0.65);
    expect(SPEAKER_THRESHOLDS.relearnThrownSame).toBe(RELEARN_THROWN_SAME);
    const lock = thrownAway();
    expect(heard(lock, cosineTo((Math.acos(0.8) * 180) / Math.PI), ROOM + 10).label).toBe('other');
    expect(heard(lock, TV, ROOM + 10).label).toBe('other');
    expect(heard(lock, cosineTo((Math.acos(0.5) * 180) / Math.PI), ROOM + 7).label).toBe('me');
  });

  test('(b) a window 4 dB over the room counts only when it is under .40 to every thrown print', () => {
    const lock = thrownAway();
    expect(heard(lock, LOOKALIKE, ROOM + 4).label).toBe('other');
    expect(heard(lock, ME, ROOM + 4).label).toBe('me');
  });

  test('(c) a window 2 dB over the room never counts, whatever it sounds like', () => {
    const lock = thrownAway();
    for (const voiceOf of [ME, SOMEONE, LOOKALIKE, TV_HOST_TWO])
      expect(heard(lock, voiceOf, ROOM + 2).label).toBe('other');
    expect(lock.voices).toBe(0);
  });

  test('a window just under 6 dB that sounds like the thrown voice is not learned; the thrown voice itself never is', () => {
    const lock = thrownAway();
    expect(heard(lock, LOOKALIKE, ROOM + RELEARN_LOUD_ANY_DB - 0.5).label).toBe('other');
    expect(heard(lock, TV, ROOM).label).toBe('other');
  });

  test('(d) nothing relaxes with time: a long quiet stretch of voiced windows never lowers the bar', () => {
    const lock = thrownAway();
    // 60 windows is 45 s of the person, 2 dB over the room (the television keeps talking, so the room stays known): the old 8 s
    // relaxation would have let them in.
    for (let index = 0; index < 60; index += 1) {
      expect(heard(lock, ME, ROOM + 2).label).toBe('other');
      if (index % 4 === 3) heard(lock, TV, ROOM);
    }
    run(lock, TV_HOST_TWO, ROOM + 2, 8);
    expect(lock.voices).toBe(0);
    expect(lock.state).toBe('learning');
    // The bar is still 3 dB with the cosine rule, 6 dB without it.
    expect(heard(lock, LOOKALIKE, ROOM + 5).label).toBe('other');
    expect(heard(lock, ME, ROOM + 3).label).toBe('me');
  });

  test('3 s of counted windows lock the person again, and the lock holds', () => {
    const lock = thrownAway();
    run(lock, LOOKALIKE, ROOM + 7, 4);
    expect(lock.state).toBe('locked');
  });
});
