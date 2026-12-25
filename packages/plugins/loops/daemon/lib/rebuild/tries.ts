/**
 * THE RULES OF TRIES IN GIT, pure: names of folders and refs, what a git answer means. Nothing here runs git; `tries-adapter.ts` does.
 * A try is saved under a ref before the folder goes back to the base, so a restart at any point loses nothing.
 */
import { err, ok, type Result } from '@ferretry/std';

/** Where a run's folders live inside Ferretry's own worktrees root, never inside the lead's project. */
export const LOOPS_FOLDER = 'loops';
/** The clean copy the checks run in stands inside the try folder; it is never part of a commit, also when a crash left it. */
export const CHECKS_EXCLUDE = ':(exclude).fy-checks';

const TASK = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;
const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;

export const isSha = (text: string): boolean => SHA.test(text);

/**
 * Whose folder and refs these are: a run of a task (its generation), or a REPAIR of one pass (`repair` = the time of that pass, ms).
 * A repair is no generation: its folder and refs have names no run's `open`, `close` or look at ended runs can ever name, so a repair
 * is never taken for the folder of a run, and no run for a repair's.
 */
export interface RunName {
  readonly task: string;
  readonly generation: number;
  readonly repair?: number;
}

/** A task id goes into a ref and a folder name, so only plain names pass (no `..`, no `.lock`, no slash). */
export const checkRun = (run: RunName): Result<void, string> =>
  !TASK.test(run.task) || run.task.includes('..') || run.task.endsWith('.') || run.task.endsWith('.lock')
    ? err(`the task name “${run.task.slice(0, 40)}” cannot name a folder or a ref`)
    : !Number.isSafeInteger(run.generation) || run.generation < 1
      ? err('the run generation must be a whole number from 1')
      : run.repair !== undefined && (!Number.isSafeInteger(run.repair) || run.repair < 0)
        ? err('the time of a repaired pass must be a whole number')
        : ok(undefined);

export const folderName = (run: RunName): string =>
  run.repair === undefined ? `${run.task}-g${String(run.generation)}` : `${run.task}-repair-${String(run.repair)}`;
export const refRoot = (run: RunName): string =>
  `refs/ferretry/loops/${run.task}/${run.repair === undefined ? `g${String(run.generation)}` : `repair-${String(run.repair)}`}`;
/** The ref of try `n`; `variant` 1 is the plain name, more are used when the name already keeps other files. */
export const tryRef = (
  run: RunName,
  n: number,
  variant: number,
): string => `${refRoot(run)}/try-${String(n)}${variant > 1 ? `-${String(variant)}` : ''}`;
/** The commit a run was begun on, kept so a close that meets only the folder still knows the parent of what it saves. */
export const baseRef = (run: RunName): string => `${refRoot(run)}/base`;
/** What stood in the folder when the run ended; numbered like a try when the name already keeps other files. */
export const endRef = (run: RunName, variant: number): string =>
  `${refRoot(run)}/try-end${variant > 1 ? `-${String(variant)}` : ''}`;
export const commitRef = (run: RunName, sha: string): string =>
  `${refRoot(run)}/commit/${sha}`;
export const branchOf = (task: string): string => `loop/${task}`;

/** The paths `git status --porcelain=v1 -z` names (a rename lists both ends). */
export const parseStatus = (out: string): readonly string[] => {
  const parts = out.split('\0').filter(part => part !== '');
  const paths: string[] = [];
  for (let at = 0; at < parts.length; at += 1) {
    const entry = parts[at] as string;
    paths.push(entry.slice(3));
    if (entry[0] === 'R' || entry[0] === 'C') {
      at += 1;
      if (parts[at] !== undefined) paths.push(parts[at] as string);
    }
  }
  return paths;
};

export interface CommitFacts {
  readonly tree: string;
  readonly parents: readonly string[];
  readonly message: string;
}

/** `git cat-file commit` text: its header lines, a blank line, the message. */
export const parseCommit = (text: string): CommitFacts => {
  const split = text.indexOf('\n\n');
  const header = (split < 0 ? text : text.slice(0, split)).split('\n');
  return {
    tree: header.find(line => line.startsWith('tree '))?.slice(5) ?? '',
    parents: header.filter(line => line.startsWith('parent ')).map(line => line.slice(7)),
    message: split < 0 ? '' : text.slice(split + 2).trimEnd(),
  };
};

/** Is `kept` the same commit as one about to be made (same files, parents and words)? Then it is reused, never a twin. */
export const sameCommit = (kept: CommitFacts, wanted: CommitFacts): boolean =>
  kept.tree === wanted.tree &&
  kept.parents.length === wanted.parents.length &&
  kept.parents.every((parent, index) => parent === wanted.parents[index]) &&
  kept.message === wanted.message.trimEnd();

export type Landing = 'create' | 'forward' | 'same' | 'behind' | 'apart';

/** Where a branch stands against the commit to land: only `create` and `forward` move it, and never backwards. */
export const landing = (input: {
  readonly current: string | undefined;
  readonly sha: string;
  readonly currentIsBehind: boolean;
  readonly shaIsBehind: boolean;
}): Landing =>
  input.current === undefined
    ? 'create'
    : input.current === input.sha
      ? 'same'
      : input.currentIsBehind
        ? 'forward'
        : input.shaIsBehind
          ? 'behind'
          : 'apart';

/** The identity a commit is made as: the lead's own when git knows one, else a fixed name that says what made it. */
export const identityEnv = (
  who: { readonly name: string; readonly email: string },
  nowMs: number,
): Readonly<Record<string, string>> => {
  const name = who.name === '' ? 'Ferretry loop' : who.name;
  const email = who.email === '' ? 'loop@ferretry.invalid' : who.email;
  const date = `${String(Math.floor(nowMs / 1000))} +0000`;
  return {
    GIT_AUTHOR_NAME: name,
    GIT_AUTHOR_EMAIL: email,
    GIT_COMMITTER_NAME: name,
    GIT_COMMITTER_EMAIL: email,
    GIT_AUTHOR_DATE: date,
    GIT_COMMITTER_DATE: date,
  };
};
