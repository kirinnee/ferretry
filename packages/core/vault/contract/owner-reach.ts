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
      /** Present (`true`) when the ferret itself could not be read: nobody knows whether it works by itself, so a door raises nothing for it. */
      readonly unreadable?: true;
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
  // A ferret nobody could read: refused with the sentence, and nothing is raised for it.
  if (reach.unreadable === true) return reach.sentence;
  if (reach.lead !== undefined) return `${reach.sentence}\nWhat your lead needs to hear: ${wording.lead}`;
  // NOBODY LIVE ABOVE: the question is not lost. Ferretry puts it on the owner's agenda as its own ONE item (a question in words; a
  // value, a code or a phone approval never goes this way). The rule's sentence says so ("Ferretry has put your question on the owner's
  // agenda"), and it is TRUE only because this call was made: with no way to make it, or when it fails, the ferret is told that instead.
  if (passToOwner === undefined) return COULD_NOT_PASS_ON;
  try {
    await passToOwner(wording.lead);
    return reach.sentence;
  } catch (error) {
    // Asks' own refusal is worded for the ferret ("your earlier question is still waiting ... wait for the answer"): it is told as it is.
    // Anything else says only that it could not be done: nothing about why is guessed.
    return error instanceof Error && error.name === 'AskRefusedError' ? error.message : COULD_NOT_PASS_ON;
  }
}

/** What a ferret with nobody above it reads when its question could not be put on the owner's agenda. */
export const COULD_NOT_PASS_ON =
  "You work by yourself, so you do not ask the owner, and Ferretry could not put your question on the owner's agenda just now. Nothing was sent: try again shortly.";

const UNREADABLE =
  "You can't ask the owner just now: who you are cannot be read. Tell your lead instead, or try again shortly.";
