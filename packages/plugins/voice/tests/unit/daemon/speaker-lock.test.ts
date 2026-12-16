import { describe, expect, test } from 'bun:test';
import { SpeakerLock, type Utterance } from '../../../daemon/lib/speaker/lock.ts';
import { SPEAKER_THRESHOLDS } from '../../../daemon/lib/speaker/thresholds.ts';
import { cosine, normalised, weightedMean } from '../../../daemon/lib/speaker/vectors.ts';

/** A voice is a point on a circle: the cosine of two voices is the cosine of the angle between them. */
const voice = (degrees: number): Float32Array =>
  Float32Array.of(Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180), 0, 0);
/** A voice whose cosine to `voice(0)` is exactly `score`. */
const scoring = (score: number): Float32Array => voice((Math.acos(score) * 180) / Math.PI);

const A = voice(0);
/** At right angles to the caller: score 0. */
const B = voice(90);

let clock = 0;
const turn = (embedding: Float32Array, seconds: number, extra: Partial<Utterance> = {}): Utterance => {
  clock += extra.atMs === undefined ? seconds * 1_000 + 2_000 : 0;
  return { embedding, seconds, atMs: clock, overReply: false, words: 'hello there', ...extra };
};

const locked = (): SpeakerLock => {
  clock = 0;
  const lock = new SpeakerLock();
  lock.judge(turn(A, 4));
  expect(lock.state).toBe('locked');
  return lock;
};

describe('speaker lock: learning the caller', () => {
  test('the first turns are the caller by definition: accepted, and learned until 3 s are held', () => {
    clock = 0;
    const lock = new SpeakerLock();
    expect(lock.state).toBe('learning');
    expect(lock.judge(turn(A, 1.2))).toEqual({ verdict: 'me' });
    expect(lock.state).toBe('learning');
    expect(lock.judge(turn(A, 1.2))).toEqual({ verdict: 'me' });
    expect(lock.state).toBe('learning');
    expect(lock.judge(turn(A, 1))).toEqual({ verdict: 'me' });
    expect(lock.state).toBe('locked');
    expect(lock.voices).toBe(1);
  });

  test('the voiceprint is the duration-weighted mean: a long turn outweighs a short one', () => {
    const mean = weightedMean([
      { vector: voice(0), weight: 3 },
      { vector: voice(90), weight: 1 },
    ]) as Float32Array;
    // atan(1/3) = 18.4 degrees from the long one.
    expect(cosine(mean, voice(0))).toBeCloseTo(Math.cos(Math.atan(1 / 3)), 5);
    expect(Math.hypot(...mean)).toBeCloseTo(1, 5);
    expect(weightedMean([])).toBeUndefined();
  });

  test('a one-turn call learns from a long first turn and locks on it', () => {
    clock = 0;
    const lock = new SpeakerLock();
    lock.judge(turn(A, 4));
    expect(lock.judge(turn(B, 2))).toMatchObject({ verdict: 'other', code: 'other_speaker' });
  });
});

describe('speaker lock: matching a long turn', () => {
  test('accepts at the accept score and rejects just under it', () => {
    const lock = locked();
    expect(lock.judge(turn(scoring(SPEAKER_THRESHOLDS.acceptScore + 0.01), 2))).toMatchObject({ verdict: 'me' });
    expect(lock.judge(turn(scoring(SPEAKER_THRESHOLDS.acceptScore - 0.02), 2))).toMatchObject({
      verdict: 'other',
      code: 'other_speaker',
    });
  });

  test('a rejection carries its score, rounded by the caller', () => {
    const lock = locked();
    const judged = lock.judge(turn(B, 2));
    expect(judged.score).toBeCloseTo(0, 5);
  });

  test('a turn of exactly one second is judged on its score, not by the short-turn rules', () => {
    const lock = locked();
    expect(lock.judge(turn(B, SPEAKER_THRESHOLDS.longSeconds))).toMatchObject({ verdict: 'other' });
  });
});

