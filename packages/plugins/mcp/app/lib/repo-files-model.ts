/** What the repository-files review says and groups (docs/repo-trust.md). Pure: the daemon's reading in, words and groups out. */
import type { RepoFileEntry, RepoFilesRead } from '../../contract/index.ts';

/** Whether a reading has something the owner must decide: files that wait (`pending`, `changed`) or cannot be read. */
export const repoFilesNeedsYou = (read: RepoFilesRead): boolean =>
  read.state === 'pending' || read.state === 'changed' || read.state === 'unreadable';

/** The entries of one file, in the order the daemon read them. */
export interface RepoFileGroup {
  readonly file: string;
  readonly entries: readonly RepoFileEntry[];
}

export function repoFileGroups(entries: readonly RepoFileEntry[]): readonly RepoFileGroup[] {
  const groups = new Map<string, RepoFileEntry[]>();
  for (const entry of entries) groups.set(entry.file, [...(groups.get(entry.file) ?? []), entry]);
  return [...groups].map(([file, held]) => ({ file, entries: held }));
}

/** What an entry is, in words a person reads before the command. */
export const REPO_FILE_KIND_WORD: Readonly<Record<RepoFileEntry['kind'], string>> = {
  hook: 'Runs a command when the harness reaches that moment',
  env: 'Sets a variable for everything the harness starts',
  command: 'Runs this command',
  rule: 'Lets commands that match run outside the sandbox',
  script: 'A file of the repository that one of those commands runs',
};

/** The label of the one button: what it covers, so the person knows how far the tap reaches. */
export const repoFilesApproveLabel = (count: number): string =>
  `Approve ${count} ${count === 1 ? 'item' : 'items'} for this repository`;

/** What the approval did, said once. */
export function repoFilesApprovedWords(resumed: number): string {
  if (resumed === 0) return 'Approved for this repository: every branch and worktree, until these files change.';
  return `Approved. ${resumed === 1 ? '1 ferret that was waiting is' : `${resumed} ferrets that were waiting are`} starting now.`;
}
