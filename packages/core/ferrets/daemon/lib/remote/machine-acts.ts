/**
 * WHAT STOP AND RESTART MEAN FOR A FERRET ON ANOTHER MACHINE (FT-24 part a), as sentences and verdicts. The service keeps
 * only the decision "this record names a machine" and the writes that follow; how the machine answered, and what the person is
 * told, are here, so a change to either never grows the service.
 */
import { ApiError } from '@ferretry/kernel/contract';
import { err, ok, type Instant, type Result } from '@ferretry/std';
import type { FerretId, StartFailure } from '../../../contract/index.ts';
import type { RemoteFerrets } from './remote.ts';

/** Why a start on another machine is refused until the host runs ferrets (FT-24 part b). */
export const REMOTE_START_REFUSAL = 'starting a ferret on another machine is not available yet';

/** "That machine is unreachable since 3:42 PM; nothing was stopped": the instant is the owner's to read in their own zone. */
const unreachable = (since: Instant | undefined, act: 'stopped' | 'restarted'): string =>
  `that machine is unreachable${since === undefined ? '' : ` since ${since}`}; nothing was ${act}`;

const bound = (remote: RemoteFerrets | undefined): RemoteFerrets => {
  if (remote === undefined)
    throw new ApiError(503, 'ferrets on other machines are not available on this daemon', 'plugin_unavailable');
  return remote;
};

/**
 * Asks the ferret's machine to stop it. Resolves when the record may be settled `stopped` here: the machine did it, or it was
 * removed and will never answer (the only way the owner can clear its ferret). An unreachable machine is NOT waited for and a
 * machine that says no is believed: both throw, and the ferret stays as it was.
 */
export async function stopOnMachine(
  remote: RemoteFerrets | undefined,
  ferret: FerretId,
  how: 'polite' | 'now',
): Promise<void> {
  const outcome = await bound(remote).stop(ferret, how);
  if (outcome.outcome === 'unreachable')
    throw new ApiError(503, unreachable(outcome.since, 'stopped'), 'machine_unreachable');
  if (outcome.outcome === 'refused') throw new ApiError(409, outcome.reason, 'machine_refused');
}

/** Asks the ferret's machine to start it again, on the logins that live there; `ok` when the record may read `starting`. */
export async function restartOnMachine(
  remote: RemoteFerrets | undefined,
  ferret: FerretId,
): Promise<Result<void, StartFailure>> {
  const outcome = await bound(remote).restart(ferret);
  if (outcome.outcome === 'done') return ok(undefined);
  if (outcome.outcome === 'unreachable')
    return err({ code: 'refused', reason: unreachable(outcome.since, 'restarted') });
  if (outcome.outcome === 'removed')
    return err({ code: 'refused', reason: 'that machine was removed, so this ferret cannot be restarted' });
  return err({ code: 'refused', reason: outcome.reason });
}
