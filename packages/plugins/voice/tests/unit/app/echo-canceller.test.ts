import { describe, expect, test } from 'bun:test';
import { createEchoCanceller, ECHO_RATE } from '../../../app/lib/stream/echo-canceller.ts';

/** A seeded generator in -1…1, so a failure is the same failure every run. */
const rng = (seed: number): (() => number) => {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2 ** 31;
    return (state / 2 ** 31) * 2 - 1;
  };
};

/** Speech-like: amplitude-modulated coloured noise (a low and a high band, a syllable rhythm, a slower phrase rhythm). */
function speechLike(seconds: number, seed: number, level = 0.3): Float32Array {
  const random = rng(seed);
  const out = new Float32Array(Math.round(seconds * ECHO_RATE));
  let high = 0;
  let low = 0;
  for (let index = 0; index < out.length; index += 1) {
    high = 0.7 * high + 0.3 * random();
    low = 0.95 * low + 0.05 * random();
    const time = index / ECHO_RATE;
    const envelope = 0.55 + 0.45 * Math.sin(2 * Math.PI * 3.7 * time) * Math.sin(2 * Math.PI * 0.9 * time + 1);
    out[index] = level * envelope * (high + 2 * low);
  }
  return out;
}

const rms = (signal: Float32Array, from = 0, to = signal.length): number => {
  let sum = 0;
  for (let index = from; index < to; index += 1) sum += (signal[index] as number) ** 2;
  return Math.sqrt(sum / Math.max(1, to - from));
};
const db = (ratio: number): number => 20 * Math.log10(ratio);
const at = (seconds: number): number => Math.round(seconds * ECHO_RATE);

/** What the microphone hears of `played`: delayed, scaled, and (optionally) through a room and a clipping speaker. */
function echoOf(played: Float32Array, delayMs: number, gain: number, room = false): Float32Array {
  const delay = Math.round((delayMs / 1000) * ECHO_RATE);
  const out = new Float32Array(played.length);
  if (!room) {
    for (let index = delay; index < out.length; index += 1) out[index] = gain * (played[index - delay] as number);
    return out;
  }
  const random = rng(99);
  const taps = new Float32Array(Math.round(0.3 * ECHO_RATE));
  taps[0] = 1;
  for (let index = 1; index < taps.length; index += 1)
    taps[index] = 0.25 * random() * Math.exp(-index / ECHO_RATE / (0.3 / 6.9));
  const clipped = Float32Array.from(played, sample => Math.tanh(1.8 * sample) / 1.8);
  for (let index = 0; index < clipped.length; index += 1) {
    const sample = clipped[index] as number;
    if (sample === 0) continue;
    const reach = Math.min(taps.length, out.length - index - delay);
    for (let tap = 0; tap < reach; tap += 1)
      out[index + delay + tap] = (out[index + delay + tap] as number) + gain * sample * (taps[tap] as number);
  }
  return out;
}

/** Feeds the canceller 2048-sample calls (a ScriptProcessor block at 16 kHz) and returns what it gave back. */
function run(
  mic: Float32Array,
  ref: Float32Array,
  canceller = createEchoCanceller(),
): { out: Float32Array; echoes: number[]; canceller: ReturnType<typeof createEchoCanceller> } {
  const out = new Float32Array(mic.length);
  const echoes: number[] = [];
  for (let from = 0; from + 2048 <= mic.length; from += 2048) {
    const result = canceller.process(mic.subarray(from, from + 2048), ref.subarray(from, from + 2048));
    out.set(result.out, from);
    echoes.push(result.echo);
  }
  return { out, echoes, canceller };
}
const erle = (mic: Float32Array, out: Float32Array, from: number, to: number): number =>
  db(rms(mic, at(from), at(to)) / rms(out, at(from), at(to)));

