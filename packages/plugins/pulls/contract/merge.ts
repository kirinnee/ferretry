/**
 * What the merge route takes and answers (owner, Q4: the person merges from Ferretry, so he does not have to open
 * GitHub). Strict, bounded, no token. The person's merge needs no consent: it IS the consent, given on the page.
 */
import { z } from 'zod';
import { PosterAnswerSchema } from './post.ts';

export const MERGE_METHODS = ['merge', 'squash', 'rebase'] as const;
export const MergeMethodSchema = z.enum(MERGE_METHODS);
export type MergeMethod = z.infer<typeof MergeMethodSchema>;

/** Why a merge did not go through. A closed list; each is ours, none carries GitHub's text. */
export const MERGE_CODES = {
  /** The pull request moved on after the page was read: reload and look again. */
  staleHead: 'pulls_merge_stale_head',
  /** A required review is missing and this account cannot give it. */
  needsReviewer: 'pulls_merge_needs_reviewer',
  /** Required checks have not passed. */
  checksPending: 'pulls_merge_checks_pending',
  /** The repository merges through a queue; Ferretry does not join it (yet). */
  useGitHub: 'pulls_merge_use_github',
  /** Conflicts, a branch rule, or anything else GitHub says "not mergeable" to. */
  notMergeable: 'pulls_merge_not_mergeable',
  /** The repository does not allow this merge method. */
  methodNotAllowed: 'pulls_merge_method_not_allowed',
} as const;

/** `POST /v1/pulls/:project/:repo/:number/merge`: the method, the head commit the person was shown, and the account. */
export const MergeRequestSchema = z.strictObject({
  method: MergeMethodSchema,
  /** The head commit of the pull request as the page showed it. GitHub refuses (409) when it has moved. */
  sha: z.string().regex(/^[0-9a-f]{7,64}$/u),
  /** The account the person was shown (the same id and login the post routes check): refused when the project merges as another by now. */
  account: PosterAnswerSchema,
});
export type MergeRequest = z.infer<typeof MergeRequestSchema>;

/**
 * `200`: GitHub says it is merged (`sha` is the merge commit). `202 unknown`: the call may have reached GitHub and no
 * answer came back; the page reads the pull request to see. Nothing counts as merged until GitHub says so.
 */
export const MergedAnswerSchema = z.strictObject({
  kind: z.literal('merged'),
  sha: z
    .string()
    .regex(/^[0-9a-f]{7,64}$/u)
    .optional(),
  replayed: z.boolean(),
});
export const MergeUnknownAnswerSchema = z.strictObject({
  kind: z.literal('unknown'),
  replayed: z.boolean().optional(),
});
export const MergeAnswerSchema = z.discriminatedUnion('kind', [MergedAnswerSchema, MergeUnknownAnswerSchema]);
export type MergeAnswer = z.infer<typeof MergeAnswerSchema>;
