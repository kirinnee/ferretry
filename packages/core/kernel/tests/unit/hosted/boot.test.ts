import { describe, expect, test } from 'bun:test';
import type { Manifest } from '../../../manifest/types.ts';
import { type LaunchPlan, planLaunch } from '../../../host/hosted/lib/launch.ts';
import { declarationOf, hostedAtBoot } from '../../../host/hosted/lib/boot.ts';
import type { HostedAdapters } from '../../../host/hosted/lib/mount.ts';
import type { HostedChild } from '../../../host/hosted/lib/supervisor.ts';
import { TAILS_ROOTS_ENVIRONMENT, TAILS_STATE_ENVIRONMENT } from '../../../host/hosted/lib/mount.ts';
import { BUILD, clockAt, FakeSpawn, settle } from './rig.ts';

const NO_MASK = { read: async <T>(fn: (scope: never) => T | Promise<T>) => await fn({} as never) };
const manifest = (id: string, tail?: Manifest['tail'], permissions?: Manifest['permissions']): Manifest =>
  ({ id, ...(tail === undefined ? {} : { tail }), ...(permissions === undefined ? {} : { permissions }) }) as Manifest;

/** A spawn port whose process cannot be ended: saying it should end throws. */
class UnendableSpawn extends FakeSpawn {
  override async start(plan: LaunchPlan): Promise<HostedChild> {
    const child = await super.start(plan);
    return {
      ...child,
      kill: () => {
        throw new Error('operation not permitted');
      },
    };
  }
}

const adapters = (spawn: FakeSpawn, folders: string[]): HostedAdapters => ({
  spawn,
  planner: (kind, environment) => async launched =>
    planLaunch({
      kind,
      launched,
      executable: ['/fyd'],
      product: 'fyd',
      platform: 'linux',
      userManager: false,
      environment: { PATH: '/bin', ...environment },
    }),
  build: BUILD,
  transcriptRoots: ['/h/.claude'],
  makeFolder: async path => void folders.push(path),
});

describe('what the owner may do with its hosted process', () => {
  test('its tail half names the host methods; only the permissions they need cross', () => {
    expect(declarationOf(manifest('ferrets'))).toEqual({ permissions: {} });
    expect(
      declarationOf(
        manifest('ferrets', { entry: 'tail/hosted.ts', hosts: 'tails', hostMethods: ['state.read'] }, {
          network: ['a.example'],
          spawn: [{ program: 'x' }],
        } as never),
      ),
    ).toEqual({
      hostMethods: ['state.read'],
      permissions: { network: ['a.example'], spawn: [{ program: 'x' }] },
    });
  });
});

describe('the Tail host at boot', () => {
  test('starts the one process the owner declares, in its own state folder, and the owner alone reaches it', async () => {
    const folders: string[] = [];
    const spawn = new FakeSpawn(() => undefined, false);
    const warned: string[] = [];
    const booted = hostedAtBoot(
      adapters(spawn, folders),
      [manifest('ferrets', { entry: 'tail/hosted.ts', hosts: 'tails' }), manifest('chat')],
      '/home/x',
      clockAt(),
      { warn: sentence => warned.push(sentence) },
      NO_MASK,
    );
    booted.start();
    await settle();
    expect(folders).toEqual(['/home/x/state/tails']);
    expect(spawn.starts[0]?.plan.env[TAILS_STATE_ENVIRONMENT]).toBe('/home/x/state/tails');
    expect(spawn.starts[0]?.plan.env[TAILS_ROOTS_ENVIRONMENT]).toBe('["/h/.claude"]');
    expect(booted.registry.portFor('ferrets' as never).peer('tails')).toBeDefined();
    expect(booted.registry.portFor('chat' as never).peer('tails')).toBeUndefined();
    const stopping = booted.stop();
    spawn.starts[0]?.exit('SIGKILL');
    await stopping;
    expect(warned).toEqual([]);
  });

  test('a folder failure is reported as a restarting host instead of escaping into boot', async () => {
    const warned: string[] = [];
    const failing = adapters(new FakeSpawn(() => undefined), []);
    const booted = hostedAtBoot(
      { ...failing, makeFolder: () => Promise.reject(new Error('read-only home')) },
      [manifest('ferrets', { entry: 'tail/hosted.ts', hosts: 'tails' })],
      '/home/x',
      clockAt(),
      { warn: sentence => warned.push(sentence) },
      NO_MASK,
    );
    booted.start();
    await settle();
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain('ended and is started again');
    const states: string[] = [];
    booted.registry.portFor('ferrets' as never).onState('tails', state => states.push(state));
    expect(states).toEqual(['restarting']);
    await booted.stop();
  });

  test('a parked host is said in the log and is a failing doctor row, a restarting one is a warning, a healthy one is neither', async () => {
    const warned: string[] = [];
    const clock = clockAt();
    const spawn = new FakeSpawn(started => void settle(2).then(() => started.exit(64)));
    const booted = hostedAtBoot(
      adapters(spawn, []),
      [manifest('ferrets', { entry: 'tail/hosted.ts', hosts: 'tails' })],
      '/home/x',
      clock,
      { warn: sentence => warned.push(sentence) },
      NO_MASK,
    );
    expect(booted.lines()).toEqual([]);
    booted.start();
    await settle(8);
    expect(booted.lines()).toMatchObject([{ plugin: 'ferrets', state: 'warn' }]);
    for (const wait of [1_000, 2_000]) {
      await clock.advance(wait);
      await settle(8);
    }
    expect(booted.lines()).toMatchObject([{ plugin: 'ferrets', state: 'fail', name: 'replies reader (fyd tails)' }]);
    expect(booted.lines()[0]?.detail).toContain('refused to start (64)');
    expect(warned).toHaveLength(3);
    for (const line of warned.slice(0, 2)) {
      expect(line).toContain('ended and is started again');
      expect(line).toContain('refused to start (64)');
    }
    expect(warned[2]).toContain('chats show no new replies');
    expect(warned[2]).toContain('tried again in 5 minutes');
    await booted.stop();
  });

  test('with no adapters, no owner or two owners, nothing starts and the port answers nothing', async () => {
    const warned: string[] = [];
    const spawn = new FakeSpawn(() => undefined);
    const own = manifest('ferrets', { entry: 'tail/hosted.ts', hosts: 'tails' });
    const clock = clockAt();
    const log = { warn: (sentence: string) => warned.push(sentence) };
    const none = hostedAtBoot(undefined, [own], '/h', clock, log, NO_MASK);
    const nobody = hostedAtBoot(adapters(spawn, []), [manifest('chat')], '/h', clock, log, NO_MASK);
    const two = hostedAtBoot(
      adapters(spawn, []),
      [own, manifest('other', { entry: 'x', hosts: 'tails' })],
      '/h',
      clock,
      log,
      NO_MASK,
    );
    for (const booted of [none, nobody, two]) {
      booted.start();
      await booted.stop();
      expect(booted.registry.portFor('ferrets' as never).peer('tails')).toBeUndefined();
    }
    await settle();
    expect(spawn.starts).toHaveLength(0);
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain('ferrets, other');
  });
});

