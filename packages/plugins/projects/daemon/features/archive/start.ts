import path from 'node:path';
import { projectGroup } from '@ferretry/core-ferrets/contract';
import type { HookDecision } from '@ferretry/kernel/contract';
import type { ProjectInfo } from '../../../contract/index.ts';
import { isAtOrUnder } from '../folders/fence.ts';

/** What the start check needs of a start: where it runs and who asked. Resumes are not new ferrets. */
export interface ArchiveStartInput {
  readonly folder: string;
  readonly realFolder?: string;
  readonly by: string;
}

/** Whether a folder is inside a checkout filed under the project's worktree folder (`<root>-worktrees/<group>/<repo>/<branch>`). */
const filedUnderGroup = (folder: string, project: ProjectInfo): boolean => {
  const group = projectGroup(project);
  for (let at = path.resolve(folder); at !== path.dirname(at); at = path.dirname(at))
    if (path.basename(at) === group && path.basename(path.dirname(at)).endsWith('-worktrees')) return true;
  return false;
};

/** The depth of the folder a project holds `folder` through: its own, a repository from elsewhere, or none. */
const holdingDepth = (project: ProjectInfo, folder: string): number => {
  const roots = [project.path, ...(project.extraRepos ?? []).map(extra => extra.path)];
  return Math.max(-1, ...roots.filter(root => isAtOrUnder(folder, root)).map(root => root.length));
};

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
 * repository from elsewhere, or a checkout filed under its worktree folder) is refused with a sentence; a resume goes on, and
 * a folder the deepest project holding it does not archive is allowed. A project's folder is judged by the deepest project
 * that holds it, so an archived project around a live one never blocks the live one.
 */
export const archivedStartDecision = (projects: readonly ProjectInfo[], input: ArchiveStartInput): HookDecision => {
  if (input.by === 'resume') return { allow: true };
  const folders = [input.folder, ...(input.realFolder === undefined ? [] : [input.realFolder])];
  for (const folder of folders) {
    const filed = projects.find(project => filedUnderGroup(folder, project));
    const holder =
      filed ??
      projects
        .map(project => ({ project, depth: holdingDepth(project, folder) }))
        .filter(held => held.depth >= 0)
        .sort((a, b) => b.depth - a.depth)[0]?.project;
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
): Promise<HookDecision> => {
  if (input.by === 'resume') return { allow: true };
  const projects = await list().then(
    found => found,
    () => undefined,
  );
  return projects === undefined
    ? { allow: false, reason: DAMAGED_PROJECTS_START_MESSAGE }
    : archivedStartDecision(projects, input);
};