describe('echo canceller', () => {
  for (const delayMs of [30, 120, 260]) {
    test(`takes out at least 15 dB of an echo ${delayMs} ms late, after 2 s`, () => {
      const ref = speechLike(8, 5);
      const mic = echoOf(ref, delayMs, 0.5);
      const { out, canceller } = run(mic, ref);
      expect(erle(mic, out, 2, 8)).toBeGreaterThanOrEqual(15);
      expect(Math.abs(canceller.stats().delayMs - delayMs)).toBeLessThan(16);
    });
  }

  /** The microphone's echo of `ref` when the delay starts at `delayMs` and grows by `driftMsPerSecond` (two clocks that disagree). */
  const drifting = (ref: Float32Array, delayMs: number, driftMsPerSecond: number): Float32Array => {
    const mic = new Float32Array(ref.length);
    for (let index = 0; index < mic.length; index += 1) {
      const position = index - (delayMs + (driftMsPerSecond * index) / ECHO_RATE) * (ECHO_RATE / 1000);
      const whole = Math.floor(position);
      const fraction = position - whole;
      let sum = 0;
      for (let tap = -7; tap <= 8; tap += 1) {
        const u = tap - fraction;
        const sinc = Math.abs(u) < 1e-9 ? 1 : Math.sin(Math.PI * u) / (Math.PI * u);
        sum += (ref[whole + tap] ?? 0) * sinc * (0.5 + 0.5 * Math.cos((Math.PI * u) / 8.5));
      }
      mic[index] = 0.5 * sum;
    }
    return mic;
  };

  for (const driftMsPerSecond of [0.5, -0.5, 0.1]) {
    test(`keeps cancelling an echo whose delay drifts ${driftMsPerSecond} ms every second (two clocks that disagree): 20 dB or better once it has learned the drift`, () => {
      const ref = speechLike(14, 11);
      const mic = drifting(ref, 80, driftMsPerSecond);
      const { out } = run(mic, ref);
      expect(erle(mic, out, 7, 14)).toBeGreaterThanOrEqual(20);
    });
  }

  test('a fixed delay stays as exact as it was before the drift was followed', () => {
    const ref = speechLike(14, 11);
    const mic = echoOf(ref, 60, 0.5);
    const { out, canceller } = run(mic, ref);
    expect(erle(mic, out, 10, 14)).toBeGreaterThanOrEqual(60);
    expect(canceller.stats().delayMs).toBeCloseTo(60, 0);
  });

  test('takes out at least 12 dB of a room echo through a clipping speaker', () => {
    const ref = speechLike(10, 7);
    const mic = echoOf(ref, 80, 0.6, true);
    const { out } = run(mic, ref);
    expect(erle(mic, out, 3, 10)).toBeGreaterThanOrEqual(12);
  });

  test('a person talking over the reply survives (SDR 6 dB or better) and the filter is still good 3 s later', () => {
    const ref = speechLike(14, 11);
    const echo = echoOf(ref, 60, 0.5);
    const near = new Float32Array(ref.length);
    const person = speechLike(0.8, 23, 0.25);
    near.set(person, at(6));
    const mic = Float32Array.from(echo, (sample, index) => sample + (near[index] as number));
    const { out } = run(mic, ref);
    let signal = 0;
    let damage = 0;
    for (let index = at(6); index < at(6) + person.length; index += 1) {
      signal += (near[index] as number) ** 2;
      damage += ((out[index] as number) - (near[index] as number)) ** 2;
    }
    expect(10 * Math.log10(signal / damage)).toBeGreaterThanOrEqual(6);
    expect(erle(mic, out, 6.8 + 3, 14)).toBeGreaterThanOrEqual(12);
  });

  test('echo is Infinity until warm, then a finite expected residual that sits well under the mic', () => {
    const ref = speechLike(8, 13);
    const mic = echoOf(ref, 40, 0.5);
    const { echoes, canceller } = run(mic, ref);
    expect(echoes[0]).toBe(Number.POSITIVE_INFINITY);
    expect(echoes.slice(0, 10).every(value => value === Number.POSITIVE_INFINITY)).toBe(true);
    expect(canceller.stats().warm).toBe(true);
    const last = echoes.at(-1) as number;
    expect(Number.isFinite(last)).toBe(true);
    expect(last).toBeLessThan(rms(mic, at(6), at(8)) / 3);
  });

  test('a changed echo path is noticed: it goes cold, then warm again, and cancels again', () => {
    const ref = speechLike(24, 17);
    const before = echoOf(ref.subarray(0, at(8)), 30, 0.5);
    const after = echoOf(ref.subarray(0, at(24)), 200, 0.4).subarray(at(8));
    const mic = new Float32Array(ref.length);
    mic.set(before);
    mic.set(after, at(8));
    const canceller = createEchoCanceller();
    const out = new Float32Array(mic.length);
    const echoes: number[] = [];
    let wasCold = false;
    for (let from = 0; from + 2048 <= mic.length; from += 2048) {
      const result = canceller.process(mic.subarray(from, from + 2048), ref.subarray(from, from + 2048));
      out.set(result.out, from);
      echoes.push(result.echo);
      if (from > at(8) && !canceller.stats().warm) wasCold = true;
    }
    expect(wasCold).toBe(true);
    expect(canceller.stats().warm).toBe(true);
    expect(Math.abs(canceller.stats().delayMs - 200)).toBeLessThan(16);
    expect(erle(mic, out, 20, 24)).toBeGreaterThanOrEqual(15);
    expect(Number.isFinite(echoes.at(-1) as number)).toBe(true);
  });

  test('a silent reference passes the microphone through bit for bit, with no echo expected', () => {
    const mic = speechLike(2, 29);
    const ref = new Float32Array(mic.length);
    const { out, echoes } = run(mic, ref);
    expect(Array.from(out.subarray(0, at(2) - (at(2) % 2048)))).toEqual(
      Array.from(mic.subarray(0, at(2) - (at(2) % 2048))),
    );
    expect(echoes.every(value => value === 0)).toBe(true);
  });

  test('a call that is not a whole number of blocks keeps every sample, in order, once it is quiet again', () => {
    const canceller = createEchoCanceller();
    const mic = speechLike(1, 31);
    const ref = new Float32Array(mic.length);
    const out = canceller.process(mic.subarray(0, 640), ref.subarray(0, 640)).out;
    expect(Array.from(out)).toEqual(Array.from(mic.subarray(0, 640)));
  });

  test('odd-sized calls keep every sample once the reply is over: the quiet that follows passes the microphone through', () => {
    const canceller = createEchoCanceller();
    const ref = new Float32Array(at(5));
    ref.set(speechLike(2, 51));
    const mic = Float32Array.from(echoOf(ref, 40, 0.5), (sample, index) => sample + 0.1 * Math.sin(index / 7));
    const out = new Float32Array(mic.length);
    let echo = 1;
    let gaps = 0;
    for (let from = 0; from + 1000 <= mic.length; from += 1000) {
      const result = canceller.process(mic.subarray(from, from + 1000), ref.subarray(from, from + 1000));
      out.set(result.out, from);
      echo = result.echo;
      gaps += result.out.length === 1000 ? 0 : 1;
    }
    expect(gaps).toBe(0);
    expect(echo).toBe(0);
    // The last second is the microphone itself, however late (by less than a block): the same signal, shifted.
    const tail = out.subarray(at(4), at(4) + 4000);
    let best = Number.POSITIVE_INFINITY;
    for (let shift = 0; shift < 256; shift += 1) {
      let error = 0;
      for (let index = 300; index < 3000; index += 1)
        error += ((tail[index + shift] as number) - (mic[at(4) + index] as number)) ** 2;
      best = Math.min(best, error);
    }
    expect(best).toBeLessThan(1e-6);
  });

  test('a filter that makes things worse is thrown away: warm or not, it starts again', () => {
    const ref = speechLike(8, 53);
    const heard = echoOf(ref, 30, 0.5);
    // Warm, then the echo stops dead while the reply goes on: the filter's estimate is all that is left in the output.
    const warm = createEchoCanceller();
    run(heard.subarray(0, at(5)), ref.subarray(0, at(5)), warm);
    expect(warm.stats().warm).toBe(true);
    run(new Float32Array(at(2)), ref.subarray(at(5), at(7)), warm);
    expect(warm.stats().warm).toBe(false);
    // Not yet warm (a second and a half of reply), then the same.
    const cold = createEchoCanceller();
    run(heard.subarray(0, at(1.5)), ref.subarray(0, at(1.5)), cold);
    expect(cold.stats().warm).toBe(false);
    run(new Float32Array(at(1)), ref.subarray(at(1.5), at(2.5)), cold);
    expect(cold.stats().erleDb).toBe(0);
  });

  test('a filter that has diverged never makes a block louder than the microphone', () => {
    const ref = speechLike(8, 61);
    const heard = echoOf(ref, 30, 0.5);
    // Warm on the real echo, then the path flips sign: the filter's estimate now doubles the echo instead of taking it out.
    const flipped = Float32Array.from(heard, (sample, index) => (index < at(5) ? sample : -sample));
    const canceller = createEchoCanceller();
    const { out } = run(flipped, ref, canceller);
    for (let from = at(5); from + 2048 <= flipped.length; from += 2048)
      expect(rms(out, from, from + 2048)).toBeLessThanOrEqual(rms(flipped, from, from + 2048) * 1.0001);
  });

  test('reset forgets the delay and the warm-up', () => {
    const ref = speechLike(6, 37);
    const { canceller } = run(echoOf(ref, 50, 0.5), ref);
    expect(canceller.stats().warm).toBe(true);
    canceller.reset();
    expect(canceller.stats()).toEqual({ erleDb: 0, delayMs: 0, warm: false });
  });

  test('non-finite samples are treated as silence, never spread', () => {
    const canceller = createEchoCanceller();
    const ref = speechLike(1, 41);
    const mic = echoOf(ref, 30, 0.5);
    mic[100] = Number.NaN;
    ref[300] = Number.POSITIVE_INFINITY;
    const { out } = run(mic, ref, canceller);
    expect(out.every(Number.isFinite)).toBe(true);
  });
});
