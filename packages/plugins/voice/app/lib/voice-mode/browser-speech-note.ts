import { BROWSER_NOTE_STORAGE_KEY } from '../storage-names.ts';

/**
 * WHETHER THIS DEVICE HAS DISMISSED THE BROWSER-SPEECH DISCLOSURE, and for which engine ("your browser sends what you say to its
 * vendor's servers"). A per-device convenience, never the only place the sentence is: it stays one tap away on the notice's (i)
 * and in the Stop button's tooltip. Storage that refuses (private mode, blocked) reads as "not dismissed", so the notice shows
 * again; nothing here throws.
 *
 * The value is the engine the person dismissed it for. It is dismissed only while that engine is the one that listens: when
 * another engine takes over the record is forgotten, so the browser's speech comes back with the notice again.
 */
const storage = (): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null => {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
};

/** Whether the disclosure was dismissed for this engine; an engine that is not the one dismissed forgets the record. */
export function browserNoteDismissed(engine: string | null): boolean {
  try {
    const held = storage();
    const dismissedFor = held?.getItem(BROWSER_NOTE_STORAGE_KEY) ?? null;
    if (dismissedFor === null) return false;
    if (dismissedFor === engine) return true;
    held?.removeItem(BROWSER_NOTE_STORAGE_KEY);
  } catch {
    // Storage refused: shown again.
  }
  return false;
}

export function dismissBrowserNote(engine: string): void {
  try {
    storage()?.setItem(BROWSER_NOTE_STORAGE_KEY, engine);
  } catch {
    // Storage refused: it is dismissed for this visit only.
  }
}
