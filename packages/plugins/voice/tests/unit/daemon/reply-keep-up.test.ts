import { describe, expect, test } from 'bun:test';
import { KeepUp } from '../../../daemon/lib/reply/keep-up.ts';

describe('the highest speed a computer keeps up with', () => {
  test('nothing measured yet: what was asked for', () => {
    expect(new KeepUp().speedFor(4)).toBe(4);
  });

  test('work of 0.34 s for a second of speech holds 2.5 times, and slower wishes are left alone', () => {
    const keep = new KeepUp();
    keep.note(340, 1_000);
    expect(keep.speedFor(4)).toBe(2.5);
    expect(keep.speedFor(2)).toBe(2);
    expect(keep.speedFor(1)).toBe(1);
    expect(keep.speedFor(0.8)).toBe(0.8);
  });

  test('a computer slower than its own speech speaks at normal speed, never below', () => {
    const keep = new KeepUp();
    keep.note(2_500, 1_000);
    expect(keep.speedFor(3)).toBe(1);
  });

  test('it falls at once and rises only by a clear step, so the speed does not wander', () => {
    const keep = new KeepUp();
    for (let piece = 0; piece < 4; piece += 1) keep.note(340, 1_000);
    expect(keep.speedFor(4)).toBe(2.5);
    keep.note(800, 1_000); // one busy moment
    expect(keep.speedFor(4)).toBe(1.8);
    keep.note(300, 1_000);
    expect(keep.speedFor(4)).toBe(1.8); // 1.9 now: too little to change for
    for (let piece = 0; piece < 3; piece += 1) keep.note(340, 1_000);
    expect(keep.speedFor(4)).toBe(2.5);
  });

  test('a piece with no sound or no work says nothing', () => {
    const keep = new KeepUp();
    keep.note(500, 0);
    keep.note(0, 1_000);
    expect(keep.speedFor(4)).toBe(4);
  });
});
