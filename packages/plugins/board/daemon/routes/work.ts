import type { PlaceVerb, PlacesApi } from '@ferretry/core-asks/contract';
import { headerValue, queryValue, type RouteHandler } from '@ferretry/kernel/contract';
import {
  type OnMergeRequest,
  OnMergeRequestSchema,
  parseTaskRef,
  type OpenWorkWire,
  type TaskId,
  type WorkAnswerRequest,
  WorkAnswerRequestSchema,
  type WorkApproveRequest,
  WorkApproveRequestSchema,
  type WorkHoldRequest,
  WorkHoldRequestSchema,
  type WorkMoveResponse,
  type WorkSpecRequest,
  WorkSpecRequestSchema,
  type WorkSpecResponse,
  type WorkSpecState,
  type WorkStageRequest,
  WorkStageRequestSchema,
  type WorkSupersedeRequest,
  WorkSupersedeRequestSchema,
  type WorkTriageRequest,
  WorkTriageRequestSchema,
  type WorkUnknownRequest,
  WorkUnknownRequestSchema,
  workWire,
} from '../../contract/index.ts';
import type { BoardCaller } from '../lib/board/index.ts';
import { answer, boardAnswerer, boardCaller, FY_REQUEST_ID_HEADER, parseBody, pathParameter } from './http.ts';
import { ApiError } from '@ferretry/kernel/contract';

/** The Work writes of a task over HTTP: triage and stage moves (E2), and its spec, its yes and a change of mind (E3'). */
export interface WorkSubsystem {
  triage(id: TaskId, request: WorkTriageRequest, caller: BoardCaller, requestId?: string): Promise<WorkMoveResponse>;
  /** The end of a Discovery: what was found and the tasks that come out of it. */
  answer(id: TaskId, request: WorkAnswerRequest, caller: BoardCaller, requestId?: string): Promise<WorkMoveResponse>;
  /** Something unknown on the way: a Discovery under the task, which waits for it. */
  unknown(id: TaskId, request: WorkUnknownRequest, caller: BoardCaller, requestId?: string): Promise<WorkMoveResponse>;
  /** Where the task goes once its pull requests are merged, said before by its lead. */
  onMerge(id: TaskId, request: OnMergeRequest, caller: BoardCaller, requestId?: string): Promise<WorkMoveResponse>;
  move(id: TaskId, request: WorkStageRequest, caller: BoardCaller, requestId?: string): Promise<WorkMoveResponse>;
  /** The owner's disposition of a stop the rounds made (more rounds, a new spec, drop it): one guarded write. */
  hold(id: TaskId, request: WorkHoldRequest, caller: BoardCaller, requestId?: string): Promise<WorkMoveResponse>;
  writeSpec(id: TaskId, request: WorkSpecRequest, caller: BoardCaller, requestId?: string): Promise<WorkSpecResponse>;
  approve(id: TaskId, request: WorkApproveRequest, caller: BoardCaller, requestId?: string): Promise<WorkSpecResponse>;
  /** Where approval stands now (nothing written): the label and the button of a screen. */
  specState(id: TaskId, caller: BoardCaller): Promise<WorkSpecState>;
  /** The open-work list a plan must say how it fits (`fy task spec <id> --open-work`); nothing written. `undefined`: this plan is not asked. */
  openWork(id: TaskId, options?: { readonly all?: boolean }): Promise<OpenWorkWire | undefined>;
  supersede(
    id: TaskId,
    request: WorkSupersedeRequest,
    caller: BoardCaller,
    requestId?: string,
  ): Promise<WorkSpecResponse>;
}

type WorkRoutes = {
  readonly [Key in
    | 'POST /v1/board/tasks/:taskId/triage'
    | 'POST /v1/board/tasks/:taskId/answer'
    | 'POST /v1/board/tasks/:taskId/unknown'
    | 'POST /v1/board/tasks/:taskId/on-merge'
    | 'POST /v1/board/tasks/:taskId/stage'
    | 'POST /v1/board/tasks/:taskId/hold'
    | 'PUT /v1/board/tasks/:taskId/spec'
    | 'POST /v1/board/tasks/:taskId/spec/approve'
    | 'GET /v1/board/tasks/:taskId/spec'
    | 'POST /v1/board/tasks/:taskId/supersede']: RouteHandler;
};

