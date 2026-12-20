/**
 * THE PAGE'S OWN ECHO CANCELLER (voice echo plan, PR A). Pure DSP, 16 kHz mono, no browser types: it is handed what the microphone
 * heard and what the page played (already on the microphone's clock, `echo-reference.ts`) and hands back the microphone less the
 * played sound, plus how loud the echo left in it is expected to be.
 *
 * WHY HERE AND NOT THE BROWSER'S. The browser's own cancellation may or may not hear this page's `<audio>` output as its
 * reference, and on a laptop it is weak. The page holds the exact samples it played, so one cancel here cleans BOTH the barge-in
 * detector and the audio the machine's voice-activity detector and transcriber hear. The browser's stays on and ours runs on top.
 *
 * THE RULE: IT NEVER MAKES THE PERSON WORSE THAN NO CANCELLER. Without affirmative, current evidence of echo it gets out of
 * the way: `out` is the microphone bit for bit and `echo` is 0, so barge-in has exactly the bar it has with no canceller.
 *
 * HOW. A partitioned-block frequency-domain NLMS (MDF): blocks of {@link BLOCK} samples (16 ms), FFT {@link FRAME}, {@link PARTITIONS}
 * partitions, so a tail of 128 ms. Its step is `mu * min(1, echo / residual) ^ 0.5`, frozen while the output is louder than the
 * microphone and while the reference is silent. A coarse delay estimator (8x decimated normalised cross-correlation, 0–500 ms)
 * finds what the clocks missed and the reference is read at `lag - 32 ms`; its search is spread over half a second of blocks
 * ({@link LAGS_PER_BLOCK} lags a block), so no audio callback ever carries a whole one. A per-bin residual echo suppressor
 * (Wiener-like, 30 dB floor) takes out part of what the filter leaves.
 *
 * DRIFT. Two clocks (the speaker's and the microphone's) never agree exactly, so the delay creeps: 0.1 ms a second is 100 ppm, and a
 * delay that creeps is a path the filter cannot hold (a fixed delay cancels 33 dB and more, 0.1 ms/s only 13). Twice a second of
 * reference sound the delay is measured again at full rate (±24 samples around where it is believed to be, a parabola through the
 * peak for the fraction, scored a few lags a block like the search); the slope over the last few seconds is the drift, the delay is
 * carried along by it, and the reference is read a fraction of a sample back through a windowed sinc so the filter sees a fixed
 * delay again. What a measurement says the delay is, beyond noise, is slewed in over the next half second, never jumped. A fixed
 * delay is left alone (the dead band).
 *
 * NO ECHO, NO WORK. Until the search finds a delay nothing is filtered or learned; a search that finds nothing waits twice as long
 * before the next (up to 5 s), and a delay whose estimate is never found in the microphone within 3 s is dropped the same way. So
 * a clean microphone (headphones, the browser already took the echo out) costs about the decimation and a rare search.
 *
 * FOUND, IN THIS BLOCK, BEFORE ANYTHING IS TAKEN OUT ({@link FOUND_WHOLE}). The estimate the filter made before it learned from
 * the block must take 6 dB out of the whole block and 3 dB out of every band that carries a share of it. Real echo does that;
 * the person's voice matched by chance against a stale estimate (the path just vanished) almost never does in every band at once,
 * and while they talk over a real echo the block is theirs, not the echo's, so it is not judged found either. Nor is a block whose
 * every millisecond the estimate does not take 3 dB out of (the path vanished inside it, {@link SLICE}). A block is filtered
 * only when it is found AND the filter is TRUSTED: {@link TRUST_EARN} found blocks in a row earned it and none has missed since
 * (one miss revokes it). Everything else is the microphone, subtraction and suppression both bypassed. A learned path that is no
 * longer in the microphone over a third of a second is thrown away and searched afresh. No block of `out` is ever louder than
 * the same block of the microphone either.
 *
 * WHAT IT TELLS BARGE-IN: `echo`, the RMS of echo expected in `out`. On a filtered block, only the echo still in it: the output's
 * share along the filter's estimate, never the part it took out. On every other block 0 (no claim, the bar with no canceller), so a
 * person's own voice never raises it.
 *
 * NOTHING CROSSES A GAP. `out` holds only whole processed blocks (a call that is not a whole number of blocks hands the rest out with
 * the next one, never zeros in their place) — except a block that cannot be filtered (untrusted and not about to earn trust): its
 * samples are the microphone's and go out as they arrive, so a clean microphone reaches barge-in when it would with no canceller — and once nothing has played for the tail the held samples go out at once and the
 * microphone passes straight through again. {@link EchoCanceller.drop} forgets the held samples and every overlap (a mute, a
 * reopen, a new stream); {@link EchoCanceller.reset} forgets everything (the voice-mode session ended).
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
/** A delay the SEARCH moves the read point by more than this (16 ms) resets the filter, as before the follows (a follow keeps it). */
const LAG_RESET = Math.round(0.016 * ECHO_RATE);
const DECIMATION = 8;
const MAX_LAG = Math.round(0.5 * ECHO_RATE);
/** Decimated window the delay is measured on: 1.5 s. */
const WINDOW = 3_000;
/**
 * Candidate lags scored per block on a whole window: a whole search (1,001 lags) takes 32 blocks, about half a second. A shorter
 * window costs less per lag, so it scores more of them a block (at most {@link SHORT_LAGS_PER_BLOCK}), and its search ends sooner.
 */
const LAGS_PER_BLOCK = 32;
/**
 * The most lags a block scores on a short window once a delay is known: twice a whole window's (unbounded, a re-search moved the
 * trust flicker of a drifting path). The FIRST search of a stretch (no delay known) is not capped: it scores a whole window's work
 * a block, so a reply's echo is found in one block and cancelled from the first words (capped, it took 3 blocks, 48 ms, and its
 * first echo paused the reply again: 28 of 70 echo-only replays against 2).
 */
const SHORT_LAGS_PER_BLOCK = 2 * LAGS_PER_BLOCK;
/**
 * PRIMED FROM THE FIRST PLAYED SAMPLE. The first search waits for only 256 ms of reference sound, so a reply's echo is found while
 * its first words play (an echo correlates 0.9 and more with the reference in a single 128 ms block). A search on less than half
 * the window scores only the lags that leave {@link MIN_OVERLAP} of it to compare (0–128 ms on 256 ms), and must reach
 * {@link SHORT_FOUND_SCORE}: a short window matches by chance more easily. One that finds nothing simply waits for more sound.
 */
