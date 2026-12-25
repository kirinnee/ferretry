import { type CallContext, type RouteHandler, textResponse } from '@ferretry/kernel/contract';
import { ferretOf } from '@ferretry/core-gate/contract';
import { PERMISSION_BODY_BYTES, PERMISSION_REQUEST_ROUTE, type WardenPermissionHook } from '../lib/permission-hook.ts';

/**
 * `POST /v1/warden/permission-request`: Claude's own `PermissionRequest` hook asks, in the ferret's own credential, whether the call
 * it is about to ask a person about may simply run. The ferret comes ONLY from the credential, never from the body; the body is
 * Claude's JSON as it arrived on the hook's stdin, read under a bound.
 *
 * The answer is `200` with the word `allow`, or `200` with nothing: every refusal, bound and doubt is the same empty answer,
 * so the hook prints nothing and Claude asks its person as it always did. Never an error body for the hook to print.
 */
export function permissionHookRoutes(hook: Pick<WardenPermissionHook, 'answer'>): Readonly<Record<string, RouteHandler>> {
  return {
    [PERMISSION_REQUEST_ROUTE]: async (call: CallContext) => {
      const ferret = ferretOf(call);
      if (ferret === undefined) return textResponse('');
      let body: string;
      try {
        body = await call.request.text(PERMISSION_BODY_BYTES);
      } catch {
        return textResponse('');
      }
      return textResponse((await hook.answer(ferret, body).catch(() => undefined)) ?? '');
    },
  };
}
