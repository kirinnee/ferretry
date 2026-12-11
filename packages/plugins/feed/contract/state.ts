import { defineState } from '@ferretry/kernel/contract';
import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import { SignedFeedSchema } from './feed.ts';

/**
 * The last GOOD feed, exactly as it was signed, so a restart starts from it and the signature is checked again on
 * every load: nothing read back from disk is trusted by being on disk.
 */
export const HeldFeedSchema = z.strictObject({ envelope: SignedFeedSchema, readAt: InstantSchema });
export type HeldFeed = z.infer<typeof HeldFeedSchema>;

export const FEED_HELD = defineState({
  name: 'held',
  path: 'feed/held.json',
  store: 'json',
  format: 1,
  schema: HeldFeedSchema,
  maxBytes: 4 * 1024 * 1024,
  // Only a kept copy of a public, signed file: a damaged one reads as nothing held and the next read replaces it, so a
  // broken file never takes the whole plugin (and the picker it feeds) down with it.
  onDamaged: { narrower: 'a damaged kept feed reads as no feed held; the next signed read replaces it' },
});
