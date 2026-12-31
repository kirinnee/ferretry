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
 * Standing consent: what a project or its repository SAYS about ferrets merging (owner, point 21). It is shown to the owner;
 * it never lets a ferret merge by itself. Always shown with where it was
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
 * topic. Always shown with the merge, never implied.
 */
export const MergeConsentSourceSchema = z.discriminatedUnion('kind', [
  /** The owner let the topic(s) of the pull request's task(s) run on their own (D18). */
  z.strictObject({
    kind: z.literal('topic-grant'),
    tasks: z.array(z.string().min(1).max(40)).min(1).max(1_000),
    topics: z.array(z.string().min(1).max(40)).min(1).max(1_000),
  }),
  /** The owner said yes to this one merge (the ask that carried it). */
  z.strictObject({ kind: z.literal('owner-yes'), ask: z.string().min(1).max(40) }),
]);
/** `lead`: nothing written asks for a yes, so the lead decided. In the daemon alone: no route carries it, so the shape above stays as it is. */
export type MergeConsentSource = z.infer<typeof MergeConsentSourceSchema> | { readonly kind: 'lead' };

/** The ferret ids a grant may name: exactly what Ferrets accepts as an id (one rule, owned by Ferrets; it is also the record's file name). */
export const MergeGrantFerretSchema = z
  .string()
  .refine(value => FerretIdSchema.safeParse(value).success, 'That is not a ferret id.');

/**
 * One OLD per-session grant record (point 21, ended by D18): "this ferret may merge in this project". Read only to say it ended
 * and deleted by the owner; it gives no leave. `by` is the owner's audit identity (`host` or `device:<id>`), `at` the instant.
 */
export const MergeGrantSchema = z.strictObject({
  ferret: MergeGrantFerretSchema,
  project: z.string().min(1).max(100),
  by: z.string().min(1).max(200),
  at: z.string().min(1).max(40),
});
export type MergeGrant = z.infer<typeof MergeGrantSchema>;

/** The old grant records, one file per ferret. Nothing writes one any more. */
export const MergeGrantsState = defineState({
  name: 'merge-grants',
  path: 'merge-grants/*.json',
  store: 'json',
  maxBytes: 1_024,
  format: 1,
  schema: z.strictObject({ format: z.literal(1), grant: MergeGrantSchema }),
});

/** What `PUT /v1/git-accounts/merge-grants/:ferret` answers now: what replaced the per-session grant. */
export const MERGE_GRANTS_ENDED =
  'Per-session merge grants have ended and allow nothing. Leave to merge is now given per topic: the owner runs `fy topic autonomy <id> own`.';

/** The same sentence without the part on topics, while the Topics plugin is off. */
export const MERGE_GRANTS_ENDED_WITHOUT_TOPICS = 'Per-session merge grants have ended and allow nothing.';

/** The answer to a delete or a list: the old records still on disk, none of which allows anything. */
export const MergeGrantsAnswerSchema = z.strictObject({ grants: z.array(MergeGrantSchema).max(500) });
export type MergeGrantsAnswer = z.infer<typeof MergeGrantsAnswerSchema>;

/**
 * The most repositories one answer lists. With the setting Ask me each listed repository costs 3 to 4 reads of GitHub's CLAUDE.md
 * lookups, so the list is cut here and says how many were left out; it never reads a whole big project at once.
 */
export const MAX_MERGE_CONSENT_REPOS = 50;

/** A merge the person made by their own press on a card, told to the ferrets it concerns. */
export interface MergedByPerson {
  /** `owner/name`. */
  readonly repo: string;
  readonly number: number;
  readonly headSha: string;
  /** The ferret whose words held the card. */
  readonly ferret?: string;
}

/** What the project page shows for one repository: the standing consent in force (null: a ferret asks each time). */
export const MergeConsentRepoSchema = z.strictObject({
  repo: z.string().min(3).max(200),
  standing: StandingConsentSchema.nullable(),
  /** Why no CLAUDE.md line could be read, when that is why (no account, GitHub unreachable); a sentence of ours. */
  note: z.string().min(1).max(300).optional(),
});
export type MergeConsentRepo = z.infer<typeof MergeConsentRepoSchema>;

/** What the project page shows: the setting and, for each GitHub repository, the STANDING consent with its source. */
export const MergeConsentStatusSchema = z.strictObject({
  setting: z.enum(['ask', 'always', 'never']),
  repos: z.array(MergeConsentRepoSchema).max(MAX_MERGE_CONSENT_REPOS),
  /** How many of the project's GitHub repositories came after the {@link MAX_MERGE_CONSENT_REPOS}th and are not listed; absent when all are. */
  notListed: z.number().int().positive().optional(),
});
export type MergeConsentStatus = z.infer<typeof MergeConsentStatusSchema>;

/** How long the owner's yes, or a waiting question, is good for. */
export const MERGE_ASK_MINUTES = 30;
