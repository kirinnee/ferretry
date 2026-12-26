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
 * EVERY PIECE THAT ARRIVES IS COUNTED, FIRST THING, whatever is then done with it: it has already crossed the relay. A piece
 * that is here is never refused for the pace: it is taken, the bucket goes below zero and the answer carries the longer wait.
 * A read of a file (nothing has crossed yet) is asked first ({@link gate}) and may be refused.
 *
 * The day is the relay's: UTC. Before the day's count of what FILES sent is within {@link RELAY_DAY_RESERVE_BYTES} of the
 * ceiling, files pause (so at least that much stays for the chats) and go on at the change of the day. The day's count is
 * kept on the disk sparingly, as a mark that is always AHEAD of the count: before the count goes past the mark, the mark
 * is written as the count plus {@link MARK_STEP_BYTES}; after a restart the count begins at the mark. A mark that cannot be
 * read counts as nearly full for that day, and the answer says so.
 */

/** What the relay carries for a byte of file: base64 makes a third more, and a request carries a little of its own. */
export const WIRE_FACTOR = 4 / 3;
/** How far ahead of the count the written mark stands. */
export const MARK_STEP_BYTES = 256 * 1024 * 1024;
const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
/** The bucket holds two pieces, so two devices that start together each get one at once and then wait. */
const BURST_BYTES = 2 * UPLOAD_PIECE_BYTES;
/** A read goes when the bucket holds at least this much (a quarter piece), however large the read: it then takes the bucket below zero. */
const READ_MIN_TOKENS = UPLOAD_PIECE_BYTES / 4;
/** Files take at most this share of the relay's minute ceiling; the rest is the chats'. */
const MINUTE_SHARE = 0.7;
const DAY_LIMIT_BYTES = RELAY_DAY_CEILING_BYTES - RELAY_DAY_RESERVE_BYTES;

/** Where the day's mark is kept: `unreadable` is a mark that exists and cannot be read; `undefined` is no mark yet. */
export interface DayMarkStore {
  read(): Promise<{ readonly day: number; readonly mark: number } | undefined | 'unreadable'>;
  write(value: { readonly day: number; readonly mark: number }): Promise<void>;
}

export interface PaceVerdict {
  /** The next piece may come after this many milliseconds. */
  readonly waitMs: number;
  /** Set when files pause for the day: nothing moves until `resumeAtMs` (epoch ms, the next UTC midnight). */
  readonly paused?: { readonly resumeAtMs: number; readonly unknown: boolean };
}

export type PaceGate =
  | { readonly kind: 'go'; readonly waitMs: number }
  | { readonly kind: 'slow'; readonly retryAfterMs: number }
  | { readonly kind: 'paused'; readonly resumeAtMs: number; readonly unknown: boolean };

export class RelayPace {
  private tokens = BURST_BYTES;
  private refilledAt: number;
  private dayStart: number;
  private dayBytes = 0;
  private mark = 0;
  /** The mark could not be read or written: the day counts as nearly full. */
  private unknown = false;
  private readonly recent: { readonly at: number; readonly wire: number }[] = [];
  private readonly ready: Promise<void>;

  constructor(
    private readonly nowMs: () => number,
    private readonly store?: DayMarkStore,
    private readonly bytesPerSecond: number = RELAY_FILE_BYTES_PER_SECOND,
  ) {
    this.refilledAt = nowMs();
    this.dayStart = startOfDay(nowMs());
    this.ready = this.load();
  }

  /** After a restart the count begins at the mark: the mark is always ahead of what was counted. */
  private async load(): Promise<void> {
    if (this.store === undefined) return;
    let found: Awaited<ReturnType<DayMarkStore['read']>>;
    try {
      found = await this.store.read();
    } catch {
      found = 'unreadable';
    }
    if (found === 'unreadable') {
      this.unknown = true;
      this.dayBytes = DAY_LIMIT_BYTES;
    } else if (found !== undefined && found.day === this.dayStart) {
      this.dayBytes = found.mark;
      this.mark = found.mark;
    }
  }

