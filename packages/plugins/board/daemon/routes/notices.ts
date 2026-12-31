import type { RouteHandler } from '@ferretry/kernel/contract';
import { NoticeListSchema, NoticeTakeRequestSchema, NoticeTakeResponseSchema } from '../../contract/index.ts';
import type { TaskTakes } from '../lib/notices/task-takes.ts';
import type { Notices } from '../lib/notices/service.ts';
import { answer, boardCaller, parseBody } from './http.ts';

/** `fy notice ls`, `take` and `wait`. WHO takes comes from the credential, never from the body. */
export const noticeRoutes = (
  notices: Pick<Notices, 'list' | 'take'>,
  tasks: Pick<TaskTakes, 'take'>,
): {
  readonly 'GET /v1/board/notices': RouteHandler;
  readonly 'POST /v1/board/notices/take': RouteHandler;
} => ({
  'GET /v1/board/notices': async call =>
    await answer(async () => NoticeListSchema.parse(await notices.list(boardCaller(call)))),
  'POST /v1/board/notices/take': async call => {
    const caller = boardCaller(call);
    const request = await parseBody(call, NoticeTakeRequestSchema);
    return await answer(async () => {
      const taken = request.tasks === undefined ? undefined : await tasks.take(request.tasks, caller);
      const told = await notices.take(request, caller);
      return NoticeTakeResponseSchema.parse({ ...told, ...(taken === undefined ? {} : { tasks: taken }) });
    });
  },
});
