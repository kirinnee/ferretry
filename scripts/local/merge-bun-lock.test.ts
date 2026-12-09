import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

// scripts/local/merge-bun-lock.sh: `git merge` resolves a lockfile both sides changed by regenerating it for the merged
// package.json files. The packages here depend only on each other (`workspace:*`), so no registry is reached.
const DRIVER = join(import.meta.dir, 'merge-bun-lock.sh');

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true });
});

const sh = (cwd: string, command: string): { status: number | null; out: string } => {
  const run = spawnSync('bash', ['-c', command], {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@t',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@t',
    },
  });
  return { status: run.status, out: `${run.stdout}${run.stderr}` };
};
const put = (root: string, path: string, text: string): void => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
const pkg = (name: string, deps: Record<string, string> = {}): string =>
  `${JSON.stringify({ name, version: '1.0.0', dependencies: deps }, null, 2)}\n`;

/** A repo whose base commit holds packages a and b, and the lockfile bun writes for them. */
const repo = (withDriver: boolean): string => {
  const root = mkdtempSync(join(tmpdir(), 'fy-merge-bun-lock-'));
  roots.push(root);
  sh(root, 'git init -q -b main');
  put(
    root,
    'package.json',
    `${JSON.stringify({ name: 'root', private: true, workspaces: ['packages/*'] }, null, 2)}\n`,
  );
  put(root, 'packages/a/package.json', pkg('@t/a'));
  put(root, 'packages/b/package.json', pkg('@t/b', { '@t/a': 'workspace:*' }));
  put(root, '.gitattributes', 'bun.lock merge=bun-lock\n');
  if (withDriver) sh(root, `git config merge.bun-lock.driver '${DRIVER} %O %A %B'`);
  expect(sh(root, 'bun install --lockfile-only').status).toBe(0);
  sh(root, 'git add -A && git commit -q -m base');
  return root;
};
/** A branch that adds one workspace package depending on a. */
const addPackage = (root: string, branch: string, name: string): void => {
  sh(root, `git checkout -q -b ${branch} main`);
  put(root, `packages/${name}/package.json`, pkg(`@t/${name}`, { '@t/a': 'workspace:*' }));
  expect(sh(root, 'bun install --lockfile-only').status).toBe(0);
  sh(root, `git add -A && git commit -q -m ${name}`);
};

describe('the bun.lock merge driver', () => {
  test('without it, two branches that each add a workspace package conflict on the lockfile (the case it exists for)', () => {
    const root = repo(false);
    addPackage(root, 'one', 'n1');
    sh(root, 'git checkout -q main');
    addPackage(root, 'two', 'n2');
    const merged = sh(root, 'git merge one');
    expect(merged.status).not.toBe(0);
    expect(merged.out).toContain('CONFLICT (content): Merge conflict in bun.lock');
  });

  test('with it, the same merge succeeds and the lockfile is exactly what bun writes for the merged files', () => {
    const root = repo(true);
    addPackage(root, 'one', 'n1');
    sh(root, 'git checkout -q main');
    addPackage(root, 'two', 'n2');
    const merged = sh(root, 'git merge one -m merge');
    expect(merged.out).toContain('regenerated bun.lock');
    expect(merged.status).toBe(0);
    const lock = readFileSync(join(root, 'bun.lock'), 'utf8');
    expect(lock).toContain('@t/n1');
    expect(lock).toContain('@t/n2');
    expect(lock).not.toContain('<'.repeat(7)); // a conflict marker, built so this file holds none itself
    expect(sh(root, 'bun install --frozen-lockfile --lockfile-only').status).toBe(0);
    expect(sh(root, 'git status --porcelain').out).toBe('');
  });

  test('a package.json both sides changed in the same lines still stops as a conflict', () => {
    const root = repo(true);
    for (const [branch, dep] of [
      ['one', 'n1'],
      ['two', 'n2'],
    ] as const) {
      sh(root, 'git checkout -q main');
      sh(root, `git checkout -q -b ${branch}`);
      put(root, `packages/${dep}/package.json`, pkg(`@t/${dep}`));
      put(root, 'packages/a/package.json', pkg('@t/a', { [`@t/${dep}`]: 'workspace:*' }));
      expect(sh(root, 'bun install --lockfile-only').status).toBe(0);
      sh(root, `git add -A && git commit -q -m ${dep}`);
    }
    const merged = sh(root, 'git merge one');
    expect(merged.status).not.toBe(0);
    expect(merged.out).toContain('conflicts between the two sides');
  });
});
