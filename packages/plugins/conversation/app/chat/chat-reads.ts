/**
 * WHAT THE CHAT READS AND DOES, through the half's one client (§9.6): the ferret's view, the transcript's pages, the
 * send ledger, the durable queue, a hand-off document, a transcript picture, and a ledger row's Retry, Cancel and
 * Press Enter. Every answer is parsed with the contract's schema at this edge (parse, don't validate), so nothing
 * below here trusts a daemon's shape. Today's `IFyApiClient` methods, by route key.
 *
 * THE HELD TAIL (R265, perf PR 5). The chat reads a ferret's transcript tail every few seconds, and a quiet ferret
 * answers the same text each time: hundreds of kilobytes on a metered relay for nothing. So the tail, the send ledger
 * and the queue are HELD reads (`heldRead`): each keeps its last answer with the `etag` the daemon named it by, sends
 * that tag, and takes a bodyless `304` when nothing moved. The three routes are `keep: true`, so the device store holds
 * them across a reload and {@link readHeldChat} can draw them before the daemon has said anything. The body held is the
 * daemon's already-redacted text and its strong etag is over that redacted text, so a mask change changes the etag and
 * the next read is whole: a held page is never served as current, only drawn until the live read lands.
 */

import { FerretSummarySchema } from '@ferretry/core-ferrets/contract';
import type { ReadPress } from '@ferretry/app/ui';
import { heldRead, holdRead, peekHeld, type PluginClient } from '@ferretry/kernel/manifest';
import {
  FerretQueueSchema,
  type HandoffDocument,
  HandoffDocumentSchema,
  HandoffNameSchema,
  type SendRecord,
  SendRecordSchema,
} from '@ferretry/core-mailbox/contract';
import {
  AskedQuestionViewSchema,
  type LogPage,
  type LogPageOptions,
  LogPageSchema,
  type Question,
} from '../../contract/index.ts';
import type { LogPage as HeldTail } from './transcript-history.ts';
import { readFerretQueue } from '../queue/send-queue.ts';
import { readChatPrompt } from './chat-prompt.ts';
import type { ChatReadApi, HeldChat } from './chat-refresh.ts';
import { type ChatSession, chatSessionOf } from './chat-session.ts';
import { ledgerRows, readLedgerSends } from './send-ledger.ts';
import type { HeldCompanions } from './chat-companions.ts';

const LOG_PAGE = 'GET /v1/ferrets/:ferretId/log-page';
const SENDS = 'GET /v1/ferrets/:ferretId/sends';
const QUEUE = 'GET /v1/ferrets/:ferretId/queue';

const logPageQuery = (options: LogPageOptions): Record<string, string> => ({
  ...(options.before === undefined ? {} : { before: String(options.before) }),
  ...(options.from === undefined ? {} : { from: String(options.from) }),
  ...(options.limit === undefined ? {} : { limit: String(options.limit) }),
  ...(options.file === undefined ? {} : { file: options.file }),
});

/**
 * One page of the transcript: the tail, or the page `before` a byte. The tail (no query) is a held read
 * (`heldRead`): the client sends the etag of the page it holds and a bodyless `304` is that page again. A page with a
 * query is read whole: it is never the tail, so it is never held.
 */
export const readLogPage = async (
  client: Pick<PluginClient, 'call' | 'conditional' | 'heldStore' | 'keeps'>,
  ferretId: string,
  options: LogPageOptions = {},
  press: ReadPress = {},
): Promise<LogPage> => {
  const query = logPageQuery(options);
  if (Object.keys(query).length > 0)
    return LogPageSchema.parse(await client.call(LOG_PAGE, { params: { ferretId }, query, ...press }));
  return LogPageSchema.parse((await heldRead(client, LOG_PAGE, { params: { ferretId } })).body);
};

/**
 * The tail this chat assembled — the held tail joined to what was appended after it — held again under the SAME key and
 * store the tail's own read uses, so the next return starts from where this one got to and the same wipes (a grant
 * refusal, unpair, 4403) drop it. The etag is one the daemon cannot name, so the next whole tail read is never a `304`
 * against a body the daemon did not say.
 */
const holdTail = async (
  client: Pick<PluginClient, 'conditional' | 'heldStore' | 'keeps' | 'call'>,
  ferretId: string,
  tail: HeldTail,
): Promise<void> => {
  // The held body is read back through `LogPageSchema` (strict), so it is written as the daemon's own page shape.
  const body = LogPageSchema.safeParse({ v: 2, ferret: ferretId, ...tail });
  if (!body.success) return;
  await holdRead(client, LOG_PAGE, { params: { ferretId } }, { etag: `"assembled-${tail.end}"`, body: body.data });
};

/**
 * WHAT THIS DEVICE HELD of one chat, read with no request: the tail, the send ledger and the durable queue, as the last
 * visit's reads left them in the device store. The tail is the one that matters (nothing without it); a held ledger or
 * queue that is absent or will not parse is simply left out. Every body is parsed with the schema of the live read, so
 * what the store holds is verified here, never trusted. DISPLAY ONLY: the chat draws these rows and sends nothing for
 * them; the outbox is the only sender.
 */
