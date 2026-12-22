import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import { ferretOf, isFerretCall } from '@ferretry/core-gate/contract';
import type { CallContext } from '@ferretry/kernel/contract';
import { serveEndpoints } from '@ferretry/kernel/manifest';
import type { LimitsView } from '../../protocol/limits.ts';
import { TerminalsEndpoints } from '../../../../contract/index.ts';
import { rowsOf } from './rows.ts';

/**
 * Ferret limits: `GET /v1/cgroups/config`, read-only. `limits.yaml` is the machine's one human-editable
 * configuration, whose writer holds a loosening for the owner to confirm, so there is no second writer here. The
 * route answers what the app and `fy daemon status` ask: what is in force on this machine, and is it working?
 *
 * `fleet.use` (reading), `noStore`: a cached read shows the limits a change has already replaced, and the live part
 * (ferrets slowed or killed for memory) is a measurement of this moment.
 *
 * THE ANSWER IS BUILT FOR ONE CALLER. A person sees every row; a FERRET sees the machine's settings and only the live
 * rows of itself and its helpers (Ferrets' `mayTouch`, the rule every per-ferret read uses), the caller being the
 * standing Gate admitted. A ferret call whose id cannot be established, or a lineage check that fails, sees no rows.
 */

/** The surface the route requires. Narrow on purpose: a test answers it without a host manager behind it. */
export interface LimitsSubsystem {
  view(mayRead?: (ferret: string) => boolean): Promise<LimitsView>;
}

/** Which ferrets this call may be told about; `undefined` for the owner or a person (every row). */
export function limitsReach(
  call: CallContext,
  ferrets: Pick<FerretsApi, 'mayTouch'>,
): ((ferret: string) => boolean) | undefined {
  const caller = ferretOf(call);
  if (caller === undefined) return isFerretCall(call) ? () => false : undefined;
  return ferret => {
    try {
      return ferrets.mayTouch(caller, ferret as typeof caller);
    } catch {
      return false;
    }
  };
}

export function limitsRoutes(subsystem: LimitsSubsystem, ferrets: Pick<FerretsApi, 'mayTouch'>) {
  return serveEndpoints(rowsOf(TerminalsEndpoints, 'limits'), {
    limits: async ({ call }) => await subsystem.view(limitsReach(call, ferrets)),
  });
}
