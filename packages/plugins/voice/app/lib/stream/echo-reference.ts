import { STREAM_SAMPLE_RATE } from '../../../contract/index.ts';
import { createEchoCanceller, type EchoCanceller } from './echo-canceller.ts';

/**
 * THE PAGE'S ONE PLAYED-SOUND TIMELINE (voice echo plan, PR A). Everything the voice-mode player schedules is noted here with the
 * moment of the OUTPUT context it was scheduled for; the microphone asks, per block, for what was playing when the block was
 * heard and gets it cancelled (`echo-canceller.ts`). One timeline and ONE canceller for the page, kept across replies, so the
 * filter's warm-up is paid once per session, not once per reply.
 *
 * THE CLOCKS. The microphone has its own AudioContext, the player another. Each context's `getOutputTimestamp()` pairs one of its
 * own times with a `performance.now()` reading, so both map onto the same wall clock without the main thread's jitter entering;
 * where a context cannot say (a narrowed one, an old browser) `currentTime - outputLatency` read now stands in. What is still
 * unknown (the input latency, a Bluetooth speaker) is the canceller's delay estimator's to find, within 500 ms.
 *
 * IT BELONGS TO THE VOICE-MODE SESSION ({@link echoSession}): only the voice-mode microphone cancels with it (`voiceModeMic`), the
 * microphone tells it where its sound is not continuous ({@link EchoReference.drop}: a mute, a reopen, a stream's start and end), and
 * the session's end forgets the played sound and everything the canceller learned. Played sound is kept {@link KEEP_S} seconds
 * whether or not the microphone asks (it may be muted, or the page hidden), so it never grows with a reply nobody cancels against.
 *
 * Only counts are ever reported, at the end of a reply (to {@link echoSession}'s listener): never audio, never words.
 */

/** The slice of an AudioContext the clock mapping reads. */
export interface ClockContext {
  readonly currentTime: number;
  /** Seconds between a sample being scheduled and the person hearing it; absent where the browser does not say. */
  readonly outputLatency?: number;
  /** `running` while sound is rendered; a suspended output plays nothing, so nothing of it can echo. */
  readonly state?: string;
  getOutputTimestamp?(): { readonly contextTime?: number; readonly performanceTime?: number };
}

export interface EchoReference {
  /** A piece of the reply was scheduled: `samples` (16 kHz) start at `at`, seconds on the output context's clock. */
  note(samples: Float32Array, at: number): void;
  /** The player stopped: nothing scheduled at or after `at` (output seconds) will play. */
  cut(at: number): void;
  /** Told the counts of each reply as it ends; returns the call that stops listening. */
  onReplyEnd(listener: (counts: EchoCounts) => void): () => void;
  /** The output context the sound is scheduled on (the page's one output); `undefined` when there is none. */
  bind(output: ClockContext | undefined): void;
  /**
   * One block of the microphone (16 kHz), heard from `playbackTime` on `micContext` (its `currentTime` when not given): the
   * block less what the page was playing at that moment, and the echo still expected in it (`echo-canceller.ts`).
   */
  cancel(
    block: Float32Array,
    micContext: ClockContext,
    playbackTime?: number,
  ): { readonly out: Float32Array; readonly echo: number };
  /** The microphone's sound is not continuous here (a mute, a reopen, a stream's start or end): nothing held crosses it. */
  drop(): void;
  /**
   * The delay (ms) the canceller has CONVERGED on between what this timeline says was playing and what the microphone heard: the
   * part of the echo path the clocks miss (element buffering, an output latency the browser does not report, the input side).
   * `undefined` until its filter is warm (trusted and cancelling), so a chance correlation is never taken for a path.
   */
  delayMs(): number | undefined;
  /** The voice-mode session ended: the played sound and everything the canceller learned are forgotten. */
  reset(): void;
}

/** What the microphone needs of the timeline: the page's, or a suite's stand-in. */
export type MicEcho = Pick<EchoReference, 'cancel' | 'drop'>;

