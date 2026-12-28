import { audit, cap } from '@ferretry/core-gate/contract';
import { route } from '@ferretry/kernel/manifest';
import {
  FERRET_PROJECT_ROUTE,
  LINK_NAMES_ROUTE,
  FERRET_PULL_ROUTE,
  FERRET_PULL_ROUTE_OPTIONS,
  PULLS_AUDIT,
  PULLS_AUDIT_SKIP,
  PULLS_CAPS,
  PULLS_GUARD,
  PULLS_GUARD_MERGE,
  PULLS_GUARD_POST,
  PULLS_GUARD_RERUN,
  WEBHOOK_AUDIT,
  WEBHOOK_GUARD,
  WEBHOOK_READ_OPTIONS,
  WEBHOOK_ROUTE,
} from '../contract/index.ts';

/** E7: the one shape of a post route. */
const POST_ROUTE = {
  minimum: 'operator',
  caller: 'person',
  capability: PULLS_CAPS.post,
  noStore: true,
  audit: PULLS_AUDIT_SKIP.post,
  guard: PULLS_GUARD_POST,
  // One post per request id (CORE-6b): a double tap, a carrier retry or a second device never posts twice.
  idempotent: { via: 'kernel', reconcile: 'GET /v1/pulls/:project/:repo/:number' },
} as const;

/**
 * Every route of PRs & CI, in the order the manifest first declared them (a list's order is part of the contract hash).
 * Moved out of `manifest.ts` so that file stays under its size cap; no route's policy lives anywhere but here.
 */
