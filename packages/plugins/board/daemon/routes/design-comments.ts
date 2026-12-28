import { ApiError, type RouteHandler } from '@ferretry/kernel/contract';
import {
  type DesignComment,
  DesignCommentDropRequestSchema,
  type DesignCommentRequest,
  DesignCommentRequestSchema,
  type DesignCommentsSent,
  DesignCommentWordsRequestSchema,
  type DesignCommentWriteRequest,
  DesignCommentWriteRequestSchema,
  type DesignCommentWritten,
  type DesignUnsent,
  type TaskId,
} from '../../contract/index.ts';
import type { BoardCaller } from '../lib/board/index.ts';
import { answer, boardAnswerer, boardCaller, pathParameter, parseBody } from './http.ts';
import { pathTaskId, requestIdOf } from './work.ts';

/** The comments on a task's design over HTTP (`contract/work/design-comments.ts`). */
export interface DesignCommentSubsystem {
  list(id: TaskId, caller: BoardCaller): Promise<{ readonly comments: readonly DesignComment[] }>;
  add(
    id: TaskId,
    request: DesignCommentRequest,
    caller: BoardCaller,
    requestId?: string,
  ): Promise<{ readonly comment: DesignComment }>;
  send(id: TaskId, caller: BoardCaller): Promise<DesignCommentsSent>;
  write(
    id: TaskId,
    number: number,
    request: DesignCommentWriteRequest,
    caller: BoardCaller,
  ): Promise<DesignCommentWritten>;
  drop(id: TaskId, number: number, shown: DesignUnsent, caller: BoardCaller): Promise<DesignCommentWritten>;
  settle(id: TaskId, number: number, caller: BoardCaller): Promise<{ readonly comment: DesignComment }>;
  answer(id: TaskId, number: number, words: string, caller: BoardCaller): Promise<{ readonly comment: DesignComment }>;
}

type Call = Parameters<RouteHandler>[0];
const numberOf = (call: Call): number => {
  const number = pathParameter(call, 'number', 'comment');
  if (!/^[1-9][0-9]{0,5}$/u.test(number)) throw new ApiError(400, 'a comment has a number from 1 on', 'invalid');
  return Number(number);
};

type DesignCommentRoutes = {
  readonly [Key in
    | 'GET /v1/board/tasks/:taskId/design/comments'
    | 'POST /v1/board/tasks/:taskId/design/comments'
    | 'POST /v1/board/tasks/:taskId/design/comments/send'
    | 'POST /v1/board/tasks/:taskId/design/comments/:number/write'
    | 'POST /v1/board/tasks/:taskId/design/comments/:number/drop'
    | 'POST /v1/board/tasks/:taskId/design/comments/:number/settle'
    | 'POST /v1/board/tasks/:taskId/design/comments/:number/say']: RouteHandler;
};

export const designCommentRoutes = (comments: DesignCommentSubsystem): DesignCommentRoutes => ({
  'GET /v1/board/tasks/:taskId/design/comments': async call => {
    const caller = boardCaller(call);
    const id = pathTaskId(call);
    return await answer(async () => await comments.list(id, caller));
  },
  'POST /v1/board/tasks/:taskId/design/comments': async call => {
    const caller = boardAnswerer(call);
    const id = pathTaskId(call);
    const request = await parseBody(call, DesignCommentRequestSchema);
    return await answer(async () => await comments.add(id, request, caller, requestIdOf(call)));
  },
  'POST /v1/board/tasks/:taskId/design/comments/send': async call => {
    const caller = boardAnswerer(call);
    const id = pathTaskId(call);
    return await answer(async () => await comments.send(id, caller));
  },
  'POST /v1/board/tasks/:taskId/design/comments/:number/write': async call => {
    const caller = boardAnswerer(call);
    const id = pathTaskId(call);
    const number = numberOf(call);
    const request = await parseBody(call, DesignCommentWriteRequestSchema);
    return await answer(async () => await comments.write(id, number, request, caller));
  },
  'POST /v1/board/tasks/:taskId/design/comments/:number/drop': async call => {
    const caller = boardAnswerer(call);
    const id = pathTaskId(call);
    const number = numberOf(call);
    const { unsent } = await parseBody(call, DesignCommentDropRequestSchema);
    return await answer(async () => await comments.drop(id, number, unsent, caller));
  },
  'POST /v1/board/tasks/:taskId/design/comments/:number/settle': async call => {
    const caller = boardAnswerer(call);
    const id = pathTaskId(call);
    const number = numberOf(call);
    return await answer(async () => await comments.settle(id, number, caller));
  },
  'POST /v1/board/tasks/:taskId/design/comments/:number/say': async call => {
    const caller = boardCaller(call);
    const id = pathTaskId(call);
    const number = numberOf(call);
    const { words } = await parseBody(call, DesignCommentWordsRequestSchema);
    return await answer(async () => await comments.answer(id, number, words, caller));
  },
});
