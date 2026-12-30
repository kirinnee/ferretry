/**
 * WHERE AN ACT STANDS (contract/v2/hung.ts), in SQL. NO TABLE OF ITS OWN: an older program would call a store with one more table damaged. The
 * key ledger (`raise_keys`: who, key, ask) holds it under names no caller can have. An older program reads none of them: there a question on an
 * item is a question alone, as it always was.
 *
 *   #offered  `<ferret>/<kind>/<thing>`        → the OPEN question about it. Written by its raiser with the question, gone when it is over. One row for each
 *             ferret whose item may have it: the one that leads the thing, and those above it.
 *   #on       `<question>`                     → the item it stands on. Stays when the question is over: history.
 *   #holds    `<item>/<question>/<offer key>`  → the question. The same the other way round, for a read of the item.
 *   #rests    `<question>`                     → itself. The person wrote to the item and its ferret has not answered yet.
 *   #inner    `<question>`                     → itself. It is seen on an item only: while it waits and stands on none, no list, count, chat or push has it.
 *   #shows    `<item>/<Request>`              → a Request the item shows and that WAITS. The Request is moved nowhere: it keeps its row, its window and its buzz.
 *             Only so that a waiting one is counted on the item, and no Got it is taken for it.
 *
 * EVERY COMMIT of the store carries {@link settleHung} for each ask it changes, in its own transaction: so a question is let go in the same write that
 * closes its item, and stands on an item in the same write that shows it, whichever door the write came through.
 */
import type { Statement } from '@ferretry/kernel/worker-db';
import { REQUEST_ROW_SQL } from '../../../contract/v2/request-rows.ts';
import { chatOfSql } from '../chats/statements.ts';
import type { Plan } from '../store/queries.ts';

const OFFERED = '#offered';
const ON = '#on';
const HOLDS = '#holds';
const RESTS = '#rests';
const INNER = '#inner';
const SHOWS = '#shows';

/** The task in an offer key: what follows the ferret and the kind. `w` is the ledger row, `s` the item of that ferret. */
const TASK_OF_OFFER = `substr(w.raise_key, length(s.from_ferret) + 2 + instr(substr(w.raise_key, length(s.from_ferret) + 2), '/'))`;

/** What an item shows in a tab, as offer keys: only an agenda its ferret wrote itself. `item` is SQL for its id. */
const shownInTab = (item: string): string =>
  `SELECT s.from_ferret || '/' || CASE WHEN t.type = 'object' THEN json_extract(t.value, '$.fromWork') END || '/' || CASE WHEN t.type = 'object' THEN json_extract(t.value, '$.task') END
   FROM asks s JOIN ask_objects so ON so.ask_id = s.id, json_each(CASE WHEN json_valid(so.body_json) THEN so.body_json ELSE '{}' END, '$.page.tabs') t
   WHERE s.id = ${item} AND s.kind = 'agenda' AND s.raised_by = 'agent' AND t.type = 'object' AND json_extract(CASE WHEN t.type = 'object' THEN t.value END, '$.fromWork') IS NOT NULL`;

/** The body of an item its ferret wrote, as a page: `s` is its row. One without a page has no place for a button. */
const PAGE_ITEM = `s.kind = 'agenda' AND s.raised_by = 'agent' AND json_type(CASE WHEN json_valid(so.body_json) THEN so.body_json ELSE '{}' END, '$.page') = 'object'`;
const LINKED = `CASE WHEN json_valid(so.body_json) THEN so.body_json ELSE '{}' END, '$.links.tasks'`;

/**
 * What an item is ABOUT, as offer keys: the plan and the design of each task it links and, where it links none, those of the ONE task its words name as
 * `&F12`. A ferret that names the task has said where the yes belongs: beside such an item a second one would ask the same thing again.
 */
const about = (item: string): string =>
  `SELECT s.from_ferret || '/' || k.kind || '/' || l.value FROM asks s JOIN ask_objects so ON so.ask_id = s.id, json_each(${LINKED}) l, (SELECT 'spec' AS kind UNION ALL SELECT 'design') k
   WHERE s.id = ${item} AND ${PAGE_ITEM} AND l.type = 'text'
   UNION ALL
   SELECT w.raise_key FROM asks s JOIN ask_objects so ON so.ask_id = s.id
     JOIN raise_keys w ON w.raiser = '${OFFERED}' AND w.raise_key > s.from_ferret || '/' AND w.raise_key < s.from_ferret || '0'
   WHERE s.id = ${item} AND ${PAGE_ITEM} AND coalesce(json_array_length(${LINKED}), 0) = 0
     AND s.title || ' ' || so.body_json GLOB '*&' || ${TASK_OF_OFFER} || '[^0-9]*' AND replace(s.title || ' ' || so.body_json, '&' || ${TASK_OF_OFFER}, '&_') NOT GLOB '*&[BFIC_][0-9]*'`;

