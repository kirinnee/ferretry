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
      /** The id of that same ferret: what `tell` takes (`lead` is the call name, for the sentence and `fy send` only). */
      readonly leadId?: string;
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
export async function ownerReachRefusal(
  reach: OwnerReachView | undefined,
  wording: { readonly lead: string },
  passToOwner?: (question: string) => Promise<unknown>,
): Promise<string | undefined> {
  if (reach?.allowed === true) return undefined;
  if (reach === undefined) return `${UNREADABLE}\nWhat your lead needs to hear: ${wording.lead}`;
  if (reach.lead !== undefined) return `${reach.sentence}\nWhat your lead needs to hear: ${wording.lead}`;
  // NOBODY LIVE ABOVE: the question is not lost. Ferretry puts it on the owner's list as its own ONE item (a question in words; a
  // value, a code or a phone approval never goes this way), and the ferret reads that it was passed on, not a lead it does not have.
  if (passToOwner === undefined) return reach.sentence;
  try {
    await passToOwner(wording.lead);
    return PASSED_ON;
  } catch (error) {
    // Asks' own refusal is worded for the ferret ("your earlier question is still waiting ... wait for the answer"): it is told as it is.
    // Anything else says the sentence alone: nothing about why is guessed.
    return error instanceof Error && error.name === 'AskRefusedError'
      ? `${reach.sentence} ${error.message}`
      : reach.sentence;
  }
}

/** What a ferret with nobody above it reads once Ferretry has put its question on the owner's list. */
export const PASSED_ON =
  "You work by yourself, so you do not ask the owner yourself, and no ferret above you can pass it on. Ferretry has put your question on the owner's list as one item that names you. You need do nothing more about it, and do not ask again: if the owner answers, it arrives here as a message.";

const UNREADABLE =
  "You can't ask the owner just now: who you are cannot be read. Tell your lead instead, or try again shortly.";
