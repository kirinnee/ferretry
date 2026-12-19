import { describe, expect, test } from 'bun:test';
import { SpeakerLock, type TurnSummary } from '../../../daemon/lib/speaker/lock.ts';
import { ASK_COOLDOWN_MS } from '../../../daemon/lib/speaker/thresholds.ts';

/** A voice is a point on a circle: the cosine of two voices is the cosine of the angle between them. */
const voice = (degrees: number): Float32Array =>
  Float32Array.of(Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180), 0, 0);

const ME = voice(0);
const TV = voice(180);
const TV_TWO = voice(90);
const HOP = 0.75;
const QUIET = -30;
const LOUD = -20;
const LOUDEST = -5;

let clock = 0;
const heard = (lock: SpeakerLock, embedding: Float32Array, levelDb: number, seconds = HOP) => {
  clock += seconds * 1_000;
  return lock.observe({ embedding, seconds, atMs: clock, levelDb });
};
const run = (lock: SpeakerLock, embedding: Float32Array, levelDb: number, count: number): void => {
  for (let index = 0; index < count; index += 1) heard(lock, embedding, levelDb);
};
const turn = (extra: Partial<TurnSummary> = {}): TurnSummary => {
  clock += 1_000;
  return { hasMe: true, best: 0.8, seconds: 3, atMs: clock, overReply: false, words: 'hello there', ...extra };
};
const notMe = (): TurnSummary => turn({ hasMe: false, best: 0 });

/**
 * The television enrolled first and was thrown away; the person is half learned; the television alone then opens a SECOND
 * question while the person is still being learned. The person then speaks loud for long enough to be locked, and the second
 * question is still the one the page shows.
 */
const stillOpenWhenRelocked = (): SpeakerLock => {
  clock = 0;
  const lock = new SpeakerLock();
  run(lock, TV, QUIET, 5);
  lock.judge(turn());
  run(lock, ME, QUIET, 8);
  expect(lock.judge(turn()).asked).toBe(0);
  expect(lock.answer(0, 'me', clock)).toBe(true);
  run(lock, TV, QUIET, 4);
  lock.beginTurn();
  run(lock, ME, LOUD, 2);
  lock.judge(turn());
  clock += ASK_COOLDOWN_MS;
  lock.beginTurn();
  run(lock, TV, QUIET, 6);
  expect(lock.judge(notMe()).asked).toBe(1);
  expect(lock.state).toBe('learning');
  clock += 61_000;
  lock.beginTurn();
  run(lock, ME, LOUDEST, 8);
  lock.judge(turn());
  return lock;
};

describe('speaker lock: an answer to a question asked under another print is stale', () => {
  test('a question still open when the person locks is closed, and their `me` on it changes nothing', () => {
    const lock = stillOpenWhenRelocked();
    expect(lock.state).toBe('locked');
    expect(lock.ask).toBeUndefined();
    expect(lock.answer(1, 'me', clock)).toBe(false);
    expect(lock.state).toBe('locked');
    clock += 200_000;
    for (let index = 0; index < 12; index += 1) expect(heard(lock, ME, LOUDEST).label).toBe('me');
    expect(lock.state).toBe('locked');
  });

  test('`admit` answered after the re-lock is stale too: no voice is let in', () => {
    const lock = stillOpenWhenRelocked();
    const voices = lock.voices;
    expect(lock.answer(1, 'admit', clock)).toBe(false);
    expect(lock.voices).toBe(voices);
  });

  test('a normal `me` on a fresh question while locked still throws the locked print', () => {
    clock = 0;
    const lock = new SpeakerLock();
    run(lock, TV, QUIET, 5);
    lock.judge(turn());
    run(lock, TV_TWO, QUIET, 6);
    expect(lock.judge(notMe()).asked).toBe(0);
    expect(lock.answer(0, 'me', clock)).toBe(true);
    expect(lock.state).toBe('learning');
    expect(heard(lock, TV, QUIET + 5).label).toBe('other');
  });

  test('a second `me` during learning restarts it without throwing; the person is learned after', () => {
    // The half-learned shape: asked while learning, answered `me` twice.
    clock = 0;
    const lock = new SpeakerLock();
    run(lock, TV, QUIET, 5);
    lock.judge(turn());
    run(lock, ME, QUIET, 8);
    expect(lock.judge(turn()).asked).toBe(0);
    expect(lock.answer(0, 'me', clock)).toBe(true);
    run(lock, TV, QUIET, 4);
    lock.beginTurn();
    run(lock, ME, LOUD, 2);
    lock.judge(turn());
    clock += ASK_COOLDOWN_MS;
    lock.beginTurn();
    run(lock, TV, QUIET, 6);
    expect(lock.judge(notMe()).asked).toBe(1);
    expect(lock.answer(1, 'me', clock)).toBe(true);
    expect(lock.voices).toBe(0);
    clock += 61_000;
    run(lock, ME, LOUDEST, 8);
    expect(lock.state).toBe('locked');
  });
});