/** Everything an item can hold the yes to: what it shows, and what it is about. */
const shown = (item: string): string => `${shownInTab(item)} UNION ALL ${about(item)}`;

/** Which of a ferret's items has the yes, of several that could: the one with the tab, then the one about the fewest tasks, then the newest. `i` is its row. */
const nearestFirst = (offer: string): string =>
  `${offer} IN (${shownInTab('i.id')}) DESC, (SELECT coalesce(json_array_length(${LINKED}), 0) FROM ask_objects so WHERE so.ask_id = i.id), i.id DESC`;

/** The questions an item holds: `h` is the ledger row. A range of the primary key ('0' follows '/'). */
const held = (item: string): string =>
  `h.raiser = '${HOLDS}' AND h.raise_key > ${item} || '/' AND h.raise_key < ${item} || '0'`;
const heldKey = (item: string, question: string, offer: string): string =>
  `${item} || '/' || printf('%012d', ${question}) || '/' || ${offer}`;
/** The offer key inside a `#holds` key: after the item, a slash, twelve digits and a slash. */
const offerOf = (key: string, item: string): string => `substr(${key}, length(${item}) + 15)`;

/**
 * Whether the row of `asks` stands on an item: false (never NULL) for every other, so `NOT` is safe. THE ONE RULE of every list. A question that still waits
 * counts only while its item is there: one whose item an older program closed is seen at once, not only after the next sweep. One that is seen on an item only
 * counts as long as it waits.
 */
export const onItemSql = (ask: string): string =>
  `(EXISTS (SELECT 1 FROM raise_keys hung CROSS JOIN asks act ON act.id = ${ask} LEFT JOIN asks host ON host.id = hung.ask_id
    WHERE hung.raiser = '${ON}' AND hung.raise_key = CAST(${ask} AS TEXT) AND (act.state <> 'open' OR host.state IN ('open', 'answered')))
    OR EXISTS (SELECT 1 FROM raise_keys inn CROSS JOIN asks own ON own.id = inn.ask_id
    WHERE inn.raiser = '${INNER}' AND inn.raise_key = CAST(${ask} AS TEXT) AND own.state = 'open'))`;
export const HUNG_ROW_SQL = onItemSql('asks.id');

/** The Requests an item shows that wait: `s` is the ledger row. */
const showing = (item: string): string =>
  `s.raiser = '${SHOWS}' AND s.raise_key > ${item} || '/' AND s.raise_key < ${item} || '0'`;
const openShownSql = (item: string): string =>
  `(SELECT count(*) FROM raise_keys s JOIN asks sq ON sq.id = s.ask_id WHERE ${showing(item)} AND sq.state = 'open')`;

/** How many yeses wait on an item, resting ones and the Requests it shows too: what a list says beside it, and why no Got it stands there. */
export const openActsSql = (item: string): string =>
  `((SELECT count(*) FROM raise_keys h JOIN asks q ON q.id = h.ask_id WHERE ${held(item)} AND q.state = 'open') + ${openShownSql(item)})`;

/**
 * Changes nothing, and fails when a yes that waits would hang on this item: the plan or the design of a task it is about. Asked in the commit that makes
 * the item, before the ledger has a row for it.
 */
export const carriesNoYes = (item: number): Statement => ({
  sql: `UPDATE asks SET version = version WHERE id = ?1 AND NOT EXISTS (
          SELECT 1 FROM raise_keys f JOIN asks q ON q.id = f.ask_id WHERE f.raiser = '${OFFERED}' AND q.state = 'open' AND f.raise_key IN (${shown('?1')}))`,
  params: [item],
  expectChanges: 1,
});

/** How many of them wait on this one item. */
export const planOpenActs = (item: number): Plan => ({ sql: `SELECT ${openActsSql('?1')} AS n`, params: [item] });

/** The number a tab shows, over `json_each(…) t`. */
const TAB_REQUEST = `CAST(substr(json_extract(CASE WHEN t.type = 'object' THEN t.value ELSE '{}' END, '$.fromRequest'), 2) AS INTEGER)`;
const tabsOf = (body: string): string =>
  `json_each(CASE WHEN json_valid(${body}) THEN ${body} ELSE '{}' END, '$.page.tabs') t`;

