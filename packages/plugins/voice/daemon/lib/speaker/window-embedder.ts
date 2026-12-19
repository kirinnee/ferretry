import { STREAM_SAMPLE_RATE } from '../../../contract/stream.ts';
import { levelDb } from './stretch.ts';
import { EMBEDDING_WINDOWS, type EmbeddingWindows } from './thresholds.ts';

/**
 * ONE TURN'S VOICE, WINDOW BY WINDOW, while the person talks. The audio the stream hands the speech engine in pieces is handed
 * here too ({@link push}); a window of `windowSeconds` is cut every `hopSeconds` as soon as its audio is heard and embedded in the
 * background: one at a time, never blocking the hearing loop, and in order (so the lock sees the turn as it was spoken).
 *
 * At the end of the turn {@link finish} embeds the LAST window (the last `windowSeconds` of the turn, overlapping; a turn shorter
 * than one window is one window of all it has) AT ONCE, through `embedNow`, not behind the embed in flight: the end of the turn is
 * the one place where waiting is felt. A window waiting its turn that the last one covers (it starts within a hop of it) is
 * dropped as redundant; an earlier one still runs, in order, beside it. The last window is reported after those, so the windows
 * always come back in order.
 *
 * `embed` is the stream's single embed queue, which makes the one in flight one across turns too.
 */

/** A window of the turn, embedded. Times are from the start of the turn's audio. */
export interface EmbeddedWindow {
  readonly startMs: number;
  readonly endMs: number;
  readonly embedding: Float32Array;
  /** Seconds of audio this window is the first to cover. */
  readonly seconds: number;
  /** The window's audio level (dB RMS, full scale 0): re-learning only learns a voice clearly louder than the room. */
  readonly levelDb: number;
}

export class WindowEmbedder {
  /** The audio from `base` on: what a window still to come can need. */
  private audio = new Float32Array(0);
  private base = 0;
  private total = 0;
  /** Where the next window starts, and the end of the audio windows have covered so far. */
  private next = 0;
  private covered = 0;
  private inflight: Promise<void> | undefined;
  private failure: unknown;
  private cancelled = false;
  private finishing = false;
  private readonly rate = STREAM_SAMPLE_RATE;
  private readonly size: number;
  private readonly hop: number;

  constructor(
    private readonly embed: (samples: Float32Array) => Promise<Float32Array>,
    /** Called as each window comes back, in order, while the turn is open (and for the last ones at its end). */
    private readonly onWindow: (window: EmbeddedWindow) => void,
    private readonly windows: EmbeddingWindows = EMBEDDING_WINDOWS,
    /** Embeds without waiting behind `embed`'s queue: the last window of a turn. Defaults to `embed`. */
    private readonly embedNow: (samples: Float32Array) => Promise<Float32Array> = embed,
  ) {
    this.size = Math.round(windows.windowSeconds * this.rate);
    this.hop = Math.round(windows.hopSeconds * this.rate);
  }

  /** Seconds of audio given so far. */
  get seconds(): number {
    return this.total / this.rate;
  }

  /** More of the turn's audio, in order. Never waits. */
  push(samples: Float32Array): void {
    if (this.cancelled || samples.length === 0) return;
    this.append(samples);
    this.pump();
  }

  /** The turn is given up (a failed turn): what is in flight is ignored and nothing more is started. */
  cancel(): void {
    this.cancelled = true;
  }

  /**
   * The audio the stream had not handed over yet, then the end of the turn: the last window starts NOW, beside the window in
   * flight, and every window is reported in order. Rejects with the embedder's failure (which never carries audio).
   */
  async finish(rest: Float32Array): Promise<void> {
    if (rest.length > 0) this.append(rest);
    this.finishing = true;
    if (this.cancelled) return;
    if (this.failure !== undefined) throw this.failure;
    const size = this.size;
    const lastStart = Math.max(0, this.total - size);
    // The windows still waiting: those the last one covers are dropped, the rest still run (a long backlog keeps its coverage).
    const early: number[] = [];
    let waiting = 0;
    for (let at = this.next; at + size <= this.total; at += this.hop) {
      waiting += 1;
      if (lastStart - at > this.hop) early.push(at);
    }
    const reach = early.length > 0 ? (early.at(-1) ?? 0) + size : this.covered;
    const tail = this.total - reach;
    const last =
      this.total >= this.windows.minSeconds * this.rate &&
      (waiting > 0 || reach === 0 || (tail > 0 && tail >= this.windows.tailSeconds * this.rate));
    const lastSamples = last ? this.audio.slice(lastStart - this.base, this.total - this.base) : undefined;
    const lastSeconds = (this.total - Math.max(lastStart, reach)) / this.rate;
    // Started before anything is awaited: the end of the turn does not queue behind a window in flight.
    const lastEmbed = lastSamples === undefined ? undefined : this.embedNow(lastSamples);
    lastEmbed?.catch(() => undefined);
    const inflight = this.inflight;
    await inflight;
    if (this.failure !== undefined) throw this.failure;
    for (const at of early) if (!this.cancelled) await this.run(at, at + size);
    if (lastEmbed === undefined || lastSamples === undefined) return;
    const embedding = await lastEmbed;
    if (this.cancelled) return;
    this.covered = this.total;
    this.onWindow({
      startMs: Math.round((lastStart / this.rate) * 1000),
      endMs: Math.round((this.total / this.rate) * 1000),
      embedding,
      seconds: lastSeconds,
      levelDb: levelDb(lastSamples),
    });
  }

  private append(samples: Float32Array): void {
    const joined = new Float32Array(this.audio.length + samples.length);
    joined.set(this.audio);
    joined.set(samples, this.audio.length);
    this.audio = joined;
    this.total += samples.length;
  }

  /** Starts the next window when its audio is here and none is in flight. */
  private pump(): void {
    if (this.inflight !== undefined || this.cancelled || this.finishing || this.failure !== undefined) return;
    if (this.next + this.size > this.total) return;
    const start = this.next;
    this.inflight = this.run(start, start + this.size)
      .catch((error: unknown) => {
        this.failure ??= error;
      })
      .finally(() => {
        this.inflight = undefined;
        this.pump();
      });
  }

  /** Embeds `[start, end)` of the turn's audio and reports it. */
  private async run(start: number, end: number): Promise<void> {
    const samples = this.audio.slice(start - this.base, end - this.base);
    const regular = start === this.next;
    const seconds = (end - Math.max(start, this.covered)) / this.rate;
    // The window is spoken for before the embed starts, so the next one never takes the same audio.
    this.covered = Math.max(this.covered, end);
    if (regular) {
      this.next += this.hop;
      // Audio more than a hop before the next window's start is never needed again (the last window of a turn may reach back that far).
      const keep = Math.max(0, this.next - this.hop - this.base);
      if (keep > 0) {
        this.audio = this.audio.slice(keep);
        this.base += keep;
      }
    }
    const embedding = await this.embed(samples);
    if (this.cancelled) return;
    this.onWindow({
      startMs: Math.round((start / this.rate) * 1000),
      endMs: Math.round((end / this.rate) * 1000),
      embedding,
      seconds,
      levelDb: levelDb(samples),
    });
  }
}
