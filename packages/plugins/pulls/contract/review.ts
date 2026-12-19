/**
 * What the review routes take and answer (P5): a review submitted to GitHub AS THE PERSON (approve, request changes or
 * comment, with the line comments the person had saved up), a thread resolved or opened again, and which ferret a quote
 * is sent to. Every object is strict, bounded and carries no token; a body is the person's own text going out.
 */
import { z } from 'zod';
import { MAX_POST_BODY } from './post.ts';
import { DIFF_SIDES } from './wire.ts';

/** What a submitted review says: GitHub's own three words. */
export const REVIEW_EVENTS = ['APPROVE', 'REQUEST_CHANGES', 'COMMENT'] as const;
export type ReviewEvent = (typeof REVIEW_EVENTS)[number];

/** Why a review or a resolve did not go out, beyond the post codes. Ours, never GitHub's text. */
export const REVIEW_CODES = {
  /** GitHub does not let an author approve or ask for changes on their own pull request. */
  ownPull: 'pulls_own_pull',
} as const;

/** The sentence said when the account that would review is the pull request's author. */
export const OWN_PULL_SENTENCE =
  'GitHub does not let you approve or request changes on your own pull request. You can still leave a comment.';

/** The most line comments one review carries (GitHub takes more; a person does not review by the hundred in one go). */
export const MAX_REVIEW_COMMENTS = 50;

const Account = z.strictObject({
  /** The account id shape git-accounts gives (`github-15990242`): a provider, a hyphen, the host user id. */
  id: z.string().regex(/^[a-z]{2,20}-[A-Za-z0-9_]{1,20}$/u),
  login: z.string().min(1).max(100),
});

/** One line comment held for the review: the place and the words, exactly as `line-comment` takes them. */
export const PendingCommentSchema = z
  .strictObject({
    body: z
      .string()
      .max(MAX_POST_BODY)
      .refine(text => text.trim() !== '', 'a comment needs some text'),
    path: z
      .string()
      .min(1)
      .max(4096)
      .refine(path => !/\p{Cc}/u.test(path), 'a path has no control characters'),
    side: z.enum(DIFF_SIDES),
    line: z.number().int().min(1).max(2_147_483_647),
    startLine: z.number().int().min(1).max(2_147_483_647).optional(),
  })
  .refine(comment => comment.startLine === undefined || comment.startLine < comment.line, {
    message: 'the first line comes before the last',
    path: ['startLine'],
  });
export type PendingComment = z.infer<typeof PendingCommentSchema>;

/** `POST …/review`: the verdict, the words, the commit it is about and the line comments that go with it. */
export const SubmitReviewRequestSchema = z
  .strictObject({
    account: Account,
    event: z.enum(REVIEW_EVENTS),
    /** May be empty for an approval only: GitHub requires a summary for a comment and for a change request. */
    body: z.string().max(MAX_POST_BODY),
    /** The head commit the person looked at: the review is made against THAT commit, never a later one. */
    commitId: z.string().regex(/^[0-9a-f]{7,64}$/u),
    comments: z.array(PendingCommentSchema).max(MAX_REVIEW_COMMENTS).default([]),
    postAnyway: z.boolean().optional(),
  })
  .refine(request => request.event === 'APPROVE' || request.body.trim() !== '', {
    message: 'a comment or a change request needs a summary',
    path: ['body'],
  });
export type SubmitReviewRequest = z.infer<typeof SubmitReviewRequestSchema>;

/** `POST …/resolve`: a thread (by the node id the threads read gave) marked resolved, or opened again. */
export const ResolveThreadRequestSchema = z.strictObject({
  account: Account,
  threadId: z.string().regex(/^[A-Za-z0-9_=-]{1,100}$/u),
  resolved: z.boolean(),
});
export type ResolveThreadRequest = z.infer<typeof ResolveThreadRequestSchema>;

const FerretRef = z.strictObject({
  id: z.string().min(1).max(128),
  name: z.string().min(1).max(200),
  /** It stands in a checkout of this pull request's branch. */
  onBranch: z.boolean(),
  /** It is working now (not idle, not finished). */
  working: z.boolean(),
});
export type FerretRef = z.infer<typeof FerretRef>;

/** The most ferrets one answer lists: a project does not run more at once, and the picker is a short list. */
export const MAX_FERRET_CHOICES = 50;

/**
 * `GET …/ferrets`: where a quote can be sent. `preferred` is the one ferret working on the pull request's branch, named
 * only when there is exactly one: with none or many the person picks from `ferrets`.
 */
export const FerretChoicesAnswerSchema = z.strictObject({
  branch: z.string().max(255),
  preferred: z.string().min(1).max(128).optional(),
  ferrets: z.array(FerretRef).max(MAX_FERRET_CHOICES),
});
export type FerretChoicesAnswer = z.infer<typeof FerretChoicesAnswerSchema>;
