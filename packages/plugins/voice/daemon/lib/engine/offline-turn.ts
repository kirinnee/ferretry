import type { VoiceTranscription, VoiceTurn } from '../../../contract/index.ts';
import { SPEECH_SAMPLE_RATE } from './protocol.ts';

/** The words so far are re-decoded this often (in audio), and only while the turn is short enough to decode in about two seconds (5 s → 1.76 s). */
const INTERIM_EVERY = Math.round(1.2 * SPEECH_SAMPLE_RATE);
const INTERIM_MAX = 5 * SPEECH_SAMPLE_RATE;

export interface OfflineTurnParts {
  /** Decodes one whole take: the sherpa engines have no stream, so a turn is the take so far. */
  readonly transcribe: (samples: Float32Array) => Promise<VoiceTranscription>;
  /** Ends the engine's thread now: a decode cannot be interrupted, so a stuck one is left behind with it. */
  readonly abandon: () => void;
}

/**
 * A TURN ON AN ENGINE THAT CANNOT STREAM (today's sherpa-onnx, native or WebAssembly: the fallback when Google's engine cannot
 * run here). It keeps the audio, shows interim words by decoding what has arrived every {@link INTERIM_EVERY} while the turn is
 * short (never waiting for one: a decode already running is not queued behind), and decodes the whole turn at `finish`.
 */
export class OfflineTurn implements VoiceTurn {
  private chunks: Float32Array[] = [];
  private length = 0;
  private decodedAt = 0;
  private interim: Promise<void> | undefined;
  private latest: string | undefined;
  private shown: string | undefined;
  private finishing = false;
  private over = false;

  constructor(private readonly parts: OfflineTurnParts) {}

  private take(): Float32Array {
    const all = new Float32Array(this.length);
    let at = 0;
    for (const chunk of this.chunks) {
      all.set(chunk, at);
      at += chunk.length;
    }
    this.chunks = [all];
    return all;
  }

  async push(samples: Float32Array): Promise<string | undefined> {
    if (this.over) return undefined;
    this.chunks.push(samples);
    this.length += samples.length;
    if (this.interim === undefined && this.length <= INTERIM_MAX && this.length - this.decodedAt >= INTERIM_EVERY) {
      this.decodedAt = this.length;
      this.interim = this.parts
        .transcribe(this.take().slice())
        .then(
          heard => {
            this.latest = heard.text;
          },
          () => undefined,
        )
        .finally(() => {
          this.interim = undefined;
        });
    }
    if (this.latest === undefined || this.latest === this.shown) return undefined;
    this.shown = this.latest;
    return this.latest;
  }

  async finish(): Promise<VoiceTranscription> {
    this.finishing = true;
    try {
      return await this.parts.transcribe(this.take());
    } finally {
      this.finishing = false;
      this.over = true;
    }
  }

  cancel(): void {
    if (this.over) return;
    this.over = true;
    // Only the decode somebody waits for is worth ending the thread over; an interim decode is just dropped.
    if (this.finishing) this.parts.abandon();
  }
}
