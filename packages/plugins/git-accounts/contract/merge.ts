/**
 * Merging a pull request (owner, Q4: "ferrets CAN run the merge tool, provided they have consent"). What consent a
 * project holds, where it came from, and the one merge call the seam makes. No shape carries a token.
 */
import { FerretIdSchema } from '@ferretry/core-ferrets/contract';
import { z } from 'zod';
import { defineState } from '@ferretry/kernel/contract';

/** Durable immutable one-time consent claims. Damage refuses dispatch. */
export const MergeClaimsState = defineState({
  name: 'merge-claims',
  path: 'merge-claims/*.json',
  store: 'json',
  maxBytes: 1_024,
  format: 1,
  schema: z.strictObject({ format: z.literal(1), key: z.string().regex(/^[0-9a-f]{64}$/u) }),
});
export const MergeRequestsState = defineState({
  name: 'merge-requests',
  path: 'merge-requests/*.json',
  store: 'json',
  maxBytes: 1_024,
  format: 1,
  schema: z.strictObject({ format: z.literal(1), ask: z.string().regex(/^A[1-9][0-9]*$/u) }),
});

/** The three ways GitHub merges a pull request. */
export const MERGE_METHODS = ['merge', 'squash', 'rebase'] as const;
export const MergeMethodSchema = z.enum(MERGE_METHODS);
export type MergeMethod = z.infer<typeof MergeMethodSchema>;

/**
 * The ONE write `GitAccountsApi.mergePull` makes: `PUT /repos/{owner}/{name}/pulls/{number}/merge`. `sha` is the head the
 * caller looked at: GitHub refuses (409) when the pull request has moved on, so a merge is only ever of what was shown.
 */
export interface GitPullMerge {
  readonly owner: string;
  readonly name: string;
  readonly number: number;
  readonly method: MergeMethod;
  readonly sha: string;
}

/**
 * The ONE GraphQL write `GitAccountsApi.enqueuePull` makes: `enqueuePullRequest`, which joins a repository's merge queue (it
 * does not merge anything itself: GitHub's queue does, after its own checks). `pullRequestId` is the pull request's GraphQL
 * node id; `sha` is the head the caller looked at, and GitHub refuses the join when the pull request has moved on.
 */
export interface GitPullEnqueue {
  readonly pullRequestId: string;
  readonly sha: string;
}

/**
 * Standing consent: what a project or its repository SAYS about ferrets merging (owner, point 21). It is shown to the owner
 * and offered as the default when he grants a session; it never lets a ferret merge by itself. Always shown with where it was
 * written, never implied.
 */
export const StandingConsentSchema = z.discriminatedUnion('kind', [
  /** The project's own settings (`consent.merge`). */
  z.strictObject({ kind: z.literal('settings'), value: z.enum(['always', 'never']) }),
  /** A line in the repository's CLAUDE.md or AGENTS.md ON ITS DEFAULT BRANCH, as GitHub has it: the line and the commit. */
  z.strictObject({
    kind: z.literal('claude-md'),
    repo: z.string().min(3).max(200),
    path: z.string().min(1).max(100),
    line: z.number().int().min(1).max(1_000_000),
    text: z.string().min(1).max(300),
    sha: z.string().regex(/^[0-9a-f]{40,64}$/u),
  }),
]);
export type StandingConsent = z.infer<typeof StandingConsentSchema>;

/**
 * Where the consent a ferret merges under was written (owner, point 21): only the owner's own act in the moment or for the
 * session. Always shown with the merge, never implied.
 */
export const MergeConsentSourceSchema = z.discriminatedUnion('kind', [
  /** The owner granted THIS lead ferret leave to merge in this project (`fy merge grant`). It ends when revoked or when the session ends. */
  z.strictObject({
    kind: z.literal('session-grant'),
    ferret: z.string().min(1).max(160),
    project: z.string().min(1).max(100),
  }),
  /** The owner said yes to this one merge (the ask that carried it). */
  z.strictObject({ kind: z.literal('owner-yes'), ask: z.string().min(1).max(40) }),
]);
export type MergeConsentSource = z.infer<typeof MergeConsentSourceSchema>;

/** The ferret ids a grant may name: exactly what Ferrets accepts as an id (one rule, owned by Ferrets; it is also the record's file name). */
export const MergeGrantFerretSchema = z
  .string()
  .refine(value => FerretIdSchema.safeParse(value).success, 'That is not a ferret id.');

/**
 * One owner grant: "this ferret may merge in this project" (owner, point 21). One small durable record per granted ferret.
 * `by` is the owner's audit identity (`host` or `device:<id>`), `at` the instant it was given. Only a lead is ever granted.
 */
export const MergeGrantSchema = z.strictObject({
  ferret: MergeGrantFerretSchema,
  project: z.string().min(1).max(100),
  by: z.string().min(1).max(200),
  at: z.string().min(1).max(40),
});
export type MergeGrant = z.infer<typeof MergeGrantSchema>;

/** Durable owner grants, one file per granted ferret. Damage reads as "no grant": every doubt falls to the owner. */
export const MergeGrantsState = defineState({
  name: 'merge-grants',
  path: 'merge-grants/*.json',
  store: 'json',
  maxBytes: 1_024,
  format: 1,
  schema: z.strictObject({ format: z.literal(1), grant: MergeGrantSchema }),
});

/** `PUT /v1/git-accounts/merge-grants/:ferret`: the project is named, or read from the ferret's own folder when left out. */
export const MergeGrantRequestSchema = z.strictObject({ project: z.string().min(1).max(100).optional() });
export type MergeGrantRequest = z.infer<typeof MergeGrantRequestSchema>;

/** The answer to a grant, a revoke or a list: the grants in force. */
export const MergeGrantsAnswerSchema = z.strictObject({ grants: z.array(MergeGrantSchema).max(500) });
export type MergeGrantsAnswer = z.infer<typeof MergeGrantsAnswerSchema>;

/** What the project page shows for one repository: the standing consent in force (null: a ferret asks each time). */
export const MergeConsentRepoSchema = z.strictObject({
  repo: z.string().min(3).max(200),
  standing: StandingConsentSchema.nullable(),
  /** Why no CLAUDE.md line could be read, when that is why (no account, GitHub unreachable); a sentence of ours. */
  note: z.string().min(1).max(300).optional(),
});
export type MergeConsentRepo = z.infer<typeof MergeConsentRepoSchema>;

/**
 * What the project page shows: the setting, for each GitHub repository the STANDING consent with its source, whether that
 * standing consent makes granting a session the suggested default, and the grants now in force in this project.
 */
export const MergeConsentStatusSchema = z.strictObject({
  setting: z.enum(['ask', 'always', 'never']),
  repos: z.array(MergeConsentRepoSchema).max(50),
  /** True when the project says `always`, or a repository's CLAUDE.md gives leave: then granting is the suggested default. */
  suggestGrant: z.boolean(),
  grants: z.array(MergeGrantSchema).max(500),
});
export type MergeConsentStatus = z.infer<typeof MergeConsentStatusSchema>;

/** How long the owner's yes, or a waiting question, is good for. */
export const MERGE_ASK_MINUTES = 30;
