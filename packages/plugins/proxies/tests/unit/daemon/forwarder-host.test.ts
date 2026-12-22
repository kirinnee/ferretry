import { afterEach, describe, expect, test } from 'bun:test';
import { installMemoryNet } from '../support/memory-net.ts';
import type { StatePort } from '@ferretry/kernel/contract';
import { type ForwarderFile, PROXIES_FORWARDER } from '../../../contract/index.ts';
import { ForwarderHost } from '../../../daemon/lib/forwarder-host.ts';
import { Loopback } from '../support/loopback.ts';

installMemoryNet();

const net = new Loopback();
const hosts: ForwarderHost[] = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.close();
  await net.closeAll();
});

const sources = {
  machine: () => ({ via: 'off', onDown: 'stop' as const, scope: ['ferrets' as const] }),
  resolve: async () => undefined,
};
const TOKEN = 'c'.repeat(64);

/** A state port holding at most one forwarder file; `readFails` / `writeFails` are the damaged and read-only disks. */
function fakeState(initial?: ForwarderFile, flaws: { readFails?: boolean; writeFails?: boolean } = {}) {
  const writes: ForwarderFile[] = [];
  const state: Pick<StatePort, 'read' | 'write'> = {
    read: (async (file: unknown) => {
      expect(file).toBe(PROXIES_FORWARDER);
      if (flaws.readFails === true) throw new Error('unreadable');
      return initial === undefined ? { ok: false, reason: 'missing' } : { ok: true, value: initial };
    }) as unknown as StatePort['read'],
    write: (async (file: unknown, value: ForwarderFile) => {
      expect(file).toBe(PROXIES_FORWARDER);
      if (flaws.writeFails === true) throw new Error('read-only');
      writes.push(value);
    }) as unknown as StatePort['write'],
  };
  return { state, writes };
}
const hostOf = (state: Pick<StatePort, 'read' | 'write'>): ForwarderHost => {
  const host = new ForwarderHost(sources, state);
  hosts.push(host);
  return host;
};

describe('ForwarderHost.address', () => {
  test('starts the forwarder at the first ask, on a fresh port and token, and keeps both on disk', async () => {
    const { state, writes } = fakeState();
    const host = hostOf(state);
    const file = await host.address();
    expect(file.port).toBeGreaterThan(0);
    expect(file.token).toMatch(/^[0-9a-f]{64}$/u);
    expect(writes).toEqual([file]);
  });

  test('asked again it answers the same forwarder, not a second one', async () => {
    const { state, writes } = fakeState();
    const host = hostOf(state);
    const [first, second] = await Promise.all([host.address(), host.address()]);
    expect(second).toEqual(first);
    expect(await host.address()).toEqual(first);
    expect(writes).toHaveLength(1);
  });

  test('a restart gets the same port and token back when the port is free, and writes nothing new', async () => {
    const port = await net.deadPort();
    const { state, writes } = fakeState({ port, token: TOKEN });
    const file = await hostOf(state).address();
    expect(file).toEqual({ port, token: TOKEN });
    expect(writes).toEqual([]);
  });

  test('keeps the token but takes a new port when the old one is busy, and records it', async () => {
    const busy = await net.serve(() => undefined);
    const { state, writes } = fakeState({ port: busy, token: TOKEN });
    const file = await hostOf(state).address();
    expect(file.token).toBe(TOKEN);
    expect(file.port).not.toBe(busy);
    expect(writes).toEqual([file]);
  });

  test('a file that cannot be read starts fresh; one that cannot be written costs only the restart-proof port', async () => {
    const unreadable = await hostOf(fakeState(undefined, { readFails: true }).state).address();
    expect(unreadable.token).toMatch(/^[0-9a-f]{64}$/u);
    const readOnly = fakeState(undefined, { writeFails: true });
    const file = await hostOf(readOnly.state).address();
    expect(file.port).toBeGreaterThan(0);
    expect(readOnly.writes).toEqual([]);
  });

  test('a start that fails rejects, and the next ask tries again', async () => {
    const bad = fakeState({ port: 70_000, token: TOKEN });
    const host = hostOf(bad.state);
    await expect(host.address()).rejects.toBeDefined();
    const good = fakeState();
    const retry = new ForwarderHost(sources, good.state);
    hosts.push(retry);
    expect((await retry.address()).port).toBeGreaterThan(0);
  });

  test('after a failed start, the same host starts when the disk says something usable', async () => {
    let attempt = 0;
    const { state } = fakeState();
    const flaky: Pick<StatePort, 'read' | 'write'> = {
      ...state,
      read: (async () =>
        attempt++ === 0
          ? { ok: true, value: { port: 70_000, token: TOKEN } }
          : { ok: false, reason: 'missing' }) as unknown as StatePort['read'],
    };
    const host = hostOf(flaky);
    await expect(host.address()).rejects.toBeDefined();
    expect((await host.address()).port).toBeGreaterThan(0);
  });
});

describe('ForwarderHost.close', () => {
  test('before anything started it does nothing; after a start it stops listening', async () => {
    const idle = hostOf(fakeState().state);
    await idle.close();
    const host = hostOf(fakeState().state);
    const { port } = await host.address();
    await host.close();
    const { Client } = await import('../support/loopback.ts');
    await expect(Client.open(port)).rejects.toBeDefined();
  });

  test('after a start that failed it still closes cleanly', async () => {
    const host = hostOf(fakeState({ port: 70_000, token: TOKEN }).state);
    await expect(host.address()).rejects.toBeDefined();
    await host.close();
  });
});
