import { ApiError, headerValue, type RouteHandler } from '@ferretry/kernel/contract';
import {
  parseTaskRef,
  type TaskId,
  type TaskMergeRequest,
  TaskMergeRequestSchema,
  type TaskMergeResponse,
  type TaskMergeUndoRequest,
  TaskMergeUndoRequestSchema,
} from '../../contract/index.ts';
import type { BoardCaller } from '../lib/board/index.ts';
import { answer, boardCaller, FY_REQUEST_ID_HEADER, parseBody, pathParameter, reraiseBoardError } from './http.ts';

/** Joining tasks, and taking a join back, over HTTP. Who may is decided inside, for every task that is named. */
export interface TaskMergeSubsystem {
  join(into: TaskId, request: TaskMergeRequest, caller: BoardCaller, requestId?: string): Promise<TaskMergeResponse>;
  undo(old: TaskId, request: TaskMergeUndoRequest, caller: BoardCaller, requestId?: string): Promise<TaskMergeResponse>;
}

const taskOf = (call: Parameters<RouteHandler>[0]): TaskId => {
  const parsed = parseTaskRef(pathParameter(call, 'taskId', 'task id'));
  if (!parsed.ok) throw new ApiError(400, 'the task id in the path is not usable', 'invalid');
  return parsed.value.id;
};

/** What a reader of the old task still does there: seen marks of its design change nothing of the task. */
const READS = /\/design\/read$/u;

/** The routes that change a task by itself, refused under the number of one that was joined, with the number to use. */
export const onItself = <Routes extends Readonly<Record<string, RouteHandler>>>(
  routes: Routes,
  merges: { requireItself(id: TaskId): Promise<void> },
): Routes =>
  Object.fromEntries(
    Object.entries(routes).map(([key, handler]) => [
      key,
      key.startsWith('GET ') || !key.includes('/:taskId/') || READS.test(key)
        ? handler
        : async (call: Parameters<RouteHandler>[0]) => {
            const id = taskOf(call);
            await merges.requireItself(id).catch(reraiseBoardError);
            return await handler(call);
          },
    ]),
  ) as unknown as Routes;

const requestIdOf = (call: Parameters<RouteHandler>[0]): string | undefined => {
  const id = headerValue(call.request, FY_REQUEST_ID_HEADER)?.trim();
  return id === '' ? undefined : id;
};

export const taskMergeRoutes = (
  merges: TaskMergeSubsystem,
): Readonly<
  Record<'POST /v1/board/tasks/:taskId/merge' | 'POST /v1/board/tasks/:taskId/merge/undo', RouteHandler>
> => ({
  'POST /v1/board/tasks/:taskId/merge': async call => {
    const [caller, into] = [boardCaller(call), taskOf(call)];
    const request = await parseBody(call, TaskMergeRequestSchema);
    return await answer(async () => await merges.join(into, request, caller, requestIdOf(call)));
  },
  'POST /v1/board/tasks/:taskId/merge/undo': async call => {
    const [caller, old] = [boardCaller(call), taskOf(call)];
    const request = await parseBody(call, TaskMergeUndoRequestSchema);
    return await answer(async () => await merges.undo(old, request, caller, requestIdOf(call)));
  },
});
