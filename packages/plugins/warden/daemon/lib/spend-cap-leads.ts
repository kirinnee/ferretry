/**
 * TELLING THE LEADS OF A SPEND CAP: when Usage stops the ferrets of a login at its hard spend limit
 * (`usage.budget-reached`), each stopped ferret's LIVE autonomous lead hears it ONCE per lead per login per period, in one
 * line that names every ferret of that lead it stopped. The owner has Usage's own notice, so this is for the lead alone
 * (`leadOnly`): a ferret with no live lead (a top-level one, an interactive lead, a lead gone) is skipped, never turned
 * into a second owner notice.
 *
 * Pure: the fleet arrives through the argument. The teller keeps what was sent, so a replay of the same event is one message.
 */
import type { LeadRequest } from './lead-teller.ts';
import type { LeadFerret } from './lead-report.ts';
import { leadOf } from './lead.ts';
import type { WardenSessionView } from './types.ts';

/** What Usage says about the stop (the fields of `usage.budget-reached` this needs). */
export interface SpendCapEvent {
  readonly ref: string;
  readonly login: string;
  readonly period: 'daily' | 'weekly';
  readonly limit: string;
  readonly resets: string;
  readonly stopped: readonly LeadFerret[];
}

/** One request per lead that has a live autonomous ferret to tell, naming that lead's stopped ferrets. */
export function spendCapRequests(
  event: SpendCapEvent,
  fleet: ReadonlyMap<string, WardenSessionView>,
): readonly LeadRequest[] {
  const byLead = new Map<string, LeadFerret[]>();
  for (const ferret of event.stopped) {
    const lead = leadOf(ferret.id, fleet);
    if (lead !== undefined) byLead.set(lead, [...(byLead.get(lead) ?? []), ferret]);
  }
  return [...byLead].flatMap(([lead, ferrets]) => {
    const first = ferrets[0];
    if (first === undefined) return [];
    return [
      {
        sessionId: first.id,
        causeKey: `${event.ref}:${lead}`,
        leadOnly: true as const,
        cause: {
          kind: 'spend_cap' as const,
          login: event.login,
          period: event.period,
          limit: event.limit,
          resets: event.resets,
          ferrets,
        },
      },
    ];
  });
}
