import { defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';

/**
 * One internet outage: from the first offline connectivity test to the first online one (epoch ms); `since` is also its id.
 * Network history supplies the daily line; pickup keeps its own copies and marks. Only the connectivity verdict decides recovery.
 */
export const OutageSchema = z.strictObject({
  since: z.number().int().nonnegative(),
  until: z.number().int().nonnegative().optional(),
  /** Accepted pick-ups, committed after each send. Absent in older history. */
  pickedUp: z.array(z.string().min(1)).optional(),
  /** Last accepted pick-up: the wave gap survives a daemon restart. */
  pickupAt: z.number().int().nonnegative().optional(),
  /** Reserved BEFORE attempting a wave, including a refused or unconfirmed send. */
  waveAt: z.number().int().nonnegative().optional(),
  /** Turn identity spans overlapping outages and daemon restarts; retries reuse its mailbox id. */
  pickups: z
    .array(
      z.strictObject({
        ferret: z.string().min(1),
        launch: z.string().min(1),
        endedAt: z.number().int().nonnegative(),
        sendId: z.string().min(1),
        attemptedAt: z.number().int().nonnegative(),
        accepted: z.literal(true).optional(),
      }),
    )
    .optional(),
});
export type Outage = z.infer<typeof OutageSchema>;

const OutageFileSchema = z.strictObject({ format: z.literal(1), outages: z.array(OutageSchema) });

/** `state/warden/outages.json`: the newest outages, oldest first. A damaged file reads as none. */
export const WARDEN_OUTAGES = defineState({
  name: 'outages',
  path: 'outages.json',
  store: 'json',
  format: 1,
  maxBytes: 64 * 1024,
  schema: OutageFileSchema,
  onDamaged: { narrower: 'reads as no outage history' },
});

/** Closed verdict cuts copied by pickup, with its own durable reservations and receipts; never network history. */
export const WARDEN_PICKUPS = defineState({
  name: 'pickups',
  path: 'pickups.json',
  store: 'json',
  format: 1,
  maxBytes: 64 * 1024,
  schema: OutageFileSchema,
});

/**
 * The two providers' own API hosts EVERY connectivity test asks, both at once (the manifest's `network` list), never a
 * third service. Any reply from either is online. GAP: a runtime on another provider (GLM, DeepSeek, …) is judged by these
 * two, so its own provider being down alone is not seen.
 */
export const PROVIDER_HOSTS = ['api.anthropic.com', 'api.openai.com'] as const;
