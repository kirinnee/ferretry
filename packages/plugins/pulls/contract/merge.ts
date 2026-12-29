/**
 * What the merge route takes and answers (owner, Q4: the person merges from Ferretry, so he does not have to open
 * GitHub). Strict, bounded, no token. The person's merge needs no consent: it IS the consent, given on the page.
 */
import { z } from 'zod';
import { PosterAnswerSchema } from './post.ts';
import { CardPressSchema } from './card-press.ts';
import { REVIEW_STATES } from './wire.ts';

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
  /** The repository merges through a queue and this call was a plain merge: join the queue instead. */
  useGitHub: 'pulls_merge_use_github',
  /** The branch has no merge queue, so there is nothing to join. */
  noQueue: 'pulls_merge_no_queue',
  /** Conflicts, a branch rule, or anything else GitHub says "not mergeable" to. */
  notMergeable: 'pulls_merge_not_mergeable',
  /** The repository does not allow this merge method. */
  methodNotAllowed: 'pulls_merge_method_not_allowed',
  /** A card's press found something else than what was drawn, or no longer ready: look again. */
  cardChanged: 'pulls_merge_card_changed',
  /** An earlier repo's PR of the same card is still open (the project's repo order): the owner may merge anyway. */
  repoOrder: 'pulls_merge_repo_order',
} as const;

/** `POST /v1/pulls/:project/:repo/:number/merge`: the method, the head commit the person was shown, and the account. */
export const MergeRequestSchema = z.strictObject({
  method: MergeMethodSchema,
  /** The head commit of the pull request as the page showed it. GitHub refuses (409) when it has moved. */
  sha: z.string().regex(/^[0-9a-f]{7,64}$/u),
  /** The account the person was shown (the same id and login the post routes check): refused when the project merges as another by now. */
  account: PosterAnswerSchema,
  /** The person chose to merge although an earlier repo's PR of the card is still open (a ferret has no such choice). */
  anyway: z.boolean().optional(),
  /** The press came from a merge card ({@link CardPressSchema}). */
  card: CardPressSchema.optional(),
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

// ─── the merge queue and who can approve (github.mdx: "Merge means join the queue"; "needs another reviewer") ──────

/** Where a queued pull request stands, as GitHub's queue words (`AWAITING_CHECKS` …) lower-cased. */
export const QUEUE_STATES = ['queued', 'awaiting_checks', 'mergeable', 'locked', 'unmergeable'] as const;
export type QueueState = (typeof QUEUE_STATES)[number];

/**
 * `GET /v1/pulls/:project/:repo/:number/merge-state`: what the Merge button needs to know before it is shown.
 * - `queue.enabled`: the branch the pull request merges into has a merge queue, so Merge means "join the queue";
 * - `queue.entry`: the pull request is in the queue now, at this spot (1 is next);
 * - `approval`: GitHub's review decision, whether the account this project merges as wrote the pull request (GitHub never
 *   lets an author approve their own), and whether that account may bypass the rule.
 * Read from GitHub when the page opens; never stored.
 */
export const MergeStateSchema = z.strictObject({
  queue: z.strictObject({
    enabled: z.boolean(),
    entry: z.strictObject({ position: z.number().int().positive(), state: z.enum(QUEUE_STATES) }).optional(),
  }),
  approval: z.strictObject({
    decision: z.enum(REVIEW_STATES),
    viewerIsAuthor: z.boolean(),
    canBypass: z.boolean(),
  }),
  /** Present when the project's repo order holds this pull request back: say it, and ask before merging anyway. */
  order: z
    .strictObject({ waitsOn: z.array(z.string().min(1).max(300)).max(20), words: z.string().min(1).max(1000) })
    .optional(),
  fetchedAt: z.iso.datetime(),
});
export type MergeState = z.infer<typeof MergeStateSchema>;

/**
 * `POST /v1/pulls/:project/:repo/:number/enqueue`: join the repository's merge queue as the project's account, pinned to
 * the head the person saw. Same guards as a merge: person only, passkey step-up, once per request id, recorded first.
 */
export const EnqueueRequestSchema = z.strictObject({
  sha: z.string().regex(/^[0-9a-f]{7,64}$/u),
  account: PosterAnswerSchema,
  /** As for a merge: the person chose to join the queue although an earlier repo's PR of the card is still open. */
  anyway: z.boolean().optional(),
});
export type EnqueueRequest = z.infer<typeof EnqueueRequestSchema>;

/** `200`: GitHub put it in the queue (the spot is GitHub's, when it said one). `202 unknown`: as for a merge. */
export const QueuedAnswerSchema = z.strictObject({
  kind: z.literal('queued'),
  position: z.number().int().positive().optional(),
  replayed: z.boolean(),
});
export const EnqueueAnswerSchema = z.discriminatedUnion('kind', [QueuedAnswerSchema, MergeUnknownAnswerSchema]);
export type EnqueueAnswer = z.infer<typeof EnqueueAnswerSchema>;
