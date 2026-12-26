/**
 * THE STEPS ALREADY WALKED in front of the setup flow's bar.
 *
 * A pairing that was made in the `/start` stepper leaves the labels of the steps it walked (Computer, Install, Pair …) in the tab's session
 * storage (`@ferretry/std`, `rememberWalkedSteps`). The setup flow that opens by itself afterwards READS them (every render, never taking them, so
 * a reload or a sign-in inside the setup keeps "Step 5 of 9") and draws its bar with those steps counted as done in front of its own. Each page shown renews them; they
 * expire after ten minutes without one, and a setup opened any other way finds nothing and looks as it always did.
 */
import { readWalkedSteps, renewWalkedSteps, type WalkedStorage } from '@ferretry/std';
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

/** A page of the setup is on screen: the ten minutes start again, so they count only while no setup is open. */
export const keepWalkedStepsFresh = (storage: WalkedStorage | undefined = sessionWalkedStorage()): void =>
  renewWalkedSteps(storage);

/** The flow's own bar with `walked` steps counted as done in front of it. */
export function withWalkedSteps(read: ProgressRead | undefined, walked: readonly string[]): ProgressRead | undefined {
  if (read === undefined || walked.length === 0) return read;
  return {
    ...read,
    segments: [...walked.map((label, index) => ({ id: `walked-${index}`, label })), ...read.segments],
    step: read.step + walked.length,
    of: read.of + walked.length,
  };
}
