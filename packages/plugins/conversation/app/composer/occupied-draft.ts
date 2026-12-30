/**
 * A send refused because the agent's composer already holds the PERSON's own unsent text.
 *
 * The daemon finishes a pointer it typed itself, so what is left is text only the person can decide
 * about. It is read as a fact with the draft attached, so the composer can offer "Send it" and "Clear it"
 * for exactly that text.
 */

import { type ComposerResult, composerOccupiedDraft } from '@ferretry/core-mailbox/contract';
import { DaemonCallError } from './seam.ts';

/** What pressing Enter on, or erasing, the person's own draft in the agent's composer came to. */
export type ComposerDraftOutcome = ComposerResult['outcome'];

/** The person's draft a refused send carries, or `undefined` for any other failure. */
export const occupiedDraftOf = (cause: unknown): string | undefined =>
  cause instanceof DaemonCallError && cause.status === 409 ? composerOccupiedDraft(cause.body) : undefined;

/** Enough of the draft to recognise, on one line. */
const QUOTE_CHARS = 80;

/** The draft as the notice quotes it: one line, clipped. */
export const draftQuote = (draft: string): string => {
  const line = draft.replace(/\s+/gu, ' ').trim();
  return line.length > QUOTE_CHARS ? `${line.slice(0, QUOTE_CHARS)}…` : line;
};

/**
 * Whether acting on the draft left the composer free for the person's own message to go.
 *
 * `changed` and `absent` count: nothing was pressed, and the retried send meets the composer as it now
 * is — refused again with the new text if there still is some, so a change in the terminal is never
 * overwritten from here.
 */
export const draftResolved = (outcome: ComposerDraftOutcome): boolean =>
  outcome === 'submitted' || outcome === 'cleared' || outcome === 'absent' || outcome === 'changed';

/** What the notice says when the key did not take. */
export const draftStuckLine = (outcome: ComposerDraftOutcome): string =>
  outcome === 'holding'
    ? 'The ferret didn’t take that Enter. Try again, or open the terminal.'
    : 'That text didn’t clear. Try again, or open the terminal.';
