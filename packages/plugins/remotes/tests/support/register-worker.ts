import { directDial, type SocketLike } from '@ferretry/app';
import { pairOnLeg, WebCryptoRelayCrypto } from '@ferretry/app/testing';
import { formatPairingFragment } from '@ferretry/plugin-access/contract';
import { generateDeviceKey, toBase64Url } from '../../agent/device-key.ts';
import { identityPath, loadIdentity, prepareDirectory, saveIdentity } from '../../agent/key-file.ts';
import { register, type RegisterPorts } from '../../agent/register.ts';
import { RELAY_ORIGIN, type workerMachine } from './worker-machine.ts';

const crypto = new WebCryptoRelayCrypto();
/** Timers that never fire: a pairing attempt that settles has no use for its deadline. */
const after = (_delayMs: number, _run: () => void): void => undefined;

/** The link that Add machine shows for one code of this machine. */
export const workerLink = (machine: Awaited<ReturnType<typeof workerMachine>>, code: string): string =>
  `https://app.example.test/#${formatPairingFragment({
    daemonUrl: 'https://workstation.example.test',
    code: code as never,
    daemonId: machine.daemonId,
  })}`;

/** `fyw register` through the machine's real rendezvous and real pairing service, into the key directory. */
export async function registerWorker(
  machine: Awaited<ReturnType<typeof workerMachine>>,
  code: string,
  directory: string,
): Promise<string> {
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
      prepare: () => prepareDirectory(directory),
      save: identity => saveIdentity(directory, identity),
    },
    machineName: 'build box',
    now: () => new Date('2026-12-19T09:00:00.000Z'),
  };
  return await register(workerLink(machine, code), ports);
}
