import { ferretOf, describeGrantRefusal, grantRefusalCode, STEP_UP_REQUIRED_CODE } from '@ferretry/core-gate/contract';
import { ApiError, type CallContext, jsonResponse, type RouteHandler } from '@ferretry/kernel/contract';
import {
  GhRunAnswerSchema,
  GIT_ACCOUNT_CAPS,
  GhRunRequestSchema,
  GIT_ACCOUNT_CODES,
  MAX_GH_ARGS,
  MAX_GH_ARG_LENGTH,
} from '../../../contract/index.ts';
import { actorOf } from '../../routes.ts';
import type { GhRunner } from './gh-runner.ts';
import { mergeActOf } from '../merge-consent/target.ts';
import { ghHelpArgs } from '../../lib/gh-format.ts';

/** The request body: at most every argument at its longest, plus the folder and an account name. */
const MAX_BODY_BYTES = MAX_GH_ARGS * MAX_GH_ARG_LENGTH + 8 * 1024;

async function requestOf(call: CallContext) {
  let text: string;
  try {
    text = await call.request.text(MAX_BODY_BYTES);
  } catch {
    throw new ApiError(400, 'the request body could not be read', GIT_ACCOUNT_CODES.invalidRequest);
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new ApiError(400, 'the request body is not JSON', GIT_ACCOUNT_CODES.invalidRequest);
  }
  const parsed = GhRunRequestSchema.safeParse(json);
  // The refusal names no value: an argument may carry text the caller does not want echoed.
  if (!parsed.success)
    throw new ApiError(
      400,
      'a gh run is an argv, an absolute folder and optionally an account',
      GIT_ACCOUNT_CODES.invalidRequest,
    );
  return parsed.data;
}

/** `POST /v1/git-accounts/gh/run`: Ferretry's `gh`. A refusal is a 200 `{refused}`: a sentence for the caller to print. */
export function ghRunRoutes(runner: Pick<GhRunner, 'run'>) {
  return {
    'POST /v1/git-accounts/gh/run': async (call: CallContext) => {
      const ferret = ferretOf(call);
      const request = await requestOf(call);
      // Help text merges nothing: the runner reads it as help, so no merge authority or passkey is asked for it.
      const merging = ghHelpArgs(request.argv) === undefined && mergeActOf(request.argv) !== undefined;
      if (ferret === undefined && merging) {
        const demand = GIT_ACCOUNT_CAPS.configure;
        const decision = call.governance?.decide(demand) ?? { allowed: false, refusal: 'undetermined' as const };
        if (!decision.allowed) {
          const error = describeGrantRefusal(demand, decision.refusal, 'fy');
          return jsonResponse(
            {
              error,
              code: grantRefusalCode(decision.refusal),
              ...(decision.refusal === 'step-up-required'
                ? { demand: { capability: 'secrets', axis: 'configure' } }
                : {}),
            },
            403,
          );
        }
        if (call.governance?.governed === true && call.claimStepUp?.() !== true)
          return jsonResponse(
            {
              error: 'Merging from this device needs a passkey confirmation.',
              code: STEP_UP_REQUIRED_CODE,
              demand: { capability: 'secrets', axis: 'configure' },
            },
            403,
          );
      }
      const answer = await runner.run(
        {
          actor: actorOf(call),
          ...(ferret === undefined ? (merging ? { personMerge: true as const } : {}) : { ferret }),
        },
        request,
      );
      return jsonResponse(GhRunAnswerSchema.parse(answer));
    },
  } satisfies Record<string, RouteHandler>;
}
