import { describe, expect, test } from 'bun:test';
import { device, ferret, testHost } from '@ferretry/kernel/testing';
import { definePlugin, implementDaemon, type DaemonContext } from '@ferretry/kernel/manifest';
import { LaunchParts, type LaunchPartSource } from '@ferretry/core-ferrets/contract';
import { NixFactsSchema, SHELL_CODES, SHELLS_LOCKS, ShellsPort, ShellListSchema } from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';
import { shellsRoutes } from '../../daemon/lib/routes.ts';
import manifest from '../../manifest.ts';
import { flakeFacts, HASH_A, REV_A, shellsHarness } from './support.ts';
import type { ApiRequest, CallContext } from '@ferretry/kernel/contract';

const nixPresent = (args: readonly string[]) => ({
  exitCode: 0,
  signal: null,
  stderr: '',
  stdout: args.includes('--version') ? 'nix (Nix) 2.24.1' : '{}',
});

describe('shells on the test host', () => {
  test('nix present or absent is reported by GET /v1/shells/nix', async () => {
    const present = await testHost({ plugins: [daemon], spawn: (_p, args) => nixPresent(args) });
    const facts = (await present.request('GET', '/v1/shells/nix', { as: device('phone') })).json();
    expect(NixFactsSchema.parse(facts)).toMatchObject({ present: true, version: '2.24.1' });
    await present.stop();

    const absent = await testHost({
      plugins: [daemon],
      spawn: () => {
        throw new Error('ENOENT');
      },
    });
    const missing = (await absent.request('GET', '/v1/shells/nix')).json();
    expect(NixFactsSchema.parse(missing)).toMatchObject({ present: false });
    await absent.stop();
  });

  test('the list is read from config, with an unknown name 404', async () => {
    const host = await testHost({
      plugins: [daemon],
      config: { shells: { web: { flake: `github:me/shells/${REV_A}#web` } } },
    });
    const list = ShellListSchema.parse((await host.request('GET', '/v1/shells')).json());
    expect(list.shells).toEqual([
      { name: 'web', kind: 'flake', locked: false, floating: false, build: 'not-built', usedBy: [] },
    ]);
    expect((await host.request('GET', '/v1/shells/nope')).status).toBe(404);
    expect((await host.provided(ShellsPort).list()).length).toBe(1);
    await host.stop();
  });

  test('a ferret cannot add a shell or build one (person acts); the owner’s add goes through the kernel’s writer and is held for them', async () => {
    const spawn = (_program: string, args: readonly string[]) =>
      args.includes('metadata')
        ? {
            exitCode: 0,
            signal: null,
            stderr: '',
            stdout: JSON.stringify({
              url: `github:me/shells/${REV_A}`,
              locked: { rev: REV_A, narHash: HASH_A },
            }),
          }
        : nixPresent(args);
    const host = await testHost({ plugins: [daemon], spawn });
    const body = { name: 'web', item: { flake: `github:me/shells/${REV_A}#web` } };
    expect((await host.request('POST', '/v1/shells', { body, as: ferret('F1') })).status).toBe(403);
    expect((await host.request('POST', '/v1/shells/web/build', { as: ferret('F1') })).status).toBe(403);
    expect((await host.request('GET', '/v1/shells/web')).status).toBe(404);
    const added = await host.request('POST', '/v1/shells', { body });
    // the kernel judges a new shell loosening: it is held for the owner, and nothing is in effect yet
    expect(added.status).toBe(202);
    expect(added.json<{ held: string[] }>().held.length).toBeGreaterThan(0);
    expect((await host.request('GET', '/v1/shells/web')).status).toBe(404);
    await host.stop();
  });

  test('the daemon takes launch.parts and contributes the shell of the runtime that names one', async () => {
    const h = shellsHarness();
    h.nix.metadata.set(`github:me/shells/${REV_A}`, flakeFacts());
    h.nix.metadata.set(flakeFacts().url, flakeFacts());
    await h.service.add({ name: 'claude-default', item: { flake: `github:me/shells/${REV_A}#web`, floating: false } });
    // The same half, built over the fakes' ports.
    const stops: (() => void | Promise<void>)[] = [];
    const watching: string[] = [];
    const timers: { ms: number; cancelled: boolean }[] = [];
    const half = daemon.build?.({
      manifest,
      needs: {},
      uses: { runtimes: { enabled: () => false, current: () => undefined } },
      hooks: {} as never,
      kernel: {
        config: {
          ...h.tree.port,
          // the keeper and the maker each listen to the shells' files and each hands back the way to stop
          watchState: (def: { collection?: string }) => {
            watching.push(def.collection ?? 'file');
            return () => void watching.splice(watching.indexOf(def.collection ?? 'file'), 1);
          },
        },
        state: h.state.port,
        clock: {
          now: () => '2026-11-07T10:00:00.000Z',
          after: (ms: number) => {
            const timer = { ms, cancelled: false };
            timers.push(timer);
            return () => {
              timer.cancelled = true;
            };
          },
        },
        events: { publish() {} },
        log: {
          debug() {},
          info() {},
          warn() {},
          error() {},
          child() {
            return this;
          },
        },
        lifecycle: { onStop: (fn: () => void | Promise<void>) => void stops.push(fn) },
        // The client's name and the lookup of a program in the shell's folders: this shell holds none of that name.
        identity: { binaries: { client: 'fy' } },
        paths: { which: async () => '/daemon/bin/fy' },
        spawn: {
          run: async (_p: string, args: readonly string[]) => ({
            exitCode: 0,
            signal: null,
            stderr: '',
            stdout: args.includes('--version')
              ? 'nix (Nix) 2.24.1'
              : JSON.stringify({ variables: { PATH: { type: 'exported', value: '/nix/store/s/bin' } } }),
          }),
        },
      } as unknown as DaemonContext<typeof manifest>['kernel'],
    } as DaemonContext<typeof manifest>);
    const [contribution] = half?.hooks?.['launch.parts']() ?? [];
    expect(contribution?.id).toBe('shells');
    const source = contribution?.item as LaunchPartSource;
    const parts = await source.parts({ runtime: 'claude-default' } as never);
    expect(parts).toEqual([{ kind: 'shell', name: 'claude-default', env: { PATH: '/nix/store/s/bin' } }]);
    expect(await source.parts({ runtime: 'other' } as never)).toEqual([]);
    expect(manifest.hooks?.takes?.map(take => take.hook.name)).toEqual(['launch.parts']);

    // The keeper and the maker both listen, and both end with the daemon: nothing is left listening or waiting after a stop.
    expect(watching).toEqual(['shells', 'shells']);
    expect(timers.filter(timer => !timer.cancelled)).toHaveLength(1); // the maker's boot look
    expect(stops).toHaveLength(2);
    for (const stop of stops) await stop();
    expect(watching).toEqual([]);
    expect(timers.every(timer => timer.cancelled)).toBe(true);

    // What others read through the port: the item and its lock, or nothing for a name that is no shell.
    if (half === undefined) throw new Error('the daemon half was not built');
    const shells = (
      half.provides as { shells: { get(name: string): Promise<{ item: unknown; lock: unknown } | undefined> } }
    ).shells;
    expect(await shells.get('nothing-here')).toBeUndefined();
    expect((await shells.get('claude-default'))?.lock).toMatchObject({ name: 'claude-default' });

    // There is NO boot look at the locks: this config knows no such file (it answers "absent"), and the lock that lies there stays,
    // because a lock goes only when the running daemon SEES its file go.
    expect(half.beforeListen).toBeUndefined();
    expect(await h.state.port.list(SHELLS_LOCKS)).toEqual(['claude-default']);
  });
});

