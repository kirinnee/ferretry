/**
 * THE OPEN ITEMS A FERRET RAISED, each with the topic it stands on (`fy agenda all`, which finds an item that no topic read holds).
 * The same rows the near check compares a new item with (an agent's own open agendas, never a Request or a keyed raise), here with whose
 * turn each is and when it last moved. An item that is its own topic, or has none, comes with no `topic`.
 */

import type { AskId } from '../../../contract/v2/index.ts';
import { idText } from '../store/rows.ts';
import type { TopicsContext } from './context.ts';

/** The most items one read gives: a ferret holds a handful, and the page that asks lists a dozen. */
export const OWN_AGENDAS_LISTED = 100;

export interface OwnAgenda {
  readonly id: AskId;
  readonly title: string;
  readonly state: 'open';
  readonly waiting: string;
  readonly at: string;
  /** The topic it stands on; left out when it stands on none (or is its own topic). */
  readonly topic?: AskId;
}

interface Row {
  readonly id: number;
  readonly title: string;
  readonly waiting: string;
  readonly raised_at: string;
  readonly topic_id: number | null;
}

const SQL =
  "SELECT a.id, a.title, a.waiting, a.raised_at, o.topic_id FROM asks a JOIN ask_objects o ON o.ask_id = a.id LEFT JOIN ask_requests r ON r.ask_id = a.id WHERE a.kind = 'agenda' AND a.state = 'open' AND a.raised_by = 'agent' AND a.raise_key IS NULL AND r.ask_id IS NULL AND a.raiser = ? ORDER BY a.id DESC LIMIT ?";

/** The open items `by` raised, newest first, at most {@link OWN_AGENDAS_LISTED}. */
export async function ownAgendas(ctx: TopicsContext, by: string): Promise<readonly OwnAgenda[]> {
  const rows = await ctx.deps.store.rows<Row>({ sql: SQL, params: [by, OWN_AGENDAS_LISTED] });
  return rows.map(row => ({
    id: idText(row.id),
    title: row.title,
    state: 'open' as const,
    waiting: row.waiting,
    at: row.raised_at,
    ...(row.topic_id === null || row.topic_id === row.id ? {} : { topic: idText(row.topic_id) }),
  }));
}
