import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import { isTerminalStatus, type WardenFleetSession } from './lib/index.ts';
import type { SayHint } from './dialog-clear.ts';

/**
 * The hint after a decline, said through Conversation's verified send as the Warden, and ONLY to a ferret that is alive.
 *
 * A message to a stopped or ended ferret is an ordinary message that may START it again (the sender here is the Warden, not the lead
 * teller's live-only way), and the late hint goes out when "no question stands any more", which is also true when a person has just
 * stopped the ferret. So the ferret's state is read first, and a ferret that is not plainly running, or whose state cannot be read, is
 * told nothing: a hint is never worth starting a ferret for.
 */
export function hintSay(
  conversation: Pick<ConversationApi, 'send'>,
  fleet: () => Promise<readonly WardenFleetSession[]>,
): SayHint {
  return async (sessionId, text, sendId) => {
    const session = (await fleet()).find(each => each.config.id === sessionId);
    if (session === undefined || isTerminalStatus(session.state.status)) return;
    return await conversation.send(
      sessionId as FerretId,
      { kind: 'warden' },
      { message: text, label: 'action', sendId },
    );
  };
}
