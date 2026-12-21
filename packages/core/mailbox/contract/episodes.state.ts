import { defineState } from '@ferretry/kernel/contract';
import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';

/** One claimed episode: the one ferret and send it was committed to, and when. */
const EpisodeClaimSchema = z.strictObject({
  ferret: z.string().min(1),
  sendId: z.string().min(1),
  at: InstantSchema,
});

/** Keyed by the SHA-256 of the episode the Warden named: the words of an episode are never stored. */
const EpisodesDocumentSchema = z.strictObject({
  claims: z.record(z.string().regex(/^[0-9a-f]{64}$/u), EpisodeClaimSchema),
});
export type EpisodesDocument = z.infer<typeof EpisodesDocumentSchema>;

/**
 * The Warden's episodes the Mailbox has committed a message for (`state/mailbox/episodes.json`, `0600`): ONE message per
 * episode, to ONE ferret, whoever it is sent to later. A claim is written before anything of the send is, so a crash can lose
 * a notice and never doubles one. A damaged file refuses every episode send (silence), never the rest of the Mailbox.
 */
export const EpisodesFile = defineState({
  name: 'episodes',
  path: 'episodes.json',
  store: 'json',
  format: 1,
  schema: EpisodesDocumentSchema,
  mode: 0o600,
  // MAX_EPISODE_CLAIMS claims of about 150 bytes each: the cap keeps the document under this.
  maxBytes: 2 * 1024 * 1024,
  onDamaged: { narrower: 'a damaged episodes file refuses every Warden episode send; nothing else reads it' },
});
