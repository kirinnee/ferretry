import { spawnSync } from 'node:child_process';

/**
 * The variables that make git act on ONE repository, taken from git itself (`git rev-parse --local-env-vars`) so a
 * newer git's additions arrive without an edit here. The fallback is that list as of git 2.4x, for a box where
 * the call fails.
 *
 * WHY. Git exports them to every hook (`GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, `GIT_COMMON_DIR`, …). A fixture
 * that inherits them and runs `git init`, `clone`, `commit` or `fetch --depth` acts on the CALLER'S repository, not the
 * throwaway it named: `git init` under `GIT_DIR=<repo>/.git/worktrees/<wt>` set `core.bare=true` in the shared
 * config, and fixture commits moved the shared `main`.
 */
const FALLBACK = [
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_CONFIG',
  'GIT_CONFIG_PARAMETERS',
  'GIT_CONFIG_COUNT',
  'GIT_OBJECT_DIRECTORY',
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_IMPLICIT_WORK_TREE',
  'GIT_GRAFT_FILE',
  'GIT_INDEX_FILE',
  'GIT_NO_REPLACE_OBJECTS',
  'GIT_REPLACE_REF_BASE',
  'GIT_PREFIX',
  'GIT_SHALLOW_FILE',
  'GIT_COMMON_DIR',
] as const;

let cached: readonly string[] | undefined;
export const localGitVars = (): readonly string[] => {
  if (cached) return cached;
  const asked = spawnSync('git', ['rev-parse', '--local-env-vars'], { encoding: 'utf8' });
  const names = asked.status === 0 ? asked.stdout.split('\n').filter(line => /^GIT_[A-Z_]+$/.test(line)) : [];
  cached = names.length > 0 ? names : FALLBACK;
  return cached;
};

/** `env` (default: this process's) without the variables that point git at one repository. Never mutates `env`. */
export const cleanGitEnv = (env: Record<string, string | undefined> = process.env): Record<string, string> => {
  const gone = new Set(localGitVars());
  return Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined && !gone.has(entry[0])),
  );
};
