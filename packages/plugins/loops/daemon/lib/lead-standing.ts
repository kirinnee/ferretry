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
    // Ask FIRST whether the roster is complete, THEN look the lead up: a roster that finishes loading while the lookup runs may have
    // missed the lead, so only "complete before the lookup, and nobody found" is gone. A port that cannot say (no `rosterComplete`)
    // or says no is not known yet.
    const complete = (await ferrets.rosterComplete?.()) === true;
    if ((await ferrets.get(lead as FerretId)) !== undefined) return 'live';
    return complete ? 'gone' : 'unknown';
  } catch {
    return 'unknown';
  }
}
