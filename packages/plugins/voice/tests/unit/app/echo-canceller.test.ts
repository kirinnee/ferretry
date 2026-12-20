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
/** The speech band (300–3,400 Hz, one pole each) of a signal, from rest. */
function band(signal: Float32Array): Float32Array {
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
}

/**
 * How far `out` changed the person's speech from `onset` on (what the canceller took out of the echo before it is no damage), in
 * the speech band: the worst 16 ms and the whole, in dB under the microphone, each capped at 30 (30 = within the bar, or untouched).
 */
function speechDamage(
  mic: Float32Array,
  out: Float32Array,
  onset: number,
  length: number,
): { worst: number; whole: number } {
  const end = Math.min(out.length, onset + length);
  const heard = band(mic.subarray(onset, end));
  const damage = band(
    Float32Array.from(
      { length: end - onset },
      (_, index) => (out[onset + index] as number) - (mic[onset + index] as number),
    ),
  );
  let worst = Number.POSITIVE_INFINITY;
  for (let from = 0; from + 256 <= heard.length; from += 256) {
    const changed = rms(damage, from, from + 256);
    if (changed > 0) worst = Math.min(worst, db(rms(heard, from, from + 256) / changed));
  }
  const whole = rms(damage) > 0 ? db(rms(heard) / rms(damage)) : Number.POSITIVE_INFINITY;
  return { worst: Math.min(30, Math.floor(worst * 10) / 10), whole: Math.min(30, Math.floor(whole * 10) / 10) };
}

const erle = (mic: Float32Array, out: Float32Array, from: number, to: number): number =>
  db(rms(mic, at(from), Math.min(at(to), out.length)) / rms(out, at(from), at(to)));

