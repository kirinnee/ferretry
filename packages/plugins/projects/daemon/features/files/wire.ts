import { SessionFileIndexEntrySchema } from '@ferretry/core-ferrets/contract';
import type { BusApi } from '@ferretry/kernel/contract/bus';
import { z } from 'zod';
import { MAX_PROJECT_FILE_MATCHES, ProjectIndexSummarySchema } from '../../../contract/index.ts';

/** The one question the daemon asks the list program (`fyd work`): the name of its method on the bus. */
export const LISTS_METHOD = 'projects.files';

/**
 * The most names one answer carries: a full page, one more, which says that there are more, and some to spare, so that a few
 * names the daemon refuses do not make a full page look like all there is.
 */
export const MAX_NAMES_SENT = MAX_PROJECT_FILE_MATCHES + 50;

/** The most bytes of names in one answer: well below what the bus takes in one frame, however long the names are. */
export const MAX_NAME_BYTES = 256 * 1024;

/** The most forgotten lists one question names; more are told with the next one. */
export const MAX_FORGOTTEN = 64;

/** What is asked. `key` stands for one registered place of one project; `changes` counts what is known to have changed in it. */
export const ListsAskSchema = z.strictObject({
  act: z.enum(['read', 'status', 'rescan']),
  key: z.string().min(1).max(256),
  path: z.string().startsWith('/').max(4096),
  changes: z.number().int().min(0),
  forget: z.array(z.string().min(1).max(256)).max(MAX_FORGOTTEN),
  query: z.string().min(1).max(1024).optional(),
  showHidden: z.boolean(),
});
export type ListsAsk = z.infer<typeof ListsAskSchema>;

/** A path below the project and nothing else: the rule every listed name passes (relative, no empty part, no `.` or `..`). */
const ListedPathSchema = z
  .string()
  .refine(path => SessionFileIndexEntrySchema.safeParse({ path, name: path.split('/').at(-1) ?? '' }).success);

/** The names of one page. Their number is judged before one of them is read. */
const PageSchema = z
  .custom<unknown[]>(paths => Array.isArray(paths) && paths.length <= MAX_NAMES_SENT)
  .pipe(z.array(ListedPathSchema));

/**
 * What is answered. The daemon reads it as a stranger's word: this fixed shape, bounded in length and number, or nothing. It
 * carries names only; whether one may be shown is decided by the daemon after this (`look.ts`).
 */
export const ListsAnswerSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('held'),
    rebuilding: z.boolean(),
    /** Absent while the first build has not finished. */
    summary: ProjectIndexSummarySchema.refine(
      summary =>
        [...summary.biggestFolders.map(row => row.folder), ...summary.nestedWorktrees].every(
          folder => ListedPathSchema.safeParse(folder).success,
        ),
      'a folder is named by a path below the project',
    ).optional(),
    paths: PageSchema,
    /** How many files there are to list; of a SEARCH the daemon never says this number. */
    total: z.number().int().min(0),
  }),
  z.strictObject({ kind: z.literal('refused'), reason: z.enum(['private', 'unavailable']) }),
  z.strictObject({ kind: z.literal('busy') }),
]);
export type ListsAnswer = z.infer<typeof ListsAnswerSchema>;

export interface ListsApi extends BusApi {
  readonly methods: {
    readonly [LISTS_METHOD]: { readonly request: ListsAsk; readonly response: ListsAnswer; readonly effect: 'none' };
  };
}
