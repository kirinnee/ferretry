/**
 * GIT FOR TRIES: one literal-argument git call in one folder (never a shell), and the few git steps every part of a try is made of.
 * Every call is sealed (the nine inherited names only), takes no hook, signs nothing and never asks a question, because the folder
 * belongs to the loop and a commit hook or a signing key of the lead's must neither stop it nor run on its files.
 */
import { err, milliseconds, ok, type Result } from '@ferretry/std';
import type { Clock, SpawnPort } from '@ferretry/kernel/contract';
import {
  CHECKS_EXCLUDE,
  commitRef,
  identityEnv,
  parseCommit,
  refRoot,
  sameCommit,
  type CommitFacts,
  type RunName,
} from './tries.ts';

const SAFE = [
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'commit.gpgsign=false',
  '-c',
  'tag.gpgsign=false',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'gc.auto=0',
] as const;

const GIT_MS = 120_000;
const GIT_OUTPUT_BYTES = 16 * 1024 * 1024;

interface GitAnswer {
  readonly code: number | null;
  readonly out: string;
  readonly err: string;
}

export interface TryGit {
  /** Where it runs. */
  readonly cwd: string;
  /** The raw answer: a non-zero code is an answer here, not a failure. */
  call(
    args: readonly string[],
    more?: { readonly env?: Readonly<Record<string, string>>; readonly stdin?: string },
  ): Promise<GitAnswer>;
  /**
   * Takes away one file of this folder's own git directory: a private index THIS code made, or a lock a killed git left (`when old`: only
   * one that has not been touched for a minute). Never another file.
   */
  forget(path: string, when?: 'when old'): Promise<void>;
  /** The output (trimmed), or the sentence git said. */
  must(
    args: readonly string[],
    more?: { readonly env?: Readonly<Record<string, string>>; readonly stdin?: string },
  ): Promise<Result<string, string>>;
}

export type GitHost = { readonly spawn: SpawnPort; readonly clock: Clock };

