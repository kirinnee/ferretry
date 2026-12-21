/** The shared test Chromium of a bare `bun test` that is killed with SIGKILL ends, with every process it started. */
import { afterEach, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dir, '../../../..');
let base = '';

/** Every process whose command line names a file under this test's own folder. */
const holding = (): number[] =>
  Bun.spawnSync(['ps', '-A', '-ww', '-o', 'pid=,args='])
    .stdout.toString()
    .split('\n')
    .filter(line => line.includes(`--user-data-dir=${base}/`))
    .map(line => Number(line.trim().split(/\s+/u, 1)[0]));

const until = async (what: () => boolean, withinMs: number): Promise<boolean> => {
  for (const end = Date.now() + withinMs; Date.now() < end; ) {
    if (what()) return true;
    await Bun.sleep(100);
  }
  return what();
};

afterEach(() => {
  for (const pid of holding().filter(each => each > 1)) process.kill(pid, 'SIGKILL');
  rmSync(base, { recursive: true, force: true });
});

test('a killed test run leaves no Chromium behind', async () => {
  base = mkdtempSync(join(tmpdir(), 'kr-'));
  const ready = join(base, 'ready');
  const suite = spawn(
    process.execPath,
    ['test', '--config=bunfig.int.toml', './packages/app/tests/integration/fixtures/killed-run.ts'],
    {
      cwd: ROOT,
      stdio: 'ignore',
      env: { ...process.env, TMPDIR: base, FY_TEST_TMP_BASE: base, FY_TEST_READY_FILE: ready },
    },
  );
  expect(await until(() => existsSync(ready), 60_000)).toBe(true);
  expect(holding().length).toBeGreaterThan(0);

  suite.kill('SIGKILL');

  expect(await until(() => holding().length === 0, 30_000)).toBe(true);
}, 120_000);
