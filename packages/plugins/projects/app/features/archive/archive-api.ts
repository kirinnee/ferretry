/**
 * The app's half of archiving a project (Projects design, "Archived"): the two routes that hide a project and bring it back,
 * what a deleted id answers ("gone"), and the offer to clean worktrees whose pull requests merged before archiving.
 *
 * The cleanup is Tidy's own act: Tidy lists a project's worktrees with a verdict for each and removes exactly the rows a person
 * reviewed. This file only reads the rows Tidy says may go and sends them back to it; Projects imports nothing of Tidy, so the
 * two answers are read here for just the fields used, and a machine without Tidy simply has no cleanup to offer.
 */
import { ReviewedWorktreeIdentitySchema } from '@ferretry/core-ferrets/contract';
import { z } from 'zod';
import {
  GONE_CODE,
  type ProjectInfo,
  ProjectInfoSchema,
  projectHoldingFolder,
  TombstoneRefSchema,
  TOMBSTONE_MATCH_CODE,
} from '../../../contract/index.ts';
import type { ProjectsClient } from '../../lib/client.ts';
import { activeProjectFerrets, readFerrets } from '../../lib/ferrets.ts';
import { fetchProjects, FOLDER_ROUTE } from '../../lib/projects-api.ts';

const ARCHIVE_ROUTE = 'POST /v1/projects/:id/archive';
const UNARCHIVE_ROUTE = 'POST /v1/projects/:id/unarchive';
const TIDY_LIST_ROUTE = 'GET /v1/tidy/worktrees/:project';
const TIDY_CLEAN_ROUTE = 'POST /v1/tidy/worktrees/:project/clean-merged';

/** Archives one project and answers the record the daemon now holds. Nothing is deleted. */
export const archiveProject = async (client: ProjectsClient, id: string): Promise<ProjectInfo> =>
  ProjectInfoSchema.parse(await client.call(ARCHIVE_ROUTE, { params: { id } }));

/** Takes one project out of the archive and answers the record. */
export const unarchiveProject = async (client: ProjectsClient, id: string): Promise<ProjectInfo> =>
  ProjectInfoSchema.parse(await client.call(UNARCHIVE_ROUTE, { params: { id } }));

/** Whether a failed call was the daemon saying a project is gone (410), not merely missing. */
const isGoneRefusal = (cause: unknown): boolean => {
  if (typeof cause !== 'object' || cause === null) return false;
  const { status, code } = cause as { status?: unknown; code?: unknown };
  return status === 410 || code === GONE_CODE;
};

/** Asks the daemon about an id the list does not hold: `true` is "deleted, never coming back under this id"; any other answer is `false`. */
export const readIsGone = async (client: ProjectsClient, id: string): Promise<boolean> =>
  await client.call(FOLDER_ROUTE, { params: { id } }).then(() => false, isGoneRefusal);

/** The deleted project a refused registration names, or `undefined` when the refusal was anything else. */
export const tombstoneOf = (cause: unknown) => {
  if (typeof cause !== 'object' || cause === null) return undefined;
  const { code, body } = cause as { code?: unknown; body?: unknown };
  if (code !== TOMBSTONE_MATCH_CODE || typeof body !== 'object' || body === null) return undefined;
  const parsed = TombstoneRefSchema.safeParse((body as { tombstone?: unknown }).tombstone);
  return parsed.success ? parsed.data : undefined;
};

const TidyRowsSchema = z.object({
  rows: z.array(
    z.object({
      worktree: z.object({ path: z.string().min(1) }),
      verdict: z.object({ removable: z.boolean(), reviewedIdentity: ReviewedWorktreeIdentitySchema.optional() }),
    }),
  ),
});

/** One worktree Tidy says may go, with the identity it was shown under (what it must be removed under). */
export interface CleanableWorktree {
  readonly path: string;
  readonly identity: z.infer<typeof ReviewedWorktreeIdentitySchema>;
}

/**
 * The worktrees Tidy would remove (their pull requests merged and nothing is lost), or none when Tidy is not on this machine
 * or cannot say. A failed read is the same as nothing to offer: archiving never waits on it.
 */
export const readCleanable = async (client: ProjectsClient, project: string): Promise<readonly CleanableWorktree[]> => {
  try {
    const read = TidyRowsSchema.parse(await client.call(TIDY_LIST_ROUTE, { params: { project } }));
    return read.rows.flatMap(row =>
      row.verdict.removable && row.verdict.reviewedIdentity !== undefined
        ? [{ path: row.worktree.path, identity: row.verdict.reviewedIdentity }]
        : [],
    );
  } catch {
    return [];
  }
};

/**
 * How many ferrets are still running in this project's home, attached repos or named worktrees, using the start admission's membership.
 * A daemon that cannot list ferrets or projects
 * answers none: the warning is only a courtesy, so archiving never waits on it.
 */
export const readRunning = async (client: ProjectsClient, projectId: string): Promise<number> =>
  await Promise.all([readFerrets(client), fetchProjects(client)]).then(
    ([ferrets, projects]) =>
      activeProjectFerrets(ferrets).filter(
        ferret => ferret.folder !== undefined && projectHoldingFolder(projects, ferret.folder)?.id === projectId,
      ).length,
    () => 0,
  );

/** Sends exactly the reviewed rows back to Tidy, which removes them one by one and says which it skipped. */
export const cleanWorktrees = async (
  client: ProjectsClient,
  project: string,
  rows: readonly CleanableWorktree[],
): Promise<{ readonly removed: number; readonly skipped: number }> => {
  if (rows.length === 0) return { removed: 0, skipped: 0 };
  const answer = z.object({ removed: z.array(z.unknown()), skipped: z.array(z.unknown()) }).parse(
    await client.call(TIDY_CLEAN_ROUTE, {
      params: { project },
      body: { worktrees: rows.map(row => ({ path: row.path, identity: row.identity })) },
    }),
  );
  return { removed: answer.removed.length, skipped: answer.skipped.length };
};
