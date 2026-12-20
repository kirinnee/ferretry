import { z } from 'zod';
import type { ReadPress } from '@ferretry/app/ui';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { ChatLogRowSchema, type ChatLogRow } from './conversation-rows.ts';
import type { ConversationPage, ConversationQuery } from './conversation-history.ts';

const WholeSchema = z.strictObject({
  row: ChatLogRowSchema,
  shortened: z.strictObject({ length: z.number().int().nonnegative().safe() }).optional(),
});
const PageSchema = z.strictObject({
  rows: z.array(ChatLogRowSchema),
  next: z
    .string()
    .regex(/^\d+\.\d+$/u)
    .nullable(),
  below: z.enum(['more', 'start', 'gone']),
  head: z
    .strictObject({ epoch: z.number().int().nonnegative().safe(), seq: z.number().int().nonnegative().safe() })
    .nullable(),
});

/** Older rows come from the same log as Device Sync, never the retired transcript page reader. */
export async function readConversationPage(
  client: Pick<PluginClient, 'call'>,
  ferretId: string,
  query: ConversationQuery,
  press: ReadPress = {},
): Promise<ConversationPage> {
  return PageSchema.parse(
    await client.call('GET /v1/ferrets/:ferretId/conversation-rows', {
      params: { ferretId },
      query: { ...query, max: '50' },
      ...press,
    }),
  );
}

/** A row's full text, with an honest size limit when the host had to shorten even its stored record. */
export async function readConversationRecord(
  client: Pick<PluginClient, 'call'>,
  ferretId: string,
  recordId: string,
): Promise<{ readonly row: ChatLogRow; readonly shortened?: { readonly length: number } }> {
  const answer = WholeSchema.parse(
    await client.call('GET /v1/ferrets/:ferretId/conversation-rows/:recordId', { params: { ferretId, recordId } }),
  );
  if (answer.row.id !== recordId) throw new Error('The daemon returned another conversation record.');
  return answer;
}
