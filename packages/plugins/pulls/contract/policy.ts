/**
 * Policy entries (docs/grants.md): no new capability. Reading a project's PRs reads its private code (diffs), so it is
 * `filesystem.use`; the watch settings are `filesystem.configure`; posting as the person is `secrets.use` (E7: the
 * account is used on their behalf). E1 files no route; later units use these.
 */
import type { AuditDeclaration, CapabilityDemand, GuardDeclaration } from '@ferretry/kernel/contract';
import { cap } from '@ferretry/core-gate/contract';

export const PULLS_CAPS = {
  read: cap('filesystem', 'use'),
  configure: cap('filesystem', 'configure'),
  post: cap('secrets', 'use'),
  /** Merging is the strongest thing a person does here: it needs the same passkey step-up as connecting an account. */
  merge: cap('secrets', 'configure'),
} as const satisfies Readonly<Record<string, CapabilityDemand>>;

/** Ids and counts only: never a title, a body or a comment's text. */
export const PULLS_AUDIT = {
  commentPosted: 'pulls.comment.posted',
  /** Written BEFORE a post is sent (ids only), so a post that went out can never be missing from the log. */
  commentIntent: 'pulls.comment.intent',
  /** E2: a project's watch or notify choice changed. The project id and which keys only. */
  watchChanged: 'pulls.watch.changed',
  /** Written BEFORE a merge is sent (ids only), then again with the outcome. */
  mergeIntent: 'pulls.merge.intent',
  merged: 'pulls.merge.merged',
  /** Written BEFORE a re-run is sent (ids only), then again with the outcome. */
  rerunIntent: 'pulls.rerun.intent',
  rerun: 'pulls.rerun.sent',
} as const;

/** Why a read did not answer. A closed list; none carries GitHub's text. */
export const PULLS_CODES = {
  paused: 'pulls_paused',
  noAccount: 'pulls_no_account',
  notFound: 'pulls_not_found',
  denied: 'pulls_denied',
  /** GitHub no longer accepts the account's sign-in (401): connecting the account again helps. */
  signedOut: 'pulls_signed_out',
  /** The organization has not allowed Ferretry (a 403 that names the organization's own rule): only an owner of it can. */
  orgBlocked: 'pulls_org_blocked',
  /** The organization asks for single sign-on and this account's sign-in is not allowed for it yet: allowing it there is the cure. */
  ssoNeeded: 'pulls_sso_needed',
  github: 'pulls_github_error',
  refused: 'pulls_refused',
} as const;
export type PullsCode = (typeof PULLS_CODES)[keyof typeof PULLS_CODES];

/** E2: the status read changes nothing. */
export const PULLS_AUDIT_SKIP = {
  read: { skip: 'a read: it changes nothing' },
  /** E7: a post records its own line through Gate (the project, repository, number, kind and comment id: never the text). */
  post: { skip: 'records its own audit line through Gate, with ids only and never the text' },
} as const satisfies Readonly<Record<string, AuditDeclaration>>;

/** What a route's output holds, for the guard (docs/grants.md): GitHub's PR facts, no pane, page or vault text. */
export const PULLS_GUARD = {
  none: 'PR titles, states and CI words of a project’s repositories; no pane, page or vault text, and never a token',
} as const satisfies GuardDeclaration;

/** What a post route's output holds: the new comment's id and address, and the login it was posted as. */
export const PULLS_GUARD_POST = {
  none: 'the id and GitHub address of a comment just posted, or the login of the account it posts as; never a token',
} as const satisfies GuardDeclaration;

/** What the merge route's output holds: whether GitHub merged it, and the merge commit's id. */
export const PULLS_GUARD_MERGE = {
  none: 'whether GitHub merged the pull request and the merge commit id; never a token',
} as const satisfies GuardDeclaration;

/** What the re-run route's output holds: whether GitHub took the re-run. Nothing else. */
export const PULLS_GUARD_RERUN = {
  none: 'whether GitHub started the re-run of a run’s failed jobs; never a token',
} as const satisfies GuardDeclaration;
