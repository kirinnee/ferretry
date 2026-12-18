import { describe, expect, test } from 'bun:test';
import { SpeakerLock, type TurnSummary } from '../../../daemon/lib/speaker/lock.ts';

/**
 * THE LOCK NEVER LEARNS FROM, OR COUNTS, THE REPLY'S OWN ECHO. A window of a turn heard over or near the reply is labelled as any
 * window is, but while learning it is NOT enrolled, and once locked it is NOT remembered toward the question "Someone else is
 * talking. Is that you?" (the machine's own voice coming back through the microphone is not a second person).
 */

const voice = (degrees: number): Float32Array =>
  Float32Array.of(Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180), 0, 0);
const CALLER = voice(0);
/** The reply's own voice (or a TV): at right angles to the caller. */
const ECHO = voice(90);
const HOP = 0.75;

let clock = 0;
const heard = (lock: SpeakerLock, embedding: Float32Array, overReply = false) => {
  clock += HOP * 1_000;
  return lock.observe({ embedding, seconds: HOP, atMs: clock, ...(overReply ? { overReply } : {}) });
};
const run = (lock: SpeakerLock, embedding: Float32Array, count: number, overReply = false): void => {
  for (let index = 0; index < count; index += 1) heard(lock, embedding, overReply);
};
const turn = (extra: Partial<TurnSummary> = {}): TurnSummary => {
  clock += 1_000;
  return { hasMe: true, best: 0.8, seconds: 3, atMs: clock, overReply: false, words: 'hello there', ...extra };
};
/** Locked on the caller after a clean first turn. */
const locked = (): SpeakerLock => {
  clock = 0;
  const lock = new SpeakerLock();
  run(lock, CALLER, 4);
  expect(lock.judge(turn())).toEqual({ verdict: 'me' });
  expect(lock.state).toBe('locked');
  return lock;
};

describe('speaker lock: learning never enrols the reply’s echo', () => {
  test('a first utterance under 3 s, then a turn over the reply in another voice: the echo is not enrolled, and learning completes from the caller', () => {
    clock = 0;
    const lock = new SpeakerLock();
    run(lock, CALLER, 2); // 1.5 s: under enrolSeconds
    lock.judge(turn({ seconds: 1.5 }));
    expect(lock.state).toBe('learning');
    // The reply starts and a turn opens on its echo: four windows, 3 s.
    lock.beginTurn();
    run(lock, ECHO, 4, true);
    expect(lock.state).toBe('learning'); // its seconds were not counted
    expect(lock.voices).toBe(1);
    lock.judge(turn({ overReply: true, seconds: 3, hasMe: true, best: 1 }));
    // The caller speaks again, off the reply: learning completes from THEIR speech alone.
    lock.beginTurn();
    run(lock, CALLER, 2);
    expect(lock.state).toBe('locked');
    // The print is the caller's, not a blend with the machine's voice.
    expect(lock.label(ECHO).label).toBe('other');
    expect(lock.label(CALLER).label).toBe('me');
  });

  test('the same for a turn that began near the reply (the echo tail): the flag is the gate’s, whichever of the two it was', () => {
    clock = 0;
    const lock = new SpeakerLock();
    run(lock, CALLER, 1);
    run(lock, ECHO, 6, true);
    expect(lock.state).toBe('learning');
    expect(lock.voices).toBe(1);
  });

  test('a window over the reply is still labelled (learning: the caller by definition), only not learned from', () => {
    clock = 0;
    const lock = new SpeakerLock();
    expect(heard(lock, CALLER, true)).toMatchObject({ label: 'me' });
    expect(lock.voices).toBe(0);
    expect(lock.state).toBe('learning');
  });
});

describe('speaker lock: once locked, the reply’s echo is never a reason to ask', () => {
  test('seconds of echo windows over the reply open no question', () => {
    const lock = locked();
    lock.beginTurn();
    run(lock, ECHO, 8, true); // 6 s
    const judged = lock.judge(turn({ hasMe: false, best: 0, seconds: 6, overReply: true }));
    expect(judged.verdict).toBe('other');
    expect(judged.asked).toBeUndefined();
    expect(lock.ask).toBeUndefined();
  });

  test('turns dropped over or near the reply do not count as dropped turns either', () => {
    const lock = locked();
    for (let count = 0; count < 4; count += 1) {
      lock.beginTurn();
      run(lock, ECHO, 1, true);
      const judged = lock.judge(
        turn({ hasMe: false, best: 0, seconds: 3, overReply: count % 2 === 0, nearReply: true }),
      );
      expect(judged.asked).toBeUndefined();
    }
    expect(lock.ask).toBeUndefined();
  });

  test('a real other voice talking for a while NOT over the reply still asks', () => {
    const lock = locked();
    lock.beginTurn();
    run(lock, ECHO, 8); // 6 s
    expect(lock.judge(turn({ hasMe: false, best: 0, seconds: 6 }))).toMatchObject({ verdict: 'other', asked: 0 });
    expect(lock.ask).toBe(0);
  });

  test('echo seconds heard first do not add to a real voice’s: 3 s over the reply + 3 s off it is under the 4 s bar', () => {
    const lock = locked();
    lock.beginTurn();
    run(lock, ECHO, 4, true);
    lock.judge(turn({ hasMe: false, best: 0, seconds: 3, overReply: true }));
    lock.beginTurn();
    run(lock, ECHO, 4);
    expect(lock.judge(turn({ hasMe: false, best: 0, seconds: 3 })).asked).toBeUndefined();
  });

  test('the caller over the reply is still accepted: the flag changes what is remembered, not the verdict', () => {
    const lock = locked();
    lock.beginTurn();
    run(lock, CALLER, 3, true);
    expect(lock.judge(turn({ overReply: true, seconds: 2.25 }))).toEqual({ verdict: 'me' });
  });
});
