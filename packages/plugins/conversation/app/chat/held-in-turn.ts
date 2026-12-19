/**
 * THE TURN A HELD SEND WAS HELD IN (`docs/reply-streaming.md`).
 *
 * A spoken send the harness holds is taken up at a turn boundary, so only a draft of a LATER turn proves it. "Later"
 * is decided against the turn the send was held in — remembered once, when the chat first saw the send pending — and
 * never against the last draft the chat happens to remember, which is stale in a turn that opens with a tool and
 * after a reload. When the chat cannot tell which turn it was held in, the answer is `null` (unknown) and no draft
 * takes the send up: it trails until delivery evidence or the owner's echo.
 */
import type { DraftMemory } from './reply-draft.ts';
import type { TranscriptEntry } from './transcript-entries.ts';

/** Per held send: the turn it was held in, or `null` when that is not known. A send the chat never saw is absent. */
export type HeldInTurn = ReadonlyMap<string, string | null>;

/**
 * The turn of the newest remembered draft, but only while it is still the CURRENT turn: no turn-opening row (the
 * person's message) has arrived that the chat had not seen when that draft began, or ended. `undefined` means unknown:
 * nothing remembered (a reload, a turn with no text yet), a draft that names no turn, or a turn that has moved on.
 */
export const currentDraftTurn = (entries: readonly TranscriptEntry[], drafts: DraftMemory): string | undefined => {
  const newest = [...drafts.values()].at(-1);
  if (newest?.turn === undefined) return undefined;
  const seen = newest.rowsAtEnd ?? newest.before;
  return entries.some(entry => entry.kind === 'user' && !seen.has(entry.id)) ? undefined : newest.turn;
};
