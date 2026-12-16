import { describe, expect, test } from 'bun:test';
import { SpeakerLock, type TurnSummary } from '../../../daemon/lib/speaker/lock.ts';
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
const HOP = 0.75;

let clock = 0;
/** One window of an open turn, `seconds` of new audio, at the next moment. */
const window_ = (lock: SpeakerLock, embedding: Float32Array, seconds = HOP) => {
  clock += seconds * 1_000;
  return lock.observe({ embedding, seconds, atMs: clock });
};
/** `count` windows of one voice. */
const windows = (lock: SpeakerLock, embedding: Float32Array, count: number): void => {
  for (let index = 0; index < count; index += 1) window_(lock, embedding);
};

const turn = (extra: Partial<TurnSummary> = {}): TurnSummary => {
  clock += 1_000;
  return { hasMe: true, best: 0.8, seconds: 3, atMs: clock, overReply: false, words: 'hello there', ...extra };
};

/** A lock locked on A: the first turn's 4 windows (3.75 s) learned, and the turn judged. */
const locked = (): SpeakerLock => {
  clock = 0;
  const lock = new SpeakerLock();
  windows(lock, A, 4);
  expect(lock.judge(turn())).toEqual({ verdict: 'me' });
  expect(lock.state).toBe('locked');
  return lock;
};

describe('speaker lock: learning the caller from windows', () => {
  test('the first windows are the caller by definition: learned until 3 s are held, then locked', () => {
    clock = 0;
    const lock = new SpeakerLock();
    expect(lock.state).toBe('learning');
    expect(window_(lock, A, 1.5)).toMatchObject({ label: 'me' });
    expect(lock.state).toBe('learning');
    window_(lock, A);
    expect(lock.state).toBe('learning');
    window_(lock, A);
    expect(lock.state).toBe('locked');
    expect(lock.voices).toBe(1);
  });

  test("a turn whose windows were learned is the caller's whatever they scored", () => {
    clock = 0;
    const lock = new SpeakerLock();
    window_(lock, A, 1.5);
    expect(lock.judge(turn({ hasMe: true, best: 0.1, seconds: 0.4 }))).toEqual({ verdict: 'me' });
  });

  test('the voiceprint is the duration-weighted mean: a long window outweighs a short one', () => {
    const mean = weightedMean([
      { vector: voice(0), weight: 3 },
      { vector: voice(90), weight: 1 },
    ]) as Float32Array;
    expect(cosine(mean, voice(0))).toBeCloseTo(Math.cos(Math.atan(1 / 3)), 5);
    expect(Math.hypot(...mean)).toBeCloseTo(1, 5);
    expect(weightedMean([])).toBeUndefined();
  });
});

describe('speaker lock: labelling a window', () => {
  test('me at 0.40 and above, other under 0.30, unsure between', () => {
    const lock = locked();
    expect(window_(lock, scoring(SPEAKER_THRESHOLDS.meScore + 0.01)).label).toBe('me');
    expect(window_(lock, scoring(SPEAKER_THRESHOLDS.meScore - 0.02)).label).toBe('unsure');
    expect(window_(lock, scoring(SPEAKER_THRESHOLDS.otherScore + 0.02)).label).toBe('unsure');
    expect(window_(lock, scoring(SPEAKER_THRESHOLDS.otherScore - 0.02)).label).toBe('other');
    expect(window_(lock, B)).toMatchObject({ label: 'other', score: expect.closeTo(0, 5) });
  });

  test('label changes nothing', () => {
    const lock = locked();
    expect(lock.label(B).label).toBe('other');
    expect(lock.label(A).label).toBe('me');
    expect(lock.ask).toBeUndefined();
    expect(lock.voices).toBe(1);
  });
});

