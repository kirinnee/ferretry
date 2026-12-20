/**
 * THE ONE PLACE A TASK'S PR LINKS ARE CHOSEN (E3' fix 4). A task keeps every PR ever linked to it, but a spec that was replaced
 * leaves its PRs behind: they are history, never the evidence of the spec that stands. Every reader of a task's PR links goes
 * through one of these two, so that choice is made once and read the same by the dependency graph, the merge gate, the shipping
 * unit, the stack, the watcher's build-by-merge and the sub-card close:
 *
 * - {@link livePrs} — the PRs linked under the spec version that stands (a link made before versions were kept reads as version 1;
 *   a task with no spec has them all). Every LIVE decision (merged, released, built, which PRs a merge unit holds, what a PR waits
 *   on, where the card lands) reads these.
 * - {@link prHistory} — every link, for what is about the record and not the decision: polling, dedupe across tasks, storage,
 *   display, "has this task ever linked anything".
 *
 * `scripts`-style guard: `tests/unit/work/pr-selection-guard.test.ts` fails when a board daemon file outside this module reads
 * the raw list (`links.prs`).
 */
import type { PrLink } from './wire.ts';
import { prCoversSpec } from './work-lanes.ts';
import type { WorkBlock } from './work-wire.ts';

type WithLinks<Pr> = {
  readonly work?: WorkBlock | undefined;
  readonly links: { readonly prs: readonly Pr[] };
};

/** The PRs that speak for the spec that stands. */
export const livePrs = <Pr extends { readonly specVersion?: number | undefined } = PrLink>(
  task: WithLinks<Pr>,
): readonly Pr[] => task.links.prs.filter(pr => prCoversSpec(pr, task.work));

/** Every PR ever linked to the task, older versions' included: for history and bookkeeping, never for a live decision. */
export const prHistory = <Pr = PrLink>(task: { readonly links: { readonly prs: readonly Pr[] } }): readonly Pr[] =>
  task.links.prs;
