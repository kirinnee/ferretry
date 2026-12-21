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
      let answer: { readonly told: boolean; readonly until: number };
      try {
        answer = await service.allow(refusal);
      } catch {
        throw new ApiError(
          409,
          'This refusal is gone, already used, expired, or belongs to another launch.',
          'overrule_refused',
        );
      }
      return jsonResponse({
        refusal,
        state: 'allowed',
        told: answer.told,
        ...(answer.told
          ? {}
          : {
              message: `The ferret could not be told; the allowance still runs until ${new Date(answer.until).toISOString().slice(11, 16)} UTC.`,
            }),
      });
    },
  };
}
