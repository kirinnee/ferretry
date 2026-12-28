import {
  type AgendaPreviousRead,
  type AgendaRound,
  type AgendaBody,
  type PreviousVersion,
  type TopicBody,
  type TopicPreviousRead,
  etagOf,
} from '../../../contract/v2/index.ts';
import type { Plan } from '../store/queries.ts';
import { type AskDb, idText } from '../store/rows.ts';
import { storedGoal, type TopicProjection } from './statements.ts';

/**
 * THE PREVIOUS STORED VERSION of a topic or an agenda (Work wiring E20b).
 *
 * Every whole write stores the words it wrote as one `ask_versions` row, in the same transaction as the write (`versionOf`), so the
 * version a rewrite replaced is already stored: the SECOND-newest row. There is no second copy and no per-device "last read". An
 * archive or an un-archive moves `asks.version` without a row of its own, so the current document is always the NEWEST row and the
 * previous one the row before it, whatever the version numbers say. A rewrite that changes nothing is a no-op (no version, no row), so
 * it keeps the older previous version. An object written once has none.
 */

/** The previous version's number and instant, without its body: what a read announces. */
export const planPreviousStamp = (id: number): Plan => ({
  sql: 'SELECT v, at FROM ask_versions WHERE ask_id = ? ORDER BY v DESC LIMIT 1 OFFSET 1',
  params: [id],
});

/** The previous version's body (one row: never two documents in one answer). */
export const planPreviousBody = (id: number): Plan => ({
  sql: 'SELECT v, at, content_json FROM ask_versions WHERE ask_id = ? ORDER BY v DESC LIMIT 1 OFFSET 1',
  params: [id],
});

interface StampRow {
  readonly v: number;
  readonly at: string;
}

interface BodyRow extends StampRow {
  readonly content_json: string;
}

/** What a read announces of the previous version, or nothing when the object was written once. */
export const previousOf = (
  id: string,
  rows: readonly unknown[] | undefined,
): { readonly previous?: PreviousVersion } => {
  const row = rows?.[0] as StampRow | undefined;
  return row === undefined ? {} : { previous: { etag: etagOf(id, row.v), at: row.at } };
};

interface Stored {
  readonly title: string;
  readonly why: string;
  readonly context: string;
  readonly document: unknown;
}

/** The previous version of a topic, as `GET /v1/topics/:id/previous` answers it (`undefined`: none). */
export const previousTopic = (row: AskDb, rows: readonly unknown[]): TopicPreviousRead | undefined => {
  const found = rows[0] as BodyRow | undefined;
  if (found === undefined) return undefined;
  const stored = JSON.parse(found.content_json) as Stored;
  const id = idText(row.id);
  const document = stored.document as Pick<TopicBody, 'tabs'> &
    Partial<Pick<TopicProjection, 'autonomy' | 'pinned' | 'premise'>>;
  const goal = storedGoal(document);
  const topic: TopicPreviousRead['topic'] = {
    title: stored.title,
    premise: stored.why,
    context: stored.context,
    tabs: document.tabs,
    ...(document.autonomy === undefined ? {} : { autonomy: document.autonomy }),
    pinned: document.pinned ?? [],
  };
  return {
    id,
    etag: etagOf(id, found.v),
    of: etagOf(id, row.version),
    at: found.at,
    ...(goal === undefined ? {} : { goal }),
    topic,
  };
};

/** The previous version of an agenda (it names the topic the agenda is on, which a rewrite never moves). */
export const previousAgenda = (row: AskDb, topic: number, rows: readonly unknown[]): AgendaPreviousRead | undefined => {
  const found = rows[0] as BodyRow | undefined;
  if (found === undefined) return undefined;
  const stored = JSON.parse(found.content_json) as Stored;
  const document = stored.document as Pick<AgendaBody, 'whereWeAre' | 'links'> & {
    readonly rounds: readonly AgendaRound[];
    readonly page?: AgendaPreviousRead['page'];
  };
  const id = idText(row.id);
  return {
    id,
    etag: etagOf(id, found.v),
    of: etagOf(id, row.version),
    at: found.at,
    agenda: {
      title: stored.title,
      topic: idText(topic),
      premise: stored.why,
      context: stored.context,
      whereWeAre: document.whereWeAre,
      rounds: document.rounds,
      links: document.links,
    },
    ...(document.page === undefined ? {} : { page: document.page }),
  };
};