/** mulberry32: a small deterministic generator. */
const seeded = (seed: number): (() => number) => {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

describe('speaker lock: random calls keep the answer rules', () => {
  test('300 seeded sequences: stale answers change nothing, and a person alone and loud is always learned', () => {
    const voices = [ME, TV, TV_TWO];
    const levels = [QUIET, LOUD, LOUDEST];
    for (let seed = 1; seed <= 300; seed += 1) {
      const random = seeded(seed);
      const pick = <T>(from: readonly T[]): T => from[Math.floor(random() * from.length)] as T;
      clock = 0;
      const lock = new SpeakerLock();
      // The print generation as seen from outside: it moves when the lock locks and when an answer is applied.
      let generation = 0;
      let askedUnder: number | undefined;
      let personThrown = false;
      let state = lock.state;
      const watch = (): void => {
        if (state === 'learning' && lock.state === 'locked') generation += 1;
        state = lock.state;
        if (lock.ask !== undefined) expect(askedUnder).toBe(generation);
      };
      for (let step = 0; step < 60; step += 1) {
        const roll = random();
        if (roll < 0.5) {
          const embedding = pick(voices);
          const level = pick(levels);
          const count = 1 + Math.floor(random() * 8);
          lock.beginTurn();
          let hasMe = false;
          let best = 0;
          for (let index = 0; index < count; index += 1) {
            const seen = heard(lock, embedding, level);
            hasMe ||= seen.label === 'me';
            best = Math.max(best, seen.score);
            watch();
          }
          const judgement = lock.judge(turn({ hasMe, best, seconds: count * HOP }));
          if (judgement.asked !== undefined) askedUnder = generation;
          watch();
        } else if (roll < 0.7) {
          clock += 1_000 + Math.floor(random() * 150_000);
        } else {
          const open = lock.ask;
          const id = open !== undefined && random() < 0.6 ? open : Math.floor(random() * 6);
          const answer = pick(['me', 'admit', 'ignore'] as const);
          const before = { state: lock.state, voices: lock.voices, relearning: lock.relearning };
          const ownPrint = lock.state === 'locked' && lock.label(ME).label === 'me';
          const applied = lock.answer(id, answer, clock);
          // Only the open question, asked under the print held now, may apply.
          expect(applied).toBe(id === open && askedUnder === generation);
          if (applied) {
            generation += 1;
            if (answer === 'me' && ownPrint) personThrown = true;
          } else {
            expect({ state: lock.state, voices: lock.voices, relearning: lock.relearning }).toEqual(before);
            // A stale answer to the open question closes it; any other id leaves it alone.
            if (id === open) expect(lock.ask).toBeUndefined();
            else expect(lock.ask).toBe(open);
          }
          watch();
        }
      }
      // The person alone, loud, long after anything else: never locked out for good (unless they threw their own locked print).
      clock += 200_000;
      lock.beginTurn();
      run(lock, ME, LOUDEST, 12);
      if (!personThrown && state === 'learning') expect(lock.state).toBe('locked');
      if (!personThrown && state === 'learning') {
        for (let index = 0; index < 8; index += 1) expect(heard(lock, ME, LOUDEST).label).toBe('me');
      }
    }
  });
});
