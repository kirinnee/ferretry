/**
 * THE ONE SEAM TO THE TOPIC READS (Work E16): the daemon's `GET /v1/topics/:id`, `GET /v1/agendas` and `GET|POST /v1/agendas/:id…`, each parsed
 * at the boundary. The topic page knows no route and no page shape beyond this file.
 */

import {
  AgendaActionSchema,
  type AgendaReplyInput,
  AskIdSchema,
  TopicBodySchema,
} from '@ferretry/core-asks/contract/v2';
import { z } from 'zod';
import { agendaCall, type AgendaCall, requestIdHeaders } from './agenda-call.ts';

const TOPIC_ONE = 'GET /v1/topics/:id';
const AGENDAS_OF = 'GET /v1/agendas';
const AGENDA_ONE = 'GET /v1/agendas/:id';
const AGENDA_ANSWER = 'POST /v1/agendas/:id/answer';

const AgendaSummaryReadSchema = z.object({
  id: AskIdSchema,
  title: z.string(),
  state: z.string(),
  waiting: z.string(),
  action: z.enum(['got-it', 'later', 'choice', 'form']),
  urgency: z.number().int(),
  at: z.string(),
});
export type AgendaSummaryRead = z.infer<typeof AgendaSummaryReadSchema>;

const TopicReadSchema = z.object({
  id: AskIdSchema,
  etag: z.string(),
  state: z.enum(['open', 'archived']),
  lead: z.string().optional(),
  topic: TopicBodySchema,
  agendas: z.array(AgendaSummaryReadSchema),
  moreClosed: AskIdSchema.optional(),
});
export type TopicReadView = z.infer<typeof TopicReadSchema>;

const AgendasPageSchema = z.object({
  agendas: z.array(AgendaSummaryReadSchema),
  next: AskIdSchema.optional(),
});
export type AgendasPage = z.infer<typeof AgendasPageSchema>;

/** What an open agenda shows: its words and the action the owner takes (the round it waits on). */
const AgendaOpenReadSchema = z.object({
  id: AskIdSchema,
  etag: z.string(),
  agenda: z.object({
    title: z.string(),
    premise: z.string(),
    whereWeAre: z.string(),
  }),
  action: AgendaActionSchema,
});
export type AgendaOpenRead = z.infer<typeof AgendaOpenReadSchema>;

export const readTopic = async (client: AgendaCall, id: string): Promise<TopicReadView> =>
  TopicReadSchema.parse(await agendaCall(client, TOPIC_ONE, { params: { id } }));

/** The closed agendas of a topic after `before` (the topic read's `moreClosed`), a page at a time. */
export const readClosedAgendas = async (client: AgendaCall, topic: string, before: string): Promise<AgendasPage> =>
  AgendasPageSchema.parse(
    await agendaCall(client, AGENDAS_OF, { query: { topic, state: 'closed', before, limit: '20' } }),
  );

export const readOpenAgenda = async (client: AgendaCall, id: string): Promise<AgendaOpenRead> =>
  AgendaOpenReadSchema.parse(await agendaCall(client, AGENDA_ONE, { params: { id } }));

/** The owner's reply to an agenda's current round, with the etag just read; `requestId` makes a retry the same request. */
export const answerAgenda = async (
  client: AgendaCall,
  id: string,
  etag: string,
  reply: AgendaReplyInput['reply'],
  requestId: string = crypto.randomUUID(),
): Promise<void> => {
  await agendaCall(client, AGENDA_ANSWER, {
    params: { id },
    body: { etag, reply },
    headers: requestIdHeaders(requestId),
  });
};
