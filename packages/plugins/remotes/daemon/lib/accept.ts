import { ApiError, type Clock, type Log, type SocketAccept } from '@ferretry/kernel/contract';
import { WorkerLink } from './link.ts';
import type { WorkerRegistry } from './registry.ts';

/**
 * The link route's accept. Gate has already admitted only a registered worker here (`principal: 'worker'`); this asks
 * again that the session proved a DEVICE, because a route that trusted only the table above it would fail open the day
 * that table moved. The worker's id is the device id the session proved, never a word from its hello.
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
    return async downstream => new WorkerLink({ ...deps, downstream, workerId });
  };
}