describe('speaker lock: a short turn', () => {
  test('a strong match is accepted', () => {
    const lock = locked();
    expect(lock.judge(turn(scoring(0.5), 0.5, { atMs: 1_000_000 }))).toMatchObject({ verdict: 'me' });
  });

  test('a weak short turn is `unsure` and dropped', () => {
    const lock = locked();
    expect(lock.judge(turn(scoring(0.4), 0.5, { atMs: 1_000_000 }))).toMatchObject({
      verdict: 'unsure',
      code: 'speaker_unsure',
    });
  });

  test('it is accepted within 8 s of the end of the last accepted turn, and not after', () => {
    const lock = locked();
    const end = clock;
    expect(lock.judge(turn(B, 0.5, { atMs: end + 7_900 }))).toMatchObject({ verdict: 'me' });
    expect(lock.judge(turn(B, 0.5, { atMs: end + 8_100 }))).toMatchObject({ verdict: 'unsure' });
  });

  test("a short turn let through by the clock does not move the clock: a video's blips cannot keep themselves in", () => {
    const lock = locked();
    const end = clock;
    expect(lock.judge(turn(B, 0.5, { atMs: end + 5_000 }))).toMatchObject({ verdict: 'me' });
    expect(lock.judge(turn(B, 0.5, { atMs: end + 10_000 }))).toMatchObject({ verdict: 'unsure' });
  });

  test('a stop word said over the reply is accepted; the same word with no reply playing is not', () => {
    const lock = locked();
    const late = clock + 60_000;
    expect(lock.judge(turn(B, 0.5, { atMs: late, overReply: true, words: 'Stop.' }))).toMatchObject({ verdict: 'me' });
    expect(lock.judge(turn(B, 0.5, { atMs: late + 20_000, overReply: false, words: 'Stop.' }))).toMatchObject({
      verdict: 'unsure',
    });
    expect(lock.judge(turn(B, 0.5, { atMs: late + 40_000, overReply: true, words: 'mm-hm' }))).toMatchObject({
      verdict: 'unsure',
    });
  });

  test('a short turn never opens a question and is never remembered as another voice', () => {
    const lock = locked();
    for (let index = 0; index < 5; index += 1) lock.judge(turn(B, 0.5, { atMs: 1_000_000 + index * 20_000 }));
    expect(lock.ask).toBeUndefined();
  });
});

describe('speaker lock: the voiceprint adapts, but only from good turns', () => {
  /** How much the voiceprint has moved toward `toward`: the score of a probe voice. */
  const probe = (lock: SpeakerLock, toward: Float32Array): number =>
    lock.judge({ embedding: toward, seconds: 1.2, atMs: 5_000_000, overReply: false, words: 'x' }).score ?? 0;

  test('a turn of 1.5 s scoring 0.5 or more pulls it; a shorter or weaker one does not', () => {
    const base = locked();
    const before = probe(base, voice(80));
    const pulled = locked();
    pulled.judge(turn(scoring(0.6), 3)); // 53 degrees away, long and strong
    // The pull is toward the turn, so a probe on its side of the caller scores higher than before.
    expect(probe(pulled, voice(53))).toBeGreaterThan(probe(locked(), voice(53)));
    const short = locked();
    short.judge(turn(scoring(0.6), 1.4));
    expect(probe(short, voice(53))).toBeCloseTo(probe(locked(), voice(53)), 6);
    const weak = locked();
    weak.judge(turn(scoring(0.4), 3));
    expect(probe(weak, voice(66))).toBeCloseTo(probe(locked(), voice(66)), 6);
    expect(before).toBeLessThan(SPEAKER_THRESHOLDS.acceptScore);
  });

  test('its weight is capped at about 30 s, so a new turn still moves it after a long call', () => {
    const lock = locked();
    for (let index = 0; index < 40; index += 1) lock.judge(turn(A, 10));
    const before = probe(lock, voice(50));
    // 10 s of a drifted voice: with an uncapped weight (400 s) it would move by 2.4%, capped it moves by 25%.
    for (let index = 0; index < 3; index += 1) lock.judge(turn(scoring(0.6), 10));
    expect(probe(lock, voice(50))).toBeGreaterThan(before + 0.05);
  });
});

describe('speaker lock: peek', () => {
  test('is the provisional verdict and changes nothing', () => {
    clock = 0;
    const lock = new SpeakerLock();
    expect(lock.peek(B)).toBe('me'); // learning: whoever talks
    lock.judge(turn(A, 4));
    expect(lock.peek(A)).toBe('me');
    expect(lock.peek(B)).toBe('other');
    expect(lock.peek(B)).toBe('other');
    expect(lock.ask).toBeUndefined();
    expect(lock.voices).toBe(1);
  });
});

