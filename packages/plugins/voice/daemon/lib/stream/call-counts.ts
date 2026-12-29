/**
 * THE LINE OF COUNTS at the end of a call: how the reply sounded, in numbers only, so next time we KNOW instead of guessing which of the
 * voice, the way or a busy computer made a call break. No word of the talk, no name, no id of a person or a chat. Pure: the stream hands
 * it the moments.
 *
 * A HOLE is what the person HEARS, so it is counted on the PAGE, by the time of playing on the page's own audio clock (`play-counts.ts`):
 * the machine sends sound up to two seconds ahead, so what it can see (when a unit left) says nothing of when the person heard a hole. The
 * page tells the machine its totals in a `played` frame (`contract/stream-lines.ts`); a call that never got one (an older page, a phone
 * that slept, a page closed in the call) and a page that says it did not hear the call whole (`unseen`) give NOT KNOWN, never 0. A report
 * covers only the sound sent before it: sound that goes down after the last report makes the holes not known again until a later report.
 */

/** What the page heard of the holes, or `undefined`: not known. */
export interface HeardHoles {
  /** Holes INSIDE a line (between its pieces, where the voice was late), how many, the longest and their sum, ms. */
  readonly gaps: number;
  readonly longestGapMs: number;
  readonly gapMs: number;
  /** Pauses BETWEEN two lines of a reply (the next line was not ready when the last one ran out): how many and their sum, ms. */
  readonly pauses: number;
  readonly pauseMs: number;
}

export interface CallCounts {
  /** Lines made whole, and pieces made. */
  readonly lines: number;
  readonly pieces: number;
  /** Seconds of work for one second of speech (heard, at the pace asked) over the whole call (0 when nothing was made). */
  readonly speed: number;
  /** The fastest pace the reply was asked at (1 is normal speed; 0 when no sound was made). */
  readonly pace: number;
  /** Which engine spoke (`native`, `wasm`, `elevenlabs`), or `none` when no sound was made. */
  readonly engine: string;
  /** From the first line the device sent to the first unit with sound, ms; -1 when no sound went down. */
  readonly firstSoundMs: number;
  /** What the person heard of the holes; `undefined`: not known (no report from the page, or the page did not hear the call whole). */
  readonly heard: HeardHoles | undefined;
}

export class CallTally {
  private pieces = 0;
  private lines = 0;
  private workMs = 0;
  private audioMs = 0;
  private pace = 0;
  private engine: string | undefined;
  private askedAt: number | undefined;
  private firstSoundMs = -1;
  private heard: HeardHoles | undefined;

  /** The device sent a line to be spoken (the first one starts the first-sound clock). */
  asked(now: number): void {
    this.askedAt ??= now;
  }

  /** One piece was made: `workMs` of work for `audioMs` of speech, by `engine` when it says, at `pace` times normal speed when it says. */
  piece(workMs: number, audioMs: number, engine: string | undefined, pace?: number): void {
    this.pieces += 1;
    this.workMs += workMs;
    this.audioMs += audioMs;
    this.engine ??= engine;
    this.pace = Math.max(this.pace, pace ?? 1);
  }

  /** A line was made whole and queued. */
  lineMade(): void {
    this.lines += 1;
  }

  /** A unit with sound went down at `now`: the first one ends the first-sound clock. */
  sound(now: number, samples: number): void {
    if (samples <= 0) return;
    // Sound the page has not yet counted: the last report no longer covers the call, so the holes are not known until a later report fills them.
    this.heard = undefined;
    if (this.askedAt !== undefined && this.firstSoundMs < 0) this.firstSoundMs = Math.round(now - this.askedAt);
  }

  /** The page's totals (a later report replaces an earlier one). `unseen` pieces: the page did not hear the call whole, so nothing is known. */
  played(report: HeardHoles & { readonly unseen: number }): void {
    const { gaps, longestGapMs, gapMs, pauses, pauseMs, unseen } = report;
    this.heard = unseen > 0 ? undefined : { gaps, longestGapMs, gapMs, pauses, pauseMs };
  }

  counts(): CallCounts {
    return {
      lines: this.lines,
      pieces: this.pieces,
      speed: this.audioMs > 0 ? Math.round((this.workMs / this.audioMs) * 100) / 100 : 0,
      pace: this.pace,
      engine: this.engine ?? 'none',
      firstSoundMs: this.firstSoundMs,
      heard: this.heard,
    };
  }
}
