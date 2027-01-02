import { InstantSchema } from '@ferretry/std';
import { defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';

/**
 * HOW LARGE CLAUDE CODE'S OWN PART OF A START IS, kept per version, so that an update which makes every start larger is noticed
 * (docs/launch-settings.md, "The light start"). Counts and names of versions only: never a text, a path or a ferret's name.
 */
const GroupSchema = z.strictObject({
  /** The starts that can be compared with each other: same runtime, same model, same servers, skills and instructions (a digest). */
  key: z.string().max(64),
  starts: z.number().int().positive(),
  /** The smallest start seen. What a person wrote only ever adds to a start, so the smallest is nearest to Claude's own part. */
  least: z.number().int().nonnegative(),
});
const VersionSchema = z.strictObject({ version: z.string().min(1).max(64), groups: z.array(GroupSchema).max(64) });

export const StartSizeFileSchema = z.strictObject({
  /** The build of Ferretry that counted. Another build may start a ferret with more or less of its own, so it counts anew. */
  build: z.number().int().nonnegative(),
  /** The version installed now, and since when this daemon knows it: an earlier launch may have run another. */
  now: VersionSchema.extend({ since: InstantSchema }),
  /** The version before it, as it was counted last. */
  before: VersionSchema.optional(),
  /** The ferrets of `now` that are counted already, newest last. */
  counted: z.array(z.string().max(128)).max(200),
  /** The person was told about `now`. */
  told: z.boolean(),
});
export type StartSizeFile = z.infer<typeof StartSizeFileSchema>;

export const START_SIZE_STATE = defineState({
  name: 'start-size',
  path: 'start-size.json',
  store: 'json',
  format: 1,
  // The lists above hold about 30 KB at their fullest.
  maxBytes: 128 * 1024,
  schema: StartSizeFileSchema,
  onDamaged: { narrower: 'reads as nothing counted yet, so the next Claude Code update may go by without a notice' },
});
