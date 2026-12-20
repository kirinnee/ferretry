import { ApiError, queryValue, type RouteHandler } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { CardIdSchema } from '../../contract/index.ts';
import { WorkJoinReportSchema } from '../../contract/work-join.ts';
import { answer, boardCaller, pathParameter } from './http.ts';
import type { BoardCaller } from '../lib/board/authority.ts';

/** Replacement proposals are read-only query data. They never approve a replacement. */
const JoinQuerySchema = z.strictObject({
  replaces: z.array(CardIdSchema).max(128),
  reason: z.string().trim().min(1).max(2000).optional(),
});

export function workJoinRoutes(join: {
  read(id: string, replaces: readonly string[], reason?: string, caller?: BoardCaller): Promise<unknown>;
}): {
  readonly 'GET /v1/board/work/join/:taskId': RouteHandler;
} {
  return {
    'GET /v1/board/work/join/:taskId': async call =>
      await answer(async () => {
        const id = CardIdSchema.safeParse(pathParameter(call, 'taskId', 'task'));
        const replaces = queryValue(call.request, 'replaces');
        const reason = queryValue(call.request, 'reason');
        const query = JoinQuerySchema.safeParse({
          replaces: replaces === undefined ? [] : replaces.split(','),
          ...(reason === undefined ? {} : { reason }),
        });
        if (!id.success || !query.success)
          throw new ApiError(400, 'the join needs valid task ids and a nonempty replacement reason', 'invalid');
        const caller = query.data.replaces.length === 0 ? undefined : boardCaller(call);
        return WorkJoinReportSchema.parse(await join.read(id.data, query.data.replaces, query.data.reason, caller));
      }),
  };
}
