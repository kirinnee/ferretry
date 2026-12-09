/**
 * The `/v1/loops` routes: thin. Each parses its body (a typo is a 400), names the caller from the credential (never the body)
 * and hands both to the service, which owns who may do what. A write's request id comes from `x-fy-request-id` (the CLI mints
 * one per invocation and reuses it on a retry); a caller that sends none gets a fresh one, which is "no retry protection".
 */
import {
  ApiError,
  type ApiResponse,
  type CallContext,
  decodeParameter,
  headerValue,
  jsonResponse,
  queryValue,
} from '@ferretry/kernel/contract';
import type { ZodType } from 'zod';
import {
  LoopEditRequestSchema,
  LoopHaltRequestSchema,
  LoopListQuerySchema,
  LoopNewRequestSchema,
  LoopSettingsPatchSchema,
  type LoopId,
  LoopTightenRequestSchema,
  parseRunId,
  parseLoopRef,
} from '../contract/index.ts';
import type { Brake } from './lib/brake.ts';
import { loopCaller } from './lib/caller.ts';
import type { LoopsService } from './lib/service.ts';
import type { LoopSettings } from './lib/settings.ts';
import { LoopsStoreError } from './lib/store.ts';

const REQUEST_ID_HEADER = 'x-fy-request-id';

export interface LoopRouteDeps {
  readonly service: LoopsService;
  readonly settings: LoopSettings;
  readonly brake: Brake;
  readonly runs: (id: LoopId, cursor: string | undefined, limit: number | undefined) => Promise<unknown>;
  readonly run: (id: LoopId, runId: string) => Promise<unknown>;
  readonly nowMs: () => number;
}

async function body<T>(call: Pick<CallContext, 'request'>, schema: ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    const text = await call.request.text();
    raw = text === '' ? {} : JSON.parse(text);
  } catch {
    throw new ApiError(400, 'the request body is not JSON', 'invalid');
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new ApiError(
      400,
      `the request body is not usable: ${issue?.path.join('.') ?? ''} ${issue?.message ?? ''}`.trim(),
      'invalid',
    );
  }
  return parsed.data;
}

const param = (call: Pick<CallContext, 'params'>, name: string): string => {
  const value = decodeParameter(call.params.get(name) ?? '');
  if (value === undefined || value === '') throw new ApiError(400, `the ${name} in the path is not usable`, 'invalid');
  return value;
};

const requestId = (call: Pick<CallContext, 'request'>): string =>
  headerValue(call.request, REQUEST_ID_HEADER) ?? crypto.randomUUID();

/** A database that cannot answer is a 503 the caller retries with the same request id; anything else is the defect it is. */
const answer = async (work: () => Promise<unknown>): Promise<ApiResponse> => {
  try {
    return jsonResponse(await work());
  } catch (error) {
    if (error instanceof LoopsStoreError) throw new ApiError(503, error.message, 'unavailable');
    throw error;
  }
};

const listQuery = (call: Pick<CallContext, 'request'>) => {
  const input: Record<string, unknown> = {};
  for (const field of ['project', 'cursor', 'dayStart'] as const) {
    const value = queryValue(call.request, field);
    if (value !== undefined && value !== '') input[field] = value;
  }
  const limit = queryValue(call.request, 'limit');
  if (limit !== undefined && limit !== '') input.limit = /^[0-9]+$/u.test(limit) ? Number(limit) : limit;
  const parsed = LoopListQuerySchema.safeParse(input);
  if (!parsed.success)
    throw new ApiError(400, `the loop list query is not usable: ${parsed.error.issues[0]?.message ?? ''}`, 'invalid');
  return parsed.data;
};

