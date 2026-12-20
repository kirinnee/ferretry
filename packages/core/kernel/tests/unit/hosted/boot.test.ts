import { describe, expect, test } from 'bun:test';
import type { Manifest } from '../../../manifest/types.ts';
import { planLaunch } from '../../../host/hosted/lib/launch.ts';
import { declarationOf, hostedAtBoot } from '../../../host/hosted/lib/boot.ts';
import type { HostedAdapters } from '../../../host/hosted/lib/mount.ts';
import { TAILS_ROOTS_ENVIRONMENT, TAILS_STATE_ENVIRONMENT } from '../../../host/hosted/lib/mount.ts';
import { BUILD, clockAt, FakeSpawn, settle } from './rig.ts';

const NO_MASK = { read: async <T>(fn: (scope: never) => T | Promise<T>) => await fn({} as never) };
const manifest = (id: string, tail?: Manifest['tail'], permissions?: Manifest['permissions']): Manifest =>
  ({ id, ...(tail === undefined ? {} : { tail }), ...(permissions === undefined ? {} : { permissions }) }) as Manifest;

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
  probe: async () => undefined,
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

  test('a start that fails is said once, never thrown into the boot', async () => {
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
    expect(warned[0]).toContain('could not start');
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
