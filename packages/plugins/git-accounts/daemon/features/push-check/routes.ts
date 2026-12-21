import { ferretOf } from '@ferretry/core-gate/contract';
import { ApiError, type CallContext, jsonResponse, type RouteHandler } from '@ferretry/kernel/contract';
import type { z } from 'zod';
import { GIT_ACCOUNT_CODES } from '../../../contract/index.ts';
import {
  GitSshAnswerSchema,
  GitSshAskAnswerSchema,
  GitSshAskRequestSchema,
  GitSshPushedAnswerSchema,
  GitSshRequestSchema,
} from '../../../contract/ssh.ts';
import { actorOf } from '../../routes.ts';
import type { GitSshCheck } from './check.ts';

export function gitSshRoutes(check: GitSshCheck) {
  const read = async <T>(call: CallContext, schema: z.ZodType<T>): Promise<T> => {
    let body: unknown;
    try {
      body = JSON.parse(await call.request.text(140_000));
    } catch {
      throw new ApiError(400, 'the SSH check needs a bounded JSON argv', GIT_ACCOUNT_CODES.invalidRequest);
    }
    const request = schema.safeParse(body);
    if (!request.success)
      throw new ApiError(400, 'the SSH check needs a bounded argv', GIT_ACCOUNT_CODES.invalidRequest);
    return request.data;
  };
  return {
    'POST /v1/git-accounts/ssh/pushed': async (call: CallContext) =>
      jsonResponse(
        GitSshPushedAnswerSchema.parse(await check.pushed(ferretOf(call), await read(call, GitSshRequestSchema))),
      ),
    'POST /v1/git-accounts/ssh/check': async (call: CallContext) =>
      jsonResponse(GitSshAnswerSchema.parse(await check.check(ferretOf(call), await read(call, GitSshRequestSchema)))),
    'POST /v1/git-accounts/ssh/ask': async (call: CallContext) =>
      jsonResponse(
        GitSshAskAnswerSchema.parse(
          await check.ask(ferretOf(call), await read(call, GitSshAskRequestSchema), actorOf(call)),
        ),
      ),
  } satisfies Record<string, RouteHandler>;
}
