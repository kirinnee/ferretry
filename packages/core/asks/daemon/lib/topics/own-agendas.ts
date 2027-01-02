/**
 * THE ITEMS A FERRET RAISED THAT STILL NEED IT, each with the topic it stands on (`fy agenda all`, which finds an item that no topic
 * read holds): the open ones, Requests among them (a Request is the question that blocks the ferret), and the latest ones the owner
 * ANSWERED that the ferret has not closed with a result yet, so that with topics off a ferret does not lose his answer after a
 * compaction. A Got it he pressed is not one: every item a ferret finishes with `done --result` becomes a Got it, and listing it would put it
 * before him again and push his real answers off the 20. An item that is its own topic, or has none, comes with no `topic`.
 */

import type { AskId, HeldTopic, HeldWork, TopicRead } from '../../../contract/v2/index.ts';
import { idText } from '../store/rows.ts';
import { MAX_OPEN_PER_FERRET } from '../store/statements.ts';
import { STANDING_OF_SQL } from '../../find/plans.ts';
import { type TopicsContext, topicsOff } from './context.ts';
import { withoutDeleted } from './deleting.ts';
import { joinsOfRead } from './joining-items.ts';
import { STANDS_MARKS } from './standing-items.ts';
import { readTopic, topics as topicRows } from './reads.ts';
import { numberOf } from './service-parts.ts';

/** The most answered items one read gives (newest first). */
const OWN_ANSWERED_LISTED = 20;

export interface OwnAgenda {
  readonly id: AskId;
  readonly title: string;
  readonly state: 'open' | 'answered';
  readonly waiting: string;
  /** When it was raised (open), or when the owner answered it. */
  readonly at: string;
  /** The topic it stands on; left out when it stands on none (or is its own topic). */
  readonly topic?: AskId;
  /** The topic is another ferret's, so no topic of this ferret's own holds the item. */
  readonly onTheirs?: true;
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
  readonly on_theirs: number;
}

const SELECT =
  "SELECT a.id, a.title, a.waiting, COALESCE(a.closed_at, a.raised_at) AS at, o.topic_id, r.ask_id IS NOT NULL AS is_request, (t.kind IS 'topic' AND t.raised_by IS 'agent' AND t.raiser IS NOT a.raiser AND t.from_ferret IS NOT a.raiser) AS on_theirs FROM asks a JOIN ask_objects o ON o.ask_id = a.id LEFT JOIN ask_requests r ON r.ask_id = a.id LEFT JOIN asks t ON t.id = o.topic_id WHERE a.kind = 'agenda' AND a.raised_by = 'agent' AND a.raiser = ?";
const OPEN = `${SELECT} AND a.state = 'open' ORDER BY a.id DESC LIMIT ?`;
const ANSWERED = `${SELECT} AND a.state = 'answered' AND a.close_reason IS NULL AND o.action IS NOT 'got-it' ORDER BY a.closed_at DESC, a.id DESC LIMIT ?`;

const itemOf = (row: Row, state: OwnAgenda['state']): OwnAgenda => ({
  id: idText(row.id),
  title: row.title,
  state,
  waiting: row.waiting,
  at: row.at,
  ...(row.topic_id === null || row.topic_id === row.id ? {} : { topic: idText(row.topic_id) }),
  ...(row.on_theirs === 1 ? { onTheirs: true as const } : {}),
  ...(row.is_request === 1 ? { request: true as const } : {}),
});

/** The open items `by` raised, newest first, then the latest answered ones the ferret has not closed, newest first. */
export async function ownAgendas(ctx: TopicsContext, by: string): Promise<readonly OwnAgenda[]> {
  const { store } = ctx.deps;
  const open = await store.rows<Row>({ sql: OPEN, params: [by, MAX_OPEN_PER_FERRET] });
  const answered = await store.rows<Row>({ sql: ANSWERED, params: [by, OWN_ANSWERED_LISTED] });
  return [...open.map(row => itemOf(row, 'open')), ...answered.map(row => itemOf(row, 'answered'))];
}

/** The most questions of its own that stand with another ferret's one read names. */
const OWN_STANDING = 20;

/** A question of the ferret that the owner is asked on another ferret's item: neither open nor answered, so no list of its own holds it. */
interface OwnStanding {
  readonly id: AskId;
  readonly title: string;
  /** The item it is asked on, and whose that is. */
  readonly with: AskId;
  readonly of: string;
}

/** The questions `by` asks with another ferret's open one, the newest first. */
export async function ownStanding(ctx: TopicsContext, by: string): Promise<readonly OwnStanding[]> {
  const { store, nameOf } = ctx.deps;
  const rows = await store.rows<{ id: number }>({ sql: STANDING_OF_SQL, params: [STANDS_MARKS, by, OWN_STANDING] });
  const found = await Promise.all(
    rows.map(async ({ id }) => {
      const mine = await store.ask(id);
      const end = mine === undefined ? undefined : (await joinsOfRead(ctx, mine)).joinedInto;
      const other = end === undefined ? undefined : await store.ask(numberOf(end));
      if (mine === undefined || other === undefined) return [];
      const name = other.from_ferret === null ? undefined : await nameOf?.(other.from_ferret).catch(() => undefined);
      return [{ id: idText(id), title: mine.title, with: idText(other.id), of: name ?? 'another ferret' }];
    }),
  );
  return found.flat();
}

