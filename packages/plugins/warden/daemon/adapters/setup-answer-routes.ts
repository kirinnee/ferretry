import { ApiError, jsonResponse, type CallContext, type RouteHandler } from '@ferretry/kernel/contract';
import { isFerretCall, parseActor } from '@ferretry/core-gate/contract';
import type { Instant } from '@ferretry/std';
import { WardenSetupAnswerBodySchema } from '../../contract/index.ts';
import { parseBody } from '../lib/body.ts';
import type { StateSetupAnswer } from './setup-answer-store.ts';

/** Only a person writes or reads it: no ferret, no connector, no call without a credential. Gate applies `warden.use` / `warden.configure`. */
function person(call: CallContext): void {
  if (
    call.credential === undefined ||
    call.credential.tokenClass === 'connector' ||
    parseActor(call.actor ?? '').kind === 'connector' ||
    isFerretCall(call)
  )
    throw new ApiError(403, 'Only the owner answers or reads the Warden setup question.', 'owner_only');
}

/** `GET` and `PUT /v1/warden/setup-answer`: whether a person answered the Warden's setup, and what. */
export function setupAnswerRoutes(
  store: Pick<StateSetupAnswer, 'read' | 'write'>,
  now: () => Instant,
): Readonly<Record<string, RouteHandler>> {
  return {
    'GET /v1/warden/setup-answer': async call => {
      person(call);
      return jsonResponse(await store.read());
    },
    'PUT /v1/warden/setup-answer': async call => {
      person(call);
      const { answer } = await parseBody(call.request, WardenSetupAnswerBodySchema, { maxBytes: 256 });
      return jsonResponse(await store.write(answer, now()));
    },
  };
}
