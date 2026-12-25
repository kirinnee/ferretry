import { gitEnvironment, HARDENED_GIT_ARGUMENTS } from '@ferretry/core-ferrets/contract';
import type { KernelPorts, RootHandle, SpawnResult } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import type { ChangedFile, RealChange } from '../lib/work/real-change.ts';
import { speaksInLines } from '../lib/work/tiny-limits.ts';

/** How long one git child may take: past it the answer is "not now", never "nothing changed". */
const GIT_TIMEOUT_MS = 10_000;
/** The newest entries of the folder's log that are read. A task that made more than this many is not told apart: `unread`. */
const LOG_ENTRIES = 400;
/** The most commits whose size is read; a tiny change has one or two. */
const MAX_COMMITS = 50;
/** The most branches looked at for the one a linked commit was made on. */
const MAX_BRANCHES = 10;
/** The most uncommitted files whose time is looked at. */
const MAX_UNCOMMITTED = 200;

/** A change with more lines than this is no small one: what its lines say is not read. */
const MAX_SAID = 60;

const NUL = '\0';

/** One entry of git's own log of the folder (its reflog): where HEAD went, when, and by which command. */
interface LogEntry {
  readonly sha: string;
  readonly at: number;
  readonly by: string;
  /** When the commit was first written (a replayed one keeps it). */
  readonly authored: number;
}

const parseLog = (text: string): readonly LogEntry[] =>
  text
    .split('\n')
    .filter(line => line !== '')
    .map(line => {
      const [sha = '', selector = '', by = '', authored = ''] = line.split(NUL);
      return { sha, at: Number(/\{(\d+)\}/u.exec(selector)?.[1]), by, authored: Number(authored) };
    });

/** A row of `--raw -z`, `:oldmode newmode oldsha newsha STATUS`: its name follows, two of them for a rename or a copy. */
const RAW = /^:(\d{6}) (\d{6}) \S+ \S+ ([A-Z])\d*$/u;
/** The mode git writes for another repository that lies in this one. */
const REPOSITORY = '160000';

/**
 * `git … --raw --numstat -z`: the raw rows say which names are other repositories; then `added TAB removed TAB path NUL`, `-` for a
 * binary file, and for a rename an empty path, then the old and the new name.
 */
export const parseNumstat = (text: string): readonly ChangedFile[] => {
  const files: ChangedFile[] = [];
  const repositories = new Set<string>();
  const fields = text.split(NUL);
  for (let at = 0; at < fields.length; at += 1) {
    const raw = RAW.exec((fields[at] ?? '').replace(/^\n+/u, ''));
    if (raw !== null) {
      at += raw[3] === 'R' || raw[3] === 'C' ? 2 : 1;
      if (raw[1] === REPOSITORY || raw[2] === REPOSITORY) repositories.add(fields[at] ?? '');
      continue;
    }
    const row = /^(\d+|-)\t(\d+|-)\t(.*)$/su.exec((fields[at] ?? '').replace(/^\n+/u, ''));
    if (row === null) continue;
    const count = (value: string | undefined): number => (value === undefined || value === '-' ? 0 : Number(value));
    const removed = count(row[2]);
    const renamed = row[3] === '';
    const path = (renamed ? fields[at + 2] : row[3]) ?? '';
    const unread = repositories.has(path) ? 'repository' : row[1] === '-' ? 'binary' : undefined;
    files.push({
      path,
      ...(renamed ? { from: fields[at + 1] ?? '' } : {}),
      lines: count(row[1]) + removed,
      ...(removed === 0 ? {} : { removed }),
      ...(unread === undefined ? {} : { unread }),
    });
    if (renamed) at += 2;
  }
  return files;
};

/** The changed lines of `git diff -U0`, and the function each part stands in (git writes it after the second `@@`). */
const parseSaid = (text: string): readonly string[] =>
  text.split('\n').flatMap(line => {
    const part = /^@@ [^@]* @@ ?(.*)$/u.exec(line);
    if (part !== null) return part[1] === '' ? [] : [part[1] as string];
    return /^(?:\+(?!\+\+ )|-(?!-- ))/u.test(line) ? [line.slice(1)] : [];
  });

