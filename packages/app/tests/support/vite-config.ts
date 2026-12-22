/**
 * `vite.config.ts` for a unit file, loaded with the two build-stamp scripts it runs answered by the test.
 *
 * While the config loads it asks `scripts/ci/hosted-app-origin.sh` and `scripts/ci/build-time.sh` for the values it stamps
 * into `define`. A unit test starts no process, so `spawnSync` — the one way the config reaches them — is answered here, for
 * those two scripts only. What a unit case reads in the config (its plugin list) is the same whatever the stamps say.
 *
 * EVERY unit file that needs the config loads it through THIS. The unit tier runs its files in one process and a module is
 * evaluated once, so whichever of them runs first evaluates the config; and Bun's file order is not fixed (it follows earlier
 * run times where it has them). A file that imported the config directly would start the two scripts itself whenever it ran
 * first, and `scripts/test/unit-real-guard.ts` would refuse it.
 */
import { spyOn } from 'bun:test';
import type { SpawnSyncReturns } from 'node:child_process';
import { createRequire } from 'node:module';

/** The one way the config calls `spawnSync`: a script, no arguments, and `encoding: 'utf8'`, so its streams are text. */
type SpawnText = (command: string, options: { readonly encoding: 'utf8' }) => SpawnSyncReturns<string>;

export async function loadViteConfig(): Promise<typeof import('../../vite.config.ts').default> {
  const childProcess = createRequire(import.meta.url)('node:child_process') as { spawnSync: SpawnText };
  const answered: SpawnSyncReturns<string> = { status: 0, signal: null, output: [], stdout: '', stderr: '', pid: 0 };
  const stamp = spyOn(childProcess, 'spawnSync').mockImplementation(script => {
    if (/build-time\.sh$/u.test(script)) return { ...answered, stdout: '1761260800\n' };
    if (/hosted-app-origin\.sh$/u.test(script)) return { ...answered, stdout: 'https://app.example\n' };
    throw new Error(`a unit test starts no process: ${script}`);
  });
  try {
    return (await import('../../vite.config.ts')).default;
  } finally {
    stamp.mockRestore();
  }
}
