/**
 * WHICH BOARD A FERRET WORKS ON (`board-design.md` §2.2). The first rule that answers wins:
 *
 *   1. the PARENT's board, when the folder is a temp/scratch folder; or when a project names the folder's repository (the
 *      ONE ownership rule, `decideFolder`, table lines 1-6) and that owner is the parent's project (or the parent is one of the
 *      projects tied for it); or when nobody names it (or it has no Git) and the folder is inside the parent's project. A work
 *      tree made by hand under the parent's broad folder, of a repository another project owns, files under that project;
 *   2. the project the ONE ownership rule names (the same answer Git accounts, Pulls and Tools read);
 *   3. `unfiled`.
 *
 * Pure: every fact it needs (the registered projects, the folder's repository, the temp roots) is handed in,
 * so each branch is a plain input. A deleted project is never inherited — its id would name a board that
 * can no longer be opened.
 */
import { decideFolder, type ProjectInfo, projectHoldingFolder } from '@ferretry/plugin-projects/contract';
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
  /** The owner's home folder: a project there or above is the home project, whose scan ranks last (the ownership table). */
  readonly home?: string;
}

/** Folders whose contents belong to nobody on this machine: the OS temp directories. */
export const SCRATCH_ROOTS: readonly string[] = ['/tmp', '/var/tmp', '/private/tmp'];

/** Whether `folder` is one of the roots or inside one. */
export const isUnderScratchRoot = (folder: string, scratchRoots: readonly string[]): boolean =>
  projectRootFor(folder, scratchRoots) !== undefined;

/** The ONE ownership rule (`decideFolder` in the Projects contract: its decision table) asked about this folder. */
const decide = (input: ProjectResolutionInput) =>
  decideFolder({
    projects: input.projects,
    folder: input.folder,
    commonDirectory: input.commonDirectory,
    home: input.home,
  });

const inheritedProject = (input: ProjectResolutionInput): BoardProjectId | undefined => {
  const parent = input.parentProjectId;
  if (parent === undefined) return undefined;
  if (isUnderScratchRoot(input.folder, input.scratchRoots)) return parent;
  if (parent === UNFILED_PROJECT_ID) return undefined;
  const project = input.projects.find(candidate => candidate.id === parent);
  if (project === undefined) return undefined;
  // A folder whose repository a project names (table lines 1-6) answers to that owner, or to the parent when the parent is one of
  // the projects tied for it; only a folder whose repository nobody names follows the parent's path, as a folder with no Git does.
  const decided = decide(input);
  if (decided.via !== 'path' && decided.via !== 'none')
    return decided.claimants.some(claimant => claimant.id === parent) ? parent : undefined;
  return projectHoldingFolder([project], input.folder) !== undefined ? parent : undefined;
};

export const resolveFerretProject = (input: ProjectResolutionInput): ProjectResolution => {
  const inherited = inheritedProject(input);
  if (inherited !== undefined) return { projectId: inherited, via: 'parent' };
  const owner = decide(input).project;
  if (owner !== undefined)
    return {
      projectId: owner.id,
      via: projectHoldingFolder([owner], input.folder) === undefined ? 'repository' : 'path',
    };
  return { projectId: UNFILED_PROJECT_ID, via: 'unfiled' };
};
