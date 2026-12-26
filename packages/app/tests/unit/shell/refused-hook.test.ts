import { describe, expect, test } from 'bun:test';
import type { TransportRequest } from '../../../src/client/transport.ts';
import { registeredRefuseds } from '../../../src/connect/provides.ts';
import { DaemonList } from '../../../src/daemons/daemon-list.ts';
import { SessionTransport } from '../../../src/session/session-transport.ts';
import { ShellRuntime } from '../../../src/shell/runtime.ts';
import { memoryStore } from '../../../src/storage/records.ts';
import type { SurfaceEntry } from '../../../src/surfaces/registry.ts';
import { newDaemonIdentity, relayCrypto, testDevice } from '../../../src/testing/relay.ts';
import { rotatingDial } from '../../../src/testing/rotating-daemon.ts';
import { CORE, FakeTransport, inventoryOf, json, surface } from '../client/fixtures.ts';

const withShell = (id: string, shell: object | undefined, skeleton = false): SurfaceEntry =>
  ({ ...surface(id), app: shell === undefined ? undefined : { skeleton, shell } }) as unknown as SurfaceEntry;

const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; i += 1) await new Promise(resolve => setTimeout(resolve, 0));
};

describe('the shell-level refusal hook', () => {
  test('registeredRefuseds lists the halves that provide one, never a skeleton or a half without', () => {
    const refused = () => {};
    const found = registeredRefuseds([
      withShell('conversation', { refused }),
      withShell('agenda', {}),
      withShell('board', { refused }, true),
      surface('terminals'),
    ]);
    expect(found.map(entry => entry.plugin)).toEqual(['conversation']);
  });

  test("a sealed 4403 on a read that is NOT the chat's reaches every plugin once, with the id only; a throw costs only itself", async () => {
    const calls: unknown[][] = [];
    const forgotten: string[] = [];
    const surfaces = [
      ...CORE,
      withShell('conversation', {
        refused: (...args: unknown[]) => void calls.push(['conversation', ...args]),
        forget: (daemon: string) => void forgotten.push(daemon),
      }),
      withShell('agenda', {
        refused: (...args: unknown[]) => {
          calls.push(['agenda', ...args]);
          throw new Error('agenda failed');
        },
      }),
      withShell('board', { refused: (...args: unknown[]) => Promise.reject(calls.push(['board', ...args])) }),
    ];
    const identity = await newDaemonIdentity();
    const device = await testDevice('dev');
    // The machine accepts no device: the shell's own inventory read ends with the sealed device-refused close.
    const genuine = rotatingDial(identity, { accepts: () => [], respond: async () => ({ status: 200, body: {} }) });
    const refusing = new SessionTransport({
      crypto: relayCrypto,
      daemonId: identity.daemonId,
      device: device.claim,
      dial: events => genuine.dial(events),
    });
    const fine = new FakeTransport((request: TransportRequest) =>
      request.path === '/v1/plugins' ? json(inventoryOf(surfaces)) : json({ protocol: 1, version: '5.0.0' }),
    );
    const daemons = new DaemonList({ storage: memoryStore(), now: () => 1 });
    const base = { machine: 'laptop', deviceId: 'dev', address: 'http://127.0.0.1:40245' };
    daemons.add({ ...base, daemon: 'refused' });
    daemons.add({ ...base, daemon: 'fine' });
    const runtime = new ShellRuntime({
      appVersion: '5.0.0',
      surfaces,
      daemons,
      connect: async paired => (paired.daemon === 'refused' ? refusing : fine),
    });
    // No chat is mounted: only the shell's own reads run.
    runtime.connection('refused');
    runtime.connection('fine');
    // The refusal comes at the end of a real sealed handshake, whose cryptography a busy machine finishes late: wait for it, at most 400 looks (4 s, inside the limit of the test).
    for (let look = 0; look < 400 && !runtime.isRefused('refused'); look += 1)
      await new Promise(resolve => setTimeout(resolve, 10));
    // And some more turns, so a second announcement would be seen.
    await settle();

    expect(runtime.isRefused('refused')).toBe(true);
    expect(calls).toEqual([
      ['conversation', 'refused'],
      ['agenda', 'refused'],
      ['board', 'refused'],
    ]);
    // A refusal is not an unpair: the pairing stays and `forget` was never called.
    expect(forgotten).toEqual([]);
    expect(daemons.get('refused')).toBeDefined();
    // A machine that was not refused is never announced.
    expect(runtime.isRefused('fine')).toBe(false);
    refusing.close();
    const other = runtime.connection('fine');
    if (other.kind === 'connected') other.client.stop();
  });
});
