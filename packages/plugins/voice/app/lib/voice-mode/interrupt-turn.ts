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

/**
 * The stop of the ferret's work that speech-wins asked for, and what the panel says about it. Its answer, not the cut of our
 * own sound, says "Stopped": a refused stop (a question form is open, so the machine withheld the key) leaves the ferret's
 * turn as it was, and the panel keeps saying it works instead of telling the person it stopped.
 */
export interface WorkStop {
  /** The stop just asked for (`undefined`: no work stop was offered). Read by the next {@link cut}. */
  readonly asked: (stop: Promise<InterruptTurnResult> | undefined) => void;
  /** Our own speech was cut: with no work stop asked, say stopped now; otherwise only once that stop is answered as done. */
  readonly cut: () => void;
}

export function createWorkStop(onStopped: (stopped: true) => void, disposed: () => boolean): WorkStop {
  let pending: Promise<InterruptTurnResult> | undefined;
  return {
    asked: stop => {
      pending = stop;
    },
    cut: () => {
      const stop = pending;
      pending = undefined;
      if (stop === undefined) return onStopped(true);
      void stop.then(
        result => {
          if (!disposed() && 'interrupted' in result) onStopped(true);
        },
        () => undefined,
      );
    },
  };
}

/**
 * Runs `then` once the machine ANSWERED that it stopped the ferret's turn, and never otherwise: no stop offered (`undefined`), a refusal, a
 * failed or thrown request all leave it unrun. It is how the page tells the daemon "I interrupted" (an `interrupted` frame): sent before
 * the answer, or when the request did nothing, the daemon would send the same turn's vouched stop plain and the owner's stop would be lost.
 * Returns the same request, so the panel's "Stopped" still reads its answer.
 */
export function afterStopped(
  stop: Promise<InterruptTurnResult> | undefined,
  then: () => void,
): Promise<InterruptTurnResult> | undefined {
  void stop?.then(
    result => {
      if ('interrupted' in result) then();
    },
    () => undefined,
  );
  return stop;
}
