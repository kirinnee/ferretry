import { z } from 'zod';
import type { ReadPress } from '@ferretry/app/ui';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { ChatLogRowSchema, readConversationRows, type ChatLogRow } from './conversation-rows.ts';
import type {
  ConversationAround,
  ConversationPage,
  ConversationPlace,
  ConversationQuery,
} from './conversation-history.ts';

const WholeSchema = z.strictObject({
  row: ChatLogRowSchema,
});
const PageSchema = z.strictObject({
  rows: z.array(z.unknown()).transform(rows => readConversationRows(rows)!),
  next: z
    .string()
    .regex(/^\d+\.\d+$/u)
    .nullable(),
  below: z.enum(['more', 'start', 'gone']),
  head: z
    .strictObject({ epoch: z.number().int().nonnegative().safe(), seq: z.number().int().nonnegative().safe() })
    .nullable(),
});
const DownSchema = PageSchema.omit({ below: true }).extend({ above: z.enum(['more', 'head']) });
const AroundSchema = PageSchema.omit({ next: true }).extend({
  hit: z.string().min(1),
  first: PageSchema.shape.next.unwrap(),
  last: PageSchema.shape.next.unwrap(),
  above: z.enum(['more', 'head']),
});

/** Older rows come from the same log as Device Sync, never the retired transcript page reader. */
export async function readConversationPage(
  client: Pick<PluginClient, 'call'>,
  ferretId: string,
  query: ConversationQuery,
  press: ReadPress = {},
): Promise<ConversationPage> {
  const { max = 50, newest, ...place } = query;
  const raw = await client.call('GET /v1/ferrets/:ferretId/conversation-rows', {
    params: { ferretId },
    query: { ...place, max: String(max), ...(newest === true ? { newest: 'true' } : {}) },
    ...press,
  });
  // A machine that does not know `newest` answers with what follows the row; only the newest page says what is below it.
  const last = newest === true ? PageSchema.safeParse(raw) : undefined;
  if (last?.success === true) return { ...last.data, newest: true };
  if (query.after !== undefined || query.afterId !== undefined) {
    const page = DownSchema.parse(raw);
    return { rows: page.rows, next: page.next, head: page.head, below: page.above === 'more' ? 'more' : 'start' };
  }
  return PageSchema.parse(raw);
}

/** A proved place (a record id, or a transcript file's line) is one nearby piece, not a walk through every page before the live window. */
export async function readConversationAround(
  client: Pick<PluginClient, 'call'>,
  ferretId: string,
  place: ConversationPlace,
): Promise<ConversationAround> {
  return {
    ...AroundSchema.parse(
      await client.call('GET /v1/ferrets/:ferretId/conversation-around', {
        params: { ferretId },
        query: {
          ...('recordId' in place
            ? { recordId: place.recordId }
            : { identity: place.identity, offset: String(place.offset) }),
          before: '10',
          after: '10',
        },
      }),
    ),
    next: null,
  };
}

/** A row's full text, with an honest size limit when the host had to shorten even its stored record. */
export async function readConversationRecord(
  client: Pick<PluginClient, 'call'>,
  ferretId: string,
  recordId: string,
): Promise<{ readonly row: ChatLogRow }> {
  const answer = WholeSchema.parse(
    await client.call('GET /v1/ferrets/:ferretId/conversation-rows/:recordId', { params: { ferretId, recordId } }),
  );
  if (answer.row.id !== recordId) throw new Error('The daemon returned another conversation record.');
  return answer;
}
