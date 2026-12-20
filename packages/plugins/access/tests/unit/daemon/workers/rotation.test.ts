import { describe, expect, test } from 'bun:test';
import type { Instant } from '@ferretry/std';
import { workerKeyRotationRefusalCode, type WorkerKeyRotationRefusal } from '../../../../contract/index.ts';
import {
  deviceRotateMessage,
  type Ed25519Verifier,
  verifyDeviceProof,
} from '../../../../daemon/lib/proof/device-proof.ts';
import { workerRotationRoutes } from '../../../../daemon/lib/routes/worker-rotation.ts';
import { type RegisteredWorkers, WorkerKeyRotationService } from '../../../../daemon/lib/workers/rotation.ts';
import { jsonBody, respond } from '../../../support/daemon/call.ts';

/**
 * A WORKER REPLACES ITS OWN KEY, with REAL Ed25519 keys and the REAL proof check: only the swap itself is a recorder.
 * Every refusal is asserted to change nothing (no `rotate` call), and each is the one the rule names.
 */

const WORKER = `fy_device_id_${'w'.repeat(22)}`;
const PHONE = `fy_device_id_${'p'.repeat(22)}`;
const NOW = '2026-12-20T10:00:00.000Z' as Instant;
const SPKI_PREFIX = Uint8Array.from([0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00]);

const verifier: Ed25519Verifier = {
  verifyEd25519: async (publicKeySpki, signature, message) => {
    try {
      const key = await crypto.subtle.importKey('spki', new Uint8Array(publicKeySpki), { name: 'Ed25519' }, false, [
        'verify',
      ]);
      return await crypto.subtle.verify('Ed25519', key, new Uint8Array(signature), new Uint8Array(message));
    } catch {
      return false;
    }
  },
};

async function makeKey() {
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey));
  return { publicKey: Buffer.from(spki).toString('base64url'), privateKey: pair.privateKey };
}
type Key = Awaited<ReturnType<typeof makeKey>>;

const transcript = (seed: number) => new Uint8Array(32).fill(seed);

async function sign(key: Key, transcriptHash: Uint8Array, deviceId = WORKER, over = key.publicKey) {
  const signature = await crypto.subtle.sign(
    'Ed25519',
    key.privateKey,
    new Uint8Array(deviceRotateMessage(transcriptHash, deviceId, over)),
  );
  return { deviceKey: over, proof: Buffer.from(signature).toString('base64url') };
}

async function setup(options: { readonly workers?: readonly string[] } = {}) {
  const current = await makeKey();
  const keys = new Map<string, string>([[WORKER, current.publicKey]]);
  const workers = new Set(options.workers ?? [WORKER]);
  const swaps: { deviceId: string; deviceKey: string; appSession?: string }[] = [];
  let revoked = false;
  const registered: RegisteredWorkers = {
    isWorker: id => workers.has(id),
    deviceKey: async id => (revoked ? undefined : keys.get(id)),
  };
  const service = new WorkerKeyRotationService({
    workers: registered,
    rotation: {
      verify: async ({ transcriptHash, deviceId, deviceKey, proof }) =>
        await verifyDeviceProof(verifier, deviceKey, proof, deviceRotateMessage(transcriptHash, deviceId, deviceKey)),
      rotate: async input => {
        if (revoked) return false;
        swaps.push({
          deviceId: input.deviceId,
          deviceKey: input.deviceKey,
          ...(input.appSession === undefined ? {} : { appSession: input.appSession }),
        });
        keys.set(input.deviceId, input.deviceKey);
        return true;
      },
    },
    now: () => NOW,
  });
  const routes = workerRotationRoutes(service);
  const post = async (body: unknown, overrides: { device?: string; transcriptHash?: Uint8Array } = {}) => {
    const device = overrides.device ?? WORKER;
    return await respond(routes, 'POST /v1/workers/key', {
      body: JSON.stringify(body),
      device: { deviceId: device, appSession: 'app-1' },
      ...(overrides.transcriptHash === undefined ? {} : { transcriptHash: overrides.transcriptHash }),
    });
  };
  return { current, keys, swaps, service, routes, post, revoke: () => (revoked = true) };
}

const refused = async (
  response: Awaited<ReturnType<typeof respond>>,
  refusal: WorkerKeyRotationRefusal,
  status: number,
) => {
  expect(response.status).toBe(status);
  expect(jsonBody(response).code).toBe(workerKeyRotationRefusalCode(refusal));
};

