/**
 * Conversation's side of `conversation.enqueue-send` (declared in `contract/app-hooks.ts`, which states what an implementation
 * must do): put a message in this device's durable outbox under the caller's own send id.
 *
 * ONE WRITER. This is a second door to the outbox writer `instant-send.ts` already is (`startSend`), not a second outbox path:
 * a message queued here is saved on this device, retried, shown ("Saved on this device") and cleared exactly as a typed one is.
 * The caller's `sendId` becomes the entry's id, which is the machine's idempotency key, so queueing the same id twice (a
 * reload that asks again, a retry) is one entry, and a machine that already has the message drops the repeat.
 *
 * A send the machine refuses (no `fleet.use`, a ferret that does not exist) is refused here as a typed send is: nothing
 * stays queued and the sentence comes back. A message that could only wait in this tab's memory is refused too, so the caller
 * keeps its words rather than trusting a copy that dies with the tab.
 */
import type { ConversationEnqueueSend, EnqueueSendResult } from '../../contract/app-hooks.ts';
import { startSend } from './instant-send.ts';
import type { SendOutbox } from './send-outbox.ts';
import { documentOutbox } from './send-outbox-wiring.ts';

/** The route refuses an id longer than this. */
const SEND_ID_MAX = 128;

const sentenceOf = (cause: unknown): string =>
  cause instanceof Error && cause.message !== '' ? cause.message : 'The machine refused that message.';

/** The hook for one daemon. `outbox` is the document's own for `daemon` unless a test hands one in. */
export function enqueueSendFor(
  daemon: string,
  outbox: SendOutbox = documentOutbox(daemon).outbox,
): ConversationEnqueueSend {
  return {
    enqueueSend: async (ferretId, text, sendId): Promise<EnqueueSendResult> => {
      if (text.trim() === '') return { refused: 'There is nothing to send.' };
      if (sendId === '' || sendId.length > SEND_ID_MAX)
        return { refused: 'That send id is not one the machine accepts.' };
      const started = startSend(
        { outbox, api: undefined, daemonId: daemon, ferretId },
        { id: sendId, message: text, attachmentIds: [], files: [], interrupt: false, references: [], clear: undefined },
      );
      const end = await started.end;
      return end.ok ? { queued: true } : { refused: sentenceOf(end.cause) };
    },
  };
}
