import { errorResponse, jsonResponse, parseBody, type RouteHandler } from '@ferretry/kernel/contract';
import { STEP_UP_ACTS } from '@ferretry/core-gate/contract';
import { WorkerProxyPairSchema } from '../contract/index.ts';
import type { WorkerProxyApprovals } from './lib/worker-approvals.ts';

export function workerApprovalRoutes(approvals: WorkerProxyApprovals) {
  return {
    'POST /v1/proxies/workers/approve': (async call => {
      const pair = await parseBody(call.request, WorkerProxyPairSchema);
      const subject = await approvals.approve(pair.worker, pair.proxy, call.claimFreshStepUp);
      return subject === undefined
        ? jsonResponse({ outcome: 'applied' })
        : errorResponse(
            403,
            'Approve this worker and proxy with your passkey in Settings › Proxies.',
            'grant_step_up_required',
            { demand: { capability: 'fleet', axis: 'configure', act: STEP_UP_ACTS.approveWorkerProxy, subject } },
          );
    }) satisfies RouteHandler,
    'DELETE /v1/proxies/workers/:worker': (async call => {
      await approvals.remove(call.params.get('worker') ?? '');
      return jsonResponse({ outcome: 'applied' });
    }) satisfies RouteHandler,
  };
}
