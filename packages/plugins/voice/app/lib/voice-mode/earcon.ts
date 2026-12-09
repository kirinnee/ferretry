/**
 * EARCONS (V-4): two short, quiet sounds that say "the machine heard you" without a word. One when the machine's state for
 * the turn first turns `working` (it set that at the pause, before the decode), one when the first spoken line starts.
 * Both are made in WebAudio (no file), at most once per turn each, and never while Mute is on or Sounds is off.
 *
 * The sound comes from ONE audio context made inside the tap that starts voice mode (`unlockEarconContext`): a browser, iOS
 * above all, lets sound start only from a gesture. Everything else here is plain functions over a context handed in, so a
 * suite stands in a fake.
 */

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
}

export interface Earcons {
  /** The machine's state for `turn` is now `state`: sounds once, the first time a turn turns `working`. */
  turnState(turn: number, state: string): void;
  /** The first sound of a reply line started: sounds once for the turn in progress. */
  firstLine(): void;
}

/** One stream's earcons. Make a new one per stream: the turn it has already sounded for belongs to that stream. */
export function createEarcons(deps: EarconDeps): Earcons {
  let turn = -1;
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
  return {
    turnState(next, state) {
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

let shared: EarconContext | null = null;

/**
 * Makes (once) and resumes the audio context the earcons sound through. Call it INSIDE the tap that starts voice mode. Where the
 * browser has no audio, or refuses, there is no context and the earcons stay silent.
 */
export function unlockEarconContext(): void {
  try {
    shared ??= new AudioContext() as unknown as EarconContext;
    void shared.resume().catch(() => undefined);
  } catch {
    shared = null;
  }
}

/** The context made by {@link unlockEarconContext}, or `null` before it (or where there is none). */
export const sharedEarconContext = (): EarconContext | null => shared;
