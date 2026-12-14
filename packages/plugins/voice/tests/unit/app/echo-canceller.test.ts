import { describe, expect, test } from 'bun:test';
import { createEchoCanceller, ECHO_RATE } from '../../../app/lib/stream/echo-canceller.ts';
import { createBargeInDetector } from '../../../app/lib/voice-mode/barge-in.ts';

/** A seeded generator in -1…1, so a failure is the same failure every run. */
const rng = (seed: number): (() => number) => {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2 ** 31;
    return (state / 2 ** 31) * 2 - 1;
  };
};

/**
 * An integer xorshift in -1…1. `rng` multiplies past 2^53, so two of its seeds can fall into the same sequence a few thousand
 * samples apart: a "person" made from it may be a delayed copy of the reply, which is echo. A person is made from this one.
 */
const independent = (seed: number): (() => number) => {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return (state / 2 ** 32) * 2 - 1;
  };
};

/** Speech-like: amplitude-modulated coloured noise (a low and a high band, a syllable rhythm, a slower phrase rhythm). */
function speechLike(seconds: number, seed: number, level = 0.3, random = rng(seed)): Float32Array {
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
  const end = Math.min(to, signal.length);
  let sum = 0;
  for (let index = from; index < end; index += 1) sum += (signal[index] as number) ** 2;
  return Math.sqrt(sum / Math.max(1, end - from));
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

/**
 * Feeds the canceller calls of `size` samples (2048: a ScriptProcessor block at 16 kHz) and returns what it gave back, in order
 * (a call hands out whole blocks, so the output is the input's length less what is still held).
 */
function run(
  mic: Float32Array,
  ref: Float32Array,
  canceller = createEchoCanceller(),
  size = 2048,
): { out: Float32Array; echoes: number[]; canceller: ReturnType<typeof createEchoCanceller> } {
  const out = new Float32Array(mic.length);
  const echoes: number[] = [];
  let made = 0;
  for (let from = 0; from + size <= mic.length; from += size) {
    const result = canceller.process(mic.subarray(from, from + size), ref.subarray(from, from + size));
    out.set(result.out, made);
    made += result.out.length;
    echoes.push(result.echo);
  }
  return { out: out.subarray(0, made), echoes, canceller };
}

/** The barge-in detector fed 40 ms units of `out`, each with the largest `echo` of the calls that made it: the seconds it fired at. */
function fires(out: Float32Array, echoes: number[], size = 2048): number[] {
  const detector = createBargeInDetector();
  const at: number[] = [];
  for (let from = 0; from + 640 <= out.length; from += 640) {
    const unit = new Int16Array(640);
    for (let index = 0; index < 640; index += 1)
      unit[index] = Math.max(-32768, Math.min(32767, Math.round((out[from + index] as number) * 32768)));
    const echo = Math.max(echoes[Math.floor(from / size)] ?? 0, echoes[Math.floor((from + 639) / size)] ?? 0);
    if (detector.push(unit, true, echo)) at.push(from / ECHO_RATE);
  }
  return at;
}
const erle = (mic: Float32Array, out: Float32Array, from: number, to: number): number =>
  db(rms(mic, at(from), Math.min(at(to), out.length)) / rms(out, at(from), at(to)));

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

  test('echo is never Infinity: before the filter is warm it is the echo the microphone proves, then a residual well under the mic', () => {
    const ref = speechLike(8, 13);
    const mic = echoOf(ref, 40, 0.5);
    const { out, echoes, canceller } = run(mic, ref);
    expect(echoes.every(Number.isFinite)).toBe(true);
    // Before warm-up the echo expected is about the echo itself, so the echo alone never fires barge-in.
    expect(echoes[3] as number).toBeGreaterThan(rms(mic, at(0.4), at(0.6)) / 2);
    expect(fires(out, echoes)).toEqual([]);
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

  for (const size of [683, 1000, 682]) {
    test(`${size}-sample calls (a 48 kHz capture resampled): never a zero put in, and once the reply's tail is over the microphone passes straight through, on time`, () => {
      const ref = new Float32Array(at(5));
      ref.set(speechLike(2, 51));
      const mic = Float32Array.from(echoOf(ref, 40, 0.5), (sample, index) => sample + 0.1 * Math.sin(index / 7) + 0.01);
      const { out, echoes } = run(mic, ref, createEchoCanceller(), size);
      const fed = Math.floor(mic.length / size) * size;
      // Every sample came out, none twice and none made up (the microphone never reads exactly zero here).
      expect(out.length).toBe(fed);
      expect(out.every(sample => sample !== 0)).toBe(true);
      expect(echoes.at(-1)).toBe(0);
      // The last two seconds are the microphone itself, bit for bit and at the same place: no lingering delay.
      expect(Array.from(out.subarray(at(3), fed))).toEqual(Array.from(mic.subarray(at(3), fed)));
    });
  }

  test('a clean microphone (the browser already took the echo out) is never touched, and talking over the reply pauses it as fast as with no canceller', () => {
    const ref = speechLike(16, 71);
    const room = Float32Array.from(ref, (_, index) => 0.0015 * Math.sin(index * 1.3) * Math.cos(index / 9));
    const person = speechLike(1.2, 0, 0.2, independent(73));
    for (const start of [0.4, 12]) {
      const mic = Float32Array.from(room);
      mic.set(
        person.map((sample, index) => sample + (room[at(start) + index] as number)),
        at(start),
      );
      const { out, echoes } = run(mic, ref);
      expect(Array.from(out)).toEqual(Array.from(mic.subarray(0, out.length)));
      const plain = fires(
        mic.subarray(0, out.length),
        echoes.map(() => 0),
      );
      const ours = fires(out, echoes);
      // The same pause, at the same unit, as with no canceller, within 0.4 s of the person starting.
      expect(ours[0]).toBe(plain[0] as number);
      expect(ours.length).toBe(plain.length);
      expect((plain[0] as number) - start).toBeLessThan(0.4);
      expect((plain[0] as number) - start).toBeGreaterThan(0);
      expect(echoes.every(Number.isFinite)).toBe(true);
    }
  });

  test('a stale path (the echo stops dead as the person starts talking): the speech is handed on within 30 dB of the microphone, and the filter is thrown away', () => {
    const ref = speechLike(16, 79);
    const echo = echoOf(ref, 30, 0.6);
    const person = speechLike(3, 0, 0.3, independent(83));
    const mic = Float32Array.from(echo, (sample, index) => (index < at(10) ? sample : 0));
    mic.set(person, at(10));
    const canceller = createEchoCanceller();
    const before = run(mic.subarray(0, at(10)), ref.subarray(0, at(10)), canceller);
    expect(canceller.stats().warm).toBe(true);
    expect(before.out.length).toBe(at(10) - (at(10) % 2048));
    // From the next call on (the warm-up's run ended on a call boundary, so the output stays aligned with the input).
    const from = before.out.length;
    const { out, echoes } = run(mic.subarray(from), ref.subarray(from), canceller);
    expect(canceller.stats().warm).toBe(false);
    // Speech band (300–3,400 Hz, one pole each) of the damage, against the microphone it was handed.
    const band = (signal: Float32Array): Float32Array => {
      const result = new Float32Array(signal.length);
      const high = Math.exp((-2 * Math.PI * 300) / ECHO_RATE);
      const low = Math.exp((-2 * Math.PI * 3400) / ECHO_RATE);
      let passed = 0;
      let last = 0;
      let smooth = 0;
      for (let index = 0; index < signal.length; index += 1) {
        passed = high * (passed + (signal[index] as number) - last);
        last = signal[index] as number;
        smooth = (1 - low) * passed + low * smooth;
        result[index] = smooth;
      }
      return result;
    };
    const start = at(10) - from;
    const end = start + person.length - 2048;
    const heard = band(mic.subarray(from + start, from + end));
    const damage = band(
      Float32Array.from(
        { length: end - start },
        (_, index) => (out[start + index] as number) - (mic[from + start + index] as number),
      ),
    );
    expect(db(rms(heard) / rms(damage))).toBeGreaterThanOrEqual(30);
    // And the person still pauses the reply within 0.4 s: the echo the microphone proved went with the path.
    const whole = new Float32Array(before.out.length + out.length);
    whole.set(before.out);
    whole.set(out, before.out.length);
    const paused = fires(whole, [...before.echoes, ...echoes]).find(second => second >= 10);
    expect((paused as number) - 10).toBeLessThan(0.4);
  });

  test('drop forgets what a call held: nothing heard before a mute or a reopen comes out after it', () => {
    const canceller = createEchoCanceller();
    const ref = speechLike(2, 89);
    const mic = Float32Array.from(echoOf(ref, 30, 0.6), sample => sample + 0.2);
    run(mic.subarray(0, at(1) + 100), ref.subarray(0, at(1) + 100), canceller, 683);
    canceller.drop();
    // A silent microphone from here on, the reply still playing: whatever comes out is zero.
    const after = canceller.process(new Float32Array(2048), ref.subarray(at(1), at(1) + 2048));
    expect(after.out.every(sample => sample === 0)).toBe(true);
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