describe('worker key rotation', () => {
  test('replaces the key on proof of the new key over this session, and says when, never the key', async () => {
    const s = await setup();
    const next = await makeKey();
    const hash = transcript(1);
    const response = await s.post(await sign(next, hash), { transcriptHash: hash });
    expect(response.status).toBe(200);
    expect(jsonBody(response)).toEqual({ rotated: true, keyRotatedAt: NOW });
    expect(response.body).not.toContain(next.publicKey);
    expect(s.swaps).toEqual([{ deviceId: WORKER, deviceKey: next.publicKey, appSession: 'app-1' }]);
    expect(s.keys.get(WORKER)).toBe(next.publicKey);
  });

  test('a proof signed by some other key than the one named is refused: bad-proof, nothing changed', async () => {
    const s = await setup();
    const next = await makeKey();
    const thief = await makeKey();
    const hash = transcript(1);
    await refused(
      await s.post(await sign(thief, hash, WORKER, next.publicKey), { transcriptHash: hash }),
      'bad-proof',
      403,
    );
    expect(s.swaps).toEqual([]);
    expect(s.keys.get(WORKER)).toBe(s.current.publicKey);
  });

  test('a proof made for another session (replay) is refused: bad-proof', async () => {
    const s = await setup();
    const next = await makeKey();
    const body = await sign(next, transcript(1));
    await refused(await s.post(body, { transcriptHash: transcript(2) }), 'bad-proof', 403);
    expect(s.swaps).toEqual([]);
  });

  test('a proof made for another worker is refused: bad-proof', async () => {
    const s = await setup();
    const next = await makeKey();
    const hash = transcript(1);
    await refused(await s.post(await sign(next, hash, PHONE), { transcriptHash: hash }), 'bad-proof', 403);
    expect(s.swaps).toEqual([]);
  });

  test('the same proof sent again in its own session is refused: same-key, one swap only', async () => {
    const s = await setup();
    const next = await makeKey();
    const hash = transcript(1);
    const body = await sign(next, hash);
    expect((await s.post(body, { transcriptHash: hash })).status).toBe(200);
    await refused(await s.post(body, { transcriptHash: hash }), 'same-key', 409);
    expect(s.swaps).toHaveLength(1);
  });

  test('the current key as the "new" key is refused: same-key', async () => {
    const s = await setup();
    const hash = transcript(1);
    await refused(await s.post(await sign(s.current, hash), { transcriptHash: hash }), 'same-key', 409);
    expect(s.swaps).toEqual([]);
  });

  test('a device that is not a worker is refused: not-a-worker, even with a valid proof', async () => {
    const s = await setup();
    const next = await makeKey();
    const hash = transcript(1);
    await refused(
      await s.post(await sign(next, hash, PHONE), { device: PHONE, transcriptHash: hash }),
      'not-a-worker',
      403,
    );
    expect(s.swaps).toEqual([]);
  });

  test('a caller that is no device at all is refused: not-a-worker', async () => {
    const s = await setup();
    const response = await respond(s.routes, 'POST /v1/workers/key', {
      host: true,
      body: JSON.stringify(await sign(await makeKey(), transcript(1))),
      transcriptHash: transcript(1),
    });
    await refused(response, 'not-a-worker', 403);
  });

  test('a request no session carried is refused: no-session', async () => {
    const s = await setup();
    await refused(await s.post(await sign(await makeKey(), transcript(1))), 'no-session', 400);
    expect(s.swaps).toEqual([]);
  });

  test('a worker revoked before the write is refused: gone', async () => {
    const s = await setup();
    const next = await makeKey();
    const hash = transcript(1);
    const body = await sign(next, hash);
    s.revoke();
    await refused(await s.post(body, { transcriptHash: hash }), 'gone', 404);
  });

  test('a key that is not an Ed25519 key, a wrong length or an extra field never reaches the service', async () => {
    const s = await setup();
    const hash = transcript(1);
    for (const body of [
      { deviceKey: 'short', proof: 'p'.repeat(86) },
      { deviceKey: 'M'.repeat(59), proof: 'p'.repeat(86), extra: 1 },
      {},
    ]) {
      const response = await s.post(body, { transcriptHash: hash });
      expect(response.status).toBe(400);
    }
    // a well-sized key without the Ed25519 prefix is a bad proof, never stored
    const bogus = Buffer.concat([Buffer.alloc(12, 1), Buffer.alloc(32, 2)]).toString('base64url');
    expect(bogus).toHaveLength(59);
    await refused(
      await s.post({ deviceKey: bogus, proof: 'p'.repeat(86) }, { transcriptHash: hash }),
      'bad-proof',
      403,
    );
    expect(SPKI_PREFIX).toHaveLength(12);
    expect(s.swaps).toEqual([]);
  });
});
