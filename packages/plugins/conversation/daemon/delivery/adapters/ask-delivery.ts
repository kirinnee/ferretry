import { type AskDelivery, type AskFile, AskNotTypedError, type AskReceipt } from '@ferretry/core-asks/contract/v2';
import { ATTACHMENT_HAND_OFF_CODE } from '../../../contract/index.ts';
import type { ConversationApi } from '../../../contract/port.ts';

/** The refusals that mean "nothing was typed; try again": a draft is in the way, or the ferret is still starting. */
const NOT_TYPED_CODES: ReadonlySet<string> = new Set(['composer_occupied', 'session_launching']);

/**
 * `ask.delivery:ferret` over Conversation's own send path: the owner's answers reach a ferret as a QUEUED,
 * non-interrupting message, so the queue and the send ledger keep them idempotent under `sendId` (a repeat finds the
 * first message and types nothing). Asks never types; it only calls this.
 *
 * The caller is the owner: an agenda answer is the owner's own words.
 */
/** The refusal a send gives, BEFORE anything is typed, when a file it names cannot be handed to the ferret. */

/** The stored files of a ferret, by manifest only (the reading half owns the store). */
export type AttachmentLookup = (
  ferret: string,
  id: string,
) => Promise<{ readonly id: string; readonly filename: string }>;

/** What a stored file is right now: `ok` (readable, digest checked), `gone` (proven absent or altered), `unknown` (not readable right now: proves nothing). */
export type AttachmentProbe = (ferret: string, id: string) => Promise<'ok' | 'gone' | 'unknown'>;

export function askDeliveryOf(
  api: Pick<ConversationApi, 'send' | 'sendRecord'>,
  lookup?: AttachmentLookup,
  probe?: AttachmentProbe,
): AskDelivery {
  const delivery: AskDelivery = {
    files: async (ferret, ids) => {
      if (lookup === undefined) return [];
      const found = await Promise.all(
        ids.map(async (id): Promise<AskFile | undefined> => {
          try {
            // Held means its original is really there NOW (not just a manifest): a file already known missing is never accepted.
            if (probe !== undefined && (await probe(ferret, id)) !== 'ok') return undefined;
            const one = await lookup(ferret, id);
            return { id: one.id, name: one.filename };
          } catch {
            return undefined;
          }
        }),
      );
      return found.filter((file): file is AskFile => file !== undefined);
    },
    send: async (ferret, message, sendId, files) => {
      const ids = files?.map(file => file.id);
      const sent = await api.send(
        ferret as never,
        { kind: 'owner' },
        {
          message,
          sendId,
          ...(ids === undefined || ids.length === 0 ? {} : { attachmentIds: ids }),
        },
      );
      if (sent.ok) return;
      // A file that is gone by delivery time never holds the answer back: the SAME send id goes again without it, and the words say which
      // file is missing. The refusal came before anything was typed, so nothing was recorded under that id and no second message can exist.
      // It opens ONLY on the typed refusal of the step that turns ids into files (its own code, never its words), and then only on the store's
      // own proof: a file proven gone (absent, malformed manifest, or a digest that no longer holds) is replaced by the sentence. While ANY file
      // could not be proven either way (a passing read error), or none is proven gone, the refusal stands and the effect is retried unchanged:
      // a transient failure must never cost the owner's files.
      if (ids !== undefined && ids.length > 0 && sent.error.code === ATTACHMENT_HAND_OFF_CODE) {
        const proofs = await Promise.all(
          (files ?? []).map(async file => (await probe?.(ferret, file.id)) ?? 'unknown'),
        );
        const missing = (files ?? []).filter((_file, at) => proofs[at] === 'gone');
        if (missing.length === 0 || proofs.includes('unknown')) {
          if (NOT_TYPED_CODES.has(sent.error.code)) throw new AskNotTypedError(sent.error.message);
          throw new Error(sent.error.message);
        }
        const kept = (files ?? []).filter(file => !missing.some(lost => lost.id === file.id)).map(file => file.id);
        const again = await api.send(
          ferret as never,
          { kind: 'owner' },
          {
            message: `${message}\n\n(a file could not be attached: ${missing.map(file => file.name).join(', ')})`,
            sendId,
            ...(kept.length === 0 ? {} : { attachmentIds: kept }),
          },
        );
        if (again.ok) return;
        if (NOT_TYPED_CODES.has(again.error.code)) throw new AskNotTypedError(again.error.message);
        throw new Error(again.error.message);
      }
      if (NOT_TYPED_CODES.has(sent.error.code)) throw new AskNotTypedError(sent.error.message);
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
  return delivery;
}
