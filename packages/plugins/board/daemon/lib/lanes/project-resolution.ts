/**
 * WHICH BOARD A FERRET WORKS ON (`board-design.md` §2.2). The first rule that answers wins:
 *
 *   1. the PARENT's board, when the folder is inside that project, a worktree of it, or a temp/scratch folder;
 *   2. the registered project that owns the folder's git common directory (its own repository, a repository found inside it,
 *      every clone and work tree of one, or a repository from elsewhere);
 *   3. the registered project that holds the folder (its folder or a repository from elsewhere, the deepest wins);
 *   4. `unfiled`.
 *
 * Pure: every fact it needs (the registered projects, the folder's repository, the temp roots) is handed in,
 * so each branch is a plain input. A deleted project is never inherited — its id would name a board that
 * can no longer be opened.
 */
import { type ProjectInfo, projectHoldingFolder, projectOwningCommon } from '@ferretry/plugin-projects/contract';
import { type BoardProjectId, UNFILED_PROJECT_ID } from '../../../contract/index.ts';
import { projectRootFor } from './paths.ts';

type ProjectResolutionRule = 'parent' | 'repository' | 'path' | 'unfiled';

export interface ProjectResolution {
  readonly projectId: BoardProjectId;
  readonly via: ProjectResolutionRule;
}

export interface ProjectResolutionInput {
  readonly folder: string;
  /** The board the parent ferret works on, when this ferret has a parent whose board is known. */
  readonly parentProjectId?: BoardProjectId;
  readonly projects: readonly ProjectInfo[];
  /** The git common directory of `folder`, or `null` outside a repository. */
  readonly commonDirectory: string | null;
  /** Folders whose contents belong to nobody: the OS temp directory and the daemon's scratch roots. */
  readonly scratchRoots: readonly string[];
}

/** Whether `folder` is one of the roots or inside one. */
export const isUnderScratchRoot = (folder: string, scratchRoots: readonly string[]): boolean =>
  projectRootFor(folder, scratchRoots) !== undefined;

const inheritedProject = (input: ProjectResolutionInput): BoardProjectId | undefined => {
  const parent = input.parentProjectId;
  if (parent === undefined) return undefined;
  if (isUnderScratchRoot(input.folder, input.scratchRoots)) return parent;
  if (parent === UNFILED_PROJECT_ID) return undefined;
  const project = input.projects.find(candidate => candidate.id === parent);
  if (project === undefined) return undefined;
  const sameRepository = projectOwningCommon([project], input.commonDirectory) !== undefined;
  return sameRepository || projectHoldingFolder([project], input.folder) !== undefined ? parent : undefined;
};

export const resolveFerretProject = (input: ProjectResolutionInput): ProjectResolution => {
  const inherited = inheritedProject(input);
  if (inherited !== undefined) return { projectId: inherited, via: 'parent' };
  const repository = projectOwningCommon(input.projects, input.commonDirectory);
  if (repository !== undefined) return { projectId: repository.id, via: 'repository' };
  const byPath = projectHoldingFolder(input.projects, input.folder);
  if (byPath !== undefined) return { projectId: byPath.id, via: 'path' };
  return { projectId: UNFILED_PROJECT_ID, via: 'unfiled' };
};
