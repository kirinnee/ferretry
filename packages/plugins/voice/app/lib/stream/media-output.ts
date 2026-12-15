import type { EarconContext } from '../voice-mode/earcon.ts';
import type { PlayerContext } from './reply-player.ts';
import {
  browserPeerFactory,
  type LoopbackConnection,
  type LoopbackStream,
  openLoopback,
  CONNECT_DEADLINE_MS,
  type PeerFactory,
} from './reply-loopback.ts';
import { LIVE_VOICE_SETTINGS_KEY, parseLiveVoiceSettings } from '../voice-chat/live-settings.ts';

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
  /** The output clock paired with a `performance.now()` reading, without the main thread's jitter (where the browser has it). */
  getOutputTimestamp?(): { readonly contextTime?: number; readonly performanceTime?: number };
  /** The hardware, where sound goes when the element cannot play. */
  readonly destination: unknown;
  resume(): Promise<void>;
  suspend?(): Promise<void>;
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
  readonly paused: boolean;
  setAttribute(name: string, value: string): void;
  play(): Promise<void>;
  pause(): void;
}

export interface OutputEnvironment {
  createContext(): OutputAudioContext;
  createElement(): OutputElement;
  /** "Reply audio route" (this device's setting), read each time the output is opened; absent, the sound goes direct. */
  route?(): ReplyRoute;
  /** Makes one in-page peer connection with no ICE servers, for the loopback route; absent, the loopback is not offered. */
  createPeer?: PeerFactory;
  /** How long the loopback may take to connect before the start stays on the direct path. */
  readonly connectDeadlineMs?: number;
}

/** Where the reply sound goes: straight to the element's stream, or through a local peer-connection pair first. */
type ReplyRoute = 'direct' | 'loopback';

/** What the player and the earcons are given: a context whose `destination` is the stream node. */
export type SharedOutputContext = PlayerContext & EarconContext;

export interface VoiceOutput {
  readonly context: SharedOutputContext;
  /** Resumes the context and plays the element. Call it inside the tap. A refusal sends the sound to the real destination (and logs a code) until a later play works. */
  start(): void;
  /** Plays the element again if it is paused (refused, or paused by the OS); a no-op while it plays. */
  ensurePlaying(): void;
  /** Pauses the element (voice mode ended); the context stays for the next tap. */
  release(): void;
  /**
   * Opens the element's output stream AGAIN, now. Chrome on Android tags an output's usage when the stream is CREATED: a voice call
   * only if the microphone was already open, media otherwise. The tap made this output before the microphone existed, so once the
   * microphone is live the same stream is handed to the same element again (a new load, so a new sink) and played.
   */
  reopen(): void;
}

const ignore = (): void => undefined;

/** The name of a refusal, never its message: a code is all that is logged. */
const codeOf = (cause: unknown): string => (cause instanceof Error ? cause.name : 'unknown');