describe('speaker lock: the voiceprint adapts, but only from clean turns', () => {
  /** How far the voiceprint has moved: the score of a probe voice. */
  const probe = (lock: SpeakerLock, toward: Float32Array): number => lock.label(toward).score;
  /** A turn of these windows, judged (adapting happens when the turn is over). */
  const turnOf = (lock: SpeakerLock, voices: Float32Array[], seconds = HOP): void => {
    for (const each of voices) window_(lock, each, seconds);
    lock.judge(turn());
  };
  const drifted = scoring(0.6); // 53 degrees from the caller: a me window, and over the update bar

  test('a clean turn of me windows scoring 0.55 or more pulls it', () => {
    const pulled = locked();
    turnOf(pulled, [drifted, drifted, drifted]);
    expect(probe(pulled, drifted)).toBeGreaterThan(probe(locked(), drifted));
  });

  test('a me window under the update bar (0.5, say) does not', () => {
    const lock = locked();
    turnOf(lock, [scoring(0.5), scoring(0.5), scoring(0.5)]);
    expect(probe(lock, scoring(0.5))).toBeCloseTo(probe(locked(), scoring(0.5)), 6);
  });

  test('a turn with an other window in it, or an unsure one, adapts nothing: that is how a TV got in', () => {
    for (const mixed of [B, scoring(0.35)]) {
      const lock = locked();
      turnOf(lock, [drifted, drifted, mixed, drifted]);
      expect(probe(lock, drifted)).toBeCloseTo(probe(locked(), drifted), 6);
    }
  });

  test('one call cannot move it far: the enrolment stays at least half of the print', () => {
    const lock = locked();
    const before = probe(lock, drifted);
    for (let index = 0; index < 100; index += 1) turnOf(lock, [drifted, drifted, drifted, drifted]);
    // Halfway between the caller and the drifted voice at the very most (26.5 degrees), never all the way (53 degrees).
    expect(probe(lock, drifted)).toBeGreaterThan(before);
    expect(probe(lock, A)).toBeGreaterThan(0.85);
  });
});

describe('speaker lock: judging a turn', () => {
  test("a long turn with some caller in it is the caller's, and one with none is dropped as another voice", () => {
    const lock = locked();
    expect(lock.judge(turn({ hasMe: true }))).toEqual({ verdict: 'me' });
    expect(lock.judge(turn({ hasMe: false, best: 0.1 }))).toEqual({ verdict: 'other', code: 'other_speaker' });
  });

  test('a short turn: a strong score is accepted, a weak one is `unsure` and dropped', () => {
    const lock = locked();
    expect(lock.judge(turn({ seconds: 0.5, best: 0.5, atMs: 1_000_000 }))).toEqual({ verdict: 'me' });
    expect(lock.judge(turn({ seconds: 0.5, best: 0.4, atMs: 2_000_000 }))).toEqual({
      verdict: 'unsure',
      code: 'speaker_unsure',
    });
  });

  test('a short turn is accepted within 8 s of the end of the last accepted turn, and not after', () => {
    const lock = locked();
    const end = clock;
    expect(lock.judge(turn({ seconds: 0.5, best: 0.35, atMs: end + 7_900 }))).toEqual({ verdict: 'me' });
    expect(lock.judge(turn({ seconds: 0.5, best: 0.35, atMs: end + 8_100 }))).toMatchObject({ verdict: 'unsure' });
  });

  test("a short turn let through by the clock does not move the clock: a video's blips cannot keep themselves in", () => {
    const lock = locked();
    const end = clock;
    expect(lock.judge(turn({ seconds: 0.5, best: 0.35, atMs: end + 5_000 }))).toEqual({ verdict: 'me' });
    // A short turn that scores as another voice is not let through by the clock: the end of a cut-off TV is a short turn too.
    expect(lock.judge(turn({ seconds: 0.5, best: 0.1, atMs: end + 5_500 }))).toMatchObject({ verdict: 'unsure' });
    expect(lock.judge(turn({ seconds: 0.5, best: 0.35, atMs: end + 10_000 }))).toMatchObject({ verdict: 'unsure' });
  });

  test('a stop word said over the reply is accepted; the same word with no reply playing is not', () => {
    const lock = locked();
    const late = clock + 60_000;
    const stop = { seconds: 0.5, best: 0, words: 'Stop.' };
    expect(lock.judge(turn({ ...stop, atMs: late, overReply: true }))).toEqual({ verdict: 'me' });
    expect(lock.judge(turn({ ...stop, atMs: late + 20_000, overReply: false }))).toMatchObject({ verdict: 'unsure' });
    expect(lock.judge(turn({ ...stop, atMs: late + 40_000, overReply: true, words: 'mm-hm' }))).toMatchObject({
      verdict: 'unsure',
    });
  });

  test('a short turn never opens a question', () => {
    const lock = locked();
    for (let index = 0; index < 6; index += 1)
      lock.judge(turn({ seconds: 0.5, best: 0, atMs: 1_000_000 + index * 20_000 }));
    expect(lock.ask).toBeUndefined();
  });
});

