/**
 * JOINING TOPICS (the owner, 2026-12-29: "allow them to ... merge topics"): `POST /v1/topics/:id/merge` joins the topics named in the body
 * INTO the topic `:id`, and `POST /v1/topics/:id/unmerge` takes a join of `:id` back. Strict, since it is written.
 * Who may: the owner, or the lead of both (the daemon decides; a ferret always says why).
 */
import { z } from 'zod';
import { AskIdSchema } from './ids.ts';

/** The most topics one call joins. */
export const TOPIC_JOIN_LIMIT = 20;
/** The longest reason a join carries (the same line a close carries). */
export const TOPIC_JOIN_WHY_LIMIT = 400;

export const TopicJoinSchema = z.strictObject({
  from: z.array(AskIdSchema).min(1).max(TOPIC_JOIN_LIMIT),
  why: z.string().max(TOPIC_JOIN_WHY_LIMIT).optional(),
});
export type TopicJoin = z.infer<typeof TopicJoinSchema>;

/** What a join answers: where everything stands now, and what is still open (a join never closes a question). */
export const TopicJoinResultSchema = z.object({
  /** The topic everything went to: the END of the chain when the one named was itself joined into another. */
  into: AskIdSchema,
  /** The topics joined by this call. */
  joined: z.array(AskIdSchema),
  /** The topics of the call that were joined already (nothing was done for them). */
  already: z.array(AskIdSchema),
  /** How many items now stand on `into` that stood on the joined topics. */
  items: z.number().int(),
  /** How many of those items still wait for an answer (they stay open). */
  open: z.number().int(),
  /** How many tabs `into` gained. */
  tabs: z.number().int(),
  /** What `into` says about going on by itself after the join. */
  word: z.enum(['own', 'ask']).optional(),
  /** Sentences the caller should read: what did not move whole, what was narrowed. */
  notes: z.array(z.string()),
  /** Undo is there until this instant. */
  undoUntil: z.string(),
});
export type TopicJoinResult = z.infer<typeof TopicJoinResultSchema>;

/** What taking a join back answers. */
export const TopicUnjoinResultSchema = z.object({
  undone: z.boolean(),
  /** The topic that is open on its own again. */
  topic: AskIdSchema,
  /** The items that went back with it. */
  items: z.number().int(),
  notes: z.array(z.string()),
});
export type TopicUnjoinResult = z.infer<typeof TopicUnjoinResultSchema>;
