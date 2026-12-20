import { RunnerKeySchema, type Harness, type RunnerKey } from '../../../contract/index.ts';

/** The runner a new ferret is stamped with, and, when the harness's own answer was refused, one fixed sentence saying why. */
export interface RunnerChoice {
  readonly runner: RunnerKey;
  readonly why?: string;
}

/**
 * The ONE rule for which runner a NEW ferret's record names. A harness that picks per runtime (`Harness.runnerFor`) is asked
 * first, with the runtime the ferret is created on; no answer (or no `runnerFor`) falls to its static `runner`, then `tmux`.
 * A harness that throws or names a key that is not a runner never blocks the start: it is stamped `tmux` and the sentence says
 * so, with none of the harness's own error text. Decided once, at creation; a relaunch reads the record and never asks again.
 */
export async function chooseRunner(harness: Harness | undefined, runtime: string | undefined): Promise<RunnerChoice> {
  const fallback = harness?.runner ?? 'tmux';
  if (harness?.runnerFor === undefined) return { runner: fallback };
  let answer: RunnerKey | undefined;
  try {
    answer = await harness.runnerFor(runtime);
  } catch {
    return { runner: 'tmux', why: `${harness.key} could not choose a runner for this runtime, so it runs on tmux` };
  }
  if (answer === undefined) return { runner: fallback };
  const known = RunnerKeySchema.safeParse(answer);
  if (!known.success) {
    return { runner: 'tmux', why: `${harness.key} named an unknown runner, so it runs on tmux` };
  }
  return { runner: known.data };
}

/**
 * Journals the sentence of a refused answer, when there is one. Best effort: a journal that cannot be written must never
 * fail the start it describes.
 */
export async function noteRunnerFallback(
  choice: RunnerChoice,
  note: (type: string, data: { readonly reason: string }) => Promise<void> | undefined,
): Promise<void> {
  if (choice.why === undefined) return;
  try {
    await note('session.runner_fallback', { reason: choice.why });
  } catch {
    // Best effort, as above.
  }
}
