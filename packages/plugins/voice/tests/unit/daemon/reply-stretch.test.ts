import { describe, expect, test } from 'bun:test';
import { stretched } from '../../../daemon/lib/reply/stretch.ts';

const RATE = 16_000;
const tone = (hertz: number, seconds: number): Float32Array =>
  Float32Array.from({ length: RATE * seconds }, (_, at) => 0.5 * Math.sin((2 * Math.PI * hertz * at) / RATE));
/** How often the sound crosses zero upwards in a second: its pitch, for one tone. */
const pitch = (samples: Float32Array): number => {
  let ups = 0;
  for (let at = 1; at < samples.length; at += 1) if ((samples[at - 1] ?? 0) < 0 && (samples[at] ?? 0) >= 0) ups += 1;
  return (ups * RATE) / samples.length;
};
const loudest = (samples: Float32Array): number => samples.reduce((most, each) => Math.max(most, Math.abs(each)), 0);

describe('speech made faster without a change of pitch', () => {
  test('it lasts as much less as was asked, at the same pitch and no louder', () => {
    const sound = tone(200, 2);
    for (const speed of [1.5, 2, 3, 4]) {
      const fast = stretched(sound, speed);
      expect(fast.length).toBe(Math.floor(sound.length / speed));
      expect(Math.abs(pitch(fast) - 200)).toBeLessThan(6);
      expect(loudest(fast)).toBeLessThan(0.56);
      // No hole and no click: a steady tone stays steady in every tenth of a second.
      for (let at = 0; at + 1_600 <= fast.length; at += 1_600)
        expect(loudest(fast.subarray(at, at + 1_600))).toBeGreaterThan(0.4);
    }
  });

  test('normal speed is the same sound, and nothing stays nothing', () => {
    const sound = tone(200, 0.1);
    expect(stretched(sound, 1)).toBe(sound);
    expect(stretched(new Float32Array(0), 3)).toHaveLength(0);
    expect(stretched(new Float32Array(3), 4)).toHaveLength(0);
  });
});
