/**
 * CLOSING A TOPIC: the owner's `POST /v1/topics/:id/close` (with the reason, if they give one) and `POST /v1/topics/:id/open` (no body).
 * Strict, since it is written. Only the owner closes or opens a topic; the daemon refuses anyone else with the sentence.
 */
import { z } from 'zod';

/** The longest reason a close carries: one short line the ferret is told. */
export const TOPIC_CLOSE_WHY_LIMIT = 400;

export const TopicCloseSchema = z.strictObject({ why: z.string().max(TOPIC_CLOSE_WHY_LIMIT).optional() });
export type TopicClose = z.infer<typeof TopicCloseSchema>;
