import { InstantSchema } from '@ferretry/std';
import { defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';

/**
 * A `signal done` the ferret said about ITSELF, kept until its turn is over: `state/ferrets/<ferret>/done-said.json`. Its own
 * small file, never a field of `waiting.json`: a build that does not know the file leaves the ferret alive with everything
 * else it holds, one that met an unknown field there would lose the ferret's wait. Gone once the ferret is stopped on it, or
 * once it no longer counts (`daemon/lib/done-said/service.ts`). A damaged file reads as no done: the ferret lives on.
 */
export const DoneSaidSchema = z.strictObject({
  /** `FerretRecord.launchCount` when it was said (0 when the record has none): it counts for that launch alone. */
  launch: z.number().int().nonnegative(),
  /** When it was said last (the daemon's clock): the owner's words after this take it back. */
  at: InstantSchema,
  /** When the first of an unbroken row of dones was said: the last limit is counted from here. */
  since: InstantSchema,
  /** The ferret's own words, as it said them last. */
  message: z.string().optional(),
});
export type DoneSaid = z.infer<typeof DoneSaidSchema>;

export const DoneSaidFiles = defineState({
  name: 'done-said',
  path: '*/done-said.json',
  store: 'json',
  format: 1,
  schema: DoneSaidSchema,
  mode: 0o600,
  onDamaged: { narrower: 'a damaged done-said.json reads as no done said, so the ferret is not stopped on it' },
});