describe('echo canceller', () => {
  for (const delayMs of [30, 120, 260]) {
    test(`takes out at least 15 dB of an echo ${delayMs} ms late, after 3 s`, () => {
      const ref = speechLike(8, 5);
      const mic = echoOf(ref, delayMs, 0.5);
      const { out, canceller } = run(mic, ref);
      expect(erle(mic, out, 3, 8)).toBeGreaterThanOrEqual(15);
      expect(Math.abs(canceller.stats().delayMs - delayMs)).toBeLessThan(16);
    });
  }

  /** The microphone's echo of `ref` when the delay starts at `delayMs` and grows by `driftMsPerSecond` (two clocks that disagree). */
  const drifting = (ref: Float32Array, delayMs: number, driftMsPerSecond: number, gain = 0.5): Float32Array => {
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
      mic[index] = gain * sum;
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

  test('a person talking over the reply is handed on no worse than the microphone heard them, and the filter is still good 3 s later', () => {
    const ref = speechLike(14, 11);
    const echo = echoOf(ref, 60, 0.5);
    const near = new Float32Array(ref.length);
    const person = speechLike(0.8, 23, 0.25);
    near.set(person, at(6));
    const mic = Float32Array.from(echo, (sample, index) => sample + (near[index] as number));
    const { out } = run(mic, ref);
    // Where the person is louder than the echo the canceller cannot tell a stale estimate from the echo, so it lets the microphone
    // through; where the echo is the louder, it is taken out. Either way the person's SDR is at least the microphone's own.
    let signal = 0;
    let damage = 0;
    let heard = 0;
    for (let index = at(6); index < at(6) + person.length; index += 1) {
      signal += (near[index] as number) ** 2;
      damage += ((out[index] as number) - (near[index] as number)) ** 2;
      heard += ((mic[index] as number) - (near[index] as number)) ** 2;
    }
    expect(10 * Math.log10(signal / damage)).toBeGreaterThanOrEqual(10 * Math.log10(signal / heard));
    expect(erle(mic, out, 6.8 + 3, 14)).toBeGreaterThanOrEqual(12);
  });

  test("echo is claimed only where the filter found it: 0 (no canceller's bar) until then, then a residual well under the mic", () => {
    const ref = speechLike(8, 13);
    const mic = echoOf(ref, 40, 0.5);
    const { out, echoes, canceller } = run(mic, ref);
    expect(echoes.every(Number.isFinite)).toBe(true);
    // Before the delay is found and the estimate has been found in the microphone, no echo is claimed: barge-in as without it.
    // (Seeded from the found delay, it is found and trusted in the same call: so, every call up to that one.)
    const probe = createEchoCanceller();
    const unknown: number[] = [];
    for (let from = 0; from + 2048 <= mic.length; from += 2048) {
      const result = probe.process(mic.subarray(from, from + 2048), ref.subarray(from, from + 2048));
      if (probe.stats().delayMs > 0) break;
      unknown.push(result.echo);
    }
    expect(unknown.length).toBeGreaterThan(0);
    expect(unknown.every(echo => echo === 0)).toBe(true);
    // Once found, the echo alone never pauses the reply.
    const settled = Math.ceil(at(3) / 2048);
    expect(fires(out.subarray(settled * 2048), echoes.slice(settled))).toEqual([]);
    expect(canceller.stats().warm).toBe(true);
    expect(echoes.at(-1) as number).toBeGreaterThan(0);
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
    // Speech band of the damage, against the microphone it was handed.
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

  test('a path that vanishes as the person starts, at any point of a long reply: no 16 ms of their speech is changed by more than -30 dB', () => {
    const ref = speechLike(27, 97);
    const echo = echoOf(ref, 30, 0.6);
    const person = speechLike(2, 0, 0.3, independent(101));
    for (const switchAt of [8.13, 12, 16.37, 20.24, 22.71, 25]) {
      for (const later of [0, 0.05]) {
        const onset = at(switchAt + later);
        const mic = Float32Array.from(echo, (sample, index) => (index < at(switchAt) ? sample : 0));
        mic.set(person.subarray(0, Math.min(person.length, mic.length - onset)), onset);
        const { out } = run(mic, ref);
        const { worst, whole } = speechDamage(mic, out, onset, person.length);
        expect({ switchAt, later, worst, whole }).toEqual({ switchAt, later, worst: 30, whole: 30 });
      }
    }
  }, 60_000);

  test('a DRIFTING path that vanishes mid-block as the person starts: their speech is not changed by more than -30 dB from its first sample', () => {
    // A block whose first part still carries the echo is found as a whole; the part after the echo vanished must not get the
    // filter's estimate subtracted from the person's voice. Two phases of the 683/682/683-sample callbacks (a 48 kHz capture).
    const ref = speechLike(7, 11);
    const echo = drifting(ref, 80, 0.5, 0.6);
    // A word starts softly (here over 60 ms): the block that straddles the onset is still mostly echo, so it is found as a whole.
    const person = speechLike(1, 0, 0.5, independent(83)).map(
      (sample, index) => sample * Math.min(1, index / at(0.06)),
    );
    // 5.5 and 5.4833 s are the two onsets the review reproduced through the 48 kHz microphone with recorded speech (with this
    // synthetic voice 5.5 and 5.471 s are the ones that took the estimate out of it: 1.9 and 14.1 dB in the first 16 ms; 5.471 s
    // starts 16 samples before its block ends).
    for (const switchAt of [5.5, 5.4833, 5.471]) {
      const onset = at(switchAt);
      const mic = Float32Array.from(echo, (sample, index) => (index < onset ? sample : 0));
      mic.set(person.subarray(0, Math.min(person.length, mic.length - onset)), onset);
      const out = new Float32Array(mic.length);
      const canceller = createEchoCanceller();
      let made = 0;
      for (let from = 0, call = 0; from < mic.length; call += 1) {
        const size = Math.min([683, 682, 683][call % 3] as number, mic.length - from);
        const result = canceller.process(mic.subarray(from, from + size), ref.subarray(from, from + size)).out;
        out.set(result, made);
        made += result.length;
        from += size;
        // It is cancelling the drifting echo when the person starts (so the block that straddles the onset is a found one).
        if (from <= onset && onset - from < 683) expect(canceller.stats().warm).toBe(true);
      }
      const { worst, whole } = speechDamage(mic, out.subarray(0, made), onset, person.length);
      expect({ switchAt, worst, whole }).toEqual({ switchAt, worst: 30, whole: 30 });
    }
  });

  test('an echo buried in noise as loud as itself is never trusted: the microphone goes through bit for bit and no echo is claimed', () => {
    const ref = speechLike(10, 107);
    const noise = speechLike(10, 0, 0.15, independent(109));
    const mic = Float32Array.from(echoOf(ref, 30, 0.5), (sample, index) => sample + (noise[index] as number));
    // The delay is found (the two correlate), but taking the estimate out can never remove 6 dB, so it is dropped after 3 s.
    const { out, echoes } = run(mic, ref);
    expect(Array.from(out)).toEqual(Array.from(mic.subarray(0, out.length)));
    expect(echoes.every(echo => echo === 0)).toBe(true);
  });

  test('short replies before the search has heard enough: it waits, then finds the delay in a longer one', () => {
    const ref = new Float32Array(at(8));
    ref.set(speechLike(0.6, 113));
    ref.set(speechLike(6.4, 127), at(1.6));
    const mic = echoOf(ref, 30, 0.5);
    const { out, canceller } = run(mic, ref);
    expect(Math.abs(canceller.stats().delayMs - 30)).toBeLessThan(16);
    expect(erle(mic, out, 6, 8)).toBeGreaterThanOrEqual(15);
  });

  test('a warm filter whose delay starts to run away (10 ms a second, more than a clock difference: not followed) is let go and the delay searched afresh, never louder than the mic', () => {
    const ref = speechLike(16, 131);
    const mic = new Float32Array(ref.length);
    for (let index = 0; index < mic.length; index += 1) {
      const seconds = index / ECHO_RATE;
      const late = index - ((30 + 10 * Math.max(0, seconds - 5)) * ECHO_RATE) / 1000;
      const whole = Math.floor(late);
      if (whole >= 0)
        mic[index] =
          0.6 * ((ref[whole] as number) + (late - whole) * ((ref[whole + 1] as number) - (ref[whole] as number)));
    }
    const canceller = createEchoCanceller();
    let warmed = false;
    let searchedAfresh = false;
    for (let from = 0; from + 2048 <= mic.length; from += 2048) {
      const { out } = canceller.process(mic.subarray(from, from + 2048), ref.subarray(from, from + 2048));
      expect(rms(out)).toBeLessThanOrEqual(rms(mic, from - (2048 - out.length), from + 2048) * 1.0001 + 1e-9);
      if (canceller.stats().warm) warmed = true;
      // A delay running away at 10 ms a second is beyond what is followed: the estimate soon misses (nothing is filtered), and the
      // filter and its delay are forgotten (searched afresh), not merely untrusted.
      if (warmed && canceller.stats().delayMs === 0) searchedAfresh = true;
    }
    expect(warmed).toBe(true);
    expect(searchedAfresh).toBe(true);
  });

  test('a drift it follows, then the path moves 220 ms (past the tracker and the filter tail): the filter is let go, the delay searched afresh and found again, never louder than the mic', () => {
    const ref = speechLike(18, 131);
    // 80 ms drifting +0.5 ms a second, then from 8 s the same drift 220 ms later (a device switch): beyond the 128 ms the filter
    // reaches from where it reads, so it cannot re-learn it in place and must let it go (a move inside the tail is re-learned).
    const near = drifting(ref, 80, 0.5, 0.6);
    const far = drifting(ref, 300, 0.5, 0.6);
    const mic = Float32Array.from(near, (sample, index) => (index < at(8) ? sample : (far[index] as number)));
    const canceller = createEchoCanceller();
    let followed = false;
    let searchedAfresh = false;
    let foundAgain = false;
    for (let from = 0; from + 2048 <= mic.length; from += 2048) {
      const { out } = canceller.process(mic.subarray(from, from + 2048), ref.subarray(from, from + 2048));
      expect(rms(out)).toBeLessThanOrEqual(rms(mic, from - (2048 - out.length), from + 2048) * 1.0001 + 1e-9);
      const { warm, delayMs } = canceller.stats();
      const seconds = (from + 2048) / ECHO_RATE;
      // Trusted on the drifting path before the move, with the delay carried along by the drift (80 ms plus 0.5 ms a second).
      if (seconds < 8 && warm && Math.abs(delayMs - (80 + 0.5 * seconds)) < 1) followed = true;
      if (followed && seconds > 8 && delayMs === 0) searchedAfresh = true;
      if (searchedAfresh && warm && Math.abs(delayMs - (300 + 0.5 * seconds)) < 16) foundAgain = true;
    }
    expect({ followed, searchedAfresh, foundAgain }).toEqual({
      followed: true,
      searchedAfresh: true,
      foundAgain: true,
    });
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
    // Its delay found but never yet trusted (a reply's first half second), then the same: thrown away as diverged, not as lost.
    const early = createEchoCanceller();
    run(heard.subarray(0, at(0.5)), ref.subarray(0, at(0.5)), early, 256);
    expect(early.stats().delayMs).toBeGreaterThan(0);
    expect(early.stats().warm).toBe(false);
    const silent = run(new Float32Array(at(1)), ref.subarray(at(0.5), at(1.5)), early, 256);
    expect(silent.out.every(sample => sample === 0)).toBe(true);
    expect(early.stats().erleDb).toBe(0);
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
    expect(canceller.stats()).toEqual({ erleDb: 0, delayMs: 0, warm: false, seeds: 0 });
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

describe('echo canceller: what cannot be filtered goes out at once', () => {
  /** Calls of 683, 682 and 683 samples: a 2,048-sample callback at 48 kHz, resampled to 16 kHz. */
  const feed = (mic: Float32Array, ref: Float32Array, canceller = createEchoCanceller()) => {
    const sizes = [683, 682, 683];
    const outs: Float32Array[] = [];
    const lengths: number[] = [];
    for (let from = 0, call = 0; from < mic.length; call += 1) {
      const size = Math.min(sizes[call % 3] as number, mic.length - from);
      outs.push(canceller.process(mic.subarray(from, from + size), ref.subarray(from, from + size)).out);
      lengths.push(size);
      from += size;
    }
    const joined = new Float32Array(outs.reduce((sum, out) => sum + out.length, 0));
    let at = 0;
    for (const out of outs) {
      joined.set(out, at);
      at += out.length;
    }
    return { outs, lengths, joined };
  };

  test('a reply playing, no echo of it in the microphone: every call hands back all it was given, bit for bit, none twice', () => {
    const played = speechLike(4, 5);
    const mic = speechLike(4, 6, 0.2, independent(6));
    const { outs, lengths, joined } = feed(mic, played);
    // Not a 256-sample block behind: the encoder and barge-in get each sample in the callback it was captured in.
    expect(outs.map(out => out.length)).toEqual(lengths);
    expect(Array.from(joined)).toEqual(Array.from(mic));
  });

  test('with a real echo it filters, and what went out early is never sent again: one sample out per sample in, in order', () => {
    const played = speechLike(6, 7);
    const mic = echoOf(played, 30, 0.5);
    const canceller = createEchoCanceller();
    const { joined } = feed(mic, played, canceller);
    // Everything but the part of a block still held came out, exactly once.
    expect(joined.length).toBeGreaterThan(mic.length - 256);
    expect(joined.length).toBeLessThanOrEqual(mic.length);
    // And it did filter: the end is well under the microphone.
    expect(rms(joined, at(5), joined.length)).toBeLessThan(0.5 * rms(mic, at(5), joined.length));
  });
});

describe('echo canceller: locks on at a reply’s start and keeps it across a pause (c60)', () => {
  /** Feeds `size`-sample calls and says, per call, when it ended (seconds) and the delay known then. */
  const trace = (mic: Float32Array, ref: Float32Array, canceller = createEchoCanceller(), size = 2048) => {
    const calls: { end: number; delayMs: number; out: Float32Array }[] = [];
    for (let from = 0; from + size <= mic.length; from += size) {
      const result = canceller.process(mic.subarray(from, from + size), ref.subarray(from, from + size));
      calls.push({
        end: (from + size) / ECHO_RATE,
        delayMs: canceller.stats().delayMs,
        out: result.out,
      });
    }
    return calls;
  };

  test('primed from the first played sample: a clean speaker echo’s delay is known within 0.45 s of the reply’s sound', () => {
    const ref = speechLike(3, 21);
    const mic = echoOf(ref, 60, 0.6);
    const calls = trace(mic, ref);
    const known = calls.find(call => call.delayMs > 0);
    expect(known?.end).toBeLessThanOrEqual(0.45);
    expect(Math.abs((known?.delayMs ?? 0) - 60)).toBeLessThan(16);
  });

  test('a pause is not idle: the microphone goes through bit for bit, and the search goes on from what it had heard', () => {
    const ref = speechLike(2, 31);
    const mic = echoOf(ref, 60, 0.6);
    const canceller = createEchoCanceller();
    const BLOCK = 256;
    // 192 ms of the reply (short of the first search), then a 1.5 s pause, then the reply goes on from where it stopped.
    for (let from = 0; from < 12 * BLOCK; from += BLOCK)
      canceller.process(mic.subarray(from, from + BLOCK), ref.subarray(from, from + BLOCK));
    const room = speechLike(1.5, 37, 0.01, independent(37));
    for (let from = 0; from + BLOCK <= room.length; from += BLOCK) {
      const heard = room.subarray(from, from + BLOCK);
      const result = canceller.process(heard, new Float32Array(BLOCK), true);
      expect(Array.from(result.out)).toEqual(Array.from(heard));
      expect(result.echo).toBe(0);
    }
    let after = 0;
    for (let from = 12 * BLOCK; canceller.stats().delayMs === 0 && from < mic.length; from += BLOCK) {
      canceller.process(mic.subarray(from, from + BLOCK), ref.subarray(from, from + BLOCK));
      after += BLOCK / ECHO_RATE;
    }
    // What was heard before the pause still counts: found 64 ms of sound later plus the search, not after 256 ms more.
    expect(after).toBeLessThanOrEqual(0.15);
    expect(Math.abs(canceller.stats().delayMs - 60)).toBeLessThan(16);
  });
});

describe('echo canceller: starts from the found delay, not an empty filter (c60 seed)', () => {
  /** 16 ms calls: when the delay was first known, when the first block was filtered (echo claimed), and what came out. */
  const blocks = (mic: Float32Array, ref: Float32Array) => {
    const canceller = createEchoCanceller();
    const out = new Float32Array(mic.length);
    let made = 0;
    let known: number | undefined;
    let trusted: number | undefined;
    for (let from = 0; from + 256 <= mic.length; from += 256) {
      const result = canceller.process(mic.subarray(from, from + 256), ref.subarray(from, from + 256));
      out.set(result.out, made);
      made += result.out.length;
      const end = (from + 256) / ECHO_RATE;
      if (known === undefined && canceller.stats().delayMs > 0) known = end;
      if (trusted === undefined && result.echo > 0) trusted = end;
    }
    return { out: out.subarray(0, made), known: known ?? Number.NaN, trusted: trusted ?? Number.NaN };
  };

  for (const delayMs of [20, 60, 260]) {
    test(`a clean echo ${delayMs} ms late is trusted within 0.2 s of its delay being found, and cancelled 20 dB from then on`, () => {
      const ref = speechLike(3, 41);
      const mic = echoOf(ref, delayMs, 0.6);
      const { out, known, trusted } = blocks(mic, ref);
      expect(trusted - known).toBeLessThanOrEqual(0.2);
      expect(erle(mic, out, trusted, 3)).toBeGreaterThanOrEqual(20);
    });
  }

  test('the next reply, its delay moved a few ms (the clocks re-anchored), is searched and seeded afresh: trusted within 0.7 s of its start', () => {
    const first = speechLike(3, 51);
    const second = speechLike(3, 53);
    // A reply, a second of nothing (the canceller goes idle), then the next reply 5 ms later than the first.
    const ref = new Float32Array(at(7));
    ref.set(first, 0);
    ref.set(second, at(4));
    const mic = new Float32Array(ref.length);
    mic.set(echoOf(first, 60, 0.6), 0);
    mic.set(echoOf(second, 65, 0.6), at(4));
    const { out } = blocks(mic, ref);
    const canceller = createEchoCanceller();
    let trusted: number | undefined;
    for (let from = 0; from + 256 <= mic.length; from += 256) {
      const result = canceller.process(mic.subarray(from, from + 256), ref.subarray(from, from + 256));
      if (from >= at(4) && trusted === undefined && result.echo > 0) trusted = (from + 256) / ECHO_RATE - 4;
    }
    expect(trusted ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(0.7);
    expect(erle(mic, out, 4 + (trusted ?? 0), 7)).toBeGreaterThanOrEqual(20);
  });

  test('a person 12 dB under the echo from the first sample: a filtered block claims only the echo left in it, never the part taken out', () => {
    // Review 3427 r1: the claim was the whole echo found (its ERLE starts at 1), so barge-in's bar (twice it) hid the person.
    const ref = speechLike(3, 61, 0.9);
    const echo = echoOf(ref, 30, 0.65);
    const voice = speechLike(3, 0, 0.3, independent(67));
    // Quiet enough that blocks with them in it are still found and filtered.
    const scale = rms(echo) / rms(voice) / 4;
    const person = Float32Array.from(voice, sample => sample * scale);
    const { echoes } = run(
      Float32Array.from(echo, (sample, index) => sample + (person[index] as number)),
      ref,
    );
    const claimed = echoes.filter(echo => echo > 0);
    expect(claimed.length).toBeGreaterThan(0);
    // The person clears twice the claim with room to spare.
    expect(Math.max(...claimed)).toBeLessThanOrEqual(rms(person) / 4);
  });

  test('a re-seed earns trust afresh: no block is filtered until the new taps are found in 4 blocks of their own', () => {
    // Review 3427 r1: the found streak of the old taps carried over, so new taps filtered after 2 blocks of their own evidence.
    // A person in 240 ms bursts every 960 ms keeps revoking trust, so the delay is searched again and the filter re-seeded.
    for (const seed of [1, 2, 3]) {
      const ref = speechLike(6, seed);
      const person = speechLike(6, 0, 0.3, independent(seed * 7 + 1));
      const mic = Float32Array.from(
        ref,
        (_, index) =>
          0.65 * (ref[index - 480] ?? 0) +
          (index >= 1920 && (index - 1920) % 15_360 < 3840 ? (person[index] as number) : 0),
      );
      const canceller = createEchoCanceller();
      let seeds = 0;
      let sinceSeed = Number.POSITIVE_INFINITY;
      let early = 0;
      for (let from = 0; from + 256 <= mic.length; from += 256) {
        const result = canceller.process(mic.subarray(from, from + 256), ref.subarray(from, from + 256));
        const now = canceller.stats().seeds;
        sinceSeed = now === seeds ? sinceSeed + 1 : 0;
        seeds = now;
        // The seed's own block is judged with the new taps: the 4th found block in a row is 3 blocks after it.
        if (result.echo > 0 && sinceSeed < 3) early += 1;
      }
      expect(seeds).toBeGreaterThan(1);
      expect(early).toBe(0);
    }
  });

  test('a person talking through the search: what the seed learned of them never takes them out', () => {
    // The echo and a louder person from the start; the person goes on alone after the echo path vanishes at 1 s.
    const ref = speechLike(3, 43);
    const person = speechLike(3, 0, 0.3, independent(47));
    const echo = echoOf(ref, 60, 0.3);
    const mic = Float32Array.from(person, (sample, index) => sample + (index < at(1) ? (echo[index] as number) : 0));
    const { out } = blocks(mic, ref);
    // Speech band of the damage against what the microphone heard of the person, after the path vanished.
    const heard = band(mic.subarray(at(1), out.length));
    const damage = band(
      Float32Array.from(
        { length: out.length - at(1) },
        (_, index) => (out[at(1) + index] as number) - (mic[at(1) + index] as number),
      ),
    );
    if (rms(damage) > 0) expect(db(rms(heard) / rms(damage))).toBeGreaterThanOrEqual(30);
    // And over the double talk, the person is handed on no worse than the microphone heard them.
    let signal = 0;
    let damaged = 0;
    let noise = 0;
    for (let index = 0; index < at(1); index += 1) {
      signal += (person[index] as number) ** 2;
      damaged += ((out[index] as number) - (person[index] as number)) ** 2;
      noise += ((mic[index] as number) - (person[index] as number)) ** 2;
    }
    expect(10 * Math.log10(signal / damaged)).toBeGreaterThanOrEqual(10 * Math.log10(signal / noise) - 0.01);
  });
});

describe('echo canceller: follows a delay that steps (c60: the MediaStream hop to <audio>)', () => {
  /**
   * What is heard goes context → MediaStream → `<audio>`, and that hop moves the delay in 10 ms steps (one stream chunk) during
   * a reply, and by 30–45 ms when the read point re-anchors after a resume. The filter that held the path before a step is still
   * the room's path: it must be filtering again (more than 6 dB out of every 16 ms block) within 0.5 s of the step.
   */
  test('a 10 ms step mid-reply, then a 35 ms step after a resume: every block filtered by more than 6 dB from 0.5 s after each step', () => {
    const ref = speechLike(10, 71);
    // 60 ms, then 70 ms from 3 s (one chunk later), paused from 6 s to 7 s, then 105 ms (re-anchored 35 ms later).
    const delayAt = (index: number): number => (index < at(3) ? 60 : index < at(7) ? 70 : 105);
    const mic = new Float32Array(ref.length);
    for (let index = 0; index < mic.length; index += 1) {
      const delay = at(delayAt(index) / 1000);
      if (index >= delay) mic[index] = 0.6 * (ref[index - delay] as number);
    }
    ref.fill(0, at(6), at(7));
    mic.fill(0, at(6), at(7));
    const canceller = createEchoCanceller();
    /** Per 16 ms block: dB of what came out against what the microphone heard. */
    const taken: number[] = [];
    for (let from = 0; from + 256 <= mic.length; from += 256) {
      const suspended = from >= at(6) && from < at(7);
      const out = canceller.process(mic.subarray(from, from + 256), ref.subarray(from, from + 256), suspended).out;
      taken.push(db(rms(out) / rms(mic, from, from + 256)));
    }
    const blockAt = (seconds: number): number => Math.round(at(seconds) / 256);
    const unfiltered = (from: number, to: number): number =>
      taken.slice(blockAt(from), blockAt(to)).filter(value => !(value < -6)).length;
    expect(unfiltered(1, 3)).toBeLessThanOrEqual(1);
    expect(unfiltered(3.5, 6)).toBe(0);
    expect(unfiltered(7.5, 10)).toBe(0);
  });
});

/**
 * Review 3445 r1: a path that never moves, and the person talking over the reply. A follow measured while they talked jumped to
 * a delay of their making and was late to filter again. The blocks asked for are what the canceller without follows does.
 */
describe('echo canceller: a follow on a steady path, the person talking over the reply', () => {
  /** A voiced sound: a fundamental and its harmonics (`second` and `third` set its colour). */
  const voiced = (index: number, pitch: number, second: number, third: number): number => {
    const angle = (2 * Math.PI * pitch * index) / ECHO_RATE;
    return (
      0.16 *
      (Math.sin(angle) +
        second * Math.sin(2 * angle + 0.1) +
        third * Math.sin(3 * angle + 0.4) +
        0.18 * Math.sin(6 * angle - 0.2) +
        0.14 * Math.sin(11 * angle + 0.2))
    );
  };
  const swell = (index: number): number => 0.7 + 0.3 * Math.sin(index * 0.001_45);
  /** The block the other sound starts at: the filter has long been trusted. */
  const ONSET = 135;

  /** Per 16 ms block: the dB taken out of the microphone, and the delay believed. */
  function listen(ref: Float32Array, heard: (at: number, block: number) => number) {
    const canceller = createEchoCanceller();
    const taken: number[] = [];
    const delays: number[] = [];
    for (let block = 0; block < 240; block += 1) {
      const from = block * 256;
      const mic = Float32Array.from({ length: 256 }, (_, index) => heard(from + index, block));
      const { out } = canceller.process(mic, ref.subarray(from, from + 256));
      taken.push(db(rms(mic) / rms(out)));
      delays.push(canceller.stats().delayMs);
    }
    return { taken, delays };
  }
  /** The first block from `from` on with more than 6 dB taken out. */
  const filteredAgain = (taken: number[], from: number): number =>
    taken.findIndex((value, block) => block >= from && value > 6);
  /** How far the believed delay ever strayed from `delayMs`, once it was long known. */
  const strayed = (delays: number[], delayMs: number): number =>
    Math.max(...delays.slice(100).map(value => Math.abs(value - delayMs)));

  /** A reply of noise with one voiced stretch, `delay` samples late, the person's voice of nearly its pitch over that stretch. */
  function doubleTalk(delay: number, talk: number, phase: number, level = 0.65, pitch = 124.5) {
    let state = 42;
    const random = (): number => {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      return state / 2 ** 31;
    };
    const stop = ONSET + talk;
    let low = 0;
    let high = 0;
    const ref = Float32Array.from({ length: 240 * 256 }, (_, index) => {
      low = 0.91 * low + 0.09 * random();
      high = 0.45 * high + 0.55 * random();
      if (index >= ONSET * 256 - delay && index < stop * 256 - delay)
        return voiced(index, 124, 0.52, 0.33) * swell(index);
      return 0.25 * (low + high) * swell(index);
    });
    const { taken, delays } = listen(ref, (index, block) => {
      const person =
        block >= ONSET && block < stop
          ? level * voiced(index + (phase * ECHO_RATE) / (2 * Math.PI * 124), pitch, 0.33, 0.58) * swell(4100 - index)
          : 0;
      return 0.6 * (ref[index - delay] ?? 0) + person;
    });
    const delayMs = (delay / ECHO_RATE) * 1000;
    return {
      again: filteredAgain(taken, stop),
      strayed: strayed(delays, delayMs),
      // A delay of 0 is "none believed" (the path was thrown away), not a jump: only a delay believed and wrong counts.
      jumped: Math.max(
        ...delays
          .slice(100)
          .filter(value => value > 0)
          .map(value => Math.abs(value - delayMs)),
      ),
    };
  }

  test('60 ms: a jump measured while they talked is not made on audio that no longer agrees', () => {
    // It jumped to 51.85 ms (a pitch period short) after they stopped, and filtered again 18 blocks (288 ms) late.
    const result = doubleTalk(960, 13, 4.1);
    expect(result.strayed).toBeLessThan(1);
    expect(result.again).toBeLessThanOrEqual(160);
  });

  test('20 ms: no jump to a delay under zero, and filtering again as soon as without follows', () => {
    // It took -4.23 ms and filtered again 22 blocks (352 ms) late.
    const result = doubleTalk(320, 13, 5.5);
    expect(result.strayed).toBeLessThan(1);
    expect(result.again).toBeLessThanOrEqual(156);
  });

  test('20 ms, 28 blocks of talk (review r2): no jump while they talk over an echo that has not moved, and filtering again as soon as without follows', () => {
    // It jumped to 4.02 ms during the overlap and filtered again 384 ms after they stopped (272 ms without follows): the delay
    // believed was still in what was heard (the echo had not moved), and what the follow found was their voice.
    const result = doubleTalk(320, 28, 4.1, 0.5, 124.2);
    expect(result.jumped).toBeLessThan(1);
    expect(result.again).toBeLessThanOrEqual(ONSET + 28 + 17);
  });

  test('20 ms, 40 blocks of talk (review r3a): a search that moves the read point far clears the filter as it did before, and filtering is back as soon as without follows', () => {
    // The search finds a far delay while they talk over the reply. A filter kept across that move was discarded again three
    // blocks later: 832 ms to filter again, 512 ms without follows.
    const result = doubleTalk(320, 40, 4.1, 0.65, 124.2);
    expect(result.again).toBeLessThanOrEqual(ONSET + 40 + 32);
  });

  test('20 ms, 40 blocks of talk (review r3b): the same, another phase and pitch', () => {
    // 848 ms to filter again, 528 ms without follows.
    const result = doubleTalk(320, 40, 5.5, 0.65, 124.5);
    expect(result.again).toBeLessThanOrEqual(ONSET + 40 + 33);
  });

  test('a follow still being scored when trust comes back is dropped', () => {
    const result = doubleTalk(320, 24, 4);
    expect(result.strayed).toBeLessThan(1);
    expect(result.again).toBeLessThanOrEqual(170);
  });

  test('a sound that sat elsewhere for 288 ms and was gone 32 ms before the jump is not jumped to', () => {
    // Most of what was heard since the snapshot still agrees with the jump: only the newest of it says the sound has moved on.
    const ref = speechLike((240 * 256) / ECHO_RATE, 5);
    const { taken, delays } = listen(ref, (index, block) => {
      const delay = block >= ONSET && block < ONSET + 18 ? 1280 : 960;
      return 0.6 * (ref[index - delay] ?? 0);
    });
    expect(strayed(delays, 60)).toBeLessThan(1);
    expect(filteredAgain(taken, ONSET + 18)).toBeLessThanOrEqual(170);
  });

  test('a sound that repeats every 64 ms steps 30 ms: the follow never takes a repeat from before it was played', () => {
    // 20 ms to 50 ms, someone talking for 14 blocks from the step. A delay of -14 ms matches the repeat exactly as well, and
    // the samples it would need are not yet written.
    let state = 7;
    let other = 99;
    const next = (value: number): number => {
      let mixed = value ^ (value << 13);
      mixed ^= mixed >>> 17;
      return mixed ^ (mixed << 5);
    };
    const loop = Float32Array.from({ length: 1024 }, () => {
      state = next(state);
      return (0.3 * state) / 2 ** 31;
    });
    const ref = Float32Array.from({ length: 240 * 256 }, (_, index) => loop[index % 1024] as number);
    const { delays } = listen(ref, (index, block) => {
      other = next(other);
      const person = block >= ONSET && block < ONSET + 14 ? (0.3 * other) / 2 ** 31 : 0;
      return 0.6 * (ref[index - (block < ONSET ? 320 : 800)] ?? 0) + person;
    });
    expect(Math.min(...delays)).toBeGreaterThanOrEqual(0);
    expect(delays.at(-1) ?? 0).toBeCloseTo(50, 0);
  });
});