describe('speaker lock: asking who it is', () => {
  const drop = (lock: SpeakerLock, extra: Partial<TurnSummary> = {}) =>
    lock.judge(turn({ hasMe: false, best: 0.1, ...extra }));

  test('two turns dropped within a minute open question 0, once', () => {
    const lock = locked();
    expect(drop(lock).asked).toBeUndefined();
    expect(drop(lock)).toMatchObject({ verdict: 'other', asked: 0 });
    expect(lock.ask).toBe(0);
    // Open already: more drops are dropped and ask nothing new.
    expect(drop(lock)).toMatchObject({ verdict: 'other', code: 'other_speaker' });
    expect(drop(lock).asked).toBeUndefined();
    expect(lock.ask).toBe(0);
  });

  test('4 s of other windows open it by seconds alone, even in a turn that was kept', () => {
    const lock = locked();
    windows(lock, B, 5); // 3.75 s: not yet
    expect(lock.judge(turn()).asked).toBeUndefined();
    windows(lock, B, 1); // 4.5 s
    expect(lock.judge(turn())).toMatchObject({ verdict: 'me', asked: 0 });
  });

  test('turns and windows more than a minute apart do not add up', () => {
    const lock = locked();
    drop(lock);
    expect(drop(lock, { atMs: clock + 61_000 }).asked).toBeUndefined();
    expect(lock.ask).toBeUndefined();
  });

  test("the person's own turns are still heard while the question is open", () => {
    const lock = locked();
    drop(lock);
    drop(lock);
    expect(lock.ask).toBe(0);
    expect(lock.judge(turn())).toEqual({ verdict: 'me' });
  });

  test('a stale or unknown id changes nothing', () => {
    const lock = locked();
    drop(lock);
    drop(lock);
    expect(lock.answer(7, 'ignore', clock)).toBe(false);
    expect(lock.ask).toBe(0);
    expect(lock.answer(0, 'ignore', clock)).toBe(true);
    expect(lock.answer(0, 'me', clock)).toBe(false);
  });

  test('ignore: dropped from then on, and never asked again this call', () => {
    const lock = locked();
    drop(lock);
    drop(lock);
    lock.answer(0, 'ignore', clock);
    expect(lock.ask).toBeUndefined();
    windows(lock, B, 8);
    expect(drop(lock)).toMatchObject({ verdict: 'other', code: 'other_speaker' });
    expect(drop(lock).asked).toBeUndefined();
    expect(lock.ask).toBeUndefined();
  });

  test('admit: the other windows of the last minute become a second voiceprint, and either voice is a me window', () => {
    const lock = locked();
    windows(lock, B, 6);
    expect(lock.judge(turn()).asked).toBe(0);
    expect(lock.answer(0, 'admit', clock)).toBe(true);
    expect(lock.voices).toBe(2);
    expect(window_(lock, B).label).toBe('me');
    expect(window_(lock, A).label).toBe('me');
    // A third voice is still another voice.
    expect(window_(lock, voice(180)).label).toBe('other');
  });

  test('admit takes only the last minute: a voice heard earlier is not part of it', () => {
    const lock = locked();
    windows(lock, voice(180), 2); // long ago
    clock += 120_000;
    windows(lock, B, 6);
    lock.judge(turn());
    lock.answer(0, 'admit', clock);
    expect(window_(lock, voice(180)).label).toBe('other');
    expect(window_(lock, B).label).toBe('me');
  });

  test('a new question after an answer gets the next id', () => {
    const lock = locked();
    windows(lock, B, 6);
    lock.judge(turn());
    lock.answer(0, 'admit', clock);
    windows(lock, voice(180), 6);
    expect(lock.judge(turn()).asked).toBe(1);
  });

  test('me: the voiceprint is thrown away and learned again from the NEXT windows; the TV that enrolled first is skipped', () => {
    clock = 0;
    const lock = new SpeakerLock();
    const tv = voice(180);
    windows(lock, tv, 4); // the TV talked first and was enrolled as the caller
    lock.judge(turn());
    expect(lock.state).toBe('locked');
    windows(lock, A, 6); // the person is "another voice"
    expect(lock.judge(turn()).asked).toBe(0);
    expect(lock.answer(0, 'me', clock)).toBe(true);
    expect(lock.state).toBe('learning');
    expect(lock.voices).toBe(0);
    // The TV again: it matches the thrown-away voiceprint, so it is not learned from.
    expect(window_(lock, tv)).toMatchObject({ label: 'other' });
    expect(lock.state).toBe('learning');
    expect(lock.voices).toBe(0);
    // The person's next windows are learned, and then the lock is on the person.
    windows(lock, A, 4);
    expect(lock.state).toBe('locked');
    expect(window_(lock, tv).label).toBe('other');
    expect(window_(lock, A).label).toBe('me');
  });

  test('me: the windows dropped before the answer are never learned from', () => {
    clock = 0;
    const lock = new SpeakerLock();
    windows(lock, voice(180), 4);
    lock.judge(turn());
    windows(lock, A, 6);
    lock.judge(turn());
    lock.answer(0, 'me', clock);
    expect(lock.state).toBe('learning');
  });
});

