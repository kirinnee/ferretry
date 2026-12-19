import type { PrivateKeyHandle, SessionKeyRotation } from '@ferretry/app/pair-client';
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
 * DECLARED GAP: nothing asks a worker to rotate yet. A rotation rides a passkey ceremony today and Gate refuses a worker every route
 * but its link; the worker-principal route that accepts one is its own piece. This is the worker's side, ready for it.
 */

/** The transport's rotation port, over the key directory. It amends no request: a worker sends no unlock or step-up. */
export class FileKeyRotation implements SessionKeyRotation {
  constructor(
    private readonly directory: string,
    private readonly handleFor: (privateKey: string) => Promise<PrivateKeyHandle>,
  ) {}

  async amend<Request>(
    _session: unknown,
    _daemon: unknown,
    request: Request,
  ): Promise<{ request: Request; rotated: boolean }> {
    return { request, rotated: false };
  }

  async settle(): Promise<void> {}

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