const FIRST_ESTIMATE_BLOCKS = Math.ceil((0.256 * ECHO_RATE) / BLOCK);
/** The least decimated window a search runs on (256 ms), and the least of it every scored lag compares (128 ms). */
const MIN_FILLED = Math.round((0.256 * ECHO_RATE) / DECIMATION);
const MIN_OVERLAP = Math.round((0.128 * ECHO_RATE) / DECIMATION);
const RECHECK_BLOCKS = Math.ceil((5 * ECHO_RATE) / BLOCK); // every 5 s of reference sound
/** A search that found nothing (no echo: headphones, the browser took it out) waits twice as long before the next, up to 5 s. */
const RETRY_BLOCKS = Math.floor(Math.ceil((0.75 * ECHO_RATE) / BLOCK) / 2);
/** The correlation a delay must reach (two unrelated voices reach about 0.2 by chance over the 1,001 lags; an echo, 0.5 and more). */
const FOUND_SCORE = 0.25;
const SHORT_FOUND_SCORE = 0.5;
/** A delay whose estimate is not found in the microphone within 3 s of reference sound was chance: it is dropped like a failed search. */
const UNPROVEN_BLOCKS = Math.ceil((3 * ECHO_RATE) / BLOCK);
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
/** With a drift being followed the reference is never read closer than this to now (the resampler looks 8 samples ahead). */
const MIN_SHIFT = 12;
/** The delay is measured at full rate over this many samples (0.77 s), within `FINE_SPAN` samples of where it is believed to be. */
const FINE_WINDOW = 12_288;
const FINE_SPAN = 24;
/** Every this-many-th sample of the window is scored (the delay is still found to the sample; only the noise in the score grows). */
const FINE_STRIDE = 3;
/** Candidate delays scored per block: a whole measurement (49) takes 7 blocks. */
const FINE_LAGS_PER_BLOCK = 7;
const FINE_BLOCKS = Math.ceil((0.5 * ECHO_RATE) / BLOCK); // a measurement per half second of reference sound
/** A delay that has held still over the last few measurements is measured a quarter as often (every 2 s). */
const FINE_RARE = 4;
/** A measurement within this many samples of the believed delay (1) has not moved it. */
const FINE_STILL = 1;
const FINE_SCORE = 0.2;
/** A measurement closer than this (samples) to the believed delay is noise: the path is left alone, so a fixed delay stays exact. */
const DEADBAND = 0.15;
/** How much of the error is taken out in one interval. */
const SLEW_GAIN = 0.5;
/**
 * THE DELAY STEPS (measured, c60): what is heard goes context → MediaStream → `<audio>`, and that hop moves the delay in 10 ms steps
 * (one stream chunk) at a line's start, at a resume and mid-line, and by 30–45 ms when the read point re-anchors after a resume
 * (steps of up to 32 ms seen). A filter that held the path before a step is still the room's path after it, only later or
 * earlier: so a learned filter that loses trust is FOLLOWED, not thrown away. After {@link FOLLOW_WAIT} sounding blocks without
 * trust (192 ms) the delay is measured at full rate over the last {@link FOLLOW_WINDOW} samples (all after the step by then), within
 * {@link FINE_REACH} (40 ms) of where it was believed to be, and a delay that moved more than {@link JUMP} samples is jumped to:
 * the reference is read at the new delay and the filter kept (shifted with it). The long search window still mostly holds the old
 * delay for a second after a step, so it is not the one that follows. The measurement is of a snapshot and ends some 128 ms
 * later, and the person talking (a pitched voice over a pitched reply correlates a pitch period away) can be all the snapshot
 * heard: so a jump is made only where the audio heard SINCE the snapshot agrees AND the delay believed is gone from it (a step moves
 * the echo; where the old delay is still plain the echo has not moved and the person is talking over it), and a follow is dropped
 * once trust is back.
 */
const FINE_REACH = 640;
const FOLLOW_WINDOW = 3072;
/** A follow waits until its whole window is after the step (a window half before it still finds the old delay); one that found no step waits a quarter second more. */
const FOLLOW_WAIT = FOLLOW_WINDOW / BLOCK;
const FOLLOW_RETRY = 16;
const FOLLOW_STRIDE = 4;
/** Candidate delays a follow scores per block: a whole one (1,281) takes 9 blocks, about the search's work a block. */
const FOLLOW_LAGS_PER_BLOCK = 160;
/** A follow must find the reply this plainly: a short window over 80 ms of lags matches the person by chance more easily. */
const FOLLOW_SCORE = 0.5;
/** The newest samples (64 ms) a jump must also agree with: a sound that ended since the snapshot is not where the echo is now. */
const CONFIRM_NEWEST = 1024;
/** A measured move larger than this (32 samples) is a step: jumped to, never slewed. */
const JUMP = 32;
/** Measurements kept for the slope (6 s of them), and how far apart (1 s) they must reach before a slope is believed. */
const POINTS = 12;
const SLOPE_SPAN = ECHO_RATE;
/** No two real clocks differ by more than 1 %: a steeper slope is a mistake; and under 10 ppm the delay is fixed for this purpose. */
const MAX_DRIFT = 0.01;
const MIN_DRIFT = 1e-5;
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
/**
 * FOUND, judged on THIS block before anything is taken out of it, with the filter's estimate made before it learned from the block
 * (so it cannot have learned the person's voice in it): subtracting the estimate takes at least 6 dB out of the whole block
 * ({@link FOUND_WHOLE}) and at least 3 dB out of every band that carries a real share of the estimate ({@link FOUND_BAND},
 * {@link BAND_SHARE}). Real echo does that in every band at once; the person's voice, matched by chance against a stale estimate,
 * can do it in one band of one block, almost never in all of them. An estimate under -20 dB of the microphone says nothing either
 * way ({@link NEGLIGIBLE}). The bands' edges are FFT bins of 31.25 Hz: 31 Hz to 8 kHz.
 */
const FOUND_WHOLE = 0.25;
const FOUND_BAND = 0.5;
const BAND_SHARE = 0.05;
const NEGLIGIBLE = 0.01;
const BAND_EDGES = [1, 4, 8, 13, 19, 26, 35, 48, 64, 90, 128, BINS];
/**
 * Found blocks in a row (64 ms) that earn trust; one block where the estimate is missing loses it. An estimate in fewer than
 * {@link FOUND_BANDS} bands (a tone, a hum) is not judged: one band can match by chance.
 */
const FOUND_BANDS = 3;
/**
 * And found in every {@link SLICE}-sample slice (1 ms) of the block: the estimate takes at least 3 dB out of each. A path that
 * vanishes in the middle of a block (the person starts as the echo stops) leaves a block whose first part is echo enough for the
 * whole to be found, and its last part the person's voice, which the estimate must not be subtracted from: such a block is not
 * judged ('none'), so it goes out as the microphone, and the next one, all theirs, is the miss that revokes trust. A 1 ms slice
 * still catches a voice that starts 16 samples before the block ends; it costs a drifting path under 1 dB of ERLE while it is
 * still learning, and nothing once it has.
 */
