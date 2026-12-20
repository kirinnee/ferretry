import { describe, expect, test } from 'bun:test';
import { SpeakerLock, type TurnSummary } from '../../../daemon/lib/speaker/lock.ts';
import { ASK_COOLDOWN_MS } from '../../../daemon/lib/speaker/thresholds.ts';

/**
 * "IGNORE THEM" MUTES THAT VOICE, NOT EVERY LATER ONE (final end-to-end review, P1): the answer said nothing about a different voice
 * that turns up afterwards, so that voice must still be able to ask who is speaking.
 */

const voice = (degrees: number): Float32Array =>
  Float32Array.of(Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180), 0, 0);
const CALLER = voice(0);
const TV = voice(90);
const OTHER_TV = voice(180);
const HOP = 0.75;

let clock = 0;
const windows = (lock: SpeakerLock, embedding: Float32Array, count: number): void => {
  for (let index = 0; index < count; index += 1) {
    clock += HOP * 1_000;
    lock.observe({ embedding, seconds: HOP, atMs: clock });
  }
};
const turn = (extra: Partial<TurnSummary> = {}): TurnSummary => {
  clock += 1_000;
  return { hasMe: true, best: 0.8, seconds: 3, atMs: clock, overReply: false, words: 'hello there', ...extra };
};
const drop = (lock: SpeakerLock) => lock.judge(turn({ hasMe: false, best: 0.1 }));

/** Locked on the caller; the TV is heard and dropped until the lock asks (question 0), and the person says ignore. */
const ignoringTheTv = (): SpeakerLock => {
  clock = 0;
  const lock = new SpeakerLock();
  windows(lock, CALLER, 4);
  expect(lock.judge(turn())).toEqual({ verdict: 'me' });
  windows(lock, TV, 4);
  drop(lock);
  expect(drop(lock).asked).toBe(0);
  expect(lock.answer(0, 'ignore', clock)).toBe(true);
  clock += ASK_COOLDOWN_MS;
  return lock;
};

describe('speaker lock: ignore is for the voice that was asked about', () => {
  test('the same voice never asks again', () => {
    const lock = ignoringTheTv();
    windows(lock, TV, 4);
    drop(lock);
    expect(drop(lock).asked).toBeUndefined();
    expect(lock.ask).toBeUndefined();
  });

  test('a different, distinct voice still asks', () => {
    const lock = ignoringTheTv();
    windows(lock, OTHER_TV, 4);
    drop(lock);
    expect(drop(lock).asked).toBe(1);
  });
});

describe('speaker lock: ignore round 2 (end-to-end review)', () => {
  test('nine seconds of the ignored voice then three of a distinct one: the distinct one still asks', () => {
    const lock = ignoringTheTv();
    windows(lock, TV, 12); // 9 s of the ignored voice swamp any rolling mean
    windows(lock, OTHER_TV, 4); // 3 s of a different voice
    drop(lock);
    expect(drop(lock).asked).toBe(1);
  });

  test('the ignored voice alone, however long, still never asks', () => {
    const lock = ignoringTheTv();
    windows(lock, TV, 16);
    drop(lock);
    expect(drop(lock).asked).toBeUndefined();
  });

  test.each([
    ['nothing heard meanwhile', 0],
    ['the same voice heard meanwhile', 1],
  ])('a card left open for 61 s keeps its voice: ignoring it then mutes it (%s)', (_name, meanwhile) => {
    clock = 0;
    const lock = new SpeakerLock();
    windows(lock, CALLER, 4);
    expect(lock.judge(turn())).toEqual({ verdict: 'me' });
    windows(lock, TV, 4);
    drop(lock);
    expect(drop(lock).asked).toBe(0);
    clock += 61_000;
    windows(lock, TV, meanwhile);
    expect(lock.answer(0, 'ignore', clock)).toBe(true);
    clock += ASK_COOLDOWN_MS;
    windows(lock, TV, 4);
    drop(lock);
    expect(drop(lock).asked).toBeUndefined();
  });
});

describe('speaker lock: ignore round 3 (the card keeps its own sample)', () => {
  /** Locked on the caller; a voice is heard and dropped until the lock asks (question 0). */
  const asking = (first: Float32Array): SpeakerLock => {
    clock = 0;
    const lock = new SpeakerLock();
    windows(lock, CALLER, 4);
    expect(lock.judge(turn())).toEqual({ verdict: 'me' });
    windows(lock, first, 4);
    drop(lock);
    expect(drop(lock).asked).toBe(0);
    return lock;
  };

  test('another voice outnumbers the asked-about one before the answer: ignoring still mutes the asked-about voice', () => {
    const lock = asking(TV);
    windows(lock, OTHER_TV, 12); // TV B is heard three times as long while the card waits
    expect(lock.answer(0, 'ignore', clock)).toBe(true);
    clock += ASK_COOLDOWN_MS;
    windows(lock, TV, 4);
    drop(lock);
    expect(drop(lock).asked).toBeUndefined();
  });

  test('an already ignored voice fills the whole buffer while a card about another voice is open: ignoring still mutes that voice', () => {
    const lock = ignoringTheTv();
    windows(lock, OTHER_TV, 4);
    drop(lock);
    expect(drop(lock).asked).toBe(1);
    windows(lock, TV, 130); // the ignored voice alone fills all 120 remembered windows
    expect(lock.answer(1, 'ignore', clock)).toBe(true);
    clock += ASK_COOLDOWN_MS;
    windows(lock, OTHER_TV, 4);
    drop(lock);
    expect(drop(lock).asked).toBeUndefined();
  });
});
