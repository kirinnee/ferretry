import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import { hasOpenQuestion } from './fleet.ts';
import type { CoachLastWords, RequestCoachPorts } from './lib/index.ts';

/** How many events of the transcript's tail the coach reads: the last words are in the newest few. */
const TAIL_EVENTS = 40;

/**
 * The ferret's last words from the transcript's structured tail: the newest event that is something the ferret or the
 * owner SAID or DID (a message, a tool call or its result), and its text when that is a message of the ferret's own.
 * Anything newer than the ferret's message (an owner message, the Warden's own word, a tool call) means the question was
 * not the last thing, so there are no last words to coach on. `undefined` when the tail cannot be read or is empty.
 */
export async function ferretLastWords(
  conversation: Pick<ConversationApi, 'transcriptEvents'>,
  ferret: FerretId,
): Promise<CoachLastWords | undefined> {
  const tail = await conversation.transcriptEvents(ferret, { limit: TAIL_EVENTS }).catch(() => undefined);
  if (tail?.ok !== true || tail.value.events.length === 0) return undefined;
  const newest = tail.value.events.findLast(
    event => event.kind === 'message' || event.kind === 'tool-call' || event.kind === 'tool-result',
  );
  if (newest === undefined) return undefined;
  if (newest.kind !== 'message' || newest.role !== 'assistant' || newest.inputSource === 'harness')
    return { text: undefined };
  return { text: newest.text };
}

/** The coach's ports over the Warden's host: Asks for the open Requests, Conversation for the words, the nudge for the word. */
export function ferretRequestCoachPorts(
  host: {
    readonly asks: AsksApiV2;
    readonly conversation: Pick<ConversationApi, 'transcriptEvents'>;
    readonly fleet: RequestCoachPorts['fleet'];
    readonly allowed: RequestCoachPorts['allowed'];
    readonly ownerHold: RequestCoachPorts['ownerHold'];
    readonly nudge: RequestCoachPorts['nudge'];
    readonly live: RequestCoachPorts['live'];
  },
  rest: Pick<RequestCoachPorts, 'memory' | 'record' | 'nowMs'>,
): RequestCoachPorts {
  return {
    allowed: host.allowed,
    fleet: host.fleet,
    hasOpenRequest: async sessionId => await hasOpenQuestion(host.asks, sessionId as FerretId),
    lastWords: async sessionId => await ferretLastWords(host.conversation, sessionId as FerretId),
    ownerHold: host.ownerHold,
    nudge: host.nudge,
    live: host.live,
    ...rest,
  };
}