/** What a reply's end says of the canceller: numbers only. */
interface EchoCounts {
  readonly erleDb: number;
  readonly delayMs: number;
  readonly warm: boolean;
}

export interface EchoReferenceOptions {
  readonly canceller?: EchoCanceller;
  /** Milliseconds, monotonic; `performance.now()` unless a suite gives its own. */
  readonly now?: () => number;
}

/** Played sound is kept this long after it was due, seconds. */
const KEEP_S = 3;
/** A reply has ended when this long has passed with nothing playing. */
const ENDED_S = 0.5;
/**
 * Two clock readings this close (samples) are the same moment, up to the clocks' own jitter: the timeline stays continuous and
 * the read point does not move at all. Main-thread reads of two contexts' clocks step by 6–9 ms from block to block (measured,
 * c60), and a filter whose read point moves that much every 128 ms never converges. Following them even slowly does not help: a
 * read point that glides moves by a whole sample every few hundred milliseconds, and each such step undoes a filter that had taken
 * 40 dB out (measured in Chrome, c60 seed). Where the read point sits within the jitter is the canceller's delay search's to find;
 * a real jump (a resumed output, a new device, clocks drifted 30 ms apart) re-anchors at once.
 */
const JITTER = Math.round(0.03 * STREAM_SAMPLE_RATE);

interface Piece {
  readonly from: number;
  readonly samples: Float32Array;
}

