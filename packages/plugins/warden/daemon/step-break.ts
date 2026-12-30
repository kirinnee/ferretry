import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import { betweenSteps, type StepEvent } from './lib/step-break.ts';
import { readSends } from './stuck-ports.ts';

/** How many of the newest events are read: the calls of one message and their answers are among them. */
const TAIL_EVENTS = 60;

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
  const tail = await conversation.transcriptEvents(id, { limit: TAIL_EVENTS, strict: true }).catch(() => undefined);
  if (tail?.ok !== true || !betweenSteps(tail.value.events as readonly StepEvent[])) return false;
  const sends = await readSends(conversation as ConversationApi, id, true).catch(() => undefined);
  return (
    sends?.every(send => send.fate !== 'accepted' && send.fate !== 'queued' && send.typedNotSent !== true) === true
  );
}
