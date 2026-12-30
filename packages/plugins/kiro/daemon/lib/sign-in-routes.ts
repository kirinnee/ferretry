/**
 * Driving Kiro's sign-in: `GET`/`POST`/`DELETE /v1/kiro/sign-in`, `GET /v1/kiro/sign-in/look` and `PUT /v1/kiro/sign-in/use`.
 *
 * `fleet.configure`, like the other sign-ins. What this adds is WHO: the person who opens the link decides which account the computer gets,
 * so the link and the code are answered to the device that pressed and to nobody else (`presserOf`). Turning the setting on is a
 * loosening, so a press asks a paired device for its passkey once and everything of that press rides on it; going back to a key asks
 * nobody. Every answer is `noStore`.
 */
import { ApiError, type CallContext, jsonResponse, parseBody, type RouteHandler } from '@ferretry/kernel/contract';
import { isFerretCall, openLooseningAct } from '@ferretry/core-gate/contract';
import {
  KiroSignInLookSchema,
  KiroSignInRequestSchema,
  KiroSignInUseSchema,
  type KiroSignInLook,
  KiroSignInViewSchema,
} from '../../contract/index.ts';
import type { KiroSignInFlow } from './sign-in-flow.ts';
import type { KiroSignInSetting } from './sign-in-setting.ts';

const MAX_BODY_BYTES = 1024;
const RUNNING = 'kiro_sign_in_running';

/** Which device asks: a paired one by the key Gate proved, or this computer itself. An agent and a connected app are nobody here. */
function presserOf(call: Pick<CallContext, 'credential' | 'actor'>): string {
  const credential = call.credential;
  if (credential !== undefined && !isFerretCall(call)) {
    if (credential.tokenClass === 'device') return `device:${credential.principal.holder}`;
    if (credential.tokenClass === 'admin') return 'this-computer';
  }
  throw new ApiError(403, 'only a person at one of their own devices signs in to Kiro', 'forbidden');
}

export interface KiroSignInRoutePorts {
  readonly flow: KiroSignInFlow;
  readonly setting: KiroSignInSetting;
  readonly look: () => Promise<KiroSignInLook>;
  /** Why nobody can sign in to this own account now, in one sentence. */
  readonly refusal: (account: string) => string | undefined;
}

export function kiroSignInRoutes({ flow, setting, look: ask, refusal }: KiroSignInRoutePorts) {
  /** Somebody signed out at a terminal since the last sign-in ended well: that end is not told any more. */
  const look = async (): Promise<KiroSignInLook> => {
    const { ended } = flow;
    const seen = await ask();
    if (seen.signedIn === 'no') flow.forget(ended);
    return seen;
  };
  const answer = (by: string) =>
    jsonResponse(
      KiroSignInViewSchema.parse({
        flow: flow.view(by),
        spends: setting.spends,
        ...(flow.accountFor(by) === undefined ? {} : { account: flow.accountFor(by) }),
      }),
    );
  return {
    'GET /v1/kiro/sign-in': (async call => answer(presserOf(call))) satisfies RouteHandler,
    'GET /v1/kiro/sign-in/look': (async call => {
      presserOf(call);
      return jsonResponse(KiroSignInLookSchema.parse(await look()));
    }) satisfies RouteHandler,
    'POST /v1/kiro/sign-in': (async call => {
      const by = presserOf(call);
      const body = await parseBody(call.request, KiroSignInRequestSchema, { maxBytes: MAX_BODY_BYTES });
      if (flow.runningFor !== undefined && flow.runningFor !== by)
        throw new ApiError(409, 'a sign-in to Kiro is running on another device', RUNNING);
      if (flow.runningFor !== undefined && !flow.runsFor(body.account))
        throw new ApiError(
          409,
          'a sign-in to another Kiro account is running. Finish it, or press Start over on it',
          RUNNING,
        );
      const why = body.account === undefined ? undefined : refusal(body.account);
      if (why !== undefined) throw new ApiError(409, why, 'kiro_account_refused');
      let refused: ReturnType<typeof jsonResponse> | undefined;
      const permit = () => {
        const act = openLooseningAct(call, 'sign in to Kiro');
        if (!('refused' in act)) return act;
        refused = act.refused;
        return undefined;
      };
      await flow.start(by, body.with, permit, body.account);
      return refused ?? answer(by);
    }) satisfies RouteHandler,
    'DELETE /v1/kiro/sign-in': (async call => {
      const by = presserOf(call);
      await flow.cancel();
      return answer(by);
    }) satisfies RouteHandler,
    'PUT /v1/kiro/sign-in/use': (async call => {
      const by = presserOf(call);
      const { use } = await parseBody(call.request, KiroSignInUseSchema, { maxBytes: MAX_BODY_BYTES });
      if (use === 'key') {
        await flow.cancel();
        if (!(await setting.spendKey()))
          throw new ApiError(409, 'Kiro’s settings changed at the same moment. Press again', 'conflict');
        return answer(by);
      }
      if (flow.runningFor !== undefined) throw new ApiError(409, 'a sign-in to Kiro is running', RUNNING);
      if ((await look()).signedIn !== 'yes')
        throw new ApiError(409, 'Kiro is not signed in on this computer', 'kiro_signed_out');
      if (setting.spends === 'this-computer') return answer(by);
      const act = openLooseningAct(call, 'use this computer’s Kiro sign-in');
      if ('refused' in act) return act.refused;
      try {
        const written = await setting.spendThisComputer();
        if (!written.ok) throw new ApiError(409, written.reason, 'held_for_owner');
      } finally {
        act.end();
      }
      return answer(by);
    }) satisfies RouteHandler,
  };
}
