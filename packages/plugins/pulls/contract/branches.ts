/**
 * `branchPulls` (G3 U5): the latest pull request of each head branch, in ANY state, for a project's repository. The
 * worktree cleanup (Tidy) asks it to learn whether a branch's PR was merged, and with which head commit.
 *
 * AN ANSWER IS ONE OF THREE THINGS PER BRANCH. `pull`: GitHub named the newest PR of that branch. `none`: GitHub answered
 * and listed no PR for it. `unknown`: no usable answer came (paused to stay inside the rate limit, GitHub or the account
 * refused, the read failed, the name is not usable, the call asked for too many). A miss is `unknown`, NEVER `none`.
 * `none` says nothing about a branch pushed from a fork (GitHub lists a PR by the owner of its head repository).
 *
 * Nothing here can carry a token or a stranger's text: no title, no author, no body; a PR is numbers, a state, two times,
 * a commit id, one CI word and an address.
 */
import { definePort } from '@ferretry/kernel/contract';
import { z } from 'zod';
import type { CiRunsRead, CiRunsTarget } from './ci-read.ts';
import type { PokeAnswer, PokeRequest } from './poke.ts';
import { PULLS_CODES, type PullsCode } from './policy.ts';
import { CI_STATES, type CiState, PULL_STATES, RepoRefSchema } from './wire.ts';

/** The most branches one call answers (each costs up to three reads, and a read of an unchanged answer costs none). */
export const MAX_BRANCH_PULLS = 25;
/** GitHub's own bound on a ref name. */
export const MAX_BRANCH_NAME = 255;

/** A branch name a call may carry: what the route accepts and the client puts in a query. */
export const isUsableBranch = (name: string): boolean =>
  name.length > 0 && name.length <= MAX_BRANCH_NAME && !/[\p{Cc}\s]/u.test(name);

const Instant = z.iso.datetime();

export const BranchPullSchema = z.strictObject({
  number: z.number().int().positive(),
  /** `merged` is GitHub's `closed` with a `merged_at`. */
  state: z.enum(PULL_STATES),
  createdAt: Instant,
  /** Set when the PR was merged. */
  mergedAt: Instant.optional(),
  /** The PR's head commit: for a merged PR, the head that was merged. */
  headSha: z.string().regex(/^[0-9a-f]{7,64}$/u),
  /** Whether GitHub says the PR is a draft RIGHT NOW (a PR can be converted with its head and checks unchanged); absent when it did not say. */
  draft: z.boolean().optional(),
  /** Absent when this PR's CI could not be read: the PR itself is still answered. */
  ci: z.enum(CI_STATES).optional(),
  url: z.url().max(500),
});
export type BranchPull = z.infer<typeof BranchPullSchema>;

const CODES = Object.values(PULLS_CODES) as [PullsCode, ...PullsCode[]];

export const BranchPullResultSchema = z.discriminatedUnion('outcome', [
  z.strictObject({ branch: z.string().max(MAX_BRANCH_NAME), outcome: z.literal('pull'), pull: BranchPullSchema }),
  z.strictObject({ branch: z.string().max(MAX_BRANCH_NAME), outcome: z.literal('none') }),
  z.strictObject({ branch: z.string().max(MAX_BRANCH_NAME), outcome: z.literal('unknown'), code: z.enum(CODES) }),
]);
export type BranchPullResult = z.infer<typeof BranchPullResultSchema>;

/** `GET /v1/pulls/:project/:repo/branches?branch=<name>…`: one result per distinct branch asked, in the order asked. */
export const BranchPullsAnswerSchema = z.strictObject({
  repo: RepoRefSchema,
  branches: z.array(BranchPullResultSchema).max(MAX_BRANCH_PULLS),
  fetchedAt: Instant,
});
export type BranchPullsAnswer = z.infer<typeof BranchPullsAnswerSchema>;

/** The longest check name kept (a longer one is dropped, never cut: a cut name would match nothing GitHub knows). */
export const MAX_CHECK_NAME = 500;
/** The most required checks one branch answers. */
export const MAX_REQUIRED_CHECKS = 100;
export const CHECK_STATUSES = ['pass', 'fail', 'pending'] as const;
export type CheckStatus = (typeof CHECK_STATUSES)[number];

/**
 * One check's LATEST result on one commit (a re-run is collapsed, never listed twice). It has the exact shape the round
 * judge reads (`name`, `sha`, `status`), so the engine hands it over as it is.
 */
export const CheckOnShaSchema = z.strictObject({
  name: z.string().min(1).max(MAX_CHECK_NAME),
  sha: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u),
  status: z.enum(CHECK_STATUSES),
});
export type CheckOnSha = z.infer<typeof CheckOnShaSchema>;

/**
 * What a branch requires, said as what was known (a bare list could not tell "nothing is required" from "could not see").
 * `unprotected`: GitHub said the branch has no protection or no required checks. `unreadable`: the account may not read
 * it (403, or a 404 for what it cannot see). `unknown`: no answer (a server error, a timeout, a paused budget, an odd body,
 * or more names than {@link MAX_REQUIRED_CHECKS}; never truncated). The judge does not judge on `unknown`.
 */
/**
 * What one commit's checks are, said as what was known. `read`: every list (check runs, commit statuses, check suites) was
 * read to its end and well formed, so `checks` is the latest result per name (a name that is not in it was not reported).
 * `unknown`: a list failed, was malformed, or was cut at the page bound: NO check is certified from a partial read and the
 * judge does not judge on it. A check run whose result cannot be read makes THAT name `pending`, never a pass.
 */
