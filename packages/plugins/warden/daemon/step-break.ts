import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import { betweenSteps, cutCallWords, type StepEvent } from './lib/step-break.ts';
import { readSends } from './stuck-ports.ts';

/** How many of the newest events are read: the calls of one message and their answers are among them. */
const TAIL_EVENTS = 60;

/** The newest events of the ferret's transcript, or `undefined` when they cannot be read whole. */
async function newestEvents(
  conversation: Pick<ConversationApi, 'transcriptEvents'>,
  id: FerretId,
): Promise<readonly StepEvent[] | undefined> {
  const tail = await conversation.transcriptEvents(id, { limit: TAIL_EVENTS, strict: true }).catch(() => undefined);
  return tail?.ok === true ? tail.value.events : undefined;
}

/** Read once the ferret's old pane is gone: what to tell it of a call that began after the last look. */
export async function cutByTheMove(
  conversation: Pick<ConversationApi, 'transcriptEvents'>,
  ferret: string,
  mask: (text: string) => Promise<string>,
): Promise<string | undefined> {
  return await cutCallWords(await newestEvents(conversation, ferret as FerretId), mask);
}

/**
 * Whether the ferret stands between two steps now, and no message to it is only in its pane: being typed, typed and not sent, or held by the
 * harness itself until the next step (`queued`). Such a message would go with the pane; once the ferret has taken it in, its next break
 * counts. One that waits in Ferretry's own queue is in no pane and stays. Whatever cannot be read is no break.
 */
export async function ferretAtBreak(
  conversation: Pick<ConversationApi, 'transcriptEvents' | 'sends'>,
  ferret: string,
): Promise<boolean> {
  const id = ferret as FerretId;
  if (!betweenSteps((await newestEvents(conversation, id)) ?? [])) return false;
  const sends = await readSends(conversation as ConversationApi, id, true).catch(() => undefined);
  return (
    sends?.every(send => send.fate !== 'accepted' && send.fate !== 'queued' && send.typedNotSent !== true) === true
  );
}
