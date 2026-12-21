/**
 * The `/v1/rounds` routes (E9): thin, like the loops routes beside them. A reviewer's words arrive here and nowhere else (the old
 * `fy loop report` gap is replaced by these verbs). The caller is read from the credential, never the body.
 */
import { ApiError, type CallContext, queryValue } from '@ferretry/kernel/contract';
import {
  DesignRequestSchema,
  FindingsRequestSchema,
  RoundQuerySchema,
  VerdictRequestSchema,
} from '../contract/index.ts';
import { loopCaller } from './lib/caller.ts';
import type { RoundsService } from './lib/rounds-service.ts';
import { answer, body, param, requestId } from './routes.ts';

export function roundRoutes(service: RoundsService) {
  return {
    'GET /v1/rounds/:task': async (call: CallContext) =>
      await answer(async () => {
        const read = (name: string): string | undefined => {
          const raw = queryValue(call.request, name);
          return raw === undefined || raw === '' ? undefined : raw;
        };
        const query = RoundQuerySchema.safeParse({
          ...(read('round') === undefined ? {} : { round: read('round') }),
          ...(read('findingsAfter') === undefined ? {} : { findingsAfter: read('findingsAfter') }),
          ...(read('rulingsAfter') === undefined ? {} : { rulingsAfter: read('rulingsAfter') }),
        });
        if (!query.success)
          throw new ApiError(
            400,
            'the round is a whole number from 1; findingsAfter and rulingsAfter are the cursors an answer gave, or end',
            'invalid',
          );
        return await service.show(param(call, 'task'), query.data);
      }),
    'POST /v1/rounds/:task/findings': async (call: CallContext) => {
      const caller = loopCaller(call);
      const request = await body(call, FindingsRequestSchema);
      return await answer(
        async () => await service.submitFindings(caller, requestId(call), param(call, 'task'), request),
      );
    },
    'POST /v1/rounds/:task/verdict': async (call: CallContext) => {
      const caller = loopCaller(call);
      const request = await body(call, VerdictRequestSchema);
      return await answer(
        async () => await service.submitVerdict(caller, requestId(call), param(call, 'task'), request),
      );
    },
    'POST /v1/rounds/:task/design': async (call: CallContext) => {
      const caller = loopCaller(call);
      const request = await body(call, DesignRequestSchema);
      return await answer(
        async () => await service.submitDesign(caller, requestId(call), param(call, 'task'), request),
      );
    },
  };
}
