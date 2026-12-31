import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import { err } from '@ferretry/std';

/**
 * Refuses what the real Mailbox refuses of a passive lead notice (`core/mailbox/daemon/lib/passive-lead.ts`): one for a ferret that does not
 * work alone. The fake takes every send, so without this a Warden that used the wrong road to such a lead would look right.
 */
export function likeMailbox(conversation: ConversationApi, ferrets: Pick<FerretsApi, 'get'>): void {
  const send = conversation.send.bind(conversation);
  (conversation as { send: ConversationApi['send'] }).send = async (ferret, caller, request) =>
    caller.kind === 'warden' && caller.delivery === 'live-lead' && (await ferrets.get(ferret))?.mode !== 'auto'
      ? err({ code: 'send_refused', message: 'a lead notice requires a live autonomous ferret; nothing was typed' })
      : await send(ferret, caller, request);
}
