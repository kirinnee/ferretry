/**
 * Signal helpers for the speaker-lock gate: pure functions over 16 kHz mono `Float32Array`s (no clock, no disk). Levels are
 * "active-speech RMS" in dBFS: the RMS over the 20 ms windows that carry speech, so a clip's pauses do not make it look quiet.
 */

export const RATE = 16_000;
const WINDOW = 320;
/** A 20 ms window counts as speech above this share of the clip's loudest window RMS (about -34 dB below it). */
const ACTIVE_BELOW_PEAK_DB = 34;

export const dbToGain = (db: number): number => 10 ** (db / 20);
const gainToDb = (gain: number): number => 20 * Math.log10(Math.max(gain, 1e-12));

/** A seedable generator (mulberry32): every scenario is reproducible from its seed. */
export function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A standard-normal sample from two uniforms. */
const gaussian = (random: () => number): number =>
  Math.sqrt(-2 * Math.log(Math.max(random(), 1e-12))) * Math.cos(2 * Math.PI * random());

/** The RMS of each 20 ms window. */
export function windowRms(samples: Float32Array): number[] {
  const out: number[] = [];
  for (let at = 0; at + WINDOW <= samples.length; at += WINDOW) {
    let energy = 0;
    for (let index = at; index < at + WINDOW; index += 1) energy += (samples[index] as number) ** 2;
    out.push(Math.sqrt(energy / WINDOW));
  }
  return out;
}

/** The active-speech level of `samples` in dBFS (`-Infinity` for silence). */
export function activeDb(samples: Float32Array): number {
  const windows = windowRms(samples);
  const peak = Math.max(0, ...windows);
  if (peak === 0) return -Infinity;
  const floor = peak * dbToGain(-ACTIVE_BELOW_PEAK_DB);
  let energy = 0;
  let count = 0;
  for (const rms of windows)
    if (rms >= floor) {
      energy += rms * rms;
      count += 1;
    }
  return gainToDb(Math.sqrt(energy / count));
}

/** `samples` scaled so their active-speech level is `db`. */
export function atLevel(samples: Float32Array, db: number): Float32Array {
  const now = activeDb(samples);
  if (!Number.isFinite(now)) return samples.slice();
  const gain = dbToGain(db - now);
  return Float32Array.from(samples, sample => sample * gain);
}

/** Adds `part` into `track` starting at sample `at` (the track is not grown: what falls past its end is dropped). */
export function addInto(track: Float32Array, part: Float32Array, at: number): void {
  const start = Math.max(0, at);
  const end = Math.min(track.length, at + part.length);
  for (let index = start; index < end; index += 1)
    track[index] = (track[index] as number) + (part[index - at] as number);
}

/** The clips back to back, `gapSeconds` apart (a gap before each but the first). */
export function concat(parts: readonly Float32Array[], gapSeconds: (index: number) => number): Float32Array {
  let length = 0;
  parts.forEach((part, index) => {
    length += part.length + (index === 0 ? 0 : Math.round(gapSeconds(index) * RATE));
  });
  const out = new Float32Array(length);
  let at = 0;
  parts.forEach((part, index) => {
    if (index > 0) at += Math.round(gapSeconds(index) * RATE);
    out.set(part, at);
    at += part.length;
  });
  return out;
}

/** The largest absolute sample. */
export function peak(samples: Float32Array): number {
  let top = 0;
  for (const sample of samples) top = Math.max(top, Math.abs(sample));
  return top;
}

/** Scales the whole track down if it would clip (never up): a mix must stay inside [-1, 1] after the room. */
export function guardClip(samples: Float32Array, ceiling = 0.98): Float32Array {
  const top = peak(samples);
  if (top <= ceiling) return samples;
  const gain = ceiling / top;
  return Float32Array.from(samples, sample => sample * gain);
}

// ---- convolution (a room's impulse response), by FFT overlap-add ------------------------------------------------------

/** In-place iterative radix-2 FFT of `re`/`im` (length a power of two); `inverse` also divides by n. */
function fft(re: Float64Array, im: Float64Array, inverse: boolean): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j] as number, re[i] as number];
      [im[i], im[j]] = [im[j] as number, im[i] as number];
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const angle = ((inverse ? 2 : -2) * Math.PI) / size;
    const wr = Math.cos(angle);
    const wi = Math.sin(angle);
    for (let start = 0; start < n; start += size) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < size / 2; k += 1) {
        const a = start + k;
        const b = a + size / 2;
        const tr = (re[b] as number) * cr - (im[b] as number) * ci;
        const ti = (re[b] as number) * ci + (im[b] as number) * cr;
        re[b] = (re[a] as number) - tr;
        im[b] = (im[a] as number) - ti;
        re[a] = (re[a] as number) + tr;
        im[a] = (im[a] as number) + ti;
        const next = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = next;
      }
    }
  }
  if (inverse)
    for (let i = 0; i < n; i += 1) {
      re[i] = (re[i] as number) / n;
      im[i] = (im[i] as number) / n;
    }
}