const SLICE = 16;
const FOUND_SLICE = 0.5;
const TRUST_EARN = 4;
/** About a third of a second of evidence (`<mic, y>` against `<y, y>`) that throws a learned filter away when its path is gone. */
const TRUST_SLOW = 0.05;
const TRUST_OFF = 0.5;
const LOSE_LEVEL = 0.001;
/**
 * SEEDED FROM THE FOUND DELAY. A filter that starts empty learns at a step that starts near 0 (`echo / residual`), so it took 1–2 s
 * of a reply to be trusted after its delay was known. When a search finds a delay and the filter is not trusted, it is
 * instead set to the least-squares path over the last {@link SEED_SPAN} of what was heard and played: {@link SEED_TAPS} taps
 * from {@link SEED_BEFORE} before the found delay (the search's 8-sample grain, a speaker's first reflections), and the
 * reference history it filters is rebuilt at the new read point. NLMS refines it from there. It claims nothing by itself: a
 * block is still filtered only when the seed's estimate is FOUND in it and trust was earned the usual way, so a seed that learned
 * a person who talked through the search is refused block by block like any other stale estimate.
 */
const SEED_SPAN = 4096;
const SEED_TAPS = 32;
const SEED_BEFORE = 12;
/** Blocks (320 ms) after the last reference sound for which its echo may still arrive. */
const TAIL = 20;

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
  /** Whether the filter is trusted (its estimate found in the microphone) and has shown 10 dB of cancellation. */
  readonly warm: boolean;
  /** How many times the filter was seeded from a found delay (each seed must earn trust afresh). */
  readonly seeds: number;
}

export interface EchoCanceller {
  /**
   * `mic` and `ref` are the same length: what the microphone heard and what was played, on the microphone's clock. `out` holds
   * whole processed blocks of {@link BLOCK} samples, so it may be up to a block shorter or longer than `mic` (what is held goes out
   * with a later call, and all of it the moment the microphone passes straight through again), except that samples of a block known
   * to pass through go out at once; with nothing played it is `mic`.
   * `echo` is the expected RMS of the echo left in it (the largest over the blocks of the call), `0` when nothing was played.
   * `suspended`: the output is paused, so `ref` is silence that is not idleness: `mic` goes out untouched and nothing learned moves.
   */
  process(
    mic: Float32Array,
    ref: Float32Array,
    suspended?: boolean,
  ): { readonly out: Float32Array; readonly echo: number };
  stats(): EchoStats;
  /** The microphone's sound is not continuous here (a mute, a reopen, a new stream): forgets the held samples and every overlap. */
  drop(): void;
  /** Forgets everything learned (the voice-mode session ended). */
  reset(): void;
}

const power = (block: Float32Array, length: number): number => {
  let sum = 0;
  for (let index = 0; index < length; index += 1) sum += (block[index] as number) ** 2;
  return sum / Math.max(1, length);
};

