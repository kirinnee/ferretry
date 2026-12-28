import { gitEnvironment, HARDENED_GIT_ARGUMENTS } from '@ferretry/core-ferrets/contract';
import type { KernelPorts, RootHandle, SpawnResult } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import type { ChangedFile, RealChange } from '../lib/work/real-change.ts';

/** How long one git child may take: past it the answer is "not now", never "nothing changed". */
const GIT_TIMEOUT_MS = 10_000;
/** The newest entries of the folder's log that are read. A task that made more than this many is not told apart: `unread`. */
const LOG_ENTRIES = 400;
/** The most commits whose size is read; a tiny change has one or two. */
const MAX_COMMITS = 50;
/** The most uncommitted files whose time is looked at. */
const MAX_UNCOMMITTED = 200;
/** The most NEW uncommitted files whose lines are counted, one git child each; the ones after them count as files with no lines. */
const MAX_NEW_COUNTED = 20;
/** How every size is read. */
const SIZES = ['--numstat', '-z', '-M', '--no-ext-diff', '--no-textconv', '--ignore-submodules=none'] as const;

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

/** `git … --numstat -z`: `added TAB removed TAB path NUL`, and for a rename an empty path, then the old and the new name. */
export const parseNumstat = (text: string): readonly ChangedFile[] => {
  const files: ChangedFile[] = [];
  const fields = text.split(NUL);
  for (let at = 0; at < fields.length; at += 1) {
    const row = /^(\d+|-)\t(\d+|-)\t(.*)$/su.exec((fields[at] ?? '').replace(/^\n+/u, ''));
    if (row === null) continue;
    const count = (value: string | undefined): number => (value === undefined || value === '-' ? 0 : Number(value));
    const lines = count(row[1]) + count(row[2]);
    if (row[3] !== '') files.push({ path: row[3] as string, lines });
    else {
      files.push({ path: fields[at + 2] ?? '', from: fields[at + 1] ?? '', lines });
      at += 2;
    }
  }
  return files;
};

