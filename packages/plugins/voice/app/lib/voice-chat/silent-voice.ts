/**
 * A READING THIS DEVICE DID NOT BEGIN. iOS lets speech start only from a tap, and a call may learn only later that the device reads it: the
 * browser then takes the words and says nothing, with no error. So a reading that has not begun after a moment is kept, and the page offers
 * one plain button: its press says the same words inside the tap. Never silence without a word.
 *
 * AND UNTIL THE BROWSER SAYS IT BEGAN, NOTHING SOUNDS (`waits`): the microphone is the person's then, exactly as when nobody speaks. Taken for
 * speech, that silence would hide what the person says from the ferret, or prove a loudspeaker harmless that was never heard.
 */
/** A piece handed over this soon after the last sound goes on with it: the loudspeaker's tail, and the breath between two pieces. */
const GOES_ON_MS = 1_000;

export interface SilentVoice {
  /** Says the kept words, from inside a tap; `null` when nothing waits for one. */
  get(): (() => void) | null;
  set(again: (() => void) | null): void;
  subscribe(listener: () => void): () => void;
  /** Whether a page is there to offer the button: with nobody to press it, a refused reading ends as it always did. */
  watched(): boolean;
  /** One of the page's speakers is being heard, or no longer: a reading behind it waits its turn, not for a tap. */
  speaks(speaker: object, on: boolean): void;
  busy(): boolean;
  /** A speaker gave the browser words; until {@link speaks} they are not heard. */
  handed(speaker: object): void;
  /** The speaker's reading is over, however it ended. */
  ends(speaker: object): void;
  /** Nothing of the page sounds, and words are with the browser or a button stands for them. */
  waits(): boolean;
}

export function createSilentVoice(now: () => number = () => performance.now()): SilentVoice {
  let again: (() => void) | null = null;
  const listeners = new Set<() => void>();
  const speaking = new Set<object>();
  const unheard = new Set<object>();
  let lastSound = Number.NEGATIVE_INFINITY;
  // What sounds wins, whoever's button stands: the microphone would hear it.
  const waits = (): boolean => speaking.size === 0 && (again !== null || unheard.size > 0);
  /** Tells the page where the answer of {@link SilentVoice.waits} or the button changed. */
  const changing = (change: () => void): void => {
    const before = [again, waits()];
    change();
    if (before[0] === again && before[1] === waits()) return;
    for (const listener of [...listeners]) listener();
  };
  const quiet = (speaker: object): void => {
    if (speaking.delete(speaker)) lastSound = now();
  };
  return {
    get: () => again,
    set: next =>
      changing(() => {
        again = next;
      }),
    subscribe: listener => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    watched: () => listeners.size > 0,
    speaks: (speaker, on) =>
      changing(() => {
        if (!on) return quiet(speaker);
        speaking.add(speaker);
        // The browser speaks: what else it holds is behind this, and goes on with it.
        unheard.clear();
      }),
    busy: () => speaking.size > 0,
    handed: speaker =>
      changing(() => {
        if (speaking.size === 0 && now() - lastSound >= GOES_ON_MS) unheard.add(speaker);
      }),
    ends: speaker =>
      changing(() => {
        quiet(speaker);
        unheard.delete(speaker);
      }),
    waits,
  };
}

/** This page's one: the browser has one voice, whichever part of the page speaks with it. */
export const silentVoice: SilentVoice = createSilentVoice();
