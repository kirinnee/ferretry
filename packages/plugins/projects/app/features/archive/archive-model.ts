/** THE ARCHIVE AS DATA (no React, no calls): which projects the main list shows, which the Archived filter shows, and the words. */
import type { ProjectInfo } from '../../../contract/index.ts';

export type ProjectsView = 'active' | 'archived';

/** Whether a project is in the archive. */
export const isArchived = (project: Pick<ProjectInfo, 'archivedAt'>): boolean => project.archivedAt !== undefined;

/** The projects one view shows: the main list holds everything not archived, the Archived filter holds the rest. */
export const inView = (projects: readonly ProjectInfo[], view: ProjectsView): readonly ProjectInfo[] =>
  projects.filter(project => isArchived(project) === (view === 'archived'));

export const archivedCount = (projects: readonly ProjectInfo[]): number => projects.filter(isArchived).length;

/** What archiving does, answer first. The same words are the confirm on the settings screen. */
export const ARCHIVE_LINE =
  'Archiving hides this project from the main list. Its board becomes read-only and no new ferret starts in it. Nothing is deleted, and you can unarchive it any time.';

export const ARCHIVED_BANNER_LINE = 'This project is archived. Its board is read-only and no new ferret starts in it.';

/** The line over the cleanup choice; `count` worktrees have a merged pull request and nothing to lose. */
export const cleanupLine = (count: number): string =>
  `${count} ${count === 1 ? 'worktree has' : 'worktrees have'} a merged pull request and nothing to lose. Clean ${count === 1 ? 'it' : 'them'} up first? Your code folders are never touched.`;
