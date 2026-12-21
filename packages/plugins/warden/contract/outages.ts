import { defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';

/**
 * One internet outage: from the first offline connectivity test to the first online one (epoch ms); `since` is also its id.
 * History supplies the daily line and silence floor; pick-up marks prevent duplicate sends. Only connectivity proves online/offline.
 */
export const OutageSchema = z.strictObject({
  since: z.number().int().nonnegative(),
  until: z.number().int().nonnegative().optional(),
  /** Accepted pick-ups, committed after each send. Absent in older history. */
  pickedUp: z.array(z.string().min(1)).optional(),
  /** Last accepted pick-up: the wave gap survives a daemon restart. */
  pickupAt: z.number().int().nonnegative().optional(),
});
export type Outage = z.infer<typeof OutageSchema>;

/** `state/warden/outages.json`: the newest outages, oldest first. A damaged file reads as none. */
export const WARDEN_OUTAGES = defineState({
  name: 'outages',
  path: 'outages.json',
  store: 'json',
  format: 1,
  maxBytes: 64 * 1024,
  schema: z.strictObject({ format: z.literal(1), outages: z.array(OutageSchema) }),
  onDamaged: { narrower: 'reads as no outage: no history, and no silence floor' },
});

/**
 * The two providers' own API hosts EVERY connectivity test asks, both at once (the manifest's `network` list), never a
 * third service. Any reply from either is online. GAP: a runtime on another provider (GLM, DeepSeek, …) is judged by these
 * two, so its own provider being down alone is not seen.
 */
export const PROVIDER_HOSTS = ['api.anthropic.com', 'api.openai.com'] as const;
