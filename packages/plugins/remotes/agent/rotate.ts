import type {
  AmendedRotation,
  PrivateKeyHandle,
  RotatingSession,
  RotationRequest,
  SessionKeyRotation,
} from '@ferretry/app/pair-client';
import { WORKER_KEY_ROTATION_PATH, WorkerKeyRotatedSchema } from '@ferretry/plugin-access/contract';
import type { DeviceKey } from './device-key.ts';
import {
  discardPendingIdentity,
  loadPendingIdentity,
  promotePendingIdentity,
  stagePendingIdentity,
  type WorkerIdentity,
} from './key-file.ts';

/**
 * KEY ROTATION, the worker's half (`docs/design/zero-trust.md` B6; the proof is the app's `deviceRotateMessage`, signed by the NEW
 * key over the session that carries it).
 *
 * The daemon may take the new key and the answer may be lost, so a key is never swapped on a guess: the replacement is KEPT BESIDE
 * the current identity (`identity.pending.json`, `0600`) until the daemon's answer settles it. `rotated` renames it over the
 * identity in one atomic step; `refused` forgets it; a lost answer leaves it, and the session transport then tries the pending key
 * once when the old one is refused (the same recovery the browser has), promoting it when that opens.
 *
 * THE ROUTE IT CALLS is Access's `POST /v1/workers/key`: Gate admits a registered worker there and nobody else. The session that
 * carries the request was opened by the CURRENT key, and `amend` puts the pending key's proof over THAT session's transcript in the
 * body (the transport asks it to, on the session that will carry the request), so the daemon can verify it and no other session can
 * replay it. The daemon never asks a worker to rotate: a worker rotates when it chooses to.
 */

/** The transport's rotation port, over the key directory. It amends only the rotation request; every other request passes as it was. */
export class FileKeyRotation implements SessionKeyRotation {
  constructor(
    private readonly directory: string,
    private readonly handleFor: (privateKey: string) => Promise<PrivateKeyHandle>,
  ) {}

  /**
   * Turns the rotation request into the proof-carrying one: only a POST to the worker route, and only while a replacement is
   * staged beside the identity. Anything else is untouched, so a worker's link and every other request pass as they were.
   */
  async amend<Request extends RotationRequest>(
    session: RotatingSession,
    daemon: { readonly daemonId: string; readonly deviceId: string },
    request: Request,
  ): Promise<AmendedRotation<Request>> {
    const unchanged = { request, rotated: false };
    if (request.method.toUpperCase() !== 'POST' || request.path !== WORKER_KEY_ROTATION_PATH) return unchanged;
    const pending = loadPendingIdentity(this.directory);
    if (pending === undefined) return unchanged;
    const rotation = await session.signRotation(
      daemon.deviceId,
      await this.handleFor(pending.privateKey),
      pending.publicKey,
    );
    return { request: { ...request, body: rotation }, rotated: true };
  }

  /** The daemon ANSWERED a request that carried a replacement: `rotated` promotes it, anything else forgets it. */
  async settle(_daemonId: string, answer: { readonly status: number; readonly body: unknown }): Promise<void> {
    const taken = answer.status >= 200 && answer.status < 300 && WorkerKeyRotatedSchema.safeParse(answer.body).success;
    if (taken) promotePendingIdentity(this.directory);
    else discardPendingIdentity(this.directory);
  }

  async pending(): Promise<PrivateKeyHandle | undefined> {
    const pending = loadPendingIdentity(this.directory);
    return pending === undefined ? undefined : await this.handleFor(pending.privateKey);
  }

  async promote(): Promise<void> {
    promotePendingIdentity(this.directory);
  }

  async discard(): Promise<void> {
    discardPendingIdentity(this.directory);
  }
}

export interface RotatePorts {
  readonly directory: string;
  readonly identity: WorkerIdentity;
  readonly newKey: () => Promise<DeviceKey>;
  /** Carries the new key and its proof to the daemon on a live session and returns its verdict; throws when no answer came. */
  readonly submit: (key: DeviceKey) => Promise<'rotated' | 'refused'>;
}

/** `unsettled`: no answer arrived, the pending key stays for the transport's recovery. */
export async function rotateKey(ports: RotatePorts): Promise<'rotated' | 'refused' | 'unsettled'> {
  const key = await ports.newKey();
  stagePendingIdentity(ports.directory, { ...ports.identity, publicKey: key.publicKey, privateKey: key.privateKey });
  let verdict: 'rotated' | 'refused';
  try {
    verdict = await ports.submit(key);
  } catch {
    return 'unsettled';
  }
  if (verdict === 'rotated') promotePendingIdentity(ports.directory);
  else discardPendingIdentity(ports.directory);
  return verdict;
}

/** What `submit` needs of the session transport: one request, its answer. A request with no answer throws. */
export interface RotationSender {
  request(given: { readonly method: string; readonly path: string; readonly body: unknown }): Promise<{
    readonly status: number;
    readonly body: unknown;
  }>;
}

/**
 * The `submit` port, over the worker's own session transport: the route's request goes out empty and `FileKeyRotation.amend`
 * fills in the proof on the session that carries it. `rotated` only when the daemon's answer says so; a refusal is `refused`
 * (the old key stays); a request that got no answer throws, which `rotateKey` reports as `unsettled`.
 */
export const submitOverTransport = (sender: RotationSender) => async (): Promise<'rotated' | 'refused'> => {
  const answer = await sender.request({ method: 'POST', path: WORKER_KEY_ROTATION_PATH, body: {} });
  return answer.status >= 200 && answer.status < 300 && WorkerKeyRotatedSchema.safeParse(answer.body).success
    ? 'rotated'
    : 'refused';
};
