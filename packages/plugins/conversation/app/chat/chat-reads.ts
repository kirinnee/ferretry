/** Session, ledger, queue, questions and actions read beside the conversation log. */
import { FerretSummarySchema } from '@ferretry/core-ferrets/contract';

import { peekHeld, type PluginClient } from '@ferretry/kernel/manifest';

import {
  FerretQueueSchema,
  type HandoffDocument,
  HandoffDocumentSchema,
  HandoffNameSchema,
  type SendRecord,
  SendRecordSchema,
} from '@ferretry/core-mailbox/contract';

import { AskedQuestionViewSchema, type Question } from '../../contract/index.ts';

import { readFerretQueue } from '../queue/send-queue.ts';

import { readChatPrompt } from './chat-prompt.ts';

import { type ChatSession, chatSessionOf } from './chat-session.ts';

import { ledgerRows, readLedgerSends } from './send-ledger.ts';

import type { ChatCompanionApi } from './chat-companions.ts';

const SENDS = 'GET /v1/ferrets/:ferretId/sends';

const QUEUE = 'GET /v1/ferrets/:ferretId/queue';

const heldSends = (body: unknown): readonly unknown[] => {
  try {
    return ledgerRows(body);
  } catch {
    return [];
  }
};

const readChatSession = async (client: Pick<PluginClient, 'call'>, ferretId: string): Promise<ChatSession> => {
  // The observer's own word on the turn rides beside the summary; a prompt read that fails is "not live" (no turn is dated).
  const [summary, prompt] = await Promise.all([
    client.call('GET /v1/ferrets/:ferretId', { params: { ferretId } }),
    readChatPrompt(client, ferretId),
  ]);
  const session = chatSessionOf(FerretSummarySchema.parse(summary), prompt);
  return prompt === undefined ? { ...session, promptUnread: true } : session;
};

export const chatCompanionApi = (
  client: Pick<PluginClient, 'call' | 'conditional' | 'heldStore' | 'keeps'>,
): ChatCompanionApi => ({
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