export const pathTaskId = (call: Parameters<RouteHandler>[0]): TaskId => {
  const parsed = parseTaskRef(pathParameter(call, 'taskId', 'task id'));
  if (!parsed.ok) throw new ApiError(400, 'the task id in the path is not usable', 'invalid');
  return parsed.value.id;
};

export const requestIdOf = (call: Parameters<RouteHandler>[0]): string | undefined => {
  const key = headerValue(call.request, FY_REQUEST_ID_HEADER)?.trim();
  return key === '' ? undefined : key;
};

/** The Work writes of a task: the stage moves are the Work service's, the spec's three writes the spec service's. */
export const workSubsystem = (
  work: Pick<WorkSubsystem, 'triage' | 'move' | 'hold'>,
  spec: {
    write: WorkSubsystem['writeSpec'];
    approve: WorkSubsystem['approve'];
    approvalState: WorkSubsystem['specState'];
    supersede: WorkSubsystem['supersede'];
    /** The task's open-work list; `undefined` for a task whose plan is not asked how it fits. */
    openWork(id: TaskId, options?: { readonly all?: boolean }): Promise<OpenWorkWire | undefined>;
  },
  answers: Pick<WorkSubsystem, 'answer' | 'unknown'>,
  onMerge: { say: WorkSubsystem['onMerge'] },
): WorkSubsystem => ({
  triage: async (id, request, caller, requestId) => {
    const moved = await work.triage(id, request, caller, requestId);
    // A make task that goes on to its spec is handed the open work its plan must fit: no extra command is needed to see it.
    const openWork = moved.route === 'spec' ? await spec.openWork(id) : undefined;
    return openWork === undefined ? moved : { ...moved, openWork };
  },
  answer: (id, request, caller, requestId) => answers.answer(id, request, caller, requestId),
  unknown: (id, request, caller, requestId) => answers.unknown(id, request, caller, requestId),
  onMerge: (id, request, caller, requestId) => onMerge.say(id, request, caller, requestId),
  move: (id, request, caller, requestId) => work.move(id, request, caller, requestId),
  hold: (id, request, caller, requestId) => work.hold(id, request, caller, requestId),
  writeSpec: (id, request, caller, requestId) => spec.write(id, request, caller, requestId),
  approve: (id, request, caller, requestId) => spec.approve(id, request, caller, requestId),
  specState: (id, caller) => spec.approvalState(id, caller),
  openWork: (id, options) => spec.openWork(id, options),
  supersede: (id, request, caller, requestId) => spec.supersede(id, request, caller, requestId),
});

/**
 * The verbs a ferret calls, with what other plugins add to their answers (`places`): asked only once the write has landed, so a sentence can
 * neither stop nor change it, and joined to the answer here, never to the one that is kept for a repeated call.
 */
export const withPlaces = (work: WorkSubsystem, places: Pick<PlacesApi, 'says'>): WorkSubsystem => {
  const joined = async <T extends WorkMoveResponse>(verb: PlaceVerb, moved: T, caller: BoardCaller): Promise<T> => {
    const says = await places.says({
      verb,
      stage: moved.card.work.stage,
      task: { kind: 'task', id: moved.card.id, project: moved.card.projectId },
      ...(caller.kind === 'ferret' ? { ferret: caller.ferret } : {}),
    });
    return says.length === 0 ? moved : { ...moved, says: [...says] };
  };
  return {
    ...work,
    triage: async (id, request, caller, requestId) =>
      await joined('triage', await work.triage(id, request, caller, requestId), caller),
    writeSpec: async (id, request, caller, requestId) =>
      await joined('spec', await work.writeSpec(id, request, caller, requestId), caller),
    move: async (id, request, caller, requestId) => {
      const moved = await work.move(id, request, caller, requestId);
      const { stage } = moved.card.work;
      return stage === 'built' || stage === 'done' ? await joined(stage, moved, caller) : moved;
    },
  };
};

