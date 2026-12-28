import { ApiError, queryValue, type RouteHandler } from '@ferretry/kernel/contract';
import {
  DESIGN_PART_BODY_BYTES,
  type DesignApproveRequest,
  DesignApproveRequestSchema,
  type DesignMissingAnswer,
  DesignMissingRequestSchema,
  type DesignPart,
  type DesignPartAnswer,
  type DesignPartRequest,
  DesignPartRequestSchema,
  type DesignReadAnswer,
  type DesignReadRequest,
  DesignReadRequestSchema,
  DesignShaSchema,
  type DesignView,
  type DesignWithdrawRequest,
  DesignWithdrawRequestSchema,
  type DesignWriteAnswer,
  type DesignWriteRequest,
  DesignWriteRequestSchema,
  type TaskId,
} from '../../contract/index.ts';
import type { BoardCaller } from '../lib/board/index.ts';
import { answer, boardAnswerer, boardCaller, parseBody, pathParameter } from './http.ts';
import { pathTaskId, requestIdOf } from './work.ts';

/** A task's design over HTTP (`contract/work/design.ts`). */
export interface DesignSubsystem {
  view(id: TaskId, caller: BoardCaller, version?: number): Promise<DesignView | null>;
  part(id: TaskId, sha: string): Promise<DesignPart>;
  read(id: TaskId, request: DesignReadRequest, caller: BoardCaller): Promise<DesignReadAnswer>;
  missing(id: TaskId, shas: readonly string[], caller: BoardCaller): Promise<DesignMissingAnswer>;
  keepPart(id: TaskId, sha: string, request: DesignPartRequest, caller: BoardCaller): Promise<DesignPartAnswer>;
  hand(id: TaskId, request: DesignWriteRequest, caller: BoardCaller, requestId?: string): Promise<DesignWriteAnswer>;
  approve(
    id: TaskId,
    request: DesignApproveRequest,
    caller: BoardCaller,
    requestId?: string,
  ): Promise<DesignWriteAnswer>;
  withdraw(id: TaskId, request: DesignWithdrawRequest, caller: BoardCaller): Promise<DesignWriteAnswer>;
}

type DesignRoutes = {
  readonly [Key in
    | 'GET /v1/board/tasks/:taskId/design'
    | 'PUT /v1/board/tasks/:taskId/design'
    | 'POST /v1/board/tasks/:taskId/design/approve'
    | 'POST /v1/board/tasks/:taskId/design/withdraw'
    | 'POST /v1/board/tasks/:taskId/design/missing'
    | 'POST /v1/board/tasks/:taskId/design/read'
    | 'GET /v1/board/tasks/:taskId/design/parts/:sha'
    | 'PUT /v1/board/tasks/:taskId/design/parts/:sha']: RouteHandler;
};

const shaOf = (call: Parameters<RouteHandler>[0]): string => {
  const sha = DesignShaSchema.safeParse(pathParameter(call, 'sha', 'part'));
  if (!sha.success) throw new ApiError(400, 'the part in the path is not usable', 'invalid');
  return sha.data;
};

const versionOf = (call: Parameters<RouteHandler>[0]): number | undefined => {
  const asked = queryValue(call.request, 'version');
  if (asked === undefined) return undefined;
  if (!/^[1-9][0-9]{0,8}$/u.test(asked)) throw new ApiError(400, 'a version is a number from 1 on', 'invalid');
  return Number(asked);
};

/** Who may read and write a design is who may read and write the task's spec: decided in the service, from the credential alone. */
export const designRoutes = (designs: DesignSubsystem): DesignRoutes => ({
  'GET /v1/board/tasks/:taskId/design': async call => {
    const caller = boardCaller(call);
    const id = pathTaskId(call);
    const version = versionOf(call);
    return await answer(async () => ({ design: await designs.view(id, caller, version) }));
  },
  'PUT /v1/board/tasks/:taskId/design': async call => {
    const caller = boardCaller(call);
    const id = pathTaskId(call);
    const request = await parseBody(call, DesignWriteRequestSchema);
    return await answer(async () => await designs.hand(id, request, caller, requestIdOf(call)));
  },
  'POST /v1/board/tasks/:taskId/design/approve': async call => {
    const caller = boardAnswerer(call);
    const id = pathTaskId(call);
    const request = await parseBody(call, DesignApproveRequestSchema);
    return await answer(async () => await designs.approve(id, request, caller, requestIdOf(call)));
  },
  'POST /v1/board/tasks/:taskId/design/withdraw': async call => {
    const caller = boardCaller(call);
    const id = pathTaskId(call);
    const request = await parseBody(call, DesignWithdrawRequestSchema);
    return await answer(async () => await designs.withdraw(id, request, caller));
  },
  'POST /v1/board/tasks/:taskId/design/missing': async call => {
    const caller = boardCaller(call);
    const id = pathTaskId(call);
    const { shas } = await parseBody(call, DesignMissingRequestSchema);
    return await answer(async () => await designs.missing(id, shas, caller));
  },
  'POST /v1/board/tasks/:taskId/design/read': async call => {
    const caller = boardAnswerer(call);
    const id = pathTaskId(call);
    const request = await parseBody(call, DesignReadRequestSchema);
    return await answer(async () => await designs.read(id, request, caller));
  },
  // A picture goes out as base64 in JSON too: no stored picture is ever a page of the daemon's own address (`docs/renders.md`).
  'GET /v1/board/tasks/:taskId/design/parts/:sha': async call => {
    boardCaller(call);
    const id = pathTaskId(call);
    const sha = shaOf(call);
    const part = await answer(async () => await designs.part(id, sha));
    return { ...part, headers: new Map([...part.headers, ['x-content-type-options', 'nosniff']]) };
  },
  'PUT /v1/board/tasks/:taskId/design/parts/:sha': async call => {
    const caller = boardCaller(call);
    const id = pathTaskId(call);
    const sha = shaOf(call);
    const request = await parseBody(call, DesignPartRequestSchema, DESIGN_PART_BODY_BYTES);
    return await answer(async () => await designs.keepPart(id, sha, request, caller));
  },
});
