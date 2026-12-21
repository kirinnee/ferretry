import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import { findAll } from './ask-reads.ts';
import { hasOpenQuestion } from './fleet.ts';
import { isNewsOnlyRequest } from './lib/request-coaching.ts';
import type { CoachLastWords, NudgeReceipt, RequestCoachPorts } from './lib/index.ts';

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

/**
 * Types the word now or not at all: a word Mailbox had to queue is cancelled while it still waits there. One that cannot be cancelled was
 * typed meanwhile (or its fate is not known), so it counts as sent: never a second one for the turn.
 */
export async function sayNowOrTakeBack(
  say: ((ferret: string, message: string) => Promise<NudgeReceipt>) | undefined,
  conversation: Pick<ConversationApi, 'cancelQueued'>,
  ferret: string,
  message: string,
): Promise<'sent' | 'withdrawn'> {
  if (say === undefined) throw new Error('whether the word was typed could not be confirmed');
  const receipt = await say(ferret, message);
  if (receipt.delivered || receipt.sendId === undefined) return 'sent';
  const cancelled = await conversation.cancelQueued(ferret as FerretId, receipt.sendId).catch(() => undefined);
  return cancelled?.ok === true ? 'withdrawn' : 'sent';
}

/**
 * The id of the ferret's own open Request that is only news, or `undefined`. Only an ask of the ferret's own is looked at, and only when
 * there is exactly one candidate: two news-looking asks are not told apart, so the ferret is left alone. Throws when Asks cannot be read.
 */
export async function ferretNewsOnlyRequest(asks: AsksApiV2, ferret: FerretId): Promise<string | undefined> {
  const open = await findAll(asks, { in: `ferret:${ferret}`, state: ['open'], type: ['yesno', 'review', 'reply'] });
  const news = open.filter(ask => ask.raisedBy === 'agent' && ask.from === ferret && isNewsOnlyRequest(ask));
  return news.length === 1 ? news[0]?.id : undefined;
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
  },
  rest: Pick<RequestCoachPorts, 'memory' | 'kindMemory' | 'record' | 'nowMs'>,
): RequestCoachPorts {
  return {
    allowed: host.allowed,
    fleet: host.fleet,
    hasOpenRequest: async sessionId => await hasOpenQuestion(host.asks, sessionId as FerretId),
    newsOnlyRequest: async sessionId => await ferretNewsOnlyRequest(host.asks, sessionId as FerretId),
    lastWords: async sessionId => await ferretLastWords(host.conversation, sessionId as FerretId),
    ownerHold: host.ownerHold,
    nudge: host.nudge,
    ...rest,
  };
}
