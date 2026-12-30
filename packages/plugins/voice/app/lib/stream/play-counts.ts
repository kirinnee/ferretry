import type { PlayedCounts } from '../../../contract/index.ts';

/** A hole shorter than this is not heard as one (the order's rule, the same as the machine's). */
const HEARD_GAP_MIN_MS = 30;

/**
 * WHAT THE PERSON HEARD of the reply, in numbers: the holes between one piece of sound and the next, counted by the time of PLAYING on the
 * page's own audio clock, so a sound the machine sent early, a connection that held units back and a decoder that was slow all count
 * exactly as far as they made a hole the person could hear. Pure: the player hands it each piece as it is scheduled.
 *
 * What it cannot see is told, never counted as nothing: a piece scheduled while the output was not running (a phone that sleeps, a page
 * the system froze) and a piece whose packets would not decode (so nothing of it ever reached the output) are `unseen`, and the machine
 * then reports the whole count as "not known".
 */
export class PlayTally {
  private gaps = 0;
  private longestGapMs = 0;
  private gapMs = 0;
  private pauses = 0;
  private pauseMs = 0;
  private unseen = 0;
  /** The line the last piece belonged to, and where it ends on the audio clock (seconds); `undefined` at the start of a reply. */
  private previous: { readonly line: number; readonly end: number } | undefined;
  /** When the page sent each line still to be heard (audio clock, seconds): a pause between lines begins no earlier than that. */
  private readonly askedAt = new Map<number, number>();

  /** `leadS`: the player's own wait before it sounds a piece that arrives (seconds): a line sent and heard that soon is no pause. */
  constructor(private readonly leadS: number) {}

  /** The page sent line `line` to be spoken at `at` (audio clock, seconds). The person's own talk and the wait for text not yet written come before it. */
  asked(line: number, at: number): void {
    this.askedAt.set(line, at);
  }

  /**
   * One piece of line `line` is scheduled to start at `at` and last `seconds` (audio clock, seconds). `running`: the output was playing
   * when it was scheduled. A piece that starts after the one before it ended leaves that hole: inside a line when it is the same line's
   * next piece, between two lines otherwise.
   */
  scheduled(line: number, at: number, seconds: number, running: boolean): void {
    if (!running) this.unseen += 1;
    const before = this.previous;
    const sent = this.askedAt.get(line);
    this.askedAt.delete(line);
    if (before !== undefined) {
      if (before.line === line) {
        const holeMs = Math.round((at - before.end) * 1_000);
        if (holeMs > HEARD_GAP_MIN_MS) {
          this.gaps += 1;
          this.gapMs += holeMs;
          this.longestGapMs = Math.max(this.longestGapMs, holeMs);
        }
      } else if (sent !== undefined) {
        // A pause begins at the LATER of two moments: the last sound ended, and the page sent this line (plus the player's own lead, which belongs
        // to the sending only: a line sent before the last sound ended has no lead to wait for). What came before is the person's own talk or the
        // wait for text that was not written yet. A line the page never said it sent is not counted: nothing can say how long it waited.
        const holeMs = Math.round((at - Math.max(before.end, sent + this.leadS)) * 1_000);
        if (holeMs > HEARD_GAP_MIN_MS) {
          this.pauses += 1;
          this.pauseMs += holeMs;
        }
      }
    }
    this.previous = { line, end: Math.max(at + seconds, before?.end ?? 0) };
  }

  /** A piece of sound whose packets would not decode: it was never scheduled, so the holes cannot be known (a decoder that fails on every packet is never "0 holes"). */
  undecodable(): void {
    this.unseen += 1;
  }

  /** A stop cut the reply: the sound after it is a new reply, never a hole in the one that was cut. */
  stopped(): void {
    this.previous = undefined;
    this.askedAt.clear();
  }

  /** Starts over, for a stream that opens (its machine counts from its own start). */
  reset(): void {
    this.gaps = 0;
    this.longestGapMs = 0;
    this.gapMs = 0;
    this.pauses = 0;
    this.pauseMs = 0;
    this.unseen = 0;
    this.previous = undefined;
    this.askedAt.clear();
  }

  counts(): PlayedCounts {
    return {
      gaps: this.gaps,
      longestGapMs: this.longestGapMs,
      gapMs: this.gapMs,
      pauses: this.pauses,
      pauseMs: this.pauseMs,
      unseen: this.unseen,
    };
  }
}