export const PULLS_ROUTES = [
  route('GET /v1/pulls/watch', {
    minimum: 'operator',
    caller: 'any',
    capability: PULLS_CAPS.read,
    noStore: true,
    audit: PULLS_AUDIT_SKIP.read,
    guard: PULLS_GUARD,
  }),
  // Titles strangers wrote, for the person's own screen: no ferret asks for them here.
  route(LINK_NAMES_ROUTE, {
    minimum: 'operator',
    caller: 'person',
    capability: PULLS_CAPS.read,
    noStore: true,
    audit: PULLS_AUDIT_SKIP.read,
    guard: PULLS_GUARD,
  }),
  route('PATCH /v1/pulls/watch/:project', {
    minimum: 'operator',
    caller: 'person',
    capability: PULLS_CAPS.configure,
    noStore: true,
    audit: audit(PULLS_AUDIT.watchChanged),
    guard: PULLS_GUARD,
  }),
  // E8 (CI data): a person's read of a project repository's CI. Names, statuses and times.
  route('GET /v1/pulls/:project/:repo/runs', {
    minimum: 'operator',
    caller: 'person',
    capability: PULLS_CAPS.read,
    noStore: true,
    audit: { skip: 'a read of CI run names, statuses and times for a project repository' },
    guard: {
      none: 'run, job and step names, masked through kernel.redaction (a step without a name is called by its command), statuses and times; no pane or page text',
    },
  }),
  route('GET /v1/pulls/:project/:repo/runs/:runId', {
    minimum: 'operator',
    caller: 'person',
    capability: PULLS_CAPS.read,
    noStore: true,
    audit: { skip: 'a read of one CI run’s job and step names, statuses and times' },
    guard: {
      none: 'job and step names, masked through kernel.redaction (a step without a name is called by its command), statuses and times; no pane or page text',
    },
  }),
  // P4: one job's log. Build output is private (it can name anything), so: person only, read on demand, never stored on disk.
  route('GET /v1/pulls/:project/:repo/jobs/:jobId/log', {
    minimum: 'operator',
    caller: 'person',
    capability: PULLS_CAPS.read,
    noStore: true,
    audit: { skip: "a read of one job's log from a repository the project holds; nothing is changed" },
    guard: {
      none: 'build output of a repository the project holds, all of it and the step names masked through kernel.redaction before it is cut; a masker that fails refuses it; no pane or page text, and no token',
    },
  }),
  // G3 U5: the latest PR of each head branch, any state (ids, states, times, a commit id and a CI word; no text).
  route('GET /v1/pulls/:project/:repo/branches', {
    minimum: 'operator',
    caller: 'any',
    capability: PULLS_CAPS.read,
    noStore: true,
    audit: PULLS_AUDIT_SKIP.read,
    guard: {
      none: 'PR numbers, states, times, a head commit id and a CI word for named branches; no title, no text, no token',
    },
  }),
  // P4: the latest release of each repository of a project, and what waits on the default branch since.
  route('GET /v1/pulls/:project/releases', {
    minimum: 'operator',
    caller: 'any',
    capability: PULLS_CAPS.read,
    noStore: true,
    audit: PULLS_AUDIT_SKIP.read,
    guard: {
      none: 'a release tag, name, time and address, and merged PR numbers and titles of repositories the project holds; no token',
    },
  }),
  // P6: a project's open issues (read), one issue with its comments (read), and a Board card made from one (a person's).
  route('GET /v1/pulls/:project/issues', {
    minimum: 'operator',
    caller: 'person',
    capability: PULLS_CAPS.read,
    noStore: true,
    audit: PULLS_AUDIT_SKIP.read,
    guard: {
      none: 'GitHub issue titles, labels, logins, counts and addresses of repositories the project holds, and Board task ids; no pane, page or vault text, and no token',
    },
  }),
  route('GET /v1/pulls/:project/:repo/issues/:number', {
    minimum: 'operator',
    caller: 'person',
    capability: PULLS_CAPS.read,
    noStore: true,
    audit: PULLS_AUDIT_SKIP.read,
    guard: {
      none: 'GitHub text (a title, a description, comments) of one issue and a Board task id; no pane, page or vault text, and no token',
    },
  }),
  route('POST /v1/pulls/:project/:repo/issues/:number/task', {
    ...POST_ROUTE,
    // A card is Board's write: the same `fleet.use` Board's own create route asks.
    capability: cap('fleet', 'use'),
    audit: { skip: 'records its own audit line through Gate, with ids only and never the issue text' },
    guard: { none: 'the id of a Board task and the callsign of the ferret holding it; no issue text and no token' },
    idempotent: { via: 'kernel', reconcile: 'GET /v1/pulls/:project/:repo/issues/:number' },
  }),
  // A comment on an issue, AS THE PERSON: every rule of a comment on a pull request; an unsure one is looked up on the issue.
  route('POST /v1/pulls/:project/:repo/issues/:number/comment', {
    ...POST_ROUTE,
    idempotent: { via: 'kernel', reconcile: 'GET /v1/pulls/:project/:repo/issues/:number' },
  }),
  // E6 · review threads of one PR (GraphQL; read when a PR page opens). Private code and strangers' text: not stored.
  route('GET /v1/pulls/:project/:repo/:number/threads', {
    minimum: 'operator',
    caller: 'any',
    capability: PULLS_CAPS.read,
    noStore: true,
    audit: { skip: 'a read of a PR the project already lists; nothing is changed and no secret is touched' },
    guard: { none: 'review threads of one PR: logins, comment text and links from GitHub; never a token' },
  }),
  // E4: one pull request with its conversation and its checks. Reading it reads private code, so `filesystem.use`.
  route('GET /v1/pulls/:project/:repo/:number', {
    minimum: 'operator',
    caller: 'person',
    capability: PULLS_CAPS.read,
    noStore: true,
    audit: { skip: 'a read of one pull request; nothing is changed and no text is recorded' },
    guard: {
      none: 'GitHub text (a title, a description, comments) and counts; no pane, page or vault text, and no token',
    },
  }),
  // E5: the files of a PR. Private code, so `filesystem.use`, never cached by anything shared.
  route('GET /v1/pulls/:project/:repo/:number/files', {
    minimum: 'operator',
    caller: 'person',
    capability: PULLS_CAPS.read,
    noStore: true,
    audit: { skip: "a read of a pull request's changed files; nothing is changed" },
    guard: {
      none: 'file paths, counts and diff text of a repository the project holds; no pane, page or vault text',
    },
  }),
  // P13: one Markdown file or picture of the PR at its base or head commit (private code, never cached by anything shared).
  route('GET /v1/pulls/:project/:repo/:number/content', {
    minimum: 'operator',
    caller: 'person',
    capability: PULLS_CAPS.read,
    noStore: true,
    audit: { skip: "a read of one Markdown file or picture of a pull request's repository; nothing is changed" },
    guard: {
      none: 'the text of one Markdown file, or one picture, of a repository the project holds; no pane, page or vault text',
    },
  }),
  // E7: posts to GitHub AS THE PERSON (their connected account). Person only: a ferret is refused `owner_only`.
  // Each records its own audit line through Gate (ids only, never the body), so the declarative record is skipped.
  route('POST /v1/pulls/:project/:repo/:number/comment', POST_ROUTE),
  route('POST /v1/pulls/:project/:repo/:number/reply', POST_ROUTE),
  route('POST /v1/pulls/:project/:repo/:number/line-comment', POST_ROUTE),
  // Owner Q4: the person merges from Ferretry. Person only, once per request id, passkey step-up, recorded before it is sent.
  route('POST /v1/pulls/:project/:repo/:number/merge', {
    ...POST_ROUTE,
    capability: PULLS_CAPS.merge,
    guard: PULLS_GUARD_MERGE,
  }),
  // The person re-runs the failed jobs of one Actions run. Person only (a ferret re-runs through its fenced `gh`), once per
  // request id, recorded before it is sent. A re-run starts CI work as the person's account, so it is a post-strength act.
  route('POST /v1/pulls/:project/:repo/runs/:runId/rerun', {
    ...POST_ROUTE,
    guard: PULLS_GUARD_RERUN,
    idempotent: { via: 'kernel', reconcile: 'GET /v1/pulls/:project/:repo/runs/:runId' },
  }),
  // Where a repository has a merge queue, Merge means "join the queue": same guards as a merge.
  route('POST /v1/pulls/:project/:repo/:number/enqueue', {
    ...POST_ROUTE,
    capability: PULLS_CAPS.merge,
    guard: PULLS_GUARD_MERGE,
  }),
  // What the Merge button needs: is there a queue, where is this PR in it, is a review this account cannot give missing.
  route('GET /v1/pulls/:project/:repo/:number/merge-state', {
    minimum: 'operator',
    caller: 'person',
    capability: PULLS_CAPS.read,
    noStore: true,
    audit: PULLS_AUDIT_SKIP.read,
    guard: {
      none: 'whether a merge queue exists, a queue spot and a review decision of one pull request; never a token',
    },
  }),
  // What a merge card in a chat or on the agenda draws. Every read of it asks GitHub anew.
  route('GET /v1/pulls/:project/:repo/:number/merge-card', {
    minimum: 'operator',
    caller: 'person',
    capability: PULLS_CAPS.read,
    noStore: true,
    audit: PULLS_AUDIT_SKIP.read,
    guard: {
      none: 'a pull request’s title, branches, author, sizes and check counts, and the login a merge goes out as; never a token',
    },
  }),
  route('GET /v1/pulls/:project/:repo/:number/poster', {
    minimum: 'operator',
    caller: 'person',
    capability: PULLS_CAPS.read,
    noStore: true,
    audit: PULLS_AUDIT_SKIP.read,
    guard: PULLS_GUARD_POST,
  }),
  // P5: a review, a resolve, and where a quote can go.
  route('POST /v1/pulls/:project/:repo/:number/review', POST_ROUTE),
  route('POST /v1/pulls/:project/:repo/:number/resolve', POST_ROUTE),
  route('GET /v1/pulls/:project/:repo/:number/ferrets', {
    minimum: 'operator',
    caller: 'person',
    capability: cap('fleet', 'use'),
    noStore: true,
    audit: PULLS_AUDIT_SKIP.read,
    guard: { none: 'ferret ids and callsigns of a project, and one branch name; no ferret text, no token' },
  }),
  route(FERRET_PULL_ROUTE, FERRET_PULL_ROUTE_OPTIONS), // P12: a ferret's own PR and CI
  route(FERRET_PROJECT_ROUTE, FERRET_PULL_ROUTE_OPTIONS), // and its own project's repositories
  // P16: instant updates; the last is the one public-door route
  route('GET /v1/pulls/webhook', WEBHOOK_READ_OPTIONS),
  route('PUT /v1/pulls/webhook/:project/:repo', {
    minimum: 'operator',
    caller: 'person',
    capability: PULLS_CAPS.configure,
    noStore: true,
    audit: audit(WEBHOOK_AUDIT.switched),
    guard: WEBHOOK_GUARD,
    naturallyIdempotent: 'turning it on when on, or off when off, changes nothing more',
  }),
  route(WEBHOOK_ROUTE, {
    door: 'public',
    minimum: 'none',
    caller: 'any',
    noStore: true,
    audit: {
      skip: 'a signed poke from GitHub: it records nothing and changes nothing but when the next look happens',
    },
    guard: { none: 'an empty answer (204, 401 or 413); no detail of any kind' },
    naturallyIdempotent: 'a repeated delivery id is dropped, and any repeat only brings the same look forward',
  }),
];