describe('speaker lock: vectors', () => {
  test('normalised leaves the zero vector zero', () => {
    expect(Array.from(normalised(new Float32Array(3)))).toEqual([0, 0, 0]);
    expect(cosine(new Float32Array(3), voice(0))).toBe(0);
  });
});

describe('speaker lock: a turn starts clean', () => {
  test('a learning turn that never reached judge leaves nothing for the next turn', () => {
    clock = 0;
    const lock = new SpeakerLock();
    windows(lock, A, 4);
    // That turn ended with no words (or over the reply, or failed): it is never judged. The next one begins.
    lock.beginTurn();
    windows(lock, B, 3);
    expect(lock.judge(turn({ hasMe: false, best: 0, seconds: 2.5 }))).toMatchObject({ verdict: 'other' });
  });

  test('without beginTurn the leak is real (what the stream used to do)', () => {
    clock = 0;
    const lock = new SpeakerLock();
    windows(lock, A, 4);
    windows(lock, B, 3);
    expect(lock.judge(turn({ hasMe: false, best: 0, seconds: 2.5 }))).toEqual({ verdict: 'me' });
  });

  test('a clean turn that was abandoned does not adapt the print from its windows', () => {
    const lock = locked();
    windows(lock, scoring(0.9), 3);
    lock.beginTurn();
    expect(lock.judge(turn({ hasMe: false, best: 0.1, seconds: 3 }))).toMatchObject({ verdict: 'other' });
  });
});

describe('speaker lock: a continuation is not a second dropped turn', () => {
  const dropped = (lock: SpeakerLock, continues: boolean) => {
    windows(lock, B, 2);
    return lock.judge(turn({ hasMe: false, best: 0, seconds: 2, continues }));
  };

  test('the fragments of one utterance count once, so one short utterance does not open the question', () => {
    const lock = locked();
    expect(dropped(lock, false)).toEqual({ verdict: 'other', code: 'other_speaker' });
    expect(dropped(lock, true).asked).toBeUndefined();
  });

  test('two separate turns do', () => {
    const lock = locked();
    dropped(lock, false);
    expect(dropped(lock, false).asked).toBe(0);
  });

  test('a continuation still brings its seconds: enough of them open the question', () => {
    const lock = locked();
    dropped(lock, false);
    dropped(lock, true);
    expect(dropped(lock, true).asked).toBe(0);
  });
});
