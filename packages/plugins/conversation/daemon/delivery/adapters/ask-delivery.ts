import { type AskDelivery, type AskFile, AskNotTypedError, type AskReceipt } from '@ferretry/core-asks/contract/v2';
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
const FILE_REFUSED = 'an attached file could not be handed to the agent';

/** The stored files of a ferret, by manifest only (the reading half owns the store). */
export type AttachmentLookup = (
  ferret: string,
  id: string,
) => Promise<{ readonly id: string; readonly filename: string }>;

/** Whether a stored file can really be read back now (its digest checked), as a send will need it: false = gone or broken. */
export type AttachmentReadable = (ferret: string, id: string) => Promise<boolean>;

export function askDeliveryOf(
  api: Pick<ConversationApi, 'send' | 'sendRecord'>,
  lookup?: AttachmentLookup,
  readable?: AttachmentReadable,
): AskDelivery {
  const delivery: AskDelivery = {
    files: async (ferret, ids) => {
      if (lookup === undefined) return [];
      const found = await Promise.all(
        ids.map(async (id): Promise<AskFile | undefined> => {
          try {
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
      if (ids !== undefined && ids.length > 0 && sent.error.message.includes(FILE_REFUSED)) {
        // Which files are gone: the ones the store no longer finds (if it names none, the refusal had another reason and every file is left out).
        // Only a file that is really gone or broken is replaced by the sentence; any that reads fine goes again, unchanged.
        const reads = await Promise.all((files ?? []).map(async file => (await readable?.(ferret, file.id)) === true));
        const gone = (files ?? []).filter((_file, at) => !reads[at]);
        const missing = gone.length === 0 ? (files ?? []) : gone;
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