/** `signal` convolved with `impulse`, truncated to the signal's length (a room adds a tail; the call's own track has none to spare). */
export function convolve(signal: Float32Array, impulse: Float32Array): Float32Array {
  let size = 1;
  while (size < impulse.length * 2) size <<= 1;
  const block = size - impulse.length + 1;
  const hr = new Float64Array(size);
  const hi = new Float64Array(size);
  hr.set(impulse);
  fft(hr, hi, false);
  const out = new Float32Array(signal.length);
  const xr = new Float64Array(size);
  const xi = new Float64Array(size);
  for (let start = 0; start < signal.length; start += block) {
    xr.fill(0);
    xi.fill(0);
    const end = Math.min(signal.length, start + block);
    for (let index = start; index < end; index += 1) xr[index - start] = signal[index] as number;
    fft(xr, xi, false);
    for (let k = 0; k < size; k += 1) {
      const re = (xr[k] as number) * (hr[k] as number) - (xi[k] as number) * (hi[k] as number);
      const im = (xr[k] as number) * (hi[k] as number) + (xi[k] as number) * (hr[k] as number);
      xr[k] = re;
      xi[k] = im;
    }
    fft(xr, xi, true);
    const limit = Math.min(size, signal.length - start);
    for (let index = 0; index < limit; index += 1)
      out[start + index] = (out[start + index] as number) + (xr[index] as number);
  }
  return out;
}

// ---- rooms ----------------------------------------------------------------------------------------------------------

/**
 * A synthetic room impulse response: the direct sound, then an exponentially decaying noise tail (`rt60` seconds to -60 dB) whose
 * energy is `reverbDb` relative to the direct sound. Deterministic from `seed`. Nothing here claims to be a measured room: it is
 * the cheapest honest stand-in for "a voice some metres from the microphone in a living room".
 */
export function roomImpulse(options: { rt60: number; reverbDb: number; delayMs?: number; seed: number }): Float32Array {
  const random = rng(options.seed);
  const delay = Math.round(((options.delayMs ?? 0) / 1000) * RATE);
  const tail = Math.round(options.rt60 * RATE);
  const impulse = new Float32Array(delay + tail + 1);
  impulse[delay] = 1;
  let energy = 0;
  const shape = new Float64Array(tail);
  for (let index = 0; index < tail; index += 1) {
    const decay = 10 ** ((-60 * (index / RATE)) / options.rt60 / 20);
    shape[index] = gaussian(random) * decay;
    energy += (shape[index] as number) ** 2;
  }
  const scale = energy === 0 ? 0 : Math.sqrt(dbToGain(options.reverbDb) ** 2 / energy);
  for (let index = 0; index < tail; index += 1) impulse[delay + index + 1] = (shape[index] as number) * scale;
  return impulse;
}

/** One-pole high-pass then low-pass: a small speaker's band (a TV or a laptop does not reproduce the lows or the highs). */
export function bandLimit(samples: Float32Array, lowHz: number, highHz: number): Float32Array {
  const dt = 1 / RATE;
  const hp = 1 / (1 + 2 * Math.PI * lowHz * dt);
  const lp = (2 * Math.PI * highHz * dt) / (1 + 2 * Math.PI * highHz * dt);
  const out = new Float32Array(samples.length);
  let hpPrevIn = 0;
  let hpPrevOut = 0;
  let lpPrev = 0;
  for (let index = 0; index < samples.length; index += 1) {
    const x = samples[index] as number;
    const high = hp * (hpPrevOut + x - hpPrevIn);
    hpPrevIn = x;
    hpPrevOut = high;
    lpPrev += lp * (high - lpPrev);
    out[index] = lpPrev;
  }
  return out;
}

/** Low-passed (pinkish) noise at `db` dBFS RMS, as the room's own hiss and hum. */
export function roomNoise(length: number, db: number, seed: number): Float32Array {
  const random = rng(seed);
  const out = new Float32Array(length);
  let state = 0;
  for (let index = 0; index < length; index += 1) {
    state = 0.97 * state + gaussian(random);
    out[index] = state;
  }
  return atLevelRms(out, db);
}

/** `samples` scaled so their plain RMS over the whole clip is `db` (noise has no pauses to ignore). */
function atLevelRms(samples: Float32Array, db: number): Float32Array {
  let energy = 0;
  for (const sample of samples) energy += sample * sample;
  const now = Math.sqrt(energy / Math.max(1, samples.length));
  if (now === 0) return samples.slice();
  const gain = dbToGain(db) / now;
  return Float32Array.from(samples, sample => sample * gain);
}

/**
 * A music bed: three detuned pad chords walking through a four-chord loop, with a slow amplitude wobble. A stand-in for what
 * plays under a podcast or a show, at `db` dBFS RMS. It is not music; it is a steady harmonic sound with no speech in it.
 */
export function musicBed(length: number, db: number, seed: number): Float32Array {
  const random = rng(seed);
  const chords = [
    [220, 277.18, 329.63],
    [196, 246.94, 293.66],
    [174.61, 220, 261.63],
    [196, 246.94, 329.63],
  ];
  const out = new Float32Array(length);
  const chordSamples = Math.round(4 * RATE);
  const phases = chords.map(chord => chord.map(() => random() * 2 * Math.PI));
  for (let index = 0; index < length; index += 1) {
    const chord = Math.floor(index / chordSamples) % chords.length;
    const time = index / RATE;
    let sum = 0;
    (chords[chord] as number[]).forEach((hz, voice) => {
      const phase = (phases[chord] as number[])[voice] as number;
      sum += Math.sin(2 * Math.PI * hz * time + phase) + 0.4 * Math.sin(2 * Math.PI * 2 * hz * time + phase);
    });
    out[index] = sum * (0.8 + 0.2 * Math.sin(2 * Math.PI * 0.35 * time));
  }
  return atLevelRms(out, db);
}
