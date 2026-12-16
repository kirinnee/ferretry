import { STREAM_SAMPLE_RATE } from '../../../contract/stream.ts';
import { EMBEDDING_WINDOWS, type EmbeddingWindows } from './thresholds.ts';
import { weightedMean, type Weighted } from './vectors.ts';

/**
 * ONE TURN'S VOICE, embedded WHILE the person talks so the end of the turn waits for almost nothing.
 *
 * The audio the stream hands the speech engine in pieces is handed here too ({@link push}). It is embedded in windows of about
 * three seconds in the background (one embed in flight at a time, never blocking the hearing loop); the first window is cut as
 * soon as a second of speech is heard, so barge-in has an early verdict ({@link provisional}). At the end of the turn
 * {@link finish} embeds only what is left: a remainder under a second is replaced by the last second and a half (overlapping what
 * was embedded), and the turn's voice is the duration-weighted mean of its windows, normalised.
 *
 * `embed` is the stream's single embed queue: this class never starts two itself, and the queue makes it one across turns.
 */

/** A turn's voice: a unit vector, and the seconds of audio it was made from. */
export interface TurnVoice {
  readonly embedding: Float32Array;
  readonly seconds: number;
}

export class TurnEmbedding {
  private pending: Float32Array[] = [];
  private pendingLength = 0;
  private heard = 0;
  /** The last audio handed to an embed, kept so a short remainder can be replaced by the end of the turn. */
  private embeddedTail = new Float32Array(0);
  private parts: Weighted[] = [];
  private inflight: Promise<void> | undefined;
  private started = 0;
  private failure: unknown;
  private cancelled = false;
  private readonly rate = STREAM_SAMPLE_RATE;

  constructor(
    private readonly embed: (samples: Float32Array) => Promise<Float32Array>,
    /** Called each time a window finishes, while the turn is open: its voice so far. */
    private readonly onPart: (voice: TurnVoice) => void = () => undefined,
    private readonly windows: EmbeddingWindows = EMBEDDING_WINDOWS,
  ) {}

  /** Seconds of audio given so far. */
  get seconds(): number {
    return this.heard / this.rate;
  }

  /** The voice of the windows finished so far, or `undefined` before the first. */
  provisional(): TurnVoice | undefined {
    return this.voice();
  }

  /** More of the turn's audio, in order. Never waits. */
  push(samples: Float32Array): void {
    if (this.cancelled || samples.length === 0) return;
    this.pending.push(samples);
    this.pendingLength += samples.length;
    this.heard += samples.length;
    this.pump();
  }

  /** The turn is given up (a failed turn): what is in flight is ignored and nothing more is started. */
  cancel(): void {
    this.cancelled = true;
    this.pending = [];
    this.pendingLength = 0;
  }

  /**
   * The audio the stream had not handed over yet, then the end of the turn: the turn's voice, or `undefined` when no audio was
   * heard. Rejects with the embedder's failure (which never carries audio).
   */
  async finish(rest: Float32Array): Promise<TurnVoice | undefined> {
    if (rest.length > 0) {
      this.pending.push(rest);
      this.pendingLength += rest.length;
      this.heard += rest.length;
    }
    while (this.inflight !== undefined) await this.inflight;
    if (this.failure !== undefined) throw this.failure;
    if (this.pendingLength > 0 && !this.cancelled) {
      const before = this.embeddedTail;
      const left = this.take();
      const short = left.length < this.windows.remainderSeconds * this.rate && before.length > 0;
      const audio = short ? joined([before, left]).slice(-this.windows.tailSeconds * this.rate) : left;
      this.parts.push({ vector: await this.embed(audio), weight: left.length / this.rate });
    }
    return this.voice();
  }

  private voice(): TurnVoice | undefined {
    const embedding = weightedMean(this.parts);
    return embedding === undefined
      ? undefined
      : { embedding, seconds: this.parts.reduce((sum, part) => sum + part.weight, 0) };
  }

  /** Cuts the next window when enough audio is waiting and none is in flight. */
  private pump(): void {
    if (this.inflight !== undefined || this.cancelled || this.failure !== undefined) return;
    const need = (this.started === 0 ? this.windows.earlySeconds : this.windows.windowSeconds) * this.rate;
    if (this.pendingLength < need) return;
    const audio = this.take();
    this.started += 1;
    const work = this.embed(audio).then(
      vector => {
        if (this.cancelled) return;
        this.parts.push({ vector, weight: audio.length / this.rate });
        const voice = this.voice();
        if (voice !== undefined) this.onPart(voice);
      },
      (error: unknown) => {
        this.failure ??= error;
      },
    );
    this.inflight = work.finally(() => {
      this.inflight = undefined;
      this.pump();
    });
  }

  /** Everything waiting, as one stretch; remembers its end for an overlapping remainder. */
  private take(): Float32Array {
    const audio = joined(this.pending);
    this.pending = [];
    this.pendingLength = 0;
    this.embeddedTail = audio.slice(-this.windows.tailSeconds * this.rate);
    return audio;
  }
}

function joined(chunks: readonly Float32Array[]): Float32Array {
  const out = new Float32Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}
