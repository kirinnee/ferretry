import { endpoint, endpoints, MAX_TEXT_BODY_BYTES } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { BranchPullsAnswerSchema } from './branches.ts';
import { PullContentAnswerSchema } from './content.ts';
import { PullFilesAnswerSchema } from './files.ts';
import { FERRET_PROJECT_ROUTE, FerretProjectSchema } from './ferret-project.ts';
import { FERRET_PULL_ROUTE, FerretPullSchema } from './ferret-pull.ts';
import { CiJobLogSchema } from './job-log.ts';
import { LINK_NAMES_ROUTE, LinkNamesSchema } from './link-names.ts';
import { IssuePageAnswerSchema, IssuesAnswerSchema, MadeCardAnswerSchema, MakeCardRequestSchema } from './issues.ts';
import {
  EnqueueAnswerSchema,
  EnqueueRequestSchema,
  MergeAnswerSchema,
  MergeRequestSchema,
  MergeStateSchema,
} from './merge.ts';
import { MergeCardSchema } from './merge-card.ts';
import { PullPageAnswerSchema } from './page.ts';
import {
  PostAnswerSchema,
  PostCommentRequestSchema,
  PostLineRequestSchema,
  PostReplyRequestSchema,
  PosterAnswerSchema,
} from './post.ts';
import { ReleasesAnswerSchema } from './releases.ts';
import { RerunAnswerSchema, RerunRequestSchema } from './rerun.ts';
import { FerretChoicesAnswerSchema, ResolveThreadRequestSchema, SubmitReviewRequestSchema } from './review.ts';
import { WatchOverviewSchema, WatchPatchSchema } from './watch.ts';
import { WebhookOverviewSchema, WebhookRepoStatusSchema, WebhookSwitchSchema } from './webhook.ts';
import { CiRunSchema, ReviewThreadsAnswerSchema } from './wire.ts';

/**
 * Every JSON route of PRs & CI, once: the daemon half serves these rows, and the app and `fy` call them. One table per
 * feature, so no table grows past a screen. The public webhook delivery is not here: it reads raw bytes and signs them.
 *
 * A route addresses a pull request as `:project/:repo/:number` (`:repo` is `owner~name`); the sentence that refuses a
 * path part is named here once.
 */
const names = { project: 'project id', repo: 'repository', number: 'number', runId: 'run id', jobId: 'job id' };

/** A small body: a switch, an empty request. */
const SMALL = 4 * 1024;
const TINY = 1024;

// ─── the watch ───────────────────────────────────────────────────────────────────────────────────────────────────

/** What `PATCH /v1/pulls/watch/:project` answers. Only `held` is read: the screen reads the truth again after a change. */
export const WatchPatchAnswerSchema = z.looseObject({ held: z.array(z.string().max(500)).max(20).optional() });

export const WatchEndpoints = endpoints({
  /** Every project's watch. `?passive=1` reads without counting as an open screen. */
  overview: endpoint('GET /v1/pulls/watch', { response: WatchOverviewSchema }),
  /** What one project's open pull requests and newest CI runs are called, for the words of a link to one. GitHub is not asked. */
  names: endpoint(LINK_NAMES_ROUTE, { response: LinkNamesSchema, names }),
  /** Turns a project's watch on or off, or chooses which events notify. `202` with `held` when the owner must confirm. */
  patch: endpoint('PATCH /v1/pulls/watch/:project', {
    request: WatchPatchSchema,
    maxBytes: SMALL,
    response: WatchPatchAnswerSchema,
    names,
  }),
});

/** Instant updates; the public delivery route beside them reads raw bytes and is not a row. */
export const WebhookEndpoints = endpoints({
  webhooks: endpoint('GET /v1/pulls/webhook', { response: WebhookOverviewSchema }),
  /** Turns Instant updates on or off for one repository. */
  switchWebhook: endpoint('PUT /v1/pulls/webhook/:project/:repo', {
    request: WebhookSwitchSchema,
    maxBytes: TINY,
    response: WebhookRepoStatusSchema,
    names,
  }),
});

// ─── CI ──────────────────────────────────────────────────────────────────────────────────────────────────────────

const CiRunsAnswerSchema = z.array(CiRunSchema).max(256);

export const CiEndpoints = endpoints({
  /** `?pr=<n>` or `?branch=<name>`: every run of that head commit, newest first. */
  runs: endpoint('GET /v1/pulls/:project/:repo/runs', { response: CiRunsAnswerSchema, names }),
  /** `?attempt=<n>`: one Actions run with its jobs, steps and timing. */
  run: endpoint('GET /v1/pulls/:project/:repo/runs/:runId', { response: CiRunSchema, names }),
  /** One job's log as steps, the failed ones marked. */
  jobLog: endpoint('GET /v1/pulls/:project/:repo/jobs/:jobId/log', { response: CiJobLogSchema, names }),
  /** Re-runs the FAILED jobs of one run as the repository's account. Once per request id; never retried. */
  rerun: endpoint('POST /v1/pulls/:project/:repo/runs/:runId/rerun', {
    request: RerunRequestSchema,
    maxBytes: TINY,
    response: RerunAnswerSchema,
    names,
  }),
});

// ─── reading a pull request, a branch, a release, an issue ───────────────────────────────────────────────────────

