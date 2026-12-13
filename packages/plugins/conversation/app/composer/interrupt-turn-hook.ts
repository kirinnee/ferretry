/**
 * Conversation's side of `conversation.interrupt-turn` (declared in `contract/app-hooks.ts`): stop a ferret's turn now, with no
 * message to send. It is the route the actions menu's "Interrupt turn" calls (`slots/interrupt-row-panel.tsx`), over this
 * half's own client, so the daemon's `fleet.use` grant and its audit record decide it exactly as they do there. One request id
 * per call: the daemon takes a repeat of one id as the same stop.
 */
import type { PluginClient } from '@ferretry/kernel/manifest';
import type { ConversationInterruptTurn } from '../../contract/app-hooks.ts';

const sentenceOf = (cause: unknown): string =>
  cause instanceof Error && cause.message !== '' ? cause.message : 'The machine would not stop that turn.';

export function interruptTurnFor(client: PluginClient): ConversationInterruptTurn {
  return {
    interruptTurn: async (ferretId, cause) => {
      try {
        await client.call('POST /v1/ferrets/:ferretId/interrupt', {
          params: { ferretId },
          body: cause === undefined ? {} : { cause },
          headers: { 'x-fy-request-id': crypto.randomUUID() },
        });
        return { interrupted: true };
      } catch (error) {
        return { refused: sentenceOf(error) };
      }
    },
  };
}
