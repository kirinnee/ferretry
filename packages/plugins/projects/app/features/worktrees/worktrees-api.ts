/**
 * The app's half of "a project's branches and worktrees": it asks Ferrets' own repository worktree list (Ferrets owns what
 * Git says; Projects only names which repositories to ask about) and, for a checkout Ferretry does not track, sends the
 * existing in-place adoption. Both answers are parsed with Ferrets' contract; nothing here guesses a default.
 */
import {
  AdoptWorktreeRequestSchema,
  type RepoWorktreeListResponse,
  RepoWorktreeListResponseSchema,
  WorktreeListResponseSchema,
  MoveProjectWorktreeRequestSchema,
  MovedProjectWorktreeSchema,
  type WorktreeMoveOffer,
} from '@ferretry/core-ferrets/contract';
import type { ProjectInfo } from '../../../contract/index.ts';
import type { ProjectsClient } from '../../lib/client.ts';
import { type FewAtOnce, fewAtOnce } from '../../lib/few-at-once.ts';
import { baseName, normalizeProjectPath } from '../../lib/folders.ts';

const LIST_ROUTE = 'GET /v1/worktrees/repo';
const ADOPT_ROUTE = 'POST /v1/worktrees/adopt';

/** One repository to ask about: what to call it, where its checkout stands and its git common directory. */
export interface WorktreeSource {
  readonly name: string;
  readonly folder: string;
  readonly commonDir: string;
  /**
   * Set for the project's OWN repository: it is asked about by the project's id, and the daemon answers from the directory
   * registration recorded (it takes no path for it, and refuses one it does not know). The repositories found inside the
   * folder have no id of their own and are asked about by their `.git` folder.
   */
  readonly project?: string;
}

/**
 * Which repositories to ask Ferrets about, and for each its git COMMON directory (the one fact Ferrets' list is keyed by).
 *
 * The project's own repository comes from the common directory registration recorded (`git rev-parse
 * --path-format=absolute --git-common-dir`), never from the optional saved `repos` list: a project folder that is a main
 * checkout OR a linked one names the right directory either way, and one whose scan has not kept anything still has it.
 * Repositories found INSIDE the folder (`repos`, never the folder itself) can only be asked about by their own `.git`
 * folder; one that is a linked checkout (its marker is a file) is refused by Ferrets, and the page folds it into the
 * repository that lists it (see `project-worktrees.tsx`). Two sources never share a common directory.
 */
export const worktreeSources = (project: ProjectInfo): readonly WorktreeSource[] => {
  const root = normalizeProjectPath(project.path);
  const sources: WorktreeSource[] = [];
  const add = (source: WorktreeSource): void => {
    if (!sources.some(known => known.commonDir === source.commonDir)) sources.push(source);
  };
  const repos = project.repos ?? [];
  if (project.git !== undefined)
    add({ name: baseName(root), folder: root, commonDir: project.git.commonDirectory, project: project.id });
  for (const repo of repos) {
    if (repo.path === '.') {
      // The folder itself: its recorded common directory already stands above; only a record that has none falls back.
      if (project.git === undefined) add({ name: baseName(root), folder: root, commonDir: `${root}/.git` });
      continue;
    }
    const folder = `${root}/${repo.path}`;
    add({ name: repo.path, folder, commonDir: `${folder}/.git` });
  }
  return sources;
};

/**
 * Worktree lists are read ten at a time per daemon (the computer runs sixteen requests at once, and the app gives one kind of read ten
 * of them): a project of a hundred repositories never fills the line, so a Send, the ferret list or a file read has places left. No more
 * than the app's own ten, so a read still waits HERE, where leaving the page takes it out of the line.
 */
const WORKTREE_READS_AT_ONCE = 10;
const READERS = new WeakMap<ProjectsClient, FewAtOnce>();
const readerOf = (client: ProjectsClient): FewAtOnce => {
  const known = READERS.get(client);
  if (known !== undefined) return known;
  const made = fewAtOnce(WORKTREE_READS_AT_ONCE);
  READERS.set(client, made);
  return made;
};

export const readRepoWorktrees = async (
  client: ProjectsClient,
  source: WorktreeSource,
  project?: string,
  full = false,
  /** Ends when nobody looks any more: a read that still waits its turn is never sent. One already sent is let finish (the computer runs it anyway). */
  signal?: AbortSignal,
): Promise<RepoWorktreeListResponse> =>
  RepoWorktreeListResponseSchema.parse(
    await readerOf(client)(
      () =>
        client.call(LIST_ROUTE, {
          query: {
            ...(source.project === undefined
              ? { commonDir: source.commonDir, ...(project === undefined ? {} : { moveProject: project }) }
              : { project: source.project }),
            ...(full ? { full: '1' } : {}),
          },
          ...(full ? { quiet: false } : {}),
        }),
      signal,
    ),
  );

/** The checkouts Ferrets manages and still holds, each with the repository it was cut from: what joins a ferret's checkout to its project. */
export const readManagedCheckouts = async (
  client: ProjectsClient,
): Promise<readonly { readonly path: string; readonly commonDirectory: string }[]> =>
  WorktreeListResponseSchema.parse(await client.call('GET /v1/worktrees')).worktrees.filter(
    row => row.removedAt === undefined,
  );

/** Takes the checkout over where it stands: Ferrets never moves it. */
export const adoptWorktree = async (client: ProjectsClient, path: string): Promise<void> => {
  await client.call(ADOPT_ROUTE, { body: AdoptWorktreeRequestSchema.parse({ path }) });
};

export const moveWorktree = async (
  client: ProjectsClient,
  project: string,
  offer: WorktreeMoveOffer,
): Promise<void> => {
  MovedProjectWorktreeSchema.parse(
    await client.call('POST /v1/worktrees/move', {
      body: MoveProjectWorktreeRequestSchema.parse({
        project,
        worktreeId: offer.worktreeId,
        reviewedIdentity: offer.reviewedIdentity,
      }),
    }),
  );
};
