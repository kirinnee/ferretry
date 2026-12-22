import { defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';

/** Names and instants only; the hourly machine/device budget survives daemon restarts. */
export const OwnerRevealLedgerFile = defineState({
  name: 'owner-reveals',
  path: 'owner-reveals.json',
  store: 'json',
  format: 1,
  mode: 0o600,
  schema: z.strictObject({
    format: z.literal(1),
    reveals: z.array(z.strictObject({ device: z.string(), at: z.number() })).max(10),
  }),
});