export type ChecksRead =
  | { readonly kind: 'read'; readonly checks: readonly CheckOnSha[] }
  | { readonly kind: 'unknown'; readonly why: string };

export type RequiredChecks =
  | { readonly kind: 'unprotected' }
  | { readonly kind: 'unreadable'; readonly why: string }
  | { readonly kind: 'unknown'; readonly why: string }
  | { readonly kind: 'required'; readonly names: readonly string[] };

/**
 * What the board's merge gate says about one pull request, three ways that never share a value: `free` (the gate was read and
 * nothing waits), `held` (the sentence says what should merge first) and `unknown` (the waits could not be read or the place cannot be
 * told; the optional sentence says why). It is for a ferret to know, beside its merge: it refuses none.
 */
export type MergeHold =
  | { readonly kind: 'free' }
  | { readonly kind: 'held'; readonly words: string }
  | { readonly kind: 'unknown'; readonly words?: string };

/** An open pull request as the watch last saw it. */
export interface SeenPull {
  readonly url: string;
  readonly ci: CiState;
  readonly draft: boolean;
  /** When the watch last looked at its repository. */
  readonly seenAt: string;
}

export interface PullsApi {
  /**
   * The latest PR of each branch (see the file's head). Never throws: a project, repository or account it cannot resolve
   * answers every branch `unknown`. Asks for at most {@link MAX_BRANCH_PULLS} branches; the rest are `unknown`.
   */
  branchPulls(
    project: string,
    repo: { readonly owner: string; readonly name: string },
    branches: readonly string[],
  ): Promise<readonly BranchPullResult[]>;
  /**
   * Every check's latest result on one commit, as a tagged {@link ChecksRead} (check runs, commit statuses and check
   * suites; a re-run is collapsed; `stale` and `action_required` are `pending`, a cancelled or unknown outcome is `fail`).
   * PASS IS CERTIFIED ONLY ON COMPLETE, WELL-FORMED EVIDENCE: a failed, malformed or incomplete list from any source
   * (a 404 or a bad body mid-list, a next page still there at the page bound) is `unknown`, never a partial read; a run
   * whose result cannot be read makes its name `pending`; a name whose only runs were skipped is `pass` ONLY when every
   * check suite on the commit has completed, else `pending`. This is what the judge reads; the PR list's one CI word
   * (`ci`) folds `stale` as a pass and is for display only. Never throws: a project, repository, account or commit it
   * cannot resolve is `unknown`.
   */
  checksOn(project: string, repo: { readonly owner: string; readonly name: string }, sha: string): Promise<ChecksRead>;
  /**
   * The timing of every check on a head (a pull request's, a branch's or one commit's), newest run per check name, as a
   * tagged {@link CiRunsRead}: status, start, end, queued and running time (a running check's time ends at the answer).
   * Read live through the one GitHub client (ETag reads, one rate budget): no new poller, no stored history, so a
   * "usual time" is NOT in it. A head that cannot be named, a project, repository or account it cannot resolve, a paused
   * budget, a read that did not answer and one that answered LESS than the whole (a list without its total, an entry that does
   * not parse, a page or a limit that cut it) are `unknown`, never a shorter `read`; a complete, empty list is an empty
   * `read`. `read`/`checks`/`runMs` and `unknown`/`why` are the names Warden builds on. Never throws.
   */
  ciRuns(
    project: string,
    repo: { readonly owner: string; readonly name: string },
    target: CiRunsTarget,
  ): Promise<CiRunsRead>;
  /**
   * What branch protection requires on `branch`, as a tagged {@link RequiredChecks} (never a bare list): `required`
   * (the names, sorted, each once; never truncated), `unprotected` (only GitHub's own "not protected" 404),
   * `unreadable` (a 403 or a permission 404: use the spec's names and say so) or `unknown` (no answer: do not judge).
   * A project, repository or account it cannot resolve is `unknown`. Never throws.
   */
  requiredChecks(
    project: string,
    repo: { readonly owner: string; readonly name: string },
    branch: string,
  ): Promise<RequiredChecks>;
  /**
   * The edge (P10): Ferretry just acted on a repository (a push, a PR opened or merged, a comment), so look at it now
   * instead of at the next timer tick. Never throws and never waits for the look: it answers what it scheduled
   * (`scheduled`, `coalesced`, or `unwatched` when no watched project reads that repository). Pokes are rate limited
   * per repository (one real look per 5 s), so a caller may poke on every action without counting.
   */
  poke(request: PokeRequest): Promise<PokeAnswer>;
  /**
   * What the board's merge gate says should merge before this pull request (owner, #3576): the task waits (a stack, a dependency, a
   * clash) AND the project's repo order. A ferret's merge says it in its answer and is not held back by it. The answer is
   * typed so "nothing waits" is never the same value as "it could not be read": see {@link MergeHold}. It REJECTS when the
   * board cannot be read, and the caller treats that as `unknown` too.
   */
  mergeOrder(repo: { readonly owner: string; readonly name: string }, number: number): Promise<MergeHold>;
  /**
   * Additive (Loops' watches that start without a yes): what the person chose, in the GitHub table, for ferrets READING repositories, at this moment: `on` is a
   * read with no question, `ask` and `off` are not, `unknown` when it cannot be read. Never throws; read fresh each time.
   */
  lookSetting?(): Promise<'on' | 'ask' | 'off' | 'unknown'>;
  /**
   * The open pull requests the watch holds for this branch, in the project the folder belongs to. GitHub is never asked: what nobody watches is not in it,
   * and an empty answer is no "there is none". Additive.
   */
  seenOfBranch?(folder: string, branch: string): Promise<readonly SeenPull[]>;
}
export const PullsPort = definePort<PullsApi>('pulls');
