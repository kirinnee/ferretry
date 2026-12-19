import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { cleanGitEnv, localGitVars } from './git-env';

// The scripts and fixtures that run git on a throwaway repository must leave the CALLER'S repository alone when a hook
// has exported GIT_DIR / GIT_WORK_TREE / GIT_INDEX_FILE / GIT_COMMON_DIR for it. Each case makes a throwaway repository
// with a LINKED WORKTREE, points those variables at the worktree's gitdir (what a commit or push hook does), runs the
// script, and compares the repository's config, refs, shallow file and HEADs byte for byte before and after.
const ROOT = join(import.meta.dir, '..', '..');
const script = (path: string): string => join(ROOT, path);
const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]): string => {
  const done = spawnSync(
    'git',
    [
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@t',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.hooksPath=/dev/null',
      ...args,
    ],
    { cwd, encoding: 'utf8', env: cleanGitEnv() },
  );
  if (done.status !== 0) throw new Error(`git ${args.join(' ')}: ${done.stderr}`);
  return done.stdout;
};
const put = (path: string, text: string): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};

interface Throwaway {
  readonly repo: string;
  /** The linked worktree: where the hooked command runs. */
  readonly worktree: string;
  /** The variables a hook exports for it. */
  readonly hook: Record<string, string>;
  readonly state: () => Record<string, string | null>;
}
/** A repository with one commit and a linked worktree, and a `file://` remote that holds the same history. */
const throwaway = (): Throwaway => {
  const root = mkdtempSync(join(tmpdir(), 'fy-git-env-'));
  made.push(root);
  const repo = join(root, 'repo');
  const worktree = join(root, 'wt');
  mkdirSync(repo);
  git(repo, 'init', '--quiet', '-b', 'main');
  git(repo, 'commit', '--quiet', '--allow-empty', '-m', 'one');
  git(repo, 'worktree', 'add', '--quiet', worktree, '-b', 'feature');
  const gitdir = join(repo, '.git', 'worktrees', 'wt');
  const read = (path: string): string | null => (existsSync(path) ? readFileSync(path, 'utf8') : null);
  return {
    repo,
    worktree,
    hook: {
      GIT_DIR: gitdir,
      GIT_WORK_TREE: worktree,
      GIT_INDEX_FILE: join(gitdir, 'index'),
      GIT_COMMON_DIR: join(repo, '.git'),
    },
    state: () => ({
      config: read(join(repo, '.git', 'config')),
      refs: git(repo, 'show-ref'),
      shallow: read(join(repo, '.git', 'shallow')),
      headMain: read(join(repo, '.git', 'HEAD')),
      headWorktree: read(join(gitdir, 'HEAD')),
      worktreeConfig: read(join(gitdir, 'config.worktree')),
    }),
  };
};
const hooked = (box: Throwaway, command: string[], env: Record<string, string> = {}, cwd = box.worktree) =>
  spawnSync(command[0] as string, command.slice(1), {
    cwd,
    encoding: 'utf8',
    env: { ...cleanGitEnv(), ...box.hook, GIT_CONFIG_GLOBAL: '/dev/null', ...env },
  });

test("quick-part format: the snapshot is its own repository, the caller's is untouched", () => {
  const box = throwaway();
  // The stub stands where the real pre-commit runner is, and records which repository its cwd resolves to.
  put(
    join(box.worktree, 'scripts/ci/pre-commit.sh'),
    '#!/usr/bin/env bash\ngit rev-parse --absolute-git-dir >"${FY_PROOF}"\n',
  );
  chmodSync(join(box.worktree, 'scripts/ci/pre-commit.sh'), 0o755);
  put(join(box.worktree, '.pre-commit-config.yaml'), 'repos: []\n');
  put(join(box.worktree, '.gitignore'), 'node_modules\n');
  put(join(box.worktree, 'node_modules/.bin/biome'), '#!/usr/bin/env bash\n');
  chmodSync(join(box.worktree, 'node_modules/.bin/biome'), 0o755);
  const proof = join(dirname(box.repo), 'proof');
  const before = box.state();
  const done = hooked(box, ['bash', script('scripts/ci/quick-part.sh'), 'format'], { FY_PROOF: proof });
  expect(done.stderr).toBe('');
  expect(done.status).toBe(0);
  expect(box.state()).toEqual(before);
  expect(readFileSync(proof, 'utf8').trim()).toMatch(/\/fy-.*\/\.git$|\.git$/);
  expect(readFileSync(proof, 'utf8')).not.toContain(box.repo);
});

