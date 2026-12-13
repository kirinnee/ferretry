import {
  CONVERSATION_INTERRUPT_TURN_HOOK,
  CONVERSATION_PROVIDED_APP_HOOKS,
  type InterruptTurnResult,
} from '@ferretry/plugin-conversation/contract';
import { useAppHook, useViewPlace } from '@ferretry/app';

/** Conversation's `interrupt-turn`: stop the ferret's turn now, with no message (`speech-wins`: voice mode's rule stopped it). */
export type InterruptTurn = (ferretId: string, cause?: 'speech-wins') => Promise<InterruptTurnResult>;

/**
 * The stop of the machine this view is drawn for, from Conversation's app hook (`undefined` while it is not offered, so voice
 * mode simply does not interrupt work). The value is checked against the hook's own narrowing, so a provider with another
 * shape is no provider.
 */
export function useInterruptTurn(): InterruptTurn | undefined {
  const provided = useAppHook(useViewPlace()?.daemon, CONVERSATION_INTERRUPT_TURN_HOOK, 'conversation');
  if (!CONVERSATION_PROVIDED_APP_HOOKS[CONVERSATION_INTERRUPT_TURN_HOOK](provided)) return undefined;
  return provided.interruptTurn;
}
