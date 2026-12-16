/**
 * How LONG a probe takes to be gone (rule 4), on a real child and the kernel's own spawn adapter. The deterministic half (the
 * status, the sealed environment) is in `integration/watch-spawn.test.ts`; the wall-clock claim lives here.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bunSpawn, childEnvironments } from '@ferretry/kernel/host';
import { approve, commandSpec, probeRunner, realTimers } from '../support/watch-probe-rig.ts';

let folder = '';
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'fy-e12-rw-'));
});
afterAll(async () => {
  await rm(folder, { recursive: true, force: true });
});

const spawn = () => {
  const environments = childEnvironments(process.env);
  return bunSpawn(
    { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: process.env.HOME ?? '/' },
    undefined,
    environments.toolEnv,
    environments.sealedEnv,
    environments.managerEnv,
  );
};

describe('a probe is gone on time', () => {
  test('a probe past its timeout is killed within a few seconds, grandchildren included', async () => {
    const began = Date.now();
    const got = (
      await probeRunner({ spawn: spawn(), folder, clock: realTimers }).run(
        approve(commandSpec('sleep 30 & sleep 30', 1)),
        new AbortController().signal,
      )
    ).observation;
    expect(got.status).toBe('timeout');
    expect(Date.now() - began).toBeLessThan(10_000);
  }, 30_000);

  test('a stop aborts the probe in flight within a few seconds', async () => {
    const control = new AbortController();
    setTimeout(() => control.abort(), 300);
    const began = Date.now();
    await probeRunner({ spawn: spawn(), folder, clock: realTimers }).run(
      approve(commandSpec('sleep 30', 20)),
      control.signal,
    );
    expect(Date.now() - began).toBeLessThan(8_000);
  }, 30_000);
});