export function createEchoReference(options: EchoReferenceOptions = {}): EchoReference {
  const canceller = options.canceller ?? createEchoCanceller();
  const now = options.now ?? ((): number => performance.now());
  const listeners = new Set<(counts: EchoCounts) => void>();
  let pieces: Piece[] = [];
  let output: ClockContext | undefined;
  /** Where the next block should start if the clocks agree: the end of the last block. */
  let expected: number | undefined;
  /**
   * Where (samples, on the output's timeline) the output stood while it was suspended: its clock stops there, so a microphone block
   * that maps before it was heard (in part) while nothing played, and is not compared with what played before the pause.
   */
  let frozen: number | undefined;
  /** Sound was noted since the last report. */
  let unreported = false;
  let lastEnd = 0;

  const finish = (): void => {
    if (!unreported) return;
    unreported = false;
    const stats = canceller.stats();
    const counts = { erleDb: Math.round(stats.erleDb * 10) / 10, delayMs: Math.round(stats.delayMs), warm: stats.warm };
    for (const listener of listeners) listener(counts);
  };

  /** One context's own time paired with a wall-clock reading. */
  const stamp = (context: ClockContext): { contextTime: number; performanceTime: number } => {
    const given = context.getOutputTimestamp?.();
    if (
      given?.contextTime !== undefined &&
      given.performanceTime !== undefined &&
      Number.isFinite(given.contextTime) &&
      Number.isFinite(given.performanceTime) &&
      given.performanceTime > 0
    )
      return { contextTime: given.contextTime, performanceTime: given.performanceTime };
    return { contextTime: context.currentTime - (context.outputLatency ?? 0), performanceTime: now() };
  };

  /** Where on the output's timeline (samples) the microphone block began, and the output's own stamp; `undefined` when a clock says nothing usable. */
  const place = (
    out: ClockContext,
    micContext: ClockContext,
    length: number,
    playbackTime: number | undefined,
  ): { measured: number; out: { contextTime: number; performanceTime: number } } | undefined => {
    // The block's first sample was captured about two blocks before its playback time (a ScriptProcessor's buffering).
    const micTime = (playbackTime ?? micContext.currentTime) - (2 * length) / STREAM_SAMPLE_RATE;
    const mic = stamp(micContext);
    const wall = mic.performanceTime + (micTime - mic.contextTime) * 1000;
    const heard = stamp(out);
    const measured = (heard.contextTime + (wall - heard.performanceTime) / 1000) * STREAM_SAMPLE_RATE;
    return Number.isFinite(measured) ? { measured, out: heard } : undefined;
  };

  /** Drops what ended more than {@link KEEP_S} before `point` (samples on the output's timeline). */
  const prune = (point: number): void => {
    pieces = pieces.filter(piece => piece.from + piece.samples.length > point - KEEP_S * STREAM_SAMPLE_RATE);
  };

  return {
    note(samples, at) {
      if (samples.length === 0 || !Number.isFinite(at)) return;
      const from = Math.round(at * STREAM_SAMPLE_RATE);
      // Bounded by time whether or not the microphone asks: by the output's clock, or by the newest sound when there is none.
      prune(output === undefined ? from : output.currentTime * STREAM_SAMPLE_RATE);
      pieces.push({ from, samples });
      lastEnd = Math.max(lastEnd, from + samples.length);
      unreported = true;
    },
    cut(at) {
      const point = Math.round(at * STREAM_SAMPLE_RATE);
      pieces = pieces.flatMap(piece => {
        if (piece.from >= point) return [];
        const keep = point - piece.from;
        return keep >= piece.samples.length
          ? [piece]
          : [{ from: piece.from, samples: piece.samples.subarray(0, keep) }];
      });
      lastEnd = Math.min(lastEnd, point);
      finish();
    },
    onReplyEnd(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    bind(next) {
      output = next;
      expected = undefined;
      frozen = undefined;
    },
    cancel(block, micContext, playbackTime) {
      const length = block.length;
      const reference = new Float32Array(length);
      // A PAUSE IS NOT IDLE. A suspended output (the player paused the reply) plays nothing, but the reply goes on from the same
      // point: the canceller passes the microphone through and keeps everything it learned, and the timeline keeps its place.
      if (output?.state === 'suspended' || output?.state === 'interrupted') {
        frozen = stamp(output).contextTime * STREAM_SAMPLE_RATE;
        return canceller.process(block, reference, true);
      }
      const mapped = output?.state === 'running' ? place(output, micContext, length, playbackTime) : undefined;
      if (output !== undefined && mapped !== undefined && frozen !== undefined) {
        // Captured (in part) before the output ran again: still the pause. Bounded: a block a second past it is not.
        if (mapped.measured < frozen && frozen - mapped.measured < STREAM_SAMPLE_RATE)
          return canceller.process(block, reference, true);
        frozen = undefined;
      }
      if (output !== undefined && mapped !== undefined) {
        const { measured, out } = mapped;
        const gap = expected === undefined ? Number.POSITIVE_INFINITY : measured - expected;
        const start = Math.abs(gap) < JITTER && expected !== undefined ? expected : measured;
        expected = start + length;
        const first = Math.round(start);
        for (const piece of pieces) {
          const lo = Math.max(first, piece.from);
          const hi = Math.min(first + length, piece.from + piece.samples.length);
          if (hi > lo) reference.set(piece.samples.subarray(lo - piece.from, hi - piece.from), lo - first);
        }
        const heardNow = (out.contextTime + (now() - out.performanceTime) / 1000) * STREAM_SAMPLE_RATE;
        prune(heardNow);
        if (unreported && heardNow > lastEnd + ENDED_S * STREAM_SAMPLE_RATE) finish();
      } else expected = undefined;
      return canceller.process(block, reference);
    },
    delayMs() {
      const stats = canceller.stats();
      return stats.warm ? stats.delayMs : undefined;
    },
    drop() {
      expected = undefined;
      frozen = undefined;
      canceller.drop();
    },
    reset() {
      pieces = [];
      lastEnd = 0;
      unreported = false;
      expected = undefined;
      frozen = undefined;
      canceller.reset();
    },
  };
}

/** The page's one timeline (like `media-output.ts`'s `shared`): the voice-mode player notes into it, the microphone cancels with it. */
export const echoReference: EchoReference = createEchoReference();

/**
 * One voice-mode session's hold on the timeline: `onCounts` is told each reply's counts while it lasts, and its end forgets
 * everything (call the returned function). Shaped for a React effect.
 */
export function echoSession(
  onCounts: (counts: EchoCounts) => void,
  reference: EchoReference = echoReference,
): () => void {
  const stop = reference.onReplyEnd(onCounts);
  return () => {
    stop();
    reference.reset();
  };
}
