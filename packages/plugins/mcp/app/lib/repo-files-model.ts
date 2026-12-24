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

/** The words of a hook's moment, by the harness's own event name; a name not here keeps the plain fallback of {@link REPO_FILE_KIND_WORD}. */
const HOOK_MOMENT: Readonly<Record<string, string>> = {
  PreToolUse: 'before each tool runs',
  PostToolUse: 'after each tool has run',
  UserPromptSubmit: 'when you send a message',
  Notification: 'when it notifies you',
  Stop: 'when it finishes',
  SubagentStop: 'when a helper finishes',
  PreCompact: 'before it makes room in its conversation',
  SessionStart: 'when a session starts',
  SessionEnd: 'when a session ends',
};

/** What an entry is in words: a hook says WHEN it runs (`hooks.PreToolUse[0] · Bash` = before each Bash command). */
export const repoFileEntryWord = (entry: Pick<RepoFileEntry, 'kind' | 'label'>): string => {
  if (entry.kind !== 'hook') return REPO_FILE_KIND_WORD[entry.kind];
  const [place = '', matcher] = entry.label.split(' · ');
  const event = /^hooks\.([A-Za-z]+)/u.exec(place)?.[1];
  const moment = event === undefined ? undefined : HOOK_MOMENT[event];
  if (moment === undefined) return REPO_FILE_KIND_WORD.hook;
  if ((event === 'PreToolUse' || event === 'PostToolUse') && matcher !== undefined) {
    const when = event === 'PreToolUse' ? 'before' : 'after';
    return matcher === 'Bash'
      ? `Runs a command ${when} each Bash command`
      : `Runs a command ${when} each ${matcher} call`;
  }
  return `Runs a command ${moment}`;
};

/** "2 commands", or "2 items" when an environment variable is among them: the ask's title uses this very rule, so title and button agree. */
export const repoFilesCountWords = (entries: readonly Pick<RepoFileEntry, 'kind'>[]): string => {
  const one = entries.some(entry => entry.kind === 'env') ? 'item' : 'command';
  return `${entries.length} ${entries.length === 1 ? one : `${one}s`}`;
};

/** The label of the one button: what it covers, so the person knows how far the tap reaches. */
export const repoFilesApproveLabel = (entries: readonly Pick<RepoFileEntry, 'kind'>[]): string =>
  `Approve ${repoFilesCountWords(entries)} for this repository`;

/** What the approval did, said once. */
export function repoFilesApprovedWords(resumed: number): string {
  if (resumed === 0) return 'Approved for this repository: every branch and worktree, until these files change.';
  return `Approved. ${resumed === 1 ? '1 ferret that was waiting is' : `${resumed} ferrets that were waiting are`} starting now.`;
}
