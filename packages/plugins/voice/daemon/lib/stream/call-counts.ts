/**
 * THE LINE OF COUNTS at the end of a call: how the reply sounded, in numbers only, so next time we KNOW instead of guessing which of the
 * voice, the way or a busy computer made a call break. No word of the talk, no name. Pure: the stream hands it the moments.
 *
 * What it can see is the MACHINE's side: when a unit with sound went down, and when the sound sent before it runs out. A phone adds its own
 * lead before it plays a unit that arrives late ({@link PHONE_LEAD_MS}, `reply-player.ts` PLAYBACK_LEAD_S), so a unit that left the machine
 * less than that before the last one ran out leaves a hole on the phone even on a perfect link. A gap is counted for that; a link that
 * holds units back makes more, which only the phone can see.
 */

/** The phone schedules a sound this long after it arrives (the player's lead): a unit later than the end of the last, less this, leaves a gap. */
export const PHONE_LEAD_MS = 150;
/** A hole shorter than this is not heard as one (the order's rule). */
export const GAP_MIN_MS = 30;

export interface CallCounts {
  /** Lines made whole, and pieces made. */
  readonly lines: number;
  readonly pieces: number;
  /** Seconds of work for one second of speech over the whole call (0 when nothing was made). */
  readonly speed: number;
  /** Which engine spoke (`native`, `wasm`, `elevenlabs`), or `none` when no sound was made. */
  readonly engine: string;
  /** From the first line the device sent to the first unit with sound, ms; -1 when no sound went down. */
  readonly firstSoundMs: number;
  /** Holes INSIDE a line (between its pieces, where the voice was late), how many, the longest and their sum, ms. */
  readonly gaps: number;
  readonly longestGapMs: number;
  readonly gapMs: number;
  /** Pauses BETWEEN two lines of a reply (the next line was not ready when the last one ran out): how many and their sum, ms. */
  readonly pauses: number;
  readonly pauseMs: number;
}

export interface SoundUnit {
  /** The line the unit's sound ends in, and whether that sound ends the line. */
  readonly id: number;
  readonly last: boolean;
  readonly samples: number;
}

export class CallTally {
  private pieces = 0;
  private lines = 0;
  private workMs = 0;
  private audioMs = 0;
  private engine: string | undefined;
  private askedAt: number | undefined;
  private firstSoundMs = -1;
  private gaps = 0;
  private longestGapMs = 0;
  private gapMs = 0;
  private pauses = 0;
  private pauseMs = 0;
  /** Whether the sound that went down before ended its line, and where it runs out (stream clock). */
  private previous: { readonly last: boolean; readonly end: number } | undefined;

  /** The device sent a line to be spoken (the first one starts the first-sound clock). */
  asked(now: number): void {
    this.askedAt ??= now;
  }

  /** One piece was made: `workMs` of work for `audioMs` of speech, by `engine` when it says. */
  piece(workMs: number, audioMs: number, engine: string | undefined): void {
    this.pieces += 1;
    this.workMs += workMs;
    this.audioMs += audioMs;
    this.engine ??= engine;
  }

  /** A line was made whole and queued. */
  lineMade(): void {
    this.lines += 1;
  }

  /**
   * A unit with sound went down at `now`. `runEnd` is where the sound sent before it runs out (undefined: nothing played before, or a hush
   * ended it, so this unit opens a new run).
   */
  sound(now: number, runEnd: number | undefined, unit: SoundUnit): void {
    if (unit.samples <= 0) return;
    if (this.askedAt !== undefined && this.firstSoundMs < 0) this.firstSoundMs = Math.round(now - this.askedAt);
    const before = this.previous;
    if (before !== undefined && runEnd !== undefined) {
      const late = Math.round(now + PHONE_LEAD_MS - runEnd);
      if (late > GAP_MIN_MS) {
        if (before.last) {
          this.pauses += 1;
          this.pauseMs += late;
        } else {
          this.gaps += 1;
          this.gapMs += late;
          this.longestGapMs = Math.max(this.longestGapMs, late);
        }
      }
    }
    this.previous = { last: unit.last, end: Math.max(now, runEnd ?? now) + (unit.samples / 16_000) * 1_000 };
  }

  /** A hush cut the reply: the next sound is a new reply, never a hole in this one. */
  hushed(): void {
    this.previous = undefined;
  }

  counts(): CallCounts {
    return {
      lines: this.lines,
      pieces: this.pieces,
      speed: this.audioMs > 0 ? Math.round((this.workMs / this.audioMs) * 100) / 100 : 0,
      engine: this.engine ?? 'none',
      firstSoundMs: this.firstSoundMs,
      gaps: this.gaps,
      longestGapMs: this.longestGapMs,
      gapMs: this.gapMs,
      pauses: this.pauses,
      pauseMs: this.pauseMs,
    };
  }
}