const call = (body?: unknown, params: Record<string, string> = {}): CallContext =>
  ({
    request: { text: async () => JSON.stringify(body ?? {}) } as unknown as ApiRequest,
    params: new Map(Object.entries(params)),
  }) as CallContext;
const json = (response: { body: string }): any => JSON.parse(response.body);

describe('shell routes', () => {
  const setup = () => {
    const h = shellsHarness();
    h.nix.metadata.set(`github:me/shells/${REV_A}`, flakeFacts());
    h.nix.metadata.set(flakeFacts().url, flakeFacts());
    return { h, r: shellsRoutes(h.service) };
  };
  const web = { name: 'web', item: { flake: `github:me/shells/${REV_A}#web` } };

  test('preview answers the lock and writes nothing; add answers 201 and the lock', async () => {
    const { h, r } = setup();
    const preview = await r['POST /v1/shells/preview'](call(web));
    expect(json(preview).lock.source.narHash).toBe(HASH_A);
    expect(h.tree.calls).toEqual([]);
    const added = await r['POST /v1/shells'](call(web));
    expect(added.status).toBe(201);
    expect(json(added).name).toBe('web');
  });

  test('add held for the owner answers 202 with the sentences', async () => {
    const h = shellsHarness({ hold: ['a new shell will build x'] });
    h.nix.metadata.set(`github:me/shells/${REV_A}`, flakeFacts());
    const added = await shellsRoutes(h.service)['POST /v1/shells'](call(web));
    expect([added.status, json(added).held]).toEqual([202, ['a new shell will build x']]);
  });

  test('a body that is not a shell is 422, not JSON is 400', async () => {
    const { r } = setup();
    await expect(r['POST /v1/shells'](call({ name: 'web', item: {} }))).rejects.toMatchObject({ status: 422 });
    await expect(r['POST /v1/shells'](call({ name: 'Web', item: { packages: ['git'] } }))).rejects.toMatchObject({
      status: 422,
    });
    const broken = { request: { text: async () => '{x' }, params: new Map() } as unknown as CallContext;
    await expect(r['POST /v1/shells'](broken)).rejects.toMatchObject({ status: 400 });
  });

  test('build, relock, get and delete by name; a bad or unknown name is 404', async () => {
    const { r } = setup();
    await r['POST /v1/shells'](call(web));
    expect(json(await r['POST /v1/shells/:name/build'](call(undefined, { name: 'web' }))).outcome).toBe('built');
    expect(json(await r['POST /v1/shells/:name/relock'](call({ expectedHash: HASH_A }, { name: 'web' }))).name).toBe(
      'web',
    );
    expect(json(await r['GET /v1/shells/:name'](call(undefined, { name: 'web' }))).summary.build).toBe('built');
    expect(json(await r['DELETE /v1/shells/:name'](call(undefined, { name: 'web' })))).toEqual({
      name: 'web',
      removed: true,
    });
    for (const name of ['web', '..%2Fx', 'Bad Name'])
      expect((await r['GET /v1/shells/:name'](call(undefined, { name }))).status).toBe(404);
  });
});

