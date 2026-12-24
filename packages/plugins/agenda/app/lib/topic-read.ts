/**
 * THE ONE SEAM TO THE TOPIC READS (Work E16): the daemon's `GET /v1/topics/:id`, `GET /v1/agendas` and `GET|POST /v1/agendas/:id…`, each parsed
 * at the boundary. The topic page knows no route and no page shape beyond this file.
 */

import {
  AgendaActionSchema,
  type AgendaReplyInput,
  AskIdSchema,
  ClosedCursorSchema,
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
  /** When it ended; absent while it is open. */
  closedAt: z.string().optional(),
  /** Why it closed without an answer (approved, refused, withdrawn…); absent while open and for an answered one. */
  closeReason: z.string().optional(),
});
export type AgendaSummaryRead = z.infer<typeof AgendaSummaryReadSchema>;

const TopicReadSchema = z.object({
  id: AskIdSchema,
  etag: z.string(),
  state: z.enum(['open', 'archived']),
  lead: z.string().optional(),
  topic: TopicBodySchema,
  agendas: z.array(AgendaSummaryReadSchema),
  /** When the topic last changed: its own write, or the last change of an agenda it lists (a rewrite, a new round, an answer). */
  updatedAt: z.string(),
  /** Where the closed agendas go on from (a place in the order the Log shows them: when it ended, then its id). */
  moreClosed: ClosedCursorSchema.optional(),
});
export type TopicReadView = z.infer<typeof TopicReadSchema>;

const AgendasPageSchema = z.object({
  agendas: z.array(AgendaSummaryReadSchema),
  next: AskIdSchema.optional(),
});
export type AgendasPage = z.infer<typeof AgendasPageSchema>;

const ClosedPageSchema = z.object({
  agendas: z.array(AgendaSummaryReadSchema),
  next: ClosedCursorSchema.optional(),
});
export type ClosedPage = z.infer<typeof ClosedPageSchema>;

/** What an open agenda shows: its words and the action the owner takes (the round it waits on). */
const AgendaOpenReadSchema = z.object({
  id: AskIdSchema,
  etag: z.string(),
  agenda: z.object({
    title: z.string(),
    premise: z.string(),
    whereWeAre: z.string(),
    /** The tasks the agenda is about (`F12`); none for an agenda about no task. */
    links: z.looseObject({ tasks: z.array(z.string()).default([]) }).default({ tasks: [] }),
  }),
  action: AgendaActionSchema,
  /** The item page, kept whole and read loosely by `itemPageOf` (a row hides what the item leaves out); absent on an agenda that has none. */
  page: z.unknown().optional(),
  /** Only the word a risky yes needs: that option is picked on the item's own page, which has the field for it. */
  request: z.looseObject({ match: z.looseObject({ yes: z.string(), text: z.string() }).optional() }).optional(),
});
export type AgendaOpenRead = z.infer<typeof AgendaOpenReadSchema>;

export const readTopic = async (client: AgendaCall, id: string): Promise<TopicReadView> =>
  TopicReadSchema.parse(await agendaCall(client, TOPIC_ONE, { params: { id } }));

/**
 * The closed agendas of a topic after `before` (the topic read's `moreClosed`, or a page's own `next`: a place in the order the Log shows
 * them), newest end first, `limit` at a time (Asks serves at most 50).
 */
export const readClosedAgendas = async (
  client: AgendaCall,
  topic: string,
  before: string,
  limit = 20,
): Promise<ClosedPage> =>
  ClosedPageSchema.parse(
    await agendaCall(client, AGENDAS_OF, { query: { topic, state: 'closed', before, limit: String(limit) } }),
  );

/** One page of the topic's OPEN agendas after `before` (the lowest id read so far), newest first; `next` is set while more are open. */
export const readOpenAgendas = async (client: AgendaCall, topic: string, before: string): Promise<AgendasPage> =>
  AgendasPageSchema.parse(
    await agendaCall(client, AGENDAS_OF, { query: { topic, state: 'open', before, limit: '50' } }),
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

const DECISIONS_RANKED = 'GET /v1/board/work/decisions';

/**
 * What this page reads of Board's ranked decisions (`GET /v1/board/work/decisions?topic=`): which agenda each decision is asked in, and how
 * much it frees. Board's own schema checks the rest; a field it adds is not Agenda's to refuse, and Agenda imports nothing of Board's.
 */
const RankedDecisionsReadSchema = z.object({
  decisions: z.array(
    z.looseObject({
      ask: z.looseObject({ id: AskIdSchema }).nullable(),
      frees: z.array(z.string()),
    }),
  ),
});

/** How many tasks each agenda's decision frees, and in what order the board ranks them (first = most). Empty when the board says nothing. */
export interface DecisionRanking {
  readonly order: readonly string[];
  readonly frees: ReadonlyMap<string, number>;
}

export const NO_RANKING: DecisionRanking = { order: [], frees: new Map() };

/** The board's ranking of the topic's decisions. A machine without a board, or a board that cannot answer, gives {@link NO_RANKING}: the page then orders by urgency and age. */
export const readDecisionRanking = async (client: AgendaCall, topic: string): Promise<DecisionRanking> => {
  try {
    const read = RankedDecisionsReadSchema.parse(await agendaCall(client, DECISIONS_RANKED, { query: { topic } }));
    const asked = read.decisions.flatMap(decision =>
      decision.ask === null ? [] : [{ id: decision.ask.id, n: decision.frees.length }],
    );
    return { order: asked.map(each => each.id), frees: new Map(asked.map(each => [each.id, each.n] as const)) };
  } catch {
    return NO_RANKING;
  }
};
