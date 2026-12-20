import type { Instant } from '@ferretry/std';
import type { WorkerKeyRotationRefusal, WorkerKeyRotationRequest } from '../../../contract/index.ts';
import type { DeviceKeyRotationPort } from '../step-up/types.ts';

/** What the rotation needs to know about the workers Access holds. */
export interface RegisteredWorkers {
  /** Whether this id is a registered worker machine (not a browser, not a revoked or unknown id). */
  isWorker(id: string): boolean;
  /** The worker's CURRENT public key, or nothing once it is gone or idle-expired. */
  deviceKey(id: string): Promise<string | undefined>;
}

/** Who is asking: the session's proven device and the transcript of the session that carries the request, never a body field. */
export interface WorkerKeyRotationCaller {
  readonly deviceId: string | undefined;
  readonly transcriptHash?: Uint8Array;
  readonly appSession?: string;
}

export type WorkerKeyRotationOutcome =
  | { readonly ok: true; readonly keyRotatedAt: Instant }
  | { readonly ok: false; readonly refusal: WorkerKeyRotationRefusal };

const refuse = (refusal: WorkerKeyRotationRefusal): WorkerKeyRotationOutcome => ({ ok: false, refusal });

/**
 * A WORKER REPLACES ITS OWN KEY. The session was opened by the CURRENT key; the NEW key signs this session's rotation message
 * (`deviceRotateMessage`, bound to the transcript, the worker and the key), so the proof stands for one session, one worker, one
 * key. The swap is the browser's own (`DeviceKeyRotationPort.rotate`): the new key is written first, every other session the
 * worker holds lapses, and the audit line names ids only.
 *
 * Nothing changes on any refusal. The checks run cheapest first and the proof before the same-key check, so a replay of an
 * accepted rotation in its own session answers `same-key` and in any other session answers `bad-proof`.
 */
export class WorkerKeyRotationService {
  constructor(
    private readonly deps: {
      readonly workers: RegisteredWorkers;
      readonly rotation: Pick<DeviceKeyRotationPort, 'verify' | 'rotate'>;
      readonly now: () => Instant;
    },
  ) {}

  async rotate(caller: WorkerKeyRotationCaller, request: WorkerKeyRotationRequest): Promise<WorkerKeyRotationOutcome> {
    const { deviceId, transcriptHash } = caller;
    if (deviceId === undefined || !this.deps.workers.isWorker(deviceId)) return refuse('not-a-worker');
    if (transcriptHash === undefined) return refuse('no-session');
    const current = await this.deps.workers.deviceKey(deviceId);
    if (current === undefined) return refuse('gone');
    if (!(await this.deps.rotation.verify({ transcriptHash, deviceId, ...request }))) return refuse('bad-proof');
    if (request.deviceKey === current) return refuse('same-key');
    const rotated = await this.deps.rotation.rotate({
      deviceId,
      deviceKey: request.deviceKey,
      transcriptHash,
      ...(caller.appSession === undefined ? {} : { appSession: caller.appSession }),
    });
    return rotated ? { ok: true, keyRotatedAt: this.deps.now() } : refuse('gone');
  }
}
