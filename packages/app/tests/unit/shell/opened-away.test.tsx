/**
 * A page opened while its machine is off: the shell keeps the page, says that the machine is offline above it, and marks it so that no
 * loader turns for ever. The machine coming back takes the line away. What the device remembers it may do is not forgotten meanwhile.
 */
import { describe, expect, test } from 'bun:test';
import { inventoryFromAnswer } from '../../../src/client/inventory.ts';
import { RelaySessionError } from '../../../src/session/session-client.ts';
import { ShapeMemory } from '../../../src/shell/shape-memory.ts';
import { openedAwayWords } from '../../../src/shell/settings-offline-line.tsx';
import { memoryStore } from '../../../src/storage/records.ts';
import { DaemonList } from '../../../src/daemons/daemon-list.ts';
import { ShellRuntime } from '../../../src/shell/runtime.ts';
import { CORE, FakeTransport, inventoryOf, json } from '../client/fixtures.ts';
import { bootApp, pass } from './frame-fixtures.tsx';

const remembering = (): ShapeMemory => {
  const shape = new ShapeMemory(memoryStore());
  const list = inventoryFromAnswer({ status: 200, body: inventoryOf(CORE) });
  if (list.kind !== 'read') throw new Error('not a list');
  shape.saveInventory('ws', 'dev', list);
  shape.saveGrants(
    'ws',
    'dev',
    new Map([
      [
        'fleet',
        { capability: 'fleet', use: true, configure: false, useRefusal: 'granted', configureRefusal: 'not-granted' },
      ],
    ]),
  );
  return shape;
};

/** A runtime over one machine whose answers the row gives; `grants` is what the device remembers it may do there. */
const remembered = (answer: ConstructorParameters<typeof FakeTransport>[0]) => {
  const shape = remembering();
  const daemons = new DaemonList({ storage: memoryStore(), now: () => 1 });
  daemons.add({ daemon: 'ws', machine: 'ws-host', deviceId: 'dev', address: 'http://127.0.0.1:40245' });
  const transport = new FakeTransport(answer);
  const runtime = new ShellRuntime({
    appVersion: '5.0.0',
    surfaces: CORE,
    daemons,
    shape,
    connect: async () => transport,
    openingGraceMs: 0,
  });
  return { transport, runtime, grants: () => shape.read('ws', 'dev').grants };
};
const turns = async (): Promise<void> => {
  for (let turn = 0; turn < 20; turn += 1) await new Promise<void>(resolve => setImmediate(resolve));
};
const FLEET = {
  capability: 'fleet',
  use: true,
  configure: false,
  useRefusal: 'granted',
  configureRefusal: 'not-granted',
};

describe('what the device remembers it may do on a machine that comes back', () => {
  test('stays when the grants are never asked for: the list ran out of time and is being asked again', async () => {
    const lists: PromiseWithResolvers<ReturnType<typeof json>>[] = [];
    const { transport, runtime, grants } = remembered(request => {
      if (request.path !== '/v1/plugins') return json({});
      const list = Promise.withResolvers<ReturnType<typeof json>>();
      lists.push(list);
      return list.promise;
    });
    runtime.connection('ws');
    await turns();
    // The link comes back while the first list is under way, so the next one is asked for the moment this one fails.
    transport.reconnect();
    lists[0]?.reject(new Error('The operation was aborted.'));
    await turns();
    expect(lists).toHaveLength(2);
    expect(transport.paths()).not.toContain('GET /v1/grants');
    expect(grants()?.get('fleet')?.use).toBe(true);
    runtime.daemons.remove('ws');
  });

  for (const [what, answer] of [
    ['cannot be read', json({ capabilities: 'all' })],
    ['is a refusal', json({ error: 'no' }, 403)],
  ] as const) {
    test(`goes with an answer that ${what}, also when the machine was not asked the time before`, async () => {
      const lists: PromiseWithResolvers<ReturnType<typeof json>>[] = [];
      const { transport, runtime, grants } = remembered(request => {
        if (request.path === '/v1/grants') return answer;
        if (request.path !== '/v1/plugins') return json({});
        const list = Promise.withResolvers<ReturnType<typeof json>>();
        lists.push(list);
        return list.promise;
      });
      runtime.connection('ws');
      await turns();
      transport.reconnect();
      lists[0]?.reject(new Error('The operation was aborted.'));
      await turns();
      expect(transport.paths()).not.toContain('GET /v1/grants');
      expect(grants()?.get('fleet')?.use).toBe(true);
      lists[1]?.resolve(json(inventoryOf(CORE)));
      await turns();
      expect(transport.paths()).toContain('GET /v1/grants');
      expect(grants()).toBeUndefined();
      runtime.daemons.remove('ws');
    });

    test(`goes with an answer that ${what}, also while the list is being asked again`, async () => {
      const asked = Promise.withResolvers<ReturnType<typeof json>>();
      let lists = 0;
      const { transport, runtime, grants } = remembered(request => {
        if (request.path === '/v1/grants') return asked.promise;
        if (request.path !== '/v1/plugins') return json({});
        lists += 1;
        return lists === 1 ? json(inventoryOf(CORE)) : new Promise(() => undefined);
      });
      const connection = runtime.connection('ws');
      await turns();
      expect(transport.paths()).toContain('GET /v1/grants');
      expect(grants()?.get('fleet')?.use).toBe(true);
      const now = runtime.connection('ws');
      if (now.kind !== 'connected') throw new Error(`not connected: ${connection.kind}`);
      void now.client.refresh();
      expect(now.client.inventory).toBeUndefined();
      asked.resolve(answer);
      await turns();
      expect(grants()).toBeUndefined();
      runtime.daemons.remove('ws');
    });
  }

  test('is fewer at once when the machine says so', async () => {
    const { runtime, grants } = remembered(request =>
      request.path === '/v1/plugins'
        ? json(inventoryOf(CORE))
        : request.path === '/v1/grants'
          ? json({ capabilities: [{ ...FLEET, use: false, useRefusal: 'not-granted' }] })
          : json({}),
    );
    runtime.connection('ws');
    await turns();
    expect(grants()?.get('fleet')?.use).toBe(false);
    runtime.daemons.remove('ws');
  });
});

