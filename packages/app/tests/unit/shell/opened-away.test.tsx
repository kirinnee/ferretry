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

describe('a page opened while its machine is off', () => {
  test('stays, says so above it, and is marked for every loader under it', async () => {
    const gone = Promise.reject(new RelaySessionError('the connection was lost', 1006));
    gone.catch(() => undefined);
    const app = await bootApp({ surfaces: [], machines: ['ws'], path: '/d/ws', shape: remembering(), holdInventory: gone });
    try {
      await pass(5_000);
      expect(app.view.container.querySelector('[data-settings-offline]')).toBeNull();
      await pass(20_000);
      const line = app.view.container.querySelector('[data-slot="status"] [data-settings-offline]');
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
    const asked = () => transport.paths().filter(path => path === 'GET /v1/grants').length;
    for (let turn = 0; turn < 200 && !runtime.openedAway('ws'); turn += 1) await Bun.sleep(5);
    expect(runtime.openedAway('ws')).toBe(true);
    const before = asked();
    transport.openFeed();
    for (let turn = 0; turn < 200 && asked() === before; turn += 1) await Bun.sleep(5);
    await Bun.sleep(20);
    expect(asked()).toBeGreaterThan(before);
    expect(runtime.openedAway('ws')).toBe(true);
    expect(shape.read('ws', 'dev').grants?.get('fleet')?.use).toBe(true);
    runtime.daemons.remove('ws');
  });
});
