import { headerValue, jsonResponse, type RouteHandler } from '@ferretry/kernel/contract';
import { CAPABILITIES, claimEveryCallerProof, STEP_UP_ACTS } from '@ferretry/core-gate/contract';
import { loopMoneyApprovalSubject } from '../../contract/rounds-stops.ts';
import type { SpecMoneyProof } from '../lib/work/spec-service.ts';
import {
  parseTaskRef,
  type TaskId,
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
  workWire,
} from '../../contract/index.ts';
import type { BoardCaller } from '../lib/board/index.ts';
import { answer, boardCaller, FY_REQUEST_ID_HEADER, parseBody, pathParameter } from './http.ts';
import { ApiError } from '@ferretry/kernel/contract';

/** The Work writes of a task over HTTP: triage and stage moves (E2), and its spec, its yes and a change of mind (E3'). */
export interface WorkSubsystem {
  triage(id: TaskId, request: WorkTriageRequest, caller: BoardCaller, requestId?: string): Promise<WorkMoveResponse>;
  move(id: TaskId, request: WorkStageRequest, caller: BoardCaller, requestId?: string): Promise<WorkMoveResponse>;
  /** The owner's disposition of a stop the rounds made (more rounds, a new spec, drop it): one guarded write. */
  hold(id: TaskId, request: WorkHoldRequest, caller: BoardCaller, requestId?: string): Promise<WorkMoveResponse>;
  writeSpec(id: TaskId, request: WorkSpecRequest, caller: BoardCaller, requestId?: string): Promise<WorkSpecResponse>;
  approve(
    id: TaskId,
    request: WorkApproveRequest,
    caller: BoardCaller,
    requestId?: string,
    moneyProof?: SpecMoneyProof,
  ): Promise<WorkSpecResponse>;
  /** Where approval stands now (nothing written): the label and the button of a screen. */
  specState(id: TaskId, caller: BoardCaller): Promise<WorkSpecState>;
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
    | 'POST /v1/board/tasks/:taskId/stage'
    | 'POST /v1/board/tasks/:taskId/hold'
    | 'PUT /v1/board/tasks/:taskId/spec'
    | 'POST /v1/board/tasks/:taskId/spec/approve'
    | 'GET /v1/board/tasks/:taskId/spec'
    | 'POST /v1/board/tasks/:taskId/supersede']: RouteHandler;
};

const pathTaskId = (call: Parameters<RouteHandler>[0]): TaskId => {
  const parsed = parseTaskRef(pathParameter(call, 'taskId', 'task id'));
  if (!parsed.ok) throw new ApiError(400, 'the task id in the path is not usable', 'invalid');
  return parsed.value.id;
};

const requestIdOf = (call: Parameters<RouteHandler>[0]): string | undefined => {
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
  },
): WorkSubsystem => ({
  triage: (id, request, caller, requestId) => work.triage(id, request, caller, requestId),
  move: (id, request, caller, requestId) => work.move(id, request, caller, requestId),
  hold: (id, request, caller, requestId) => work.hold(id, request, caller, requestId),
  writeSpec: (id, request, caller, requestId) => spec.write(id, request, caller, requestId),
  approve: (id, request, caller, requestId, moneyProof) => spec.approve(id, request, caller, requestId, moneyProof),
  specState: (id, caller) => spec.approvalState(id, caller),
  supersede: (id, request, caller, requestId) => spec.supersede(id, request, caller, requestId),
});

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
    'POST /v1/board/tasks/:taskId/stage': async call => {
      const caller = boardCaller(call);
      const id = pathTaskId(call);
      const request = await parseBody(call, WorkStageRequestSchema);
      return await answer(async () => workWire(await work.move(id, request, caller, requestIdOf(call))));
    },
    'POST /v1/board/tasks/:taskId/hold': async call => {
      const caller = boardCaller(call);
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
      return await answer(async () => await work.specState(id, caller));
    },
    'POST /v1/board/tasks/:taskId/spec/approve': async call => {
      const caller = boardCaller(call);
      const id = pathTaskId(call);
      const request = await parseBody(call, WorkApproveRequestSchema);
      let proof: SpecMoneyProof | undefined;
      if (request.maxUsd !== undefined) {
        const current = await work.specState(id, caller);
        const version = request.version;
        const money = current.money;
        if (
          version === undefined ||
          version !== current.version ||
          money === undefined ||
          request.maxUsd !== money.requestedUsd
        )
          throw new ApiError(409, 'The version or money amount changed: read the spec again.', 'version-conflict');
        if (request.maxUsd > money.settingUsd) {
          if (call.credential?.tokenClass !== 'device' || call.governance?.governed !== true)
            throw new ApiError(
              403,
              'Allow more money from the app on a paired device, with your passkey.',
              'forbidden',
            );
          if (!call.governance.decide({ capability: CAPABILITIES.fleet, axis: 'configure' }).allowed)
            throw new ApiError(403, 'This device may not raise the money amount.', 'forbidden');
          const subject = loopMoneyApprovalSubject(id, version, request.maxUsd);
          if (!claimEveryCallerProof(call, STEP_UP_ACTS.approveLoopMoney, subject))
            return jsonResponse(
              {
                error: 'Confirm this money amount with your passkey.',
                code: 'grant_step_up_required',
                demand: {
                  capability: 'fleet',
                  axis: 'configure',
                  act: 'approve-loop-money',
                  subject,
                  summary: `Allow up to $${request.maxUsd.toFixed(2)} for spec version ${String(request.version)}.`,
                },
              },
              403,
            );
          proof = { version, usd: request.maxUsd };
        }
      }
      return await answer(async () => workWire(await work.approve(id, request, caller, requestIdOf(call), proof)));
    },
    'POST /v1/board/tasks/:taskId/supersede': async call => {
      const caller = boardCaller(call);
      const id = pathTaskId(call);
      const request = await parseBody(call, WorkSupersedeRequestSchema);
      return await answer(async () => workWire(await work.supersede(id, request, caller, requestIdOf(call))));
    },
  };
}
