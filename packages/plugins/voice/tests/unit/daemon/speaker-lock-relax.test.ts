import { describe, expect, test } from 'bun:test';
import { SpeakerLock, type TurnSummary } from '../../../daemon/lib/speaker/lock.ts';
import {
  ASK_COOLDOWN_MS,
  RELEARN_LOUD_DB,
  RELEARN_LOUD_RELAXED_DB,
  RELEARN_RELAX_AFTER_VOICED_SECONDS,
  SPEAKER_THRESHOLDS,
} from '../../../daemon/lib/speaker/thresholds.ts';

const voice = (degrees: number): Float32Array =>
  Float32Array.of(Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180), 0, 0);

const ME = voice(0);
const TV = voice(180);
const TV_HOST_TWO = voice(90);
const SOMEONE = voice(270);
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

describe('speaker lock: the loudness bar after `me` relaxes for a person quieter than the room', () => {
  test('the numbers: 5 dB, relaxed to 3 dB after 8 s', () => {
    expect([RELEARN_LOUD_DB, RELEARN_LOUD_RELAXED_DB, RELEARN_RELAX_AFTER_VOICED_SECONDS]).toEqual([5, 3, 8]);
    expect(SPEAKER_THRESHOLDS.relearnLoudDb).toBe(RELEARN_LOUD_DB);
  });

  test('a person 4 dB over the room is not learned at first, and is once 8 s of their voice have gone unlearned', () => {
    const lock = thrownAway();
    const quiet = ROOM + RELEARN_LOUD_RELAXED_DB + 1;
    // 10 windows are 7.5 s: under 8 s, the bar is still 5 dB.
    for (let index = 0; index < 10; index += 1) expect(heard(lock, ME, quiet).label).toBe('other');
    // The 11th reaches 8.25 s: it is judged at the bar of the time before it, and the next one is learned.
    expect(heard(lock, ME, quiet).label).toBe('other');
    expect(heard(lock, ME, quiet).label).toBe('me');
    for (let index = 0; index < 4; index += 1) heard(lock, ME, quiet);
    expect(lock.state).toBe('locked');
    expect(heard(lock, ME, quiet).label).toBe('me');
  });

  test("the rule is relaxed, not dropped: the television's other host, under 3 dB over the room, is never learned", () => {
    const lock = thrownAway();
    for (let index = 0; index < 40; index += 1)
      expect(heard(lock, TV_HOST_TWO, ROOM + RELEARN_LOUD_RELAXED_DB - 0.5).label).toBe('other');
    expect(lock.voices).toBe(0);
    expect(lock.state).toBe('learning');
  });

  test('windows of the voice thrown away are not voiced time: it does not relax the bar by talking', () => {
    const lock = thrownAway();
    run(lock, TV, ROOM, 40);
    expect(heard(lock, ME, ROOM + RELEARN_LOUD_RELAXED_DB + 1).label).toBe('other');
  });

  test('a new `me` starts the count again', () => {
    const lock = thrownAway();
    const quiet = ROOM + RELEARN_LOUD_RELAXED_DB + 1;
    run(lock, ME, quiet, 20);
    expect(lock.state).toBe('locked');
    clock += ASK_COOLDOWN_MS;
    run(lock, TV_HOST_TWO, ROOM, 6);
    expect(lock.judge(turn()).asked).toBe(1);
    expect(lock.answer(1, 'me', clock)).toBe(true);
    run(lock, TV, ROOM, 4);
    // Somebody else, 4 dB over the room: the bar is 5 dB again, not the relaxed 3.
    expect(heard(lock, SOMEONE, quiet).label).toBe('other');
  });
});
