/**
 * What the one rule says of a ferret, as the plugins that hold no Asks view read it through the Vault's port.
 *
 * It is the SUBSET of Asks' `OwnerReach` the doors use (`allowed`, the sentence, the lead): declared here, not imported, because the Vault's
 * contract may not depend on Asks' (the contract graph has no cycle). Asks' own type is assignable to it.
 */
export type OwnerReachView =
  | { readonly allowed: true }
  | {
      readonly allowed: false;
      /** The one sentence the ferret reads (its lead's `fy send` address filled in). */
      readonly sentence: string;
      /** What `fy send` takes for the nearest ferret above that still runs; absent when none does. */
      readonly lead?: string;
      readonly interactiveAbove?: boolean;
    };

/**
 * WHAT A DOOR TELLS A FERRET THAT WORKS BY ITSELF (docs: autonomous ferrets never reach the owner themselves).
 *
 * A door where the FERRET itself asks the owner (hand a terminal or a page over, ask for a tool, propose a sign-in recipe, change a
 * password) asks Asks' `ownerReach` once per call and, when it is refused, answers with this: the rule's one sentence (which holds the
 * lead's `fy send` command) and, on its own line, the exact words the lead needs, so the ferret can hand its lead the whole question
 * and nothing is lost. The door then raises nothing and pushes nothing.
 *
 * `undefined` (a view with no rule, or a read that failed) is a refusal too: a read that fails is never an allowance.
 * Returns `undefined` when the ferret may go on.
 */
export function ownerReachRefusal(
  reach: OwnerReachView | undefined,
  wording: { readonly lead: string },
): string | undefined {
  if (reach?.allowed === true) return undefined;
  const sentence =
    reach === undefined
      ? "You can't ask the owner just now: who you are cannot be read. Tell your lead instead, or try again shortly."
      : reach.sentence;
  return `${sentence}\nWhat your lead needs to hear: ${wording.lead}`;
}
