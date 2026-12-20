import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { z } from 'zod';
import { defineEvent, type PluginInventoryEntry } from '../../../contract/index.ts';
import { pluginBuildFacts } from '../../../host/generated-registry.ts';
import { bootHost, type HostOptions } from '../../../host/host.ts';
import { clientBridgesOf } from '../../../host/plugin-inventory.ts';
import { realAdapters } from '../../../host/wiring.ts';
import { definePlugin, implementDaemon, route, socket } from '../../../manifest/index.ts';
import { fixedClock } from '../../../testing/clock.ts';

const Changed = defineEvent('widgets.changed', z.strictObject({}));
const Moved = defineEvent('widgets.moved', z.strictObject({}));
const open = { minimum: 'none', caller: 'any', audit: { skip: 'fixture' }, guard: { none: 'fixture' } } as const;
const head = { version: '5.0.0', api: 5, core: false, kinds: [] } as const;

const widgets = definePlugin({
  ...head,
  id: 'widgets',
  title: 'widgets',
  actions: {
    routes: [route('POST /v1/widgets/:id', open), route('GET /v1/widgets', open)],
    sockets: [socket('GET /v1/widgets/stream', open)],
  },
  data: { publishes: [Moved, Changed], subscribes: [Changed] },
});
const watcher = definePlugin({ ...head, id: 'watcher', title: 'watcher' });

test('a description is the manifest’s own keys and event names, sorted and said once', () => {
  expect(clientBridgesOf(widgets, ['watcher', 'kernel', 'watcher'])).toEqual({
    consumes: ['kernel', 'watcher'],
    routes: ['GET /v1/widgets', 'POST /v1/widgets/:id'],
    sockets: ['GET /v1/widgets/stream'],
    events: ['widgets.changed', 'widgets.moved'],
  });
  expect(clientBridgesOf(watcher, [])).toEqual({ consumes: [], routes: [], sockets: [], events: [] });
});

test('the generated registry answers by id, and a build that says nothing answers nothing', () => {
  const told = pluginBuildFacts({
    daemonImplementations: [],
    clientHalfHashes: { widgets: 'h' },
    clientConsumes: { widgets: ['kernel'] },
  });
  expect([told.clientHash('widgets'), told.clientConsumes('widgets')]).toEqual(['h', ['kernel']]);
  const silent = pluginBuildFacts({ daemonImplementations: [] });
  expect([silent.clientHash('widgets'), silent.clientConsumes('widgets')]).toEqual([undefined, undefined]);
});

test('the plugins port describes each package the build knows the consumed set of, and no other', async () => {
  const root = await mkdtemp(`${tmpdir()}/client-bridges-`);
  const home = `${root}/home`;
  let inventory: (() => readonly PluginInventoryEntry[]) | undefined;
  const adapters: HostOptions['adapters'] = {
    ...realAdapters(home, () => {}, { binary: 'fy' }),
    clock: fixedClock(),
    homeLock: async () => ({ release: async () => {} }),
  };
  const outcome = await bootHost({
    home,
    version: '5.0.0',
    adapters,
    clientConsumes: id => ({ widgets: ['kernel'], kernel: [] as string[] })[id],
    implementations: [
      implementDaemon(watcher, {
        build: ({ kernel }) => {
          inventory = () => kernel.plugins.inventory();
          return {};
        },
      }),
    ],
  });
  try {
    if (outcome.kind !== 'running') throw new Error(outcome.sentence);
    const listed = new Map((inventory as () => readonly PluginInventoryEntry[])().map(entry => [entry.id, entry]));
    expect(listed.get('kernel')?.bridges?.routes).toContain('GET /v1/plugins');
    expect(listed.get('watcher')).toBeDefined();
    expect(listed.get('watcher')?.bridges).toBeUndefined();
  } finally {
    if (outcome.kind === 'running') await outcome.host.stop();
    await rm(root, { recursive: true, force: true });
  }
});
