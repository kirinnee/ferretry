/**
 * A READING THIS DEVICE DID NOT BEGIN. iOS lets speech start only from a tap, and a call may learn only later that the device reads it: the
 * browser then takes the words and says nothing, with no error. So a reading that has not begun after a moment is kept, and the page offers
 * one plain button: its press says the same words inside the tap. Never silence without a word.
 */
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
}

export function createSilentVoice(): SilentVoice {
  let again: (() => void) | null = null;
  const listeners = new Set<() => void>();
  const speaking = new Set<object>();
  return {
    get: () => again,
    set: next => {
      if (again === next) return;
      again = next;
      for (const listener of [...listeners]) listener();
    },
    subscribe: listener => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    watched: () => listeners.size > 0,
    speaks: (speaker, on) => {
      if (on) speaking.add(speaker);
      else speaking.delete(speaker);
    },
    busy: () => speaking.size > 0,
  };
}

/** This page's one: the browser has one voice, whichever part of the page speaks with it. */
export const silentVoice: SilentVoice = createSilentVoice();
