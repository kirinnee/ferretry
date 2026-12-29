/**
 * DICTATION ON THE MACHINE (V-6a) — the engine of last resort, behind `use-dictation.ts` like any other.
 *
 * Owner rule 2026-11-26: "If none loads on a device, that device uses the machine's transcriber … and says so." Dictation runs on
 * THIS device by default and nothing leaves it. A device whose browser cannot run ANY on-device engine (no WebAssembly in a worker,
 * no Cache Storage, too little memory) would otherwise have nothing to dictate with, so it sends its microphone to the machine it is
 * paired with, over the same sealed stream voice mode uses (`purpose: 'dictate'`), and gets the words back.
 *
 * It is never silent and never a fallback for a CHOICE: {@link shouldDictateOnMachine} says yes only when no engine on this device
 * fits, and never for a person who picked browser voice. When it is used every surface names it (`where-sound-goes.ts`).
 *
 * The take is one stream. Live words arrive while the person speaks. STOP is the device muting its own microphone: the machine
 * then decodes what it has, sends the final text once, and ends the stream itself. The session waits for that text (bounded), so
 * the words land in the review box exactly as an on-device engine's do. Audio is never stored, here or on the machine.
 */

import { STREAM_CLOSES, type StreamSnapshot } from '../../../contract/index.ts';
import { type MicSource, openVoiceStream, type VoiceStreamHandle } from '../stream/voice-stream.ts';
import type { VoicePluginClient } from '../../shell-voice.ts';
import { browserMic } from '../stream/mic-source.ts';
import { testClassOf } from '../voice-mode/link-switch.ts';
import {
  BrowserRecognitionError,
  type BrowserRecognitionSessionOptions,
  browserRecognitionErrorFrom,
} from './browser-recognition.ts';
import type { OnDeviceSession, OnDeviceSupport } from './on-device-voice.ts';
import type { DictationEngineId } from './stt-settings.ts';

/**
 * The lightest engine's memory while it transcribes: Parakeet 110M is "a third of the memory" of 0.6B's ~1 GB (D, the catalog
 * summaries), so about 330 MB (C). A device must have twice that to spare for the page around it (2× is G).
 */
const LIGHTEST_ENGINE_MB = 330;
const HEADROOM = 2;

/** Whether the lightest engine fits this device's memory; a browser that does not say (most do not) is taken to fit. */
export const lightestEngineFits = (deviceMemoryGb: number | null): boolean =>
  deviceMemoryGb === null || deviceMemoryGb * 1024 >= LIGHTEST_ENGINE_MB * HEADROOM;

export interface MachineDictationInput {
  /** The engine the person picked (or the effective default), `null` when none. */
  readonly chosen: DictationEngineId | null;
  /** Every on-device engine this device has (installed or not): the machine is for a device that has none that fits. */
  readonly voices: readonly { readonly support: OnDeviceSupport }[];
  /** `navigator.deviceMemory` in GB, or `null` when the browser does not say. */
  readonly deviceMemoryGb: number | null;
  /** The plugin client can open a stream to the paired machine. */
  readonly machineReady: boolean;
}

/**
 * Whether this take should go to the machine. Yes only when the machine can be reached, the person did not pick browser voice, and no
 * on-device engine fits this device: one that fits but is not installed yet is the person's to install, never a reason to leave.
 */
export function shouldDictateOnMachine(input: MachineDictationInput): boolean {
  if (!input.machineReady || input.chosen === 'browser') return false;
  const fits = lightestEngineFits(input.deviceMemoryGb);
  return !(fits && input.voices.some(voice => voice.support.available));
}

/** `navigator.deviceMemory` in GB, or `null` when this browser does not say. */
export const readDeviceMemoryGb = (): number | null => {
  const memory = (globalThis.navigator as { readonly deviceMemory?: unknown } | undefined)?.deviceMemory;
  return typeof memory === 'number' && Number.isFinite(memory) && memory > 0 ? memory : null;
};

