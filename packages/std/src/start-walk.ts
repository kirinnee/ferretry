/**
 * THE STEPS ALREADY WALKED in the `/start` stepper, handed to the setup flow that opens after the pairing.
 *
 * Two plugins agree on this one fact (Access walks the stepper, Onboarding draws the setup bar after it), and a plugin never imports
 * another plugin's inside, so the fact lives here: a short list of step labels, with the time they were written, in the tab's session
 * storage under one versioned key. It holds LABELS ONLY ("Computer", "Install", "Pair"): never a code, a link, an address or a machine's name.
 *
 * Written once when a pairing from the stepper worked; READ, never taken, by the setup flow, so a reload or a leave-and-return inside the setup
 * (a sign-in) does not lose them half way. The setup RENEWS the time each time one of its pages is shown, so the ten minutes count only while
 * no setup is open: a person who is in the setup for half an hour keeps "5 of 9", and a setup opened long after (the paired computer was set up
 * already, so no setup opened by itself) looks as it always did. Unreadable or full storage is nothing, never an error.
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

/**
 * Dates the labels afresh: the setup calls it each time a page of it is shown. Labels that already ran out (or never were) stay gone; nothing
 * is written for them.
 */
export const renewWalkedSteps = (storage: WalkedStorage | undefined, now: number = Date.now()): void => {
  try {
    const labels = readWalkedSteps(storage, now);
    if (storage === undefined || labels.length === 0) return;
    storage.setItem(WALKED_STEPS_KEY, JSON.stringify({ v: 1, at: now, labels }));
  } catch {
    // unreadable storage: nothing to renew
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
