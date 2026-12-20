import path from 'node:path';
import type { HookDecision } from '@ferretry/kernel/contract';
import { type ProjectInfo, projectHoldingFolder, projectOwningCommon } from '../../../contract/index.ts';

/** The Git common directory of a folder (`undefined` when it is not in a repository, or is gone): the one disk read the check makes. */
export type CommonDirectoryOf = (folder: string) => Promise<string | undefined>;

/** What the start check needs of a start: where it runs and who asked. Resumes are not new ferrets. */
export interface ArchiveStartInput {
  readonly folder: string;
  readonly realFolder?: string;
  readonly by: string;
}

/** The sentence a start in an archived project is refused with: it names how to take the project out of the archive. */
export const archivedStartMessage = (project: Pick<ProjectInfo, 'name'>): string =>
  `${project.name} is archived, so no new ferret starts in it. Unarchive it first: \`fy project unarchive ${JSON.stringify(project.name)}\`, or open the project in the app.`;

/**
 * The sentence a start is refused with when the projects file cannot be read. Without it no start can be judged, and the kernel
 * would only say that Projects "failed while deciding": this names the file and the two ways out.
 */
export const DAMAGED_PROJECTS_START_MESSAGE =
  'No ferret can start: the projects file (state/projects/projects.json in the Ferretry home) is damaged or cannot be read. Repair the broken part, or move the file aside and add your projects again, then start again.';

/**
 * Whether a new ferret may start where it was asked to. A start whose folder belongs to an archived project (its own folder, a
 * repository from elsewhere, or a checkout filed under its worktree folder; or, when no project holds the folder, a work tree
 * of a repository the project owns, made by hand anywhere on the disk) is refused with a sentence; a resume goes on, and
 * a folder the deepest project holding it does not archive is allowed. A project's folder is judged by the deepest project
 * that holds it, so an archived project around a live one never blocks the live one.
 */
export const archivedStartDecision = async (
  projects: readonly ProjectInfo[],
  input: ArchiveStartInput,
  commonDirectoryOf: CommonDirectoryOf,
): Promise<HookDecision> => {
  if (input.by === 'resume') return { allow: true };
  const folders = [input.folder, ...(input.realFolder === undefined ? [] : [input.realFolder])];
  for (const folder of folders) {
    const resolved = path.resolve(folder);
    // Git is asked only for a folder nobody holds, and only when some project is archived: nothing else can change the answer.
    const holder =
      projectHoldingFolder(projects, resolved) ??
      (projects.some(project => project.archivedAt !== undefined)
        ? projectOwningCommon(projects, await commonDirectoryOf(resolved).catch(() => undefined))
        : undefined);
    if (holder?.archivedAt !== undefined) return { allow: false, reason: archivedStartMessage(holder) };
  }
  return { allow: true };
};

/**
 * The start check over the registry as it is read now. A resume never reads it (it is not a new ferret, so a damaged file cannot
 * stop one); any other start whose projects cannot be read is refused with {@link DAMAGED_PROJECTS_START_MESSAGE}, never allowed
 * blind.
 */
export const startDecision = async (
  list: () => Promise<readonly ProjectInfo[]>,
  input: ArchiveStartInput,
  commonDirectoryOf: CommonDirectoryOf,
): Promise<HookDecision> => {
  if (input.by === 'resume') return { allow: true };
  const projects = await list().then(
    found => found,
    () => undefined,
  );
  return projects === undefined
    ? { allow: false, reason: DAMAGED_PROJECTS_START_MESSAGE }
    : await archivedStartDecision(projects, input, commonDirectoryOf);
};
