import { describe, expect, test } from 'bun:test';
import type { ScoredWindow, WindowLabel } from '../../../daemon/lib/speaker/reading.ts';
import { lastRanges, levelDb, meRanges, rangesSeconds, TurnAudio } from '../../../daemon/lib/speaker/stretch.ts';

const win = (startMs: number, label: WindowLabel, score = label === 'me' ? 0.8 : 0.1): ScoredWindow => ({
  startMs,
  endMs: startMs + 1_500,
  score,
  label,
});

describe("the caller's stretch of a turn (stage 2)", () => {
  test('overlapping caller windows are one stretch, and the audio after the last one is the caller if the newest window is', () => {
    const windows = [win(0, 'me'), win(750, 'me'), win(1_500, 'me')];
    expect(meRanges(windows, 3_400)).toEqual([{ startMs: 0, endMs: 3_400 }]);
    expect(meRanges(windows, 3_000)).toEqual([{ startMs: 0, endMs: 3_000 }]);
  });

  test("another voice's windows are left out, and the audio after an `other` newest window is not the caller's", () => {
    const windows = [win(0, 'me'), win(750, 'me'), win(1_500, 'other'), win(2_250, 'other')];
    expect(meRanges(windows, 4_000)).toEqual([{ startMs: 0, endMs: 2_250 }]);
  });

  test('a caller stretch after another voice is a second range', () => {
    const windows = [win(0, 'me'), win(1_500, 'other'), win(3_000, 'other'), win(4_500, 'me')];
    expect(meRanges(windows, 6_000)).toEqual([
      { startMs: 0, endMs: 1_500 },
      { startMs: 4_500, endMs: 6_000 },
    ]);
  });

  test('an unsure window takes its neighbours: between two caller windows it is the caller', () => {
    const windows = [win(0, 'me'), win(750, 'unsure', 0.35), win(1_500, 'me')];
    expect(rangesSeconds(meRanges(windows, 3_000))).toBe(3);
  });

  test('no caller window, no stretch', () => {
    expect(meRanges([win(0, 'other')], 1_500)).toEqual([]);
    expect(meRanges([], 0)).toEqual([]);
  });

  test('the stretch is cut to its last seconds, across ranges', () => {
    const ranges = [
      { startMs: 0, endMs: 4_000 },
      { startMs: 9_000, endMs: 12_000 },
    ];
    expect(lastRanges(ranges, 6)).toEqual([
      { startMs: 1_000, endMs: 4_000 },
      { startMs: 9_000, endMs: 12_000 },
    ]);
    expect(lastRanges(ranges, 2)).toEqual([{ startMs: 10_000, endMs: 12_000 }]);
    expect(lastRanges(ranges, 20)).toEqual(ranges);
  });
});

describe('the turn audio', () => {
  test("cuts ranges out of what was pushed in pieces, end to end, in the caller's order", () => {
    const audio = new TurnAudio();
    // 16 samples per ms would be too many to read: the value of a sample is its index, at 16 kHz, so 1 ms = 16 samples.
    audio.push(Float32Array.from({ length: 1_600 }, (_, index) => index));
    audio.push(Float32Array.from({ length: 1_600 }, (_, index) => 1_600 + index));
    const cut = audio.cut([
      { startMs: 50, endMs: 60 },
      { startMs: 150, endMs: 160 },
    ]);
    expect(cut).toHaveLength(320);
    expect(cut[0]).toBe(800);
    expect(cut[159]).toBe(959);
    expect(cut[160]).toBe(2_400);
  });

  test('a range past the end is cut short, and clear forgets everything', () => {
    const audio = new TurnAudio();
    audio.push(new Float32Array(1_600));
    expect(audio.cut([{ startMs: 50, endMs: 500 }])).toHaveLength(800);
    audio.clear();
    expect(audio.cut([{ startMs: 0, endMs: 100 }])).toHaveLength(0);
  });
});

describe('the level of audio', () => {
  test('dB RMS against full scale: 0.1 is -20 dB, silence is the floor', () => {
    expect(levelDb(new Float32Array(100).fill(0.1))).toBeCloseTo(-20, 3);
    expect(levelDb(new Float32Array(100))).toBe(-120);
    expect(levelDb(new Float32Array(0))).toBe(-120);
  });
});
