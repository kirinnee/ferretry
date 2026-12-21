import type { FerretId, FerretsApi } from '@ferretry/core-ferrets/contract';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import { findAll, hasAnyChild, QUESTION_TYPES } from './ask-reads.ts';
import { hasOpenQuestion } from './fleet.ts';
import { isNewsOnlyRequest, isNewsTitle } from './lib/request-coaching.ts';
import type { CoachLastWords, NewsAsk, NudgeReceipt, RequestCoachPorts } from './lib/index.ts';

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
 * The ferret's own open Request that is VERIFIED to be only news, or `undefined`. Only an ask of the ferret's own is looked at, only rows not in
 * `skip` (asks already told), and only when exactly ONE of them is news: two news-looking asks are not told apart, so the ferret is left alone.
 * A row is a cheap first filter (kind and a closed news title); the FULL ask (`asks.show`: title, reason, recommendation, how to resolve, context,
 * options, and whether it has ANY tab or message) is judged by the closed allowlist of `isNewsOnlyRequest`, and one that cannot be read is not news. Throws when the ferret's asks cannot be listed.
 */
export async function ferretNewsOnlyRequest(
  asks: AsksApiV2,
  ferret: FerretId,
  skip: ReadonlySet<string> = new Set(),
): Promise<NewsAsk | undefined> {
  const open = await findAll(asks, { in: `ferret:${ferret}`, state: ['open'], type: ['yesno', 'review', 'reply'] });
  const rows = open.filter(
    ask => ask.raisedBy === 'agent' && ask.from === ferret && !skip.has(ask.id) && isNewsTitle(ask.title),
  );
  const verified: NewsAsk[] = [];
  for (const row of rows) {
    const full = await asks.show(row.id).catch(() => undefined);
    if (full === undefined || full.id !== row.id || full.state !== 'open') continue;
    // A news ask has no tab at all (a tab with only a title is a tab) and no conversation message (a raiser's own message can carry the
    // real question); a page that cannot be read is not none.
    const [tabCount, messageCount] = await Promise.all(
      (['tabs', 'messages'] as const).map(
        async which =>
          await hasAnyChild(asks, row.id, which).then(
            any => (any ? 1 : 0),
            () => undefined,
          ),
      ),
    );
    if (
      isNewsOnlyRequest({
        ...full,
        ...(tabCount === undefined ? {} : { tabCount }),
        ...(messageCount === undefined ? {} : { messageCount }),
      })
    )
      verified.push({ id: row.id, ref: row.ref });
  }
  return verified.length === 1 ? verified[0] : undefined;
}

/** Every question-kind ask open on the machine, by id: what a told ask must still be to be kept in the memory. */
export async function openAskIds(asks: AsksApiV2): Promise<ReadonlySet<string>> {
  return new Set(
    (await findAll(asks, { in: 'machine', state: ['open'], type: [...QUESTION_TYPES] })).map(ask => ask.id),
  );
}

/** Whether the ferret ITSELF is idle at its prompt: not working, not starting, not stopped, and no long work declared. Unreadable is not idle. */
export async function ferretIsIdle(ferrets: Pick<FerretsApi, 'get'>, ferret: FerretId): Promise<boolean> {
  const found = await ferrets.get(ferret).catch(() => undefined);
  return found !== undefined && found.state === 'idle' && found.working === undefined;
}

/** The coach's ports over the Warden's host: Asks for the open Requests, Conversation for the words, the nudge for the word. */
export function ferretRequestCoachPorts(
  host: {
    readonly asks: AsksApiV2;
    readonly ferrets: Pick<FerretsApi, 'get'>;
    readonly conversation: Pick<ConversationApi, 'transcriptEvents'>;
    readonly fleet: RequestCoachPorts['fleet'];
    readonly allowed: RequestCoachPorts['allowed'];
    readonly ownerHold: RequestCoachPorts['ownerHold'];
    readonly nudge: RequestCoachPorts['nudge'];
  },
  rest: Pick<RequestCoachPorts, 'memory' | 'record' | 'nowMs'>,
): RequestCoachPorts {
  return {
    allowed: host.allowed,
    fleet: host.fleet,
    hasOpenRequest: async sessionId => await hasOpenQuestion(host.asks, sessionId as FerretId),
    newsOnlyRequest: async (sessionId, skip) => await ferretNewsOnlyRequest(host.asks, sessionId as FerretId, skip),
    openAskIds: async () => await openAskIds(host.asks),
    ferretIdle: async sessionId => await ferretIsIdle(host.ferrets, sessionId as FerretId),
    lastWords: async sessionId => await ferretLastWords(host.conversation, sessionId as FerretId),
    ownerHold: host.ownerHold,
    nudge: host.nudge,
    ...rest,
  };
}