test('relock refuses a direct request with no preview hash or a malformed hash', async () => {
  const routes = shellsRoutes(shellsHarness().service);
  for (const body of [{}, { expectedHash: 'anything' }, { expectedHash: HASH_A, approved: true }])
    await expect(routes['POST /v1/shells/:name/relock'](call(body, { name: 'web' }))).rejects.toMatchObject({
      status: 422,
    });
});

test('a refusal from the service comes back as its status and code, not as a thrown error', async () => {
  const routes = shellsRoutes(shellsHarness().service);
  const response = await routes['POST /v1/shells/:name/build'](call(undefined, { name: 'web' }));
  expect(response.status).toBe(404);
  expect(json(response).code).toBe(SHELL_CODES.unknown);
});

/**
 * A runtime's shell is learned from Runtimes' own answer. Shells' settings port hands it only the files it declared itself, so reading a
 * runtime's file from here would throw INSIDE the start of every ferret. These rows run on the kernel's real config port, with the
 * hook's owner stood in by a plugin that only keeps the hooks it is given.
 */
describe('which shell a runtime names, on the real config port', () => {
  const launchOwner = (keep: (hooks: DaemonContext<typeof manifest>['hooks']) => void) =>
    implementDaemon(
      definePlugin({
        id: 'ferrets',
        title: 'Launch parts owner',
        version: '5.0.0',
        api: 5,
        core: true,
        kinds: [],
        hooks: { offers: [{ hook: LaunchParts }] },
      }),
      {
        build: ctx => {
          keep(ctx.hooks as never);
          return {};
        },
      },
    );
  const partsOf = async (
    uses: Record<string, unknown>,
    runtime: string,
    config: Record<string, unknown> = { shells: { web: { flake: `github:me/shells/${REV_A}#web` } } },
  ) => {
    let hooks: DaemonContext<typeof manifest>['hooks'] | undefined;
    const host = await testHost({
      plugins: [launchOwner(each => (hooks = each)), daemon],
      uses,
      config,
      spawn: (_program, args) => nixPresent(args),
    });
    try {
      const kept = hooks as unknown as { contributions(hook: unknown): { item: LaunchPartSource }[] };
      const contribution = kept.contributions(LaunchParts)[0];
      if (contribution === undefined) throw new Error('Shells contributed no launch part');
      return await contribution.item.parts({ runtime } as never);
    } finally {
      await host.stop();
    }
  };

  test('a runtime whose file names a shell: Runtimes says which, and the start is not refused', async () => {
    const runtimes = { get: async (id: string) => ({ id, shell: 'web' }) };
    const parts = await partsOf({ runtimes }, 'night-owl');
    // the shell is there but has no lock yet: said in words, a start never fails on it
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({ kind: 'instruction' });
  });

  test('Runtimes answering with an error never refuses the start: one sentence says a shell may have been meant', async () => {
    const runtimes = {
      get: async () => {
        throw new Error('runtimes is not answering');
      },
    };
    const parts = await partsOf({ runtimes }, 'night-owl');
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({ kind: 'instruction', id: 'shell-lookup' });
  });

  test('without Runtimes, the shell called by the runtime’s own name is the one it enters, as before', async () => {
    const parts = await partsOf({}, 'web');
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({ kind: 'instruction' });
    // a runtime that no shell is called after enters no shell (what else is said is the lookup sentence, never a shell)
    expect((await partsOf({}, 'night-owl')).some(part => part.kind === 'shell')).toBe(false);
  });
});
