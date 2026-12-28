import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import { FerretIdSchema, FerretStateSchema } from './ids.ts';

/** The longest result `GET /v1/ferrets/:ferretId/result` hands back, in characters; a longer one is cut and says so. */
export const RESULT_READ_LIMIT = 65_536;

/** What `summary.md` holds when a ferret said done and gave no words: a reader takes it for none. */
export const DONE_WITHOUT_WORDS = 'Task completed; inspect chat and repository diff.\n';

/**
 * What a finished ferret reported with `signal done`: the words it wrote, masked, bounded to {@link RESULT_READ_LIMIT}.
 * `finished` is a ferret stopped on its own `signal done` (a revived one that works again, or one the owner stopped, reports nothing, whatever it once wrote).
 * `summary` is absent when it finished with no words of its own, or has not finished. `cut` says the words were cut.
 */
export const FerretResultReadSchema = z.strictObject({
  id: FerretIdSchema,
  state: FerretStateSchema,
  finished: z.boolean(),
  finishedAt: InstantSchema.optional(),
  summary: z.string().optional(),
  cut: z.boolean().optional(),
});
export type FerretResultRead = z.infer<typeof FerretResultReadSchema>;