/** The same file in several commits is one file; its lines add up. */
const together = (lists: readonly (readonly ChangedFile[])[]): readonly ChangedFile[] => {
  const byPath = new Map<string, ChangedFile>();
  for (const file of lists.flat()) {
    const had = byPath.get(file.path);
    byPath.set(file.path, had === undefined ? file : { ...file, ...had, lines: had.lines + file.lines });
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

  /** The change in `folder` since `since` (an instant). `files` reaches the ferret's own folder, to look at the time of an edit. `counted`: with the lines of what is not committed. */
  async read(
    folder: string,
    since: string,
    linked: readonly string[],
    files: Pick<RootHandle, 'resolve' | 'lstat'>,
    counted = false,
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
      const begun = (await git(['rev-parse', '--verify', '--quiet', 'HEAD'])) !== undefined;
      const loose = counted ? await this.looseSizes(folder, prefix, uncommitted, begun, files, start) : {};
      if (!begun) return { kind: 'read', commits: [], files: [], uncommitted, ...loose, others: [] };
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
        if (sha !== undefined && !named.includes(sha)) named.push(sha);
      }
      const commits = named.length === 0 ? own : named;
      if (commits.length > MAX_COMMITS)
        return {
          kind: 'unread',
          lacks: 'log',
          why: `${String(commits.length)} commits were made since the task began`,
        };
      return {
        kind: 'read',
        commits,
        files: await this.sizes(git, commits),
        uncommitted,
        ...loose,
        ...(loose.gone === undefined
          ? {}
          : { gone: [...(await this.deletedBy(git, commits, files, prefix)), ...loose.gone] }),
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

  /** The files these commits changed: their one exact difference when nothing of others lies between them, else commit by commit. */
  private async sizes(
    git: (args: readonly string[]) => Promise<string | undefined>,
    commits: readonly string[],
  ): Promise<readonly ChangedFile[]> {
    const [first] = commits;
    const last = commits.at(-1);
    if (first === undefined || last === undefined) return [];
    const between = (await git(['rev-list', '--reverse', `${first}^..${last}`, '--']))?.trim().split('\n') ?? [];
    if (between.length === commits.length && between.every(sha => commits.includes(sha))) {
      const whole = await git(['diff', ...SIZES, `${first}^`, last, '--']);
      if (whole !== undefined) return parseNumstat(whole);
    }
    const lists: (readonly ChangedFile[])[] = [];
    for (const sha of commits) lists.push(parseNumstat((await git(['show', '--format=', ...SIZES, sha, '--'])) ?? ''));
    return together(lists);
  }

  /** The lines of the files that are in no commit: what git knows against the last commit, a new one against nothing. */
  private async looseSizes(
    folder: string,
    prefix: string,
    uncommitted: readonly string[],
    begun: boolean,
    files: Pick<RootHandle, 'resolve' | 'lstat'>,
    start: number,
  ): Promise<{ readonly loose?: readonly ChangedFile[]; readonly gone?: readonly string[] }> {
    const wanted = uncommitted.filter(path => !path.endsWith('/'));
    const text = begun && wanted.length > 0 ? await this.git(folder, ['diff', ...SIZES, 'HEAD', '--']) : '';
    if (text === undefined) throw new NotNow('git could not count what is not committed');
    const seen = parseNumstat(text);
    const known = seen.filter(file => wanted.includes(file.path));
    const others = seen.filter(file => !wanted.includes(file.path) && file.path.startsWith(prefix));
    const gone: ChangedFile[] = [];
    for (const file of others.slice(0, MAX_UNCOMMITTED))
      if (await this.deletedSince(files, file.path.slice(prefix.length), start)) gone.push(file);
    const fresh = wanted.filter(path => !known.some(file => file.path === path));
    const news: ChangedFile[] = [];
    for (const [at, path] of fresh.entries()) {
      // Two files that differ are exit 1, which is the answer here.
      const own =
        at < MAX_NEW_COUNTED
          ? await this.run(folder, ['diff', '--no-index', ...SIZES, '--', '/dev/null', path.slice(prefix.length)])
          : undefined;
      news.push({ path, lines: own === undefined ? 0 : (parseNumstat(own.stdout)[0]?.lines ?? 0) });
    }
    return { loose: [...known, ...gone, ...news], gone: gone.map(file => file.path) };
  }

  /** The files these commits deleted whole and nobody put back. A renamed one is not deleted. */
  private async deletedBy(
    git: (args: readonly string[]) => Promise<string | undefined>,
    commits: readonly string[],
    files: Pick<RootHandle, 'resolve' | 'lstat'>,
    prefix: string,
  ): Promise<readonly string[]> {
    if (commits.length === 0) return [];
    const said = await git(['show', '--format=', '--name-only', '-z', '-M', '--diff-filter=D', ...commits, '--']);
    const gone: string[] = [];
    for (const path of new Set((said ?? '').split(NUL).map(each => each.replace(/^\n+/u, '')))) {
      if (path === '' || !path.startsWith(prefix)) continue;
      const at = files.resolve(path.slice(prefix.length));
      if (!at.ok || (await files.lstat(at.value).catch(() => undefined)) === undefined) gone.push(path);
    }
    return gone;
  }

  /** A deleted file has no time of its own: its folder has, for that changed when the file went. A folder that is gone too counts. */
  private async deletedSince(
    files: Pick<RootHandle, 'resolve' | 'lstat'>,
    path: string,
    start: number,
  ): Promise<boolean> {
    const leafOf = async (each: string) => {
      const at = files.resolve(each);
      return at.ok ? await files.lstat(at.value).catch(() => undefined) : undefined;
    };
    if ((await leafOf(path)) !== undefined) return false;
    const folder = await leafOf(path.split('/').slice(0, -1).join('/') || '.');
    return folder === undefined || Math.floor(Date.parse(folder.modified as string) / 1000) >= start;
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
