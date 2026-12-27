/**
 * One on-device whole-take dictation: open the microphone, record, then transcribe once on Stop in the
 * speech worker (the Parakeet 110M's sherpa worker). Audio never leaves this device: the recording goes from the microphone to this page's
 * memory to the worker, and the only thing that comes back is text.
 *
 * It speaks the same contract as the browser-speech session (`browser-recognition.ts`) — `start`,
 * `finish`, `cancel`, and the same callbacks — so `hooks/use-dictation.ts` drives either engine with
 * one state machine. The model is not a streaming one: words appear when Stop transcribes the whole take.
 *
 * EARLY FINISH (`tentative-take.ts`). `beginFinish()` starts decoding what has been recorded while the
 * caller still confirms the pause; `finish()` then reuses that answer when the audio since is only quiet.
 */

import type { AudioCapturePort, AudioRecording } from './audio-capture.ts';
import {
  BrowserRecognitionError,
  type BrowserRecognitionSessionLike,
  type BrowserRecognitionSessionOptions,
} from './browser-recognition.ts';
import type { SessionTimings } from './dictation-timeline.ts';
import { MIN_SPEECH_SAMPLES } from './near-live.ts';
import { type TentativeTake, TentativeTranscriber } from './tentative-take.ts';

const MAX_DICTATION_MS = 120_000;
const SAMPLE_RATE_HZ = 16_000;
const BYTES_PER_SAMPLE = 4;

export interface ParakeetSessionPorts {
  readonly capture: AudioCapturePort;
  readonly engine: {
    preload(): void;
    transcribe(samples: Float32Array, signal?: AbortSignal): Promise<string>;
    consumeLoadMs?(): number | undefined;
  };
  watchHidden(onHidden: () => void): () => void;
  setTimeout(callback: () => void, milliseconds: number): unknown;
  clearTimeout(handle: unknown): void;
  /** Milliseconds on a monotonic clock. */
  now(): number;
  /** What the timeline names the model. */
  readonly model: string;
  /** How the engine's failures read in the dictation panel. */
  failure(error: unknown): BrowserRecognitionError;
}

export type ParakeetSessionOptions = BrowserRecognitionSessionOptions;

type State = 'opening' | 'recording' | 'finishing' | 'finished' | 'failed' | 'cancelled';

export class ParakeetRecognitionSession implements BrowserRecognitionSessionLike {
  readonly #ports: ParakeetSessionPorts;
  readonly #options: ParakeetSessionOptions;
  readonly #abort = new AbortController();
  #state: State = 'opening';
  #recording: Promise<AudioRecording> | null = null;
  #limitTimer: unknown = null;
  #unwatchHidden: (() => void) | null = null;
  #finishing: Promise<string> | null = null;
  #timings: SessionTimings | undefined;
  readonly #tentative: TentativeTranscriber;

  constructor(ports: ParakeetSessionPorts, options: ParakeetSessionOptions) {
    this.#ports = ports;
    this.#options = options;
    this.#tentative = new TentativeTranscriber(
      {
        peek: async () => await (await this.#whenRecording()).peek(),
        // A take too short to hold speech is not sent to the model, early or not.
        transcribe: async (samples, signal) =>
          samples.length < MIN_SPEECH_SAMPLES ? '' : await this.#ports.engine.transcribe(samples, signal),
      },
      this.#abort.signal,
    );
  }