/** The items that show a Request while it waits: read before a write, so that they are marked as changed with it. */
export const planShowingRequest = (request: number): Plan => ({
  sql: `SELECT CAST(substr(raise_key, 1, instr(raise_key, '/') - 1) AS INTEGER) AS id FROM raise_keys WHERE raiser = '${SHOWS}' AND ask_id = ?1 LIMIT 50`,
  params: [request],
});

/** One Request an item shows, as the store holds it. */
export interface ShownDb {
  readonly id: number;
  readonly state: string;
  readonly raiser: string;
  readonly raise_key: string | null;
  readonly closed_at: string | null;
  readonly close_reason: string | null;
  readonly answered_by: string | null;
  readonly answer_json: string | null;
  /** The options the Request names as a yes, as JSON. */
  readonly yes: string | null;
}

const REQUEST_JSON = `CASE WHEN json_valid(r.request_json) THEN r.request_json ELSE '{}' END`;
/** What an item shows, in its own order, over ones too. */
export const planShown = (item: number): Plan => ({
  sql: `SELECT q.id, q.state, q.raiser, q.raise_key, q.closed_at, q.close_reason, q.answered_by, q.answer_json,
          coalesce(json_extract(${REQUEST_JSON}, '$.yes'), CASE WHEN json_extract(${REQUEST_JSON}, '$.match.yes') IS NOT NULL THEN json_array(json_extract(${REQUEST_JSON}, '$.match.yes')) END) AS yes
        FROM ask_objects so CROSS JOIN ${tabsOf('so.body_json')} CROSS JOIN asks q ON q.id = ${TAB_REQUEST} LEFT JOIN ask_requests r ON r.ask_id = q.id
        WHERE so.ask_id = ?1 ORDER BY t.key LIMIT 50`,
  params: [item],
});

/**
 * Puts the Requests ask `id` touches where they belong. It is a Request that is over: the items that showed it count it no more, and stay where they are: only
 * the Request was answered (or ran out, or was taken back), not the words of the item read. It is an item: it counts what it shows now and what of it waits.
 */
function settleShown(id: number): Statement[] {
  return [
    {
      sql: `DELETE FROM raise_keys WHERE raiser = '${SHOWS}' AND ask_id = ?1 AND EXISTS (SELECT 1 FROM asks o WHERE o.id = ?1 AND o.state <> 'open')`,
      params: [id],
    },
    { sql: `DELETE FROM raise_keys AS s WHERE ${showing('?1')}`, params: [id] },
    {
      sql: `INSERT INTO raise_keys (raiser, raise_key, ask_id) SELECT '${SHOWS}', i.id || '/' || printf('%012d', q.id), q.id
              FROM asks i JOIN ask_objects io ON io.ask_id = i.id CROSS JOIN ${tabsOf('io.body_json')} CROSS JOIN asks q ON q.id = ${TAB_REQUEST}
              WHERE i.id = ?1 AND i.kind = 'agenda' AND i.raised_by = 'agent' AND i.state IN ('open', 'answered') AND q.state = 'open'
            ON CONFLICT (raiser, raise_key) DO NOTHING`,
      params: [id],
    },
  ];
}

/** The row of `asks` is an item that only tells: nothing of its own is left to answer. */
const GOT_IT_ITEM = `EXISTS (SELECT 1 FROM ask_objects o WHERE o.ask_id = asks.id AND o.action = 'got-it' AND json_extract(CASE WHEN json_valid(o.body_json) THEN o.body_json ELSE '{}' END, '$.page.type') IS NOT 'todo')`;

export const insertOffers = (
  offer: {
    readonly ferret: string;
    readonly also: readonly string[];
    readonly kind: string;
    readonly thing: string;
    readonly inner: boolean;
  },
  question: number,
): readonly Statement[] => [
  ...[...new Set([offer.ferret, ...offer.also])].map(ferret => ({
    sql: `INSERT INTO raise_keys (raiser, raise_key, ask_id) VALUES ('${OFFERED}', ?, ?) ON CONFLICT (raiser, raise_key) DO UPDATE SET ask_id = excluded.ask_id`,
    params: [`${ferret}/${offer.kind}/${offer.thing}`, question],
  })),
  ...(offer.inner
    ? [
        {
          sql: `INSERT INTO raise_keys (raiser, raise_key, ask_id) VALUES ('${INNER}', ?, ?) ON CONFLICT (raiser, raise_key) DO NOTHING`,
          params: [String(question), question],
        },
      ]
    : []),
];

/** The offers of one question, as they stand. */
export const planOffersOf = (question: number): Plan => ({
  sql: `SELECT raise_key AS key FROM raise_keys WHERE raiser = '${OFFERED}' AND ask_id = ?1 LIMIT 50`,
  params: [question],
});

