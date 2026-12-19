/**
 * THE WAIT RULES, in one place (B5-19 §2): a wait shows nothing for 300 ms, then a loader that is held for its minimum so it
 * never blinks; after 5 s it also says how long it has been; after 30 s it says it is still working. Never a fake percentage:
 * a number is drawn only where git or the scan itself reported one. The first two are the shared loader's own gate
 * (`useHeldLoading`); the last two are decided here, as a pure function of the time waited.
 */
import type { ProjectJobPhase } from '../../../contract/index.ts';

export const ELAPSED_AFTER_MS = 5_000;
export const STILL_WORKING_AFTER_MS = 30_000;
export const STILL_WORKING = 'Still working. This can take a while on a big folder.';

export interface WaitNotice {
  /** Whole seconds waited, once it is worth saying (5 s and more). */
  readonly seconds?: number;
  readonly stillWorking: boolean;
}

export const waitNotice = (elapsedMs: number): WaitNotice => ({
  ...(elapsedMs >= ELAPSED_AFTER_MS ? { seconds: Math.floor(elapsedMs / 1000) } : {}),
  stillWorking: elapsedMs >= STILL_WORKING_AFTER_MS,
});

/** A clone job's phase in git's own words; a phase with no words here (a job kind this screen does not draw) reads "Working". */
const CLONE_PHASE_WORDS: Readonly<Partial<Record<ProjectJobPhase, string>>> = {
  connecting: 'Connecting',
  receiving: 'Receiving objects',
  resolving: 'Resolving deltas',
  checkout: 'Checking out files',
  registering: 'Registering the project',
};
export const clonePhaseWords = (phase: ProjectJobPhase): string => CLONE_PHASE_WORDS[phase] ?? 'Working';
