/**
 * RE-RUNNING AS DATA (no React, no calls): which runs offer the button, and what each phase says. Nothing here claims a
 * re-run started: only GitHub's own answer does, and a call that may have reached it is "not known", never "failed".
 */
import type { CiRun } from '../../../contract/wire.ts';
import { isCheck } from '../ci-run/ci-format.ts';

/** A run GitHub can run again: a finished Actions run that failed or was cancelled. */
export const canRerun = (run: CiRun): boolean =>
  !isCheck(run) && (run.status === 'failed' || run.status === 'cancelled');

/** A red check from another CI: no button, and the line says why (Ferretry can only re-run GitHub Actions). */
export const rerunUnavailable = (run: CiRun): boolean =>
  isCheck(run) && (run.status === 'failed' || run.status === 'cancelled');

export const BUTTON_WORDS = 'Re-run failed jobs';
export const SENDING_WORDS = 'Sending to GitHub…';
export const STARTED_WORDS = 'Re-run started. Waiting for GitHub to show the new attempt.';
export const UNKNOWN_WORDS =
  'GitHub did not answer, so it is not known whether the re-run started. Check the run before trying again.';
export const OFFLINE_WORDS = 'Not sent: you are offline.';
export const OTHER_CI_WORDS = 'This check comes from another CI. Re-run it there.';

/** How long the page keeps looking for the new attempt after a re-run started or may have. */
export const WAIT_FOR_ATTEMPT_MS = 2 * 60_000;