/** Other ferrets lead the work now: the offers are written anew, and the item of a ferret that is none of them lets go of the question, which rests no more. */
export function offerAnew(
  offer: Omit<Parameters<typeof insertOffers>[0], 'inner'>,
  question: number,
): readonly Statement[] {
  const theirs = JSON.stringify([offer.ferret, ...offer.also]);
  const left = `EXISTS (SELECT 1 FROM raise_keys o JOIN asks i ON i.id = o.ask_id WHERE o.raiser = '${ON}' AND o.raise_key = CAST(?1 AS TEXT) AND i.from_ferret NOT IN (SELECT value FROM json_each(?2)))`;
  return [
    {
      sql: `UPDATE asks SET about_kind = 'ferret', about_ref = ?2 WHERE id = ?1 AND state = 'open'`,
      params: [question, offer.ferret],
      expectChanges: 1,
    },
    {
      sql: `DELETE FROM raise_keys WHERE raiser = '${RESTS}' AND raise_key = CAST(?1 AS TEXT) AND ${left}`,
      params: [question, theirs],
    },
    { sql: `DELETE FROM raise_keys WHERE raiser = '${HOLDS}' AND ask_id = ?1 AND ${left}`, params: [question, theirs] },
    {
      sql: `DELETE FROM raise_keys WHERE raiser = '${ON}' AND raise_key = CAST(?1 AS TEXT) AND ${left}`,
      params: [question, theirs],
    },
    { sql: `DELETE FROM raise_keys WHERE raiser = '${OFFERED}' AND ask_id = ?1`, params: [question] },
    ...insertOffers({ ...offer, inner: false }, question),
  ];
}

/** The questions of an item that changed hands may move to another item: they are read before the write, so that they are placed again in it. */
export const planHeldOpen = (item: number): Plan => ({
  sql: `SELECT h.ask_id AS id FROM raise_keys h JOIN asks q ON q.id = h.ask_id WHERE ${held('?1')} AND q.state = 'open' LIMIT 200`,
  params: [item],
});

/** The item a question stands on. */
export const planItemOf = (question: number): Plan => ({
  sql: `SELECT ask_id AS id FROM raise_keys WHERE raiser = '${ON}' AND raise_key = CAST(?1 AS TEXT) LIMIT 1`,
  params: [question],
});

/** The questions that are offered and wait, with their key: few, for a row goes when its question is over. */
export const OFFERS: Plan = {
  sql: `SELECT raise_key AS key, ask_id AS id FROM raise_keys WHERE raiser = '${OFFERED}' LIMIT 500`,
  params: [],
};

/** The newest question offered to a ferret that waits and stands on no item: an item of that ferret which names no task may be about it. */
export const planLone = (ferret: string): Plan => ({
  sql: `SELECT substr(f.raise_key, length(?1) + 2) AS thing FROM raise_keys f JOIN asks q ON q.id = f.ask_id AND q.state = 'open'
        WHERE f.raiser = '${OFFERED}' AND f.raise_key > ?1 || '/' AND f.raise_key < ?1 || '0' AND q.about_ref = ?1
          AND NOT EXISTS (SELECT 1 FROM raise_keys o WHERE o.raiser = '${ON}' AND o.raise_key = CAST(f.ask_id AS TEXT)) ORDER BY f.ask_id DESC LIMIT 1`,
  params: [ferret],
});

/**
 * Puts every question that ask `id` touches where it belongs, in this order: what it held and holds no longer is let go; when it is a question that is over,
 * its item goes back to its ferret (only an item that asks nothing else) and its offer ends; then each offered question that stands nowhere goes onto
 * the open item of its ferret that shows its thing, or is about its task ({@link nearestFirst}); a ferret above that one has it only when its own has none. `freed`: the open questions `id` held before this write. `overdue`: let go of them whatever it shows.
 */
