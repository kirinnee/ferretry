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

/** How long a start waits for Direct's `play()` after the loopback fell back: a stalled Direct start goes on as it always has. */
const RESTORE_DEADLINE_MS = 1000;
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
  createGain(): ReturnType<EarconContext['createGain']> & { disconnect(): void };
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
  /** How long the loopback may take to connect AND play before the start goes back to the direct path. */
  readonly connectDeadlineMs?: number;
  /** How long a start waits for Direct's own `play()` after a fallback before it goes on as a Direct start does. */
  readonly restoreDeadlineMs?: number;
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
   * Where this device chose the loopback it returns a promise that resolves once the route has settled (the loopback playing, or
   * Direct again), bounded by the deadline; the caller waits for it before voice mode is ready. Direct returns nothing to wait for.
   */
  reopen(): Promise<void> | undefined;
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
    /**
     * Where the loopback is chosen, EVERY source and earcon writes to this one gain node (made on first use, so Direct's graph is
     * unchanged), and a route change moves the node, not the sources: sound already scheduled moves with it.
     */
    let output: ReturnType<OutputAudioContext['createGain']> | null = null;
    const steer = (target: unknown): void => {
      routed = target;
      if (output === null) return;
      output.disconnect();
      output.connect(target);
    };
    const destination = (): unknown => {
      if (output === null && wantsLoopback()) {
        output = real.createGain();
        output.connect(routed);
      }
      return output ?? routed;
    };
    const play = (): Promise<void> =>
      element.play().then(
        () => {
          if (!hardware) steer(node);
        },
        (cause: unknown) => {
          steer(real.destination);
          report(codeOf(cause));
        },
      );
    /** The loopback in use now (connected and playing). `null`: none. */
    let loop: LoopbackConnection | null = null;
    /** True once the element plays the loopback's stream: only then is the sound heard `delayS()` later than the context's clock says. */
    let onRemote = false;
    /** Bumped by every connect and every teardown: a connection that comes up after either is closed, never used. */
    let generation = 0;
    /** Gives up the attempt in progress at once: closes a pair still negotiating, and stops its deadline. */
    let abandon: (() => void) | null = null;
    // The delay follows where the sound really goes: after a hardware fallback a reconnect's loopback is not what is heard.
    const lag = (): number => (onRemote && !hardware ? (loop?.delayS() ?? 0) : 0);
    /**
     * Set from the tap that starts voice mode, only when this device chose the loopback, until the route has SETTLED (the loopback
     * is playing, or Direct is again). Voice mode is not ready before then: the microphone does not start capturing and the lines
     * waiting for the stream are not sent, so no reply can exist while the element changes route and nothing is ever held.
     */
    type Starting = { readonly promise: Promise<void>; readonly end: () => void; owner: number | null };
    let starting: Starting | null = null;
    /** The window the attempt in progress (or its Direct restore) settles: only that attempt ends it. */
    let attemptWindow: Starting | null = null;
    /** True once a Direct restore stalled: sound goes straight to the hardware for the rest of the session. */
    let hardware = false;
    const newWindow = (): Starting => {
      let end = (): void => undefined;
      const promise = new Promise<void>(resolve => (end = resolve));
      return { promise, end, owner: null };
    };
    const endWindow = (window: Starting | null): void => {
      if (window === null) return;
      if (starting === window) starting = null;
      if (attemptWindow === window) attemptWindow = null;
      window.end();
    };
    /** Every stream that opens needs ITS OWN reopen's route settled: a window no attempt owns yet, or a fresh one. */
    const awaitNextAttempt = (): Starting => {
      if (starting === null || starting.owner !== null) starting = newWindow();
      return starting;
    };
    /** The attempt `mine` takes the window that is waiting for one. */
    const claimWindow = (mine: number): Starting => {
      const window = awaitNextAttempt();
      window.owner = mine;
      attemptWindow = window;
      return window;
    };
    /** Resolves `true` when `promise` does, `false` after `ms` if it has not. */
    const within = (promise: Promise<void>, ms: number): Promise<boolean> =>
      new Promise<boolean>(resolve => {
        const timer = setTimeout(() => resolve(false), ms);
        void promise.then(() => {
          clearTimeout(timer);
          resolve(true);
        });
      });
    const wantsLoopback = (): boolean => environment.route?.() === 'loopback' && environment.createPeer !== undefined;
    /**
     * The direct path again: the element plays the node's own stream. Says why when `code` is given (the voice log). The node was
     * the destination of every source all along, so sound already scheduled keeps sounding: only what rendered while the element
     * re-opens is missed. A start that was waiting for the route is let go once Direct plays (or after a short bound).
     */
    const goDirect = (code?: string): void => {
      generation += 1;
      abandon?.();
      abandon = null;
      loop?.close();
      loop = null;
      onRemote = false;
      // Superseded or released: its window is let go now (a lost route keeps it until Direct plays).
      if (code === undefined) {
        endWindow(attemptWindow);
        return;
      }
      report(code);
      element.srcObject = node.stream;
      // This restore settles only the attempt that began it: a newer attempt bumps `generation` and owns its own window.
      const mine = generation;
      const owned = attemptWindow;
      void within(play(), environment.restoreDeadlineMs ?? RESTORE_DEADLINE_MS).then(played => {
        if (!played && mine === generation) {
          // Direct's play is stalled: scheduled sound would render into a silent element. It goes to the hardware instead.
          hardware = true;
          steer(real.destination);
          report('loopback-restore-stalled');
        }
        if (mine === generation) endWindow(owned);
      });
    };
    /**
     * Tries the loopback for this start, BEFORE voice mode is ready. One deadline covers negotiation AND playback: the element is
     * moved to the remote stream once the pair is connected, and `play()` on it is awaited. If the pair is refused, `play()` is
     * refused, or the deadline passes, the element goes back to the direct stream (the node it was fed all along), Direct's own
     * `play()` is awaited (bounded) and the log says so. Only then does {@link starting} end.
     */
    const connectLoopback = (): Promise<void> | undefined => {
      const makePeer = environment.createPeer;
      if (!wantsLoopback() || makePeer === undefined) {
        endWindow(starting);
        return undefined;
      }
      const mine = generation;
      const mineWindow = claimWindow(mine);
      const deadlineMs = environment.connectDeadlineMs ?? CONNECT_DEADLINE_MS;
      const attempt = openLoopback(node.stream as LoopbackStream, makePeer, deadlineMs);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const expired = new Promise<'expired'>(resolve => {
        timer = setTimeout(() => resolve('expired'), deadlineMs);
      });
      abandon = () => {
        clearTimeout(timer);
        attempt.cancel();
      };
      const run = async (): Promise<void> => {
        let connection: LoopbackConnection | 'expired';
        try {
          connection = await Promise.race([attempt, expired]);
        } catch (code: unknown) {
          if (mine !== generation) return;
          // Refused or timed out before the element was moved: it still plays Direct.
          clearTimeout(timer);
          abandon = null;
          report(typeof code === 'string' ? code : 'loopback-refused');
          endWindow(mineWindow);
          return;
        }
        if (connection === 'expired') {
          // A pair that comes up after the deadline is never used.
          void attempt.then(late => late.close(), ignore);
          if (mine === generation) goDirect('loopback-fallback');
          return;
        }
        if (mine !== generation) {
          connection.close();
          return;
        }
        loop = connection;
        // Either end going is the route going: Direct again at once, the scheduled sound keeps playing on the node.
        connection.onLost(() => {
          if (mine === generation) goDirect('loopback-lost');
        });
        element.srcObject = connection.remote;
        const played = await Promise.race([
          element.play().then(
            () => true,
            () => false,
          ),
          expired,
        ]);
        if (mine !== generation) return;
        if (played !== true) {
          goDirect('loopback-fallback');
          return;
        }
        clearTimeout(timer);
        abandon = null;
        // Only now is the sound heard `delayS()` later than the context's clock says.
        onRemote = true;
        if (!hardware) steer(node);
        endWindow(mineWindow);
      };
      void run();
      return mineWindow.promise;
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
        return destination();
      },
      // The loopback's own delay, apart from the platform's: the player's "heard" window moves by it, never by the platform's alone.
      get replyLagS() {
        return lag();
      },
      // Non-null from the tap until the route has settled (loopback chosen only): voice mode is not ready before it.
      // A stream that opens on the loopback waits for the route attempt ITS microphone makes, never for an earlier, settled one.
      settling: () => (wantsLoopback() ? awaitNextAttempt().promise : (starting?.promise ?? null)),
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
      createBufferSource: () => real.createBufferSource(),
      createOscillator: () => real.createOscillator(),
      createGain: () => real.createGain(),
    };
    return {
      context,
      start: () => {
        void real.resume().catch(ignore);
        void play();
        // The route is settled before voice mode is ready, so from the tap until then the reply stream waits (Direct: never).
        if (wantsLoopback()) awaitNextAttempt();
      },
      ensurePlaying: () => {
        if (!element.paused) return;
        if (real.state === 'suspended') void real.resume().catch(ignore);
        void play();
      },
      release: () => {
        element.pause();
        // Voice mode ended: no peer connection runs in the background. The next start is direct until its own reopen connects.
        // A pair still connecting is outdated too: it is closed when it comes up, never used.
        const wasLooped = loop !== null;
        goDirect();
        if (wasLooped) element.srcObject = node.stream;
        hardware = false;
        endWindow(starting);
      },
      reopen: () => {
        // Same element (iOS lets only the one the tap played keep playing, and its Media Session wiring stays), same stream node:
        // assigning `srcObject` runs the element's load again, which closes its output sink and opens a new one; the load pauses
        // the element, so it is played again at once.
        goDirect();
        element.srcObject = node.stream;
        void play();
        // The loopback (when this device chose it) is made now, opened after the microphone like the sink above, and the caller
        // WAITS for it: the route has settled (loopback playing, or Direct again) before the first turn can be sent.
        return connectLoopback();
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
export function reopenVoiceOutput(): Promise<void> | undefined {
  return shared?.reopen();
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
