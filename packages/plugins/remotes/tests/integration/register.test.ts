import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { directDial, type SocketLike } from '@ferretry/app';
import { connector, fakeDeviceClaims, pairOnLeg, WebCryptoRelayCrypto } from '@ferretry/app/testing';
import { formatPairingFragment } from '@ferretry/plugin-access/contract';
import { fromBase64Url, generateDeviceKey, toBase64Url } from '../../agent/device-key.ts';
import { identityPath, loadIdentity, saveIdentity } from '../../agent/key-file.ts';
import { register, RegisterRefusal, type RegisterPorts } from '../../agent/register.ts';
import { REMOTES_PROTOCOL } from '../../contract/index.ts';
import { RELAY_ORIGIN, workerMachine } from '../support/worker-machine.ts';

/**
 * `fyw register` AGAINST A REAL DAEMON: the worker's own register flow redeems a worker code through a real rendezvous, the key
 * lands in a 0600 file, and that stored key — read back from the file and nothing else — opens the W3 link and says hello.
 */

const crypto = new WebCryptoRelayCrypto();
/** Timers that never fire: a pairing attempt that settles has no use for its deadline. */
const after = (_delayMs: number, _run: () => void): void => undefined;

async function attempt(machine: Awaited<ReturnType<typeof workerMachine>>, code: string, directory: string) {
  const ports: RegisterPorts = {
    discoverRelay: async () => ({ kind: 'available', relayUrl: RELAY_ORIGIN }),
    dial: (address, daemonId) =>
      directDial({
        address,
        daemonId,
        openSocket: url => machine.bridge.openSocket(url) as unknown as SocketLike,
        after,
      }),
    pair: pairOnLeg(crypto, after),
    newKey: async () => await generateDeviceKey(globalThis.crypto.subtle, crypto),
    appSession: () => toBase64Url(globalThis.crypto.getRandomValues(new Uint8Array(16))),
    identity: {
      exists: () => loadIdentity(directory) !== undefined,
      path: identityPath(directory),
      save: identity => saveIdentity(directory, identity),
    },
    machineName: 'build box',
    now: () => new Date('2026-12-19T09:00:00.000Z'),
  };
  const link = `https://app.example.test/#${formatPairingFragment({
    daemonUrl: 'https://workstation.example.test',
    code: code as never,
    daemonId: machine.daemonId,
  })}`;
  return await register(link, ports);
}

describe('fyw register against a real daemon', () => {
  test('redeems a worker code, keeps its key at 0600, and the stored key opens the link and says hello', async () => {
    const machine = await workerMachine();
    const directory = join(mkdtempSync(join(tmpdir(), 'fyw-')), 'worker');
    try {
      const minted = machine.service.mint('full', 'worker');
      const said = await attempt(machine, minted.code, directory);
      expect(said).toContain('Registered with workstation');

      expect(statSync(directory).mode & 0o777).toBe(0o700);
      expect(statSync(identityPath(directory)).mode & 0o777).toBe(0o600);
      const stored = loadIdentity(directory);
      expect(stored?.daemonId).toBe(machine.daemonId);
      expect(machine.lines.map(line => line.event)).toEqual(['worker.registered']);
      expect(machine.service.isWorker(stored?.deviceId ?? '')).toBe(true);
      // Neither the sentence said nor the daemon's answer carries the private key.
      expect(said).not.toContain(stored?.privateKey ?? 'x');

      // From the file alone: dial the link as the worker and say hello.
      const privateKey = await globalThis.crypto.subtle.importKey(
        'pkcs8',
        fromBase64Url(stored?.privateKey ?? ''),
        { name: 'Ed25519' },
        false,
        ['sign'],
      );
      const shell = new WebCryptoRelayCrypto();
      const transport = await connector({
        crypto: shell,
        claims: fakeDeviceClaims({
          claims: {
            [machine.daemonId]: {
              deviceId: stored?.deviceId ?? '',
              key: shell.deviceKeyHandle(privateKey),
              appSession: stored?.appSession ?? '',
            },
          },
        }),
        carriers: [],
        // A worker dials the rendezvous directly: no carrier walk, no tunnel, no daemon address.
        direct: ({ daemon }) =>
          directDial({
            address: RELAY_ORIGIN,
            daemonId: daemon,
            openSocket: url => machine.bridge.openSocket(url) as unknown as SocketLike,
            after,
          }),
      })({
        daemon: machine.daemonId,
        machine: 'workstation',
        deviceId: stored?.deviceId ?? '',
        address: 'https://unreachable.example.test',
        carriers: [{ kind: 'relay', url: RELAY_ORIGIN }],
        pairedAt: 1,
        lastSelectedAt: 1,
      });
      if (transport === undefined) throw new Error('no transport from the stored key');
      const frames: (string | Uint8Array)[] = [];
      let opened = false;
      const link = transport.socket(machine.link, {
        onOpen: () => {
          opened = true;
        },
        onFrame: frame => frames.push(frame),
        onClose: () => undefined,
      });
      for (let spin = 0; spin < 200 && !opened; spin += 1) await machine.bridge.settle();
      link.send(
        JSON.stringify({ t: 'hello', protocol: REMOTES_PROTOCOL, name: 'build box', capabilities: ['browser'] }),
      );
      for (let spin = 0; spin < 50 && frames.length === 0; spin += 1) await machine.bridge.settle();
      expect(frames.map(frame => (typeof frame === 'string' ? JSON.parse(frame) : frame))).toEqual([
        { t: 'welcome', protocol: REMOTES_PROTOCOL, worker: stored?.deviceId },
      ]);
      expect(machine.registry.list()).toMatchObject([{ id: stored?.deviceId, name: 'build box' }]);
      transport.close?.();
    } finally {
      rmSync(join(directory, '..'), { recursive: true, force: true });
    }
  });

  test('a wrong or spent code is one plain sentence, and nothing is kept', async () => {
    const machine = await workerMachine();
    const directory = join(mkdtempSync(join(tmpdir(), 'fyw-')), 'worker');
    try {
      machine.service.mint('full', 'worker');
      await expect(attempt(machine, '2222-2222', directory)).rejects.toThrow(
        /^That code is wrong, expired or already used\./u,
      );
      expect(loadIdentity(directory)).toBeUndefined();
      expect(machine.lines.map(line => line.event)).toEqual(['pairing.refused']);

      const again = machine.service.mint('full', 'worker');
      machine.now.ms += 3 * 60 * 1_000;
      await expect(attempt(machine, again.code, directory)).rejects.toBeInstanceOf(RegisterRefusal);
      expect(loadIdentity(directory)).toBeUndefined();
    } finally {
      rmSync(join(directory, '..'), { recursive: true, force: true });
    }
  });
});