describe('the Tail host while its owner is, or is not, serving (review round 1)', () => {
  const own = manifest('ferrets', { entry: 'tail/hosted.ts', hosts: 'tails' });
  const log = (warned: string[]) => ({ warn: (sentence: string) => warned.push(sentence) });

  test('a stop that comes while the state folder is still being made means the process never starts', async () => {
    let release!: () => void;
    const made = new Promise<void>(resolve => (release = resolve));
    const spawn = new FakeSpawn(() => undefined, false);
    const booted = hostedAtBoot(
      { ...adapters(spawn, []), makeFolder: () => made },
      [own],
      '/home/x',
      clockAt(),
      log([]),
      NO_MASK,
    );
    booted.start();
    await settle();
    const stopping = booted.stop();
    release();
    await stopping;
    await settle();
    expect(spawn.starts).toHaveLength(0);
  });

  test('an owner that is not serving starts nothing; it starts when it serves, and stops when it stops serving', async () => {
    let serving = false;
    const spawn = new FakeSpawn(() => undefined, false);
    const booted = hostedAtBoot(adapters(spawn, []), [own], '/home/x', clockAt(), log([]), NO_MASK, id => {
      expect(id).toBe('ferrets');
      return serving;
    });
    booted.start();
    await settle();
    expect(spawn.starts).toHaveLength(0);
    serving = true;
    booted.reconcile();
    await settle();
    expect(spawn.starts).toHaveLength(1);
    booted.reconcile();
    await settle();
    expect(spawn.starts).toHaveLength(1);
    serving = false;
    booted.reconcile();
    spawn.starts[0]?.exit('SIGKILL');
    await settle();
    expect(booted.registry.portFor('ferrets' as never).peer('tails')).toBeDefined();
    serving = true;
    booted.reconcile();
    await settle();
    expect(spawn.starts).toHaveLength(2);
    const stopping = booted.stop();
    spawn.starts[1]?.exit('SIGKILL');
    await stopping;
  });

  test('a reconcile before boot has started the host does nothing', async () => {
    const spawn = new FakeSpawn(() => undefined, false);
    const booted = hostedAtBoot(adapters(spawn, []), [own], '/home/x', clockAt(), log([]), NO_MASK, () => true);
    booted.reconcile();
    await settle();
    expect(spawn.starts).toHaveLength(0);
  });

  test('a process the host cannot end is said in the log with its error, not left as a failure nobody sees', async () => {
    // Arrange
    const warned: string[] = [];
    let serving = true;
    const spawn = new UnendableSpawn(() => undefined, false);
    const booted = hostedAtBoot(adapters(spawn, []), [own], '/home/x', clockAt(), log(warned), NO_MASK, () => serving);
    booted.start();
    await settle();

    // Act
    serving = false;
    booted.reconcile();
    await settle();

    // Assert
    expect(warned).toEqual(['the Tail host could not start or stop cleanly: Error: operation not permitted']);
    expect(spawn.starts).toHaveLength(1);
  });
});

test('a transient state folder failure follows the bounded supervisor restart path', async () => {
  const clock = clockAt();
  const spawn = new FakeSpawn(() => {});
  let attempts = 0;
  const booted = hostedAtBoot(
    {
      ...adapters(spawn, []),
      makeFolder: async () => {
        if (++attempts === 1) throw new Error('temporary disk failure');
      },
    },
    [manifest('ferrets', { entry: 'tail/hosted.ts', hosts: 'tails' })],
    '/h',
    clock,
    { warn: () => {} },
    NO_MASK,
  );
  booted.start();
  await settle();
  expect(spawn.starts).toHaveLength(0);
  await clock.advance(1_000);
  await settle();
  expect(spawn.starts).toHaveLength(1);
  await booted.stop();
});
