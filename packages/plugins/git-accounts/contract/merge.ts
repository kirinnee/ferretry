/**
 * Merging a pull request (owner, Q4: "ferrets CAN run the merge tool, provided they have consent"). What consent a
 * project holds, where it came from, and the one merge call the seam makes. No shape carries a token.
 */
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

/** Where the consent a ferret merges under was written. Always shown with it, never implied. */
export const MergeConsentSourceSchema = z.discriminatedUnion('kind', [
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
  /** The owner said yes to this one merge (the ask that carried it). */
  z.strictObject({ kind: z.literal('owner-yes'), ask: z.string().min(1).max(40) }),
]);
export type MergeConsentSource = z.infer<typeof MergeConsentSourceSchema>;

/** What the project page shows for one repository: the standing consent in force (null: a ferret asks each time). */
export const MergeConsentRepoSchema = z.strictObject({
  repo: z.string().min(3).max(200),
  standing: MergeConsentSourceSchema.nullable(),
  /** Why no CLAUDE.md line could be read, when that is why (no account, GitHub unreachable); a sentence of ours. */
  note: z.string().min(1).max(300).optional(),
});
export type MergeConsentRepo = z.infer<typeof MergeConsentRepoSchema>;

/** What the project page shows: the setting, and for each GitHub repository the consent in force with its source. */
export const MergeConsentStatusSchema = z.strictObject({
  setting: z.enum(['ask', 'always', 'never']),
  repos: z.array(MergeConsentRepoSchema).max(50),
});
export type MergeConsentStatus = z.infer<typeof MergeConsentStatusSchema>;

/** How long the owner's yes, or a waiting question, is good for. */
export const MERGE_ASK_MINUTES = 30;
