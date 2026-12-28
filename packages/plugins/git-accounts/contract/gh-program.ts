/**
 * THE `gh` FERRETRY RUNS, as the app draws it under a linked account: the computer's own, or the one Ferretry brings. Nothing is started to
 * find out.
 */
import { z } from 'zod';

/** Where GitHub's release page sends a download: its one redirect may land on these and nowhere else. */
export const GH_FILE_HOSTS = ['release-assets.githubusercontent.com', 'objects.githubusercontent.com'] as const;

export const GhProgramSchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('here') }),
  /** Not there, and nothing asked for it yet: no project is linked. */
  z.strictObject({ state: z.literal('none') }),
  z.strictObject({
    state: z.literal('getting'),
    receivedMb: z.number().int().nonnegative(),
    totalMb: z.number().int().positive(),
  }),
  /** It did not work; Ferretry tries again by itself. */
  z.strictObject({ state: z.literal('failed'), reason: z.string().min(1).max(500) }),
  z.strictObject({ state: z.literal('unknown') }),
]);
export type GhProgram = z.infer<typeof GhProgramSchema>;
