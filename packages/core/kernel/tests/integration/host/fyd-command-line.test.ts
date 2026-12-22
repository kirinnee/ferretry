import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pkg from '../../../package.json' with { type: 'json' };

/**
 * The real `fyd` process answers its command line before anything with a side effect (the parser's answers are
 * `tests/unit/host/fyd-*.test.ts`'s): a query exits at once and creates no home, and `--config` is refused 64 by name.
 */
const FYD = join(import.meta.dir, '../../../host/fyd.ts');
const parents: string[] = [];
afterEach(() => {
  for (const parent of parents.splice(0)) rmSync(parent, { recursive: true, force: true });
});

function run(argv: readonly string[], env: Record<string, string> = {}) {
  const parent = mkdtempSync(join(tmpdir(), 'fyd-command-line-'));
  parents.push(parent);
  const home = join(parent, 'home');
  const child = Bun.spawnSync(['bun', FYD, ...argv], {
    env: { ...process.env, FY_HOME: home, ...env },
    timeout: 30_000,
  });
  return {
    code: child.exitCode,
    out: child.stdout.toString(),
    err: child.stderr.toString(),
    touched: existsSync(home),
  };
}

test('V-0513 V-0512 --version and --print-config answer, name where each value came from, and create no home', () => {
  const version = run(['--version']);
  expect(version.code).toBe(0);
  expect(version.out).toContain(pkg.version);
  expect(version.touched).toBe(false);

  const printed = run(['--print-config', '--host', '0.0.0.0']);
  expect(printed.code).toBe(0);
  expect(printed.out).toMatch(/home\s+\S+home\s+environment \(FY_HOME\)/);
  expect(printed.out).toMatch(/host\s+0\.0\.0\.0\s+flag \(--host\)/);
  expect(printed.touched).toBe(false);
});

test('V-0507 --config is refused 64 by name, saying 5.0 reads configuration from $FY_HOME/config/, and touches nothing', () => {
  const refused = run(['--config', '/nonexistent/daemon.json']);
  expect(refused.code).toBe(64);
  expect(refused.err).toContain('--config is not an option in 5.0');
  expect(refused.err).toContain('$FY_HOME/config/');
  expect(refused.touched).toBe(false);
});
