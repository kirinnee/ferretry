/**
 * THE STEPS ALREADY WALKED in front of the setup flow's bar.
 *
 * A pairing that was made in the `/start` stepper leaves the labels of the steps it walked (Computer, Install, Pair …) in the tab's session
 * storage (`@ferretry/std`, `rememberWalkedSteps`). The setup flow that opens by itself afterwards READS them (every render, never taking them, so
 * a reload or a sign-in inside the setup keeps "Step 5 of 9") and draws its bar with those steps counted as done in front of its own. A running setup holds them from when it
 * opened; they expire after ten minutes only for a setup that OPENS later, and a setup opened any other way finds nothing and looks as it always did.
 */
import {
  clearWalkedSteps,
  readWalkedSteps,
  rememberWalkedSteps,
  WALKED_STEPS_KEY,
  type WalkedStorage,
} from '@ferretry/std';
import { useEffect, useState } from 'react';
import type { ProgressRead } from './flow-model.ts';

const sessionWalkedStorage = (): WalkedStorage | undefined => {
  try {
    return globalThis.sessionStorage;
  } catch {
    return undefined;
  }
};

/** The labels this tab was handed less than ten minutes ago. */
export const walkedStepsNow = (storage: WalkedStorage | undefined = sessionWalkedStorage()): readonly string[] =>
  readWalkedSteps(storage);

/**
 * THE STEPS A RUNNING SETUP HOLDS. Read once when the setup opens (a state set at mount, so ten idle minutes on one page cannot take them away
 * at the next drawing), used for the bar on every drawing, and written again, dated now, each time a page is shown, so a reload inside the
 * setup (a sign-in) still finds them. The ten minutes therefore matter only when a setup OPENS.
 */
export function useHeldWalkedSteps(
  pageKey: string | undefined,
  storage: WalkedStorage | undefined = sessionWalkedStorage(),
): readonly string[] {
  const [held] = useState<readonly string[]>(() => walkedStepsNow(storage));
  useEffect(() => {
    // Written again only while the key is still there: once the setup has ended (`endWalkedSteps`) nothing writes it back.
    if (pageKey !== undefined && storageHolds(storage)) rememberWalkedSteps(storage, held);
  }, [held, pageKey, storage]);
  return held;
}

const storageHolds = (storage: WalkedStorage | undefined): boolean => {
  try {
    return storage?.getItem(WALKED_STEPS_KEY) != null;
  } catch {
    return false;
  }
};

/** The setup ends (its last page is left, or it is skipped): the steps walked in the stepper are not the next setup's. */
export const endWalkedSteps = (storage: WalkedStorage | undefined = sessionWalkedStorage()): void =>
  clearWalkedSteps(storage);

/** The flow's own bar with `walked` steps counted as done in front of it. */
export function withWalkedSteps<T extends Pick<ProgressRead, 'segments' | 'step' | 'of'>>(
  read: T | undefined,
  walked: readonly string[],
): T | undefined {
  if (read === undefined || walked.length === 0) return read;
  return {
    ...read,
    segments: [...walked.map((label, index) => ({ id: `walked-${index}`, label })), ...read.segments],
    step: read.step + walked.length,
    of: read.of + walked.length,
  };
}