export function settleHung(id: number, freed: readonly number[], overdue = false): Statement[] {
  const list = JSON.stringify(freed);
  return [
    {
      sql: `DELETE FROM raise_keys WHERE raiser = '${ON}' AND raise_key IN (
              SELECT CAST(h.ask_id AS TEXT) FROM raise_keys h JOIN asks q ON q.id = h.ask_id
              WHERE ${held('?1')} AND q.state = 'open' AND (?2 = 1 OR NOT EXISTS (SELECT 1 FROM asks i WHERE i.id = ?1 AND i.state IN ('open', 'answered'))
                OR ${offerOf('h.raise_key', '?1')} NOT IN (${shown('?1')})))`,
      params: [id, overdue ? 1 : 0],
    },
    {
      sql: `DELETE FROM raise_keys AS h WHERE ${held('?1')} AND NOT EXISTS (SELECT 1 FROM raise_keys o WHERE o.raiser = '${ON}' AND o.raise_key = CAST(h.ask_id AS TEXT) AND o.ask_id = ?1)`,
      params: [id],
    },
    {
      sql: `UPDATE asks SET waiting = 'ferret' WHERE id = (SELECT ask_id FROM raise_keys WHERE raiser = '${ON}' AND raise_key = CAST(?1 AS TEXT))
              AND state = 'open' AND kind = 'agenda' AND raised_by = 'agent'
              AND EXISTS (SELECT 1 FROM raise_keys f WHERE f.raiser = '${OFFERED}' AND f.ask_id = ?1) AND EXISTS (SELECT 1 FROM asks q WHERE q.id = ?1 AND q.state <> 'open')
              AND ${GOT_IT_ITEM} AND ${openActsSql('asks.id')} = 0`,
      params: [id],
    },
    {
      sql: `DELETE FROM raise_keys WHERE (raiser = '${OFFERED}' OR (raiser IN ('${RESTS}', '${INNER}') AND raise_key = CAST(?1 AS TEXT))) AND ask_id = ?1 AND EXISTS (SELECT 1 FROM asks q WHERE q.id = ?1 AND q.state <> 'open')`,
      params: [id],
    },
    {
      sql: `INSERT INTO raise_keys (raiser, raise_key, ask_id) SELECT '${ON}', CAST(placed.question AS TEXT), placed.item FROM (
              SELECT f.ask_id AS question, f.raise_key = q.about_ref || substr(f.raise_key, instr(f.raise_key, '/')) AS own, (SELECT i.id FROM asks i WHERE i.from_ferret = substr(f.raise_key, 1, instr(f.raise_key, '/') - 1) AND i.state = 'open'
                AND i.kind = 'agenda' AND i.raised_by = 'agent' AND (?3 = 0 OR i.id <> ?1) AND f.raise_key IN (${shown('i.id')}) ORDER BY ${nearestFirst('f.raise_key')} LIMIT 1) AS item
              FROM raise_keys f JOIN asks q ON q.id = f.ask_id
              WHERE f.raiser = '${OFFERED}' AND q.state = 'open' AND NOT EXISTS (SELECT 1 FROM raise_keys o WHERE o.raiser = '${ON}' AND o.raise_key = CAST(f.ask_id AS TEXT))
                AND (f.ask_id = ?1 OR f.ask_id IN (SELECT value FROM json_each(?2)) OR f.raise_key IN (${shown('?1')}))) placed WHERE placed.item IS NOT NULL ORDER BY placed.own DESC, placed.item DESC
            ON CONFLICT (raiser, raise_key) DO NOTHING`,
      params: [id, list, overdue ? 1 : 0],
    },
    // Two questions about one thing can wait for a moment (its raiser fell between asking for the new version and closing the old one): the item keeps the newer.
    // `#on` first: the older is found through its `#holds`.
    {
      sql: `DELETE FROM raise_keys WHERE raiser = '${ON}' AND raise_key IN (${ELDER('CAST(h.ask_id AS TEXT)')})`,
      params: [id],
    },
    {
      sql: `DELETE FROM raise_keys WHERE raiser = '${HOLDS}' AND raise_key IN (${ELDER('h.raise_key')})`,
      params: [id],
    },
    // A question that comes onto an item wakes it, whether it sleeps or is on Later.
    {
      sql: `UPDATE asks SET waiting = 'owner', snoozed_until = NULL WHERE state = 'open' AND id IN (${FRESH('o.ask_id')})`,
      params: [],
    },
    {
      sql: `INSERT INTO raise_keys (raiser, raise_key, ask_id) ${FRESH(`'${HOLDS}', ${heldKey('o.ask_id', 'f.ask_id', 'f.raise_key')}, f.ask_id`)} ON CONFLICT (raiser, raise_key) DO NOTHING`,
      params: [],
    },
    ...settleShown(id),
  ];
}

/** The open item of the offer's ferret that shows its thing: where {@link settleHung} puts it. */
export const planShowing = (key: string): Plan => ({
  sql: `SELECT i.id FROM asks i WHERE i.from_ferret = substr(?1, 1, instr(?1, '/') - 1) AND i.state = 'open' AND i.kind = 'agenda' AND i.raised_by = 'agent' AND ?1 IN (${shown('i.id')}) ORDER BY ${nearestFirst('?1')} LIMIT 1`,
  params: [key],
});

