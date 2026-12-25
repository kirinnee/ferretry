import { type AskDelivery, AskFerretGoneError, AskNotTypedError, type AskReceipt } from '@ferretry/core-asks/contract/v2';
import type { ConversationApi } from '../../../contract/port.ts';

/** The refusals that mean "nothing was typed; try again": a draft is in the way, or the ferret is still starting. */
const NOT_TYPED_CODES: ReadonlySet<string> = new Set(['composer_occupied', 'session_launching']);

/** The send path's answer for a ferret it has no record of (`send-refusals.ts`: `not_found`). */
const GONE_CODE = 'not_found';

/**
 * `ask.delivery:ferret` over Conversation's own send path: the owner's answers reach a ferret as a QUEUED,
 * non-interrupting message, so the queue and the send ledger keep them idempotent under `sendId` (a repeat finds the
 * first message and types nothing). Asks never types; it only calls this.
 *
 * The caller is the owner: an agenda answer is the owner's own words.
 */
export function askDeliveryOf(
  api: Pick<ConversationApi, 'send' | 'sendRecord'>,
  /** Ferrets' `rosterComplete`: whether its roster is the WHOLE one. Without it, or while it says no, no ferret is ever called gone. */
  rosterComplete?: () => Promise<boolean>,
): AskDelivery {
  return {
    send: async (ferret, message, sendId) => {
      const sent = await api.send(ferret as never, { kind: 'owner' }, { message, sendId });
      if (sent.ok) return;
      if (NOT_TYPED_CODES.has(sent.error.code)) throw new AskNotTypedError(sent.error.message);
      // `not_found` alone proves nothing: a ferret whose record is damaged is missing from the roster while it LIVES, and the answer of the
      // owner would be thrown away. Only a roster that is the WHOLE one makes it "gone for good"; otherwise it is retried like any refusal.
      if (sent.error.code === GONE_CODE && (await rosterComplete?.().catch(() => false)) === true)
        throw new AskFerretGoneError(sent.error.message);
      throw new Error(sent.error.message);
    },
    // The queue owns ordering (a message waits in it until the composer can take it), so the composer is never the
    // reason to hold an answer back.
    composer: async () => 'empty',
    receipt: async (ferret, sendId): Promise<AskReceipt> => {
      const record = await api.sendRecord(ferret as never, sendId);
      if (record === undefined) return { state: 'pending' };
      switch (record.fate) {
        case 'delivered':
          return { state: 'delivered' };
        case 'accepted':
        case 'queued':
          return { state: 'pending' };
        case 'unaccounted':
          return { state: 'failed', reason: record.unaccountedReason ?? 'unaccounted' };
        default:
          return { state: 'failed', reason: record.fate };
      }
    },
  };
}
