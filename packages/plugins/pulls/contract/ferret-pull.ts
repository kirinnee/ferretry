/**
 * What a ferret's own PR and CI look like (owner point 5, P12): the answer behind `fy pr status` and the "PR & CI" strip
 * on a ferret's screen. One ferret, one branch, one pull request, its checks counted and its red jobs named.
 *
 * A ferret asks about ITSELF: the route refuses a ferret that names another one, and every read stays inside the
 * project the ferret's own folder belongs to. A person (the strip on the screen) may ask about any ferret.
 *
 * Four outcomes, never a guess:
 *   - `pull`: the branch has a PR (any state), with its review word, its CI word, a tally of its checks and the failed jobs.
 *   - `none`: GitHub answered and the branch has no PR yet.
 *   - `unknown`: a repository was found but no usable answer came (paused to stay inside the rate limit, GitHub refused).
 *   - `unavailable`: the ferret's folder could not be tied to a project, a linked account, a repository or a branch.
 *
 * No title, no author and no comment text: a stranger's words have no place here. No token.
 */
import { z } from 'zod';
import { FerretRepoStatusSchema } from './ferret-repo-status.ts';
import { PULLS_AUDIT_SKIP, PULLS_CAPS, PULLS_CODES, type PullsCode } from './policy.ts';
import { CI_STATES, PULL_STATES, RepoRefSchema, REVIEW_STATES } from './wire.ts';

const Instant = z.iso.datetime();

/** The most failed jobs an answer names; a longer list says how many more there are in `checks.failed`. */
export const MAX_FERRET_FAILED_JOBS = 10;

/** Why a ferret's PR cannot be looked up at all. A closed list; each has a sentence for the person. */
export const FERRET_PULL_WHYS = ['no-folder', 'no-project', 'no-account', 'no-repo', 'not-git', 'no-branch'] as const;
export type FerretPullWhy = (typeof FERRET_PULL_WHYS)[number];

/** How many checks of the PR's head commit are in each state. `total` is the sum of the others plus `other`. */
export const ChecksTallySchema = z.strictObject({
  total: z.number().int().nonnegative(),
  passed: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  running: z.number().int().nonnegative(),
  queued: z.number().int().nonnegative(),
});
export type ChecksTally = z.infer<typeof ChecksTallySchema>;

/** One red job: GitHub's job id (digits, what `gh run view --job` and the log route take) and its name. */
export const FailedJobSchema = z.strictObject({
  id: z.string().regex(/^[0-9]{1,20}$/u),
  name: z.string().min(1).max(200),
});
export type FailedJob = z.infer<typeof FailedJobSchema>;

const Where = {
  project: z.uuid(),
  repo: RepoRefSchema,
  branch: z.string().min(1).max(255),
} as const;

/** On the default branch, where there is no PR to speak of: how it stands. Only for a caller that names its folder (`fy`). */
const Main = { main: FerretRepoStatusSchema.optional() } as const;

export const FerretPullSchema = z.discriminatedUnion('outcome', [
  z.strictObject({
    outcome: z.literal('pull'),
    ...Where,
    number: z.number().int().positive(),
    url: z.url().max(500),
    state: z.enum(PULL_STATES),
    review: z.enum(REVIEW_STATES),
    ci: z.enum(CI_STATES),
    headSha: z.string().regex(/^[0-9a-f]{7,64}$/u),
    checks: ChecksTallySchema,
    failedJobs: z.array(FailedJobSchema).max(MAX_FERRET_FAILED_JOBS),
    fetchedAt: Instant,
  }),
  z.strictObject({ outcome: z.literal('none'), ...Where, ...Main, fetchedAt: Instant }),
  z.strictObject({
    outcome: z.literal('unknown'),
    ...Where,
    ...Main,
    code: z.enum(Object.values(PULLS_CODES) as [PullsCode, ...PullsCode[]]),
    fetchedAt: Instant,
  }),
  z.strictObject({
    outcome: z.literal('unavailable'),
    why: z.enum(FERRET_PULL_WHYS),
    message: z.string().min(1).max(300),
  }),
]);
export type FerretPull = z.infer<typeof FerretPullSchema>;