test('swept.sh: the command it runs inherits no variable that names a repository', () => {
  const box = throwaway();
  put(join(box.worktree, 'package.json'), '{ "name": "throwaway" }\n');
  mkdirSync(join(box.worktree, 'packages'));
  // Its exit sweep runs the sweepers from the repository it stands in, so the throwaway borrows this one's.
  symlinkSync(join(ROOT, 'scripts'), join(box.worktree, 'scripts'));
  const done = hooked(box, ['bash', script('scripts/test/swept.sh'), 'env']);
  expect(done.status).toBe(0);
  const names = done.stdout.split('\n').map(line => line.split('=')[0] as string);
  for (const name of localGitVars()) expect(names).not.toContain(name);
  expect(names).not.toContain('GIT_DIR');
});

test('check-base.sh outside GitHub Actions: says it skipped, fetches nothing', () => {
  const box = throwaway();
  git(box.repo, 'remote', 'add', 'origin', `file://${box.repo}`);
  const before = box.state();
  const sha = git(box.repo, 'rev-parse', 'HEAD').trim();
  const done = hooked(box, ['bash', script('scripts/ci/check-base.sh')], {
    GITHUB_ACTIONS: '',
    FY_PR_BASE_SHA: sha,
    FY_DEFAULT_BRANCH: 'main',
  });
  expect(done.status).toBe(0);
  expect(done.stdout).toContain('check-base: not GitHub Actions; no fetch');
  expect(box.state()).toEqual(before);
});

test('scope-fetch.sh outside GitHub Actions: says it skipped, fetches nothing', () => {
  const box = throwaway();
  git(box.repo, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
  git(box.repo, 'remote', 'add', 'origin', `file://${box.repo}`);
  const before = box.state();
  const sha = git(box.repo, 'rev-parse', 'HEAD').trim();
  const done = hooked(box, ['bash', script('scripts/ci/scope-fetch.sh')], {
    GITHUB_ACTIONS: '',
    FY_SCOPE_EVENT: 'pull_request',
    FY_SCOPE_BASE_REF: 'rebuild/5.0-after',
    FY_SCOPE_BASE_SHA: sha,
    FY_SCOPE_HEAD_SHA: sha,
  });
  expect(done.status).toBe(0);
  expect(done.stdout).toContain('scope: not GitHub Actions; no fetch');
  expect(box.state()).toEqual(before);
});

test('cleanGitEnv drops every repository-locating variable and keeps the rest', () => {
  const kept = { PATH: '/bin', GIT_CONFIG_GLOBAL: '/x/gitconfig', HOME: '/h' };
  const poisoned = {
    ...kept,
    GIT_DIR: '/r/.git',
    GIT_WORK_TREE: '/r',
    GIT_INDEX_FILE: '/r/.git/index',
    GIT_COMMON_DIR: '/r/.git',
  };
  expect(cleanGitEnv(poisoned)).toEqual(kept);
  expect(poisoned.GIT_DIR).toBe('/r/.git');
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY'])
    expect(localGitVars()).toContain(name);
});

// The two fixtures that spread `process.env` into their git calls: one narrow test of each, run as a child under the hook
// variables, because their whole files take several seconds.
const fixture = (box: Throwaway, file: string, name: string) =>
  hooked(box, ['bun', 'test', script(file), '-t', name], {}, ROOT);
test("pre-push-fresh.test.ts: its sandbox clones leave the caller's repository alone", () => {
  const box = throwaway();
  const before = box.state();
  const done = fixture(
    box,
    'scripts/validate/pre-push-fresh.test.ts',
    'a branch with nothing new on its base is allowed',
  );
  expect(done.stderr).toContain('1 pass');
  expect(box.state()).toEqual(before);
});
test("check-base.test.ts: its remotes and candidates leave the caller's repository alone", () => {
  const box = throwaway();
  const before = box.state();
  const done = fixture(
    box,
    'scripts/ci/check-base.test.ts',
    'a pull request: the base list rejects an added exemption',
  );
  expect(done.stderr).toContain('1 pass');
  expect(box.state()).toEqual(before);
});
