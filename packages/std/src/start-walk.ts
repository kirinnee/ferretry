/**
 * THE STEPS ALREADY WALKED in the `/start` stepper, handed to the setup flow that opens after the pairing.
 *
 * Two plugins agree on this one fact (Access walks the stepper, Onboarding draws the setup bar after it), and a plugin never imports
 * another plugin's inside, so the fact lives here: a short list of step labels, with the time they were written, in the tab's session
 * storage under one versioned key. It holds LABELS ONLY ("Computer", "Install", "Pair"): never a code, a link, an address or a machine's name.
 *
 * Written once when a pairing from the stepper worked; READ, never taken, by the setup flow, so a reload or a leave-and-return inside the setup
 * (a sign-in) does not lose them half way. The setup CLEARS them when it ends (its last page is left, or it is skipped), so a setup opened next in the same tab begins at its own first step. A running setup HOLDS what it read when it opened and writes it again (dated now) each time a page of it is shown, so the ten
 * minutes matter only when a setup OPENS: a person who is in the setup for half an hour, or sits on one page for eleven minutes, keeps "5 of 9",
 * and a setup opened long after (the paired computer was set up already, so no setup opened by itself) looks as it always did. Unreadable or full storage is nothing, never an error.
 */

export const WALKED_STEPS_KEY = 'fy.start.walked.v1';

/** How long the labels count: the passkey offer and a sign-in fit; a setup opened an hour later does not show them. */
export const WALKED_STEPS_TTL_MS = 10 * 60 * 1000;

/** The part of `Storage` this reads and writes, so a test hands a plain object. */
export interface WalkedStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const MAX_STEPS = 8;
const MAX_LABEL = 32;

/** Records the labels of the steps walked, in order, at `now`. Nothing is stored for an empty list. */
export const rememberWalkedSteps = (
  storage: WalkedStorage | undefined,
  labels: readonly string[],
  now: number = Date.now(),
): void => {
  try {
    if (storage === undefined || labels.length === 0) return;
    storage.setItem(WALKED_STEPS_KEY, JSON.stringify({ v: 1, at: now, labels: labels.slice(0, MAX_STEPS) }));
  } catch {
    // full or unreadable storage: the setup bar simply starts at its own first step
  }
};

/** Takes the labels away: the setup they were walked for has ended. Unreadable or full storage is nothing, never an error. */
export const clearWalkedSteps = (storage: WalkedStorage | undefined): void => {
  try {
    storage?.removeItem(WALKED_STEPS_KEY);
  } catch {
    // nothing to clear in storage that cannot be written
  }
};

/** The labels written less than ten minutes ago; a missing, foreign, damaged or old value is an empty list. Nothing is removed. */
export const readWalkedSteps = (storage: WalkedStorage | undefined, now: number = Date.now()): readonly string[] => {
  try {
    const raw = storage?.getItem(WALKED_STEPS_KEY);
    if (raw === null || raw === undefined) return [];
    const value: unknown = JSON.parse(raw);
    if (typeof value !== 'object' || value === null) return [];
    const { v, at, labels } = value as { v?: unknown; at?: unknown; labels?: unknown };
    if (v !== 1 || typeof at !== 'number' || !Array.isArray(labels)) return [];
    if (now - at < 0 || now - at > WALKED_STEPS_TTL_MS) return [];
    return labels
      .filter((label): label is string => typeof label === 'string' && label.length > 0 && label.length <= MAX_LABEL)
      .slice(0, MAX_STEPS);
  } catch {
    return [];
  }
};
