/** XX kernel.updateHost: the release, the executable facts, and one narrow detached launch. */
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import type { UpdateHostPort } from '../../../contract/ports.ts';
import { serviceOfCgroup, undeclaredUpdateHost, updateHostFor } from '../../../host/adapters/update-host.ts';
import { bootHost } from '../../../host/host.ts';
import { state } from '../../../host/index.ts';
import { realAdapters } from '../../../host/wiring.ts';
import { definePlugin, implementDaemon } from '../../../manifest/index.ts';
import { fixedClock } from '../../../testing/clock.ts';
import { testHost } from '../../../testing/index.ts';

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true });
});

const files = { report: 'update/report.json', log: 'update.log' };

const facts = {
  argv0: '/home/owner/.nix-profile/bin/fyd',
  execPath: '/nix/store/abc-ferretry/bin/fyd',
  main: '/$bunfs/root/fyd',
  workingDirectory: '/',
  platform: 'linux',
};

describe('the service a daemon runs in', () => {
  test('is the last name of the unified line, and only when that is a service', () => {
    const user = '/user.slice/user-1000.slice/user@1000.service';
    expect(serviceOfCgroup(`0::${user}/app.slice/fyd.service\n`)).toBe('fyd.service');
    expect(serviceOfCgroup(`0::${user}/app.slice/fy5.service\n`)).toBe('fy5.service');
    expect(serviceOfCgroup(`0::${user}/session.scope\n`)).toBeUndefined();
    expect(serviceOfCgroup('12:cpu:/fyd.service\n')).toBeUndefined();
  });
});

describe('XX kernel.updateHost', () => {
  test('the release, compiled, and the executable with its links resolved', async () => {
    const port = updateHostFor({
      home: '/home/owner/.ferretry',
      binary: 'fy',
      release: '5.0.0',
      process: facts,
      environment: {}, // not the process's: CI exports FY_UPDATE_CHECK=off, which would turn `checks` off
      resolveLink: async path => `${path}-resolved`,
      spawn: () => {
        throw new Error('no launch here');
      },
    })('updates', files);
    expect(port.release).toBe('5.0.0');
    expect(port.compiled).toBe(true);
    expect(port.checks).toBe(true);
    expect(await port.executable()).toEqual({ ...facts, resolvedExecPath: '/nix/store/abc-ferretry/bin/fyd-resolved' });
    const failing = updateHostFor({
      home: '/h',
      binary: 'fy',
      release: '5.0.0',
      process: { ...facts, main: '/src/fyd.ts' },
      environment: {},
      resolveLink: async () => {
        throw new Error('gone');
      },
    })('updates', files);
    expect(failing.compiled).toBe(false);
    expect(failing.checks).toBe(false);
    expect((await failing.executable()).resolvedExecPath).toBe(facts.execPath);
  });

  test('a target that is not a release number is refused without a launch', async () => {
    const launched: unknown[] = [];
    const port = updateHostFor({
      home: '/h',
      binary: 'fy',
      release: '5.0.0',
      process: facts,
      spawn: argv => launched.push(argv),
    })('updates', files);
    for (const bad of ['latest', '5.1', '5.1.0; rm -rf /', '--yes', '../5.1.0'])
      expect((await port.launchUpdate(bad)).kind).toBe('failed');
    expect(launched).toEqual([]);
  });

  test('the report and log sit under the plugin’s own state root, and a declared path with .. or * is refused with no launch', async () => {
    const launched: { argv: readonly string[]; logFile: string }[] = [];
    const make = (declared: { report: string; log: string }) =>
      updateHostFor({
        home: '/home/owner/.ferretry',
        binary: 'fy',
        release: '5.0.0',
        process: facts,
        spawn: (argv, options) => launched.push({ argv, logFile: options.logFile }),
      })('updates', declared);
    // the log directory is created for real, so run the good case under a throwaway home
    const root = await mkdtemp(`${tmpdir()}/update-root-`);
    roots.push(root);
    const good = updateHostFor({
      home: root,
      binary: 'fy',
      release: '5.0.0',
      process: facts,
      spawn: (argv, options) => launched.push({ argv, logFile: options.logFile }),
    })('updates', files);
    expect((await good.launchUpdate('5.1.0')).kind).toBe('started');
    expect(launched[0]?.argv.at(-1)).toBe(`${state.pluginStateRoot(root, 'updates')}/update/report.json`);
    expect(launched[0]?.logFile).toBe(`${state.pluginStateRoot(root, 'updates')}/update.log`);
    launched.length = 0;
    for (const bad of [
      { report: '../report.json', log: 'update.log' },
      { report: 'update/../../report.json', log: 'update.log' },
      { report: 'update/report.json', log: '*.log' },
      { report: 'update/*.json', log: 'update.log' },
    ]) {
      const port = make(bad);
      const answer = await port.launchUpdate('5.1.0');
      expect(answer.kind).toBe('failed');
      expect(answer).toMatchObject({ reason: expect.stringContaining('not one file inside its own state folder') });
      await expect(port.executable()).rejects.toThrow('state folder');
    }
    expect(launched).toEqual([]);
  });

  test('a plugin without permissions.updateHost gets facts that refuse and launches that fail', async () => {
    const seen: Record<string, UpdateHostPort> = {};
    const half = (id: string, updateHost?: true) =>
      implementDaemon(
        definePlugin({
          id,
          title: id,
          version: '5.0.0',
          api: 5,
          core: false,
          kinds: [],
          ...(updateHost === undefined ? {} : { permissions: { updateHost } }),
        }),
        {
          build: ctx => {
            seen[id] = ctx.kernel.updateHost;
            return {};
          },
        },
      );
    const stand = { ...undeclaredUpdateHost('x', '5.0.0'), launchUpdate: async () => ({ kind: 'started' as const }) };
    const host = await testHost({ plugins: [half('updates', true), half('other')], updateHost: stand });
    expect((await seen.updates?.launchUpdate('5.1.0'))?.kind).toBe('started');
    expect(await seen.other?.launchUpdate('5.1.0')).toEqual({
      kind: 'failed',
      reason: 'other did not declare permissions.updateHost.',
    });
    await expect(seen.other?.executable() ?? Promise.resolve()).rejects.toThrow('permissions.updateHost');
    await host.stop();
  });
});

