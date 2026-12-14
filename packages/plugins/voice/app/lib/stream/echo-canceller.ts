/**
 * THE PAGE'S OWN ECHO CANCELLER (voice echo plan, PR A). Pure DSP, 16 kHz mono, no browser types: it is handed what the microphone
 * heard and what the page played (already on the microphone's clock, `echo-reference.ts`) and hands back the microphone less the
 * played sound, plus how loud the echo it could not take out is expected to be.
 *
 * WHY HERE AND NOT THE BROWSER'S. The browser's own cancellation may or may not hear this page's `<audio>` output as its
 * reference, and on a laptop it is weak. The page holds the exact samples it played, so one cancel here cleans BOTH the barge-in
 * detector and the audio the machine's voice-activity detector and transcriber hear. The browser's stays on and ours runs on top.
 *
 * HOW. A partitioned-block frequency-domain NLMS (MDF): blocks of {@link BLOCK} samples (16 ms), FFT {@link FRAME}, {@link PARTITIONS}
 * partitions, so a tail of 128 ms. Its step is `mu * min(1, echo / residual) ^ 0.5`, frozen while the output is louder than the
 * microphone (it diverged), while the reference is silent, and while the filter has seen no reference. A coarse delay estimator
 * (4x decimated normalised cross-correlation, 0–500 ms) finds what the clocks missed and the reference is read at `lag - 32 ms`, so
 * the filter reaches 32 ms before the peak and 96 ms after it. A per-bin residual echo suppressor (Wiener-like, 30 dB floor) takes
 * out part of what the filter leaves; a bin where the person speaks is left alone, so a person talking over the reply survives.
 *
 * DRIFT. Two clocks (the speaker's and the microphone's) never agree exactly, so the delay creeps: 0.1 ms a second is 100 ppm, and a
 * delay that creeps is a path the filter cannot hold (a fixed delay cancels 33 dB and more, 0.1 ms/s only 13). Twice a second of
 * reference sound the delay is measured again at full rate (±24 samples around where it is believed to be, a parabola through the
 * peak for the fraction); the slope over the last few seconds is the drift, the delay is carried along by it, and the reference is
 * read a fraction of a sample back through a windowed sinc so the filter sees a fixed delay again. What the measurement says the delay
 * is, beyond noise, is slewed in over the next half second, never jumped. A fixed delay is left alone (the dead band).
 *
 * WHAT IT TELLS BARGE-IN: `echo`, the expected RMS of the echo still in `out`. It is `Infinity` while the reference sounds and the
 * filter is not yet WARM (two seconds of reference sound and an ERLE of 10 dB), so sound alone never pauses a reply on a filter that
 * has not converged, and `0` when nothing was played (then `out` is the microphone, bit for bit). No block of `out` is ever louder
 * than the same block of the microphone: a filter that has diverged hands the microphone through until it is thrown away. It re-warms
 * by itself when the echo path changes (the delay jumps more than 16 ms, the filter diverges, or the live ERLE stays under 3 dB).
 *
 * Everything is allocated once; a call allocates only its result.
 */

/** Both signals are 16 kHz: the stream's rate, and what the page schedules. */
export const ECHO_RATE = 16_000;
/** Samples per adaptation block (16 ms). */
const BLOCK = 256;
const FRAME = 2 * BLOCK;
/** Bins 0..BLOCK of a real frame. */
const BINS = BLOCK + 1;
/** 8 × 16 ms = a 128 ms tail. */
const PARTITIONS = 8;
const MU = 0.8;
/** The reference is read this far before the estimated delay's peak. */
const PRE_ROLL = Math.round(0.032 * ECHO_RATE);
/** A delay that moves more than this resets the filter. */
const LAG_RESET = Math.round(0.016 * ECHO_RATE);
const DECIMATION = 4;
const MAX_LAG = Math.round(0.5 * ECHO_RATE);
/** Decimated window the delay is measured on: 1.5 s. */
const WINDOW = 6_000;
const FIRST_ESTIMATE_BLOCKS = Math.ceil(ECHO_RATE / BLOCK); // 1 s of reference sound
const RECHECK_BLOCKS = Math.ceil((5 * ECHO_RATE) / BLOCK); // every 5 s of reference sound
const WARM_BLOCKS = Math.ceil((2 * ECHO_RATE) / BLOCK);
const WARM_ERLE = 10;
const REWARM_ERLE = 3;
const ERLE_ALPHA = 0.05;
const ERLE_MIN = 1;
const ERLE_MAX = 1_000;
/** Mean power under which a block of reference is silent (no step), and under which the filter's whole history is nothing. */
const STEP_POWER = 1e-7;
const SOUND_POWER = 1e-6;
const SILENT_POWER = 1e-10;
/** Suppressor: never more than 30 dB, over-estimating the leftover so a near-miss is removed rather than kept. */
const GAIN_FLOOR = 10 ** (-30 / 20);
const OVER = 2;
/** Blocks (0.5 s) of a filter that makes things worse before it is thrown away. */
const DIVERGED_BLOCKS = 32;

