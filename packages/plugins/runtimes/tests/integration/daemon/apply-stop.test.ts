/**
 * A DAEMON STOPPED IN THE MIDDLE OF A PUBLISH (measured 2026-12-23: after a restart every Claude Code start in auto mode was
 * refused for 20 to 32 s, "its auto launch could not be checked"). A login was added, the publish that gives it its runtime
 * was cut off by the stop, and the claim it left held the next daemon's publish up.
 *
 * The order is held here, never timed: the publish stops at the manifest, under its claim, until the test lets it go on. The
 * jobs run on the real JobRunner, stopped before the plugin as the host does it, over a clock that only the test moves.
 */
import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { RuntimeStartSource } from '@ferretry/core-ferrets/contract';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import { ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import type { RootHandle } from '@ferretry/kernel/contract';
import { fixedClock, testHost, type TestHost } from '@ferretry/kernel/testing';
import { LoginChanged } from '@ferretry/plugin-logins/contract';
import {
  fakeLoginChanges,
  fakeLoginEnvImport,
  fakeLogins,
  sampleLogin,
} from '@ferretry/plugin-logins/contract/testing';
import { JobRunner } from '../../../../../core/kernel/host/jobs.ts';
import { isOriginalsName } from '../../../daemon/adapters/mutation-journal.ts';
import { hostAssembly, runtimesDaemon } from '../../../daemon/index.ts';
import type { FleetManifest } from '../../../daemon/lib/manifest.ts';
import { settingsOwners } from '../../support/settings-owners.ts';
import { cleanupWorlds, fleetWorld } from '../../unit/support/fleet-world.ts';

setDefaultTimeout(60_000);

const hosts: TestHost[] = [];
const held: (() => void)[] = [];
afterEach(async () => {
  for (const free of held.splice(0)) free();
  for (const host of hosts.splice(0)) await host.stop();
  await cleanupWorlds();
});

/** The real Claude Code offers an auto check, so an auto start asks for the published row before anything else. */
class CheckedFerrets extends FakeFerrets {
  override harnessFacts(key: string) {
    const facts = super.harnessFacts(key);
    return facts === undefined ? undefined : { ...facts, checksAutoLaunch: true as const };
  }
}

const turn = async (): Promise<void> => await new Promise<void>(resolve => setImmediate(resolve));

/** The disk is given its time; the clock of the daemon stands still. */
const pause = async (): Promise<void> => await new Promise<void>(resolve => setTimeout(resolve, 500));
/** Whether it has ended by then. */
const ended = async (run: Promise<unknown>): Promise<boolean> =>
  await Promise.race([run.then(() => true), pause().then(() => false)]);

/** A computer with one login, `first`, whose runtime is published once the daemon has begun. */
async function computer() {
  const world = await fleetWorld();
  const clock = fixedClock();
  const known = ['first'];
  const logins = fakeLogins(known.map(id => sampleLogin(id)));
  const silent = { debug() {}, info() {}, warn() {}, error() {}, child: () => silent };
  /** Where a publish waits: at the manifest, the last file it writes. */
  const gate = { shut: false, reached: Promise.withResolvers<void>(), open: Promise.withResolvers<void>() };
  const roots = {
    ...world.roots,
    root: (name: Parameters<typeof world.roots.root>[0]): RootHandle => {
      const handle = world.roots.root(name);
      if (name !== 'fleet') return handle;
      return new Proxy(handle, {
        get(target, property) {
          const value: unknown = Reflect.get(target, property, target);
          if (typeof value !== 'function') return value;
          if (property !== 'publish') return value.bind(target);
          return async (...args: unknown[]) => {
            if (gate.shut && String(args[0]).endsWith('manifest.json')) {
              gate.reached.resolve();
              await gate.open.promise;
            }
            return await value.apply(target, args);
          };
        },
      });
    },
  };
  let runner = new JobRunner(clock, silent as never);
  let hooks: Record<string, unknown> = {};
  const daemon = runtimesDaemon(ctx => {
    runner = new JobRunner(clock, silent as never);
    const jobs = runner.portFor('runtimes');
    ctx.kernel.jobs.add = spec => jobs.add(spec);
    ctx.kernel.jobs.kick = id => jobs.kick(id);
    return hostAssembly({ ...ctx, kernel: { ...ctx.kernel, roots } } as never);
  });
  let host = await testHost({
    plugins: [
      ...settingsOwners(),
      {
        ...daemon,
        build(ctx) {
          const half = daemon.build?.(ctx as Parameters<NonNullable<typeof daemon.build>>[0]);
          if (half === undefined) throw new Error('the runtimes daemon has no build');
          hooks = half.hooks as Record<string, unknown>;
          return half;
        },
      },
    ],
    fakes: {
      ferrets: new CheckedFerrets(),
      logins,
      loginChanges: fakeLoginChanges(),
      loginEnvImport: fakeLoginEnvImport(),
      vault: new FakeVault(),
    },
    gate: new StandInAdmission(() => ownerStanding()),
    clock,
    config: { profiles: { mine: { contents: [] } } },
    ownerHome: world.person,
    executables: ['/fixture/bin/claude'],
    searchPath: '/fixture/bin',
    spawn: () => ({ exitCode: 0, signal: null, stdout: '', stderr: '' }) as never,
  });
  hosts.push(host);

  const manifest = async (): Promise<string | undefined> =>
    await readFile(join(world.fleet, 'manifest.json'), 'utf8').catch(() => undefined);
  const settled = async (): Promise<void> => {
    await runner.settle();
    await host.settle();
  };
  return {
    clock,
    /** The daemon's jobs begin, and the publish it does after its start ends (or waits for a claim). */
    begin: async (): Promise<void> => {
      runner.start();
      await turn();
      await clock.advance(0);
    },
    settled,
    add: (id: string): void => {
      known.push(id);
      logins.setLogins(known.map(login => sampleLogin(login)));
      host.emit(LoginChanged, { loginId: id as never, change: 'added' });
    },
    changed: (id: string) => host.emit(LoginChanged, { loginId: id as never, change: 'edited' }),
    /** The next publish waits at the manifest, under its claim. */
    hold: () => {
      gate.shut = true;
      const free = (): void => {
        gate.shut = false;
        gate.open.resolve();
      };
      held.push(free);
      return { reached: gate.reached.promise, free };
    },
    /** A person's Apply in Settings: `my-second` on the first login. */
    apply: async (): Promise<number> => {
      const { id } = (await host.request('POST', '/v1/runtimes/proposals', { body: { change: SECOND } })).json<{
        id: string;
      }>();
      return (await host.request('POST', `/v1/runtimes/proposals/${id}/apply`, { body: {} })).status;
    },
    /** As the host stops: the jobs first, then every plugin. */
    stop: async (): Promise<void> => {
      await runner.stop();
      await host.stop();
    },
    /** The daemon starts again on the same home. */
    again: async (): Promise<void> => {
      hosts.splice(hosts.indexOf(host), 1);
      host = await host.restart();
      hosts.push(host);
    },
    autoStart: async (runtime: string): Promise<string> => {
      const source = hooks['runtime.start:runtimes'] as RuntimeStartSource;
      const answer = await source.resolve(runtime, undefined, 'auto');
      return answer.ok ? 'started' : answer.sentence;
    },
    manifest,
    rows: async () => (JSON.parse((await manifest()) ?? '{"runtimes":[]}') as FleetManifest).runtimes.map(row => row.name),
    claims: async () => (await readdir(world.fleet)).filter(name => name.startsWith('.fy-fleet-apply')),
    /** What an apply moved aside to write over it, anywhere in the fleet folder: each is the only copy while it writes. */
    originals: async () =>
      (await readdir(world.fleet, { recursive: true })).filter(name => isOriginalsName(basename(name))),
    /** What a daemon that was killed in the middle of a publish leaves. */
    deadClaim: async (): Promise<void> => {
      const token = 'of-a-daemon-that-was-killed';
      await mkdir(join(world.fleet, '.fy-fleet-apply.lock'));
      await writeFile(
        join(world.fleet, '.fy-fleet-apply.lock', `claim-${token}.json`),
        JSON.stringify({ token, at: 1, run: 'ended' }),
      );
    },
  };
}

/** A person's change in Settings: one runtime more on the first login. */
const SECOND = {
  kind: 'runtime.put',
  name: 'my-second',
  credential: 'first',
  profile: 'mine',
  create: true,
  addAnother: true,
};

/** Who may be writing when the daemon stops, and the runtime that is new by it. */
const WRITERS: Record<string, { readonly write: (it: Awaited<ReturnType<typeof computer>>) => unknown; readonly runtime: string }> = {
  'a login that was added': { write: it => it.add('second'), runtime: 'second' },
  "a person's apply": { write: it => it.apply(), runtime: 'my-second' },
};

test.each(Object.entries(WRITERS))(
  'the stop waits for what is being written, and the next daemon starts it at once: %s',
  async (_who, { write, runtime }) => {
    const it = await computer();
    await it.begin();
    await it.settled();
    expect(await it.autoStart('first')).toBe('started');
    const writing = it.hold();
    const written = Promise.resolve(write(it));
    await writing.reached;
    expect(await it.claims()).toEqual(['.fy-fleet-apply.lock']);
    expect(await it.originals()).not.toEqual([]);

    const stop = it.stop();

    expect(await ended(stop)).toBe(false);
    writing.free();
    await stop;
    expect(await it.claims()).toEqual([]);
    expect(await it.originals()).toEqual([]);
    expect(await it.rows()).toContain(runtime);
    await written;
    await it.again();
    expect(await it.autoStart(runtime)).toBe('started');
  },
);

test('a publish that waits for the claim of a daemon that was killed does not hold the stop up', async () => {
  const it = await computer();
  await it.deadClaim();
  await it.begin();
  // It is waiting: the home has no manifest, and the claim is still the dead one's.
  expect(await ended(it.settled())).toBe(false);
  expect(await it.manifest()).toBeUndefined();

  // The clock stands still, so neither the jobs' 10 s nor the claim's 30 s can end it.
  expect(await ended(it.stop())).toBe(true);

  expect(await it.claims()).toEqual(['.fy-fleet-apply.lock']);
  expect(await it.manifest()).toBeUndefined();
});

test('what changes while the daemon stops begins no other apply, and is published at the next start', async () => {
  const it = await computer();
  await it.begin();
  await it.settled();
  const writing = it.hold();
  it.changed('first');
  it.add('second');
  await writing.reached;
  const stop = it.stop();
  expect(await ended(stop)).toBe(false);

  it.add('third');
  writing.free();
  await stop;
  const left = await it.manifest();
  it.changed('third');
  await pause();

  expect(await it.rows()).toEqual(['first', 'second']);
  expect(await it.manifest()).toBe(left);
  expect(await it.claims()).toEqual([]);
  await it.again();
  await it.begin();
  await it.settled();
  expect(await it.autoStart('third')).toBe('started');
});

test('nothing is being written: the stop needs no time', async () => {
  const it = await computer();
  await it.begin();
  await it.settled();

  expect(await ended(it.stop())).toBe(true);
});