export function loopRoutes(deps: LoopRouteDeps) {
  const { service, settings, brake } = deps;
  return {
    'GET /v1/loops': async (call: CallContext) =>
      await answer(async () => {
        const { page, summaries } = await service.listWithSummaries(listQuery(call), deps.nowMs());
        return { ...page, summaries, ...(await brake.state()) };
      }),
    'GET /v1/loops/:loopId': async (call: CallContext) =>
      await answer(async () => {
        const id = param(call, 'loopId');
        const row = await service.show(id);
        if (row === undefined)
          throw new ApiError(404, `no loop ${id}, or it waits for the owner to switch it on`, 'not-found');
        return row;
      }),
    'GET /v1/loops/:loopId/runs': async (call: CallContext) =>
      await answer(async () => {
        const limit = queryValue(call.request, 'limit');
        if (limit !== undefined && limit !== '' && !/^[0-9]+$/u.test(limit))
          throw new ApiError(400, 'the limit is a whole number', 'invalid');
        const id = parseLoopRef(param(call, 'loopId'));
        if (!id.ok) throw new ApiError(400, 'the loop id in the path is not usable', 'invalid');
        return await deps.runs(
          id.value,
          queryValue(call.request, 'cursor'),
          limit === undefined || limit === '' ? undefined : Number(limit),
        );
      }),
    'GET /v1/loops/:loopId/runs/:runId': async (call: CallContext) =>
      await answer(async () => {
        const id = parseLoopRef(param(call, 'loopId'));
        const runId = param(call, 'runId');
        if (!id.ok || !parseRunId(runId).ok)
          throw new ApiError(400, 'the loop or run id in the path is not usable', 'invalid');
        const run = await deps.run(id.value, runId);
        if (run === undefined) throw new ApiError(404, `no run  of `, 'not-found');
        return run;
      }),
    'POST /v1/loops': async (call: CallContext) => {
      const caller = loopCaller(call);
      const request = await body(call, LoopNewRequestSchema);
      return await answer(async () => await service.create(caller, requestId(call), request));
    },
    'POST /v1/loops/:loopId/edit': async (call: CallContext) => {
      const caller = loopCaller(call);
      const request = await body(call, LoopEditRequestSchema);
      return await answer(async () => await service.edit(caller, param(call, 'loopId'), request));
    },
    'POST /v1/loops/:loopId/tighten': async (call: CallContext) => {
      const caller = loopCaller(call);
      const request = await body(call, LoopTightenRequestSchema);
      return await answer(async () => await service.tighten(caller, param(call, 'loopId'), request));
    },
    'POST /v1/loops/:loopId/pause': async (call: CallContext) => {
      const caller = loopCaller(call);
      return await answer(async () => await service.pause(caller, requestId(call), param(call, 'loopId')));
    },
    'POST /v1/loops/:loopId/run': async (call: CallContext) => {
      loopCaller(call);
      return await answer(async () => await service.runNow(param(call, 'loopId')));
    },
    'POST /v1/loops/:loopId/resume': async (call: CallContext) => {
      const caller = loopCaller(call);
      return await answer(async () => await service.resume(caller, requestId(call), param(call, 'loopId')));
    },
    'POST /v1/loops/:loopId/stop': async (call: CallContext) => {
      const caller = loopCaller(call);
      return await answer(async () => await service.stop(caller, requestId(call), param(call, 'loopId')));
    },
    'GET /v1/loop-settings/:scope': async (call: CallContext) =>
      await answer(async () => settings.read(param(call, 'scope'))),
    'PATCH /v1/loop-settings/:scope': async (call: CallContext) => {
      const caller = loopCaller(call);
      const patch = await body(call, LoopSettingsPatchSchema);
      return await answer(async () => await settings.write(caller, param(call, 'scope'), patch));
    },
    'POST /v1/loop-halt': async (call: CallContext) => {
      const caller = loopCaller(call);
      const request = await body(call, LoopHaltRequestSchema);
      return await answer(async () =>
        request.action === 'halt'
          ? await brake.pull(caller, requestId(call))
          : await brake.clear(caller, requestId(call)),
      );
    },
  };
}
