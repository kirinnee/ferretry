/** `kernel.hostFacts.neutralLaunch()`: the absolute env and the daemon's ordinary variables, decided by the kernel, on the real filesystem. */
import { afterAll, describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodeHostFacts } from '../../../host/adapters/host-facts.ts';
import {
  ENV_PROGRAMS,
  neutralLaunchFactsFor,
  ORDINARY_VARIABLES,
  runnableFile,
  UNDECIDED_NEUTRAL_LAUNCH,
} from '../../../host/adapters/neutral-launch-facts.ts';

const scratch: string[] = [];
afterAll(async () => {
  for (const directory of scratch) await rm(directory, { recursive: true, force: true });
});

describe('the env the kernel finds', () => {
  test('is the first fixed path the process can run, found once, never on a PATH', async () => {
    const asked: string[] = [];
    const facts = neutralLaunchFactsFor({
      environment: { PATH: '/repo/bin' },
      runnable: async path => {
        asked.push(path);
        return path === '/bin/env';
      },
    });
    expect(ENV_PROGRAMS).toEqual(['/usr/bin/env', '/bin/env']);
    expect((await facts()).envProgram).toBe('/bin/env');
    expect((await facts()).envProgram).toBe('/bin/env');
    expect(asked).toEqual(['/usr/bin/env', '/bin/env']);
  });

  test('a machine with neither has none, and says so by leaving it out', async () => {
    const facts = await neutralLaunchFactsFor({ environment: {}, runnable: async () => false })();
    expect('envProgram' in facts).toBe(false);
    expect(await UNDECIDED_NEUTRAL_LAUNCH()).toEqual({ ordinary: {} });
  });

  test('a real file is runnable only as a file with the execute bit, links followed', async () => {
    const root = await mkdtemp(join(tmpdir(), 'fy-neutral-facts-'));
    scratch.push(root);
    const script = join(root, 'tool');
    await writeFile(script, '#!/bin/sh\n');
    await chmod(script, 0o755);
    const plain = join(root, 'plain');
    await writeFile(plain, 'x');
    await chmod(plain, 0o644);
    await mkdir(join(root, 'folder'));
    await symlink(script, join(root, 'link'));
    expect(await runnableFile(script)).toBe(true);
    expect(await runnableFile(join(root, 'link'))).toBe(true);
    if (process.getuid?.() !== 0) expect(await runnableFile(plain)).toBe(false);
    expect(await runnableFile(join(root, 'folder'))).toBe(false);
    expect(await runnableFile(join(root, 'missing'))).toBe(false);
  });

  test('on this machine the default probe finds a real env', async () => {
    const found = (await neutralLaunchFactsFor()()).envProgram;
    if (process.platform === 'linux' || process.platform === 'darwin') expect(ENV_PROGRAMS).toContain(found as string);
  });
});

describe('the ordinary variables', () => {
  test('ambient proxy credentials are never read into a host fact', async () => {
    // Arrange: a synthetic authenticated proxy, made at run time; reading it is itself a failure.
    const proxy = `http://${['fake-user', 'fake-password'].join(':')}@proxy.invalid:8080`;
    const environment: Record<string, string | undefined> = { LANG: 'C.UTF-8' };
    const names = [
      'HTTP_PROXY',
      'HTTPS_PROXY',
      'ALL_PROXY',
      'NO_PROXY',
      'http_proxy',
      'https_proxy',
      'all_proxy',
      'no_proxy',
    ];
    const read: string[] = [];
    for (const name of names)
      Object.defineProperty(environment, name, {
        get: () => {
          read.push(name);
          return proxy;
        },
      });
    // Act.
    const actual = await neutralLaunchFactsFor({ environment, runnable: async () => true })();
    // Assert: report booleans and names, never the synthetic credential itself.
    expect(read).toEqual([]);
    expect(JSON.stringify(actual).includes(proxy)).toBe(false);
    expect(actual.ordinary).toEqual({ LANG: 'C.UTF-8' });
  });

  test('only the named ones that are set and not empty, read each time, and nothing else of the environment', async () => {
    const environment: Record<string, string | undefined> = {
      LANG: 'C.UTF-8',
      USER: '',
      TZ: undefined,
      NODE_OPTIONS: '--require=./x',
      LD_PRELOAD: 'x.so',
      HOME: '/home/someone',
    };
    const facts = neutralLaunchFactsFor({ environment, runnable: async () => true });
    expect((await facts()).ordinary).toEqual({ LANG: 'C.UTF-8' });
    environment['TZ'] = 'UTC';
    const second = await facts();
    expect(second.ordinary).toEqual({ LANG: 'C.UTF-8', TZ: 'UTC' });
    expect(Object.isFrozen(second)).toBe(true);
    for (const owned of ['HOME', 'PATH', 'TMPDIR', 'NODE_OPTIONS', 'XDG_CONFIG_HOME', 'LD_PRELOAD'])
      expect(ORDINARY_VARIABLES).not.toContain(owned);
  });

  test('the host facts hold it, and a host never told how to decide has no env', async () => {
    const decided = nodeHostFacts({
      neutralLaunch: neutralLaunchFactsFor({ environment: { LANG: 'x' }, runnable: async () => true }),
    });
    expect(await decided.neutralLaunch()).toEqual({ envProgram: '/usr/bin/env', ordinary: { LANG: 'x' } });
    expect(await nodeHostFacts().neutralLaunch()).toEqual({ ordinary: {} });
  });
});
