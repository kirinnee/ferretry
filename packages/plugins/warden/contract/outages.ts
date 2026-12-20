import { defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';

/**
 * One internet outage: from the first failed connectivity test to the first good one (epoch ms). `pickedUp` names every
 * ferret that already got its one "continue" for this outage, so a daemon restart in the middle never sends a second.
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
 * The providers' own API hosts a connectivity test may ask (the manifest's `network` list): the host the failed ferret's
 * harness talks to, never a third service. GAP: a runtime on another provider (GLM, DeepSeek, …) is tested against its
 * harness's host until Runtimes publishes the provider host of a runtime.
 */
export const PROVIDER_HOSTS = ['api.anthropic.com', 'api.openai.com'] as const;
