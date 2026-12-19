/** The round runner's routes (E10): thin, like `routes-rounds.ts` beside them. The caller is read from the credential, never the body. */
import type { CallContext } from '@ferretry/kernel/contract';
import { RoundStartRequestSchema, RoundStopRequestSchema, RuleRequestSchema } from '../contract/index.ts';
import { loopCaller } from './lib/caller.ts';
import type { RunsService } from './lib/rounds/runs-service.ts';
import { answer, body, param, requestId } from './routes.ts';

export function roundRunRoutes(service: RunsService) {
  return {
    'GET /v1/rounds/:task/run': async (call: CallContext) =>
      await answer(async () => await service.show(param(call, 'task'))),
    'POST /v1/rounds/:task/start': async (call: CallContext) => {
      const caller = loopCaller(call);
      const request = await body(call, RoundStartRequestSchema);
      return await answer(async () => await service.start(caller, requestId(call), param(call, 'task'), request));
    },
    'POST /v1/rounds/:task/rule': async (call: CallContext) => {
      const caller = loopCaller(call);
      const request = await body(call, RuleRequestSchema);
      return await answer(async () => await service.rule(caller, requestId(call), param(call, 'task'), request));
    },
    'POST /v1/rounds/:task/stop': async (call: CallContext) => {
      const caller = loopCaller(call);
      const request = await body(call, RoundStopRequestSchema);
      return await answer(async () => await service.stop(caller, param(call, 'task'), request));
    },
  };
}
