import { describe, it } from 'bun:test';
import should from 'should';
import {
  WORKER_KEY_ROTATION_REFUSALS,
  WORKER_KEY_ROTATION_ROUTE,
  WORKER_KEY_ROTATION_STATUS,
  WorkerKeyRotatedSchema,
  WorkerKeyRotationRequestSchema,
  workerKeyRotationRefusalCode,
} from '../../../contract/worker-rotation.ts';

const KEY = 'M'.repeat(59);
const PROOF = 'p'.repeat(86);

describe('worker key rotation contract', () => {
  it('names the one route', () => {
    should(WORKER_KEY_ROTATION_ROUTE).equal('POST /v1/workers/key');
  });

  it('takes a key and a proof of exactly the encoded lengths and nothing else', () => {
    should(WorkerKeyRotationRequestSchema.safeParse({ deviceKey: KEY, proof: PROOF }).success).be.true();
    should(WorkerKeyRotationRequestSchema.safeParse({ deviceKey: KEY.slice(1), proof: PROOF }).success).be.false();
    should(WorkerKeyRotationRequestSchema.safeParse({ deviceKey: KEY, proof: `${PROOF}p` }).success).be.false();
    should(
      WorkerKeyRotationRequestSchema.safeParse({ deviceKey: `${KEY.slice(1)}=`, proof: PROOF }).success,
    ).be.false();
    should(
      WorkerKeyRotationRequestSchema.safeParse({ deviceKey: KEY, proof: PROOF, deviceId: 'x' }).success,
    ).be.false();
  });

  it('answers with the instant and never a key', () => {
    should(
      WorkerKeyRotatedSchema.safeParse({ rotated: true, keyRotatedAt: '2026-12-20T10:00:00.000Z' }).success,
    ).be.true();
    should(
      WorkerKeyRotatedSchema.safeParse({ rotated: true, keyRotatedAt: '2026-12-20T10:00:00.000Z', deviceKey: KEY })
        .success,
    ).be.false();
  });

  it('gives every refusal its own code and status', () => {
    const codes = WORKER_KEY_ROTATION_REFUSALS.map(workerKeyRotationRefusalCode);
    should(new Set(codes).size).equal(WORKER_KEY_ROTATION_REFUSALS.length);
    should(codes).containEql('worker_key_bad_proof');
    for (const refusal of WORKER_KEY_ROTATION_REFUSALS) should(WORKER_KEY_ROTATION_STATUS[refusal]).be.a.Number();
  });
});
