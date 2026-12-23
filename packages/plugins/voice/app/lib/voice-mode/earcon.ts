/**
 * EARCONS (V-4): short, quiet sounds that say where a call is without a word. One when the person can be heard for the first time on a
 * stream (the machine listens AND real sound has left the page), one when the machine's state for the turn first turns `working` (it
 * set that at the pause, before the decode), one when the first spoken line starts. All are the same tick at another pitch, made in
 * WebAudio (no file): the first once per stream (and not again within 10 s in one call, so a flapping link does not tick on), the others at most once per turn, and never while Mute is on or Sounds is off. A tick
 * is far shorter than the least speech the machine's detector reports (`MIN_SPEECH_MS`), so it is never a turn of its own.
 *
 * The sound comes from ONE audio context made inside the tap that starts voice mode (`unlockVoiceOutput`, `lib/stream/media-output.ts`, which also plays it through one `<audio>` element): a browser, iOS
 * above all, lets sound start only from a gesture. Everything else here is plain functions over a context handed in, so a
 * suite stands in a fake.
 */

import type { MicHearing } from '../stream/mic-types.ts';

/** The slice of the browser's audio this file touches. */
export interface EarconContext {
  readonly currentTime: number;
  readonly state: string;
  readonly destination: unknown;
  resume(): Promise<void>;
  createOscillator(): {
    type: string;
    readonly frequency: { value: number };
    connect(destination: unknown): void;
    start(when: number): void;
    stop(when: number): void;
  };
  createGain(): {
    readonly gain: {
      setValueAtTime(value: number, when: number): void;
      linearRampToValueAtTime(value: number, when: number): void;
      exponentialRampToValueAtTime(value: number, when: number): void;
    };
    connect(destination: unknown): void;
  };
}

/** How long one earcon lasts. */
const EARCON_SECONDS = 0.12;
/** The loudest sample of an earcon: 0.125 of full scale is -18 dBFS. */
const EARCON_PEAK = 0.125;
const READY_HZ = 660;
const HEARD_HZ = 880;
const SPEAKING_HZ = 1175;
const ATTACK_SECONDS = 0.008;
/** The floor an exponential ramp can reach (it cannot reach 0). */
const FLOOR = 0.0001;

export interface EarconDeps {
  /** The audio context to sound through, or `null` when there is none (never unlocked, or the browser refused). */
  readonly context: () => EarconContext | null;
  /** Sounds on? Read each time. */
  readonly enabled: () => boolean;
  /** Is the person muted? Read each time. */
  readonly muted: () => boolean;
  /** Asked once per stream, when the person can be heard: may that tick sound ({@link createReadyLimit})? */
  readonly mayTickReady: () => boolean;
}

/** The least time between two "you can talk" ticks of one call. */
const READY_AGAIN_MS = 10_000;

/** One rule over all the streams of a page: a call ticks "you can talk" at most once in 10 s, and a new call always ticks. */
export function createReadyLimit(now: () => number): (call: string) => boolean {
  let last: { readonly call: string; readonly at: number } | undefined;
  return call => {
    if (last?.call === call && now() - last.at < READY_AGAIN_MS) return false;
    last = { call, at: now() };
    return true;
  };
}

export interface Earcons {
  /** Whether real sound leaves the page is now `hearing`: sounds once, when it does and the machine listens. */
  micHearing(hearing: MicHearing): void;
  /** The machine's state for `turn` is now `state`: sounds once, the first time a turn turns `working`. */
  turnState(turn: number, state: string): void;
  /** The first sound of a reply line started: sounds once for the turn in progress. */
  firstLine(): void;
}

/** One stream's earcons. Make a new one per stream: the turn it has already sounded for belongs to that stream. */
export function createEarcons(deps: EarconDeps): Earcons {
  let turn = -1;
  let machineReady = false;
  let micOpen = false;
  let readySounded = false;
  let heardSounded = false;
  let speakingSounded = false;
  const newTurn = (next: number): void => {
    if (next === turn) return;
    turn = next;
    heardSounded = false;
    speakingSounded = false;
  };
  const sound = (hz: number): void => {
    // A muted or switched-off moment is spent: the caller marks it done first, so a later unmute does not replay it.
    if (!deps.enabled() || deps.muted()) return;
    try {
      const context = deps.context();
      if (context === null) return;
      if (context.state === 'suspended') void context.resume().catch(() => undefined);
      tick(context, hz);
    } catch {
      // A sound that cannot be made is not worth ending a conversation for.
    }
  };
  const ready = (): void => {
    if (readySounded || !machineReady || !micOpen) return;
    readySounded = true;
    // A tick left out is spent, not played later.
    if (deps.mayTickReady()) sound(READY_HZ);
  };
  return {
    micHearing(hearing) {
      micOpen = hearing === 'open';
      ready();
    },
    turnState(next, state) {
      machineReady = state !== 'loading';
      ready();
      if (state !== 'working') return;
      newTurn(next);
      if (heardSounded) return;
      heardSounded = true;
      sound(HEARD_HZ);
    },
    firstLine() {
      if (speakingSounded) return;
      speakingSounded = true;
      sound(SPEAKING_HZ);
    },
  };
}

/** A soft sine tick: a quick rise (no click), then a fall to silence over {@link EARCON_SECONDS}. */
function tick(context: EarconContext, hz: number): void {
  const at = context.currentTime;
  const oscillator = context.createOscillator();
  const gain = context.createGain();
  oscillator.type = 'sine';
  oscillator.frequency.value = hz;
  gain.gain.setValueAtTime(0, at);
  gain.gain.linearRampToValueAtTime(EARCON_PEAK, at + ATTACK_SECONDS);
  gain.gain.exponentialRampToValueAtTime(FLOOR, at + EARCON_SECONDS);
  oscillator.connect(gain);
  gain.connect(context.destination);
  oscillator.start(at);
  oscillator.stop(at + EARCON_SECONDS);
}