export function createEchoCanceller(): EchoCanceller {
  // Reference spectra of the last PARTITIONS frames (newest at `head`), and the filter, per partition.
  const xRe = new Float32Array(PARTITIONS * BINS);
  const xIm = new Float32Array(PARTITIONS * BINS);
  const wRe = new Float32Array(PARTITIONS * BINS);
  const wIm = new Float32Array(PARTITIONS * BINS);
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
  // The seed's least-squares fit over the two rings.
  const seedAuto = new Float64Array(SEED_TAPS);
  const seedCross = new Float64Array(SEED_TAPS);
  const seedMatrix = new Float64Array(SEED_TAPS * SEED_TAPS);
  /** The reference the seed fits against, read at the (fractional) read point: the newest sample last. */
  const seedRef = new Float64Array(SEED_SPAN + SEED_TAPS);
  let written = 0;
  // Decimated mic and reference for the delay estimate, and the window one search scores.
  const D_RING = 16_384;
  const decimatedMic = new Float32Array(D_RING);
  const decimatedRef = new Float32Array(D_RING);
  let decimated = 0;
  const windowMic = new Float32Array(WINDOW);
  const windowRef = new Float32Array(WINDOW);
  const prefixMic = new Float64Array(WINDOW + 1);
  const prefixRef = new Float64Array(WINDOW + 1);
  let searching = false;
  /** Where (in decimated samples) the evidence a search may use starts: a thrown-away filter's path is not evidence for the next. */
  let searchFrom = 0;
  let searchFilled = 0;
  let searchLags = 0;
  let searchNext = 0;
  let searchPerBlock = LAGS_PER_BLOCK;
  /** The running search is on a short window; and one such found nothing this stretch, so the next waits for half a window. */
  let searchShort = false;
  let shortFailed = false;
  let searchBest = 0;
  let searchScore = 0;

  // Input carried between calls.
  const pendingMic = new Float32Array(BLOCK);
  const pendingRef = new Float32Array(BLOCK);
  let pending = 0;
  /** How many of the held samples already went out: they were known to pass through (see `process`), so they never go out twice. */
  let ahead = 0;

  /** Where the reference is read from, samples before now (fractional while a drift is followed): `lag - PRE_ROLL`, never under 0. */
  let shift = 0;
  /** The delay believed now (samples, fractional): found, then carried along by the drift. */
  let lag = 0;
  let lagKnown = false;
  /**
   * ANCHORED. A seed fits the filter to the path AS IT IS, against the read point where it is (the search's 8-sample grain away from
   * `lag`, or a few ms when the delay stepped), so the filter, not `lag`, says where the echo is. The first measurement after a
   * seed therefore moves `lag` to what it measured and leaves the read point where the filter was fitted (`anchor`: samples the
   * read point is before `lag - PRE_ROLL`); slewing it there instead dragged a right filter off its path (c60: trust lost for good
   * a few blocks after a seed, the path unchanged). Only later moves of the delay move the read point.
   */
  let anchor = 0;
  let anchored = true;
  /** Samples of delay gained per sample played: the two clocks' difference. */
  let driftRate = 0;
  /** A correction still being spread over the next half second (samples of delay per sample played), and for how many samples more. */
  let slew = 0;
  let slewLeft = 0;
  let sinceFine = 0;
  const pointAt = new Float64Array(POINTS);
  const pointLag = new Float64Array(POINTS);
  let points = 0;
  /** The delay has held still over the last few measurements: it is measured less often. */
  let steady = false;
  const fineScores = new Float64Array(2 * FINE_REACH + 1);
  let measuring = false;
  /** The running measurement is a follow (wide and short, {@link FINE_REACH}), not the drift tracker's; and blocks lost since trust. */
  let following = false;
  let lostBlocks = 0;
  let fineEnd = 0;
  let fineCentre = 0;
  let fineEnergy = 0;
  let fineNext = 0;
  let soundSinceEstimate = 0;
  /** Reference sound a search waits for: {@link FIRST_ESTIMATE_BLOCKS}, then longer after each search that found nothing. */
  let searchWait = FIRST_ESTIMATE_BLOCKS;
  let soundBlocks = 0;
  /** Reference sound since the delay was found while the filter has not yet been trusted. */
  let unproven = 0;
  /** Blocks since the reference (as read, at the shift) last sounded, and since the reference as given did. */
  let silentRun = PARTITIONS + 1;
  let quiet = Number.MAX_SAFE_INTEGER;
  let erle = 1;
  let warm = false;
  let lowErleBlocks = 0;
  let divergedBlocks = 0;
  let lastEcho = 0;
  /** Filtered output is allowed: the last {@link TRUST_EARN} judged blocks found the estimate, none missed it since. */
  let trusted = false;
  let foundRun = 0;
  let seeds = 0;
  /** This filter has been trusted since it was last cleared: only a learned path can be lost. */
  let learned = false;
  // The slow evidence: <mic, y>, <y, y> and <mic, mic> per sample.
  let slowFound = 0;
  let slowEstimated = 0;
  let slowHeard = 0;

  const clearFilter = (): void => {
    xRe.fill(0);
    xIm.fill(0);
    wRe.fill(0);
    wIm.fill(0);
    previousX.fill(0);
    gain.fill(1);
    smoothedPower.fill(0);
    erle = 1;
    warm = false;
    lowErleBlocks = 0;
    divergedBlocks = 0;
    trusted = false;
    foundRun = 0;
    learned = false;
    slowFound = 0;
    slowEstimated = 0;
    slowHeard = 0;
  };
  const drop = (): void => {
    pending = 0;
    ahead = 0;
    previousE.fill(0);
    previousY.fill(0);
  };
  const reset = (): void => {
    clearFilter();
    drop();
    ring.fill(0);
    micRing.fill(0);
    decimatedMic.fill(0);
    decimatedRef.fill(0);
    written = 0;
    decimated = 0;
    searchFrom = 0;
    searching = false;
    shortFailed = false;
    shift = 0;
    lag = 0;
    lagKnown = false;
    anchor = 0;
    anchored = true;
    driftRate = 0;
    slew = 0;
    slewLeft = 0;
    sinceFine = 0;
    points = 0;
    steady = false;
    measuring = false;
    lostBlocks = 0;
    soundSinceEstimate = 0;
    searchWait = FIRST_ESTIMATE_BLOCKS;
    unproven = 0;
    soundBlocks = 0;
    silentRun = PARTITIONS + 1;
    quiet = Number.MAX_SAFE_INTEGER;
    lastEcho = 0;
    seeds = 0;
  };
  reset();

  const setLag = (next: number): void => {
    lag = next;
    shift = Math.max(driftRate === 0 ? 0 : MIN_SHIFT, lag - PRE_ROLL - anchor);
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

  /** The reference at a ring position that may fall between samples, through the same sinc as {@link readReference}. */
  const playedAt = (position: number): number => {
    let whole = Math.floor(position);
    let phase = Math.round((position - whole) * PHASES);
    if (phase === PHASES) {
      phase = 0;
      whole += 1;
    }
    if (phase === 0) return ring[whole & (RING - 1)] as number;
    let sum = 0;
    for (let tap = 0; tap < TAPS; tap += 1)
      sum += (SINC[phase * TAPS + tap] as number) * (ring[(whole - (TAPS / 2 - 1) + tap) & (RING - 1)] as number);
    return sum;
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

  /**
   * Starts a measurement of the delay at full rate around where it is believed to be (`follow`: wide and on the last moments only,
   * {@link FINE_REACH}); false where there is not enough sound yet.
   */
  const startMeasure = (follow = false): boolean => {
    const span = follow ? FINE_REACH : FINE_SPAN;
    const window = follow ? FOLLOW_WINDOW : FINE_WINDOW;
    const stride = follow ? FOLLOW_STRIDE : FINE_STRIDE;
    fineCentre = Math.round(lag);
    fineEnd = written;
    if (fineEnd < window + fineCentre + span + 8) return false;
    following = follow;
    fineEnergy = 0;
    for (let index = fineEnd - window; index < fineEnd; index += stride) {
      const m = micRing[index & (RING - 1)] as number;
      fineEnergy += m * m;
    }
    fineNext = 0;
    measuring = true;
    return true;
  };
  /** Scores the next {@link FINE_LAGS_PER_BLOCK} delays: `'busy'` until the last, then the delay (samples, fractional) or `undefined`. */
  const measureStep = (): number | undefined | 'busy' => {
    const span = following ? FINE_REACH : FINE_SPAN;
    const window = following ? FOLLOW_WINDOW : FINE_WINDOW;
    const stride = following ? FOLLOW_STRIDE : FINE_STRIDE;
    const scored = 2 * span + 1;
    const last = Math.min(scored - 1, fineNext + (following ? FOLLOW_LAGS_PER_BLOCK : FINE_LAGS_PER_BLOCK) - 1);
    for (let candidate = fineNext; candidate <= last; candidate += 1) {
      const delay = fineCentre - span + candidate;
      // A follow reaches under 0 when the delay is short, where `index - delay` is past the end of what is written (the ring
      // hands back sound from 2 s ago there); and no echo is heard before it is played, which the search never scores either.
      if (following && delay < 0) {
        fineScores[candidate] = 0;
        continue;
      }
      let dot = 0;
      let refEnergy = 0;
      for (let index = fineEnd - window; index < fineEnd; index += stride) {
        const r = ring[(index - delay) & (RING - 1)] as number;
        dot += (micRing[index & (RING - 1)] as number) * r;
        refEnergy += r * r;
      }
      fineScores[candidate] = Math.abs(dot) / Math.sqrt(refEnergy * fineEnergy + 1e-12);
    }
    fineNext = last + 1;
    if (fineNext < scored) return 'busy';
    measuring = false;
    let best = 0;
    for (let candidate = 1; candidate < scored; candidate += 1)
      if ((fineScores[candidate] as number) > (fineScores[best] as number)) best = candidate;
    const peak = fineScores[best] as number;
    if (peak < (following ? FOLLOW_SCORE : FINE_SCORE) || best === 0 || best === scored - 1) return undefined;
    const before = fineScores[best - 1] as number;
    const after = fineScores[best + 1] as number;
    const bend = before - 2 * peak + after;
    return fineCentre - span + best + (bend < 0 ? (0.5 * (before - after)) / bend : 0);
  };

  /**
   * Does the audio heard SINCE the follow's snapshot (which the measurement never saw, some 128 ms) agree with its jump? The
   * new delay must correlate as plainly as a follow demands, and better than the delay believed now, both over all of it and
   * over the newest {@link CONFIRM_NEWEST} samples.
   */
  const confirmed = (next: number): boolean => {
    const score = (delay: number, start: number): number => {
      let dot = 0;
      let heard = 0;
      let played = 0;
      for (let index = start; index < written; index += FOLLOW_STRIDE) {
        const m = micRing[index & (RING - 1)] as number;
        const r = ring[(index - delay) & (RING - 1)] as number;
        dot += m * r;
        heard += m * m;
        played += r * r;
      }
      return Math.abs(dot) / Math.sqrt(heard * played + 1e-12);
    };
    const agrees = (start: number): boolean => {
      const there = score(Math.round(next), start);
      // The delay believed now must be GONE from what was heard (a step moves the echo, it does not leave a copy behind): where it
      // is still as plain as a follow demands, the person is talking over an echo that has not moved, and what the follow found is
      // their voice matched by chance.
      const here = score(Math.round(lag), start);
      return there >= FOLLOW_SCORE && there > here && here < FOLLOW_SCORE;
    };
    return agrees(fineEnd) && agrees(written - CONFIRM_NEWEST);
  };

  /** One more measurement of the delay (as of the measurement's start): follow it, and from its slope over seconds learn the drift. */
  const track = (found: number): void => {
    // A delay that has moved since it was last still starts a fresh line, so the slope is of the move and not of the stillness before;
    // so does a re-fitted path a step away: a line across a step is a drift that is not there.
    if ((steady && Math.abs(found - lag) > FINE_STILL) || (!anchored && Math.abs(found - lag) > JUMP)) points = 0;
    if (points === POINTS) {
      pointAt.copyWithin(0, 1);
      pointLag.copyWithin(0, 1);
      points -= 1;
    }
    // A measurement is the delay over the window, so it belongs to the window's middle.
    pointAt[points] = fineEnd - FINE_WINDOW / 2;
    pointLag[points] = found;
    points += 1;
    steady = driftRate === 0 && points >= 6 && Math.abs(found - lag) <= FINE_STILL;
    // The delay now, by this one measurement; by the line through the last few once there are enough, which is steadier.
    let target = found + driftRate * (written - fineEnd + FINE_WINDOW / 2);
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
        const next = Math.abs(slope) < MIN_DRIFT ? 0 : driftRate === 0 ? slope : 0.5 * driftRate + 0.5 * slope;
        driftRate = next;
        // A delay that is being followed is a delay that is there: the back-off for an echo never found waits while it moves.
        if (next !== 0) unproven = 0;
        target = meanLag + (next === 0 ? 0 : slope * (written - meanAt));
        setLag(lag);
      }
    }
    if (!anchored) {
      // The first measurement since a seed: the filter is where it was fitted, so only the name of the delay moves ({@link anchor}).
      anchor += target - lag;
      lag = target;
      anchored = true;
      slewLeft = 0;
      return;
    }
    // What is left of the error is spread over the next measurement's interval, so the path never jumps under the filter.
    const error = SLEW_GAIN * (target - lag);
    slewLeft = Math.abs(error) > DEADBAND ? FINE_BLOCKS * BLOCK : 0;
    slew = slewLeft > 0 ? error / slewLeft : 0;
  };

  /**
   * The delay is `next` from now on: the reference is read there, the block in hand included, and the filter's history read
   * again at it, so the filter itself is kept (it is the room's path, now later or earlier). Called in `block` after `written`
   * counts the block in hand. A first delay has no history to read. `keepFilter` false (a search's large move) throws the path away.
   */
  const jumpTo = (next: number, keepFilter = true): void => {
    const first = !lagKnown;
    setLag(next);
    // With no drift followed the read point stays on a whole sample (the filter takes the fraction): read between samples, the
    // reference loses its top band and the filter's estimate is never found there.
    if (driftRate === 0) {
      shift = Math.round(shift);
      anchor = lag - PRE_ROLL - shift;
    }
    points = 0;
    steady = false;
    slewLeft = 0;
    sinceFine = 0;
    measuring = false;
    lostBlocks = 0;
    readReference(written - BLOCK);
    if (first) return;
    if (keepFilter) rehistory();
    else clearFilter();
  };

  /** Starts a search for the lag over the last 1.5 s (at least 256 ms of it); false when there is not enough of it yet. */
  const startSearch = (): boolean => {
    const filled = Math.min(WINDOW, decimated - searchFrom);
    if (filled < (shortFailed ? WINDOW / 2 : MIN_FILLED)) return false;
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
    searching = true;
    searchFilled = filled;
    searchLags = Math.min(Math.floor(MAX_LAG / DECIMATION), filled - MIN_OVERLAP);
    searchShort = filled < WINDOW / 2;
    const perBlock = Math.max(LAGS_PER_BLOCK, Math.floor((LAGS_PER_BLOCK * WINDOW) / filled));
    searchPerBlock = lagKnown ? Math.min(SHORT_LAGS_PER_BLOCK, perBlock) : perBlock;
    searchNext = 0;
    searchBest = 0;
    searchScore = 0;
    return true;
  };
  /** Scores the next {@link LAGS_PER_BLOCK} lags: `'busy'` until the last, then the lag (samples) or `undefined` for none. */
  const searchStep = (): number | undefined | 'busy' => {
    const filled = searchFilled;
    const last = Math.min(searchLags, searchNext + searchPerBlock - 1);
    for (let candidate = searchNext; candidate <= last; candidate += 1) {
      let dot = 0;
      for (let index = candidate; index < filled; index += 1)
        dot += (windowMic[index] as number) * (windowRef[index - candidate] as number);
      const refEnergy = (prefixRef[filled - candidate] as number) - (prefixRef[0] as number);
      const micEnergy = (prefixMic[filled] as number) - (prefixMic[candidate] as number);
      const score = Math.abs(dot) / Math.sqrt(refEnergy * micEnergy + 1e-12);
      if (score > searchScore) {
        searchScore = score;
        searchBest = candidate;
      }
    }
    searchNext = last + 1;
    if (searchNext <= searchLags) return 'busy';
    searching = false;
    return searchScore >= (searchShort ? SHORT_FOUND_SCORE : FOUND_SCORE) ? searchBest * DECIMATION : undefined;
  };

  /**
   * The reference history the filter multiplies, read again at the read point `shift` (a seed, or a FOLLOWED step: the filter is
   * kept and only what it is applied to moves). Called in `block` once the block in hand is counted in `written`.
   */
  const rehistory = (): void => {
    const moving = rate();
    // The frame of the block `ago` blocks back is [its previous block | it].
    smoothedPower.fill(0);
    for (let ago = 1; ago <= PARTITIONS; ago += 1) {
      const start = written - BLOCK - ago * BLOCK - shift;
      for (let index = 0; index < FRAME; index += 1)
        aRe[index] = playedAt(start - BLOCK + index + moving * (ago * BLOCK + 2 * BLOCK - index));
      aIm.fill(0);
      fft(aRe, aIm, false);
      const base = ((head + ago - 1) % PARTITIONS) * BINS;
      xRe.set(aRe.subarray(0, BINS), base);
      xIm.set(aIm.subarray(0, BINS), base);
      for (let bin = 0; bin < BINS; bin += 1)
        smoothedPower[bin] =
          (smoothedPower[bin] as number) + ((aRe[bin] as number) ** 2 + (aIm[bin] as number) ** 2) / PARTITIONS;
    }
    for (let index = 0; index < BLOCK; index += 1)
      previousX[index] = playedAt(written - 2 * BLOCK + index - shift + moving * (2 * BLOCK - index));
  };

  /**
   * SEEDED ({@link SEED_SPAN}): the filter becomes the least-squares path of {@link SEED_TAPS} taps around the found delay, over the
   * last span of microphone and reference, and the reference history it filters is rebuilt at the read point `shift`. Called in
   * `block` once the block in hand is counted in `written`; its reference at the read point is `xBlock`.
   */
  const seed = (found: number): void => {
    const span = Math.min(SEED_SPAN, (decimated - searchFrom) * DECIMATION);
    const first = Math.max(0, Math.min(PARTITIONS * BLOCK - SEED_TAPS, found - shift - SEED_BEFORE));
    const mask = RING - 1;
    // Read at the read point as the filter will read it: a followed drift makes `shift` fractional, and taps fitted a fraction of
    // a sample off never cancel the upper bands, so they would never be trusted.
    const moving = rate();
    const oldest = written - span - (SEED_TAPS - 1);
    for (let index = 0; index < span + SEED_TAPS - 1; index += 1)
      seedRef[index] = playedAt(oldest + index - first - shift + moving * (span + SEED_TAPS - 1 - index));
    seedAuto.fill(0);
    seedCross.fill(0);
    for (let position = 0; position < span; position += 1) {
      const heard = micRing[(written - span + position) & mask] as number;
      const at = position + SEED_TAPS - 1;
      const newest = seedRef[at] as number;
      for (let tap = 0; tap < SEED_TAPS; tap += 1) {
        const played = seedRef[at - tap] as number;
        seedCross[tap] = (seedCross[tap] as number) + heard * played;
        seedAuto[tap] = (seedAuto[tap] as number) + newest * played;
      }
    }
    const energy = seedAuto[0] as number;
    if (energy < span * SOUND_POWER) return;
    // (R + δI) h = p with R the reference's autocorrelation (Toeplitz), by Cholesky; δ keeps a narrow-band reply well posed.
    for (let row = 0; row < SEED_TAPS; row += 1)
      for (let column = 0; column < SEED_TAPS; column += 1)
        seedMatrix[row * SEED_TAPS + column] =
          (seedAuto[Math.abs(row - column)] as number) + (row === column ? 1e-3 * energy : 0);
    for (let column = 0; column < SEED_TAPS; column += 1) {
      for (let row = column; row < SEED_TAPS; row += 1) {
        let sum = seedMatrix[row * SEED_TAPS + column] as number;
        for (let k = 0; k < column; k += 1)
          sum -= (seedMatrix[row * SEED_TAPS + k] as number) * (seedMatrix[column * SEED_TAPS + k] as number);
        if (row === column) {
          if (!(sum > 0)) return;
          seedMatrix[row * SEED_TAPS + column] = Math.sqrt(sum);
        } else seedMatrix[row * SEED_TAPS + column] = sum / (seedMatrix[column * SEED_TAPS + column] as number);
      }
    }
    for (let row = 0; row < SEED_TAPS; row += 1) {
      let sum = seedCross[row] as number;
      for (let k = 0; k < row; k += 1) sum -= (seedMatrix[row * SEED_TAPS + k] as number) * (seedCross[k] as number);
      seedCross[row] = sum / (seedMatrix[row * SEED_TAPS + row] as number);
    }
    for (let row = SEED_TAPS - 1; row >= 0; row -= 1) {
      let sum = seedCross[row] as number;
      for (let k = row + 1; k < SEED_TAPS; k += 1)
        sum -= (seedMatrix[k * SEED_TAPS + row] as number) * (seedCross[k] as number);
      seedCross[row] = sum / (seedMatrix[row * SEED_TAPS + row] as number);
    }
    // New taps owe nothing to the old ones' evidence: trust is earned again from TRUST_EARN found blocks of their own.
    trusted = false;
    foundRun = 0;
    seeds += 1;
    anchored = false;
    // The taps into the partitions they fall in (a partition is BLOCK taps, the first half of its frame).
    wRe.fill(0);
    wIm.fill(0);
    for (let partition = first >> 8; partition <= (first + SEED_TAPS - 1) >> 8; partition += 1) {
      aRe.fill(0);
      aIm.fill(0);
      for (let tap = 0; tap < SEED_TAPS; tap += 1)
        if ((first + tap) >> 8 === partition) aRe[(first + tap) & (BLOCK - 1)] = seedCross[tap] as number;
      fft(aRe, aIm, false);
      wRe.set(aRe.subarray(0, BINS), partition * BINS);
      wIm.set(aIm.subarray(0, BINS), partition * BINS);
    }
    rehistory();
  };

  /**
   * Is the filter's estimate (`yBlock`, made before it learned from this block) in THIS block of the microphone? `'none'` when the
   * estimate is too small to say, `'missing'` when subtracting it would not take out what real echo would, `'found'` when it does,
   * in the whole block and in every band that carries a share of it ({@link FOUND_WHOLE}).
   */
  const judge = (
    mic: Float32Array,
    micPower: number,
    echoPower: number,
    leftPower: number,
  ): 'found' | 'missing' | 'none' => {
    if (echoPower < SILENT_POWER || echoPower < NEGLIGIBLE * micPower) return 'none';
    if (leftPower > FOUND_WHOLE * micPower) return 'missing';
    // The microphone and the estimate in one transform (real and imaginary), zero-padded.
    for (let index = 0; index < BLOCK; index += 1) {
      aRe[index] = mic[index] as number;
      aIm[index] = yBlock[index] as number;
      aRe[BLOCK + index] = 0;
      aIm[BLOCK + index] = 0;
    }
    fft(aRe, aIm, false);
    let estimated = 0;
    for (let bin = 1; bin < BINS; bin += 1) {
      const mirror = (FRAME - bin) % FRAME;
      estimated +=
        ((aIm[bin] as number) + (aIm[mirror] as number)) ** 2 + ((aRe[bin] as number) - (aRe[mirror] as number)) ** 2;
    }
    let bands = 0;
    for (let band = 0; band + 1 < BAND_EDGES.length; band += 1) {
      let heard = 0;
      let mine = 0;
      let left = 0;
      for (let bin = BAND_EDGES[band] as number; bin < (BAND_EDGES[band + 1] as number); bin += 1) {
        const mirror = (FRAME - bin) % FRAME;
        const zr = aRe[bin] as number;
        const zi = aIm[bin] as number;
        const mr = aRe[mirror] as number;
        const mi = aIm[mirror] as number;
        // M = (Z + conj(Z[-k])) / 2, Y = (Z - conj(Z[-k])) / 2i; the sums below are 4× theirs, which the ratios do not see.
        const micRe = zr + mr;
        const micIm = zi - mi;
        const yRe2 = zi + mi;
        const yIm2 = mr - zr;
        heard += micRe * micRe + micIm * micIm;
        mine += yRe2 * yRe2 + yIm2 * yIm2;
        left += (micRe - yRe2) ** 2 + (micIm - yIm2) ** 2;
      }
      if (mine < BAND_SHARE * estimated) continue;
      if (left > FOUND_BAND * heard) return 'missing';
      bands += 1;
    }
    if (bands < FOUND_BANDS) return 'none';
    for (let start = 0; start < BLOCK; start += SLICE) {
      let heard = 0;
      let left = 0;
      for (let index = start; index < start + SLICE; index += 1) {
        heard += (mic[index] as number) ** 2;
        left += (eBlock[index] as number) ** 2;
      }
      if (left > FOUND_SLICE * heard + SLICE * SILENT_POWER) return 'none';
    }
    return 'found';
  };

  /** One block into `outBlock`. Returns the expected echo RMS left in it. */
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
    const micPower = power(mic, BLOCK);
    const givenPower = power(ref, BLOCK);
    quiet = givenPower >= SILENT_POWER ? 0 : quiet + 1;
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
      unproven = lagKnown && !learned ? unproven + 1 : 0;
      if (unproven >= UNPROVEN_BLOCKS) {
        // Never found in the microphone: no echo after all. The filter goes, and the next search waits longer.
        clearFilter();
        lagKnown = false;
        points = 0;
        steady = false;
        slewLeft = 0;
        measuring = false;
        searchFrom = decimated;
        soundSinceEstimate = 0;
        searchWait = Math.min(RECHECK_BLOCKS, 2 * searchWait);
        unproven = 0;
      }
      // Too little window yet (a stretch just began): it asks again on the next block, which costs nothing until it is enough. A
      // known delay is rechecked every 5 s while trusted, and searched for as a new one while not (the next reply's clocks may have
      // moved it by a few ms, which a learned filter does not survive).
      if (!searching && soundSinceEstimate >= (lagKnown && trusted ? RECHECK_BLOCKS : searchWait)) startSearch();
    }
    if (searching) {
      const result = searchStep();
      if (result === undefined && searchShort) {
        // A short window that found nothing (a reverberant room spreads the echo past its bar): no back-off, the next search runs
        // as soon as half a window has sounded, on the full bar, as it would have with no short first look.
        shortFailed = true;
      } else if (result === undefined) {
        // Nothing found (no echo to find): wait twice as long as last time, so a clean microphone costs next to nothing.
        soundSinceEstimate = 0;
        searchWait = Math.min(RECHECK_BLOCKS, searchWait === FIRST_ESTIMATE_BLOCKS ? RETRY_BLOCKS : 2 * searchWait);
      } else if (result !== 'busy') {
        soundSinceEstimate = 0;
        // A delay already followed stays as followed, and a trusted filter is the evidence that it is right. A first delay, or an
        // untrusted one the search finds stepped elsewhere ({@link JUMP}), is the search's reading; the filter moves WITH the read
        // point (the room's path is the same, only later or earlier). A move of the read point past {@link LAG_RESET} is still the
        // search's old reset: a search that finds a far delay (while someone talks over the reply) is not evidence that the path
        // is the same, and a filter kept across it is discarded again later, which is slower than clearing it now.
        const moved = !lagKnown || (!trusted && Math.abs(result - lag) > JUMP);
        if (moved) {
          const reset = lagKnown && Math.abs(Math.max(0, result - PRE_ROLL) - shift) > LAG_RESET;
          // The seed below fits the filter at the new read point: nothing of an old anchor carries over.
          anchor = 0;
          jumpTo(result, !reset);
        }
        lagKnown = true;
        // Not trusted (a fresh filter, one that never earned it, or a reply whose delay moved): it starts from the path found now.
        if (!trusted) seed(result);
      }
    }
    if (lagKnown && sounds) {
      sinceFine += 1;
      // A filter that held the path and lost it: the delay probably stepped, so it is FOLLOWED (see {@link FINE_REACH}).
      lostBlocks = learned && !trusted ? lostBlocks + 1 : 0;
      // The drift tracker's own measurement comes first, so a filter still learning a drift is never starved of it.
      if (!measuring && !searching && sinceFine >= FINE_BLOCKS * (steady ? FINE_RARE : 1) && startMeasure())
        sinceFine = 0;
      else if (!measuring && lostBlocks >= FOLLOW_WAIT && startMeasure(true)) lostBlocks = FOLLOW_WAIT - FOLLOW_RETRY;
    }
    if (measuring) {
      const found = measureStep();
      if (found !== 'busy' && found !== undefined) {
        // A follow that found a step (more than any drift could move it): jumped to, the filter kept. Anything under a step is the
        // drift tracker's, from its own long measurements: a short window's reading would bend the drift line.
        if (!following) track(found);
        else if (Math.abs(found - lag) > JUMP && confirmed(found)) {
          jumpTo(found);
          if (!trusted) seed(found);
          // What the search had heard is of the old delay: it starts from the step, and any search under way is dropped.
          searching = false;
          searchFrom = decimated;
          soundSinceEstimate = 0;
        }
      }
    }
    if (!lagKnown) {
      // No echo found (yet, or since a path was thrown away): nothing could be trusted, so nothing is filtered or learned and only
      // the delay search runs, ever more rarely while it finds nothing. A clean microphone costs next to nothing.
      outBlock.set(mic.subarray(0, BLOCK));
      previousE.set(mic.subarray(0, BLOCK));
      previousY.fill(0);
      previousX.set(xBlock);
      return 0;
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
    let outPower = 0;
    let echoPower = 0;
    let crossPower = 0;
    for (let index = 0; index < BLOCK; index += 1) {
      const estimateAt = aRe[BLOCK + index] as number;
      const heard = mic[index] as number;
      const left = heard - estimateAt;
      yBlock[index] = estimateAt;
      eBlock[index] = left;
      outPower += left * left;
      echoPower += estimateAt * estimateAt;
      crossPower += heard * estimateAt;
    }
    outPower /= BLOCK;
    echoPower /= BLOCK;
    crossPower /= BLOCK;

    // Is the estimate in THIS block, before anything is taken out of it? Missing once, trust is gone until earned again; earned
    // only by blocks in a row where it is found, on a path the delay search found since the last filter was thrown away.
    const found = judge(mic, micPower, echoPower, outPower);
    if (found === 'missing') trusted = false;
    foundRun = found === 'found' && lagKnown ? foundRun + 1 : 0;
    if (foundRun >= TRUST_EARN) trusted = true;
    // The path the filter holds is back: a follow still being scored measured what was heard while it was not.
    if (trusted && following) measuring = false;
    if (trusted && !learned) {
      // A real path: the back-off is over.
      learned = true;
      searchWait = FIRST_ESTIMATE_BLOCKS;
    }
    slowFound += TRUST_SLOW * (crossPower - slowFound);
    slowEstimated += TRUST_SLOW * (echoPower - slowEstimated);
    slowHeard += TRUST_SLOW * (micPower - slowHeard);
    // A learned path that is no longer in the microphone (headphones, the browser took the echo out, a new delay) is thrown away.
    const discard = learned && slowEstimated > LOSE_LEVEL * slowHeard && slowFound < TRUST_OFF * slowEstimated;

    // The live ERLE: only on blocks that carry echo and no near end (the output is below the echo the filter claims).
    if (echoPower > 1e-6 && outPower < echoPower) {
      const ratio = Math.min(ERLE_MAX, Math.max(ERLE_MIN, micPower / Math.max(outPower, 1e-12)));
      erle = Math.min(ERLE_MAX, Math.max(ERLE_MIN, (1 - ERLE_ALPHA) * erle + ERLE_ALPHA * ratio));
    }
    const erleDb = 10 * Math.log10(erle);
    if (sounds && outPower > 4 * micPower) divergedBlocks += 1;
    else divergedBlocks = 0;
    lowErleBlocks = warm && sounds && erleDb < REWARM_ERLE ? lowErleBlocks + 1 : 0;
    // A warm filter whose ERLE has stayed under 3 dB for two seconds, or any filter that has made things worse for half a second, goes.
    const lost = (warm && lowErleBlocks >= WARM_BLOCKS) || divergedBlocks >= DIVERGED_BLOCKS;
    soundBlocks = lost ? 0 : soundBlocks;
    if (discard || lost) {
      // The path is not what the filter learned: this block is the microphone, and the filter starts again on a path searched afresh.
      clearFilter();
      lag = 0;
      shift = 0;
      anchor = 0;
      anchored = true;
      lagKnown = false;
      points = 0;
      steady = false;
      slewLeft = 0;
      measuring = false;
      searching = false;
      searchFrom = decimated;
      soundSinceEstimate = 0;
      outBlock.set(mic.subarray(0, BLOCK));
      previousE.set(mic.subarray(0, BLOCK));
      previousY.fill(0);
      return 0;
    }

    // Adapt: NLMS per bin, the gradient constrained to the first block in time.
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
      const binPower = er * er + ei * ei;
      const echoSpectrum = (yr * yr + yi * yi) / erle;
      const wanted = binPower > 0 ? Math.max(GAIN_FLOOR * GAIN_FLOOR, 1 - (OVER * echoSpectrum) / binPower) : 1;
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
      gain[bin] = target >= before ? target : 0.5 * before + 0.5 * target;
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
    let leftOnEstimate = 0;
    for (let index = 0; index < BLOCK; index += 1) {
      const value = bRe[BLOCK + index] as number;
      outBlock[index] = value;
      finalPower += value * value;
      leftOnEstimate += value * (yBlock[index] as number);
    }
    // Untrusted, not found in this block, or louder than what the microphone heard: the block is the microphone, bit for bit, and
    // no echo is claimed in it (barge-in keeps the bar it has with no canceller).
    const filtered = trusted && found === 'found' && finalPower / BLOCK <= micPower;
    if (!filtered) outBlock.set(mic.subarray(0, BLOCK));

    // Warm: two seconds of reference sound, and the filter takes out 10 dB.
    if (!warm && soundBlocks >= WARM_BLOCKS && erleDb >= WARM_ERLE) warm = true;
    // Filtered: only the echo still IN the output, never the part taken out. That is the output's share along the estimate
    // (|<out, y>| / |y|): echo the filter left is that estimate scaled, while a person's voice is not the reply and projects onto it
    // only by chance (about 1/16 of their level on a block), so their own voice never raises the bar they must clear.
    return filtered ? Math.abs(leftOnEstimate / BLOCK) / Math.sqrt(echoPower) : 0;
  };
  return {
    process(mic, ref, suspended = false) {
      const length = Math.min(mic.length, ref.length);
      if (suspended) {
        // THE OUTPUT IS PAUSED, NOT IDLE: nothing it plays can echo, so the microphone (and what was held) goes out untouched, but
        // nothing learned is lost. The delay, the filter, the search window and the counts that drop an unproven delay or end a
        // stretch stand still; the reply carries on from the same timeline when the output runs again.
        const out = new Float32Array(pending - ahead + length);
        out.set(pendingMic.subarray(ahead, pending), 0);
        out.set(mic.subarray(0, length), pending - ahead);
        pending = 0;
        ahead = 0;
        previousE.fill(0);
        previousY.fill(0);
        lastEcho = 0;
        points = 0;
        return { out, echo: 0 };
      }
      const idle =
        quiet > TAIL + Math.ceil(shift / BLOCK) &&
        power(ref, length) < SILENT_POWER &&
        (pending === 0 || power(pendingRef, pending) < SILENT_POWER);
      if (idle) {
        // Nothing is playing and nothing can still be echoing: what was held goes out first, then the microphone, untouched.
        const out = new Float32Array(pending - ahead + length);
        out.set(pendingMic.subarray(ahead, pending), 0);
        out.set(mic.subarray(0, length), pending - ahead);
        for (let index = 0; index < pending + length; index += 1) {
          ring[(written + index) & (RING - 1)] = 0;
          micRing[(written + index) & (RING - 1)] = (
            index < pending ? pendingMic[index] : mic[index - pending]
          ) as number;
        }
        written += pending + length;
        carry(pending + length);
        measuring = false;
        points = 0;
        pending = 0;
        ahead = 0;
        decimated = 0;
        searchFrom = 0;
        searching = false;
        shortFailed = false;
        previousE.fill(0);
        previousY.fill(0);
        lastEcho = 0;
        return { out, echo: 0 };
      }
      // At most everything not yet out: the held samples that have not gone ahead, and the call's own.
      const out = new Float32Array(pending - ahead + length);
      let made = 0;
      let blocks = 0;
      let echo = 0;
      for (let index = 0; index < length; index += 1) {
        const m = mic[index] as number;
        const r = ref[index] as number;
        pendingMic[pending] = Number.isFinite(m) ? m : 0;
        pendingRef[pending] = Number.isFinite(r) ? r : 0;
        pending += 1;
        if (pending < BLOCK) continue;
        pending = 0;
        echo = Math.max(echo, block(pendingMic, pendingRef));
        blocks += 1;
        // What went ahead was this same microphone (the block was known to pass through), so only the rest goes out now.
        out.set(outBlock.subarray(ahead), made);
        made += BLOCK - ahead;
        ahead = 0;
      }
      // PASSED THROUGH AT ONCE. The next block can be filtered only if the filter is trusted, or earns it in that very block (from
      // one found block short of it). Otherwise that block is the microphone bit for bit, so its samples held so far go out now,
      // not a block later: the encoder and barge-in get them in the same callback they would with no canceller. They stay held
      // for the filter to learn from, and are never sent twice.
      if (!trusted && foundRun < TRUST_EARN - 1 && pending > ahead) {
        out.set(pendingMic.subarray(ahead, pending), made);
        made += pending - ahead;
        ahead = pending;
      }
      if (blocks > 0) lastEcho = echo;
      return { out: made === out.length ? out : out.slice(0, made), echo: lastEcho };
    },
    stats: () => ({
      erleDb: 10 * Math.log10(erle),
      delayMs: (lag / ECHO_RATE) * 1000,
      warm: trusted && warm,
      seeds,
    }),
    drop,
    reset,
  };
}
