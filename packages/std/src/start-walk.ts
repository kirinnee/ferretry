/**
 * THE STEPS ALREADY WALKED in the `/start` stepper, handed to the setup flow that opens after the pairing.
 *
 * Two plugins agree on this one fact (Access walks the stepper, Onboarding draws the setup bar after it), and a plugin never imports
 * another plugin's inside, so the fact lives here: a short list of step labels in the tab's session storage under one versioned key.
 * It holds LABELS ONLY ("Computer", "Install", "Pair"): never a code, a link, an address or a machine's name.
 *
 * Set once when a pairing from the stepper worked; taken once (and removed) by the setup flow when it first draws. A setup opened any
 * other way finds nothing and looks as it always did. Unreadable or full storage is nothing, never an error.
 */

export const WALKED_STEPS_KEY = 'fy.start.walked.v1';

/** The part of `Storage` this reads and writes, so a test hands a plain object. */
export interface WalkedStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const MAX_STEPS = 8;
const MAX_LABEL = 32;

/** Records the labels of the steps walked, in order. Nothing is stored for an empty list. */
export const rememberWalkedSteps = (storage: WalkedStorage | undefined, labels: readonly string[]): void => {
  try {
    if (storage === undefined || labels.length === 0) return;
    storage.setItem(WALKED_STEPS_KEY, JSON.stringify({ v: 1, labels: labels.slice(0, MAX_STEPS) }));
  } catch {
    // full or unreadable storage: the setup bar simply starts at its own first step
  }
};

/** Takes the labels once and removes them; a missing, foreign or damaged value is an empty list. */
export const takeWalkedSteps = (storage: WalkedStorage | undefined): readonly string[] => {
  try {
    if (storage === undefined) return [];
    const raw = storage.getItem(WALKED_STEPS_KEY);
    storage.removeItem(WALKED_STEPS_KEY);
    if (raw === null) return [];
    const value: unknown = JSON.parse(raw);
    if (typeof value !== 'object' || value === null) return [];
    const { v, labels } = value as { v?: unknown; labels?: unknown };
    if (v !== 1 || !Array.isArray(labels)) return [];
    return labels
      .filter((label): label is string => typeof label === 'string' && label.length > 0 && label.length <= MAX_LABEL)
      .slice(0, MAX_STEPS);
  } catch {
    return [];
  }
};
