/**
 * THE CONDITIONAL STOP (`FerretsApi.stop`'s `only`): "stop this ferret only if it is still in the launch the caller saw".
 *
 * It runs on the ferret's own mutation queue (the one a start, a stop and a resume run on), so nothing queued ahead of it
 * (a relaunch, a restart, another stop) can complete between the caller's look and the stop: the launch is read and the
 * caller's own `confirm` is asked INSIDE the queue, right before anything is written or stopped. A launch is the pane
 * handle the record holds; a relaunch gets a new one.
 *
 * - the ferret is gone or already stopped: nothing to do, nothing written;
 * - the ferret is in another launch: refused `409 stop_launch_moved`, nothing written or stopped;
 * - `confirm` answers anything but `true`, throws, or does not answer before the deadline: refused `409 stop_declined`, nothing
 *   written or stopped. The deadline is Ferrets' own, so a caller's check can never hold the ferret's queue for longer;
 * - otherwise the ordinary stop, as `by`, runs (its cause line and `ferret.stopping` included).
 */

import { ApiError } from '@ferretry/kernel/contract';
import {
  type FerretId,
  type FerretSummary,
  type RunnerHandle,
  STOP_DECLINED,
  STOP_LAUNCH_MOVED,
  type StopOnly,
} from '../../../contract/index.ts';
import type { CauseActor } from '../../../contract/causes.ts';

/** What the conditional stop needs of the Ferrets service. */
export interface StopOnlyHost {
  exclusive<T>(ferret: FerretId, work: () => Promise<T>): Promise<T>;
  get(ferret: FerretId): Promise<FerretSummary | undefined>;
  handle(ferret: FerretId): Promise<RunnerHandle | undefined>;
  /** The answer, or `late` once Ferrets' deadline passes; a later answer is dropped. */
  withinDeadline<T>(answer: Promise<T>, late: T): Promise<T>;
  stopHeld(
    ferret: FerretId,
    how: 'polite' | 'now',
    reason: string | undefined,
    cause: { readonly kind: 'stopped' },
    by: CauseActor,
  ): Promise<void>;
}

/** The caller's own check: only a literal `true` is a yes, and a throw (at once or later) is a no. */
async function confirmed(confirm: () => Promise<boolean>): Promise<boolean> {
  try {
    return (await confirm()) === true;
  } catch {
    return false;
  }
}

export async function stopOnly(
  host: StopOnlyHost,
  ferret: FerretId,
  how: 'polite' | 'now',
  reason: string | undefined,
  by: CauseActor,
  only: StopOnly,
): Promise<void> {
  await host.exclusive(ferret, async () => {
    const found = await host.get(ferret);
    if (found === undefined || found.state === 'stopped') return;
    if ((await host.handle(ferret)) !== only.launch)
      throw new ApiError(409, 'this ferret is no longer in the launch the stop was for', STOP_LAUNCH_MOVED);
    if (only.confirm !== undefined && !(await host.withinDeadline(confirmed(only.confirm), false)))
      throw new ApiError(409, 'the stop was called off when it was checked again', STOP_DECLINED);
    await host.stopHeld(ferret, how, reason, { kind: 'stopped' }, by);
  });
}
