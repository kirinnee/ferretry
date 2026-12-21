/**
 * WHAT START, STOP AND RESUME MEAN FOR A FERRET ON ANOTHER MACHINE (FT-24), as sentences and verdicts. The service keeps only
 * the decision "this record names a machine" and lends its writers; how the machine answered, and what the person is told,
 * are here and in `machine-ferrets.ts`, so a change to either never grows the service.
 */
import { ApiError } from '@ferretry/kernel/contract';
import { err, type Instant, type Result } from '@ferretry/std';
import type { FerretId, FerretRecord, LaunchOrigin, StartFailure, StartRequest } from '../../../contract/index.ts';
import { holdsLinkedAuthority } from '../ferrets/linked-authority.ts';
import type { StartAdmission } from '../ferrets/start-admission.ts';
import type { MachineFerrets } from './machine-ferrets.ts';
import type { RemoteFerrets } from './remote.ts';

/** What the service is bound to: the link's view of a ferret, and the acts that write one. */
export type BoundRemote = RemoteFerrets & Pick<MachineFerrets, 'start' | 'end'>;

/** The sentence for a start on another machine that no admitted person made. */
export const NOT_A_PERSONS_START =
  'only a person can start a ferret on another machine, and not through a plugin; nothing was started';

/** Resuming a ferret on another machine is not built (FT-24 parks it). */
export const REMOTE_RESUME_REFUSAL = 'a ferret on another machine cannot be resumed yet: start a new one there';

/** "That machine is unreachable since 3:42 PM; nothing was stopped": the instant is the owner's to read in their own zone. */
const unreachable = (since: Instant | undefined): string =>
  `that machine is unreachable${since === undefined ? '' : ` since ${since}`}; nothing was stopped`;

const bound = (remote: BoundRemote | undefined): BoundRemote => {
  if (remote === undefined)
    throw new ApiError(503, 'ferrets on other machines are not available on this daemon', 'plugin_unavailable');
  return remote;
};

export async function startOnMachine(
  remote: BoundRemote | undefined,
  request: StartRequest,
  origin: LaunchOrigin,
  admission: StartAdmission,
): Promise<Result<FerretId, StartFailure>> {
  // A person's start, proved by an authority only an admitted person's call can mint: `by` and the origin are the caller's own words.
  if (!holdsLinkedAuthority(admission.linked)) return err({ code: 'refused', reason: NOT_A_PERSONS_START });
  return await bound(remote).start(request, origin, admission.ferret);
}

/**
 * Asks the ferret's machine to stop it. Resolves when the record may be settled `stopped` here: the machine did it, shows that
 * nothing of it runs, or was removed and will never answer (the only way the owner can clear its ferret). An unreachable
 * machine is NOT waited for and a machine that says no is believed: both throw, and the ferret stays as it was.
 */
export async function stopOnMachine(
  remote: BoundRemote | undefined,
  record: FerretRecord,
  how: 'polite' | 'now',
): Promise<void> {
  const outcome = await bound(remote).end(record, how);
  if (outcome.outcome === 'unreachable') throw new ApiError(503, unreachable(outcome.since), 'machine_unreachable');
  if (outcome.outcome === 'late')
    throw new ApiError(
      503,
      'that machine did not answer in time; it may still stop it, so look again',
      'machine_unreachable',
    );
  if (outcome.outcome === 'refused') throw new ApiError(409, outcome.reason, 'machine_refused');
}

/** A resume of a ferret on another machine: refused in words, never tried on this one. */
export const resumeOnMachine = (): Result<never, StartFailure> =>
  err({ code: 'refused', reason: REMOTE_RESUME_REFUSAL });
