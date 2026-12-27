/**
 * WHAT THE LAST REWRITE OF AN ITEM (or of a topic opened as an ask) CHANGED: which routes hold the document and the version before it,
 * and which parts differ (an item's in the page's own words, `item-changes.ts`; a topic's is Asks' `topicChanges`, called, never copied). That the two are one pair is the shell's
 * (`changeReads`); both documents are read here by their own two routes.
 */

import { AgendaBodySchema, AgendaRoundSchema, TopicBodySchema, topicChanges } from '@ferretry/core-asks/contract/v2';
import { z } from 'zod';
import { type ChangeReads, changeReads } from '../shell.ts';
import { type AgendaCall, agendaCall } from './agenda-call.ts';
import { itemChanges } from './item-changes.ts';
import { AGENDA_ONE, AGENDA_PREVIOUS, TOPIC_ONE, TOPIC_PREVIOUS } from './agenda-wire.ts';

export type ChangeKind = 'topic' | 'agenda';

/** The agenda's document as a read gives it: the rounds carry the reply stamped on them. Lenient: an extra field is not a refusal. */
const AgendaDocSchema = AgendaBodySchema.omit({ rounds: true })
  .extend({ rounds: z.array(AgendaRoundSchema) })
  .loose();

/** `page` stands beside `agenda` on both reads; it is read loosely here (`itemPageOf` decides what it is), so a page this app cannot read is no page and never an error. */
const AgendaReadSchema = z.object({
  etag: z.string(),
  previous: z.object({ etag: z.string(), at: z.string() }).optional(),
  agenda: AgendaDocSchema,
  page: z.unknown().optional(),
  request: z.unknown().optional(),
});
const AgendaPreviousSchema = z.object({
  etag: z.string(),
  of: z.string(),
  at: z.string(),
  agenda: AgendaDocSchema,
  page: z.unknown().optional(),
});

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
  /** The request stands only on the current read; both sides are named by it, so a permission is never a "change of idea". */
  let request: unknown;
  return {
    current: async () => {
      const read = AgendaReadSchema.parse(await agendaCall(client, AGENDA_ONE, { params }));
      request = read.request;
      return {
        etag: read.etag,
        previous: read.previous,
        document: { agenda: read.agenda, page: read.page, request },
      };
    },
    previous: async () => {
      const read = AgendaPreviousSchema.parse(await agendaCall(client, AGENDA_PREVIOUS, { params }));
      return { of: read.of, at: read.at, document: { agenda: read.agenda, page: read.page, request } };
    },
    changes: itemChanges,
  };
};

/** The reads behind "What changed" for one object. */
export const changesOf = (client: AgendaCall, kind: ChangeKind, id: string): ChangeReads =>
  kind === 'topic' ? changeReads(topicVersions(client, id)) : changeReads(agendaVersions(client, id));
