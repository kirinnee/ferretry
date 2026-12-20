import { ApiError, jsonResponse, type ConfigPort, type RouteHandler } from '@ferretry/kernel/contract';
import { ApprovedWorkerIdSchema, PROXIES_CONFIG } from '../contract/index.ts';

/** A removal is a patch to BOTH accepted and held config: another pending loosening must never delay revocation. */
export function workerApprovalRoutes(config: Pick<ConfigPort, 'file' | 'writeAsOwner'>) {
  return {
    'DELETE /v1/proxies/workers/:worker': (async call => {
      const parsed = ApprovedWorkerIdSchema.safeParse(call.params.get('worker'));
      if (!parsed.success)
        throw new ApiError(400, 'Choose the worker’s device id from Settings › Proxies.', 'invalid_worker');
      const machine = config.file(PROXIES_CONFIG)?.machine;
      const workerApprovals = (machine?.workerApprovals ?? []).filter(approval => approval.worker !== parsed.data);
      const outcome = await config.writeAsOwner(PROXIES_CONFIG, undefined, {
        patch: { machine: { workerApprovals } },
        within: ['machine'],
      });
      if (outcome.kind !== 'written')
        throw new ApiError(
          409,
          'This worker’s approval could not be removed. Check proxies.yaml and try again.',
          'approval_not_removed',
        );
      return jsonResponse({ outcome: 'applied' });
    }) satisfies RouteHandler,
  };
}
