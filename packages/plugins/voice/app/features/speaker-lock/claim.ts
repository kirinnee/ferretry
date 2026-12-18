/**
 * "THAT WAS ME" (page side): the greyed bubble of a turn the speaker lock did not send gets ONE button, and a tap names that turn
 * to the machine, which sends its words and teaches the voiceprint. The bubble is drawn where the chat is and the stream is held
 * by the voice-mode runner, so the speaker-lock panel (which is handed the stream) registers the way to send here, per ferret,
 * and the bubble asks for it. Nothing is stored: no words, no turn numbers beyond the call.
 */

/** The words under the button, and the note when the machine no longer has the turn. Plain and short. */
export const CLAIM_LABEL = 'That was me';
export const CLAIM_EXPIRED_SENTENCE = 'Too late to send that one. Please say it again.';
export const CLAIM_FAILED_SENTENCE = "Couldn't send that one. Please say it again.";

const senders = new Map<string, (turn: number) => void>();

/** The panel hands in how to send a claim for this ferret's open stream (`null` when it closes). Returns how to take it out again. */
export function attachClaimSender(ferretId: string, send: ((turn: number) => void) | null): () => void {
  if (send === null) senders.delete(ferretId);
  else senders.set(ferretId, send);
  return () => {
    if (senders.get(ferretId) === send) senders.delete(ferretId);
  };
}

/** Sends the claim for `turn` on this ferret's stream; nothing happens when there is none open. */
export function sendClaim(ferretId: string, turn: number): void {
  senders.get(ferretId)?.(turn);
}
