import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import { ok } from '@ferretry/std';

/**
 * A FERRET THAT IS STILL BUSY, behind Conversation's real `send` contract (the Mailbox's: a busy pane takes a plain send into the
 * harness queue, where it waits for the NEXT TURN BOUNDARY, while a send-now (`now: true`) ends the active turn first, then types).
 * `active` is the ferret's turn; it ends only when a send-now interrupts it (or `finish()`), never because words were sent.
 */
export function busyFerret() {
  const state = { active: false, interrupts: 0, queued: [] as string[], delivered: [] as string[] };
  const conversation: Pick<ConversationApi, 'send'> = {
    send: async (_ferret, _caller, request) => {
      if (state.active && request.now !== true) state.queued.push(request.message);
      else {
        if (state.active) {
          state.active = false;
          state.interrupts += 1;
        }
        state.delivered.push(request.message);
      }
      return ok({ ferret: _ferret, disposition: state.active ? 'queued' : 'sent' } as never);
    },
  };
  return {
    conversation,
    state,
    /** The PAGE's own interrupt of the ferret's work (`interruptWork`): ends the active turn, once, like a send-now does. */
    interrupt: (): void => {
      if (state.active) {
        state.active = false;
        state.interrupts += 1;
      }
    },
    /** The ferret starts a turn of work. */
    work: (): void => {
      state.active = true;
    },
  };
}
