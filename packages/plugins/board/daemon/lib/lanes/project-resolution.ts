/**
 * WHICH BOARD A FERRET WORKS ON (`board-design.md` §2.2). The first rule that answers wins:
 *
 *   1. the PARENT's board, when the folder is inside that project, a worktree of it, or a temp/scratch folder. A folder in a
 *      repository is the parent's only when the ONE resolver (below) also names the parent's project: a work tree made by hand
 *      under the parent's broad folder, of a repository another project owns, files under that project;
 *   2. the registered project the ONE resolver names (`projectOwningFolder`, the order Pulls and Tools run): the project that
 *      holds the folder (its folder or a repository from elsewhere, the deepest wins), else the one that owns the folder's
 *      git common directory (its own repository, a repository found inside it, every clone and work tree of one, or a
 *      repository from elsewhere);
 *   3. `unfiled`.
 *
 * Pure: every fact it needs (the registered projects, the folder's repository, the temp roots) is handed in,
 * so each branch is a plain input. A deleted project is never inherited — its id would name a board that
 * can no longer be opened.
 */
import {
  type ProjectInfo,
  projectHoldingFolder,
  projectOwningCommon,
  projectOwningFolder,
} from '@ferretry/plugin-projects/contract';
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

/** Folders whose contents belong to nobody on this machine: the OS temp directories. */
export const SCRATCH_ROOTS: readonly string[] = ['/tmp', '/var/tmp', '/private/tmp'];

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
  // A folder in a repository answers to the repository's owner (the same rule as the fallback below), not to the parent's path.
  if (input.commonDirectory !== null) {
    const owner = projectOwningFolder(input.projects, input.folder, input.commonDirectory);
    if (owner !== undefined) return owner.id === parent ? parent : undefined;
  }
  const sameRepository = projectOwningCommon([project], input.commonDirectory) !== undefined;
  return sameRepository || projectHoldingFolder([project], input.folder) !== undefined ? parent : undefined;
};

export const resolveFerretProject = (input: ProjectResolutionInput): ProjectResolution => {
  const inherited = inheritedProject(input);
  if (inherited !== undefined) return { projectId: inherited, via: 'parent' };
  const owner = projectOwningFolder(input.projects, input.folder, input.commonDirectory);
  if (owner !== undefined)
    return {
      projectId: owner.id,
      via: projectHoldingFolder([owner], input.folder) === undefined ? 'repository' : 'path',
    };
  return { projectId: UNFILED_PROJECT_ID, via: 'unfiled' };
};
