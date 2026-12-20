import {
  type ApiRoute,
  errorResponse,
  jsonResponse,
  parseBody,
  WORKER_KEY_ROTATION_PATH,
  WORKER_KEY_ROTATION_PRINCIPAL,
  WORKER_KEY_ROTATION_STATUS,
  WorkerKeyRotatedSchema,
  WorkerKeyRotationRequestSchema,
  workerKeyRotationRefusalCode,
} from '../wire.ts';
import type { WorkerKeyRotationService } from '../workers/rotation.ts';

const REFUSAL_WORDS = {
  'not-a-worker': 'only a registered worker machine may replace its own key here',
  'no-session': 'a key is replaced inside a session that carries its proof; this request was not carried by one',
  'bad-proof': "the new key did not sign this session's rotation message; make a fresh key and sign again",
  'same-key': 'that is the key this machine already uses; make a fresh key',
  gone: 'this machine is no longer registered; register it again with a new code',
} as const;

/**
 * `POST /v1/workers/key`: a worker's key rotation. Gate's real admission lets only a registered worker reach it
 * (`principal: 'worker'`); who is asking comes from the session's proven principal and its transcript, never the body.
 */
export function workerRotationRoutes(service: WorkerKeyRotationService): readonly ApiRoute[] {
  return [
    {
      method: 'POST',
      path: WORKER_KEY_ROTATION_PATH,
      minimum: 'authenticated',
      caller: 'person',
      principal: WORKER_KEY_ROTATION_PRINCIPAL,
      noStore: true,
      naturallyIdempotent:
        'a repeat of an accepted rotation names the key the worker already holds, and is refused as same-key with nothing changed',
      audit: { skip: 'the key swap writes its own device.key-rotated line (ids only, never a key)' },
      guard: { none: 'a replacement public key and its signature; the answer is an instant' },
      handle: async ({ request }) => {
        const principal = request.principal;
        const body = await parseBody(request, WorkerKeyRotationRequestSchema);
        const outcome = await service.rotate(
          {
            deviceId: principal?.kind === 'device' ? principal.holder : undefined,
            ...(request.transcriptHash === undefined ? {} : { transcriptHash: request.transcriptHash }),
            ...(principal?.kind === 'device' ? { appSession: principal.appSession ?? principal.session } : {}),
          },
          body,
        );
        if (outcome.ok)
          return jsonResponse(WorkerKeyRotatedSchema.parse({ rotated: true, keyRotatedAt: outcome.keyRotatedAt }));
        return errorResponse(
          WORKER_KEY_ROTATION_STATUS[outcome.refusal],
          REFUSAL_WORDS[outcome.refusal],
          workerKeyRotationRefusalCode(outcome.refusal),
        );
      },
    },
  ];
}
