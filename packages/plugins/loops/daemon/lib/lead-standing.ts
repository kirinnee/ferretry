import type { FerretId, FerretsApi } from '@ferretry/core-ferrets/contract';

/**
 * Whether a lead is there to be woken or told. `unknown` is its own answer: right after a start the Ferrets records may not be loaded
 * (or one record cannot be read), and `get` then finds nobody, so "not found" alone must never be read as "deleted". Gone only when the
 * lead is not found AND the roster is complete; anything else runs nothing, stops nothing, tells nothing and closes nothing.
 */
export type LeadStanding = 'live' | 'gone' | 'unknown';

export async function leadStandingOf(
  ferrets: Pick<FerretsApi, 'get' | 'rosterComplete'>,
  lead: string,
): Promise<LeadStanding> {
  try {
    if ((await ferrets.get(lead as FerretId)) !== undefined) return 'live';
    // A port with no `rosterComplete` has no records to wait for: it is complete.
    return (await ferrets.rosterComplete?.()) === false ? 'unknown' : 'gone';
  } catch {
    return 'unknown';
  }
}