  /** Counts `bytes` of file that have arrived over the relay (up or down) and says when the next may come. Never refuses. */
  async take(bytes: number): Promise<PaceVerdict> {
    await this.ready;
    const now = this.nowMs();
    this.tick(now);
    const wire = Math.ceil(bytes * WIRE_FACTOR);
    if (this.dayBytes + wire > this.mark && this.store !== undefined) {
      const ahead = this.dayBytes + wire + MARK_STEP_BYTES;
      try {
        await this.store.write({ day: this.dayStart, mark: ahead });
        this.mark = ahead;
      } catch {
        // A mark that cannot be written is a day that cannot be counted across a restart: nearly full, said so.
        this.unknown = true;
        this.dayBytes = Math.max(this.dayBytes, DAY_LIMIT_BYTES);
      }
    }
    this.tokens -= bytes;
    this.dayBytes += wire;
    this.recent.push({ at: now, wire });
    return this.verdict(now);
  }

  /** Whether a read of `bytes` may go now; when it may, it is counted. A read that is refused has sent nothing. */
  async gate(bytes: number): Promise<PaceGate> {
    await this.ready;
    const now = this.nowMs();
    this.tick(now);
    const wire = Math.ceil(bytes * WIRE_FACTOR);
    if (this.unknown || this.dayBytes + wire > DAY_LIMIT_BYTES)
      return { kind: 'paused', resumeAtMs: this.dayStart + DAY_MS, unknown: this.unknown };
    // A read goes while the bucket is above zero and may take it below zero, as `take` does: a read larger than the bucket must
    // still be able to go, or it would be told "slow" for ever. The next one waits until the bucket is above zero again.
    if (this.tokens < READ_MIN_TOKENS)
      return {
        kind: 'slow',
        retryAfterMs: Math.max(1, Math.ceil(((READ_MIN_TOKENS - this.tokens) / this.bytesPerSecond) * 1000)),
      };
    const minute = this.recent.reduce((sum, entry) => sum + entry.wire, 0);
    if (minute >= RELAY_MINUTE_CEILING_BYTES * MINUTE_SHARE)
      return { kind: 'slow', retryAfterMs: Math.max(1, (this.recent[0]?.at ?? now) + MINUTE_MS - now) };
    const verdict = await this.take(bytes);
    return { kind: 'go', waitMs: verdict.waitMs };
  }

  private verdict(now: number): PaceVerdict {
    if (this.unknown || this.dayBytes > DAY_LIMIT_BYTES)
      return {
        waitMs: this.dayStart + DAY_MS - now,
        paused: { resumeAtMs: this.dayStart + DAY_MS, unknown: this.unknown },
      };
    let waitMs = Math.max(0, Math.ceil(((UPLOAD_PIECE_BYTES - this.tokens) / this.bytesPerSecond) * 1000));
    const minute = this.recent.reduce((sum, entry) => sum + entry.wire, 0);
    if (minute > RELAY_MINUTE_CEILING_BYTES * MINUTE_SHARE)
      waitMs = Math.max(waitMs, (this.recent[0]?.at ?? now) + MINUTE_MS - now);
    return { waitMs };
  }

  /** What a piece would be told now, counting nothing: how long to wait, and whether files wait for the day. */
  async status(): Promise<PaceVerdict> {
    await this.ready;
    const now = this.nowMs();
    this.tick(now);
    return this.verdict(now);
  }

  /** What files sent over the relay today (UTC), encoded, for a test and for the docs' numbers. */
  async sentToday(): Promise<number> {
    await this.ready;
    this.tick(this.nowMs());
    return this.dayBytes;
  }

  private tick(now: number): void {
    const day = startOfDay(now);
    if (day !== this.dayStart) {
      this.dayStart = day;
      this.dayBytes = 0;
      this.mark = 0;
      this.unknown = false;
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