/** Makes the output, or `null` where the browser has no audio. */
export function createVoiceOutput(
  environment: OutputEnvironment,
  report: (code: string) => void = ignore,
): VoiceOutput | null {
  let real: OutputAudioContext;
  let element: OutputElement;
  try {
    real = environment.createContext();
    const node = real.createMediaStreamDestination();
    element = environment.createElement();
    element.srcObject = node.stream;
    // iOS plays an element inline only with this attribute (the `playsInline` property is a video element's).
    element.setAttribute('playsinline', '');
    /** Where sound goes now: the stream the element plays, or (while the element cannot play) the real destination, so sound is never lost. */
    let routed: unknown = node;
    const play = (): void => {
      element.play().then(
        () => {
          routed = node;
        },
        (cause: unknown) => {
          routed = real.destination;
          report(codeOf(cause));
        },
      );
    };
    /** The loopback in use now (connected, maybe not yet playing). `null`: none. */
    let loop: LoopbackConnection | null = null;
    /** True once the element plays the loopback's stream: only then is the sound heard `delayS()` later than the context's clock says. */
    let onRemote = false;
    /** Bumped by every connect and every teardown: a connection that comes up after either is closed, never used. */
    let generation = 0;
    /** Gives up the attempt in progress at once: closes a pair still negotiating, and stops its deadline and its wait for a quiet moment. */
    let abandon: (() => void) | null = null;
    /** The context time up to which sound is scheduled: the loopback is never switched in while any is queued. */
    let busyUntil = 0;
    const lag = (): number => (onRemote ? (loop?.delayS() ?? 0) : 0);
    /**
     * Set while the element is being handed to the remote stream and its `play()` has not answered: nothing is audible then, so the
     * player holds a reply that arrives (its samples kept, not rendered) until this settles, and plays it on the route that won.
     */
    let handoff: { readonly promise: Promise<void>; readonly end: () => void } | null = null;
    const endHandoff = (): void => {
      const held = handoff;
      handoff = null;
      held?.end();
    };
    /** The direct path again: the element plays the node's own stream. Says why when `code` is given (the voice log). */
    const goDirect = (code?: string): void => {
      generation += 1;
      abandon?.();
      abandon = null;
      loop?.close();
      loop = null;
      onRemote = false;
      if (code !== undefined) {
        report(code);
        element.srcObject = node.stream;
        play();
      }
      endHandoff();
    };
    /**
     * Tries the loopback for this start. Until it is up AND playing the element keeps playing the direct stream, so no reply is ever
     * lost waiting for it. The ONE deadline covers negotiation and playback: the element is moved to the remote stream only once the
     * pair is connected and nothing is queued (never in the middle of a reply), and if its `play()` is refused, or not answered by the
     * deadline, the element goes back to the direct stream (the node it was fed all along) and the log says so.
     */
    const connectLoopback = (): void => {
      const makePeer = environment.createPeer;
      goDirect();
      if (environment.route?.() !== 'loopback' || makePeer === undefined) return;
      const mine = generation;
      const deadlineMs = environment.connectDeadlineMs ?? CONNECT_DEADLINE_MS;
      let quiet: ReturnType<typeof setTimeout> | undefined;
      const attempt = openLoopback(node.stream as LoopbackStream, makePeer, deadlineMs);
      const deadline = setTimeout(() => {
        if (mine === generation) goDirect('loopback-fallback');
      }, deadlineMs);
      abandon = () => {
        clearTimeout(deadline);
        clearTimeout(quiet);
        attempt.cancel();
      };
      const settle = (): void => {
        clearTimeout(deadline);
        clearTimeout(quiet);
      };
      /** Switches the element to the remote stream at the first moment nothing is queued, and plays it. */
      const switchIn = (connection: LoopbackConnection): void => {
        if (mine !== generation) return;
        if (busyUntil > real.currentTime) {
          quiet = setTimeout(() => switchIn(connection), 50);
          return;
        }
        let end = (): void => undefined;
        handoff = { promise: new Promise<void>(resolve => (end = resolve)), end };
        element.srcObject = connection.remote;
        element.play().then(
          () => {
            if (mine !== generation) return;
            settle();
            // Only now is the sound heard `delayS()` later than the context's clock says, and a held reply is let go onto the remote.
            onRemote = true;
            routed = node;
            endHandoff();
          },
          () => {
            if (mine === generation) goDirect('loopback-fallback');
          },
        );
      };
      attempt.then(
        connection => {
          if (mine !== generation) {
            connection.close();
            return;
          }
          loop = connection;
          connection.onLost(() => {
            if (mine === generation) goDirect('loopback-lost');
          });
          switchIn(connection);
        },
        (code: unknown) => {
          if (mine !== generation) return;
          settle();
          abandon = null;
          report(typeof code === 'string' ? code : 'loopback-refused');
        },
      );
    };
    const context: SharedOutputContext = {
      get currentTime() {
        return real.currentTime;
      },
      // The sound is heard `lag()` after the context's clock says: the word clock, captions and echo timeline follow the speaker.
      get outputLatency() {
        return (real.outputLatency ?? 0) + lag();
      },
      get state() {
        return real.state;
      },
      get destination() {
        return routed;
      },
      // The loopback's own delay, apart from the platform's: the player's "heard" window moves by it, never by the platform's alone.
      get replyLagS() {
        return lag();
      },
      // A reply that arrives while the element is being handed to the remote stream waits for it (see `handoff`).
      handoff: () => handoff?.promise ?? null,
      // The echo canceller's clock (`echo-reference.ts`): read through, so its timeline is the output's own, not a main-thread read.
      ...(real.getOutputTimestamp === undefined
        ? {}
        : {
            getOutputTimestamp: () => {
              const stamp = real.getOutputTimestamp?.() ?? {};
              const behind = lag();
              return behind === 0 || stamp.contextTime === undefined
                ? stamp
                : { ...stamp, contextTime: stamp.contextTime - behind };
            },
          }),
      resume: () => real.resume(),
      ...(real.suspend === undefined ? {} : { suspend: () => real.suspend?.() ?? Promise.resolve() }),
      // The page's one output outlives any one player or panel: nothing that is handed it can close it.
      close: async () => undefined,
      createBuffer: (channels, length, sampleRate) => real.createBuffer(channels, length, sampleRate),
      createBufferSource: () => {
        const source = real.createBufferSource();
        const begin = source.start.bind(source);
        // Where the queue ends, so a loopback is switched in only when nothing is waiting to be heard.
        source.start = (when: number) => {
          busyUntil = Math.max(busyUntil, when + ((source.buffer as { duration?: number } | null)?.duration ?? 0));
          begin(when);
        };
        return source;
      },
      createOscillator: () => real.createOscillator(),
      createGain: () => real.createGain(),
    };
    return {
      context,
      start: () => {
        void real.resume().catch(ignore);
        play();
      },
      ensurePlaying: () => {
        if (!element.paused) return;
        if (real.state === 'suspended') void real.resume().catch(ignore);
        play();
      },
      release: () => {
        element.pause();
        // Voice mode ended: no peer connection runs in the background. The next start is direct until its own reopen connects.
        // A pair still connecting is outdated too: it is closed when it comes up, never used.
        const wasLooped = loop !== null;
        goDirect();
        if (wasLooped) element.srcObject = node.stream;
      },
      reopen: () => {
        // Same element (iOS lets only the one the tap played keep playing, and its Media Session wiring stays), same stream node:
        // assigning `srcObject` runs the element's load again, which closes its output sink and opens a new one; the load pauses
        // the element, so it is played again at once.
        goDirect();
        element.srcObject = node.stream;
        play();
        // The loopback (when this device chose it) comes up behind that, opened after the microphone like the sink above.
        connectLoopback();
      },
    };
  } catch {
    return null;
  }
}

