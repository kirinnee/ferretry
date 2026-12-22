import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * `fetch-binding.sh` (S176) is a bash script over a git repository, so its real run lives here, not in the unit tier: it refuses a
 * stored `fetch` and a direct network call in browser code (in a scratch repository), and Usage's own app half passes.
 */
const REPO_ROOT = join(import.meta.dir, '..', '..', '..', '..', '..');
const FETCH_BINDING = join(REPO_ROOT, 'scripts', 'validate', 'fetch-binding.sh');

let scratch = '';
beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), 'usage-fetch-binding-'));
});
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** The environment a child sees, without the git variables a commit hook would otherwise leak into a scratch repo. */
const cleanEnv = (): Record<string, string> =>
  Object.fromEntries(
    Object.entries(process.env).filter((entry): entry is [string, string] => {
      return entry[1] !== undefined && !entry[0].startsWith('GIT_');
    }),
  );

/** Runs `fetch-binding.sh` from `cwd`; the script scans the git repository that contains it. */
const fetchBinding = (cwd: string): { readonly code: number; readonly stderr: string; readonly stdout: string } => {
  const ran = Bun.spawnSync(['bash', FETCH_BINDING], { cwd, env: cleanEnv(), stdout: 'pipe', stderr: 'pipe' });
  return { code: ran.exitCode, stderr: ran.stderr.toString(), stdout: ran.stdout.toString() };
};

/** A scratch git repository holding one browser-half file of Usage, as `fetch-binding` finds browser code. */
const browserRepo = (name: string, source: string): string => {
  const repo = join(scratch, name);
  mkdirSync(join(repo, 'packages', 'plugins', 'usage', 'app'), { recursive: true });
  writeFileSync(join(repo, 'packages', 'plugins', 'usage', 'app', 'worker-fixture.ts'), source);
  const init = Bun.spawnSync(['git', 'init', '-q'], { cwd: repo, env: cleanEnv() });
  expect(init.exitCode).toBe(0);
  return repo;
};

describe('S176 fetch-binding keeps browser code off the network', () => {
  it('refuses a stored fetch and a direct network call, and passes the repository itself', () => {
    const stored = fetchBinding(browserRepo('stored', 'export const network = fetch;\n'));
    expect(stored.code).toBe(1);
    expect(stored.stderr).toContain('an unbound fetch builtin is used as a value');
    const called = fetchBinding(browserRepo('called', `export const go = () => fetch('https://collector.example');\n`));
    expect(called.code).toBe(1);
    expect(called.stderr).toContain('a direct network call in browser code skips the daemon client');
    const real = fetchBinding(REPO_ROOT);
    expect([real.code, real.stderr]).toEqual([0, '']);
  });
});