/** The offers a write itself makes. */
export const offersIn = (
  statements: readonly Pick<Statement, 'sql' | 'params'>[],
): readonly { readonly key: string; readonly id: number }[] =>
  statements.flatMap(({ sql, params = [] }) =>
    sql.startsWith(`INSERT INTO raise_keys (raiser, raise_key, ask_id) VALUES ('${OFFERED}'`)
      ? [{ key: String(params[0]), id: Number(params[1]) }]
      : [],
  );

/** The older open questions about the same thing, on the item that question ?1 stands on. */
function ELDER(column: string): string {
  return `SELECT ${column} FROM raise_keys o JOIN raise_keys f ON f.raiser = '${OFFERED}' AND f.ask_id = ?1 JOIN raise_keys h ON ${held('o.ask_id')} JOIN asks q ON q.id = h.ask_id
    WHERE o.raiser = '${ON}' AND o.raise_key = CAST(?1 AS TEXT) AND q.state = 'open' AND q.id < ?1 AND ${offerOf('h.raise_key', 'o.ask_id')} = f.raise_key`;
}

/** The offers that were placed in this very transaction: on an item that does not hold them yet, each under the key of that item's ferret. */
function FRESH(columns: string): string {
  return `SELECT ${columns} FROM raise_keys f JOIN raise_keys o ON o.raiser = '${ON}' AND o.raise_key = CAST(f.ask_id AS TEXT) JOIN asks host ON host.id = o.ask_id
    WHERE f.raiser = '${OFFERED}' AND substr(f.raise_key, 1, instr(f.raise_key, '/') - 1) = host.from_ferret AND NOT EXISTS (SELECT 1 FROM raise_keys h WHERE h.raiser = '${HOLDS}' AND h.raise_key = ${heldKey('o.ask_id', 'f.ask_id', 'f.raise_key')})`;
}

/** The person answered the item itself: what still waits on it rests, until its ferret writes again or the person asks for the button. */
export const restHung = (item: number): Statement => ({
  sql: `INSERT INTO raise_keys (raiser, raise_key, ask_id) SELECT '${RESTS}', CAST(h.ask_id AS TEXT), h.ask_id FROM raise_keys h JOIN asks q ON q.id = h.ask_id
        WHERE ${held('?1')} AND q.state = 'open' ON CONFLICT (raiser, raise_key) DO NOTHING`,
  params: [item],
});

/** Its ferret wrote the item again and still shows the thing: the button is back. What it took off goes on resting, wherever it stands then. */
export const wakeHung = (item: number): Statement => ({
  sql: `DELETE FROM raise_keys WHERE raiser = '${RESTS}' AND raise_key IN (SELECT CAST(h.ask_id AS TEXT) FROM raise_keys h WHERE ${held('?1')} AND ${offerOf('h.raise_key', '?1')} IN (${shown('?1')}))`,
  params: [item],
});

/** The person asks for the button of one question now. */
export const showButton = (question: number): Statement => ({
  sql: `DELETE FROM raise_keys WHERE raiser = '${RESTS}' AND raise_key = CAST(?1 AS TEXT)`,
  params: [question],
});

export const planRests = (question: number): Plan => ({
  sql: `SELECT ask_id AS id FROM raise_keys WHERE raiser = '${RESTS}' AND raise_key = CAST(?1 AS TEXT) LIMIT 1`,
  params: [question],
});

export const planInner = (question: number): Plan => ({
  sql: `SELECT ask_id AS id FROM raise_keys WHERE raiser = '${INNER}' AND raise_key = CAST(?1 AS TEXT) LIMIT 1`,
  params: [question],
});

/** One act as the store holds it. */
export interface HeldDb {
  readonly id: number;
  readonly state: string;
  readonly title: string;
  readonly version: number;
  readonly raiser: string;
  readonly raise_key: string | null;
  readonly closed_at: string | null;
  readonly close_reason: string | null;
  readonly answered_by: string | null;
  readonly answer_json: string | null;
  readonly rests: number;
  /** The label of the option that was pressed. */
  readonly label: string | null;
}

