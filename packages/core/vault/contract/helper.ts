/**
 * A LEAD ASKS FOR ITS HELPER'S PLACE (`terminal_request_input` and `browser_request_input` with a `helper`).
 *
 * A lead that works by itself cannot ask the owner, yet its helper may sit at a password prompt only the owner can answer. So the lead
 * may name its helper: the value then goes from the owner straight to the helper's terminal or page, and neither the lead nor the helper
 * ever reads it. This is the ONE check that names who may be named, used by Terminals and Browsers alike:
 *
 * - the caller must LEAD that ferret (the lineage the program keeps: a helper of its own, at any depth). A stranger, the caller's own
 *   lead, and a ferret that cannot be read are all refused with the SAME sentence, so a lead learns nothing about ferrets that are not its;
 * - a helper that has ended is refused too (nothing is waiting there);
 * - the caller itself is not "a helper": leaving `helper` out is the own-surface path, which keeps today's checks.
 */
export interface HelperLookup {
  /** An id or a callsign to the ferret it addresses (Ferrets' `resolve`). */
  resolve(
    reference: string,
  ): Promise<
    | { readonly kind: 'ferret'; readonly id: string }
    | { readonly kind: 'ambiguous'; readonly message: string }
    | { readonly kind: 'unknown' }
  >;
  /** One ferret's record; `state: 'stopped'` is a ferret that has ended. `undefined`: it cannot be read. */
  get(ferret: string): Promise<{ readonly state?: string } | undefined>;
  /** Whether `caller` may act on `target`: itself, or a helper of its own lineage. */
  mayTouch(caller: string, target: string): boolean;
}

export type HelperChoice =
  | { readonly ok: true; readonly helper: string }
  | { readonly ok: false; readonly sentence: string };

/** The one sentence that refuses a name that is not a live helper of the caller's. It names no other ferret. */
export const NOT_YOUR_HELPER =
  'You can only ask for a place on behalf of a helper you lead that is still running. Leave `helper` out to ask for your own terminal or page.';

export async function helperOf(lookup: HelperLookup, lead: string, reference: string): Promise<HelperChoice> {
  const refused: HelperChoice = { ok: false, sentence: NOT_YOUR_HELPER };
  try {
    const address = await lookup.resolve(reference);
    if (address.kind !== 'ferret' || address.id === lead) return refused;
    if (!lookup.mayTouch(lead, address.id)) return refused;
    const record = await lookup.get(address.id);
    if (record === undefined || record.state === 'stopped') return refused;
    return { ok: true, helper: address.id };
  } catch {
    // A lineage that cannot be read is no lineage: refused, never allowed.
    return refused;
  }
}
