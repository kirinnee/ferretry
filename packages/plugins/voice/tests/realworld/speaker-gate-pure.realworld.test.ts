// The speaker gate's own arithmetic, pure and fast (always runs): the signal helpers, the scenario's ground truth, the scoring, the alignment.
import { describe, expect, test } from 'bun:test';
import { alignSpan, alignUnits, unitLoudness } from './speaker-gate/align.ts';
import type { CallResult } from './speaker-gate/call-run.ts';
import { type Clip, type Library, shortSegments } from './speaker-gate/clips.ts';
import { RATE, activeDb, atLevel, concat, convolve, dbToGain, peak, rng, roomImpulse } from './speaker-gate/mix.ts';
import type { TvFirst } from './speaker-gate/cells.ts';
import { tvFirstFailures } from './speaker-gate/report.ts';
import { buildCall, cutAtValley } from './speaker-gate/scenario.ts';
import { fateOf, scoreCall } from './speaker-gate/score.ts';
import { equalErrorRate, median, percentile, thresholdForFar } from './speaker-gate/stats.ts';
import type { TurnRecord } from './speaker-gate/track.ts';

/** A "voice": a tone burst train with its own pitch, so clips of one speaker look alike and speakers differ. */
const voice = (pitch: number, seconds: number, seed: number): Float32Array => {
  const random = rng(seed);
  const out = new Float32Array(Math.round(seconds * RATE));
  for (let index = 0; index < out.length; index += 1) {
    const word = Math.floor(index / (0.35 * RATE));
    const on = index % Math.round(0.35 * RATE) < 0.28 * RATE && word % 5 !== 4;
    out[index] = on ? 0.2 * Math.sin((2 * Math.PI * pitch * index) / RATE) * (0.8 + 0.2 * random()) : 0;
  }
  return out;
};

const libraryOf = (): Library => {
  const speakers = new Map<string, Clip[]>();
  for (const [id, pitch] of [
    ['1', 120],
    ['2', 180],
    ['3', 240],
    ['4', 300],
    ['5', 360],
    ['6', 420],
  ] as const)
    speakers.set(
      id,
      Array.from({ length: 30 }, (_, index) => ({
        id: `${id}-0-${String(index)}`,
        speaker: id,
        samples: voice(pitch, 3 + (index % 7), index),
      })),
    );
  return { speakers };
};

describe('mix', () => {
  test('rng is repeatable and spread', () => {
    const a = rng(7);
    const b = rng(7);
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
    expect(rng(8)()).not.toBe(rng(7)());
  });

  test('atLevel sets the active-speech level whatever the pauses', () => {
    const clip = concat([voice(150, 1, 1), new Float32Array(RATE * 2), voice(150, 1, 2)], () => 0);
    expect(activeDb(atLevel(clip, -23))).toBeCloseTo(-23, 1);
  });

  test('convolving with a unit impulse changes nothing; with a room it keeps the length', () => {
    const clip = voice(200, 1, 3);
    const same = convolve(clip, Float32Array.from([1]));
    for (let index = 0; index < clip.length; index += 997) expect(same[index]).toBeCloseTo(clip[index] as number, 4);
    const room = convolve(clip, roomImpulse({ rt60: 0.3, reverbDb: -9, seed: 1 }));
    expect(room.length).toBe(clip.length);
    expect(dbToGain(0)).toBe(1);
  });

  test('cutAtValley ends in a quiet window and never goes past the target', () => {
    const clip = voice(200, 6, 4);
    const cut = cutAtValley(clip, 3);
    expect(cut.length).toBeLessThanOrEqual(3 * RATE);
    expect(cut.length).toBeGreaterThan(2 * RATE);
  });

  test('shortSegments finds the stretches between pauses that are 0.5 to 1 s', () => {
    const word = voice(200, 0.7, 5);
    const clip = concat(
      [word, new Float32Array(RATE / 4), word, new Float32Array(RATE / 4), voice(200, 2, 6)],
      () => 0,
    );
    const found = shortSegments({ id: 'x', speaker: 's', samples: clip });
    expect(found.length).toBe(2);
    for (const each of found) expect(each.samples.length / RATE).toBeLessThan(1);
  });
});

