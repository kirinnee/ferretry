/**
 * Conversation's side of `conversation.enqueue-send` (declared in `contract/app-hooks.ts`, which states what an implementation
 * must do): put a message in this device's durable outbox under the caller's own send id.
 *
 * NOT BUILT YET. Voice V-5 replaces this body with a call into the outbox writer of `instant-send.ts`; until then every call
 * is refused, so nothing is queued and a caller can say so.
 */
import type { ConversationEnqueueSend } from '../../contract/app-hooks.ts';

const NOT_BUILT = 'not built';

/** The hook for one daemon. */
export function enqueueSendFor(_daemon: string): ConversationEnqueueSend {
  return { enqueueSend: async () => ({ refused: NOT_BUILT }) };
}
