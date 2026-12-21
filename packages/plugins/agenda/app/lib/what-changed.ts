/**
 * WHAT CHANGED SINCE THE REWRITE (Work wiring E20b). A topic and an agenda are written WHOLE, so what changed is the current
 * document against the PREVIOUS STORED version of the same object, which the daemon keeps (`GET …/previous`): no per-device
 * "last read", no receipt. Which parts differ is Asks' rule (`topicChanges`, `agendaChanges`, called here, never copied); this
 * file only reads the two documents, checks they are one pair, and hands the changes on.
 *
 * A pair is one pair: the previous version names the version it precedes (`of`), and when that is not the document just read
 * (it was rewritten between the two reads) both are read once more, then the control says it moved.
 */

import {
  AgendaBodySchema,
  AgendaRoundSchema,
  agendaChanges,
  type Change,
  TopicBodySchema,
  topicChanges,
} from '@ferretry/core-asks/contract/v2';
import { z } from 'zod';
import { type AgendaCall, agendaCall } from './agenda-call.ts';
import { AGENDA_ONE, AGENDA_PREVIOUS, TOPIC_ONE, TOPIC_PREVIOUS } from './agenda-wire.ts';

export type ChangeKind = 'topic' | 'agenda';

const StampSchema = z.object({ etag: z.string(), at: z.string() });

/** The agenda's document as a read gives it: the rounds carry the reply stamped on them. Lenient: an extra field is not a refusal. */
const AgendaDocSchema = AgendaBodySchema.omit({ rounds: true })
  .extend({ rounds: z.array(AgendaRoundSchema) })
  .loose();

const TopicReadSchema = z.object({
  etag: z.string(),
  previous: StampSchema.optional(),
  topic: TopicBodySchema.loose(),
});
const AgendaReadSchema = z.object({
  etag: z.string(),
  previous: StampSchema.optional(),
  agenda: AgendaDocSchema,
});
const TopicPreviousSchema = z.object({
  etag: z.string(),
  of: z.string(),
  at: z.string(),
  topic: TopicBodySchema.loose(),
});
const AgendaPreviousSchema = z.object({ etag: z.string(), of: z.string(), at: z.string(), agenda: AgendaDocSchema });

/** Whether the object has a previous version, and when that version was written. `undefined`: it has been written once. */
export const readPrevious = async (
  client: AgendaCall,
  kind: ChangeKind,
  id: string,
): Promise<{ readonly at: string } | undefined> => {
  const params = { id };
  const read =
    kind === 'topic'
      ? TopicReadSchema.parse(await agendaCall(client, TOPIC_ONE, { params }))
      : AgendaReadSchema.parse(await agendaCall(client, AGENDA_ONE, { params }));
  return read.previous === undefined ? undefined : { at: read.previous.at };
};

/** What the last rewrite changed, and when the version it replaced was written; `'moved'` when it was rewritten under the reader twice. */
export interface ReadChanges {
  readonly at: string;
  readonly changes: readonly Change[];
}

const pairOf = async (client: AgendaCall, kind: ChangeKind, id: string): Promise<ReadChanges | 'moved' | 'none'> => {
  const params = { id };
  if (kind === 'topic') {
    const current = TopicReadSchema.parse(await agendaCall(client, TOPIC_ONE, { params }));
    if (current.previous === undefined) return 'none';
    const previous = TopicPreviousSchema.parse(await agendaCall(client, TOPIC_PREVIOUS, { params }));
    return previous.of === current.etag
      ? { at: previous.at, changes: topicChanges(previous.topic, current.topic) }
      : 'moved';
  }
  const current = AgendaReadSchema.parse(await agendaCall(client, AGENDA_ONE, { params }));
  if (current.previous === undefined) return 'none';
  const previous = AgendaPreviousSchema.parse(await agendaCall(client, AGENDA_PREVIOUS, { params }));
  return previous.of === current.etag
    ? { at: previous.at, changes: agendaChanges(previous.agenda, current.agenda) }
    : 'moved';
};

/** The changes of the last rewrite of a topic or an agenda, as one consistent pair of reads (`undefined`: nothing earlier to compare with). */
export const readChanges = async (
  client: AgendaCall,
  kind: ChangeKind,
  id: string,
): Promise<ReadChanges | undefined> => {
  for (let attempt = 0; attempt < 2; attempt++) {
    const pair = await pairOf(client, kind, id);
    if (pair === 'none') return undefined;
    if (pair !== 'moved') return pair;
  }
  throw new Error('It was rewritten while it was read. Try again.');
};
