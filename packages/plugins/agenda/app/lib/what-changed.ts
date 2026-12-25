/**
 * WHAT THE LAST REWRITE OF AN ITEM (or of a topic opened as an ask) CHANGED: which routes hold the document and the version before it,
 * and which parts differ (Asks' `agendaChanges` and `topicChanges`, called, never copied). That the two are one pair is the shell's
 * (`changeReads`); both documents are read here by their own two routes.
 */

import {
  AgendaBodySchema,
  AgendaRoundSchema,
  agendaChanges,
  TopicBodySchema,
  topicChanges,
} from '@ferretry/core-asks/contract/v2';
import { z } from 'zod';
import { type ChangeReads, changeReads } from '../shell.ts';
import { type AgendaCall, agendaCall } from './agenda-call.ts';
import { AGENDA_ONE, AGENDA_PREVIOUS, TOPIC_ONE, TOPIC_PREVIOUS } from './agenda-wire.ts';

export type ChangeKind = 'topic' | 'agenda';

/** The agenda's document as a read gives it: the rounds carry the reply stamped on them. Lenient: an extra field is not a refusal. */
const AgendaDocSchema = AgendaBodySchema.omit({ rounds: true })
  .extend({ rounds: z.array(AgendaRoundSchema) })
  .loose();

const AgendaReadSchema = z.object({
  etag: z.string(),
  previous: z.object({ etag: z.string(), at: z.string() }).optional(),
  agenda: AgendaDocSchema,
});
const AgendaPreviousSchema = z.object({ etag: z.string(), of: z.string(), at: z.string(), agenda: AgendaDocSchema });

const TopicDocSchema = TopicBodySchema.loose();
const TopicReadSchema = z.object({
  etag: z.string(),
  previous: z.object({ etag: z.string(), at: z.string() }).optional(),
  topic: TopicDocSchema,
});
const TopicPreviousSchema = z.object({ etag: z.string(), of: z.string(), at: z.string(), topic: TopicDocSchema });

const topicVersions = (client: AgendaCall, id: string) => {
  const params = { id };
  return {
    current: async () => {
      const read = TopicReadSchema.parse(await agendaCall(client, TOPIC_ONE, { params }));
      return { etag: read.etag, previous: read.previous, document: read.topic };
    },
    previous: async () => {
      const read = TopicPreviousSchema.parse(await agendaCall(client, TOPIC_PREVIOUS, { params }));
      return { of: read.of, at: read.at, document: read.topic };
    },
    changes: topicChanges,
  };
};

const agendaVersions = (client: AgendaCall, id: string) => {
  const params = { id };
  return {
    current: async () => {
      const read = AgendaReadSchema.parse(await agendaCall(client, AGENDA_ONE, { params }));
      return { etag: read.etag, previous: read.previous, document: read.agenda };
    },
    previous: async () => {
      const read = AgendaPreviousSchema.parse(await agendaCall(client, AGENDA_PREVIOUS, { params }));
      return { of: read.of, at: read.at, document: read.agenda };
    },
    changes: agendaChanges,
  };
};

/** The reads behind "What changed" for one object. */
export const changesOf = (client: AgendaCall, kind: ChangeKind, id: string): ChangeReads =>
  kind === 'topic' ? changeReads(topicVersions(client, id)) : changeReads(agendaVersions(client, id));
