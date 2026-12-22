/**
 * A test that starts a long-lived real `fyd` starts it through `testDaemon` (`testing/test-daemon.ts`), so the daemon runs
 * offline and dies with its test even when the test is killed before its teardown. Thirteen daemons that were not started
 * that way ran orphaned for a day and a half. `Bun.spawnSync` (`--check`, a refused boot) exits by itself and is not asked.
 */
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '../../../../../..');

/** Test files that name the daemon entry, do not use the helper and start something with an async spawn, each with its reason. */
const EXEMPT: Readonly<Record<string, string>> = {
  'packages/core/kernel/tests/integration/hosted/adapters.test.ts':
    'starts fyd as a hosted child word (Tail host) under the real HostedSupervisor, which the test stops; not a daemon',
  'packages/core/kernel/tests/integration/host/fyd-check.test.ts':
    'spawns only `--check`, which reports and exits by itself; async so that its cases run side by side, and each awaits the exit',
};

test('every test file that spawns the daemon entry asynchronously does it through testDaemon', () => {
  const offenders: string[] = [];
  for (const file of new Bun.Glob('packages/**/tests/**/*.{ts,tsx}').scanSync({ cwd: ROOT })) {
    if (file.includes('/node_modules/')) continue;
    const text = readFileSync(join(ROOT, file), 'utf8');
    if (!text.includes('host/fyd.ts')) continue;
    // `Bun.spawn(` and a bare `spawn(` start a child that outlives the call; `spawnSync(` waits for it.
    if (!/(?<![A-Za-z])(?:Bun\.)?spawn\(/u.test(text)) continue;
    if (text.includes('testDaemon(') || file in EXEMPT) continue;
    offenders.push(file);
  }
  expect(offenders).toEqual([]);
});
