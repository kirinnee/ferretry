/** Feed's wire: what `GET /v1/feed`, `POST /v1/feed/refresh` and the port answer. */
import { InstantSchema, NonNegativeIntegerSchema } from '@ferretry/std';
import { z } from 'zod';
import { ModelIdSchema, ProviderKeySchema } from './feed.ts';

/**
 * How one read ended. `unchanged` and `updated` are good; `refused` and `unreachable` kept the list the machine already held;
 * `not-set-up` means this build carries no feed key, so nothing was asked and the curated lists stand.
 */
export const FEED_OUTCOMES = ['updated', 'unchanged', 'refused', 'unreachable', 'not-set-up'] as const;

export const FeedReadSchema = z.strictObject({
  at: InstantSchema,
  outcome: z.enum(FEED_OUTCOMES),
  /** One plain sentence: what was read, or why it was refused and what was kept. */
  sentence: z.string().min(1),
});
export type FeedRead = z.infer<typeof FeedReadSchema>;

export const FeedStatusSchema = z.strictObject({
  /** `none`: nothing verified is held. `stale`: held, but past its expiry. */
  state: z.enum(['none', 'fresh', 'stale']),
  sequence: z.number().int().positive().optional(),
  issuedAt: InstantSchema.optional(),
  expires: InstantSchema.optional(),
  /** When this machine last took or confirmed the held feed (a read that found it unchanged counts). */
  readAt: InstantSchema.optional(),
  /** Model ids held, across every provider. */
  modelCount: NonNegativeIntegerSchema,
  /** The latest read of this process; absent before the first one ends. */
  last: FeedReadSchema.optional(),
  /** The one line a person reads. */
  sentence: z.string().min(1),
});
export type FeedStatus = z.infer<typeof FeedStatusSchema>;

/** `GET /v1/feed` and `POST /v1/feed/refresh`: the status, and the model ids held by provider. */
export const FeedViewSchema = z.strictObject({
  status: FeedStatusSchema,
  models: z.record(ProviderKeySchema, z.array(ModelIdSchema)),
});
export type FeedView = z.infer<typeof FeedViewSchema>;
