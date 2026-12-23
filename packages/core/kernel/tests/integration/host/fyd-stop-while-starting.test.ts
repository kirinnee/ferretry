/**
 * The real `fyd` `main()` (a child process) told to stop while it is still starting. The installer does exactly this: it
 * starts `fyd` once to create the home, then stops it so the service manager owns it. A daemon that dies on that signal
 * leaves `state/kernel/fence-departed.dirty` behind, and every later start refuses every fenced file read for good.
 */
import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { testDaemon } from '../../../testing/test-daemon.ts';

const FYD = join(import.meta.dir, '../../../host/fyd.ts');
const parents: string[] = [];
afterEach(() => {
  for (const parent of parents.splice(0)) rmSync(parent, { recursive: true, force: true });
});

const logOf = (home: string): string => {
  const path = join(home, 'logs/fyd.log');
  return existsSync(path) ? readFileSync(path, 'utf8') : '';
};
const MOMENTS: readonly (readonly [string, (home: string) => boolean])[] = [
  ['its first private save, before it serves', home => existsSync(join(home, 'state/kernel'))],
  ['the line that says it serves, before its start checks end', home => logOf(home).includes('the daemon is serving')],
];
for (const [moment, reached] of MOMENTS) {
  test(`a stop at ${moment}, ends it cleanly with no unfinished save left`, async () => {
    const parent = mkdtempSync(join(tmpdir(), 'fyd-stop-'));
    parents.push(parent);
    const home = join(parent, 'home');
    const { XPC_SERVICE_NAME: _x, INVOCATION_ID: _i, FYD_TEST_TIMINGS: _t, ...rest } = process.env;
    const launch = testDaemon(FYD);
    const child = Bun.spawn([...launch.cmd], {
      env: { ...rest, FY_HOME: home, FY_PORT: '0', ...launch.env },
      stdout: 'ignore',
      stderr: 'ignore',
    });
    try {
      const deadline = Date.now() + 60_000;
      while (!reached(home) && child.exitCode === null && Date.now() < deadline) await Bun.sleep(1);
      expect(reached(home)).toBe(true);
      child.kill('SIGTERM');
      expect(await child.exited).toBe(0);
      expect(readdirSync(join(home, 'state/kernel')).filter(name => name.includes('.dirty'))).toEqual([]);
    } finally {
      child.kill('SIGKILL');
    }
  }, 90_000);
}
