import { spendCapRequests } from '../lib/spend-cap-leads.ts';
import type { WardenContext } from './shared.ts';
import type { WardenFeature } from './types.ts';

/**
 * A login hit its hard spend limit and Usage stopped its ferrets (`usage.budget-reached`): each stopped ferret's live lead is
 * told once (`lib/spend-cap-leads.ts`). The owner's notice is Usage's own; this never raises one, and it never stops, moves or
 * starts anything.
 */
function register({ host, kernel, fleetNow, late }: Pick<WardenContext, 'host' | 'kernel' | 'fleetNow' | 'late'>) {
  host.capListeners?.push(async event => {
    try {
      const fleet = new Map((await fleetNow()).map(session => [session.config.id, session]));
      for (const request of spendCapRequests(event, fleet)) await late.leadTeller?.tell(request);
    } catch {
      // A courtesy: a missed line is acceptable, and the owner already has Usage's notice.
      kernel.log.warn('warden.spend_cap_lead_failed', {});
    }
  });
  return {};
}

export default {
  id: 'spend-cap',
  register,
} satisfies WardenFeature;
