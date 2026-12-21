/**
 * WHO MAY READ WHICH FERRET'S NUMBERS: the one rule Usage's per-ferret reads share (the Context view, and every list that
 * asks Usage for a session's spend, such as the Pack table).
 *
 * The owner and a person (no calling ferret) read any ferret's; a FERRET reads its own lineage only: itself and its helpers,
 * the same `mayTouch` rule Ferrets applies to every per-ferret read. The caller is the standing Gate admitted, never a header
 * or a query value.
 */
export type MayTouch = (caller: string, ferret: string) => boolean;

/** The predicate "may this caller read that ferret's numbers", for one caller (`undefined`: the owner or a person). */
export const ferretReach =
  (caller: string | undefined, mayTouch: MayTouch): ((ferret: string) => boolean) =>
  ferret =>
    caller === undefined || mayTouch(caller, ferret);
