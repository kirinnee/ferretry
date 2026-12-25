/**
 * The two small documents the copy before an update keeps, each a file of its own with its own `format` (a new fact is
 * never a new field in an old file):
 *
 *  - `state/kernel/last-build.json` — which build had this home last, and whether it ever served. Both 5.0 previews
 *    say `5.0.0`, so a build is told apart by its stamp (`BUILD_TIME`, the unix time of its commit), the same fact
 *    `GET /v1/health` already says.
 *  - `backups/<name>/copy.json` — what ONE copy holds: from which build to which, every file with its size, the rules
 *    that left things out and what they left out. A put-back reads it; it never reads "not in the copy" as "delete".
 */
import { z } from 'zod';
const WhySchema = z.enum(['private', 'outside-writer']);
const RuleSchema = z.strictObject({ place: z.string().min(1), why: WhySchema });

export const LAST_BUILD_PATH = 'state/kernel/last-build.json';
export const BACKUPS_FOLDER = 'backups';
export const COPY_LIST_NAME = 'copy.json';

/** A build as the copy tells it apart: version, commit stamp, and the digest of every form it stores. */
const BuildSchema = z.strictObject({
  version: z.string().min(1),
  /** The unix seconds of the commit (`BUILD_TIME`); `0` for a source run or a test that defined none. */
  buildTime: z.number().int().nonnegative(),
  /** {@link storedFormsDigest}: changes whenever a store's format or schema list does. */
  forms: z.string().min(1),
});
export type Build = z.infer<typeof BuildSchema>;

export const LastBuildSchema = z.strictObject({
  format: z.literal(1),
  build: BuildSchema,
  /** When this build first started on the home (ms since the epoch). */
  startedAt: z.number().int().nonnegative(),
  /** Set once this build SERVED (listened and answered): only then may an older copy be given up. */
  servedAt: z.number().int().nonnegative().optional(),
});
export type LastBuild = z.infer<typeof LastBuildSchema>;

export const CopyListSchema = z.strictObject({
  format: z.literal(1),
  /** The build that held the home when the copy was made; absent: the home had data but no record (a build before this piece). */
  from: BuildSchema.optional(),
  /** Whether `from` had ever served: a copy of a home a failed build had touched is not "last good". */
  fromServed: z.boolean(),
  to: BuildSchema,
  at: z.number().int().nonnegative(),
  /** Every file in the copy, home-relative, with its size. */
  files: z.array(z.strictObject({ path: z.string().min(1), size: z.number().int().nonnegative() })),
  /** The rules in force at the copy (the NEW build's list): a place a put-back leaves exactly as it is. */
  rules: z.array(RuleSchema),
  /** What the rules actually left out on this disk, top-most paths only. */
  skipped: z.array(
    z.strictObject({ path: z.string().min(1), why: z.enum(['private', 'outside-writer', 'not-a-file', 'unreadable']) }),
  ),
});
export type CopyList = z.infer<typeof CopyListSchema>;
