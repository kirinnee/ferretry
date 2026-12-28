/**
 * COMMENTS ON A DESIGN: something in a page that shall change. What the owner writes waits until they send all of it with one press (or say
 * Change it or Approve); the ferret that holds the task answers each one. Only the owner settles a comment.
 */
import { z } from 'zod';
import { BoardInstantSchema } from '../refs.ts';
import { DesignPageIdSchema, DesignShaSchema } from './design.ts';

/** The most comments one design can have: every look at them reads them all. */
export const MAX_DESIGN_COMMENTS = 500;
export const DESIGN_COMMENT_LIMITS = {
  words: 20_000,
  quote: 2_000,
  heading: 200,
  /** One comment with everything that was said to it: how often, and its size as it is stored. */
  says: 100,
  bytes: 256 * 1024,
  /** All comments of one design together. */
  allBytes: 4 * 1024 * 1024,
} as const;
const WordsSchema = z.string().trim().min(1).max(DESIGN_COMMENT_LIMITS.words);

export const DesignCommentSaySchema = z.strictObject({
  by: z.enum(['owner', 'ferret']),
  words: z.string().min(1).max(DESIGN_COMMENT_LIMITS.words),
  at: BoardInstantSchema,
  /** The owner's words wait until they are sent. */
  sent: z.boolean(),
  /** A ferret's answer: the newest version of the design then. */
  version: z.number().int().positive().optional(),
});
export type DesignCommentSay = z.infer<typeof DesignCommentSaySchema>;

/** Where a comment stands: the page as it was read, and the words as the reader saw them (never the Markdown). */
const PlaceShape = {
  page: DesignPageIdSchema,
  sha: DesignShaSchema,
  heading: z.string().min(1).max(DESIGN_COMMENT_LIMITS.heading).optional(),
  /** The marked words; none: the whole page. */
  quote: z.string().min(1).max(DESIGN_COMMENT_LIMITS.quote).optional(),
  /** Which of the places with these words, from 0 through the whole page. */
  nth: z.number().int().nonnegative().optional(),
};

/** `draft`: never sent. `open`: the last word is the owner's. `answered`: the ferret's. `settled`: done, or its page is gone. */
export const DESIGN_COMMENT_STATES = ['draft', 'open', 'answered', 'settled'] as const;
export const DesignCommentStateSchema = z.enum(DESIGN_COMMENT_STATES);
export const DesignCommentSchema = z.strictObject({
  number: z.number().int().positive(),
  ...PlaceShape,
  version: z.number().int().positive(),
  /** The first one is the comment. */
  says: z.array(DesignCommentSaySchema).min(1),
  state: DesignCommentStateSchema,
});
export type DesignComment = z.infer<typeof DesignCommentSchema>;

/** What is stored beside the number and the state. */
export const StoredDesignCommentSchema = DesignCommentSchema.omit({ number: true, state: true });

export const DesignCommentsAnswerSchema = z.strictObject({ comments: z.array(DesignCommentSchema) });
export const DesignCommentAnswerSchema = z.strictObject({
  comment: DesignCommentSchema.nullable(),
  /** Nothing was changed, and why: what waits unsent is not what the writer's window showed. `comment` is as it is now. */
  refused: z.string().optional(),
});
export interface DesignCommentWritten {
  readonly comment: DesignComment | null;
  readonly refused?: string;
}

export const DesignCommentRequestSchema = z
  .strictObject({ ...PlaceShape, words: WordsSchema })
  .refine(asked => asked.nth === undefined || asked.quote !== undefined, {
    message: 'nth says which of the marked words',
  });
export type DesignCommentRequest = z.infer<typeof DesignCommentRequestSchema>;
export const DesignCommentWordsRequestSchema = z.strictObject({ words: WordsSchema });

/**
 * The words that wait unsent AS THE WRITER'S WINDOW SHOWS THEM, letter for letter as they were read. A draft tells no other window of itself, and the
 * number of one that was never sent is used again: without this, a second window would wipe out words its reader never saw.
 */
export const DesignUnsentSchema = z.strictObject({
  words: DesignCommentSaySchema.shape.words,
  at: DesignCommentSaySchema.shape.at,
});
export type DesignUnsent = z.infer<typeof DesignUnsentSchema>;
/** `null`: the window shows nothing unsent on this comment. */
export const DesignCommentWriteRequestSchema = z.strictObject({
  words: WordsSchema,
  unsent: DesignUnsentSchema.nullable(),
});
export type DesignCommentWriteRequest = z.infer<typeof DesignCommentWriteRequestSchema>;
export const DesignCommentDropRequestSchema = z.strictObject({ unsent: DesignUnsentSchema });

export const DesignCommentsSentSchema = z.strictObject({
  sent: z.number().int().nonnegative(),
  /** One sentence when nobody could be told now. */
  next: z.string().optional(),
});
export type DesignCommentsSent = z.infer<typeof DesignCommentsSentSchema>;