describe('speaker lock: asking who it is', () => {
  test('two turns rejected within a minute open question 0, once', () => {
    const lock = locked();
    expect(lock.judge(turn(B, 1.5)).asked).toBeUndefined();
    expect(lock.judge(turn(B, 1.5))).toMatchObject({ verdict: 'other', asked: 0 });
    expect(lock.ask).toBe(0);
    // Open already: more rejections are dropped and ask nothing new.
    expect(lock.judge(turn(B, 1.5))).toMatchObject({ verdict: 'other', code: 'other_speaker' });
    expect(lock.judge(turn(B, 1.5)).asked).toBeUndefined();
    expect(lock.ask).toBe(0);
  });

  test('one long other turn (4 s or more) opens it by seconds alone', () => {
    const lock = locked();
    expect(lock.judge(turn(B, 3.9)).asked).toBeUndefined();
    const lock2 = locked();
    expect(lock2.judge(turn(B, 4.1)).asked).toBe(0);
  });

  test('turns more than a minute apart do not add up', () => {
    const lock = locked();
    lock.judge(turn(B, 1.5));
    expect(lock.judge(turn(B, 1.5, { atMs: clock + 61_000 })).asked).toBeUndefined();
    expect(lock.ask).toBeUndefined();
  });

  test("the person's own turns are still heard while the question is open", () => {
    const lock = locked();
    lock.judge(turn(B, 1.5));
    lock.judge(turn(B, 1.5));
    expect(lock.ask).toBe(0);
    expect(lock.judge(turn(A, 2))).toMatchObject({ verdict: 'me' });
  });

  test('a stale or unknown id changes nothing', () => {
    const lock = locked();
    lock.judge(turn(B, 5));
    expect(lock.answer(7, 'ignore', clock)).toBe(false);
    expect(lock.ask).toBe(0);
    expect(lock.answer(0, 'ignore', clock)).toBe(true);
    expect(lock.answer(0, 'me', clock)).toBe(false);
  });

  test('ignore: dropped from then on, and never asked again this call', () => {
    const lock = locked();
    lock.judge(turn(B, 5));
    lock.answer(0, 'ignore', clock);
    expect(lock.ask).toBeUndefined();
    expect(lock.judge(turn(B, 6))).toMatchObject({ verdict: 'other', code: 'other_speaker' });
    expect(lock.ask).toBeUndefined();
  });

  test('admit: the rejected turns of the last minute become a second voiceprint, and either voice is accepted', () => {
    const lock = locked();
    lock.judge(turn(B, 3));
    lock.judge(turn(B, 3));
    expect(lock.ask).toBe(0);
    expect(lock.answer(0, 'admit', clock)).toBe(true);
    expect(lock.voices).toBe(2);
    expect(lock.judge(turn(B, 2))).toMatchObject({ verdict: 'me' });
    expect(lock.judge(turn(A, 2))).toMatchObject({ verdict: 'me' });
    // A third voice is still another voice.
    expect(lock.judge(turn(voice(180), 2))).toMatchObject({ verdict: 'other' });
  });

  test('admit takes only the last minute: a voice rejected earlier is not part of it', () => {
    const lock = locked();
    lock.judge(turn(voice(180), 2)); // long ago
    lock.judge(turn(B, 5, { atMs: clock + 120_000 }));
    lock.answer(0, 'admit', clock);
    expect(lock.judge(turn(voice(180), 2))).toMatchObject({ verdict: 'other' });
    expect(lock.judge(turn(B, 2))).toMatchObject({ verdict: 'me' });
  });

  test('a new question after an answer gets the next id', () => {
    const lock = locked();
    lock.judge(turn(B, 5));
    lock.answer(0, 'admit', clock);
    expect(lock.judge(turn(voice(180), 5)).asked).toBe(1);
  });

  test('me: the voiceprint is thrown away and learned again from the NEXT turns; the TV that enrolled first is not learned from', () => {
    clock = 0;
    const lock = new SpeakerLock();
    const tv = voice(180);
    lock.judge(turn(tv, 4)); // the TV talked first and was enrolled as the caller
    expect(lock.judge(turn(A, 5)).asked).toBe(0); // the person is "another voice"
    expect(lock.answer(0, 'me', clock)).toBe(true);
    expect(lock.state).toBe('learning');
    expect(lock.voices).toBe(0);
    // The TV again: it matches the thrown-away voiceprint, so it is dropped, not learned from.
    expect(lock.judge(turn(tv, 3))).toMatchObject({ verdict: 'other', code: 'other_speaker' });
    expect(lock.state).toBe('learning');
    // The person's next turns are learned, and then the lock is on the person.
    expect(lock.judge(turn(A, 3.5))).toEqual({ verdict: 'me' });
    expect(lock.state).toBe('locked');
    expect(lock.judge(turn(tv, 3))).toMatchObject({ verdict: 'other' });
    expect(lock.judge(turn(A, 2))).toMatchObject({ verdict: 'me' });
  });

  test('me: the turns dropped before the answer are never learned from', () => {
    clock = 0;
    const lock = new SpeakerLock();
    lock.judge(turn(voice(180), 4));
    lock.judge(turn(A, 5));
    lock.answer(0, 'me', clock);
    // Had A's dropped turn been learned, the lock would already be on A; it is still learning.
    expect(lock.state).toBe('learning');
  });
});

describe('speaker lock: vectors', () => {
  test('normalised leaves the zero vector zero', () => {
    expect(Array.from(normalised(new Float32Array(3)))).toEqual([0, 0, 0]);
    expect(cosine(new Float32Array(3), voice(0))).toBe(0);
  });
});
