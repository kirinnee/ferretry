import {
  RELAY_DAY_CEILING_BYTES,
  RELAY_DAY_RESERVE_BYTES,
  RELAY_FILE_BYTES_PER_SECOND,
  RELAY_MINUTE_CEILING_BYTES,
  UPLOAD_PIECE_BYTES,
} from '../../../contract/index.ts';

/**
 * THE PACE OF FILES OVER THE RELAY.
 *
 * The relay closes EVERY connection of a computer above 512 MiB a minute or 20 GiB a day (encoded, all devices together),
 * and a file must never close the chats. So the daemon, not each app, sets the pace for ALL files of ALL devices together,
 * up and down: at most {@link RELAY_FILE_BYTES_PER_SECOND} of file a second, and it says with each answer when the next
 * piece may come. A connection that is not the relay has no pace and no count; if the daemon cannot tell which one it is, it
 * is the relay (the caller decides that, never this class).
 *
 * The day is the relay's: UTC. Before the day's count of what FILES sent is within {@link RELAY_DAY_RESERVE_BYTES} of the
 * ceiling, files pause (so at least that much stays for the chats) and go on at the change of the day.
 * The counts live in memory: a restart starts them again (declared gap, docs/files.md).
 */

/** What the relay carries for a byte of file: base64 makes a third more, and a request carries a little of its own. */
export const WIRE_FACTOR = 4 / 3;
const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
/** The bucket holds two pieces, so two devices that start together each get one at once and then wait. */
const BURST_BYTES = 2 * UPLOAD_PIECE_BYTES;
/** Files take at most this share of the relay's minute ceiling; the rest is the chats'. */
const MINUTE_SHARE = 0.7;

export type PaceAdmission =
  /** Go ahead; the next piece of the same size may come after `waitMs`. */
  | { readonly kind: 'go'; readonly waitMs: number }
  /** Too early: the bucket is empty; try again after `retryAfterMs`. */
  | { readonly kind: 'slow'; readonly retryAfterMs: number }
  /** The day's count is near its ceiling: nothing moves until `resumeAtMs` (epoch ms, the next UTC midnight). */
  | { readonly kind: 'paused'; readonly resumeAtMs: number };

export class RelayPace {
  private tokens = BURST_BYTES;
  private refilledAt: number;
  private dayStart: number;
  private dayBytes = 0;
  private readonly recent: { readonly at: number; readonly wire: number }[] = [];

  constructor(
    private readonly nowMs: () => number,
    private readonly bytesPerSecond: number = RELAY_FILE_BYTES_PER_SECOND,
  ) {
    this.refilledAt = nowMs();
    this.dayStart = startOfDay(nowMs());
  }

  /** Asks to move `bytes` of file over the relay now (up or down). Counts them only when the answer is `go`. */
  admit(bytes: number): PaceAdmission {
    const now = this.nowMs();
    this.tick(now);
    const wire = Math.ceil(bytes * WIRE_FACTOR);
    if (this.dayBytes + wire > RELAY_DAY_CEILING_BYTES - RELAY_DAY_RESERVE_BYTES)
      return { kind: 'paused', resumeAtMs: this.dayStart + DAY_MS };
    const minute = this.recent.reduce((sum, entry) => sum + entry.wire, 0);
    if (minute + wire > RELAY_MINUTE_CEILING_BYTES * MINUTE_SHARE) {
      const oldest = this.recent[0];
      return { kind: 'slow', retryAfterMs: Math.max(1, (oldest?.at ?? now) + MINUTE_MS - now) };
    }
    if (this.tokens < bytes)
      return {
        kind: 'slow',
        retryAfterMs: Math.max(1, Math.ceil(((bytes - this.tokens) / this.bytesPerSecond) * 1000)),
      };
    this.tokens -= bytes;
    this.dayBytes += wire;
    this.recent.push({ at: now, wire });
    const missing = Math.max(0, UPLOAD_PIECE_BYTES - this.tokens);
    return { kind: 'go', waitMs: Math.ceil((missing / this.bytesPerSecond) * 1000) };
  }

  /** What files sent over the relay today (UTC), encoded, for a test and for the docs' numbers. */
  sentToday(): number {
    this.tick(this.nowMs());
    return this.dayBytes;
  }

  private tick(now: number): void {
    const day = startOfDay(now);
    if (day !== this.dayStart) {
      this.dayStart = day;
      this.dayBytes = 0;
    }
    if (now > this.refilledAt) {
      this.tokens = Math.min(BURST_BYTES, this.tokens + ((now - this.refilledAt) / 1000) * this.bytesPerSecond);
      this.refilledAt = now;
    }
    while (this.recent.length > 0 && (this.recent[0]?.at ?? now) <= now - MINUTE_MS) this.recent.shift();
  }
}

/** The start (epoch ms) of the UTC day `ms` falls in. */
export function startOfDay(ms: number): number {
  return Math.floor(ms / DAY_MS) * DAY_MS;
}
