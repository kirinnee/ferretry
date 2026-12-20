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
 * - {@link reassociation} — the ONE way an older version's PR becomes the current version's: a revised spec keeps its branch, so it
 *   keeps that branch's open PR. The history row stays; a new row, under the version that stands, is added beside it. Only an OPEN PR
 *   of the SAME kept branch moves, and nothing is carried over: a merge or an approval is evidence only when it happens after.
 *
 * Guard: `tests/unit/board/pr-selection.test.ts` fails when a board daemon or app file outside this module reads the raw list
 * (`links.prs`).
 */
import type { BoardPrStateFilter, PrLink } from './wire.ts';
import { linkedUnder, prCoversSpec } from './work-lanes.ts';
import type { WorkBlock } from './work-wire.ts';

type WithLinks<Pr> = {
  readonly work?: WorkBlock | undefined;
  readonly links: { readonly prs: readonly Pr[] };
};

/** The PRs that speak for the spec that stands. */
export const livePrs = <Pr extends object = PrLink>(task: WithLinks<Pr>): readonly Pr[] =>
  task.links.prs.filter(pr => prCoversSpec(pr as { readonly specVersion?: number | undefined }, task.work));

/** What re-associating a PR with the spec that stands came to: the row to add, no row to add (it is live or unknown), or a refusal that says why. */
export type Reassociation =
  | { readonly kind: 'move'; readonly row: PrLink }
  | { readonly kind: 'live' }
  | { readonly kind: 'none' }
  | { readonly kind: 'refused'; readonly reason: string };

/**
 * Whether the PR `matches` names, linked under an older version of the spec, may be linked again for the one that stands. It may when
 * it is open (or not yet polled), and the task keeps the branch it was opened from. A PR GitHub says came from another branch, a
 * merged or closed one, and a task with no kept branch are refused with the reason; the caller says it.
 */
export const reassociation = (
  task: {
    readonly work?: WorkBlock | undefined;
    readonly links: { readonly prs: readonly PrLink[]; readonly branch: string | null };
  },
  matches: (pr: PrLink) => boolean,
): Reassociation => {
  const rows = task.links.prs.filter(matches);
  if (rows.length === 0) return { kind: 'none' };
  if (rows.some(pr => prCoversSpec(pr, task.work))) return { kind: 'live' };
  const row = rows[rows.length - 1] as PrLink;
  const { branch } = task.links;
  if (row.state !== 'open' && row.state !== 'unknown')
    return {
      kind: 'refused',
      reason: `PR #${String(row.number)} is ${row.state}: link the PR that carries the revised spec`,
    };
  if (branch === null)
    return {
      kind: 'refused',
      reason: `the task keeps no branch to carry PR #${String(row.number)} to the revised spec: link its branch first`,
    };
  if (row.headRefName !== undefined && row.headRefName !== branch)
    return {
      kind: 'refused',
      reason: `PR #${String(row.number)} was opened from ${row.headRefName}, not the task's kept branch ${branch}`,
    };
  return { kind: 'move', row: { ...row, ...linkedUnder(task.work) } };
};

const unmerged = (pr: PrLink): boolean => pr.state === 'open' || pr.state === 'unknown';

/**
 * Whether a task's PRs match a PR-state filter: the ONE predicate the daemon's query and the app's live-update check both ask, over
 * `livePrs(task)` (never the history). `unknown` (never polled yet) reads as open.
 */
export const matchesPrState = (filter: BoardPrStateFilter, prs: readonly PrLink[]): boolean => {
  switch (filter) {
    case 'none':
      return prs.length === 0;
    case 'draft':
      return prs.some(pr => pr.draft && unmerged(pr));
    case 'open':
      return prs.some(pr => !pr.draft && unmerged(pr));
    case 'ci_red':
      return prs.some(pr => pr.checks === 'failing' && unmerged(pr));
    case 'merged':
      return prs.some(pr => pr.state === 'merged' && pr.releasedIn === null);
    case 'released':
      return prs.some(pr => pr.releasedIn !== null);
  }
};

/** Every PR ever linked to the task, older versions' included: for history and bookkeeping, never for a live decision. */
export const prHistory = <Pr = PrLink>(task: { readonly links: { readonly prs: readonly Pr[] } }): readonly Pr[] =>
  task.links.prs;
