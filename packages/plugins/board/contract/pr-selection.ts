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
import { type BoardPrStateFilter, type PrLink, prUrlParts } from './wire.ts';
import { linkedUnder, prCoversSpec } from './work-lanes.ts';
import type { WorkBlock } from './work-wire.ts';

type WithLinks<Pr> = {
  readonly work?: WorkBlock | undefined;
  readonly links: { readonly prs: readonly Pr[] };
};

/**
 * ONE PR IDENTITY: GitHub (host, owner and repository) names ignore case, so `/o/r/pull/7` and `/O/R/pull/7` are the same PR. Link,
 * watcher, cache, merge gate and shipping unit all key a PR by this and by nothing else.
 */
export const prIdentity = (repo: string, number: number): string =>
  `github.com/${repo.toLowerCase()}#${String(number)}`;

/** The identity a GitHub PR URL names, or `null` when it is not one. */
export const prIdentityOfUrl = (url: string): string | null => {
  const parts = prUrlParts(url);
  return parts === null ? null : prIdentity(parts.repo, parts.number);
};

/** Whether two spellings name the same PR. */
export const samePr = (left: string, right: string): boolean => {
  const a = prIdentityOfUrl(left);
  return a !== null && a === prIdentityOfUrl(right);
};

/** Whether a row was linked again for the spec that stands and its merge is older than that link: the older version's merge, not this one's. */
const mergedBeforeRelink = (pr: {
  readonly mergedAt: string | null;
  readonly reassociatedAt?: string | undefined;
}): boolean =>
  pr.reassociatedAt !== undefined && pr.mergedAt !== null && !(Date.parse(pr.mergedAt) > Date.parse(pr.reassociatedAt));

/**
 * Whether a row linked again for the spec that stands has not yet had its source branch confirmed: it was linked again with no head
 * branch cached, so nothing says it is the kept branch's PR. It speaks for nothing (not live, no trigger) until a poll names the branch.
 */
export const provisionalPr = (pr: {
  readonly reassociatedAt?: string | undefined;
  readonly headRefName?: string | undefined;
}): boolean => pr.reassociatedAt !== undefined && pr.headRefName === undefined;

/** The PRs that speak for the spec that stands: linked under it, and (when linked again) not merged before that link, and its branch confirmed. */
export const livePrs = <Pr extends object = PrLink>(task: WithLinks<Pr>): readonly Pr[] =>
  task.links.prs.filter(
    pr =>
      prCoversSpec(pr as { readonly specVersion?: number | undefined }, task.work) &&
      !mergedBeforeRelink(pr as { readonly mergedAt: string | null; readonly reassociatedAt?: string | undefined }) &&
      !provisionalPr(pr as { readonly reassociatedAt?: string | undefined; readonly headRefName?: string | undefined }),
  );

/** Whether a row is a re-association whose merge predates its link: it is dropped, with a note, the moment a poll shows it. */
export const staleRelink = (pr: PrLink): boolean => mergedBeforeRelink(pr);

/** What re-associating a PR with the spec that stands came to: the row to add, no row to add (it is live or unknown), or a refusal that says why. */
export type Reassociation =
  | { readonly kind: 'move'; readonly row: PrLink }
  | { readonly kind: 'live' }
  | { readonly kind: 'none' }
  | { readonly kind: 'refused'; readonly reason: string };

/** What GitHub just said of the PR (a poll's observation), when the caller has it: fresher than the cached row. */
export interface FreshPr {
  readonly state: 'open' | 'closed' | 'merged';
  readonly headRef?: string | undefined;
}

/**
 * Whether the PR `url` names, linked under an older version of the spec, may be linked again for the one that stands. It may when it
 * is open (as GitHub last said: a fresh observation wins over the cached row) and the task keeps the branch it was opened from. A
 * merged or closed PR, one from another branch, and a task with no kept branch are refused with the reason; the caller says it. The
 * new row starts with NO evidence: no checks, no merge, never polled, stamped with `now` as its boundary.
 */
export const reassociation = (
  task: {
    readonly work?: WorkBlock | undefined;
    readonly links: { readonly prs: readonly PrLink[]; readonly branch: string | null };
  },
  url: string,
  now: string,
  fresh?: FreshPr,
): Reassociation => {
  const rows = task.links.prs.filter(pr => samePr(pr.url, url));
  if (rows.length === 0) return { kind: 'none' };
  if (rows.some(pr => prCoversSpec(pr, task.work))) return { kind: 'live' };
  const row = rows[rows.length - 1] as PrLink;
  const { branch } = task.links;
  // A merged PR never carries a revised spec; a closed one may have been reopened, so GitHub's fresh word beats the cached row's.
  const state = row.state === 'merged' || fresh?.state === 'merged' ? 'merged' : (fresh?.state ?? row.state);
  const head = fresh?.headRef ?? row.headRefName;
  if (state !== 'open' && state !== 'unknown')
    return {
      kind: 'refused',
      reason: `PR #${String(row.number)} is ${state}: link the PR that carries the revised spec`,
    };
  if (branch === null)
    return {
      kind: 'refused',
      reason: `the task keeps no branch to carry PR #${String(row.number)} to the revised spec: link its branch first`,
    };
  if (head !== undefined && head !== branch)
    return {
      kind: 'refused',
      reason: `PR #${String(row.number)} was opened from ${head}, not the task's kept branch ${branch}`,
    };
  const {
    checksRevision: _checks,
    changes: _kind,
    changesRevision: _at,
    mergedAt: _m,
    mergeSha: _s,
    releasedIn: _r,
    ...kept
  } = row;
  return {
    kind: 'move',
    row: {
      ...kept,
      state: 'unknown',
      draft: false,
      checks: 'none',
      mergedAt: null,
      mergeSha: null,
      releasedIn: null,
      polledAt: null,
      // The branch GitHub just named, else the one the cache held: with neither the row is provisional until a poll names it.
      ...(head === undefined ? {} : { headRefName: head }),
      reassociatedAt: now,
      ...linkedUnder(task.work),
    },
  };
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
