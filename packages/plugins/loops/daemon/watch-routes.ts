/**
 * The `/v1/watches` routes: thin. The kernel reads each row of `WatchEndpoints` (a typo in a body is a 400), and each handler names the
 * caller from the credential (never the body) and hands both to the service, which owns who may do what.
 */
import { CardIdSchema } from '@ferretry/plugin-board/contract';
import { ApiError, type CallContext } from '@ferretry/kernel/contract';
import { serveEndpoints } from '@ferretry/kernel/manifest';
import { WatchEndpoints } from '../contract/index.ts';
import { loopCaller } from './lib/caller.ts';
import type { Asker } from './lib/watch/approval.ts';
import type { WatchService } from './lib/watch/service.ts';
import { requestId, restate } from './request.ts';

/** The task a watch is on, read from the path. */
const cardOf = (raw: string): string => {
  const parsed = CardIdSchema.safeParse(raw);
  if (!parsed.success) throw new ApiError(400, 'the task id in the path is not usable', 'invalid');
  return parsed.data;
};

/** The caller from the credential and the grants the owner gave them: what `mayApprove` reads. */
const askerOf = (call: Pick<CallContext, 'actor' | 'credential' | 'governance'>): Asker => ({
  caller: loopCaller(call),
  governance: call.governance,
});

export const watchRoutes = (watches: WatchService) =>
  serveEndpoints(
    WatchEndpoints,
    {
      watch: async ({ params }) => await watches.show(cardOf(params.task)),
      startWatch: async ({ call, params, body }) =>
        await watches.start(askerOf(call), requestId(call), cardOf(params.task), body),
      approveWatch: async ({ call, params, body }) =>
        await watches.approve(askerOf(call), requestId(call), cardOf(params.task), body),
      stopWatch: async ({ call, params, body }) =>
        await watches.stop(loopCaller(call), cardOf(params.task), body.digest),
      heardWatch: async ({ call, params }) =>
        await watches.heard(loopCaller(call), requestId(call), cardOf(params.task)),
    },
    restate,
  );