/** The computer that turns this device's dictation into words, by name, or `null` while the device (or its browser) does it itself. */
export const listeningComputer = (
  machine: Pick<MachineVoice, 'machine'> | null,
  input: Omit<MachineDictationInput, 'machineReady'>,
): string | null =>
  machine !== null && shouldDictateOnMachine({ ...input, machineReady: true }) ? machine.machine : null;

/** How long Stop waits for the machine's final text before it gives the take up. */
const FINISH_BUDGET_MS = 15_000;
/** After Stop's mute cue has left, the microphone itself is closed this long after: well inside a second, never waiting for the machine's decode. */
const MIC_OFF_AFTER_MUTE_MS = 400;
/** The machine ends a take at 120 s (`TURN_MAX_MS`); this device asks to stop a little before. */
const TAKE_LIMIT_MS = 110_000;

const NO_ANSWER = 'The machine did not answer in time, so that take was lost. Try again.';
const COULD_NOT = 'The machine could not turn that into words. Try again.';

interface Timers {
  setTimeout(callback: () => void, milliseconds: number): unknown;
  clearTimeout(handle: unknown): void;
}

const ambientTimers: Timers = {
  setTimeout: (callback, milliseconds) => globalThis.setTimeout(callback, milliseconds),
  clearTimeout: handle => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface MachineVoiceOptions {
  /** The shell's plugin client for the paired machine (only its `socket` is used). */
  readonly client: Pick<VoicePluginClient, 'socket'>;
  /** The machine's name, for the sentences that say where the sound goes. */
  readonly machine: string;
  /** Its daemon's id, what a yes to dictating there is kept by; absent when the page does not know it. */
  readonly daemon?: string;
  /** The microphone; the browser's own when omitted. */
  readonly createMic?: () => MicSource;
  readonly timers?: Timers;
}

/** The machine as a dictation engine: one session per take. */
export class MachineVoice {
  readonly machine: string;
  readonly daemon: string | undefined;
  readonly #options: MachineVoiceOptions;

  constructor(options: MachineVoiceOptions) {
    this.#options = options;
    this.machine = options.machine;
    this.daemon = options.daemon;
  }

  /** One dictation over the machine's transcriber. `start()` opens the stream; nothing leaves the device before it. */
  createSession(options: BrowserRecognitionSessionOptions): OnDeviceSession {
    return new MachineSession(this.#options, options);
  }
}

/** The machine's last word on a take: its final text (empty when there were no words), or why there is none. */
type Answer = { readonly text: string } | { readonly failure: BrowserRecognitionError };

class MachineSession implements OnDeviceSession {
  readonly #host: MachineVoiceOptions;
  readonly #callbacks: BrowserRecognitionSessionOptions;
  readonly #timers: Timers;
  #handle: VoiceStreamHandle | undefined;
  #micOn = false;
  #over = false;
  #finishing = false;
  #answer: Answer | undefined;
  #wake: (() => void) | undefined;
  #limit: unknown;
  /** The device's microphone, to close it itself once the mute cue has left: a muted capture is silent, but the device still shows it open. */
  #mic: MicSource | undefined;
  #off: unknown;

  constructor(host: MachineVoiceOptions, callbacks: BrowserRecognitionSessionOptions) {
    this.#host = host;
    this.#callbacks = callbacks;
    this.#timers = host.timers ?? ambientTimers;
  }

  start(): void {
    const mic = (this.#host.createMic ?? browserMic)();
    this.#mic = mic;
    const wrapped: MicSource = {
      ...(mic.ask === undefined ? {} : { ask: mic.ask }),
      start: async (onUnit, linkClass, onFailed) => {
        await mic.start(onUnit, linkClass, onFailed);
        if (this.#over) return;
        this.#micOn = true;
        this.#callbacks.onStart();
      },
      stop: () => mic.stop(),
      setMuted: (muted: boolean) => mic.setMuted(muted),
    };
    this.#handle = openVoiceStream(
      this.#host.client,
      { t: 'start', v: 2, codec: 'opus', class: testClassOf(), purpose: 'dictate' },
      wrapped,
      {
        onSnapshot: snapshot => this.#onSnapshot(snapshot),
        onWords: words => {
          if (this.#over) return;
          if (words.final) this.#settle({ text: words.text });
          else this.#callbacks.onTranscript(words.text);
        },
        onEnded: ended => {
          if (this.#over) return;
          if (this.#answer === undefined) {
            const refused = ended.sentence !== undefined || ended.code !== STREAM_CLOSES.ended.code;
            this.#settle({
              failure: new BrowserRecognitionError(
                'recognition-failed',
                ended.sentence ?? (refused ? COULD_NOT : 'The machine ended the take before it sent any words.'),
              ),
            });
          }
          this.#over = true;
          this.#wake?.();
          if (this.#answer !== undefined && 'failure' in this.#answer && !this.#finishing)
            this.#callbacks.onFailure(this.#answer.failure);
        },
        onMicFailed: cause => {
          if (this.#over) return;
          const failure = browserRecognitionErrorFrom(cause);
          this.#settle({ failure });
          // Said once: the stream closes itself next, and that close must not say it again.
          this.#over = true;
          this.#callbacks.onFailure(failure);
        },
      },
    );
    this.#limit = this.#timers.setTimeout(
      () => this.#callbacks.onLimit(),
      this.#callbacks.maxDurationMs ?? TAKE_LIMIT_MS,
    );
  }

  /** Stop: mute (the machine's cue to decode), wait for the final text, leave. */
  async finish(): Promise<string> {
    this.#finishing = true;
    this.#clearLimit();
    const handle = this.#handle;
    try {
      if (this.#answer === undefined && handle !== undefined && this.#micOn && !this.#over) {
        handle.setMuted(true);
        // The muted unit leaves within a few tens of milliseconds; after that the microphone is closed, not kept open until the machine has decoded.
        this.#off = this.#timers.setTimeout(() => this.#mic?.stop(), MIC_OFF_AFTER_MUTE_MS);
        await this.#waitForAnswer(this.#callbacks.stopTimeoutMs ?? FINISH_BUDGET_MS);
      }
    } finally {
      if (this.#off !== undefined) this.#timers.clearTimeout(this.#off);
      // Over first: the close this causes is ours, not the machine's, and says nothing about the take.
      this.#over = true;
      handle?.stop();
    }
    const answer = this.#answer;
    if (answer === undefined) {
      // Stop came before the stream had opened its microphone: there is nothing to decode.
      if (!this.#micOn) return '';
      throw new BrowserRecognitionError('recognition-failed', NO_ANSWER);
    }
    if ('failure' in answer) throw answer.failure;
    return answer.text;
  }

  cancel(): void {
    this.#clearLimit();
    this.#over = true;
    this.#handle?.stop();
    this.#wake?.();
  }

  #onSnapshot(snapshot: StreamSnapshot): void {
    const last = snapshot.last;
    if (this.#over || last === undefined || this.#answer !== undefined) return;
    // A take that had no words says so in its outcome; a heard one says it in its final words, which arrive in this stream.
    if (last.outcome === 'dropped') this.#settle({ text: '' });
    else if (last.outcome === 'failed' || last.outcome === 'cancelled')
      this.#settle({ failure: new BrowserRecognitionError('recognition-failed', COULD_NOT) });
  }

  #settle(answer: Answer): void {
    if (this.#answer !== undefined) return;
    this.#answer = answer;
    this.#wake?.();
  }

  #waitForAnswer(budgetMs: number): Promise<void> {
    return new Promise<void>(resolve => {
      const timer = this.#timers.setTimeout(() => done(), budgetMs);
      const done = (): void => {
        this.#timers.clearTimeout(timer);
        this.#wake = undefined;
        resolve();
      };
      this.#wake = done;
      if (this.#answer !== undefined || this.#over) done();
    });
  }

  #clearLimit(): void {
    if (this.#limit !== undefined) this.#timers.clearTimeout(this.#limit);
    this.#limit = undefined;
  }
}
