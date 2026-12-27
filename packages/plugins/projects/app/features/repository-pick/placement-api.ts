/**
 * "WHERE WILL IT LIE": the ONE question before the press, answered by the daemon (`git-accounts/contract/placement.ts` owns the
 * shape; Projects reads it by route key like the rest of Git accounts' routes). The page works out NO name or path itself: it sends the
 * ticked ids, and the answer holds the facts for ALL rows (folder names taken, ids in the project, repositories on this computer), one
 * row per ticked id (path, the name it will have, why not), the key and the account a later repository would use.
 *
 * A person's read: nothing is written, no token is in the answer.
 */
import { z } from 'zod';
import type { ProjectsClient } from '../../lib/client.ts';

const PLACEMENT_ROUTE = 'POST /v1/git-accounts/:id/repositories/placement';

const RowSchema = z.looseObject({
  id: z.number().int().positive(),
  path: z.string().optional(),
  folderName: z.string().optional(),
  renamed: z.boolean().optional(),
  nowCalled: z.string().optional(),
  why: z
    .enum(['in-project', 'on-computer', 'no-room', 'renamed', 'gone', 'too-many', 'project-is-repository'])
    .optional(),
  words: z.string().optional(),
});

const PlacementSchema = z.looseObject({
  base: z.string(),
  mode: z.enum(['straight-in', 'own-folder']),
  facts: z.looseObject({
    taken: z.array(z.string()),
    inProject: z.array(z.number().int().positive()),
    onComputer: z.array(z.looseObject({ owner: z.string(), name: z.string() })),
  }),
  rows: z.array(RowSchema),
  key: z.looseObject({ present: z.boolean(), linked: z.boolean() }),
  laterUses: z.string().optional(),
  freeKb: z.number().int().nonnegative().optional(),
});
export type Placed = z.infer<typeof PlacementSchema>;

/** Reads a placement the daemon sent (the answer of the question, or the new one inside a 409). Throws when it does not fit. */
export const parsePlaced = (value: unknown): Placed => PlacementSchema.parse(value);

/** Where the repositories go: a project's own folder, or (in the setup) the folder for new projects. */
export interface PlacementTarget {
  readonly project?: string;
  readonly folder?: string;
}

export const askPlacement = async (
  client: ProjectsClient,
  accountId: string,
  target: PlacementTarget,
  ids: readonly number[],
  /** How many more are ticked at OTHER accounts (more than 0 forces an own folder for each). */
  alsoTicked = 0,
): Promise<Placed> =>
  PlacementSchema.parse(
    await client.call(PLACEMENT_ROUTE, {
      params: { id: accountId },
      body: {
        ...(target.project === undefined ? {} : { project: target.project }),
        ...(target.folder === undefined ? {} : { folder: target.folder }),
        ids,
        ...(alsoTicked > 0 ? { alsoTicked } : {}),
      },
    }),
  );
