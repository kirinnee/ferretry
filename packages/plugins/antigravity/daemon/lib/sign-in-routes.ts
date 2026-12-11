/**
 * Driving agy's sign-in: `GET`/`POST`/`DELETE /v1/antigravity/sign-in` and `POST /v1/antigravity/sign-in/code`.
 *
 * `fleet.configure`, like the Claude and Codex sign-ins, and NOT a second gate: the remote risk is account substitution
 * (someone who can start a sign-in and forward its code binds this machine to an account they control), so a governed
 * device needs the same passkey step-up first. Every answer is `noStore`: a live state names a link someone is completing.
 * The code travels in a body, goes to agy's input and is kept nowhere.
 */
import { ApiError, jsonResponse, parseBody, type RouteHandler } from '@ferretry/kernel/contract';
import { AntigravityCodeRequestSchema, AntigravitySignInSchema } from '../../contract/index.ts';
import type { AntigravitySignInFlow } from './sign-in.ts';

/** A code is a few dozen characters; nothing here needs more than this. */
const MAX_BODY_BYTES = 2 * 1024;

const answer = (flow: AntigravitySignInFlow) => jsonResponse(AntigravitySignInSchema.parse(flow.view()));

export function antigravitySignInRoutes(flow: AntigravitySignInFlow) {
  return {
    'GET /v1/antigravity/sign-in': (async () => answer(flow)) satisfies RouteHandler,
    'POST /v1/antigravity/sign-in': (async () => {
      await flow.start();
      return answer(flow);
    }) satisfies RouteHandler,
    'POST /v1/antigravity/sign-in/code': (async call => {
      const body = await parseBody(call.request, AntigravityCodeRequestSchema, { maxBytes: MAX_BODY_BYTES });
      const sent = flow.submit(body.code);
      if (!sent.written)
        throw new ApiError(409, `${sent.reason ?? 'the code was not sent'}`, 'antigravity_sign_in_not_waiting');
      return answer(flow);
    }) satisfies RouteHandler,
    'DELETE /v1/antigravity/sign-in': (async () => {
      flow.cancel();
      return answer(flow);
    }) satisfies RouteHandler,
  };
}
