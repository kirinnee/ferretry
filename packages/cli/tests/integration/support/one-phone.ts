import { createHash, generateKeyPairSync } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { FULL_DEVICE_GRANTS } from '../../../../core/gate/contract/policy.ts';
import type { RealDaemon } from './real-daemon.ts';

/** ONE MADE-UP PHONE for a real daemon in a test: a paired device with one push subscription, and how many pushes it was sent. */
/** Catches every push at the process boundary: nothing leaves the machine. */
export const PRELOAD = join(import.meta.dir, 'push-capture-preload.ts');
// Now, not a fixed day: the daemon removes a paired device idle for 30 days, so a planted date aged out of the test on 2026-12-10.
const AT = new Date().toISOString();
const DEVICE = `fy_device_id_${'p'.repeat(22)}`;

/** One enrolled phone, planted as state for a daemon whose identity is planted too (a device grant belongs to ONE daemon id). */
export async function enrolment(): Promise<Record<string, string>> {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const spki = publicKey.export({ format: 'der', type: 'spki' });
  const daemonId = `fy_daemon_${createHash('sha256').update(spki).digest('base64url')}`;
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const point = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const device = generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' });
  return {
    'state/kernel/identity.json': `${JSON.stringify({
      schemaVersion: 1,
      privateKeyPem: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
    })}\n`,
    'state/access/devices.json': JSON.stringify({
      format: 1,
      daemonId,
      devices: [
        {
          id: DEVICE,
          daemonId,
          name: 'Phone',
          platform: 'browser',
          createdAt: AT,
          lastSeenAt: AT,
          publicKey: Buffer.from(device).toString('base64url'),
          grants: FULL_DEVICE_GRANTS,
        },
      ],
    }),
    'state/access/push.json': JSON.stringify({
      format: 1,
      subscriptions: [
        {
          id: 'push-aaaaaaaa-1111-4111-8111-111111111111',
          deviceId: DEVICE,
          deviceName: 'Phone',
          subscription: {
            endpoint: 'https://fcm.googleapis.com/send/abc',
            expirationTime: null,
            keys: {
              p256dh: Buffer.from(point).toString('base64url'),
              auth: Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url'),
            },
          },
          createdAt: AT,
          updatedAt: AT,
        },
      ],
    }),
  };
}

/** How many pushes the phone was sent since the daemon started. */
export const pushes = async (daemon: RealDaemon): Promise<number> => {
  const text = await readFile(join(daemon.home, 'pushes.log'), 'utf8').catch(() => '');
  return text.split('\n').filter(line => line !== '').length;
};
