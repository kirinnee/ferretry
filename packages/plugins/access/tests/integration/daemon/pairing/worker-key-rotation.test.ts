import { describe, it } from 'bun:test';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import should from 'should';
import { StatePairingRepository } from '../../../../daemon/adapters/pairing/state-pairing-repository.ts';
import { AuditedPairingService, PairingDeviceRegistry } from '../../../../daemon/lib/pairing/index.ts';
import { deviceRotateMessage, verifyDeviceProof } from '../../../../daemon/lib/proof/device-proof.ts';
import { workerRotationRoutes } from '../../../../daemon/lib/routes/worker-rotation.ts';
import { WorkerKeyRotationService } from '../../../../daemon/lib/workers/rotation.ts';
import { type DaemonId, DevicesFile } from '../../../../daemon/lib/wire.ts';
import { jsonBody, respond } from '../../../support/daemon/call.ts';

/**
 * A WORKER ROTATES ITS KEY THROUGH THE REAL STATE FILE: register a worker, replace its key over the route with a real Ed25519
 * proof, and read the result back from `devices.json` after a restart. The old key stops being the worker's at once, the
 * security log says WHICH worker and never a key, and a second rotation in the same session changes nothing.
 */

const DAEMON_ID = `fy_daemon_${'a'.repeat(43)}` as DaemonId;
const verifier = {
  verifyEd25519: async (spki: Uint8Array, signature: Uint8Array, message: Uint8Array) => {
    try {
      const key = await crypto.subtle.importKey('spki', new Uint8Array(spki), { name: 'Ed25519' }, false, ['verify']);
      return await crypto.subtle.verify('Ed25519', key, new Uint8Array(signature), new Uint8Array(message));
    } catch {
      return false;
    }
  },
};

async function makeKey() {
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  return {
    publicKey: Buffer.from(await crypto.subtle.exportKey('spki', pair.publicKey)).toString('base64url'),
    privateKey: pair.privateKey,
  };
}

async function boot(folder: MemoryStateFolder, now: { ms: number }) {
  const repository = new StatePairingRepository(folder.port([DevicesFile]));
  const opened = await repository.open({ daemonId: DAEMON_ID, daemonName: 'workstation' });
  const credentials = new PairingDeviceRegistry(DAEMON_ID, opened.devices);
  const lines: { event: string; subject?: string; detail?: unknown }[] = [];
  let sequence = 0;
  const service = new AuditedPairingService(
    {
      daemonId: DAEMON_ID,
      daemonName: 'workstation',
      reach: () => ({
        advertisement: { kind: 'address', url: 'https://workstation.example.test', origin: 'operator' },
      }),
      carriers: { current: () => [{ kind: 'direct', url: 'https://workstation.example.test' }] },
      clock: { now: () => now.ms },
      cryptography: {
        pairingCode: () => '7F3K-Q2ND',
        pairingId: () => `fy_pair_${'b'.repeat(22)}`,
        deviceId: () => {
          sequence += 1;
          return `fy_device_id_${String(sequence).padStart(22, 'w')}`;
        },
      },
      devices: repository,
      credentials,
    },
    {
      log: async draft => {
        lines.push(draft as never);
      },
      alert: { newDevicePaired: async () => undefined },
      failures: () => undefined,
    },
  );
  const rotation = new WorkerKeyRotationService({
    workers: service,
    rotation: {
      verify: async ({ transcriptHash, deviceId, deviceKey, proof }) =>
        await verifyDeviceProof(verifier, deviceKey, proof, deviceRotateMessage(transcriptHash, deviceId, deviceKey)),
      rotate: async ({ deviceId, deviceKey }) => await service.rotateDeviceKey(deviceId, deviceKey),
    },
    now: () => new Date(now.ms).toISOString() as never,
  });
  return { service, lines, routes: workerRotationRoutes(rotation), document: () => folder.raw(DevicesFile) };
}

describe('a worker rotates its key through the real devices file', () => {
  it('replaces the key, kills the old one at once, audits ids only, and survives a restart', async () => {
    const folder = new MemoryStateFolder();
    const now = { ms: Date.parse('2026-12-20T12:00:00.000Z') };
    const first = await boot(folder, now);
    const old = await makeKey();
    first.service.mint('full', 'laptop', 'worker');
    const redeemed = await first.service.redeemInSession(
      { code: '7F3K-Q2ND', deviceName: 'build box', deviceKey: old.publicKey, prove: async () => true },
      { kind: 'relay' },
    );
    should(redeemed.kind).not.equal('refused');
    const workerId = `fy_device_id_${'1'.padStart(22, 'w')}`;
    should(first.service.isWorker(workerId)).be.true();
    should(await first.service.deviceKey(workerId)).equal(old.publicKey);

    const next = await makeKey();
    const hash = new Uint8Array(32).fill(7);
    const signature = await crypto.subtle.sign(
      'Ed25519',
      next.privateKey,
      new Uint8Array(deviceRotateMessage(hash, workerId, next.publicKey)),
    );
    const body = JSON.stringify({ deviceKey: next.publicKey, proof: Buffer.from(signature).toString('base64url') });
    const call = { body, device: { deviceId: workerId, appSession: 'a' }, transcriptHash: hash };

    const answer = await respond(first.routes, 'POST /v1/workers/key', call);
    should(answer.status).equal(200);
    should(jsonBody(answer)).have.property('rotated', true);

    // The old key is the worker's no more; the new one is.
    should(await first.service.deviceKey(workerId)).equal(next.publicKey);
    // The same request again, in the same session, changes nothing.
    should((await respond(first.routes, 'POST /v1/workers/key', call)).status).equal(409);
    // A restart reads the new key back from the file.
    const second = await boot(folder, now);
    should(await second.service.deviceKey(workerId)).equal(next.publicKey);
    should(second.service.isWorker(workerId)).be.true();

    const rotated = first.lines.filter(line => line.event === 'device.key-rotated');
    should(rotated).have.length(1);
    should(rotated[0]?.subject).equal(workerId);
    const everything = JSON.stringify(first.lines) + answer.body;
    should(everything).not.containEql(old.publicKey);
    should(everything).not.containEql(next.publicKey);
  });
});
