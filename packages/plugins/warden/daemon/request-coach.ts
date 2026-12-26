import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import { hasOpenAskOrItem } from './fleet.ts';
import { movedAfterReset } from './lib/moved-after-reset.ts';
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
 * Types the word now or not at all. Mailbox keeps a word it cannot type in one of TWO stores: the queue (a ferret's own, cancelled with
 * `cancelQueued`) and, for a ferret the owner drives, the send ledger as an untyped send it types when the person stops, after their own words
 * (cancelled with `cancelSend`, and ONLY when its answer names a wait reason: a message typed normally is not `delivered` yet either, and would
 * be called not sent although the ferret has it). `withdrawn` only when one of them says it cancelled it. One that cannot be cancelled was typed
 * meanwhile (or its fate is not known), so it counts as sent: never a second one for the turn.
 */
export async function sayNowOrTakeBack(
  say: ((ferret: string, message: string) => Promise<NudgeReceipt>) | undefined,
  conversation: Pick<ConversationApi, 'cancelQueued' | 'cancelSend'>,
  ferret: string,
  message: string,
): Promise<'sent' | 'withdrawn'> {
  if (say === undefined) throw new Error('whether the word was typed could not be confirmed');
  const receipt = await say(ferret, message);
  if (receipt.delivered || receipt.sendId === undefined) return 'sent';
  const queued = await conversation.cancelQueued(ferret as FerretId, receipt.sendId).catch(() => undefined);
  if (queued?.ok === true) return 'withdrawn';
  if (receipt.waitReason === undefined) return 'sent';
  const held = await conversation.cancelSend(ferret as FerretId, receipt.sendId).catch(() => undefined);
  return held?.ok === true ? 'withdrawn' : 'sent';
}

/**
 * Whether the ferret's transcript shows work after `resetMs` (`moved-after-reset.ts`), read as Conversation gives it: the newest
 * events with their `timestamp`. A read that fails or refuses is `unread`: nothing is sent on it.
 */
export async function movedSinceReset(
  conversation: Pick<ConversationApi, 'transcriptEvents'>,
  ferret: string,
  resetMs: number,
): Promise<'moved' | 'cancelled' | 'waiting' | 'quiet' | 'unread'> {
  const tail = await conversation.transcriptEvents(ferret as FerretId, { limit: 60 }).catch(() => undefined);
  return tail?.ok === true ? movedAfterReset(tail.value.events, resetMs) : 'unread';
}

/** The coach's ports over the Warden's host: Asks for the open Requests, Conversation for the words, the nudge for the word. */
export function ferretRequestCoachPorts(
  host: {
    readonly offlineNow?: RequestCoachPorts['offlineNow'];
    readonly agendaOn?: RequestCoachPorts['agendaOn'];
    readonly asks: AsksApiV2;
    readonly conversation: Pick<ConversationApi, 'transcriptEvents'>;
    readonly fleet: RequestCoachPorts['fleet'];
    readonly allowed: RequestCoachPorts['allowed'];
    readonly ownerHold: RequestCoachPorts['ownerHold'];
    readonly nudge: RequestCoachPorts['nudge'];
  },
  rest: Pick<RequestCoachPorts, 'memory' | 'record' | 'nowMs'>,
): RequestCoachPorts {
  return {
    ...(host.offlineNow === undefined ? {} : { offlineNow: host.offlineNow }),
    ...(host.agendaOn === undefined ? {} : { agendaOn: host.agendaOn }),
    allowed: host.allowed,
    fleet: host.fleet,
    hasOpenRequest: async sessionId => await hasOpenAskOrItem(host.asks, sessionId as FerretId),
    lastWords: async sessionId => await ferretLastWords(host.conversation, sessionId as FerretId),
    ownerHold: host.ownerHold,
    nudge: host.nudge,
    ...rest,
  };
}