describe("XX kernel.updateHost checks (FY_UPDATE_CHECK, today's update.ts: compiled AND not off)", () => {
  const check = (main: string, environment: Record<string, string | undefined>): boolean =>
    updateHostFor({
      home: '/h',
      binary: 'fy',
      release: '5.0.0',
      process: { ...facts, main },
      environment,
    })('updates', files).checks;
  test('a compiled build checks unless FY_UPDATE_CHECK is off', () => {
    expect(check('/$bunfs/root/fyd', {})).toBe(true);
    expect(check('/$bunfs/root/fyd', { FY_UPDATE_CHECK: 'on' })).toBe(true);
    expect(check('/$bunfs/root/fyd', { FY_UPDATE_CHECK: 'off' })).toBe(false);
  });
  test('a source run never checks, whatever the switch says', () => {
    expect(check('/src/fyd.ts', {})).toBe(false);
    expect(check('/src/fyd.ts', { FY_UPDATE_CHECK: 'on' })).toBe(false);
  });
  test('the stub a plugin without permissions.updateHost holds never checks', () => {
    expect(undeclaredUpdateHost('x', '5.0.0').checks).toBe(false);
  });
});

describe('XX kernel.updateHost launch: the report and log files', () => {
  test('a plugin that declares updateHost but not the report and log files is refused, not given a guessed path', async () => {
    const seen: Record<string, UpdateHostPort> = {};
    const bare = implementDaemon(
      definePlugin({
        id: 'updates',
        title: 'Updates',
        version: '5.0.0',
        api: 5,
        core: false,
        kinds: [],
        permissions: { updateHost: true },
      }),
      {
        build: ({ kernel }) => {
          seen.updates = kernel.updateHost;
          return {};
        },
      },
    );
    const root = await mkdtemp(`${tmpdir()}/update-undeclared-`);
    roots.push(root);
    const home = `${root}/home`;
    const outcome = await bootHost({
      home,
      version: '5.0.0',
      adapters: {
        ...realAdapters(home, () => {}, { binary: 'fy' }),
        clock: fixedClock(),
        homeLock: async () => ({ release: async () => {} }),
        updateHost: updateHostFor({ home, binary: 'fy', release: '5.0.0', process: facts }),
      },
      implementations: [bare],
    });
    try {
      if (outcome.kind !== 'running') throw new Error(outcome.sentence);
      expect(await seen.updates?.launchUpdate('5.1.0')).toEqual({
        kind: 'failed',
        reason: 'updates did not declare the state files report and log.',
      });
    } finally {
      if (outcome.kind === 'running') await outcome.host.stop();
    }
  });
});

describe('XX kernel.updateHost: the restart launch', () => {
  test("starts the client's own `daemon restart` beside the daemon, detached, in the plugin's log, with the home pinned", async () => {
    const root = await mkdtemp(`${tmpdir()}/update-restart-`);
    roots.push(root);
    const launched: { argv: readonly string[]; logFile: string; environment: Record<string, string | undefined> }[] =
      [];
    const port = updateHostFor({
      home: root,
      binary: 'fy',
      release: '5.0.0',
      process: facts,
      environment: { PATH: '/bin' },
      spawn: (argv, options) => launched.push({ argv, ...options }),
    })('updates', files);
    expect(await port.launchRestart()).toEqual({ kind: 'started' });
    expect(launched).toEqual([
      {
        argv: ['/home/owner/.nix-profile/bin/fy', 'daemon', 'restart'],
        logFile: `${state.pluginStateRoot(root, 'updates')}/update.log`,
        environment: { PATH: '/bin', FY_HOME: root },
      },
    ]);
  });

  test('a spawn that fails, an error that is not an Error, or a plugin without the permission launches nothing and says so', async () => {
    const root = await mkdtemp(`${tmpdir()}/update-restart-`);
    roots.push(root);
    const make = (spawn: () => number) =>
      updateHostFor({ home: root, binary: 'fy', release: '5.0.0', process: facts, spawn })('updates', files);
    expect(
      await make(() => {
        throw new Error('ENOENT: no fy');
      }).launchRestart(),
    ).toEqual({ kind: 'failed', reason: 'ENOENT: no fy' });
    expect(
      await make(() => {
        throw 'plain';
      }).launchRestart(),
    ).toEqual({ kind: 'failed', reason: 'plain' });
    expect(await undeclaredUpdateHost('other', '5.0.0').launchRestart()).toEqual({
      kind: 'failed',
      reason: 'other did not declare permissions.updateHost.',
    });
  });
});
