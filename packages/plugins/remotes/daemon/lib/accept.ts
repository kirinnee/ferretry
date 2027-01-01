import { ApiError, type Clock, type Log, type SocketAccept } from '@ferretry/kernel/contract';
import { WorkerLink } from './link.ts';
import type { WorkerRegistry } from './registry.ts';

/**
 * The link route's accept. Gate has already admitted only a registered worker here (`principal: 'worker'`, pinned by
 * `tests/unit/manifest.test.ts` and `tests/integration/worker-gate.test.ts`). This re-check only turns away a caller that
 * is not a session-proved DEVICE at all (an owner, a ferret, a member); it cannot tell a browser from a worker, so the
 * worker-only rule lives in that declaration alone. The worker's id is the device id the session proved, never a word
 * from its hello.
 */
export function acceptLink(deps: {
  readonly registry: WorkerRegistry;
  readonly clock: Pick<Clock, 'after' | 'now'>;
  readonly log: Log;
}): SocketAccept {
  return async call => {
    const principal = call.request.principal;
    if (principal?.kind !== 'device')
      throw new ApiError(403, 'only a registered worker machine may open its link', 'worker_only');
    const workerId = String(principal.holder);
    const { arrival } = call.request;
    const relay = arrival.kind === 'carried' && arrival.carrier === 'relay';
    return async downstream => new WorkerLink({ ...deps, downstream, workerId, relay });
  };
}
