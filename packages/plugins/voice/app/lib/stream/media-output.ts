import type { EarconContext } from '../voice-mode/earcon.ts';
import type { PlayerContext } from './reply-player.ts';

/**
 * THE ONE SOUND OUTPUT OF VOICE MODE (V-11, B-5). The machine's reply voice and the earcons used to write straight to an
 * AudioContext's destination, which iOS counts as "ambient" sound and cuts when the page goes to the background. Here they
 * write to a MediaStreamAudioDestinationNode instead, and ONE `<audio>` element plays that stream, so iOS sees media.
 *
 * It is made, and the element started, inside the tap that starts voice mode (a browser lets sound start only from a
 * gesture; one output unlocked there lasts the page). Everything the browser gives comes through {@link OutputEnvironment}, so a
 * suite stands in a fake. Where the browser has no audio there is no output and the callers behave as they did.
 *
 * NOT KNOWN (G, T-2): whether iOS keeps a `srcObject` stream alive in the background. The graph is unchanged either way.
 */

/** The slice of the browser's AudioContext this output forwards: the player's and the earcons' needs, plus the stream node. */
interface OutputAudioContext {
  readonly currentTime: number;
  readonly outputLatency?: number;
  readonly state: string;
  resume(): Promise<void>;
  close(): Promise<void>;
  createBuffer: PlayerContext['createBuffer'];
  createBufferSource: PlayerContext['createBufferSource'];
  createOscillator: EarconContext['createOscillator'];
  createGain: EarconContext['createGain'];
  /** Where sound goes instead of the hardware: its `stream` is what the element plays. */
  createMediaStreamDestination(): { readonly stream: unknown };
}

/** The `<audio>` element, narrowed. */
export interface OutputElement {
  srcObject: unknown;
  setAttribute(name: string, value: string): void;
  play(): Promise<void>;
  pause(): void;
}

export interface OutputEnvironment {
  createContext(): OutputAudioContext;
  createElement(): OutputElement;
}

/** What the player and the earcons are given: a context whose `destination` is the stream node. */
export type SharedOutputContext = PlayerContext & EarconContext;

export interface VoiceOutput {
  readonly context: SharedOutputContext;
  /** Resumes the context and plays the element. Call it inside the tap. A refusal is not an error: the sound simply waits. */
  start(): void;
  /** Pauses the element (voice mode ended); the context stays for the next tap. */
  release(): void;
}

const ignore = (): void => undefined;

/** Makes the output, or `null` where the browser has no audio. */
export function createVoiceOutput(environment: OutputEnvironment): VoiceOutput | null {
  let real: OutputAudioContext;
  let element: OutputElement;
  try {
    real = environment.createContext();
    const node = real.createMediaStreamDestination();
    element = environment.createElement();
    element.srcObject = node.stream;
    // iOS plays an element inline only with this attribute (the `playsInline` property is a video element's).
    element.setAttribute('playsinline', '');
    const context: SharedOutputContext = {
      get currentTime() {
        return real.currentTime;
      },
      get outputLatency() {
        return real.outputLatency;
      },
      get state() {
        return real.state;
      },
      destination: node,
      resume: () => real.resume(),
      close: () => real.close(),
      createBuffer: (channels, length, sampleRate) => real.createBuffer(channels, length, sampleRate),
      createBufferSource: () => real.createBufferSource(),
      createOscillator: () => real.createOscillator(),
      createGain: () => real.createGain(),
    };
    return {
      context,
      start: () => {
        void real.resume().catch(ignore);
        void element.play().catch(ignore);
      },
      release: () => element.pause(),
    };
  } catch {
    return null;
  }
}

function browserEnvironment(): OutputEnvironment {
  return {
    createContext: () => new AudioContext() as unknown as OutputAudioContext,
    createElement: () => {
      const element = document.createElement('audio');
      element.hidden = true;
      document.body.append(element);
      return element;
    },
  };
}

let shared: VoiceOutput | null = null;

/**
 * Makes (once for the page) the output and starts it. Call it INSIDE the tap that starts voice mode. A later tap plays the
 * element again; where the browser has no audio, nothing is made and a later tap tries again.
 */
export function unlockVoiceOutput(environment: OutputEnvironment = browserEnvironment()): void {
  shared ??= createVoiceOutput(environment);
  shared?.start();
}

/** The context the reply player and the earcons write to, or `null` before {@link unlockVoiceOutput} (or where there is no audio). */
export const sharedOutputContext = (): SharedOutputContext | null => shared?.context ?? null;

/** Voice mode ended: the element stops playing, so nothing is left "playing" on a lock screen. */
export function releaseVoiceOutput(): void {
  shared?.release();
}

/** Drops the page's output (a suite; nothing in the app calls it). */
export function forgetVoiceOutput(): void {
  shared = null;
}
