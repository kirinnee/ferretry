import { chmod, cp, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { shedAmbientSession } from '../../../support/ambient-session.ts';

// A suite started without its tier's preload (`bun test tests/integration` from inside a package) must
// still never see the agent session it was started from. Idempotent: the preload, when present, shed it.
shedAmbientSession();

/**
 * Every integration test in this tier operates on throwaway repositories under the OS temp
 * directory. Nothing here may ever resolve a developer checkout or a real state home.
 */
const created: string[] = [];

/** Git for *fixture setup only* — never the adapter under test, so setup failures are loud. */
export async function setupGit(cwd: string, ...args: string[]): Promise<string> {
  const child = Bun.spawn(['git', ...args], {
    cwd,
    env: {
      PATH: process.env.PATH ?? '',
      HOME: cwd,
      GIT_CONFIG_SYSTEM: '/dev/null',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
      GIT_AUTHOR_NAME: 'Fixture',
      GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
      GIT_COMMITTER_NAME: 'Fixture',
      GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
      LC_ALL: 'C',
    },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  if (code !== 0) throw new Error(`fixture git ${args.join(' ')} failed: ${stderr.trim()}`);
  return stdout;
}

/** A temp directory that the suite deletes on teardown. */
export async function tempDirectory(label: string): Promise<string> {
  const directory = await realpath(await mkdtemp(path.join(tmpdir(), `fy-${label}-`)));
  created.push(directory);
  return directory;
}

export async function cleanupTempDirectories(): Promise<void> {
  while (created.length > 0) {
    const directory = created.pop();
    if (directory !== undefined) await rm(directory, { recursive: true, force: true });
  }
}

/** A directory holding a stub `git` executable, for driving timeout and failure paths. */
export async function stubGitDirectory(script: string): Promise<string> {
  const directory = await tempDirectory('stub-git');
  const executable = path.join(directory, 'git');
  await Bun.write(executable, script);
  await chmod(executable, 0o700);
  return directory;
}

export interface TempRepository {
  readonly root: string;
  readonly head: string;
}

/**
 * Fixture repositories are built ONCE per process (a handful of Git spawns) and copied per test: a spawn is the costly
 * part of a world, a copy of a few small files is not. A copy is an independent repository: its own objects, refs,
 * config and inodes. Nothing in a seed names its own path except the remote URL, which the copy rewrites.
 */
const seedDirectories: string[] = [];
process.once('exit', () => {
  for (const directory of seedDirectories) rmSync(directory, { recursive: true, force: true });
});
/** A seed outlives every file's teardown (bun runs the files of one run in one process): removed when the process exits. */
async function seedDirectory(label: string): Promise<string> {
  const directory = await realpath(await mkdtemp(path.join(tmpdir(), `fy-seed-${label}-`)));
  seedDirectories.push(directory);
  return directory;
}
const seeds = new Map<string, Promise<TempRepository & { readonly remote?: string }>>();
function seeded(key: string, build: () => Promise<TempRepository & { readonly remote?: string }>) {
  let seed = seeds.get(key);
  if (seed === undefined) {
    seed = build();
    seeds.set(key, seed);
  }
  return seed;
}

async function seedRepository(): Promise<TempRepository> {
  const root = await seedDirectory('repo');
  await setupGit(root, 'init', '-b', 'main', '--quiet');
  await Bun.write(path.join(root, 'README.md'), '# fixture\n');
  await setupGit(root, 'add', 'README.md');
  await setupGit(root, 'commit', '--quiet', '-m', 'chore: seed');
  const head = (await setupGit(root, 'rev-parse', 'HEAD')).trim();
  return { root, head };
}

/** A repository on `main` with one commit, no remote, and no global Git config in reach. */
export async function tempRepository(label = 'repo'): Promise<TempRepository> {
  const seed = await seeded('plain', seedRepository);
  const root = await tempDirectory(label);
  await cp(seed.root, root, { recursive: true });
  return { root, head: seed.head };
}

export interface TempRepositoryWithOrigin extends TempRepository {
  readonly remote: string;
}

/**
 * A repository on `main` that has pushed to a bare `origin` (with `refs/remotes/origin/HEAD` set), after one commit of
 * `gitignore` when given. Both folders are copies of a seed; only `origin`'s URL is rewritten to the copy of the bare one.
 */
export async function tempRepositoryWithOrigin(label: string, gitignore?: string): Promise<TempRepositoryWithOrigin> {
  const seed = (await seeded(`origin:${gitignore ?? ''}`, async () => {
    const base = await seedRepository();
    if (gitignore !== undefined) {
      await Bun.write(path.join(base.root, '.gitignore'), gitignore);
      await setupGit(base.root, 'add', '.gitignore');
      await setupGit(base.root, 'commit', '-qm', 'ignore generated directories');
    }
    const remote = await seedDirectory('origin');
    await setupGit(remote, 'init', '--bare', '--quiet', '-b', 'main');
    await setupGit(base.root, 'remote', 'add', 'origin', remote);
    await setupGit(base.root, 'push', '--quiet', 'origin', 'main');
    await setupGit(base.root, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
    return { root: base.root, head: (await setupGit(base.root, 'rev-parse', 'HEAD')).trim(), remote };
  })) as TempRepositoryWithOrigin;
  const root = await tempDirectory(label);
  const remote = await tempDirectory(`${label}-origin`);
  await cp(seed.root, root, { recursive: true });
  await cp(seed.remote, remote, { recursive: true });
  const config = path.join(root, '.git', 'config');
  await writeFile(config, (await readFile(config, 'utf8')).replaceAll(seed.remote, remote));
  return { root, head: seed.head, remote };
}

/** Adds a bare repository as `remoteName` and pushes `branch` to it. */
export async function tempRemote(repository: string, remoteName: string, branch: string): Promise<string> {
  const remote = await tempDirectory(`${remoteName}-remote`);
  await setupGit(remote, 'init', '--bare', '--quiet', '-b', 'main');
  await setupGit(repository, 'remote', 'add', remoteName, remote);
  await setupGit(repository, 'push', '--quiet', remoteName, branch);
  return remote;
}