describe('scenario', () => {
  test('is repeatable from its seed and its segments never overlap within one voice', () => {
    const library = libraryOf();
    const a = buildCall(library, { owner: '1', seed: 3, ownerLong: 6, ownerShort: 0, otherLong: 3 });
    const b = buildCall(library, { owner: '1', seed: 3, ownerLong: 6, ownerShort: 0, otherLong: 3 });
    expect(a.segments).toEqual(b.segments);
    expect(a.track.length).toBe(b.track.length);
    const owner = a.segments.filter(segment => segment.kind === 'owner');
    for (let index = 1; index < owner.length; index += 1)
      expect((owner[index] as { startS: number }).startS).toBeGreaterThan((owner[index - 1] as { endS: number }).endS);
    expect(a.segments.find(segment => segment.role === 'enrol')?.kind).toBe('owner');
    expect(peak(a.track)).toBeLessThanOrEqual(0.98);
  });

  test('a TV run puts voices that are not the owner under the whole stretch', () => {
    const library = libraryOf();
    const call = buildCall(library, {
      owner: '1',
      seed: 4,
      ownerLong: 2,
      ownerShort: 0,
      otherLong: 0,
      tv: { startS: 5, seconds: 40, music: true },
    });
    const tv = call.segments.filter(segment => segment.kind === 'tv');
    expect(tv.length).toBeGreaterThan(3);
    expect(tv.every(segment => segment.speaker !== '1')).toBe(true);
    expect(tv[0]?.startS).toBeCloseTo(5, 3);
    expect(call.durationS).toBeGreaterThanOrEqual(45);
  });
});

describe('scoring', () => {
  const library = libraryOf();
  const scenario = buildCall(library, { owner: '1', seed: 9, ownerLong: 3, ownerShort: 0, otherLong: 2 });
  const unit = (seconds: number): number => Math.floor(seconds * 25);
  /** The machine's account of the scenario: a turn per segment, outcomes by `decide`. */
  const callOf = (decide: (kind: string) => { outcome: TurnRecord['outcome']; code?: string }): CallResult => {
    const turns: TurnRecord[] = scenario.segments.map((segment, index) => ({
      turn: index + 1,
      beganUnit: unit(segment.startS) - 2,
      ...decide(segment.kind),
      outcomeUnit: unit(segment.endS) + 20,
      outcomeAt: 0,
      sendId: `s:${String(index + 1)}`,
    }));
    return {
      label: 't',
      scenario,
      startAt: 0,
      turns,
      sent: turns
        .filter(turn => turn.outcome === 'sent')
        .map(turn => ({ at: 1_000 * turn.turn, message: 'm', sendId: turn.sendId as string })),
      lockTimeline: [
        { unit: 0, lock: 'learning', at: 0 },
        { unit: unit(scenario.segments[0]?.endS ?? 0), lock: 'locked', at: 0 },
      ],
      asks: [],
      errors: [],
      snapshots: 1,
      recent: [],
      judged: {},
    };
  };

  test('a perfect lock: owner sent, the other voice dropped', () => {
    const call = callOf(kind =>
      kind === 'owner' ? { outcome: 'sent' } : { outcome: 'dropped', code: 'other_speaker' },
    );
    const score = scoreCall(call);
    expect(score.ownerLong.sent).toBe(score.ownerLong.n);
    expect(score.ownerLong.n).toBe(3);
    expect(score.other.droppedOther).toBe(2);
    expect(score.ownerLearning.n).toBe(1);
  });

  test('a lock that drops the owner is counted, and a lock that lets the other voice in is too', () => {
    const call = callOf(kind =>
      kind === 'owner' ? { outcome: 'dropped', code: 'speaker_unsure' } : { outcome: 'sent' },
    );
    const score = scoreCall(call);
    expect(score.ownerLong.droppedUnsure + score.ownerShort.droppedUnsure).toBe(3);
    expect(score.other.sent).toBe(2);
  });

  test('a turn with no words is not the lock: it is neither a drop nor a send', () => {
    const call = callOf(() => ({ outcome: 'dropped', code: 'no_words' }));
    const fate = fateOf(
      call,
      scenario.segments.find(segment => segment.kind === 'owner' && segment.role !== 'enrol') as never,
    );
    expect(fate.fate).toBe('not-sent');
  });

  test('a segment no turn covers is "no-turn"', () => {
    const call = { ...callOf(() => ({ outcome: 'sent' as const })), turns: [] };
    expect(fateOf(call, scenario.segments[0] as never).fate).toBe('no-turn');
  });
});