/** The most open topics one read gives back whole: the page that asks lists a dozen and names the rest. */
const OWN_TOPICS_READ = 50;

interface OwnTopics {
  /** Each open topic the ferret raised or leads, exactly as a topic read gives it. */
  readonly topics: readonly TopicRead[];
  /** Topics that were found but whose read failed: named, never allowed to take the others with them. */
  readonly unread: readonly { readonly id: AskId; readonly title: string }[];
  /** The ferret has more own topics than are read (more than the cap): the walk of the list stops as soon as that is known. */
  readonly more: boolean;
}

/**
 * The open topics a ferret raised or leads, each read the way `GET /v1/topics/:id` reads it (the same core function: the open and
 * answered items on it, others' too, the counts, `moreClosed`). `undefined` while topics are off: the answer then leaves the field out.
 */
export async function ownTopics(ctx: TopicsContext, by: string): Promise<OwnTopics | undefined> {
  if (topicsOff(ctx)) return undefined;
  const mine: { id: AskId; title: string }[] = [];
  let cursor: string | undefined;
  // The list is walked a page at a time until the ferret's own topics are more than are read: no more pages are needed to say "more".
  for (;;) {
    const page = await topicRows(ctx, 'asks', { limit: 200, ...(cursor === undefined ? {} : { cursor }) });
    for (const row of page.rows) if (row.from === by || row.raiser === by) mine.push({ id: row.id, title: row.title });
    if (mine.length > OWN_TOPICS_READ || page.next === null || page.next === undefined) break;
    cursor = page.next;
  }
  const more = mine.length > OWN_TOPICS_READ;
  const topics: TopicRead[] = [];
  const unread: { id: AskId; title: string }[] = [];
  for (const row of mine.slice(0, OWN_TOPICS_READ)) {
    const read = await readTopic(ctx, row.id, { existing: false }).catch(() => undefined);
    if (read === undefined) unread.push(row);
    else topics.push(read);
  }
  return { topics, unread, more };
}

/** The most open topics of one ferret one read of rows gives. */
const HELD_TOPICS = 500;

const HELD_TOPICS_SQL = `SELECT a.id AS id, a.title AS title,
  MAX(o.updated_at, COALESCE((SELECT MAX(MAX(own.updated_at, COALESCE(item.closed_at, ''))) FROM ask_objects own JOIN asks item ON item.id = own.ask_id
    WHERE own.topic_id = a.id AND own.ask_id <> a.id), '')) AS changed,
  (SELECT COUNT(*) FROM ask_objects own JOIN asks item ON item.id = own.ask_id
    WHERE own.topic_id = a.id AND own.ask_id <> a.id AND item.state = 'open') AS open_items
  FROM asks a JOIN ask_objects o ON o.ask_id = a.id
  WHERE a.kind = 'topic' AND a.state = 'open' AND (a.raiser = ? OR a.from_ferret = ?) ORDER BY a.id DESC LIMIT ?`;

/** The open topics of `by` as rows, newest first: what a list of everything it holds needs, without opening one document. */
async function heldTopics(ctx: TopicsContext, by: string): Promise<{ topics: readonly HeldTopic[]; more: boolean }> {
  const rows = await ctx.deps.store.rows<{ id: number; title: string; changed: string; open_items: number }>({
    sql: HELD_TOPICS_SQL,
    params: [by, by, HELD_TOPICS + 1],
  });
  const listed = rows
    .slice(0, HELD_TOPICS)
    .map(row => ({ id: idText(row.id), title: row.title, updatedAt: row.changed, openItems: row.open_items }));
  return { topics: (await withoutDeleted(ctx, { rows: listed })).rows, more: rows.length > HELD_TOPICS };
}

/** Everything a ferret holds here, as rows: its open and answered items, those asked with another ferret's, and its topics. */
export async function heldWork(ctx: TopicsContext, by: string): Promise<HeldWork> {
  const [items, standing, held] = await Promise.all([
    ownAgendas(ctx, by),
    ownStanding(ctx, by),
    topicsOff(ctx) ? undefined : heldTopics(ctx, by),
  ]);
  return {
    items: items.map(({ id, title, state, waiting, at }) => ({ id, title, state, waiting, at })),
    standing: standing.map(({ id, title, of }) => ({ id, title, of })),
    ...(held === undefined ? {} : { topics: held.topics, ...(held.more ? { moreTopics: true as const } : {}) }),
  };
}
