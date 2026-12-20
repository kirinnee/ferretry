import { expect, test } from 'bun:test';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FencedPath, SpawnPort, SpawnResult } from '@ferretry/kernel/contract';
import { bunSpawn } from '@ferretry/kernel/host';
import { HostPrograms } from '../../daemon/adapters/host-programs.ts';
import { HostCodexProbe } from '../../daemon/adapters/probe.ts';
import { launchProbeCases } from '../support/launch-probe.cases.ts';
import { realClock } from '../support/ports.ts';

launchProbeCases();

test('the plugin abort signal ends a real pending version child', async () => {
  const home = await mkdtemp(join(tmpdir(), 'codex-probe-stop-'));
  const binary = join(home, 'codex');
  const controller = new AbortController();
  const hostSpawn = bunSpawn({ PATH: process.env.PATH ?? '/usr/bin:/bin' });
  let notify!: () => void;
  const started = new Promise<void>(resolve => {
    notify = resolve;
  });
  let child: Promise<SpawnResult> | undefined;
  const asked: string[] = [];
  const spawn = {
    run: (program, args, options) => {
      asked.push(program);
      const pending = hostSpawn.run(program, args, options);
      if (program === binary) {
        child = pending;
        notify();
      }
      return pending;
    },
  } satisfies Pick<SpawnPort, 'run'>;
  try {
    await writeFile(binary, '#!/bin/sh\nexec sleep 60\n');
    await chmod(binary, 0o700);
    const port = spawn as SpawnPort;
    const probe = new HostCodexProbe(port, new HostPrograms(port), home as FencedPath, undefined, controller.signal);
    await probe.launchVersion(binary, realClock());
    await started;
    const count = asked.length;
    controller.abort();
    const result = await child;
    expect(result?.exitCode).toBeNull();
    expect(result?.signal).toBe('SIGTERM');
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(asked).toHaveLength(count);
  } finally {
    controller.abort();
    await child;
    await rm(home, { recursive: true, force: true });
  }
});