describe('a page opened while its machine is off', () => {
  test('stays, says so above it, and is marked for every loader under it', async () => {
    const gone = Promise.reject(new RelaySessionError('the connection was lost', 1006));
    gone.catch(() => undefined);
    const app = await bootApp({
      surfaces: [],
      machines: ['ws'],
      path: '/d/ws',
      shape: remembering(),
      holdInventory: gone,
    });
    try {
      await pass(5_000);
      expect(app.view.container.querySelector('[data-settings-offline]')).toBeNull();
      await pass(20_000);
      const line = app.view.container.querySelector('[data-slot="status-float"] [data-settings-offline]');
      expect(line?.textContent).toContain(openedAwayWords('ws-host'));
      expect(line?.querySelector('[data-settings-look-again]')).not.toBeNull();
      expect(app.view.container.querySelector('main[data-machine-offline]')).not.toBeNull();
      expect(app.view.container.textContent).not.toContain('Can’t read what');
      expect(app.view.container.textContent).not.toContain("Can't read what");
    } finally {
      await app.view.unmount();
    }
  });

  test('a machine that answers never shows the line', async () => {
    const app = await bootApp({ surfaces: [], machines: ['ws'], path: '/d/ws', shape: remembering() });
    try {
      await pass(20_000);
      expect(app.view.container.querySelector('[data-settings-offline]')).toBeNull();
      expect(app.view.container.querySelector('main[data-machine-offline]')).toBeNull();
    } finally {
      await app.view.unmount();
    }
  });

  test('a machine that is restarting ("503" to everything) does not take what this device remembers it may do', async () => {
    const shape = remembering();
    const daemons = new DaemonList({ storage: memoryStore(), now: () => 1 });
    daemons.add({ daemon: 'ws', machine: 'ws-host', deviceId: 'dev', address: 'http://127.0.0.1:40245' });
    const transport = new FakeTransport(() => json({ error: 'the machine is starting' }, 503));
    const runtime = new ShellRuntime({
      appVersion: '5.0.0',
      surfaces: CORE,
      daemons,
      shape,
      connect: async () => transport,
      openingGraceMs: 0,
    });
    runtime.connection('ws');
    for (let turn = 0; turn < 200 && !runtime.openedAway('ws'); turn += 1) await Bun.sleep(5);
    expect(runtime.openedAway('ws')).toBe(true);
    // The feed coming back is what re-reads the grants: that read waits for a live list, so a "503" is never taken for an answer.
    transport.openFeed();
    await Bun.sleep(50);
    expect(transport.paths()).not.toContain('GET /v1/grants');
    expect(shape.read('ws', 'dev').grants?.get('fleet')?.use).toBe(true);
    runtime.daemons.remove('ws');
  });
});
