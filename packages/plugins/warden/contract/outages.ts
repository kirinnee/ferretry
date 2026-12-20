import { defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';

/**
 * One internet outage: from the first offline connectivity test to the first online one (epoch ms); `since` is also its id.
 * `pickedUp` names every ferret whose one "continue" for this outage is settled (sent, or no longer owed), so a daemon
 * restart in the middle never sends a second (the send id is stable too: Mailbox keeps one message per id).
 */
export const OutageSchema = z.strictObject({
  since: z.number().int().nonnegative(),
  until: z.number().int().nonnegative().optional(),
  pickedUp: z.array(z.string().min(1)),
});
export type Outage = z.infer<typeof OutageSchema>;

/** `state/warden/outages.json`: the newest outages, oldest first. A damaged file reads as none (nothing is held, nothing is picked up). */
export const WARDEN_OUTAGES = defineState({
  name: 'outages',
  path: 'outages.json',
  store: 'json',
  format: 1,
  maxBytes: 64 * 1024,
  schema: z.strictObject({ format: z.literal(1), outages: z.array(OutageSchema) }),
  onDamaged: { narrower: 'reads as no outage: Warden acts as it did before the outage rule, and no pick-up is sent' },
});

/**
 * The two providers' own API hosts EVERY connectivity test asks, both at once (the manifest's `network` list), never a
 * third service. Any reply from either is online. GAP: a runtime on another provider (GLM, DeepSeek, …) is judged by these
 * two, so its own provider being down alone is not seen.
 */
export const PROVIDER_HOSTS = ['api.anthropic.com', 'api.openai.com'] as const;
