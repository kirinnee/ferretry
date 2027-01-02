/**
 * The probe runner over the kernel's OWN spawn adapter and a real child (rules 3 and 4): a secret planted in the daemon's process
 * environment never reaches a probe, only the sealed allowlist does, and a probe past its timeout is killed.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bunSpawn, childEnvironments } from '@ferretry/kernel/host';
import { approve, commandSpec, probeRunner, realTimers } from '../support/watch-probe-rig.ts';

const PLANTED = 'FY_E12_PLANTED_SECRET';
const SEALED = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'TMPDIR', 'TERM'];

let folder = '';
const signal = new AbortController().signal;

/** The daemon as the host builds it: a process environment WITH a secret in it, and the host's own spawn adapter over it. */
const daemonSpawn = () => {
  const source = {
    ...process.env,
    [PLANTED]: 'hunter2-do-not-leak',
    GH_TOKEN: 'ghp_planted',
    HTTPS_PROXY: 'http://user:pw@proxy',
  };
  const environments = childEnvironments(source);
  return bunSpawn(
    { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: process.env.HOME ?? '/' },
    undefined,
    environments.toolEnv,
    environments.sealedEnv,
    environments.managerEnv,
  );
};

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'fy-e12-'));
});
afterAll(async () => {
  await rm(folder, { recursive: true, force: true });
});

describe('a probe never sees the daemon environment', () => {
  test('`env` in a probe prints only the sealed names: not the planted secret, a token or a proxy', async () => {
    const run = probeRunner({ spawn: daemonSpawn(), folder, clock: realTimers });
    const got = (await run.run(approve(commandSpec('env')), signal)).observation;
    expect(got.status).toBe('ok');
    const names = (got.text ?? '')
      .split('\n')
      .filter(line => line.includes('='))
      .map(line => line.slice(0, line.indexOf('=')));
    expect(got.text).not.toContain('hunter2');
    expect(names).not.toContain(PLANTED);
    expect(names).not.toContain('GH_TOKEN');
    expect(names).not.toContain('HTTPS_PROXY');
    // `sh` adds its own PWD/SHLVL/_; nothing from the daemon beyond the allowlist but the name that says whose a start in it is
    const extra = names.filter(name => !SEALED.includes(name) && !['PWD', 'SHLVL', '_', 'OLDPWD'].includes(name));
    expect(extra).toEqual(['FY_TERMINAL']);
  });

  test('the probe starts in the lead folder', async () => {
    const run = probeRunner({ spawn: daemonSpawn(), folder, clock: realTimers });
    const got = (await run.run(approve(commandSpec('pwd')), signal)).observation;
    expect((got.text ?? '').trim().endsWith(folder.split('/').at(-1) as string)).toBe(true);
  });
});

describe('a probe is bounded', () => {
  test('a probe past its timeout is killed, and the check is a timeout', async () => {
    const run = probeRunner({ spawn: daemonSpawn(), folder, clock: realTimers });
    const got = (await run.run(approve(commandSpec('sleep 30', 1)), signal)).observation;
    expect(got.status).toBe('timeout');
  });

  test('a child that exits non-zero is a reading (the exit code), and a command that prints the tail keeps it', async () => {
    const run = probeRunner({ spawn: daemonSpawn(), folder, clock: realTimers });
    const got = (
      await run.run(
        approve(commandSpec('head -c 40000 /dev/zero | tr "\\0" a; echo; echo ERROR-AT-END; exit 4')),
        signal,
      )
    ).observation;
    expect(got.exitCode).toBe(4);
    expect(got.truncated).toBe(true);
    expect(got.text).toContain('ERROR-AT-END');
  });

  test('a stop aborts the probe in flight', async () => {
    const run = probeRunner({ spawn: daemonSpawn(), folder, clock: realTimers });
    const control = new AbortController();
    const pending = run.run(approve(commandSpec('sleep 30', 20)), control.signal);
    setTimeout(() => control.abort(), 300);
    // a stop is not the time running out: the result is dropped by the timer, and says error
    expect((await pending).observation.status).toBe('error');
  });

  test('2 MiB of output with the marker at the END: ok, and the marker is in the text (a cap never kills the child)', async () => {
    const run = probeRunner({ spawn: daemonSpawn(), folder, clock: realTimers });
    const got = (
      await run.run(approve(commandSpec('head -c 2097152 /dev/zero | tr "\\0" x; echo; echo ERROR-AT-END', 10)), signal)
    ).observation;
    expect(got.status).toBe('ok');
    expect(got.exitCode).toBe(0);
    expect(got.truncated).toBe(true);
    expect(got.text).toContain('ERROR-AT-END');
  });

  test('a child killed by a signal is an error, not a timeout; a real timeout is still a timeout', async () => {
    const run = probeRunner({ spawn: daemonSpawn(), folder, clock: realTimers });
    expect((await run.run(approve(commandSpec('kill -9 $$')), signal)).observation.status).toBe('error');
    expect((await run.run(approve(commandSpec('sleep 30', 1)), signal)).observation.status).toBe('timeout');
  });
});
