import type { OutputElement, OutputEnvironment } from '../../../app/lib/stream/media-output.ts';

interface GainFake {
  readonly gain: Record<'setValueAtTime' | 'linearRampToValueAtTime' | 'exponentialRampToValueAtTime', () => void>;
  target: unknown;
  connect(destination: unknown): void;
  disconnect(): void;
}

/** A fake browser output (context, stream node, one audio element) with a log of what was done to it. */
export const outputRig = (
  over: {
    contextFails?: boolean;
    playFails?: boolean;
    noDestination?: boolean;
    /** The browser's `getOutputTimestamp` answer; left out, the context has none (an old browser). */
    timestamp?: { contextTime: number; performanceTime: number };
  } = {},
) => {
  const log = {
    contexts: 0,
    elements: 0,
    resumes: 0,
    suspends: 0,
    closes: 0,
    plays: 0,
    pauses: 0,
    destinations: 0,
    connected: [] as unknown[],
    /** Every `srcObject` the element was given, in order: each assignment is a new load, so a new output sink. */
    sources: [] as unknown[],
  };
  const gains: GainFake[] = [];
  /** Where sound written to `destination` is heard, following every gain node it passes through: the node, the hardware or nothing. */
  const heardAt = (destination: unknown): unknown => {
    let at = destination;
    while (gains.includes(at as GainFake)) at = (at as GainFake).target;
    return at;
  };
  const stream = { id: 'stream', getAudioTracks: () => [{ id: 'track' }] };
  const hardware = { id: 'hardware' };
  const state = {
    paused: true,
    playFails: over.playFails === true,
    /** The context's clock, moved by a test. */
    time: 4,
    /** What the element does when told to play the given source: `undefined` follows `playFails`; `'hang'` never answers. */
    playPolicy: undefined as undefined | ((source: unknown) => 'ok' | 'fail' | 'hang'),
  };
  const node = { stream };
  let source: unknown = null;
  const element: OutputElement & { attributes: Record<string, string> } = {
    get srcObject() {
      return source;
    },
    set srcObject(next: unknown) {
      source = next;
      log.sources.push(next);
    },
    get paused() {
      return state.paused;
    },
    attributes: {},
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
    play: async () => {
      log.plays += 1;
      const policy = state.playPolicy?.(source);
      if (policy === 'hang') return new Promise<void>(() => undefined);
      if (policy === 'fail' || (policy === undefined && state.playFails))
        throw Object.assign(new Error('secret detail'), { name: 'NotAllowedError' });
      state.paused = false;
    },
    pause: () => {
      log.pauses += 1;
      state.paused = true;
    },
  };
  const environment: OutputEnvironment = {
    createContext: () => {
      log.contexts += 1;
      if (over.contextFails === true) throw new Error('no audio');
      return {
        get currentTime() {
          return state.time;
        },
        destination: hardware,
        outputLatency: 0.02,
        state: 'suspended',
        ...(over.timestamp === undefined ? {} : { getOutputTimestamp: () => over.timestamp ?? {} }),
        resume: async () => {
          log.resumes += 1;
        },
        suspend: async () => {
          log.suspends += 1;
        },
        close: async () => {
          log.closes += 1;
        },
        createBuffer: () => ({ copyToChannel: () => undefined, duration: 0 }),
        createBufferSource: () => ({
          buffer: null,
          connect: destination => void log.connected.push(destination),
          start: () => undefined,
          stop: () => undefined,
          onended: null,
        }),
        createOscillator: () => ({
          type: 'sine',
          frequency: { value: 0 },
          connect: () => undefined,
          start: () => undefined,
          stop: () => undefined,
        }),
        createGain: () => {
          const gain: GainFake = {
            gain: {
              setValueAtTime: () => undefined,
              linearRampToValueAtTime: () => undefined,
              exponentialRampToValueAtTime: () => undefined,
            },
            target: undefined,
            connect: destination => {
              gain.target = destination;
              log.connected.push(destination);
            },
            disconnect: () => {
              gain.target = undefined;
            },
          };
          gains.push(gain);
          return gain;
        },
        createMediaStreamDestination: () => {
          log.destinations += 1;
          return node;
        },
      };
    },
    createElement: () => {
      log.elements += 1;
      return element;
    },
  };
  return {
    log,
    environment,
    element,
    node,
    heardAt,
    gains,
    stream,
    hardware,
    /** Moves the context's clock to `seconds`. */
    setTime: (seconds: number): void => {
      state.time = seconds;
    },
    /** Decides, per played source, whether the element's `play()` answers, is refused or never answers. */
    playPolicy: (policy: (source: unknown) => 'ok' | 'fail' | 'hang'): void => {
      state.playPolicy = policy;
    },
    failPlays: (on: boolean): void => {
      state.playFails = on;
    },
  };
};
