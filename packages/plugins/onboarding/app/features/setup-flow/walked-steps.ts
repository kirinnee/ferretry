/**
 * THE STEPS ALREADY WALKED in front of the setup flow's bar.
 *
 * A pairing that was made in the `/start` stepper leaves the labels of the steps it walked (Computer, Install, Pair …) in the tab's session
 * storage (`@ferretry/std`, `rememberWalkedSteps`). The setup flow that opens by itself afterwards takes them ONCE and draws its bar with those
 * steps counted as done in front of its own ("Step 5 of 9"). A setup opened any other way finds nothing and looks as it always did.
 */
import { takeWalkedSteps, type WalkedStorage } from '@ferretry/std';
import type { ProgressRead } from './flow-model.ts';

/** Kept for the life of this document: the first read removes the labels from storage, a later render of the same flow reads them here. */
let kept: readonly string[] | undefined;

const sessionWalkedStorage = (): WalkedStorage | undefined => {
  try {
    return globalThis.sessionStorage;
  } catch {
    return undefined;
  }
};

/** The labels this document was handed (taken from storage the first time, kept after). */
export function walkedStepsOnce(storage: WalkedStorage | undefined = sessionWalkedStorage()): readonly string[] {
  kept ??= takeWalkedSteps(storage);
  return kept;
}

/** Forgets the labels, so a setup opened later in the same document looks as it does today. */
export function forgetWalkedSteps(): void {
  kept = undefined;
}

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
