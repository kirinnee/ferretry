/** WHAT GIT SAYS WAS CHANGED in a task's folder since it began: the one shape `adapters/change-read.ts` answers and the rules read. */

/** One file of the change; `from` is the old name of a renamed one. `lines` counts added and removed lines (0 for a binary file). */
export interface ChangedFile {
  readonly path: string;
  readonly from?: string;
  readonly lines: number;
  /** How many of the lines were taken away; not said when none were. */
  readonly removed?: number;
  /** What git shows no lines of: a binary file, or another repository that lies in this one (a submodule). */
  readonly unread?: 'binary' | 'repository';
}

export type RealChange =
  | {
      readonly kind: 'read';
      /** The commits that count, oldest first (full ids), and the files they changed together. */
      readonly commits: readonly string[];
      readonly files: readonly ChangedFile[];
      /** Files changed since the task began that are in no commit: perhaps the owner's own edits. */
      readonly uncommitted: readonly string[];
      /** Commits made here since the task began that are not among the ones linked to the task (only when some are linked). */
      readonly others: readonly string[];
      /** The changed lines of a small change and the functions they stand in, tests and pictures left out; none for a bigger one. */
      readonly said?: readonly string[];
    }
  /** It could not be read this time (git timed out): ask again, nothing moves. */
  | { readonly kind: 'later'; readonly why: string }
  /** It cannot be read at all: no git in the folder, git keeps no log of it, or the folder itself cannot be found or opened. */
  | { readonly kind: 'unread'; readonly lacks: 'git' | 'log' | 'folder'; readonly why: string };

const SHORT_SHA = 10;
export const shortSha = (sha: string): string => sha.slice(0, SHORT_SHA);

export const plural = (count: number, one: string): string => `${String(count)} ${one}${count === 1 ? '' : 's'}`;

const MAX_NAMED = 8;
/** File names in a sentence, the first few of a long list. */
export const named = (paths: readonly string[]): string =>
  paths.length <= MAX_NAMED
    ? paths.join(', ')
    : `${paths.slice(0, MAX_NAMED).join(', ')} and ${String(paths.length - MAX_NAMED)} more`;
