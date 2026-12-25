import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';

/** How many events of the transcript's tail are read: the cut is in the newest few. */
const TAIL_EVENTS = 40;

/**
 * Whether a ferret's transcript still ENDS where its usage limit cut it: the newest thing said or done is the agent's own
 * message or the harness's (the limit's own line), never a message a person or Ferretry typed after it, a tool call or its
 * result. A person who wrote since the cut — or anyone who started a turn — is the newest event, so this answers `false`.
 * `undefined` when the tail cannot be read or is empty: nothing is typed on an unread transcript.
 */
export async function transcriptQuietSinceCut(
  conversation: Pick<ConversationApi, 'transcriptEvents'>,
  ferret: FerretId,
): Promise<boolean | undefined> {
  const tail = await conversation.transcriptEvents(ferret, { limit: TAIL_EVENTS }).catch(() => undefined);
  if (tail?.ok !== true || tail.value.events.length === 0) return undefined;
  const newest = tail.value.events.findLast(
    event => event.kind === 'message' || event.kind === 'tool-call' || event.kind === 'tool-result',
  );
  if (newest === undefined) return undefined;
  return newest.kind === 'message' && (newest.role === 'assistant' || newest.inputSource === 'harness');
}
