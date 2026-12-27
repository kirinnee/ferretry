import { generateKeyPairSync } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { toBase64Url, WebCryptoSessionCrypto } from '@ferretry/kernel/session';
import { FULL_DEVICE_GRANTS } from '../../../../core/gate/contract/policy.ts';
import { deviceClient } from '../../../../core/ferrets/tests/support/daemon/device-client.ts';
import type { RealDaemon } from './real-daemon.ts';

/** ONE MADE-UP PAIRED DEVICE, planted with a daemon's identity: it calls over the real sealed session, which is how the app acts on this computer too. */
export interface PairedDevice {
  /** What to start the daemon's home with. */
  readonly seed: Readonly<Record<string, string>>;
  call(daemon: RealDaemon, method: string, path: string, body?: unknown): Promise<{ status: number; text: string }>;
}

export async function pairedDevice(): Promise<PairedDevice> {
  const codec = new WebCryptoSessionCrypto();
  const pem = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const { daemonId } = await codec.importDaemonIdentity(pem);
  const key = await codec.generateDeviceKey();
  const id = `fy_device_id_${'a'.repeat(22)}`;
  // Now, not a fixed day: a paired device idle for 30 days is removed.
  const at = new Date().toISOString();
  const device = { id, daemonId, name: 'Phone', platform: 'browser', createdAt: at, lastSeenAt: at };
  return {
    seed: {
      'state/kernel/identity.json': JSON.stringify({ schemaVersion: 1, privateKeyPem: pem }),
      'state/access/devices.json': JSON.stringify({
        format: 1,
        daemonId,
        devices: [{ ...device, publicKey: toBase64Url(key.publicKeySpki), grants: FULL_DEVICE_GRANTS }],
      }),
    },
    async call(daemon, method, path, body) {
      const { port } = JSON.parse(await readFile(join(daemon.home, 'run/daemon.json'), 'utf8')) as { port: number };
      const session = await deviceClient(`http://127.0.0.1:${String(port)}`, daemonId, id, key.privateKey);
      try {
        // As the app: every act carries an id of its own, so a resent one is applied once.
        const answer = await session.request(method, path, body, { 'x-fy-request-id': crypto.randomUUID() });
        return { status: answer.status ?? 0, text: answer.body ?? '' };
      } finally {
        session.close();
      }
    },
  };
}