  /**
   * Begin an early finish (`tentative-take.ts`): the words so far are worked out while the caller
   * confirms the pause. `null` unless the microphone is open.
   */
  beginFinish(): TentativeTake | null {
    if (this.#state !== 'recording') return null;
    return this.#tentative.begin();
  }

  async #whenRecording(): Promise<AudioRecording> {
    if (this.#recording === null) throw new BrowserRecognitionError('aborted', 'Dictation has not started.');
    return await this.#recording;
  }

  /** Call synchronously from the reader's gesture: the permission prompt is attributed to it. */
  start(): void {
    this.#unwatchHidden = this.#ports.watchHidden(() => {
      if (this.#state !== 'opening' && this.#state !== 'recording') return;
      if (this.#state === 'recording' && this.#options.onHidden !== undefined) return this.#options.onHidden();
      this.cancel();
      this.#options.onAbort();
    });
    const recording = this.#ports.capture.start();
    this.#recording = recording;
    recording.then(
      opened => {
        if (this.#state === 'cancelled' || this.#state === 'failed') {
          opened.cancel();
          return;
        }
        if (this.#state === 'finishing') return;
        this.#state = 'recording';
        this.#limitTimer = this.#ports.setTimeout(
          () => {
            if (this.#state === 'recording') this.#options.onLimit();
          },
          Math.max(1, this.#options.maxDurationMs ?? MAX_DICTATION_MS),
        );
        this.#options.onStart();
        this.#options.onMonitor?.(opened.monitor);
        // Load while the person speaks. A failure here is reported by the transcribe that follows.
        try {
          this.#ports.engine.preload();
        } catch {
          // The same failure reaches `finish`, where the reader sees it.
        }
      },
      (error: unknown) => this.#fail(this.#failure(error)),
    );
  }

  finish(): Promise<string> {
    if (this.#finishing !== null) return this.#finishing;
    if (this.#state === 'failed' || this.#state === 'cancelled')
      return Promise.reject(new BrowserRecognitionError('aborted', 'Dictation already ended.'));
    this.#state = 'finishing';
    this.#clearLimit();
    this.#options.onMonitor?.(null);
    this.#finishing = this.#transcribe().then(
      text => {
        if (this.#state !== 'finishing') throw new BrowserRecognitionError('aborted', 'Dictation was cancelled.');
        this.#state = 'finished';
        this.#cleanup();
        return text;
      },
      (error: unknown) => {
        const failure = this.#failure(error);
        if (this.#state === 'finishing') {
          this.#state = failure.code === 'aborted' ? 'cancelled' : 'failed';
          this.#cleanup();
        }
        throw failure;
      },
    );
    return this.#finishing;
  }

  /** What the last `finish` measured, on the ports' monotonic clock. */
  timings(): SessionTimings | undefined {
    return this.#timings;
  }

  cancel(): void {
    if (this.#state === 'finished' || this.#state === 'cancelled' || this.#state === 'failed') return;
    this.#state = 'cancelled';
    this.#abort.abort();
    this.#options.onMonitor?.(null);
    this.#tentative.clear();
    this.#clearLimit();
    void this.#recording?.then(
      opened => opened.cancel(),
      () => undefined,
    );
    this.#cleanup();
  }

  async #transcribe(): Promise<string> {
    const recording = this.#recording;
    if (recording === null) return '';
    const { now } = this.#ports;
    const opened = await recording;
    const preparedAt = now();
    const samples = await opened.stop();
    const prepareMs = now() - preparedAt;
    // The take's buffer is transferred to the worker below, which empties it: read its size first.
    const audioMs = (samples.length / SAMPLE_RATE_HZ) * 1000;
    const audioBytes = samples.length * BYTES_PER_SAMPLE;
    const measured = (transcribeMs: number): void => {
      const loadMs = this.#ports.engine.consumeLoadMs?.();
      this.#timings = {
        audioMs,
        audioBytes,
        prepareMs,
        transcribeMs,
        model: this.#ports.model,
        ...(loadMs === undefined ? {} : { loadMs }),
      };
    };
    const transcribingAt = now();
    const early = await this.#tentative.reuse(samples);
    if (early !== null) {
      measured(now() - transcribingAt);
      return early;
    }
    if (samples.length < MIN_SPEECH_SAMPLES) {
      measured(0);
      return '';
    }
    try {
      return await this.#ports.engine.transcribe(samples, this.#abort.signal);
    } finally {
      measured(now() - transcribingAt);
    }
  }

  #failure(error: unknown): BrowserRecognitionError {
    return this.#ports.failure(error);
  }

  #fail(failure: BrowserRecognitionError): void {
    if (this.#state !== 'opening' && this.#state !== 'recording') return;
    this.#state = 'failed';
    this.#clearLimit();
    this.#options.onMonitor?.(null);
    this.#cleanup();
    this.#options.onFailure(failure);
  }

  #clearLimit(): void {
    if (this.#limitTimer === null) return;
    this.#ports.clearTimeout(this.#limitTimer);
    this.#limitTimer = null;
  }

  #cleanup(): void {
    this.#unwatchHidden?.();
    this.#unwatchHidden = null;
  }
}
