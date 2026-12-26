import { describe, expect, test } from 'bun:test';
import { UNIT_SAMPLES } from '../../../contract/index.ts';
import { HISTORY, LEVEL_GATE_DB, LevelGate, loudestHalfSecond } from '../../../daemon/lib/stream/level-gate.ts';

const units = (level: number, count: number): Float32Array =>
  Float32Array.from({ length: UNIT_SAMPLES * count }, (_, index) => (index % 2 === 0 ? level : -level));

describe('loudestHalfSecond', () => {
  test('is the mean of the twelve loudest 40 ms units; no sound is 0', () => {
    expect(loudestHalfSecond(new Float32Array(0))).toBe(0);
    expect(loudestHalfSecond(units(0, 30))).toBe(0);
    const mixed = new Float32Array([...units(0.01, 20), ...units(0.2, 12)]);
    expect(loudestHalfSecond(mixed)).toBeCloseTo(0.2, 5);
    expect(loudestHalfSecond(units(0.1, 5))).toBeCloseTo(0.1, 5);
  });
});

describe('the gate', () => {
  test('no limit before anything was sent; then 15 dB under the median of the last sent turns', () => {
    const gate = new LevelGate();
    expect(gate.limit()).toBeUndefined();
    expect(gate.quiet(0.0001)).toBe(false);
    gate.pass(0.1);
    expect(gate.limit()).toBeCloseTo(0.1 * 10 ** (-LEVEL_GATE_DB / 20), 6);
    expect(gate.quiet(0.017)).toBe(true);
    expect(gate.quiet(0.02)).toBe(false);
    expect(gate.softerBy(0.0178)).toBeCloseTo(15, 0);
  });

  test('only the last turns count, by their median: one soft turn does not move it', () => {
    const gate = new LevelGate();
    for (const level of [0.1, 0.1, 0.1, 0.1, 0.1]) gate.pass(level);
    gate.pass(0.01);
    expect(gate.limit()).toBeCloseTo(0.1 * 10 ** (-LEVEL_GATE_DB / 20), 6);
    for (let index = 0; index < HISTORY; index += 1) gate.pass(0.02);
    expect(gate.limit()).toBeCloseTo(0.02 * 10 ** (-LEVEL_GATE_DB / 20), 6);
  });

  test('a claimed quiet turn counts once, and only if it was kept', () => {
    const gate = new LevelGate();
    gate.pass(0.1);
    gate.keep(4, 0.01);
    gate.counted(9);
    gate.counted(4);
    gate.counted(4);
    // history is now [0.1, 0.01]: its median is their mean
    expect(gate.limit()).toBeCloseTo(0.055 * 10 ** (-LEVEL_GATE_DB / 20), 6);
  });
});