/** This device's "Reply audio route", read from its own settings record each time (a storage that refuses reads gives the default). */
function storedRoute(): ReplyRoute {
  try {
    return parseLiveVoiceSettings(globalThis.localStorage.getItem(LIVE_VOICE_SETTINGS_KEY)).replyRoute;
  } catch {
    return 'direct';
  }
}

function browserEnvironment(): OutputEnvironment {
  return {
    route: storedRoute,
    ...(typeof RTCPeerConnection === 'undefined' ? {} : { createPeer: browserPeerFactory }),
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
/** How many panels hold the output now: the element is paused only when the last lets go. */
let holders = 0;

/**
 * Makes (once for the page) the output and starts it. Call it INSIDE the tap that starts voice mode. `report` is told the CODE (an error name, never its message) of a play the browser refused. A later tap plays the
 * element again; where the browser has no audio, nothing is made and a later tap tries again.
 */
export function unlockVoiceOutput(
  environment: OutputEnvironment = browserEnvironment(),
  report: (code: string) => void = ignore,
): void {
  shared ??= createVoiceOutput(environment, report);
  shared?.start();
}

/** The context the reply player and the earcons write to, or `null` before {@link unlockVoiceOutput} (or where there is no audio). */
export const sharedOutputContext = (): SharedOutputContext | null => shared?.context ?? null;

/**
 * Re-opens the page's output sink; call it once the microphone is LIVE, on every voice-mode start (see {@link VoiceOutput.reopen}).
 * Nothing shared (no audio, or no tap yet): nothing happens.
 */
export function reopenVoiceOutput(): void {
  shared?.reopen();
}

/** Plays the element again if it is paused (a refused or OS-paused play): the next reply, the page back, the lock screen's Play. */
export function wakeVoiceOutput(): void {
  shared?.ensurePlaying();
}

/**
 * A voice-mode panel takes hold of the output until the returned call is made. When the LAST holder lets go (voice mode ended
 * everywhere) the element stops playing, so nothing is left "playing" on a lock screen; one panel ending never silences another.
 */
export function holdVoiceOutput(): () => void {
  holders += 1;
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    holders -= 1;
    if (holders === 0) shared?.release();
  };
}

/** Drops the page's output (a suite; nothing in the app calls it). */
export function forgetVoiceOutput(): void {
  shared = null;
  holders = 0;
}
