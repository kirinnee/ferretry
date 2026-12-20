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
  KeyFileError,
  loadIdentity,
  type WorkerIdentity,
} from './key-file.ts';
import { lockRotation } from './key-lock.ts';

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
  private readonly candidates = new WeakMap<PrivateKeyHandle, string>();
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
    return { request: { ...request, body: rotation }, rotated: true, candidatePublicKey: pending.publicKey };
  }

  /**
   * The daemon ANSWERED a request that carried a replacement. `rotated` promotes it; a refusal that proves no swap happened
   * forgets it; any other answer (a 5xx after the swap, a `same-key` that says the daemon already holds it, a 2xx nobody can
   * read) settles nothing and KEEPS it, so the worker never holds only a key the daemon has already moved off.
   */
  async settle(
    _daemonId: string,
    answer: { readonly status: number; readonly body: unknown },
    candidatePublicKey?: string,
  ): Promise<void> {
    if (candidatePublicKey === undefined) return;
    const verdict = judgeAnswer(answer);
    if (verdict === 'rotated') promotePendingIdentity(this.directory, candidatePublicKey);
    else if (verdict === 'refused') discardPendingIdentity(this.directory, candidatePublicKey);
  }

  async pending(): Promise<PrivateKeyHandle | undefined> {
    const pending = loadPendingIdentity(this.directory);
    if (pending === undefined) return undefined;
    const handle = await this.handleFor(pending.privateKey);
    this.candidates.set(handle, pending.publicKey);
    return handle;
  }

  async promote(_daemonId?: string, candidate?: PrivateKeyHandle): Promise<void> {
    const key = candidate === undefined ? undefined : this.candidates.get(candidate);
    if (key !== undefined) promotePendingIdentity(this.directory, key);
  }

  async discard(_daemonId?: string, candidate?: PrivateKeyHandle): Promise<void> {
    const key = candidate === undefined ? undefined : this.candidates.get(candidate);
    if (key === undefined) return;
    // A refused reconnect may race a still-running rotation that the daemon has not accepted YET.
    const release = lockRotation(this.directory);
    if (release === undefined) return;
    try {
      discardPendingIdentity(this.directory, key);
    } finally {
      release();
    }
  }
}

/** What the daemon's answer proves about the swap: it happened, it did NOT happen, or the answer cannot say. */
export type RotationVerdict = 'rotated' | 'refused' | 'unsettled';

/** The statuses the route and Gate refuse with BEFORE any swap (`400 no-session`, `401`, `403 bad-proof / not-a-worker / worker_not_admitted`, `404 gone`). */
const REFUSED_BEFORE_ANY_SWAP: ReadonlySet<number> = new Set([400, 401, 403, 404]);

/**
 * What an answer to the rotation request proves. Only `rotated` (a 2xx the route's own body says) and the refusals made before the
 * swap are conclusive. Everything else is `unsettled`: a 5xx can follow the swap (the journal write throws after the key moved), `409
 * same-key` means the daemon ALREADY holds this key, and a 2xx with a body nobody can read may have swapped. Discarding the pending
 * key on any of those would leave the worker holding only a key the daemon no longer accepts.
 */
export function judgeAnswer(answer: { readonly status: number; readonly body: unknown }): RotationVerdict {
  if (answer.status >= 200 && answer.status < 300)
    return WorkerKeyRotatedSchema.safeParse(answer.body).success ? 'rotated' : 'unsettled';
  return REFUSED_BEFORE_ANY_SWAP.has(answer.status) ? 'refused' : 'unsettled';
}

export interface RotatePorts {
  readonly directory: string;
  readonly identity: WorkerIdentity;
  readonly newKey: () => Promise<DeviceKey>;
  /** Carries the new key and its proof to the daemon on a live session and returns what its answer proves; throws when no answer came. */
  readonly submit: (key: DeviceKey) => Promise<RotationVerdict>;
  /**
   * Opens a session on the daemon (any answer counts) and says whether it was reached. Opening it runs the transport's own recovery:
   * a daemon that already holds an earlier pending key refuses the old one and the transport promotes the pending one. Used before a
   * new key is staged over an unsettled one.
   */
  readonly reach: () => Promise<boolean>;
}

/**
 * `unsettled`: no answer settled it, the pending key stays for the transport's recovery.
 *
 * A key left pending by an earlier rotation is SETTLED FIRST, never overwritten: the daemon may already hold it, and staging a new key
 * over it would lose the only key that daemon accepts. The daemon is reached first; when that settles the old pending key (the
 * transport promoted it) the rotation goes on from there, when the daemon still accepts the current key the pending one was never
 * taken and is forgotten, and when the daemon cannot be reached nothing is staged and the answer is `unsettled`.
 */
export async function rotateKey(ports: RotatePorts): Promise<RotationVerdict> {
  const release = lockRotation(ports.directory);
  if (release === undefined)
    throw new KeyFileError('A key rotation is already running for this machine. Wait for it to finish, then retry.');
  try {
    return await rotateLocked(ports);
  } finally {
    release();
  }
}

async function rotateLocked(ports: RotatePorts): Promise<RotationVerdict> {
  const pending = loadPendingIdentity(ports.directory);
  if (pending !== undefined) {
    if (!(await ports.reach().catch(() => false))) return 'unsettled';
    // Still here after a session opened: the current key was accepted, so the daemon never took the pending one.
    discardPendingIdentity(ports.directory, pending.publicKey);
  }
  const key = await ports.newKey();
  const identity = loadIdentity(ports.directory) ?? ports.identity;
  stagePendingIdentity(ports.directory, { ...identity, publicKey: key.publicKey, privateKey: key.privateKey });
  let verdict: RotationVerdict;
  try {
    verdict = await ports.submit(key);
  } catch {
    return 'unsettled';
  }
  if (verdict === 'rotated') promotePendingIdentity(ports.directory, key.publicKey);
  else if (verdict === 'refused') discardPendingIdentity(ports.directory, key.publicKey);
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
 * fills in the proof on the session that carries it. The verdict is {@link judgeAnswer}'s: `rotated` only when the daemon's answer
 * says so, `refused` only for a refusal made before any swap; a request that got no answer throws, which `rotateKey` reports as
 * `unsettled`.
 */
export const submitOverTransport = (sender: RotationSender) => async (): Promise<RotationVerdict> =>
  judgeAnswer(await sender.request({ method: 'POST', path: WORKER_KEY_ROTATION_PATH, body: {} }));

/** The `reach` port: one cheap request, and ANY answer (a refusal included) proves a session opened. No answer at all is `false`. */
export const reachOverTransport = (sender: RotationSender) => async (): Promise<boolean> => {
  try {
    await sender.request({ method: 'GET', path: '/v1/health', body: undefined });
    return true;
  } catch {
    return false;
  }
};
