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
} from '../../lib/rebuild/tries.ts';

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
/** 0: a real folder with something in it. 1: an empty one, a link to a folder elsewhere, or none. 2: it cannot be read. */
const HOLDS_FILES = '[ -L "$1" ] && exit 1; [ -d "$1" ] || exit 1; seen=$(ls -A -- "$1") || exit 2; [ -n "$seen" ]';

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
  /** Whether a folder (never a link to one elsewhere) stands at this path, with anything in it. One that cannot be read is an error. */
  holdsFiles(path: string): Promise<Result<boolean, string>>;
  /** Takes away the git of a repository that stands at this path in the folder, and nothing else of it. */
  dropInnerGit(path: string): Promise<void>;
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
    dropInnerGit: async path => {
      try {
        await host.spawn.run('sh', ['-c', 'rm -rf -- "$1"', 'sh', `./${path}/.git`], {
          cwd: cwd as never,
          sealed: true,
        });
      } catch {
        // one that stays is met again by the next look, which says so
      }
    },
    holdsFiles: async path => {
      try {
        const seen = await host.spawn.run('sh', ['-c', HOLDS_FILES, 'sh', `./${path}`], {
          cwd: cwd as never,
          sealed: true,
        });
        if (seen.exitCode === 0 || seen.exitCode === 1) return ok(seen.exitCode === 0);
        return err(`${path} could not be read (${seen.stderr.trim().slice(0, 300) || 'no words'})`);
      } catch (error) {
        return err(`${path} could not be read (${String(error).slice(0, 300)})`);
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

const listed = (out: string): readonly string[] => out.split('\0').filter(each => each !== '');
const asList = (paths: readonly string[]): string => paths.map(path => `${path}\0`).join('');

/** One git call whose failure is said in the words of what was asked. `fine`: the codes that are answers. */
const asked = async (
  git: TryGit,
  what: string,
  args: readonly string[],
  more?: Parameters<TryGit['call']>[1],
  fine: readonly number[] = [0],
): Promise<Result<string, string>> => {
  const answer = await git.call(args, more);
  return answer.code !== null && fine.includes(answer.code)
    ? ok(answer.out)
    : err(`${what} (git: ${answer.err.trim().slice(0, 300) || 'no words'})`);
};

/** The untracked repositories in the folder, against the index of `env`: git names them with a slash at the end and lists no file of theirs. */
const untrackedRepositories = async (
  git: TryGit,
  env: Readonly<Record<string, string>>,
): Promise<Result<readonly string[], string>> => {
  const args = ['ls-files', '-z', '--others', '--exclude-standard', '--', '.', CHECKS_EXCLUDE];
  const others = await asked(git, 'the new files could not be listed', args, { env });
  return others.ok ? ok(listed(others.value).flatMap(path => (path.endsWith('/') ? [path.slice(0, -1)] : []))) : others;
};

/** The links to commits of other repositories an index holds: the path, and the commit it names. */
const linksIn = async (
  git: TryGit,
  env: Readonly<Record<string, string>>,
): Promise<Result<ReadonlyMap<string, string>, string>> => {
  const held = await asked(git, 'the links could not be listed', ['ls-files', '-z', '--stage'], { env });
  if (!held.ok) return held;
  const rows = listed(held.value).filter(row => row.startsWith('160000 '));
  return ok(new Map(rows.map(row => [row.slice(row.indexOf('\t') + 1), row.split(' ')[1] ?? ''] as const)));
};

/** The sub-modules the project declares, by their path. */
const declaredModules = async (git: TryGit): Promise<ReadonlySet<string>> => {
  const args = ['config', '-z', '--file', '.gitmodules', '--get-regexp', '^submodule\\..*\\.path$'];
  const declared = await git.call(args);
  return new Set(listed(declared.out).map(row => row.slice(row.indexOf('\n') + 1)));
};

/** The commit a repository inside the folder stands on; `undefined` when the place has no git (or no commit) of its own. */
const standsOn = async (git: TryGit, place: string): Promise<string | undefined> => {
  const answer = await git.call(['-C', `./${place}`, 'rev-parse', '--show-cdup', '--verify', 'HEAD^{commit}']);
  // Its own top is said as an empty line; a folder that only lies in ours answers the way up.
  const [up, commit] = answer.out.split('\n');
  return answer.code === 0 && up === '' ? commit : undefined;
};

/**
 * A sub-module stays the link it is, so work inside it would go with the folder. It is never taken in and never lost in silence: with
 * changes, or on a commit nobody else has, the folder cannot be saved, and the sentence says what to do.
 */
const moduleIsSafe = async (git: TryGit, base: string, place: string): Promise<Result<void, string>> => {
  const holds = await git.holdsFiles(place);
  if (!holds.ok) return holds;
  // Nobody fetched it (or it was taken out): there is nothing in it.
  if (!holds.value) return ok(undefined);
  const todo = 'push that work to its own project, or take it out, and start again';
  const commit = await standsOn(git, place);
  if (commit === undefined)
    return err(`the sub-module ${place} holds files but no git of its own, and this loop cannot keep them: ${todo}`);
  const args = ['-C', `./${place}`, 'status', '--porcelain', '-z', '--untracked-files=all', '--ignore-submodules=none'];
  const changed = await asked(git, `the sub-module ${place} could not be read`, args);
  if (!changed.ok) return changed;
  if (changed.value !== '')
    return err(`files inside the sub-module ${place} were changed, and this loop cannot keep them: ${todo}`);
  const was = await git.call(['rev-parse', '--verify', '--quiet', `${base}:${place}`]);
  if (was.code === 0 && was.out.trim() === commit) return ok(undefined);
  const shared = await git.call([
    '-C',
    `./${place}`,
    'for-each-ref',
    '--count=1',
    '--contains',
    commit,
    'refs/remotes',
  ]);
  return shared.code === 0 && shared.out.trim() !== ''
    ? ok(undefined)
    : err(`the sub-module ${place} stands on a commit that is only here, and this loop cannot keep it: ${todo}`);
};

/**
 * The folders whose files git would not take: the untracked repositories, and the links that are no declared sub-module and whose folder
 * holds anything. That folder needs no git of its own any more: a builder often deletes it after the link was committed, and git then says
 * nothing of the files. A link nobody fetched (an empty folder) and a symlink are no such folder.
 */
const repositoriesIn = async (git: TryGit, base: string, index: string): Promise<Result<readonly string[], string>> => {
  const env = { GIT_INDEX_FILE: index };
  const found = await untrackedRepositories(git, env);
  if (!found.ok) return found;
  const links = await linksIn(git, env);
  if (!links.ok) return links;
  if (found.value.length === 0 && links.value.size === 0) return ok([]);
  const modules = await declaredModules(git);
  const taken: string[] = [];
  for (const place of [...found.value, ...links.value.keys()]) {
    if (modules.has(place)) {
      const safe = await moduleIsSafe(git, base, place);
      if (!safe.ok) return safe;
      continue;
    }
    const holds = links.value.has(place) ? await git.holdsFiles(place) : ok(true);
    if (!holds.ok) return holds;
    if (holds.value) taken.push(place);
  }
  return ok(taken);
};

/**
 * The files of a repository inside the folder, by their path in the FOLDER, and of every repository inside that one. They are listed with
 * the folder's own git directory and an index that is not there, so whatever the inner git holds counts for nothing (its own rule files
 * are read only to list no `node_modules`). Then the folder's git judges each path as in an ordinary folder: the top rules, a rule file on
 * the way, the owner's own rules.
 */
const filesIn = async (git: TryGit, dir: string, place: string): Promise<Result<readonly string[], string>> => {
  const none = `${dir}/fy-loop-index-none`;
  const names = await asked(
    git,
    `the files in ${place} could not be listed`,
    ['-C', `./${place}`, 'ls-files', '-z', '--others', '--exclude-per-directory=.gitignore'],
    { env: { GIT_INDEX_FILE: none, GIT_DIR: dir, GIT_WORK_TREE: `${git.cwd}/${place}` } },
  );
  if (!names.ok) return names;
  const paths = listed(names.value).map(name => `${place}/${name}`);
  if (paths.length === 0) return ok([]);
  const judged = await asked(
    git,
    `the ignore rules for ${place} could not be read`,
    ['check-ignore', '--no-index', '-z', '--stdin'],
    { env: { GIT_INDEX_FILE: none }, stdin: asList(paths) },
    // 1: none of them is ignored.
    [0, 1],
  );
  if (!judged.ok) return judged;
  const ignored = new Set(listed(judged.value));
  const files: string[] = [];
  for (const path of paths) {
    if (ignored.has(path)) continue;
    const deeper = path.endsWith('/') ? await filesIn(git, dir, path.slice(0, -1)) : ok([path]);
    if (!deeper.ok) return deeper;
    for (const file of deeper.value) files.push(file);
  }
  return ok(files);
};

/** Puts everything that stands in the folder into the private index; answers the repositories inside it that came in as files. */
const fill = async (
  git: TryGit,
  base: string,
  dir: string,
  index: string,
): Promise<Result<readonly string[], string>> => {
  const env = { GIT_INDEX_FILE: index };
  const inside = await repositoriesIn(git, base, index);
  if (!inside.ok) return inside;
  const without = inside.value.map(path => `:(exclude,literal)${path}`);
  const added = await git.must(['add', '-A', '--', '.', CHECKS_EXCLUDE, ...without], { env });
  if (!added.ok) return added;
  const taken: string[] = [];
  for (const place of inside.value) {
    const files = await filesIn(git, dir, place);
    if (!files.ok) return files;
    const freed = await git.must(['update-index', '--force-remove', '--', place], { env });
    if (!freed.ok) return freed;
    if (files.value.length === 0) continue;
    const args = ['update-index', '--add', '--remove', '-z', '--stdin'];
    const put = await asked(git, `the files of ${place} could not be taken`, args, { env, stdin: asList(files.value) });
    if (!put.ok) return put;
    taken.push(place);
  }
  return ok(taken);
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
 * A repository that stands inside the folder comes in exactly as the same files would without its git (`inside` names it). Git alone
 * would keep only a link to a commit nobody else has, and the files would go with the folder; without a commit of its own it would refuse
 * the whole folder. A sub-module the project declares stays a link; work inside it is an error that says so.
 */
export const snapshotTree = async (
  git: TryGit,
  base: string,
): Promise<Result<{ readonly tree: string; readonly inside: readonly string[] }, string>> => {
  const dir = await git.must(['rev-parse', '--absolute-git-dir']);
  if (!dir.ok) return dir;
  return await onPrivateIndex(git, dir.value, async index => {
    const env = { GIT_INDEX_FILE: index };
    const read = await git.must(['read-tree', 'HEAD'], { env });
    if (!read.ok) return read;
    const filled = await fill(git, base, dir.value, index);
    if (!filled.ok) return filled;
    const forced = await git.call(['ls-files', '-z', '--cached', '--ignored', '--exclude-standard']);
    if (forced.code !== 0) return err(`the staged files could not be read (${forced.err.trim().slice(0, 300)})`);
    if (forced.out !== '') {
      const taken = await git.must(['update-index', '--add', '--remove', '-z', '--stdin'], { env, stdin: forced.out });
      if (!taken.ok) return taken;
    }
    const tree = await git.must(['write-tree'], { env });
    return tree.ok ? ok({ tree: tree.value, inside: filled.value }) : tree;
  });
};

/** The words of a commit, and which of its folders were repositories of their own: only their files are kept, never their history. */
export const withInside = (message: string, inside: readonly string[]): string =>
  [
    message,
    ...inside.map(
      place =>
        `The files of ${place.replace(/\s+/gu, ' ')}, a git repository of its own, are here as files; its history is not kept.`,
    ),
  ].join('\n\n');

/** How deep repositories may stand in each other before the folder is left as it is. */
const MAX_DEPTH = 32;

/**
 * Takes away what is not tracked and what the rules of the commit that stands there do not hide (`node_modules` stays). A repository inside
 * the folder is made an ordinary folder first, so the same stays and the same goes as in any other. Cleaned twice: the first time takes the
 * rule files the builder made, and what only they hid would otherwise be in the next build.
 */
const clear = async (git: TryGit): Promise<Result<void, string>> => {
  for (let depth = 0; ; depth += 1) {
    const inside = await untrackedRepositories(git, {});
    if (!inside.ok) return inside;
    if (inside.value.length === 0) break;
    if (depth === MAX_DEPTH) return err(`the git of ${inside.value[0] ?? ''} could not be taken away`);
    for (const place of inside.value) await git.dropInnerGit(place);
  }
  for (const _pass of ['what is new', 'what only a new rule hid']) {
    const clean = await git.must(['clean', '-fd']);
    if (!clean.ok) return clean;
  }
  return ok(undefined);
};

/** Puts each fetched sub-module back on the commit the folder's index names: a reset of the folder leaves them where they stand. */
const alignModules = async (git: TryGit): Promise<Result<void, string>> => {
  const links = await linksIn(git, {});
  if (!links.ok) return links;
  if (links.value.size === 0) return ok(undefined);
  const modules = await declaredModules(git);
  for (const [place, commit] of links.value) {
    if (!modules.has(place)) continue;
    const now = await standsOn(git, place);
    if (now === undefined || now === commit) continue;
    const back = await git.must(['-C', `./${place}`, 'checkout', '--force', '--detach', commit]);
    if (!back.ok) return back;
  }
  return ok(undefined);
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
  const cleared = await clear(git);
  return cleared.ok ? await alignModules(git) : cleared;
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