/**
 * `operator` throughout, plus the `fleet` capability (the manifest), like every other write of a task. WHO may write WHICH
 * task is the board's decision, made inside the service: the caller comes from the credential, never from the body.
 */
export function workRoutes(work: WorkSubsystem): WorkRoutes {
  return {
    'POST /v1/board/tasks/:taskId/triage': async call => {
      const caller = boardCaller(call);
      const id = pathTaskId(call);
      const request = await parseBody(call, WorkTriageRequestSchema);
      return await answer(async () => workWire(await work.triage(id, request, caller, requestIdOf(call))));
    },
    'POST /v1/board/tasks/:taskId/answer': async call => {
      const caller = boardCaller(call);
      const id = pathTaskId(call);
      const request = await parseBody(call, WorkAnswerRequestSchema);
      return await answer(async () => workWire(await work.answer(id, request, caller, requestIdOf(call))));
    },
    'POST /v1/board/tasks/:taskId/unknown': async call => {
      const caller = boardCaller(call);
      const id = pathTaskId(call);
      const request = await parseBody(call, WorkUnknownRequestSchema);
      return await answer(async () => workWire(await work.unknown(id, request, caller, requestIdOf(call))));
    },
    'POST /v1/board/tasks/:taskId/stage': async call => {
      const caller = boardCaller(call);
      const id = pathTaskId(call);
      const request = await parseBody(call, WorkStageRequestSchema);
      return await answer(async () => workWire(await work.move(id, request, caller, requestIdOf(call))));
    },
    'POST /v1/board/tasks/:taskId/on-merge': async call => {
      const caller = boardCaller(call);
      const id = pathTaskId(call);
      const request = await parseBody(call, OnMergeRequestSchema);
      return await answer(async () => workWire(await work.onMerge(id, request, caller, requestIdOf(call))));
    },
    'POST /v1/board/tasks/:taskId/hold': async call => {
      const caller = boardAnswerer(call);
      const id = pathTaskId(call);
      const request = await parseBody(call, WorkHoldRequestSchema);
      return await answer(async () => workWire(await work.hold(id, request, caller, requestIdOf(call))));
    },
    'PUT /v1/board/tasks/:taskId/spec': async call => {
      const caller = boardCaller(call);
      const id = pathTaskId(call);
      const request = await parseBody(call, WorkSpecRequestSchema);
      return await answer(async () => workWire(await work.writeSpec(id, request, caller, requestIdOf(call))));
    },
    'GET /v1/board/tasks/:taskId/spec': async call => {
      const caller = boardCaller(call);
      const id = pathTaskId(call);
      // `?openWork=1` (or `all`) reads the open-work list instead of where the yes stands: a page that never asks for it never sees it.
      const wanted = queryValue(call.request, 'openWork');
      if (wanted !== undefined)
        return await answer(async () => ({ openWork: (await work.openWork(id, { all: wanted === 'all' })) ?? null }));
      return await answer(async () => await work.specState(id, caller));
    },
    'POST /v1/board/tasks/:taskId/spec/approve': async call => {
      const caller = boardAnswerer(call);
      const id = pathTaskId(call);
      const request = await parseBody(call, WorkApproveRequestSchema);
      return await answer(async () => workWire(await work.approve(id, request, caller, requestIdOf(call))));
    },
    'POST /v1/board/tasks/:taskId/supersede': async call => {
      const caller = boardCaller(call);
      const id = pathTaskId(call);
      const request = await parseBody(call, WorkSupersedeRequestSchema);
      return await answer(async () => workWire(await work.supersede(id, request, caller, requestIdOf(call))));
    },
  };
}
