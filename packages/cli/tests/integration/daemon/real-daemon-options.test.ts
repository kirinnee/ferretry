import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DAEMON_RUNTIME_TUNING } from '../../../src/lib/daemon/runtime-tuning.ts';
import { bootRealDaemon, type RealDaemon } from '../support/real-daemon.ts';

/** The test support must start the daemon the way `fy` does: without its engine options a daemon needs far less memory. */
let daemon: RealDaemon;
beforeAll(async () => {
  daemon = await bootRealDaemon([]);
}, 120_000);
afterAll(async () => await daemon.dispose());

const engineOptions = (environment: string): Record<string, string> =>
  Object.fromEntries(
    environment
      .split('\0')
      .filter(line => line.startsWith('BUN_JSC_'))
      .map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
  );

describe('the daemon of the test support', () => {
  test.skipIf(process.platform !== 'linux')('starts with exactly the engine options of a real daemon', async () => {
    const run = JSON.parse(await readFile(join(daemon.home, 'run/daemon.json'), 'utf8')) as { pid: number };

    expect(engineOptions(await readFile(`/proc/${String(run.pid)}/environ`, 'utf8'))).toEqual({
      ...DAEMON_RUNTIME_TUNING,
    });
  });

  test('hands them to nothing a person or a ferret runs', async () => {
    const ran = await daemon.run('owner', ['env'], daemon.home);

    expect(ran.code).toBe(0);
    expect(ran.out).not.toContain('BUN_JSC_');
  });
});