/** What stands on an item, the open ones first, each half in the order it was asked; one more than `limit` says that there are more. */
export const planHeld = (item: number, limit: number): Plan => ({
  sql: `SELECT q.id, q.state, q.title, q.version, q.raiser, q.raise_key, q.closed_at, q.close_reason, q.answered_by, q.answer_json,
          EXISTS (SELECT 1 FROM raise_keys r WHERE r.raiser = '${RESTS}' AND r.raise_key = CAST(q.id AS TEXT)) AS rests,
          (SELECT json_extract(p.value, '$.label') FROM ask_objects o, json_each(CASE WHEN json_valid(o.body_json) THEN o.body_json ELSE '{}' END, '$.rounds[#-1].action.options') p
            WHERE o.ask_id = q.id AND p.type = 'object' AND json_extract(CASE WHEN p.type = 'object' THEN p.value END, '$.id') = json_extract(CASE WHEN json_valid(q.answer_json) THEN q.answer_json END, '$.choice') LIMIT 1) AS label
        FROM raise_keys h JOIN asks q ON q.id = h.ask_id WHERE ${held('?1')} ORDER BY q.state <> 'open', q.id LIMIT ?2`,
  params: [item, limit],
});

/**
 * The items whose questions must be looked at again: gone while an older program ran, or answered before `before` with no word of their ferret since. A question
 * is never lost because nobody came back to it.
 */
export const planStray = (before: string): Plan => ({
  sql: `SELECT DISTINCT o.ask_id AS id, i.state = 'answered' AS overdue FROM raise_keys f JOIN raise_keys o ON o.raiser = '${ON}' AND o.raise_key = CAST(f.ask_id AS TEXT)
        LEFT JOIN asks i ON i.id = o.ask_id WHERE f.raiser = '${OFFERED}' AND (i.id IS NULL OR i.state NOT IN ('open', 'answered') OR (i.state = 'answered' AND i.closed_at <= ?1)) LIMIT 100`,
  params: [before],
});
/** The questions that stand alone though an open item would have them: both were there before this program knew that such an item is about the task. */
export const planHomeless: Plan = {
  sql: `SELECT DISTINCT f.ask_id AS id FROM raise_keys f JOIN asks q ON q.id = f.ask_id AND q.state = 'open'
        WHERE f.raiser = '${OFFERED}' AND NOT EXISTS (SELECT 1 FROM raise_keys o WHERE o.raiser = '${ON}' AND o.raise_key = CAST(f.ask_id AS TEXT))
          AND EXISTS (SELECT 1 FROM asks i WHERE i.from_ferret = substr(f.raise_key, 1, instr(f.raise_key, '/') - 1) AND i.state = 'open' AND i.kind = 'agenda' AND i.raised_by = 'agent' AND f.raise_key IN (${shown('i.id')})) LIMIT 100`,
  params: [],
};
/** The open items that ask something themselves and show, in a tab, a plan that waits on them (`topics/one-press.ts`). */
export const ASK_BESIDE: Plan = {
  sql: `SELECT DISTINCT i.id FROM raise_keys f JOIN raise_keys o ON o.raiser = '${ON}' AND o.raise_key = CAST(f.ask_id AS TEXT)
        JOIN asks i ON i.id = o.ask_id JOIN ask_objects b ON b.ask_id = i.id
        WHERE f.raiser = '${OFFERED}' AND i.state = 'open' AND b.action = 'choice' AND instr(b.body_json, '"fromWork":"spec"') > 0 ORDER BY i.id DESC LIMIT 50`,
  params: [],
};
/** The offers whose question is over: an older program answered it. */
export const planSpentOffers: Plan = {
  sql: `SELECT f.ask_id AS id FROM raise_keys f JOIN asks q ON q.id = f.ask_id WHERE f.raiser = '${OFFERED}' AND q.state <> 'open' LIMIT 100`,
  params: [],
};

/**
 * WHOSE A REQUEST IS, the one rule of a ferret's chat, of the items that may show it and of `waiting`: the ferret that raised it, else the ferret it is about, else
 * the one in whose chat the question about a task stands (a watch), else the first ferret that waits on it (a setting it asked for names no other).
 */
const BELONGS_TO = `COALESCE(from_ferret, CASE WHEN about_kind = 'ferret' THEN about_ref END, ${chatOfSql('asks.id')}, (SELECT json_extract(CASE WHEN json_valid(w.request_json) THEN w.request_json ELSE '{}' END, '$.waiting[0]') FROM ask_requests w WHERE w.ask_id = asks.id))`;
/** Whether the ferret `?1` waits on the Request at all (a Request may have several waiting). */
const WAITS_ON_ME = `EXISTS (SELECT 1 FROM ask_requests w, json_each(CASE WHEN json_valid(w.request_json) THEN w.request_json ELSE '{}' END, '$.waiting') j WHERE w.ask_id = asks.id AND j.value = ?1)`;
const MINE = `(${BELONGS_TO} = ?1 OR ${WAITS_ON_ME})`;

/** The Requests of a ferret that wait, the newest first. */
export const planWaitingRequests = (ferret: string): Plan => ({
  sql: `SELECT id FROM asks WHERE state = 'open' AND ${REQUEST_ROW_SQL} AND ${MINE} ORDER BY id DESC LIMIT 9`,
  params: [ferret],
});

