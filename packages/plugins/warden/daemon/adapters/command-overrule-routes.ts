import { ApiError, jsonResponse, type CallContext, type RouteHandler } from '@ferretry/kernel/contract';
import { isFerretCall, parseActor } from '@ferretry/core-gate/contract';
import { CommandOverruleRequestSchema } from '../../contract/command-overrule.ts';
import type { CommandOverrules } from '../lib/command-overrules.ts';
import { parseBody } from '../lib/body.ts';

/** What the owner is told when the allowance no longer stands once the Mailbox has settled. */
const NOT_ALLOWED = {
  stopped: 'Not allowed: the ferret stopped.',
  expired: 'Not allowed: the allowance expired.',
  relaunched: 'Not allowed: the ferret was relaunched.',
} as const;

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
      let answer: Awaited<ReturnType<typeof service.allow>>;
      try {
        answer = await service.allow(refusal);
      } catch {
        throw new ApiError(
          409,
          'This refusal is gone, already used, expired, or belongs to another launch.',
          'overrule_refused',
        );
      }
      if (answer.standing !== 'allowed') throw new ApiError(409, NOT_ALLOWED[answer.standing], 'overrule_refused');
      // The instant, not a clock text: the app shows it in the owner's own time.
      return jsonResponse({ refusal, state: 'allowed', told: answer.told, until: answer.until });
    },
  };
}
