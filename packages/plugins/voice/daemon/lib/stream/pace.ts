/**
 * THE SPEED OF THE REPLY VOICE, as measured, not as named. A voice that makes one second of speech in more than one second of work
 * can never keep up with its own playback: every piece after the first arrives late and the person hears a hole in the middle of the
 * sentence. That is true of the slow (WebAssembly) engine, but also of the fast engine on a computer that is small (one thread) or
 * busy, so what counts is the measured seconds of work for one second of speech over the last pieces, never the engine's name.
 *
 * The verdict changes with a margin (it enters at {@link SLOW_ABOVE}, it leaves at {@link FAST_BELOW}), so it does not flip at every
 * piece. Measured (docs/voice/reply-voice.md, "Why the voice breaks"): the fast engine makes a second of speech in 0.3 to 0.65 s on
 * four processors, 0.93 on a four-core ARM computer with two threads; the slow one in 2.5 s; the fast one with all but one core busy
 * in more. Pure and total: no clock, no engine.
 */

/** Slower than this (seconds of work per second of speech) a line is made whole before it plays. */
export const SLOW_ABOVE = 0.9;
/** Quicker than this a slow verdict is lifted: the margin below {@link SLOW_ABOVE} that stops a flip at every piece. */
export const FAST_BELOW = 0.7;
/** How many of the latest pieces the speed is read over. */
export const PACE_PIECES = 4;

export interface Pace {
  /** One piece was made: `workMs` of work for `audioMs` of speech. A piece with no sound says nothing. */
  note(workMs: number, audioMs: number): void;
  /** Whether the voice is slower than speech now; `undefined` before anything was measured (a stream then behaves as it always did). */
  slow(): boolean | undefined;
  /** Seconds of work for one second of speech over the latest pieces; `undefined` before any. */
  ratio(): number | undefined;
}

export function createPace(): Pace {
  const latest: { readonly workMs: number; readonly audioMs: number }[] = [];
  let verdict: boolean | undefined;
  const ratio = (): number | undefined => {
    const audio = latest.reduce((sum, piece) => sum + piece.audioMs, 0);
    return audio > 0 ? latest.reduce((sum, piece) => sum + piece.workMs, 0) / audio : undefined;
  };
  return {
    note(workMs, audioMs) {
      if (!(audioMs > 0) || !(workMs >= 0)) return;
      latest.push({ workMs, audioMs });
      if (latest.length > PACE_PIECES) latest.shift();
      const now = ratio();
      if (now === undefined) return;
      if (now > SLOW_ABOVE) verdict = true;
      else if (now < FAST_BELOW) verdict = false;
      else verdict ??= false;
    },
    slow: () => verdict,
    ratio,
  };
}
