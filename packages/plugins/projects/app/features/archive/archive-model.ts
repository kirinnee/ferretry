/** THE ARCHIVE AS DATA (no React, no calls): which projects the main list shows, which the Archived filter shows, and the words. */
import type { ProjectInfo } from '../../../contract/index.ts';

export type ProjectsView = 'active' | 'archived';

/** Whether a project is in the archive. */
export const isArchived = (project: Pick<ProjectInfo, 'archivedAt'>): boolean => project.archivedAt !== undefined;

/** Anything drawn as a row of the list: it opens one project record. */
interface Listed {
  readonly project: Pick<ProjectInfo, 'archivedAt'>;
}

/**
 * The rows one view shows: the main list holds every row not archived, the Archived filter holds the rest. A row is archived when
 * the copy it opens is: this machine's own, else the first one the row holds (a grouped row's `primary`, which is its `project`).
 * An archived copy on ANOTHER machine never hides the row; its chip says "archived" instead.
 */
export const inView = <Row extends Listed>(rows: readonly Row[], view: ProjectsView): readonly Row[] =>
  rows.filter(row => isArchived(row.project) === (view === 'archived'));

export const archivedCount = (rows: readonly Listed[]): number => rows.filter(row => isArchived(row.project)).length;

/** What archiving does, answer first. The same words are the confirm on the settings screen. */
export const ARCHIVE_LINE =
  'Archiving hides this project from the main list. Its board becomes read-only and no new ferret starts in it. Nothing is deleted, and you can unarchive it any time.';

export const ARCHIVED_BANNER_LINE = 'This project is archived. Its board is read-only and no new ferret starts in it.';

/** The line in the archive ask when ferrets are still running in the project: they carry on, but the board refuses their writes. */
export const runningLine = (count: number): string =>
  `${count} ${count === 1 ? 'ferret is' : 'ferrets are'} still running in this project. ${count === 1 ? 'It keeps' : 'They keep'} running, but ${count === 1 ? 'its' : 'their'} board writes (done, moves, notes) are refused until you unarchive.`;

/** The line over the cleanup choice; `count` worktrees have a merged pull request and nothing to lose. */
export const cleanupLine = (count: number): string =>
  `${count} ${count === 1 ? 'worktree has' : 'worktrees have'} a merged pull request and nothing to lose. Clean ${count === 1 ? 'it' : 'them'} up first? Your code folders are never touched.`;
