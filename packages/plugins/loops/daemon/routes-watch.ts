/**
 * The `/v1/watches/:task` routes (E12): thin. Each parses its body (a typo is a 400), names the caller from the credential and
 * hands both to the service, which owns who may do what. A write's request id comes from `x-fy-request-id`.
 */
import { CardIdSchema } from '@ferretry/plugin-board/contract';
import {
  ApiError,
  type ApiResponse,
  type CallContext,
  decodeParameter,
  headerValue,
  jsonResponse,
} from '@ferretry/kernel/contract';
import type { ZodType } from 'zod';
import { WatchApproveRequestSchema, WatchStartRequestSchema } from '../contract/index.ts';
import { loopCaller } from './lib/caller.ts';
import { LoopsStoreError } from './lib/store.ts';
import type { Asker } from './lib/watch/approval.ts';
import type { WatchService } from './lib/watch/service.ts';

const REQUEST_ID_HEADER = 'x-fy-request-id';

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

const cardOf = (call: Pick<CallContext, 'params'>): string => {
  const parsed = CardIdSchema.safeParse(decodeParameter(call.params.get('task') ?? ''));
  if (!parsed.success) throw new ApiError(400, 'the task id in the path is not usable', 'invalid');
  return parsed.data;
};

const requestId = (call: Pick<CallContext, 'request'>): string =>
  headerValue(call.request, REQUEST_ID_HEADER) ?? crypto.randomUUID();

/** The caller from the credential and the grants the owner gave them: what {@link mayApprove} reads. */
const askerOf = (call: Pick<CallContext, 'actor' | 'credential' | 'governance'>): Asker => ({
  caller: loopCaller(call),
  governance: call.governance,
});

const answer = async (work: () => Promise<unknown>): Promise<ApiResponse> => {
  try {
    return jsonResponse(await work());
  } catch (error) {
    if (error instanceof LoopsStoreError) throw new ApiError(503, error.message, 'unavailable');
    throw error;
  }
};

export function watchRoutes(service: WatchService) {
  return {
    'GET /v1/watches/:task': async (call: CallContext) => await answer(async () => await service.show(cardOf(call))),
    'POST /v1/watches/:task': async (call: CallContext) => {
      const asker = askerOf(call);
      const request = await body(call, WatchStartRequestSchema);
      return await answer(async () => await service.start(asker, requestId(call), cardOf(call), request));
    },
    'POST /v1/watches/:task/approve': async (call: CallContext) => {
      const asker = askerOf(call);
      const request = await body(call, WatchApproveRequestSchema);
      return await answer(async () => await service.approve(asker, requestId(call), cardOf(call), request));
    },
    'POST /v1/watches/:task/stop': async (call: CallContext) => {
      const caller = loopCaller(call);
      return await answer(async () => await service.stop(caller, cardOf(call)));
    },
  };
}