describe('alignment and statistics', () => {
  test('alignUnits finds the delay between a track and what the phone sent', () => {
    const random = rng(1);
    const track = Array.from(
      { length: 800 },
      (_, index) => (Math.floor(index / 25) % 2 === 0 ? 0.1 : 0.001) * (0.8 + 0.4 * random()),
    );
    const delayed = [...new Array<number>(37).fill(0.0005), ...track.map(value => value * 0.7)];
    expect(alignUnits(track, delayed, 100)).toBe(37);
    expect(unitLoudness(new Float32Array(1280).fill(0.5))).toEqual([0.5, 0.5]);
  });

  test('alignSpan aligns one utterance on its own, whatever the rest of the call did', () => {
    const random = rng(2);
    const track = Array.from(
      { length: 400 },
      (_, index) =>
        (index >= 100 && index < 160 && Math.floor(index / 7) % 2 === 0 ? 0.1 : 0.001) * (0.8 + 0.4 * random()),
    );
    const delayed = [...new Array<number>(26).fill(0.0005), ...track];
    expect(alignSpan(track, delayed, 88, 172, 0, 60)).toBe(26);
  });

  test('percentile, median, equal error rate and the threshold for a false-accept rate', () => {
    expect(median([1, 2, 3, 4, 5])).toBe(3);
    expect(percentile([1, 2, 3, 4], 0.95)).toBe(4);
    const owner = [0.5, 0.6, 0.7, 0.4];
    const impostor = [0.1, 0.2, 0.3, 0.45];
    expect(equalErrorRate(owner, impostor).eer).toBeLessThanOrEqual(0.25);
    const bar = thresholdForFar(owner, impostor, 0);
    expect(bar?.far).toBe(0);
    expect(bar?.threshold).toBeGreaterThan(0.45);
  });

  test("gate 4's sequence check names every step that did not happen", () => {
    const good = {
      askAtS: 30,
      answeredAtS: 32,
      afterAnswerLockTimeline: [
        { atS: 32, lock: 'learning' },
        { atS: 40, lock: 'locked' },
      ],
      ownerAfterAnswer: { sent: 3 },
    } as unknown as TvFirst;
    expect(tvFirstFailures(good)).toEqual([]);
    expect(tvFirstFailures({ ...good, askAtS: undefined }).length).toBe(1);
    expect(tvFirstFailures({ ...good, answeredAtS: undefined }).length).toBe(1);
    expect(tvFirstFailures({ ...good, afterAnswerLockTimeline: [{ atS: 32, lock: 'locked' }] }).length).toBe(1);
    expect(tvFirstFailures({ ...good, afterAnswerLockTimeline: [{ atS: 32, lock: 'learning' }] }).length).toBe(1);
    expect(tvFirstFailures({ ...good, ownerAfterAnswer: { ...good.ownerAfterAnswer, sent: 0 } }).length).toBe(1);
  });
});