/** The sentence for each way a lookup is unavailable (what the screen and the CLI both say). */
export const FERRET_PULL_WORDS: Readonly<Record<FerretPullWhy, string>> = {
  'no-folder': 'This ferret has no work folder Ferretry can place, so it has no PR to show.',
  'no-project': 'This ferret works outside every project, so Ferretry has no PRs to show for it.',
  'no-account': 'This ferret’s project is not linked to a GitHub account. Link one on the project page.',
  'no-repo': 'Ferretry does not know which repository this folder is. Open the project page so it scans them.',
  'not-git': 'This folder is not a git checkout, so there is no branch and no PR to look for.',
  'no-branch': 'This folder is not on a branch (a detached head), so there is no PR to look for.',
};

/**
 * `GET /v1/pulls/for-ferret/:ferret?branch=<name>&folder=<path>`: `branch` is optional; without it the ferret's own worktree names it.
 * `folder` is where the ferret stands now. It counts only inside the ferret's own folder and in the same project.
 */
export const FERRET_PULL_ROUTE = 'GET /v1/pulls/for-ferret/:ferret';

/** The one launch part a ferret in a linked project is given: the push → PR → CI loop, in the words it is told. */
export const PR_FLOW_PART_ID = 'pulls-pr-flow';

export const PR_FLOW_INSTRUCTION = [
  'To ship work: `git push -u origin HEAD`, then `gh pr create --head <branch> --title "…" --body "…"`, then `fy pr status` (or `gh pr checks --watch`).',
  '`fy project status` shows every repository of the project: CI of its main branch and its open PRs.',
  'If a check is red: `fy pr logs` shows the failed job (or `gh run view --job <id> --log-failed`); fix, commit, push, and look again.',
  'A push or `gh` refusal that names the repository or account means this folder is the wrong repository or account: stop and say so.',
].join('\n');

/** One line more where nothing says "Ask me first": a lead decides when to merge, a helper hands it to its lead. Where the project says ask it is the card line instead; on Never neither. */
export const MERGE_DECIDE_INSTRUCTION =
  'A lead decides when to merge a ready pull request: `gh pr merge <number> --match-head-commit <the commit you looked at>`; a helper hands it to its lead. Only where the owner wrote "Ask me first" on a topic does Ferretry ask them for you and tell you.';

/** One line more where the project says "Ask me first": the card the person merges on. */
export const MERGE_CARD_INSTRUCTION =
  'A pull request that is ready: put `%merge:<owner>/<repo>#<number>` alone in a paragraph of your message or your agenda item. The person merges it right there and you are told; ask nothing beside it.';

/** The route's declaration (the manifest files it; a manifest imports contracts only). A ferret asks about ITSELF. */
export const FERRET_PULL_ROUTE_OPTIONS = {
  minimum: 'operator',
  caller: 'any',
  capability: PULLS_CAPS.read,
  noStore: true,
  audit: PULLS_AUDIT_SKIP.read,
  guard: {
    none: 'PR numbers, states, check counts and failed job names of the ferret’s own branch; no text, no token',
  },
} as const;

/** An empty ARRAY: under `as const` a bare `[]` is an empty tuple, which the TypeScript 7 checker panics on in the fleet-link guard. */
const NO_ARGS: readonly never[] = [];

/** The two verbs (`fy pr status`, `fy pr logs`), as the manifest files them. */
export const FERRET_PR_VERBS = {
  status: {
    summary: 'this ferret’s PR and CI: the PR, its review, its checks and any failed jobs',
    args: NO_ARGS,
    options: [{ flag: '--json', help: 'print the answer as JSON' }],
  },
  project: {
    summary: 'this ferret’s project: each repository, CI of its default branch, its open PRs and which fail',
    args: NO_ARGS,
    options: [{ flag: '--json', help: 'print the answer as JSON' }],
  },
  logs: {
    summary: 'the failed CI job of this ferret’s PR and the command that prints its log (the first red job, or --job)',
    args: NO_ARGS,
    options: [
      { flag: '--job <id>', help: 'the job id from `fy pr status`' },
      { flag: '--json', help: 'print the answer as JSON' },
    ],
  },
} as const;

/** Conversation's slot (its contract names it, `CONVERSATION_ABOVE_COMPOSER_SLOT`); written out so no plugin edge is added. */
export const FERRET_PR_SLOT = 'conversation.above-composer' as const;