export const tryGit = (host: GitHost, cwd: string): TryGit => {
  const call: TryGit['call'] = async (args, more) => {
    try {
      const done = await host.spawn.run('git', [...SAFE, ...args], {
        cwd: cwd as never,
        sealed: true,
        env: { GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', ...more?.env },
        ...(more?.stdin === undefined ? {} : { stdin: more.stdin }),
        timeout: milliseconds(GIT_MS),
        maxBytes: GIT_OUTPUT_BYTES,
      });
      return { code: done.exitCode, out: done.stdout, err: done.stderr };
    } catch (error) {
      return { code: null, out: '', err: String(error) };
    }
  };
  return {
    cwd,
    call,
    forget: async (path, when) => {
      const remove =
        when === undefined ? 'rm -f -- "$1"' : 'find "$1" -maxdepth 0 -type f -mmin +1 -exec rm -f -- {} \\;';
      try {
        await host.spawn.run('sh', ['-c', remove, 'sh', path], { cwd: cwd as never, sealed: true });
      } catch {
        // a file that cannot be taken away stays; the next call meets it again and says so
      }
    },
    must: async (args, more) => {
      const answer = await call(args, more);
      return answer.code === 0
        ? ok(answer.out.trim())
        : err(`git ${args[0] ?? ''} failed (${answer.err.trim().slice(0, 300) || 'no words'})`);
    },
  };
};

/** The commit a name stands for, or `undefined`. */
export const resolveCommit = async (git: TryGit, name: string): Promise<string | undefined> => {
  const answer = await git.call(['rev-parse', '--verify', '--quiet', `${name}^{commit}`]);
  return answer.code === 0 ? answer.out.trim() : undefined;
};

export const treeOf = async (git: TryGit, name: string): Promise<Result<string, string>> =>
  await git.must(['rev-parse', '--verify', `${name}^{tree}`]);

/** One private index of the folder; `place` is '' for the folder itself, else a repository inside it. */
interface Shelf {
  readonly git: TryGit;
  readonly dir: string;
  readonly place: string;
  readonly index: string;
}

/**
 * A git call on a shelf. A repository inside the folder is read with the folder's OWN git directory and that place as the work tree: so
 * its files become files of the loop, whatever its own git holds, and the ignore rules at the top of the project count there too.
 */
const onShelf = async (
  { git, dir, place, index }: Shelf,
  args: readonly string[],
): Promise<Result<string, string>> => {
  const answer =
    place === ''
      ? await git.call(args, { env: { GIT_INDEX_FILE: index } })
      : await git.call(['-C', place, '-c', `core.excludesFile=${git.cwd}/.gitignore`, ...args], {
          env: { GIT_INDEX_FILE: index, GIT_DIR: dir, GIT_WORK_TREE: `${git.cwd}/${place}` },
        });
  if (answer.code === 0) return ok(answer.out);
  const where = place === '' ? '' : ` in ${place}`;
  return err(`git ${args[0] ?? ''}${where} failed (${answer.err.trim().slice(0, 300) || 'no words'})`);
};

const listed = (out: string): readonly string[] => out.split('\0').filter(each => each !== '');

/**
 * The repositories that stand inside a shelf's place (a generator's own `git init`, a clone), by their path in it: the untracked ones git
 * names with a slash at the end, and the ones a commit already holds as a link. A sub-module the project declares stays a link.
 */
const repositoriesIn = async (shelf: Shelf): Promise<Result<readonly string[], string>> => {
  const { git, place } = shelf;
  const others = await onShelf(shelf, ['ls-files', '-z', '--others', '--exclude-standard', '--', '.', CHECKS_EXCLUDE]);
  if (!others.ok) return others;
  const held = await onShelf(shelf, ['ls-files', '-z', '--stage']);
  if (!held.ok) return held;
  const links = listed(held.value).flatMap(row => (row.startsWith('160000 ') ? [row.slice(row.indexOf('\t') + 1)] : []));
  const found = listed(others.value).flatMap(path => (path.endsWith('/') ? [path.slice(0, -1)] : []));
  if (links.length === 0) return ok(found);
  const inside = place === '' ? [] : ['-C', place];
  const declared = await git.call([...inside, 'config', '-z', '--file', '.gitmodules', '--get-regexp', '^submodule\\..*\\.path$']);
  const modules = new Set(listed(declared.out).map(row => row.slice(row.indexOf('\n') + 1)));
  for (const link of links) {
    if (modules.has(link)) continue;
    // A link whose folder is empty (nobody fetched it) is no repository here: there is nothing to take, and it stays as it is.
    const top = await git.call([...inside, '-C', link, 'rev-parse', '--show-cdup']);
    if (top.code === 0 && top.out.trim() === '') found.push(link);
  }
  return ok(found);
};

/** Puts everything that stands in the shelf's place into its index. */
const fill = async (shelf: Shelf): Promise<Result<void, string>> => {
  const repositories = await repositoriesIn(shelf);
  if (!repositories.ok) return repositories;
  const without = repositories.value.map(path => `:(exclude,literal)${path}`);
  const added = await onShelf(shelf, ['add', '-A', '--', '.', CHECKS_EXCLUDE, ...without]);
  if (!added.ok) return added;
  for (const path of repositories.value) {
    const tree = await onPrivateIndex(shelf.git, shelf.dir, async index => {
      const inner: Shelf = { ...shelf, index, place: shelf.place === '' ? path : `${shelf.place}/${path}` };
      const filled = await fill(inner);
      return filled.ok ? await onShelf(inner, ['write-tree']) : filled;
    });
    if (!tree.ok) return tree;
    const freed = await onShelf(shelf, ['update-index', '--force-remove', '--', path]);
    if (!freed.ok) return freed;
    const taken = await onShelf(shelf, ['read-tree', `--prefix=${path}/`, tree.value.trim()]);
    if (!taken.ok) return taken;
  }
  return ok(undefined);
};

const onPrivateIndex = async <Value>(
  git: TryGit,
  dir: string,
  work: (index: string) => Promise<Result<Value, string>>,
): Promise<Result<Value, string>> => {
  const index = `${dir}/fy-loop-index-${crypto.randomUUID()}`;
  const made = await work(index);
  await git.forget(index);
  await git.forget(`${index}.lock`);
  return made;
};

/**
 * The tree of everything in the folder now: the folder's OWN commit (`HEAD`, so a file the builder committed with `git add -f` is
 * in it although a rule ignores it), plus every change and new file the ignore rules do not hide. It is built in a private index file
 * of the folder, one for each call, so the lead's index, branch and files are never touched and two calls never meet. A file the builder
 * staged with `git add -f` and did not commit is in no commit, and no rule lets it through: the folder's own index names it.
 *
 * A repository that stands inside the folder comes in as its FILES. Git alone would keep only a link to a commit nobody else has, and
 * the files would go with the folder; without a commit of its own it would refuse the whole folder.
 */
export const snapshotTree = async (git: TryGit): Promise<Result<string, string>> => {
  const dir = await git.must(['rev-parse', '--absolute-git-dir']);
  if (!dir.ok) return dir;
  return await onPrivateIndex(git, dir.value, async index => {
    const env = { GIT_INDEX_FILE: index };
    const read = await git.must(['read-tree', 'HEAD'], { env });
    if (!read.ok) return read;
    const filled = await fill({ git, dir: dir.value, place: '', index });
    if (!filled.ok) return filled;
    const forced = await git.call(['ls-files', '-z', '--cached', '--ignored', '--exclude-standard']);
    if (forced.code !== 0) return err(`the staged files could not be read (${forced.err.trim().slice(0, 300)})`);
    if (forced.out !== '') {
      const taken = await git.must(['update-index', '--add', '--remove', '-z', '--stdin'], { env, stdin: forced.out });
      if (!taken.ok) return taken;
    }
    return await git.must(['write-tree'], { env });
  });
};

/**
 * Puts the folder back on `sha`: first off any branch the builder switched to (a reset on a branch would move the LEAD's branch),
 * then the files, then what is not tracked (ignored files such as node_modules stay). The caller has saved what stood there, so a merge
 * the builder left half done is thrown away. An `index.lock` older than a minute was left by a git that was killed: it is taken away once
 * and the reset tried again. A younger one may belong to a process that outlived its ferret, so the caller is told and asks again later.
 */
export const resetTo = async (git: TryGit, sha: string): Promise<Result<void, string>> => {
  const locked = async (args: readonly string[]): Promise<Result<string, string>> => {
    const done = await git.must(args);
    if (done.ok || !done.error.includes('index.lock')) return done;
    const dir = await git.must(['rev-parse', '--absolute-git-dir']);
    if (!dir.ok) return done;
    await git.forget(`${dir.value}/index.lock`, 'when old');
    return await git.must(args);
  };
  const off = await locked(['checkout', '--force', '--detach']);
  if (!off.ok) return off;
  const back = await locked(['reset', '--hard', sha]);
  if (!back.ok) return back;
  // Two `f`: a repository inside the folder goes as well. Its files are in what the caller saved, and left here it would be in the next build.
  const clean = await git.must(['clean', '-ffd']);
  return clean.ok ? ok(undefined) : clean;
};

const identityOf = async (git: TryGit): Promise<{ readonly name: string; readonly email: string }> => {
  const name = await git.call(['config', '--get', 'user.name']);
  const email = await git.call(['config', '--get', 'user.email']);
  return { name: name.code === 0 ? name.out.trim() : '', email: email.code === 0 ? email.out.trim() : '' };
};

/** Writes a commit object (no ref, no hook, no signature), as the lead's own identity at the injected time. */
export const writeCommit = async (git: TryGit, host: GitHost, facts: CommitFacts): Promise<Result<string, string>> => {
  const env = identityEnv(await identityOf(git), host.clock.nowMs());
  const parents = facts.parents.flatMap(parent => ['-p', parent]);
  return await git.must(['commit-tree', facts.tree, ...parents, '-F', '-'], { env, stdin: `${facts.message}\n` });
};

/**
 * The commit of `facts`, kept under a ref of the run. Asked again for the same files, parents and words it answers the one made
 * before, never a twin; so a restart that asks twice gets one commit.
 */
export const keepCommit = async (
  git: TryGit,
  host: GitHost,
  run: RunName,
  facts: CommitFacts,
): Promise<Result<string, string>> => {
  const kept = await git.must(['for-each-ref', '--format=%(objectname)', `${refRoot(run)}/commit`]);
  if (!kept.ok) return kept;
  for (const sha of kept.value.split('\n').filter(line => line !== '')) {
    const text = await git.must(['cat-file', 'commit', sha]);
    if (text.ok && sameCommit(parseCommit(text.value), facts)) return ok(sha);
  }
  const made = await writeCommit(git, host, facts);
  if (!made.ok) return made;
  const ref = await git.must(['update-ref', commitRef(run, made.value), made.value, '']);
  return ref.ok ? made : ref;
};
