/**
 * THE ITEMS A FERRET RAISED THAT STILL NEED IT, each with the topic it stands on (`fy agenda all`, which finds an item that no topic
 * read holds): the open ones, Requests among them (a Request is the question that blocks the ferret), and the latest ones the owner
 * ANSWERED that the ferret has not closed with a result yet, so that with topics off a ferret does not lose his answer after a
 * compaction. A Got it he pressed is not one: every item a ferret finishes with `done --result` becomes a Got it, and listing it would put it
 * before him again and push his real answers off the 20. An item that is its own topic, or has none, comes with no `topic`.
 */

import type { AskId } from '../../../contract/v2/index.ts';
import { idText } from '../store/rows.ts';
import type { TopicsContext } from './context.ts';

/** The most open items one read gives: a ferret holds a handful, and the page that asks lists a dozen. */
export const OWN_AGENDAS_LISTED = 100;
/** The most answered items one read gives (newest first). */
export const OWN_ANSWERED_LISTED = 20;

export interface OwnAgenda {
  readonly id: AskId;
  readonly title: string;
  readonly state: 'open' | 'answered';
  readonly waiting: string;
  /** When it was raised (open), or when the owner answered it. */
  readonly at: string;
  /** The topic it stands on; left out when it stands on none (or is its own topic). */
  readonly topic?: AskId;
  /** A Request: the question that blocks the ferret. */
  readonly request?: true;
}

interface Row {
  readonly id: number;
  readonly title: string;
  readonly waiting: string;
  readonly at: string;
  readonly topic_id: number | null;
  readonly is_request: number;
}

const SELECT =
  "SELECT a.id, a.title, a.waiting, COALESCE(a.closed_at, a.raised_at) AS at, o.topic_id, r.ask_id IS NOT NULL AS is_request FROM asks a JOIN ask_objects o ON o.ask_id = a.id LEFT JOIN ask_requests r ON r.ask_id = a.id WHERE a.kind = 'agenda' AND a.raised_by = 'agent' AND a.raiser = ?";
const OPEN = `${SELECT} AND a.state = 'open' ORDER BY a.id DESC LIMIT ?`;
const ANSWERED = `${SELECT} AND a.state = 'answered' AND a.close_reason IS NULL AND o.action IS NOT 'got-it' ORDER BY a.closed_at DESC, a.id DESC LIMIT ?`;

const itemOf = (row: Row, state: OwnAgenda['state']): OwnAgenda => ({
  id: idText(row.id),
  title: row.title,
  state,
  waiting: row.waiting,
  at: row.at,
  ...(row.topic_id === null || row.topic_id === row.id ? {} : { topic: idText(row.topic_id) }),
  ...(row.is_request === 1 ? { request: true as const } : {}),
});

/** The open items `by` raised, newest first, then the latest answered ones the ferret has not closed, newest first. */
export async function ownAgendas(ctx: TopicsContext, by: string): Promise<readonly OwnAgenda[]> {
  const { store } = ctx.deps;
  const open = await store.rows<Row>({ sql: OPEN, params: [by, OWN_AGENDAS_LISTED] });
  const answered = await store.rows<Row>({ sql: ANSWERED, params: [by, OWN_ANSWERED_LISTED] });
  return [...open.map(row => itemOf(row, 'open')), ...answered.map(row => itemOf(row, 'answered'))];
}