// ---- Drift: two clocks that disagree move the delay slowly, and a moving delay is a path the filter cannot hold --------------
/** The reference is never read closer than this to now (the resampler looks 8 samples ahead). */
const MIN_SHIFT = 12;
/** The delay is measured at full rate over this many samples (0.77 s), within `FINE_SPAN` samples of where it is believed to be. */
const FINE_WINDOW = 12_288;
const FINE_SPAN = 24;
const FINE_BLOCKS = Math.ceil((0.5 * ECHO_RATE) / BLOCK); // a measurement per half second of reference sound
const FINE_SCORE = 0.2;
/** A measurement closer than this (samples) to the believed delay is noise: the path is left alone, so a fixed delay stays exact. */
const DEADBAND = 0.15;
/** How much of the error is taken out in one interval. */
const SLEW_GAIN = 0.5;
/** A measurement further than this (3 ms) is the coarse estimator's to judge, not the tracker's. */
const FINE_REACH = 48;
/** Measurements kept for the slope (6 s of them), and how far apart (2 s) they must reach before a slope is believed. */
const POINTS = 12;
const SLOPE_SPAN = 2 * ECHO_RATE;
/** No two real clocks differ by more than 1 %: a steeper slope is a mistake. */
const MAX_DRIFT = 0.01;
/** The reference is read at a fraction of a sample through a 16-tap windowed sinc, tabulated at 256 phases. */
const PHASES = 256;
const TAPS = 16;
const SINC = new Float32Array((PHASES + 1) * TAPS);
for (let phase = 0; phase <= PHASES; phase += 1) {
  let total = 0;
  for (let tap = 0; tap < TAPS; tap += 1) {
    const u = tap - (TAPS / 2 - 1) - phase / PHASES;
    const sinc = Math.abs(u) < 1e-9 ? 1 : Math.sin(Math.PI * u) / (Math.PI * u);
    const weight = sinc * (0.5 + 0.5 * Math.cos((Math.PI * u) / (TAPS / 2)));
    SINC[phase * TAPS + tap] = weight;
    total += weight;
  }
  for (let tap = 0; tap < TAPS; tap += 1) SINC[phase * TAPS + tap] = (SINC[phase * TAPS + tap] as number) / total;
}

// ---- FFT (radix-2, in place, Float32 storage) -------------------------------------------------------------------------------
const COS = new Float32Array(FRAME / 2);
const SIN = new Float32Array(FRAME / 2);
const REVERSE = new Uint16Array(FRAME);
for (let index = 0; index < FRAME / 2; index += 1) {
  COS[index] = Math.cos((2 * Math.PI * index) / FRAME);
  SIN[index] = Math.sin((2 * Math.PI * index) / FRAME);
}
for (let index = 0; index < FRAME; index += 1) {
  let reversed = 0;
  for (let bit = 0; bit < 9; bit += 1) reversed |= ((index >> bit) & 1) << (8 - bit);
  REVERSE[index] = reversed;
}

function fft(re: Float32Array, im: Float32Array, inverse: boolean): void {
  for (let index = 0; index < FRAME; index += 1) {
    const other = REVERSE[index] as number;
    if (index < other) {
      const r = re[index] as number;
      re[index] = re[other] as number;
      re[other] = r;
      const i = im[index] as number;
      im[index] = im[other] as number;
      im[other] = i;
    }
  }
  const sign = inverse ? 1 : -1;
  for (let length = 2; length <= FRAME; length <<= 1) {
    const half = length >> 1;
    const step = FRAME / length;
    for (let k = 0; k < half; k += 1) {
      const wr = COS[k * step] as number;
      const wi = sign * (SIN[k * step] as number);
      for (let a = k; a < FRAME; a += length) {
        const b = a + half;
        const xr = (re[b] as number) * wr - (im[b] as number) * wi;
        const xi = (re[b] as number) * wi + (im[b] as number) * wr;
        re[b] = (re[a] as number) - xr;
        im[b] = (im[a] as number) - xi;
        re[a] = (re[a] as number) + xr;
        im[a] = (im[a] as number) + xi;
      }
    }
  }
  if (inverse) {
    for (let index = 0; index < FRAME; index += 1) {
      re[index] = (re[index] as number) / FRAME;
      im[index] = (im[index] as number) / FRAME;
    }
  }
}