/** The same file in several commits is one file; its lines add up. */
const together = (lists: readonly (readonly ChangedFile[])[]): readonly ChangedFile[] => {
  const byPath = new Map<string, ChangedFile>();
  for (const file of lists.flat()) {
    const had = byPath.get(file.path);
    const removed = (had?.removed ?? 0) + (file.removed ?? 0);
    byPath.set(
      file.path,
      had === undefined
        ? file
        : { ...file, ...had, lines: had.lines + file.lines, ...(removed === 0 ? {} : { removed }) },
    );
  }
  return [...byPath.values()];
};

/** The new or changed names of `git status --porcelain=v1 -z`: a deleted file has no time to look at, so it is left out. */
const parseStatus = (text: string): readonly string[] => {
  const names: string[] = [];
  const fields = text.split(NUL);
  for (let at = 0; at < fields.length; at += 1) {
    const field = fields[at] ?? '';
    if (field.length < 4) continue;
    const state = field.slice(0, 2);
    if (!state.includes('D')) names.push(field.slice(3));
    // A rename or a copy is followed by its old name.
    if (/[RC]/u.test(state)) at += 1;
  }
  return names;
};

/** The command words that mean "a commit was made or brought here by hand", and those a pull writes (other people's work). */
const MADE = /^(?:commit(?! \(merge\))|cherry-pick|revert|am)\b/u;
const REPLAYED = /\((?:pick|reword|squash|fixup|edit)\)/u;
/** A merge by hand, one with conflicts too; never one of a remote's branch, which brings other people's work. */
const JOINED =
  /^(?:merge (?!origin\/|upstream\/|FETCH_HEAD)|commit \(merge\): (?!.*(?:remote-tracking|' of |origin\/|upstream\/)))/u;

class NotNow extends Error {}

/**
 * WHAT WAS REALLY CHANGED IN A FOLDER SINCE A MOMENT, read from git's own log of that folder (its reflog): the commits made there
 * since, never the ones a pull brought. Nothing about it is stored by the Board, so there is nothing to keep in step. Every child is
 * hardened (no hook, no pager, no global configuration) and reads only.
 *
 * What it cannot tell: WHO made a commit or an edit. A folder that two ferrets or the owner share answers for all of them, unless the
 * task has commits linked: then only those count, and the rest is named (`others`).
 */
export class GitChangeRead {
  constructor(private readonly spawn: Pick<KernelPorts['spawn'], 'run'>) {}

  /** The change in `folder` since `since` (an instant). `files` reaches the ferret's own folder, to look at the time of an edit. */
  async read(
    folder: string,
    since: string,
    linked: readonly string[],
    files: Pick<RootHandle, 'resolve' | 'lstat'>,
  ): Promise<RealChange> {
    const git = async (args: readonly string[]): Promise<string | undefined> => await this.git(folder, args);
    const start = Math.floor(Date.parse(since) / 1000);
    try {
      const inside = await this.run(folder, ['rev-parse', '--is-inside-work-tree']);
      if (inside.exitCode !== 0) {
        // Only git's own words for it are "no git": a folder it will not open (another owner, a broken repository) may still have one.
        return inside.stderr.includes('not a git repository')
          ? { kind: 'unread', lacks: 'git', why: 'the folder has no git' }
          : { kind: 'unread', lacks: 'folder', why: 'git cannot open the folder' };
      }
      if (inside.stdout.trim() !== 'true')
        return { kind: 'unread', lacks: 'log', why: 'the folder is not a working copy' };
      const prefix = ((await git(['rev-parse', '--show-prefix'])) ?? '').replace(/\n$/u, '');
      const uncommitted = await this.editedSince(git, files, prefix, start);
      if ((await git(['rev-parse', '--verify', '--quiet', 'HEAD'])) === undefined)
        return { kind: 'read', commits: [], files: [], uncommitted, others: [] };
      const log = parseLog(
        (await git([
          ...['log', '-g', `-n${String(LOG_ENTRIES)}`, '--date=unix'],
          ...['--format=%H%x00%gd%x00%gs%x00%at', 'HEAD', '--'],
        ])) ?? '',
      );
      if (log.length === 0 || log.some(entry => !Number.isFinite(entry.at)))
        return { kind: 'unread', lacks: 'log', why: 'git keeps no log of this folder' };
      if (log.length >= LOG_ENTRIES && (log.at(-1)?.at ?? 0) >= start)
        return { kind: 'unread', lacks: 'log', why: 'too much happened in this folder since the task began' };
      const own = await this.made(git, log, start);
      const named: string[] = [];
      for (const commit of linked) {
        const sha = (await git(['rev-parse', '--verify', '--quiet', '--end-of-options', `${commit}^{commit}`]))?.trim();
        if (sha === undefined) continue;
        for (const each of own.includes(sha) ? [sha] : await this.branchOf(git, sha, start))
          if (!named.includes(each)) named.push(each);
      }
      const commits = named.length === 0 ? own : named;
      if (commits.length > MAX_COMMITS)
        return {
          kind: 'unread',
          lacks: 'log',
          why: `${String(commits.length)} commits were made since the task began`,
        };
      const changed = await this.sizes(git, commits);
      return {
        kind: 'read',
        commits,
        files: changed,
        said: await this.said(git, commits, changed),
        uncommitted,
        others: named.length === 0 ? [] : own.filter(sha => !named.includes(sha)),
      };
    } catch (error) {
      return { kind: 'later', why: error instanceof Error ? error.message : String(error) };
    }
  }

  /** The commits made in the folder since `start`, oldest first; one that was amended or thrown away since is not among them. */
  private async made(
    git: (args: readonly string[]) => Promise<string | undefined>,
    log: readonly LogEntry[],
    start: number,
  ): Promise<readonly string[]> {
    const found: string[] = [];
    // The log is newest first: entry `at + 1` is where HEAD stood before.
    for (let at = log.length - 1; at >= 0; at -= 1) {
      const entry = log[at] as LogEntry;
      if (entry.at < start) continue;
      if (MADE.test(entry.by) || (REPLAYED.test(entry.by) && entry.authored >= start)) found.push(entry.sha);
      else if (JOINED.test(entry.by)) {
        // Work made elsewhere (a worktree of its own) and joined here by hand: the commits written since the task began.
        const before = log[at + 1]?.sha;
        if (before === undefined) continue;
        const brought = await git([
          ...['rev-list', '--reverse', '--no-merges', `--since=${String(start)}`],
          ...[`--max-count=${String(MAX_COMMITS + 1)}`, `${before}..${entry.sha}`, '--'],
        ]);
        found.push(...(brought ?? '').split('\n').filter(sha => sha !== ''));
      }
    }
    const kept: string[] = [];
    for (const sha of new Set(found)) {
      if (kept.length > MAX_COMMITS) break;
      const branch = await git([
        ...['for-each-ref', '--count=1', `--contains=${sha}`, '--format=%(refname)', 'refs/heads'],
      ]);
      const reached =
        (branch ?? '').trim() !== '' ||
        (await git(['merge-base', '--is-ancestor', '--end-of-options', sha, 'HEAD'])) !== undefined;
      if (reached) kept.push(sha);
    }
    return kept;
  }

  /**
   * A linked commit that was made in another folder (a worktree of its own) stands for the work around it: every commit of the branch
   * that holds it, since the task began, that is not in this folder's HEAD. A ferret links the last commit, and the others count too.
   * With several such branches the shortest is meant: a longer one was started from it. The commit alone once it is merged here.
   */
  private async branchOf(
    git: (args: readonly string[]) => Promise<string | undefined>,
    sha: string,
    start: number,
  ): Promise<readonly string[]> {
    const holding = async (refs: string): Promise<string> =>
      (await git([
        ...['for-each-ref', `--count=${String(MAX_BRANCHES)}`, `--contains=${sha}`, '--format=%(objectname)', refs],
      ])) ?? '';
    // What was pushed is only the older half of a local branch that went on, so a remote's is asked where no local one holds the commit.
    const local = await holding('refs/heads');
    const tips = local.trim() === '' ? await holding('refs/remotes') : local;
    let found: readonly string[] = [];
    for (const tip of new Set(tips.split('\n').filter(line => line !== ''))) {
      const range = await git([
        ...['rev-list', '--reverse', '--no-merges', `--since=${String(start)}`],
        ...[`--max-count=${String(MAX_COMMITS + 1)}`, `HEAD..${tip}`, '--'],
      ]);
      const commits = (range ?? '').split('\n').filter(line => line !== '');
      if (commits.includes(sha) && (found.length === 0 || commits.length < found.length)) found = commits;
    }
    return found.length === 0 ? [sha] : found;
  }

  /** The files these commits changed: their one exact difference when nothing of others lies between them, else commit by commit. */
  private async sizes(
    git: (args: readonly string[]) => Promise<string | undefined>,
    commits: readonly string[],
  ): Promise<readonly ChangedFile[]> {
    const [first] = commits;
    const last = commits.at(-1);
    if (first === undefined || last === undefined) return [];
    const options = ['--raw', '--numstat', '-z', '-M', '--no-ext-diff', '--no-textconv', '--ignore-submodules=none'];
    const between = (await git(['rev-list', '--reverse', `${first}^..${last}`, '--']))?.trim().split('\n') ?? [];
    if (between.length === commits.length && between.every(sha => commits.includes(sha))) {
      const whole = await git(['diff', ...options, `${first}^`, last, '--']);
      if (whole !== undefined) return parseNumstat(whole);
    }
    const lists: (readonly ChangedFile[])[] = [];
    for (const sha of commits)
      lists.push(parseNumstat((await git(['show', '--format=', ...options, sha, '--'])) ?? ''));
    return together(lists);
  }

  /** What the lines of a small change say ({@link parseSaid}), commit by commit. */
  private async said(
    git: (args: readonly string[]) => Promise<string | undefined>,
    commits: readonly string[],
    files: readonly ChangedFile[],
  ): Promise<readonly string[]> {
    const speaking = files.filter(file => speaksInLines(file.path));
    if (speaking.length === 0 || speaking.reduce((sum, file) => sum + file.lines, 0) > MAX_SAID) return [];
    const paths = speaking.flatMap(file => (file.from === undefined ? [file.path] : [file.path, file.from]));
    const said: string[] = [];
    for (const sha of commits)
      said.push(
        ...parseSaid(
          (await git([
            ...['show', '--format=', '-U0', '-M', '--no-color', '--no-ext-diff', '--no-textconv', sha, '--'],
            ...paths.map(path => `:(top,literal)${path}`),
          ])) ?? '',
        ),
      );
    return said;
  }

  /** The files that are in no commit and were written since `start`; one outside the ferret's own folder has no time to look at. */
  private async editedSince(
    git: (args: readonly string[]) => Promise<string | undefined>,
    files: Pick<RootHandle, 'resolve' | 'lstat'>,
    prefix: string,
    start: number,
  ): Promise<readonly string[]> {
    const status = await git(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=all']);
    if (status === undefined) throw new NotNow('git could not say what is not committed');
    const edited: string[] = [];
    for (const path of parseStatus(status).slice(0, MAX_UNCOMMITTED)) {
      if (!path.startsWith(prefix)) continue;
      const at = files.resolve(path.slice(prefix.length));
      const leaf = at.ok ? await files.lstat(at.value).catch(() => undefined) : undefined;
      // A time nobody can read is not an old one: the file is named, and its ferret says whose it is.
      if (leaf === undefined || Math.floor(Date.parse(leaf.modified as string) / 1000) >= start) edited.push(path);
    }
    return edited;
  }

  /** One git child's output, `undefined` when git answered no. */
  private async git(folder: string, args: readonly string[]): Promise<string | undefined> {
    const done = await this.run(folder, args);
    return done.exitCode === 0 ? done.stdout : undefined;
  }

  /** One git child; a timeout or a git that cannot start is `NotNow`. */
  private async run(folder: string, args: readonly string[]): Promise<SpawnResult> {
    const done = await this.spawn
      .run('git', [...HARDENED_GIT_ARGUMENTS, '-C', folder, ...args], {
        env: gitEnvironment({}, false),
        timeout: milliseconds(GIT_TIMEOUT_MS),
        maxBytes: 4 * 1024 * 1024,
      })
      .catch((error: unknown) => {
        throw new NotNow(`git could not run: ${error instanceof Error ? error.message : String(error)}`);
      });
    if (done.exitCode === null) throw new NotNow('git took too long');
    return done;
  }
}
