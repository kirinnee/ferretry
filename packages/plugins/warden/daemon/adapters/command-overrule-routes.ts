import { ApiError, jsonResponse, type CallContext, type RouteHandler } from '@ferretry/kernel/contract';
import { isFerretCall, parseActor } from '@ferretry/core-gate/contract';
import { CommandOverruleRequestSchema } from '../../contract/command-overrule.ts';
import type { CommandOverrules } from '../lib/command-overrules.ts';
import { parseBody } from '../lib/body.ts';

/** Gate applies warden.configure and its normal device step-up. Connectors are also refused here. */
function person(call: CallContext): void {
  if (
    call.credential === undefined ||
    call.credential.tokenClass === 'connector' ||
    parseActor(call.actor ?? '').kind === 'connector' ||
    isFerretCall(call)
  )
    throw new ApiError(403, 'Only the owner can allow a refused command once.', 'owner_only');
}

export function commandOverruleRoutes(
  service: Pick<CommandOverrules, 'list' | 'allow'>,
): Readonly<Record<string, RouteHandler>> {
  return {
    'GET /v1/warden/command-refusals': async call => {
      person(call);
      return jsonResponse(await service.list());
    },
    'POST /v1/warden/command-overrule': async call => {
      person(call);
      const { refusal } = await parseBody(call.request, CommandOverruleRequestSchema, { maxBytes: 256 });
      let answer: { readonly told: boolean; readonly until: number; readonly live: boolean };
      try {
        answer = await service.allow(refusal);
      } catch {
        throw new ApiError(
          409,
          'This refusal is gone, already used, expired, or belongs to another launch.',
          'overrule_refused',
        );
      }
      if (!answer.live) throw new ApiError(409, 'Not allowed: the ferret was relaunched.', 'overrule_refused');
      // The instant, not a clock text: the app shows it in the owner's own time.
      return jsonResponse({ refusal, state: 'allowed', told: answer.told, until: answer.until });
    },
  };
}