/** A Request whose own window is the only place for it: a password, a code, a sign-in. */
const TYPED = `(asks.kind = 'input' OR asks.raiser IN ('vault', 'accounts', 'logins') OR asks.raise_key GLOB 'git-accounts.signed-out:*')`;

/** The Requests of a ferret that wait for a yes and stand on no item, the newest first. */
export const planLoneRequests = (ferret: string): Plan => ({
  sql: `SELECT id, title FROM asks WHERE state = 'open' AND ${REQUEST_ROW_SQL} AND NOT ${TYPED} AND ${BELONGS_TO} = ?1
          AND NOT EXISTS (SELECT 1 FROM raise_keys s WHERE s.raiser = '${SHOWS}' AND s.ask_id = asks.id) ORDER BY id DESC LIMIT 9`,
  params: [ferret],
});

/** The items a ferret wrote itself that wait for the owner and show no Request that waits, the newest first: one of them may be about a Request made just now. */
export const planOwnWaiting = (ferret: string): Plan => ({
  sql: `SELECT a.id, a.title FROM asks a JOIN ask_objects o ON o.ask_id = a.id LEFT JOIN ask_requests r ON r.ask_id = a.id
        WHERE a.raiser = ?1 AND a.state = 'open' AND a.waiting IS NOT 'ferret' AND a.kind = 'agenda' AND a.raised_by = 'agent' AND a.raise_key IS NULL AND r.ask_id IS NULL
          AND json_type(CASE WHEN json_valid(o.body_json) THEN o.body_json ELSE '{}' END, '$.page') IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM raise_keys s WHERE ${showing('a.id')}) ORDER BY a.id DESC LIMIT 4`,
  params: [ferret],
});

/** The ferrets one Request belongs to by the same rule: whose it is, and each that waits on it. */
export const planFerretsOfRequest = (request: number): Plan => ({
  sql: `SELECT ${BELONGS_TO} AS ferret FROM asks WHERE id = ?1 UNION SELECT j.value FROM ask_requests w, json_each(CASE WHEN json_valid(w.request_json) THEN w.request_json ELSE '{}' END, '$.waiting') j WHERE w.ask_id = ?1`,
  params: [request],
});

/** One Request of a ferret, as the store holds it: what an item shows of one, and the words the list adds (its title and when it was raised). */
export interface FerretRequestDb extends ShownDb {
  readonly title: string;
  readonly raised_at: string;
  readonly from_ferret: string | null;
}

/** The Requests that belong to `ferret` (raised by it, about it, or waiting on it), newest first. The machine's own mark decides what a Request is. */
export const planFerretRequests = (ferret: string, limit: number): Plan => ({
  sql: `SELECT q.id, q.state, q.raiser, q.raise_key, q.closed_at, q.close_reason, q.answered_by, q.answer_json, q.title, q.raised_at, q.belongs AS from_ferret,
          coalesce(json_extract(${REQUEST_JSON}, '$.yes'), CASE WHEN json_extract(${REQUEST_JSON}, '$.match.yes') IS NOT NULL THEN json_array(json_extract(${REQUEST_JSON}, '$.match.yes')) END) AS yes
        FROM (SELECT *, ${BELONGS_TO} AS belongs FROM asks WHERE ${REQUEST_ROW_SQL} AND ${MINE} ORDER BY id DESC LIMIT ?2) q
        LEFT JOIN ask_requests r ON r.ask_id = q.id ORDER BY q.id DESC`,
  params: [ferret, limit],
});

/** The Requests among the asks `ids` name, as an item shows each (still open, or how it ended), whether or not they are on any list now. A number that is no Request gives no row. */
export const planRequestEnds = (ids: readonly number[]): Plan => ({
  sql: `SELECT q.id, q.state, q.raiser, q.raise_key, q.closed_at, q.close_reason, q.answered_by, q.answer_json,
          coalesce(json_extract(${REQUEST_JSON}, '$.yes'), CASE WHEN json_extract(${REQUEST_JSON}, '$.match.yes') IS NOT NULL THEN json_array(json_extract(${REQUEST_JSON}, '$.match.yes')) END) AS yes
        FROM (SELECT * FROM asks WHERE ${REQUEST_ROW_SQL} AND id IN (${ids.map((_, at) => `?${at + 1}`).join(', ')})) q
        LEFT JOIN ask_requests r ON r.ask_id = q.id ORDER BY q.id LIMIT ${ids.length}`,
  params: [...ids],
});
