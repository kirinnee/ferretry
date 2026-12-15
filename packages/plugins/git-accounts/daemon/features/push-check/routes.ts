import { ferretOf } from '@ferretry/core-gate/contract';
import { ApiError, type CallContext, jsonResponse, type RouteHandler } from '@ferretry/kernel/contract';
import { GIT_ACCOUNT_CODES } from '../../../contract/index.ts';
import { GitSshAnswerSchema, GitSshPushedAnswerSchema, GitSshRequestSchema } from '../../../contract/ssh.ts';
import type { GitSshCheck } from './check.ts';

export function gitSshRoutes(check: GitSshCheck) {
  const read = async (call: CallContext) => {
    let body: unknown;
    try {
      body = JSON.parse(await call.request.text(140_000));
    } catch {
      throw new ApiError(400, 'the SSH check needs a bounded JSON argv', GIT_ACCOUNT_CODES.invalidRequest);
    }
    const request = GitSshRequestSchema.safeParse(body);
    if (!request.success)
      throw new ApiError(400, 'the SSH check needs a bounded argv', GIT_ACCOUNT_CODES.invalidRequest);
    return request.data;
  };
  return {
    'POST /v1/git-accounts/ssh/pushed': async (call: CallContext) =>
      jsonResponse(GitSshPushedAnswerSchema.parse(await check.pushed(ferretOf(call), await read(call)))),
    'POST /v1/git-accounts/ssh/check': async (call: CallContext) =>
      jsonResponse(GitSshAnswerSchema.parse(await check.check(ferretOf(call), await read(call)))),
  } satisfies Record<string, RouteHandler>;
}
