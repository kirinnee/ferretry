import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import type { SendMessage } from './send-now.ts';

/**
 * HOW A VOICE TURN REACHES THE FERRET: Conversation's send, as the owner's own message. A turn the daemon's judge decided is the
 * caller's WORK STOP (`options.now`: a vouched bare stop, "Wait", the stop-and-wait note) is sent as a SEND-NOW: the mailbox ends the
 * ferret's active turn first, at once, instead of letting the message wait in the harness queue for the next turn boundary.
 */
export function conversationSend(conversation: Pick<ConversationApi, 'send'>): SendMessage {
  return async (ferretId, message, sendId, options) => {
    const sent = await conversation.send(
      ferretId as Parameters<typeof conversation.send>[0],
      { kind: 'owner' },
      { message, sendId, ...(options?.now === true ? { now: true } : {}) },
    );
    if (!sent.ok) return { ok: false, code: 'send_refused' };
    // Kept, and typed by itself later; but nobody may ever deal with that text, so the person is told.
    return sent.value.waitReason === 'draft' ? { ok: true, behindBox: true } : { ok: true };
  };
}