interface EchoStats {
  /** The live echo return loss enhancement of the filter, in dB (0 until it has seen echo). */
  readonly erleDb: number;
  /** The delay the estimator found between what was played and what the microphone heard, in ms (0 until found). */
  readonly delayMs: number;
  /** Whether {@link EchoCanceller.process} reports a finite `echo` while the reference sounds. */
  readonly warm: boolean;
}

export interface EchoCanceller {
  /**
   * `mic` and `ref` are the same length: what the microphone heard and what was played, on the microphone's clock. `out` is the
   * same length (any length works; a block that is not a whole number of {@link BLOCK}s is carried to the next call, so `out`
   * then lags by the carried samples). `echo` is the expected RMS of the echo left in it: `Infinity` while not warm and the
   * reference sounds (the largest over the blocks of the call), `0` when nothing was played.
   */
  process(mic: Float32Array, ref: Float32Array): { readonly out: Float32Array; readonly echo: number };
  stats(): EchoStats;
  /** Forgets everything learned (a new session). */
  reset(): void;
}

const power = (block: Float32Array, length: number): number => {
  let sum = 0;
  for (let index = 0; index < length; index += 1) sum += (block[index] as number) ** 2;
  return sum / length;
};

export function createEchoCanceller(): EchoCanceller {
  // Reference spectra of the last PARTITIONS frames (newest at `head`), and the filter, per partition.
  const xRe = new Float32Array(PARTITIONS * BINS);
  const xIm = new Float32Array(PARTITIONS * BINS);
  const wRe = new Float32Array(PARTITIONS * BINS);
  const wIm = new Float32Array(PARTITIONS * BINS);
  const xPower = new Float32Array(BINS);
  let head = 0;
  let constrain = 0;
  // Scratch (never reallocated).
  const aRe = new Float32Array(FRAME);
  const aIm = new Float32Array(FRAME);
  const bRe = new Float32Array(FRAME);
  const bIm = new Float32Array(FRAME);
  const yRe = new Float32Array(BINS);
  const yIm = new Float32Array(BINS);
  const eBlock = new Float32Array(BLOCK);
  const yBlock = new Float32Array(BLOCK);
  const xBlock = new Float32Array(BLOCK);
  const previousX = new Float32Array(BLOCK);
  const previousE = new Float32Array(BLOCK);
  const previousY = new Float32Array(BLOCK);
  const gain = new Float32Array(BINS);
  const rawGain = new Float32Array(BINS);
  const smoothedPower = new Float32Array(BINS);
  const outBlock = new Float32Array(BLOCK);

  // The reference as given, and the microphone beside it, kept for the delay shift and its measurement (2 s, a power of two).
  const RING = 32_768;
  const ring = new Float32Array(RING);
  const micRing = new Float32Array(RING);
  let written = 0;
  // Decimated mic and reference for the delay estimate.
  const D_RING = 16_384;
  const decimatedMic = new Float32Array(D_RING);
  const decimatedRef = new Float32Array(D_RING);
  let decimated = 0;
  const windowMic = new Float32Array(WINDOW);
  const windowRef = new Float32Array(WINDOW);
  const prefixMic = new Float64Array(WINDOW + 1);
  const prefixRef = new Float64Array(WINDOW + 1);

  // Input carried between calls, and processed samples not yet returned.
  const pendingMic = new Float32Array(BLOCK);
  const pendingRef = new Float32Array(BLOCK);
  let pending = 0;
  const FIFO = 1 << 15;
  const fifo = new Float32Array(FIFO);
  let fifoStart = 0;
  let fifoLength = 0;

  /** Where the reference is read from, samples before now: `lag - PRE_ROLL`, never under `MIN_SHIFT`. */
  let shift = MIN_SHIFT;
  /** The delay believed now (samples, fractional): measured, then carried along by the drift. */
  let lag = 0;
  /** Samples of delay gained per sample played: the two clocks' difference. */
  let driftRate = 0;
  /** A correction still being spread over the next half second (samples of delay per sample played), and for how many samples more. */
  let slew = 0;
  let slewLeft = 0;
  let sinceFine = 0;
  const scores = new Float64Array(2 * FINE_SPAN + 1);
  const pointAt = new Float64Array(POINTS);
  const pointLag = new Float64Array(POINTS);
  let points = 0;
  let lagKnown = false;
  let soundSinceEstimate = 0;
  let soundBlocks = 0;
  let silentRun = PARTITIONS + 1;
  let erle = 1;
  let warm = false;
  let lowErleBlocks = 0;
  let divergedBlocks = 0;
  let lastEcho = 0;

  const clearFilter = (): void => {
    xRe.fill(0);
    xIm.fill(0);
    wRe.fill(0);
    wIm.fill(0);
    xPower.fill(0);
    previousX.fill(0);
    gain.fill(1);
    smoothedPower.fill(0);
    erle = 1;
    warm = false;
    lowErleBlocks = 0;
    divergedBlocks = 0;
  };
  const reset = (): void => {
    clearFilter();
    ring.fill(0);
    micRing.fill(0);
    decimatedMic.fill(0);
    decimatedRef.fill(0);
    previousE.fill(0);
    previousY.fill(0);
    pending = 0;
    fifoStart = 0;
    fifoLength = 0;
    written = 0;
    decimated = 0;
    shift = MIN_SHIFT;
    lag = 0;
    lagKnown = false;
    driftRate = 0;
    slew = 0;
    slewLeft = 0;
    sinceFine = 0;
    points = 0;
    soundSinceEstimate = 0;
    soundBlocks = 0;
    silentRun = PARTITIONS + 1;
    lastEcho = 0;
  };
  reset();

  const setLag = (next: number): void => {
    lag = next;
    shift = Math.max(MIN_SHIFT, lag - PRE_ROLL);
  };
  /** How fast the delay is moving now: the drift, and a correction on its way. */
  const rate = (): number => driftRate + (slewLeft > 0 ? slew : 0);
  /** Time passes: the delay has moved by the drift. */
  const carry = (samples: number): void => {
    if (!lagKnown) return;
    const corrected = Math.min(samples, slewLeft);
    slewLeft -= corrected;
    if (driftRate !== 0 || corrected > 0) setLag(lag + driftRate * samples + slew * corrected);
  };

  /** `xBlock` from the reference as played `shift` samples ago, the first sample being the one at `start` of the ring. */
  const readReference = (start: number): void => {
    const moving = rate();
    if (moving === 0 && Number.isInteger(shift)) {
      for (let index = 0; index < BLOCK; index += 1)
        xBlock[index] = ring[(start + index - shift) & (RING - 1)] as number;
      return;
    }
    for (let index = 0; index < BLOCK; index += 1) {
      // The delay is still moving by `moving` a sample: each sample is read a little further back.
      const position = start + index - (shift + moving * index);
      let whole = Math.floor(position);
      let phase = Math.round((position - whole) * PHASES);
      if (phase === PHASES) {
        phase = 0;
        whole += 1;
      }
      let sum = 0;
      for (let tap = 0; tap < TAPS; tap += 1)
        sum += (SINC[phase * TAPS + tap] as number) * (ring[(whole - (TAPS / 2 - 1) + tap) & (RING - 1)] as number);
      xBlock[index] = sum;
    }
  };

  /** The delay (samples, fractional) at full rate around where it is believed to be, or `undefined` where the echo is not clear. */
  const measure = (): number | undefined => {
    const centre = Math.round(lag);
    if (written < FINE_WINDOW + centre + FINE_SPAN + 8) return undefined;
    let micEnergy = 0;
    for (let index = written - FINE_WINDOW; index < written; index += 1) {
      const m = micRing[index & (RING - 1)] as number;
      micEnergy += m * m;
    }
    let best = 0;
    for (let candidate = 0; candidate < scores.length; candidate += 1) {
      const delay = centre - FINE_SPAN + candidate;
      let dot = 0;
      let refEnergy = 0;
      for (let index = written - FINE_WINDOW; index < written; index += 1) {
        const r = ring[(index - delay) & (RING - 1)] as number;
        dot += (micRing[index & (RING - 1)] as number) * r;
        refEnergy += r * r;
      }
      scores[candidate] = Math.abs(dot) / Math.sqrt(refEnergy * micEnergy + 1e-12);
      if ((scores[candidate] as number) > (scores[best] as number)) best = candidate;
    }
    const peak = scores[best] as number;
    if (peak < FINE_SCORE || best === 0 || best === scores.length - 1) return undefined;
    const before = scores[best - 1] as number;
    const after = scores[best + 1] as number;
    const bend = before - 2 * peak + after;
    return centre - FINE_SPAN + best + (bend < 0 ? (0.5 * (before - after)) / bend : 0);
  };

  /** One more measurement of the delay: follow it, and from its slope over seconds learn the clocks' drift. */
  const track = (): void => {
    const found = measure();
    if (found === undefined || Math.abs(found - lag) > FINE_REACH) return;
    if (points === POINTS) {
      pointAt.copyWithin(0, 1);
      pointLag.copyWithin(0, 1);
      points -= 1;
    }
    // A measurement is the delay over the window, so it belongs to the window's middle.
    pointAt[points] = written - FINE_WINDOW / 2;
    pointLag[points] = found;
    points += 1;
    // The delay now, by this one measurement; by the line through the last few once there are enough, which is steadier.
    let target = found + driftRate * (FINE_WINDOW / 2);
    const span = (pointAt[points - 1] as number) - (pointAt[0] as number);
    if (points >= 3 && span >= SLOPE_SPAN) {
      let meanAt = 0;
      let meanLag = 0;
      for (let index = 0; index < points; index += 1) {
        meanAt += pointAt[index] as number;
        meanLag += pointLag[index] as number;
      }
      meanAt /= points;
      meanLag /= points;
      let covariance = 0;
      let variance = 0;
      for (let index = 0; index < points; index += 1) {
        const dt = (pointAt[index] as number) - meanAt;
        covariance += dt * ((pointLag[index] as number) - meanLag);
        variance += dt * dt;
      }
      const slope = covariance / variance;
      if (Math.abs(slope) <= MAX_DRIFT) {
        driftRate = driftRate === 0 ? slope : 0.5 * driftRate + 0.5 * slope;
        target = meanLag + slope * (written - meanAt);
      }
    }
    // The delay is what was measured, once the measure is further than noise from what was believed.
    // What is left of the error is spread over the next measurement's interval, so the path never jumps under the filter.
    const error = SLEW_GAIN * (target - lag);
    slewLeft = Math.abs(error) > DEADBAND ? FINE_BLOCKS * BLOCK : 0;
    slew = slewLeft > 0 ? error / slewLeft : 0;
  };

  /** The lag (samples) that best lines the reference up with the microphone over the last 1.5 s, or `undefined` for none. */
  const estimate = (): number | undefined => {
    const filled = Math.min(WINDOW, decimated);
    if (filled < WINDOW / 2) return undefined;
    const first = decimated - filled;
    prefixMic[0] = 0;
    prefixRef[0] = 0;
    for (let index = 0; index < filled; index += 1) {
      const position = (first + index) & (D_RING - 1);
      const m = decimatedMic[position] as number;
      const r = decimatedRef[position] as number;
      windowMic[index] = m;
      windowRef[index] = r;
      prefixMic[index + 1] = (prefixMic[index] as number) + m * m;
      prefixRef[index + 1] = (prefixRef[index] as number) + r * r;
    }
    let best = 0;
    let bestScore = 0;
    const lags = Math.min(Math.floor(MAX_LAG / DECIMATION), filled - 1);
    for (let candidate = 0; candidate <= lags; candidate += 1) {
      let dot = 0;
      for (let index = candidate; index < filled; index += 1)
        dot += (windowMic[index] as number) * (windowRef[index - candidate] as number);
      const refEnergy = (prefixRef[filled - candidate] as number) - (prefixRef[0] as number);
      const micEnergy = (prefixMic[filled] as number) - (prefixMic[candidate] as number);
      const score = Math.abs(dot) / Math.sqrt(refEnergy * micEnergy + 1e-12);
      if (score > bestScore) {
        bestScore = score;
        best = candidate;
      }
    }
    return bestScore >= 0.08 ? best * DECIMATION : undefined;
  };

  /** One block. Returns the expected echo RMS left in `outBlock`. */
  const block = (mic: Float32Array, ref: Float32Array): number => {
    // The reference as given, for the delay shift; the decimated pair for the estimator.
    for (let index = 0; index < BLOCK; index += 1) {
      ring[(written + index) & (RING - 1)] = ref[index] as number;
      micRing[(written + index) & (RING - 1)] = mic[index] as number;
    }
    carry(BLOCK);
    for (let index = 0; index < BLOCK; index += DECIMATION) {
      let m = 0;
      let r = 0;
      for (let step = 0; step < DECIMATION; step += 1) {
        m += mic[index + step] as number;
        r += ref[index + step] as number;
      }
      const position = decimated & (D_RING - 1);
      decimatedMic[position] = m / DECIMATION;
      decimatedRef[position] = r / DECIMATION;
      decimated += 1;
    }
    readReference(written);
    written += BLOCK;
    const refPower = power(xBlock, BLOCK);
    const sounds = refPower >= SOUND_POWER;
    silentRun = refPower >= SILENT_POWER ? 0 : silentRun + 1;

    if (silentRun > PARTITIONS) {
      // Nothing played now or within the filter's tail: the microphone goes through untouched.
      outBlock.set(mic.subarray(0, BLOCK));
      previousE.set(mic.subarray(0, BLOCK));
      previousY.fill(0);
      previousX.fill(0);
      gain.fill(1);
      return 0;
    }
    if (sounds) {
      soundBlocks += 1;
      soundSinceEstimate += 1;
      if (soundSinceEstimate >= (lagKnown ? RECHECK_BLOCKS : FIRST_ESTIMATE_BLOCKS)) {
        const found = estimate();
        if (found === undefined) soundSinceEstimate = Math.floor(FIRST_ESTIMATE_BLOCKS / 2);
        else {
          soundSinceEstimate = 0;
          const moved = Math.abs(found - lag) > LAG_RESET;
          // A delay already followed stays as followed; a first one, or one that has jumped, is the coarse reading.
          if (moved || !lagKnown) {
            setLag(found);
            points = 0;
            slewLeft = 0;
            sinceFine = 0;
          }
          lagKnown = true;
          if (moved) {
            clearFilter();
            // The block in hand is read at the new shift.
            readReference(written - BLOCK);
          }
        }
      }
      if (lagKnown) {
        sinceFine += 1;
        if (sinceFine >= FINE_BLOCKS) {
          sinceFine = 0;
          track();
        }
      }
    }

    // Reference spectrum of [previous | current].
    for (let index = 0; index < BLOCK; index += 1) {
      aRe[index] = previousX[index] as number;
      aRe[BLOCK + index] = xBlock[index] as number;
    }
    aIm.fill(0);
    previousX.set(xBlock);
    fft(aRe, aIm, false);
    head = (head + PARTITIONS - 1) % PARTITIONS;
    const headBase = head * BINS;
    for (let bin = 0; bin < BINS; bin += 1) {
      xRe[headBase + bin] = aRe[bin] as number;
      xIm[headBase + bin] = aIm[bin] as number;
      smoothedPower[bin] =
        0.9 * (smoothedPower[bin] as number) + 0.1 * ((aRe[bin] as number) ** 2 + (aIm[bin] as number) ** 2);
    }
    // The echo estimate: the sum over partitions of reference × filter.
    yRe.fill(0);
    yIm.fill(0);
    for (let partition = 0; partition < PARTITIONS; partition += 1) {
      const base = ((head + partition) % PARTITIONS) * BINS;
      const filterBase = partition * BINS;
      for (let bin = 0; bin < BINS; bin += 1) {
        const xr = xRe[base + bin] as number;
        const xi = xIm[base + bin] as number;
        const wr = wRe[filterBase + bin] as number;
        const wi = wIm[filterBase + bin] as number;
        yRe[bin] = (yRe[bin] as number) + xr * wr - xi * wi;
        yIm[bin] = (yIm[bin] as number) + xr * wi + xi * wr;
      }
    }
    for (let bin = 0; bin < BINS; bin += 1) {
      aRe[bin] = yRe[bin] as number;
      aIm[bin] = yIm[bin] as number;
      if (bin > 0 && bin < BLOCK) {
        aRe[FRAME - bin] = yRe[bin] as number;
        aIm[FRAME - bin] = -(yIm[bin] as number);
      }
    }
    fft(aRe, aIm, true);
    let micPower = 0;
    let outPower = 0;
    let echoPower = 0;
    for (let index = 0; index < BLOCK; index += 1) {
      const estimateAt = aRe[BLOCK + index] as number;
      const heard = mic[index] as number;
      const left = heard - estimateAt;
      yBlock[index] = estimateAt;
      eBlock[index] = left;
      micPower += heard * heard;
      outPower += left * left;
      echoPower += estimateAt * estimateAt;
    }
    micPower /= BLOCK;
    outPower /= BLOCK;
    echoPower /= BLOCK;

    // The live ERLE: only on blocks that carry echo and no near end (the output is below the echo the filter claims).
    if (echoPower > 1e-6 && outPower < echoPower) {
      const ratio = Math.min(ERLE_MAX, Math.max(ERLE_MIN, micPower / Math.max(outPower, 1e-12)));
      erle = Math.min(ERLE_MAX, Math.max(ERLE_MIN, (1 - ERLE_ALPHA) * erle + ERLE_ALPHA * ratio));
    }
    const erleDb = 10 * Math.log10(erle);
    if (sounds && outPower > 4 * micPower) divergedBlocks += 1;
    else divergedBlocks = 0;
    if (warm) {
      lowErleBlocks = sounds && erleDb < REWARM_ERLE ? lowErleBlocks + 1 : 0;
      if (lowErleBlocks >= WARM_BLOCKS || divergedBlocks >= DIVERGED_BLOCKS) {
        clearFilter();
        lag = 0;
        shift = MIN_SHIFT;
        points = 0;
        slewLeft = 0;
        sinceFine = 0;
        lagKnown = false;
        soundSinceEstimate = 0;
        soundBlocks = 0;
      }
    } else if (divergedBlocks >= DIVERGED_BLOCKS) {
      clearFilter();
      soundBlocks = 0;
    }

    // Adapt: NLMS per bin, the gradient constrained to the first block in time. Two partitions per transform: two real time
    // signals are the real and imaginary parts of one complex one.
    const step =
      refPower < STEP_POWER || outPower > 4 * micPower
        ? 0
        : MU * Math.min(1, (echoPower + 1e-7) / (outPower + 1e-7)) ** 0.5;
    if (step > 0) {
      aRe.fill(0);
      for (let index = 0; index < BLOCK; index += 1) aRe[BLOCK + index] = eBlock[index] as number;
      aIm.fill(0);
      fft(aRe, aIm, false);
      // Keep the error spectrum (bins 0..BLOCK) in y*, which the echo estimate no longer needs.
      for (let bin = 0; bin < BINS; bin += 1) {
        yRe[bin] = aRe[bin] as number;
        yIm[bin] = aIm[bin] as number;
      }
      for (let partition = 0; partition < PARTITIONS; partition += 1) {
        const base = ((head + partition) % PARTITIONS) * BINS;
        const filterBase = partition * BINS;
        for (let bin = 0; bin < BINS; bin += 1) {
          const scale = step / (PARTITIONS * (smoothedPower[bin] as number) + FRAME * 1e-6);
          const er = yRe[bin] as number;
          const ei = yIm[bin] as number;
          // conj(X) · E
          wRe[filterBase + bin] =
            (wRe[filterBase + bin] as number) +
            scale * ((xRe[base + bin] as number) * er + (xIm[base + bin] as number) * ei);
          wIm[filterBase + bin] =
            (wIm[filterBase + bin] as number) +
            scale * ((xRe[base + bin] as number) * ei - (xIm[base + bin] as number) * er);
        }
      }
    }
    // The constraint (a filter is BLOCK taps long in time), one pair of partitions per block, in turn. Two real time signals are
    // the real and imaginary parts of one complex one, so one transform pair does two partitions.
    const filterA = constrain * 2 * BINS;
    const filterB = filterA + BINS;
    constrain = (constrain + 1) % (PARTITIONS / 2);
    for (let bin = 0; bin < BINS; bin += 1) {
      const ar = wRe[filterA + bin] as number;
      const ai = wIm[filterA + bin] as number;
      const br = wRe[filterB + bin] as number;
      const bi = wIm[filterB + bin] as number;
      aRe[bin] = ar - bi;
      aIm[bin] = ai + br;
      if (bin > 0 && bin < BLOCK) {
        aRe[FRAME - bin] = ar + bi;
        aIm[FRAME - bin] = -ai + br;
      }
    }
    fft(aRe, aIm, true);
    for (let index = BLOCK; index < FRAME; index += 1) {
      aRe[index] = 0;
      aIm[index] = 0;
    }
    fft(aRe, aIm, false);
    for (let bin = 0; bin < BINS; bin += 1) {
      const mirror = (FRAME - bin) % FRAME;
      const zr = aRe[bin] as number;
      const zi = aIm[bin] as number;
      const mr = aRe[mirror] as number;
      const mi = aIm[mirror] as number;
      // A = (Z + conj(Z[-k])) / 2, B = (Z - conj(Z[-k])) / 2i.
      wRe[filterA + bin] = (zr + mr) / 2;
      wIm[filterA + bin] = (zi - mi) / 2;
      wRe[filterB + bin] = (zi + mi) / 2;
      wIm[filterB + bin] = -(zr - mr) / 2;
    }

    // The residual echo suppressor: [previous | current] of the error and of the echo estimate, in one transform.
    for (let index = 0; index < BLOCK; index += 1) {
      aRe[index] = previousE[index] as number;
      aRe[BLOCK + index] = eBlock[index] as number;
      aIm[index] = previousY[index] as number;
      aIm[BLOCK + index] = yBlock[index] as number;
    }
    previousE.set(eBlock);
    previousY.set(yBlock);
    fft(aRe, aIm, false);
    for (let bin = 0; bin < BINS; bin += 1) {
      const mirror = (FRAME - bin) % FRAME;
      const zr = aRe[bin] as number;
      const zi = aIm[bin] as number;
      const mr = aRe[mirror] as number;
      const mi = aIm[mirror] as number;
      const er = (zr + mr) / 2;
      const ei = (zi - mi) / 2;
      const yr = (zi + mi) / 2;
      const yi = -(zr - mr) / 2;
      const heardPower = er * er + ei * ei;
      const echoSpectrum = (yr * yr + yi * yi) / erle;
      const wanted = heardPower > 0 ? Math.max(GAIN_FLOOR * GAIN_FLOOR, 1 - (OVER * echoSpectrum) / heardPower) : 1;
      rawGain[bin] = Math.sqrt(wanted);
      // The error's own spectrum goes to bRe/bIm for the filtering below (full Hermitian).
      bRe[bin] = er;
      bIm[bin] = ei;
      if (bin > 0 && bin < BLOCK) {
        bRe[FRAME - bin] = er;
        bIm[FRAME - bin] = -ei;
      }
    }
    // Smooth across bins (a 3-tap window keeps the filter inside the 16 ms it may last) and let a rising gain through at once.
    for (let bin = 0; bin < BINS; bin += 1) {
      const lower = rawGain[Math.max(0, bin - 1)] as number;
      const upper = rawGain[Math.min(BLOCK, bin + 1)] as number;
      const target = 0.25 * lower + 0.5 * (rawGain[bin] as number) + 0.25 * upper;
      const before = gain[bin] as number;
      const next = target >= before ? target : 0.5 * before + 0.5 * target;
      gain[bin] = next;
    }
    for (let bin = 0; bin < BINS; bin += 1) {
      const g = gain[bin] as number;
      bRe[bin] = (bRe[bin] as number) * g;
      bIm[bin] = (bIm[bin] as number) * g;
      if (bin > 0 && bin < BLOCK) {
        bRe[FRAME - bin] = (bRe[FRAME - bin] as number) * g;
        bIm[FRAME - bin] = (bIm[FRAME - bin] as number) * g;
      }
    }
    fft(bRe, bIm, true);
    let finalPower = 0;
    for (let index = 0; index < BLOCK; index += 1) {
      const value = bRe[BLOCK + index] as number;
      outBlock[index] = value;
      finalPower += value * value;
    }
    // Never worse than what the microphone heard: a block the filter and suppressor made louder than the microphone is the microphone.
    if (finalPower / BLOCK > micPower) outBlock.set(mic.subarray(0, BLOCK));

    // Warm: two seconds of reference sound, and the filter takes out 10 dB.
    if (!warm && soundBlocks >= WARM_BLOCKS && erleDb >= WARM_ERLE) warm = true;
    // What the filter leaves, by its own measure: the echo it takes out, over the ERLE it has shown. The suppressor takes more, unclaimed.
    return warm ? Math.sqrt(echoPower / erle) : Number.POSITIVE_INFINITY;
  };
  return {
    process(mic, ref) {
      const length = Math.min(mic.length, ref.length);
      if (pending === 0 && fifoLength === 0 && silentRun > PARTITIONS && power(ref, length) < SILENT_POWER) {
        // Nothing is playing and nothing was within the filter's tail: the microphone goes through at once, whatever its length.
        for (let index = 0; index < length; index += 1) {
          ring[(written + index) & (RING - 1)] = 0;
          micRing[(written + index) & (RING - 1)] = mic[index] as number;
        }
        written += length;
        carry(length);
        decimated = 0;
        previousE.fill(0);
        previousY.fill(0);
        lastEcho = 0;
        return { out: Float32Array.from(mic.subarray(0, length)), echo: 0 };
      }
      let echo = 0;
      let produced = false;
      for (let index = 0; index < length; index += 1) {
        const m = mic[index] as number;
        const r = ref[index] as number;
        pendingMic[pending] = Number.isFinite(m) ? m : 0;
        pendingRef[pending] = Number.isFinite(r) ? r : 0;
        pending += 1;
        if (pending < BLOCK) continue;
        pending = 0;
        echo = Math.max(echo, block(pendingMic, pendingRef));
        produced = true;
        for (let at = 0; at < BLOCK; at += 1) fifo[(fifoStart + fifoLength + at) & (FIFO - 1)] = outBlock[at] as number;
        fifoLength += BLOCK;
      }
      if (produced) lastEcho = echo;
      const out = new Float32Array(length);
      // Samples not yet processed leave zeros in front (a call that is not a whole number of blocks lags by what it carries).
      const lagging = Math.max(0, length - fifoLength);
      const take = length - lagging;
      for (let index = 0; index < take; index += 1)
        out[lagging + index] = fifo[(fifoStart + index) & (FIFO - 1)] as number;
      fifoStart = (fifoStart + take) & (FIFO - 1);
      fifoLength -= take;
      return { out, echo: lastEcho };
    },
    stats: () => ({
      erleDb: 10 * Math.log10(erle),
      delayMs: (lag / ECHO_RATE) * 1000,
      warm,
    }),
    reset,
  };
}
