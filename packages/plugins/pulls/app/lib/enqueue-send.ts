import { useAppHook } from '@ferretry/app';
import {
  CONVERSATION_ENQUEUE_SEND_HOOK,
  CONVERSATION_PROVIDED_APP_HOOKS,
  type ConversationEnqueueSend,
} from '@ferretry/plugin-conversation/contract';

/**
 * Conversation's door to a ferret's message box on the machine this page is drawn for (`conversation.enqueue-send`), or
 * `undefined` while it is not offered (Conversation off, paused, or not allowed there): then a selection offers no
 * "Send to ferret". The value is checked against the hook's own narrowing, so a provider with another shape is no provider.
 * Pulls owns no delivery of its own: Conversation keeps the message on this device and sends it exactly once.
 */
export function useEnqueueSend(daemon: string): ConversationEnqueueSend['enqueueSend'] | undefined {
  const provided = useAppHook(daemon, CONVERSATION_ENQUEUE_SEND_HOOK, 'conversation');
  return CONVERSATION_PROVIDED_APP_HOOKS[CONVERSATION_ENQUEUE_SEND_HOOK](provided) ? provided.enqueueSend : undefined;
}