export const readHeldChat = async (
  client: Pick<PluginClient, 'conditional' | 'heldStore' | 'keeps' | 'call'>,
  ferretId: string,
): Promise<HeldChat | undefined> => {
  const params = { ferretId };
  const [tail, sends, queue] = await Promise.all([
    peekHeld(client, LOG_PAGE, { params }),
    peekHeld(client, SENDS, { params }),
    peekHeld(client, QUEUE, { params, query: {} }),
  ]);
  const parsedTail = tail === undefined ? undefined : LogPageSchema.safeParse(tail.body);
  if (tail === undefined || parsedTail === undefined || !parsedTail.success) return undefined;
  const parsedQueue = queue === undefined ? undefined : FerretQueueSchema.safeParse(queue.body);
  return {
    tail: parsedTail.data,
    savedAt: tail.savedAt,
    ...(sends === undefined ? {} : { sends: heldSends(sends.body) }),
    ...(parsedQueue?.success === true ? { queue: parsedQueue.data.messages } : {}),
  };
};

/** The held ledger's rows, or none when the body is not a ledger. */
const heldSends = (body: unknown): readonly unknown[] => {
  try {
    return ledgerRows(body);
  } catch {
    return [];
  }
};

/**
 * The ferret, as the chat draws it; the refresh checks it is the ferret it asked for. Parsed with the schema of what
 * Ferrets' route SERVES (its summary), never today's whole session view, which no 5.0 route answers (`chat-session.ts`).
 */
const readChatSession = async (client: Pick<PluginClient, 'call'>, ferretId: string): Promise<ChatSession> => {
  // The observer's own word on the turn rides beside the summary; a prompt read that fails is "not live" (no turn is dated).
  const [summary, prompt] = await Promise.all([
    client.call('GET /v1/ferrets/:ferretId', { params: { ferretId } }),
    readChatPrompt(client, ferretId),
  ]);
  return chatSessionOf(FerretSummarySchema.parse(summary), prompt);
};

/** The independent companions of the log; no transcript page read is constructed here. */
export const chatCompanionApi = (
  client: Pick<PluginClient, 'call' | 'conditional' | 'heldStore' | 'keeps'>,
): Pick<ChatReadApi, 'get' | 'sends' | 'queue'> & {
  readonly held: (id: string) => Promise<HeldCompanions | undefined>;
} => ({
  get: id => readChatSession(client, id),
  sends: id => readLedgerSends(client, id),
  queue: id => readFerretQueue(client, id),
  held: async id => {
    const params = { ferretId: id };
    const [sends, queue] = await Promise.all([
      peekHeld(client, SENDS, { params }),
      peekHeld(client, QUEUE, { params, query: {} }),
    ]);
    if (sends === undefined && queue === undefined) return undefined;
    const parsed = queue === undefined ? undefined : FerretQueueSchema.safeParse(queue.body);
    return {
      savedAt: Math.min(sends?.savedAt ?? Infinity, queue?.savedAt ?? Infinity),
      ...(sends === undefined ? {} : { sends: heldSends(sends.body) }),
      ...(parsed?.success === true ? { queue: parsed.data.messages } : {}),
    };
  },
});

/** The question the ferret is waiting on, as Conversation proved it against the transcript, or null. */
export const readQuestion = async (client: Pick<PluginClient, 'call'>, ferretId: string): Promise<Question | null> =>
  AskedQuestionViewSchema.parse(await client.call('GET /v1/ferrets/:ferretId/question', { params: { ferretId } }))
    .question;

export const readHandoff = async (
  client: Pick<PluginClient, 'call'>,
  ferretId: string,
  name: string,
): Promise<HandoffDocument> =>
  HandoffDocumentSchema.parse(
    await client.call('GET /v1/ferrets/:ferretId/handoffs/:name', {
      params: { ferretId, name: HandoffNameSchema.parse(name) },
    }),
  );

export const retrySend = async (
  client: Pick<PluginClient, 'call'>,
  ferretId: string,
  sendId: string,
  force?: boolean,
): Promise<SendRecord> =>
  SendRecordSchema.parse(
    await client.call('POST /v1/ferrets/:ferretId/sends/:sendId/retry', {
      params: { ferretId, sendId },
      body: force === true ? { force: true } : {},
    }),
  );

export const cancelSend = async (
  client: Pick<PluginClient, 'call'>,
  ferretId: string,
  sendId: string,
): Promise<SendRecord> =>
  SendRecordSchema.parse(
    await client.call('POST /v1/ferrets/:ferretId/sends/:sendId/cancel', { params: { ferretId, sendId }, body: {} }),
  );

export const submitSend = async (
  client: Pick<PluginClient, 'call'>,
  ferretId: string,
  sendId: string,
): Promise<SendRecord> =>
  SendRecordSchema.parse(
    await client.call('POST /v1/ferrets/:ferretId/sends/:sendId/enter', { params: { ferretId, sendId }, body: {} }),
  );

/** The refresh's reads, bound to one client. */
export const chatReadApi = (
  client: Pick<PluginClient, 'call' | 'conditional' | 'heldStore' | 'keeps'>,
): ChatReadApi => ({
  get: id => readChatSession(client, id),
  logPage: (id, options, press) => readLogPage(client, id, options, press),
  held: id => readHeldChat(client, id),
  keep: (id, tail) => holdTail(client, id, tail),
  // The ledger is read UNPARSED and degraded field by field (`send-ledger.ts`): one unknown value never drops a row.
  sends: id => readLedgerSends(client, id),
  // The queue's window, as the queue page reads it (`queue/send-queue.ts`).
  queue: id => readFerretQueue(client, id),
});
