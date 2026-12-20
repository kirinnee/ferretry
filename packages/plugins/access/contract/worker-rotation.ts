import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';

/**
 * A WORKER'S KEY ROTATION ROUTE (`docs/remotes.md`, "Key rotation"; `docs/design/zero-trust.md` B6).
 *
 * A browser replaces its device key inside a passkey ceremony (`POST /v1/unlock`, `/v1/step-up`). A worker holds no passkey and
 * Gate refuses it every route but its own, so this is the one route a worker can carry a rotation on. Access owns it.
 *
 * WHO MAY CALL. Only a registered worker machine. The route declares `principal: 'worker'` and Gate's real admission does the
 * rest: a browser, the admin token, a ferret, a warden or a connector is refused with `worker_only`, and a worker is refused on
 * every other route with `worker_not_admitted`. No passkey unlock is asked (a worker holds none) and no capability (a worker's
 * grants are all off by construction).
 *
 * WHAT PROVES THE CURRENT KEY. The request is carried by a session the CURRENT key opened (every session proves its device key
 * over its transcript), so a caller without the current key has no session to send this on. The NEW key then signs
 * `deviceRotateMessage(transcriptHash, deviceId, newKey)` over THAT session, so the proof names the session, the worker and the
 * key: it can be presented in no other session, for no other worker, and for no other key.
 *
 * WHAT HAPPENS. The new key is registered and the old one stops opening sessions at once; every OTHER session the worker holds
 * lapses and reopens on the new key (the carrying session is spared so the answer reaches the worker). The audit line is
 * `device.key-rotated` with the worker's id and never a key.
 *
 * REFUSED, in this order, with nothing changed:
 *   `not-a-worker` the session's device is not a registered worker. Gate has already refused every such caller; this is the same
 *                 rule asked a second time by the route that is about to replace a key, because a wrong answer here is a stolen machine;
 *   `no-session`  the request was not carried by a session (no transcript to sign over);
 *   `gone`        the worker's current key is not held (revoked or idle-expired);
 *   `bad-proof`   the proof is not the new key's signature over this session's rotation message;
 *   `same-key`    the new key IS the current key, so a replay of an accepted rotation in its own session changes nothing;
 *   `gone` again  if the worker was revoked while the swap was being written.
 */
export const WORKER_KEY_ROTATION_ROUTE = 'POST /v1/workers/key' as const;

/** The path half of {@link WORKER_KEY_ROTATION_ROUTE}, for the worker program's own request. */
export const WORKER_KEY_ROTATION_PATH = '/v1/workers/key' as const;

/** The one principal this route admits. It is the manifest's `principal` value, so Gate (not this plugin) enforces it. */
export const WORKER_KEY_ROTATION_PRINCIPAL = 'worker' as const;

/** The audit kind the daemon writes: the existing `device.key-rotated`, actor `device:<id>`, changes by id only. */
export const WORKER_KEY_ROTATION_AUDIT_KIND = 'device.key-rotated' as const;

const Base64UrlOf = (length: number) =>
  z
    .string()
    .regex(/^[A-Za-z0-9_-]+$/u, 'not unpadded base64url')
    .length(length, 'wrong encoded length');

/**
 * The new key (an Ed25519 SubjectPublicKeyInfo, 44 bytes) and its signature (64 bytes), both unpadded base64url. The daemon
 * checks the SPKI prefix as well, so a key that could never authenticate is refused instead of stored.
 */
export const WorkerKeyRotationRequestSchema = z.strictObject({
  deviceKey: Base64UrlOf(59),
  proof: Base64UrlOf(86),
});
export type WorkerKeyRotationRequest = z.infer<typeof WorkerKeyRotationRequestSchema>;

/** What the worker is told: the replacement stands from `keyRotatedAt`. Never a key. */
export const WorkerKeyRotatedSchema = z.strictObject({ rotated: z.literal(true), keyRotatedAt: InstantSchema });
export type WorkerKeyRotated = z.infer<typeof WorkerKeyRotatedSchema>;

/** Why a rotation was refused. */
export const WORKER_KEY_ROTATION_REFUSALS = ['not-a-worker', 'no-session', 'bad-proof', 'same-key', 'gone'] as const;
export type WorkerKeyRotationRefusal = (typeof WORKER_KEY_ROTATION_REFUSALS)[number];

/** The error `code` a refusal answers with: `worker_key_<reason>` (`worker_key_bad_proof`). */
export const workerKeyRotationRefusalCode = (refusal: WorkerKeyRotationRefusal): string =>
  `worker_key_${refusal.replaceAll('-', '_')}`;

/** The status each refusal answers with. */
export const WORKER_KEY_ROTATION_STATUS: Readonly<Record<WorkerKeyRotationRefusal, 400 | 403 | 404 | 409>> = {
  'not-a-worker': 403,
  'no-session': 400,
  'bad-proof': 403,
  'same-key': 409,
  gone: 404,
};