export const PullEndpoints = endpoints({
  /** One pull request with its conversation and its head commit's checks. */
  page: endpoint('GET /v1/pulls/:project/:repo/:number', { response: PullPageAnswerSchema, names }),
  threads: endpoint('GET /v1/pulls/:project/:repo/:number/threads', { response: ReviewThreadsAnswerSchema, names }),
  files: endpoint('GET /v1/pulls/:project/:repo/:number/files', { response: PullFilesAnswerSchema, names }),
  /** `?side=base|head&path=<file>`: one Markdown file or picture of the PR at its base or head commit. */
  content: endpoint('GET /v1/pulls/:project/:repo/:number/content', { response: PullContentAnswerSchema, names }),
  /** `?branch=<name>` (repeat it): the latest PR of each branch, any state. */
  branches: endpoint('GET /v1/pulls/:project/:repo/branches', { response: BranchPullsAnswerSchema, names }),
  releases: endpoint('GET /v1/pulls/:project/releases', { response: ReleasesAnswerSchema, names }),
  issues: endpoint('GET /v1/pulls/:project/issues', { response: IssuesAnswerSchema, names }),
  issue: endpoint('GET /v1/pulls/:project/:repo/issues/:number', { response: IssuePageAnswerSchema, names }),
  /** A Board card made from an issue: `201` when new, `200` when the issue already has one. */
  makeCard: endpoint('POST /v1/pulls/:project/:repo/issues/:number/task', {
    request: MakeCardRequestSchema,
    maxBytes: SMALL,
    response: MadeCardAnswerSchema,
    status: 201,
    names,
  }),
});

/** The ferret's own branch PR and CI. A ferret may ask only about itself. */
export const FerretPullEndpoints = endpoints({
  forFerret: endpoint(FERRET_PULL_ROUTE, { response: FerretPullSchema, names: { ferret: 'ferret id' } }),
  /** Its project: every repository, the default branch's CI and the open PRs, out of what the watch holds. */
  projectForFerret: endpoint(FERRET_PROJECT_ROUTE, { response: FerretProjectSchema, names: { ferret: 'ferret id' } }),
});

// ─── acting on GitHub as the person ──────────────────────────────────────────────────────────────────────────────

/** A body is at most 65,536 characters; JSON can spend up to six bytes on one of them. */
const POST = { maxBytes: MAX_TEXT_BODY_BYTES } as const;

export const PostEndpoints = endpoints({
  poster: endpoint('GET /v1/pulls/:project/:repo/:number/poster', { response: PosterAnswerSchema, names }),
  ferrets: endpoint('GET /v1/pulls/:project/:repo/:number/ferrets', { response: FerretChoicesAnswerSchema, names }),
  comment: endpoint('POST /v1/pulls/:project/:repo/:number/comment', {
    request: PostCommentRequestSchema,
    ...POST,
    response: PostAnswerSchema,
    status: 201,
    names,
  }),
  /** A comment on an issue: the same words, account and answer as one on a pull request. */
  issueComment: endpoint('POST /v1/pulls/:project/:repo/issues/:number/comment', {
    request: PostCommentRequestSchema,
    ...POST,
    response: PostAnswerSchema,
    status: 201,
    names,
  }),
  reply: endpoint('POST /v1/pulls/:project/:repo/:number/reply', {
    request: PostReplyRequestSchema,
    ...POST,
    response: PostAnswerSchema,
    status: 201,
    names,
  }),
  lineComment: endpoint('POST /v1/pulls/:project/:repo/:number/line-comment', {
    request: PostLineRequestSchema,
    ...POST,
    response: PostAnswerSchema,
    status: 201,
    names,
  }),
  review: endpoint('POST /v1/pulls/:project/:repo/:number/review', {
    request: SubmitReviewRequestSchema,
    ...POST,
    response: PostAnswerSchema,
    status: 201,
    names,
  }),
  resolve: endpoint('POST /v1/pulls/:project/:repo/:number/resolve', {
    request: ResolveThreadRequestSchema,
    ...POST,
    response: PostAnswerSchema,
    status: 201,
    names,
  }),
});

export const MergeEndpoints = endpoints({
  state: endpoint('GET /v1/pulls/:project/:repo/:number/merge-state', { response: MergeStateSchema, names }),
  /** What a merge card draws, read from GitHub anew at each asking; the daemon alone says whether it can merge. */
  card: endpoint('GET /v1/pulls/:project/:repo/:number/merge-card', { response: MergeCardSchema, names }),
  /** Merges as the person's account, pinned to the head they saw. `202 unknown` when the call may have reached GitHub. */
  merge: endpoint('POST /v1/pulls/:project/:repo/:number/merge', {
    request: MergeRequestSchema,
    maxBytes: SMALL,
    response: MergeAnswerSchema,
    names,
  }),
  /** Joins the branch's merge queue instead. Same guards as a merge. */
  enqueue: endpoint('POST /v1/pulls/:project/:repo/:number/enqueue', {
    request: EnqueueRequestSchema,
    maxBytes: SMALL,
    response: EnqueueAnswerSchema,
    names,
  }),
});

/** All of them, for a half that needs the whole plugin (the contract's one export). */
export const PullsEndpoints = {
  ...WatchEndpoints,
  ...WebhookEndpoints,
  ...CiEndpoints,
  ...PullEndpoints,
  ...FerretPullEndpoints,
  ...PostEndpoints,
  ...MergeEndpoints,
} as const;
