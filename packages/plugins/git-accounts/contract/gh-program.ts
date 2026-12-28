/**
 * WHETHER THIS COMPUTER HAS THE `gh` FERRETRY RUNS, as the app draws it: beside the account a project is linked to, and in the one agenda
 * item that asks for it. The same look a run makes; nothing is started.
 */
import { z } from 'zod';

/** The raise key of the one item for this computer ("Install gh on …?"). */
export const NO_GH_KEY = 'git-accounts.no-gh';

export const GhProgramSchema = z.strictObject({
  state: z.enum(['here', 'missing', 'unknown']),
  /** With `missing`: the folder of a `gh` that is there and that Ferretry does not use. */
  elsewhere: z.string().min(1).max(4096).optional(),
});
export type GhProgram = z.infer<typeof GhProgramSchema>;
