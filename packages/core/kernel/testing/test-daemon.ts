/**
 * HOW A TEST STARTS A REAL `fyd`: one launch recipe for every spawner, so the daemon is offline and dies with the test.
 *
 * `testDaemon(fyd)` is the command and the environment to add: the offline guard preloaded (`offline-guard.ts`) and the
 * test's own pid named as the parent the daemon must not outlive. Spread the env over the daemon's own.
 */
import { join } from 'node:path';

const OFFLINE_GUARD = join(import.meta.dir, '../tests/support/offline-guard.ts');

export interface TestDaemonLaunch {
  readonly cmd: readonly string[];
  /** Add to the daemon's environment (`{ ...base, ...launch.env }`). */
  readonly env: Readonly<Record<string, string>>;
}

/** @param preloads further `bun --preload` modules a test needs at the process boundary. */
export function testDaemon(fyd: string, preloads: readonly string[] = []): TestDaemonLaunch {
  return {
    cmd: [process.execPath, ...[OFFLINE_GUARD, ...preloads].flatMap(path => ['--preload', path]), fyd],
    env: { FY_TEST_PARENT_PID: String(process.pid) },
  };
}
