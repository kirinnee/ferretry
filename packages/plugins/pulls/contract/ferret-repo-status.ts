/** One repository as a ferret is told about it: numbers and our own words, no stranger's text. */
import { z } from 'zod';
import { CI_STATES, RepoRefSchema } from './wire.ts';

/** The most PR numbers named as failing; the count says how many there are. */
export const MAX_FAILING_NAMED = 10;
export const FerretFolderSchema = z.string().min(1).max(4096);

export const FerretRepoStatusSchema = z.strictObject({
  repo: RepoRefSchema,
  /** Where it stands: relative to the project's folder (`.` is the folder itself), absolute for one attached from elsewhere. */
  folder: FerretFolderSchema.optional(),
  /** Its default branch, when that was read. */
  branch: z.string().min(1).max(255).optional(),
  /** The commit `word` is about: the default branch's newest one, or the older one it counts back to. */
  sha: z
    .string()
    .regex(/^[0-9a-f]{7,64}$/u)
    .optional(),
  ci: z.enum([...CI_STATES, 'not-read']),
  /** The word for it, the same as on every screen ("CI passes"). */
  word: z.string().min(1).max(80),
  /** Its open PRs; absent when Ferretry never looked, which is not "none". */
  pulls: z
    .strictObject({
      open: z.number().int().nonnegative(),
      /** There are more than `open` says. */
      more: z.boolean().optional(),
      failing: z.number().int().nonnegative(),
      /** The numbers of those whose CI fails, the first ten. */
      numbers: z.array(z.number().int().positive()).max(MAX_FAILING_NAMED),
    })
    .optional(),
  /** When Ferretry last looked at the default branch; absent when it never did. */
  lookedAt: z.iso.datetime().optional(),
  /** The latest look did not answer: all of this is from then. */
  notReadSince: z.iso.datetime().optional(),
  /** No connected account reads this repository, so nothing about it is known. */
  needsAccount: z.boolean().optional(),
});
export type FerretRepoStatus = z.infer<typeof FerretRepoStatusSchema>;
