import { createHash } from 'node:crypto';
import type { Statement } from '@ferretry/kernel/worker-db';
import type { TopicBody, RaiseParsed, StoredRequest } from '../../../contract/v2/index.ts';
import { insertRequest } from '../requests/statements.ts';
import type { Plan } from '../store/queries.ts';
import { MAX_VERSIONS, insertAsk, insertKey, pruneVersions } from '../store/statements.ts';
import { summaryOf } from '../store/rows.ts';
import { onItemSql, wakeHung } from '../hung/statements.ts';
import { carryItemKeys } from './item-keys.ts';
import { keepWords } from './keep-words.ts';

/** What the two objects write: the ask row's own columns, and the document the row has no column for. */
export interface ObjectWrite {
  readonly kind: 'topic' | 'agenda';
  readonly title: string;
  readonly premise: string;
  readonly context: string;
  /** The part with no column: a topic's tabs, an agenda's whereWeAre, rounds and links (JSON). */
  readonly document: unknown;
  readonly topicId: number | null;
  readonly urgency: number;
  /** The Request fields of an agenda written as one (E24); none for a topic or an ordinary agenda. */
  readonly request?: StoredRequest;
}

/**
 * The most one topic or agenda may weigh once stored: 768 KiB, three quarters of the 1 MiB a point read may carry back (the worker
 * refuses a larger answer with `too-large`). It is measured on what the store would read back, JSON inside JSON, so quotes and
 * control characters count at their escaped size, and a write that does not fit is refused before it is committed: nothing is ever
 * stored that cannot be read again. A list never reads a document (see {@link planAgendasOf}), so the 256 KiB page cap never meets one.
 */
export const MAX_OBJECT_BYTES = 768 * 1024;

/** The JSON bytes the store's reads of this write would carry: the object row and the version row, each as a one-row answer. */
const storedBytes = (write: ObjectWrite, at: string): number => {
  const body = JSON.stringify(write.document);
  const version = JSON.stringify({
    title: write.title,
    why: write.premise,
    context: write.context,
    document: write.document,
  });
  const object = JSON.stringify([
    { ask_id: 999_999_999_999, topic_id: 999_999_999_999, body_json: body, updated_at: at },
  ]);
  const versioned = JSON.stringify([{ v: MAX_VERSIONS, at, summary: summaryOf(write.premise), content_json: version }]);
  return Math.max(Buffer.byteLength(object), Buffer.byteLength(versioned));
};

/** The sentence a write too large to read back is refused with, or `undefined`. */
export const sizeProblem = (write: ObjectWrite, at: string): string | undefined => {
  const bytes = storedBytes(write, at);
  return bytes <= MAX_OBJECT_BYTES
    ? undefined
    : `this ${write.kind} would weigh ${Math.ceil(bytes / 1024)} KiB once stored and one may weigh at most ${MAX_OBJECT_BYTES / 1024} KiB: shorten it`;
};

/** The type of an agenda's current action (the last round's), kept in a column so a list never reads a document. */
const actionOf = (write: ObjectWrite): string | null =>
  write.kind === 'agenda'
    ? ((write.document as { rounds: readonly { action: { type: string } }[] }).rounds.at(-1)?.action.type ?? null)
    : null;

/**
 * The document as the hash sees it: WITHOUT its `page`. The build before the item page hashes its own put (no page) against this hash, so a file
 * that says what the item says must hash the same in both builds, or it would write a version for nothing and drop the page and his ticks.
 * The page is compared on its own (`pageChanged`, without ticks) by whoever writes an item.
 */
const withoutPage = (document: unknown): unknown => {
  if (typeof document !== 'object' || document === null || !('page' in document)) return document;
  const { page: _page, ...rest } = document as { readonly page: unknown };
  return rest;
};

/** The hash a whole write is compared by: an identical document is a no-op (no version, whatever its etag). */
export const wordingOfObject = (write: ObjectWrite): string =>
  createHash('sha256')
    .update(
      JSON.stringify([
        write.kind,
        write.title,
        write.premise,
        write.context,
        withoutPage(write.document),
        write.topicId,
      ]),
    )
    .digest('hex');

const asRaise = (
  write: ObjectWrite,
  who: { readonly from?: string; readonly about?: string; readonly raisedBy: 'human' | 'agent' | 'daemon' },
): RaiseParsed => ({
  kind: write.kind,
  title: write.title,
  why: write.premise,
  ...(write.context === '' ? {} : { context: write.context }),
  urgency: write.urgency,
  about: who.about === undefined ? { kind: 'machine' } : { kind: 'ferret', ref: who.about },
  ...(who.from === undefined ? {} : { from: who.from }),
  raisedBy: who.raisedBy,
});

/**
 * A new topic or agenda: the ask row (the one INSERT every ask has, so the per-ferret cap of open asks applies to an agenda and
 * never to a topic), the wording the whole-write compares, the topic's resting turn (a topic is nobody's to answer) and the document.
 */
export function insertObject(input: {
  readonly id: number;
  readonly write: ObjectWrite;
  readonly raiser: string;
  readonly from?: string;
  /** The ferret whose work it is about, where a part of the program raises it: its chat has it. NEVER `from`: that would let its lead answer it. */
  readonly about?: string;
  readonly raisedBy: 'human' | 'agent' | 'daemon';
  readonly at: string;
  /** The raise key this object is found by (a one-off request's), unique per raiser. */
  readonly raiseKey?: string;
  /** The same commit closes it: it is made standing with an item of another ferret. */
  readonly closesAtOnce?: boolean;
}): Statement[] {
  const { id, write, at } = input;
  return [
    insertAsk({
      id,
      input: asRaise(write, input),
      raiser: input.raiser,
      raiseKey: input.raiseKey ?? null,
      at,
      closesAtOnce: input.closesAtOnce,
    }),
    {
      sql: 'UPDATE asks SET wording = ?, waiting = ? WHERE id = ?',
      params: [wordingOfObject(write), write.kind === 'topic' ? 'ferret' : 'owner', id],
      expectChanges: 1,
    },
    {
      sql: 'INSERT INTO ask_objects (ask_id, topic_id, body_json, updated_at, action) VALUES (?, ?, ?, ?, ?)',
      params: [id, write.topicId, JSON.stringify(write.document), at, actionOf(write)],
      expectChanges: 1,
    },
    ...(write.request === undefined ? [] : [insertRequest(id, write.request)]),
    ...versionOf(id, 1, at, write, input.from ?? input.raiser),
    ...(input.raiseKey === undefined ? [] : [insertKey(input.raiser, input.raiseKey, id)]),
  ];
}

/**
 * What a topic keeps about the topics joined into it, copied from the version before onto the one just written (nothing when there is none):
 * the list of them (`joinedFrom`) and when the owner last spoke about its word (`wordSpokenAt`).
 */
const carryJoinKeys = (id: number, version: number): Statement[] =>
  ['joinedFrom', 'wordSpokenAt'].map(key => {
    const before = `(SELECT p.content_json -> '$.${key}' FROM ask_versions p
                  WHERE p.ask_id = ? AND p.v < ? AND json_valid(p.content_json) ORDER BY p.v DESC LIMIT 1)`;
    return {
      sql: `UPDATE ask_versions SET content_json = json_set(content_json, '$.${key}', json(${before}))
          WHERE ask_id = ? AND v = ? AND ${before} IS NOT NULL`,
      params: [id, version, id, version, id, version],
    };
  });

/** The words of one version (what the Log reads: an old premise moves there when the topic is rewritten). */
function versionOf(
  id: number,
  version: number,
  at: string,
  write: ObjectWrite,
  by: string,
  /** The program wrote it (a join, a tab that comes off): it stands in the version, so no reader takes it for a write of the item's own ferret. */
  program = false,
): Statement[] {
  return [
    {
      sql: 'INSERT INTO ask_versions (ask_id, v, at, summary, content_json) VALUES (?, ?, ?, ?, ?)',
      params: [
        id,
        version,
        at,
        summaryOf(write.premise),
        JSON.stringify({
          title: write.title,
          why: write.premise,
          context: write.context,
          document: write.document,
          ...(write.kind === 'agenda' ? { by } : {}),
          ...(write.kind === 'agenda' && program ? { program: true } : {}),
        }),
      ],
    },
    // The topics joined into a topic are named in its newest row (`joinedFrom`); every version written after carries the list on.
    ...(write.kind === 'topic' ? carryJoinKeys(id, version) : carryItemKeys(id, version)),
    // An agenda keeps what was said on it (History); a topic's old pages are only good for "What changed".
    ...(write.kind === 'agenda' ? keepWords(id) : [pruneVersions(id)]),
  ];
}

/**
 * The whole write of an existing object: the row, the document and a new version, only when nobody moved it first. `reopen` brings
 * back what was parked: an archived topic is open again, and an answered agenda whose thread moved on is open again, waiting for whoever
 * `turn` says (`new-need.ts`): its owner when the new round asks something, its ferret when it does not.
 */
export function rewriteObject(input: {
  readonly id: number;
  readonly version: number;
  readonly write: ObjectWrite;
  readonly reopen: boolean;
  /** Whose turn an agenda is from now on; absent: a reopened one is its owner's, any other keeps its turn. */
  readonly turn?: 'owner' | 'ferret' | undefined;
  readonly at: string;
  /** Who writes it. */
  readonly by: string;
  /** The program writes it (a join), not its ferret: a button that rests until the ferret answered goes on resting. */
  readonly rests?: true;
}): Statement[] {
  const { id, version, write, at } = input;
  // A topic written again after it was archived is back as of now (`closed_at` then says when, so the pruning's clock restarts); an
  // agenda whose thread moves on is open again.
  const turn = input.turn === 'ferret' ? "'ferret'" : "'owner'";
  const reopening = input.reopen
    ? ", state = 'open', waiting = " +
      (write.kind === 'topic' ? "'ferret', closed_at = ?" : `${turn}, closed_at = NULL`) +
      ', close_reason = NULL, answer_json = NULL, answered_by = NULL, snoozed_until = NULL'
    : input.turn === undefined
      ? ''
      : `, waiting = ${turn}`;
  return [
    {
      sql: `UPDATE asks SET title = ?, why = ?, context = ?, urgency = ?, summary = ?, wording = ?, version = version + 1${reopening}
            WHERE id = ? AND version = ? AND kind = ?`,
      params: [
        write.title,
        write.premise,
        write.context === '' ? null : write.context,
        write.urgency,
        summaryOf(write.premise),
        wordingOfObject(write),
        ...(input.reopen && write.kind === 'topic' ? [at] : []),
        id,
        version,
        write.kind,
      ],
      expectChanges: 1,
    },
    {
      // An answer that is being applied holds the round: a rewrite that raced it changes nothing and the whole write is refused.
      sql: 'UPDATE ask_objects SET body_json = ?, updated_at = ?, action = ? WHERE ask_id = ? AND answering IS NULL',
      params: [JSON.stringify(write.document), at, actionOf(write), id],
      expectChanges: 1,
    },
    ...versionOf(id, version + 1, at, write, input.by, input.rests === true),
    // Its ferret has read what the person wrote: the buttons of what it still shows are back.
    ...(write.kind === 'agenda' && input.rests !== true ? [wakeHung(id)] : []),
  ];
}

/**
 * His tick on an item: only the page's ticks change. It moves NO version, writes NO version row and leaves `updated_at` alone (a list's "changed"
 * and the Log say when the FERRET wrote), so it is guarded by what it was made against: the same version, still open, no answer being applied, and
 * the round the tick was made for. Changes no row when any of that moved, which refuses it.
 */
export const tickPage = (input: {
  readonly id: number;
  readonly version: number;
  readonly round: number;
  readonly ticks: unknown;
}): Statement => ({
  sql: `UPDATE ask_objects SET body_json = json_set(body_json, '$.page.ticks', json(?))
        WHERE ask_id = ? AND answering IS NULL AND json_extract(body_json, '$.page.ticks.round') = ?
        AND EXISTS (SELECT 1 FROM asks WHERE id = ? AND version = ? AND state = 'open')`,
  params: [JSON.stringify(input.ticks), input.id, input.round, input.id, input.version],
  expectChanges: 1,
});

/**
 * The round's answer is being applied: written under the ask's queue BEFORE the raiser's `apply` starts, only while the agenda is still open
 * at the version the answer was read at. Changes no row (and so refuses the act) when it is not.
 */
export const markAnswering = (id: number, version: number, mark: string): Statement => ({
  sql: `UPDATE ask_objects SET answering = ? WHERE ask_id = ?
        AND EXISTS (SELECT 1 FROM asks WHERE id = ? AND state = 'open' AND version = ?)`,
  params: [mark, id, id, version],
  expectChanges: 1,
});

/** The answer was recorded or refused: the round is not answering any more. `attempt` limits it to the attempt that set it. */
export const clearAnswering = (id: number, attempt?: string): Statement => ({
  sql:
    attempt === undefined
      ? 'UPDATE ask_objects SET answering = NULL WHERE ask_id = ?'
      : "UPDATE ask_objects SET answering = NULL WHERE ask_id = ? AND json_extract(answering, '$.attempt') = ?",
  params: attempt === undefined ? [id] : [id, attempt],
});

/** The last time anything happened on a topic: its last agenda to close (else its own last write), or when it was last brought back. */
const LAST_ACTIVITY_SQL = `max(
    COALESCE((SELECT max(a.closed_at) FROM ask_objects c INDEXED BY ask_objects_topic JOIN asks a ON a.id = c.ask_id WHERE c.topic_id = t.id), o.updated_at),
    COALESCE(t.closed_at, ''))`;

/**
 * Parks a topic nothing runs on: it leaves the open list and stays readable and searchable (nothing is deleted). The write
 * decides AGAIN, inside its own transaction, with what it holds then: a topic that was written after the job listed it (its `version`
 * is not the one the list saw), an agenda opened meanwhile, and a topic whose last activity is newer than `cutoff` (an agenda answered
 * after the listing) each refuse it, so a stale list never archives.
 */
export const archiveTopic = (id: number, at: string, cutoff: string, version: number): Statement => ({
  sql: `UPDATE asks AS t SET state = 'archived', closed_at = ?, version = version + 1
        WHERE t.id = ? AND t.kind = 'topic' AND t.state = 'open' AND t.version = ?
        AND NOT EXISTS (SELECT 1 FROM ask_objects c INDEXED BY ask_objects_topic JOIN asks a ON a.id = c.ask_id WHERE c.topic_id = t.id AND a.state = 'open')
        AND (SELECT ${LAST_ACTIVITY_SQL} FROM ask_objects o WHERE o.ask_id = t.id) <= ?`,
  params: [at, id, version, cutoff],
  expectChanges: 1,
});

/**
 * The SQL of the one guard: true when the asks row is NOT a topic the owner closed. `table` is the alias of the asks row in the statement.
 * It reads the newest version row twice by its key (`ask_versions` is keyed by ask and version).
 */
const notClosedByOwnerSql = (table: string): string => `NOT (${table}.state = 'archived'
    AND (SELECT CASE WHEN json_valid(v.content_json) THEN json_extract(v.content_json, '$.closed.by') END FROM ask_versions v WHERE v.ask_id = ${table}.id ORDER BY v.v DESC LIMIT 1) IS 'owner'
    AND (SELECT CASE WHEN json_valid(v.content_json) THEN json_extract(v.content_json, '$.closed.v') END FROM ask_versions v WHERE v.ask_id = ${table}.id ORDER BY v.v DESC LIMIT 1) IS ${table}.version)`;

/** A topic that was joined into another (its fact counts: archived and still at the version the join made) is never woken by a write. */
const notJoinedSql = (table: string): string => `NOT (${table}.state = 'archived'
    AND (SELECT CASE WHEN json_valid(v.content_json) THEN json_extract(v.content_json, '$.tidy.kind') END FROM ask_versions v WHERE v.ask_id = ${table}.id ORDER BY v.v DESC LIMIT 1) IS 'joined'
    AND (SELECT CASE WHEN json_valid(v.content_json) THEN json_extract(v.content_json, '$.tidy.v') END FROM ask_versions v WHERE v.ask_id = ${table}.id ORDER BY v.v DESC LIMIT 1) IS ${table}.version)`;

/**
 * An agenda written on a topic brings the topic back in the same transaction: an archived topic is open again (its version moves, so
 * a reader's etag is refused), an open one is left as it is. Changes no row when the topic is gone or is no topic, which refuses the write.
 */
export const wakeTopic = (id: number, at: string): Statement => ({
  sql: `UPDATE asks SET closed_at = CASE WHEN state = 'archived' THEN ? ELSE closed_at END,
          version = version + CASE WHEN state = 'archived' THEN 1 ELSE 0 END, state = 'open'
        WHERE id = ? AND kind = 'topic' AND state IN ('open', 'archived') AND ${notClosedByOwnerSql('asks')} AND ${notJoinedSql('asks')}`,
  params: [at, id],
  expectChanges: 1,
});

// ─── reads ────────────────────────────────────────────────────────────────────────────────────────────────────

export interface ObjectDb {
  readonly ask_id: number;
  readonly topic_id: number | null;
  readonly body_json: string;
  readonly updated_at: string;
  /** The answer being applied to the current round (JSON), or null: see {@link markAnswering}. */
  readonly answering: string | null;
  /** The Request fields (JSON) and the columns the sweeps read, or null on an agenda that carries none. */
  readonly request_json: string | null;
  readonly expired_at: string | null;
  readonly pushed_at: string | null;
}

/**
 * What a whole write gave the tabs of an OLD item (it holds only a tab's name and body): the id, title and type each tab was written
 * with, kept in the item's own `ask_objects` row (no topic, no action: it is no agenda and no topic, only the projection), so the
 * next read of the item as a topic gives the accepted document back.
 */
interface ProjectedTab {
  readonly id: string;
  readonly title: string;
  readonly type: string;
}

export interface TopicProjection {
  readonly tabs: readonly ProjectedTab[];
  readonly autonomy?: TopicBody['autonomy'];
  readonly pinned: TopicBody['pinned'];
  /**
   * Where the GOAL of a topic is kept. A build of before the goal reads a topic strictly and refuses a key it does not know, but it writes the
   * row's own premise over this one, so a topic with a goal still opens there after a step back.
   */
  readonly premise?: { readonly goal: string };
}

/** The goal a stored document holds. */
export const storedGoal = (document: Pick<TopicProjection, 'premise'>): string | undefined => document.premise?.goal;

/** The projection an object row holds (none when the item was never written whole as a topic). */
export const projectionOf = (object: Pick<ObjectDb, 'body_json'> | undefined): TopicProjection => {
  const stored: Omit<TopicProjection, 'pinned'> & Partial<Pick<TopicProjection, 'pinned'>> =
    object === undefined ? { tabs: [] } : JSON.parse(object.body_json);
  return { ...stored, pinned: stored.pinned ?? [] };
};

/** Records the projection of an old item, replacing the one before. */
export const writeProjection = (id: number, projection: TopicProjection, at: string): Statement => ({
  sql: `INSERT INTO ask_objects (ask_id, topic_id, body_json, updated_at) VALUES (?, NULL, ?, ?)
        ON CONFLICT (ask_id) DO UPDATE SET body_json = excluded.body_json, updated_at = excluded.updated_at`,
  params: [id, JSON.stringify(projection), at],
  expectChanges: 1,
});

/** An object's document, by primary key. */
export const planObject = (id: number): Plan => ({
  // The Request fields (a row of `ask_requests`, when the agenda carries any) are read with the document; NULL for every other object.
  sql: `SELECT o.ask_id, o.topic_id, o.body_json, o.updated_at, o.answering, r.request_json, r.expired_at, r.pushed_at
        FROM ask_objects o LEFT JOIN ask_requests r ON r.ask_id = o.ask_id WHERE o.ask_id = ? LIMIT 1`,
  params: [id],
});

/** When an agenda ended, as the closed list reads it: its closing time, else the time it was raised (what a reader shows). */
const ENDED_SQL = 'COALESCE(a.closed_at, a.raised_at)';

/**
 * Where a page goes on from: an id (a page of one state, newest id first), or, for `closed`, a PLACE in the order a reader shows them
 * (when it ended, then its id; see `ClosedCursorSchema`).
 */
export type AgendasBefore = number | { readonly at: string; readonly id: number };

/**
 * What a list says of whose turn an item is: while the owner's question back stands on an item that waits for its ferret, he can still choose on it, so
 * the list shows it as waiting for him ("New answer" is for an item that sleeps with words of its ferret on it, nothing asked). Only his own acts count.
 */
const waitingSql = (table: string): string =>
  `CASE WHEN ${table}.state = 'open' AND ${table}.waiting = 'ferret' AND EXISTS (SELECT 1 FROM ask_acts c WHERE c.ask_id = ${table}.id AND c.effect = 'needs-info' AND (c.by = 'host' OR c.by LIKE 'device:%') AND c.seq > COALESCE((SELECT max(x.seq) FROM ask_acts x WHERE x.ask_id = ${table}.id AND x.effect <> 'needs-info'), 0)) THEN 'owner' ELSE ${table}.waiting END`;

/**
 * The agendas on a topic, one page (`ask_objects_topic`, each joined to its ask by primary key). A LIST ROW is summary
 * columns and the current action's type (a column of its own): never a document, so a page weighs rows, not what they hold.
 * `state` is one state, or `closed` for every state but `open`. A single state is newest id first (`before` is an id, keyset); `closed`
 * is newest END first, ties by id (`before` is a place: `ended < at`, or `ended = at` and a lower id), the order the topic's Log shows, so
 * a page never skips an agenda that closed late (a low id closed last is the newest event).
 */
export const planAgendasOf = (
  topicId: number,
  state: string | undefined,
  limit: number,
  before?: AgendasBefore,
): Plan => {
  const closed = state === 'closed';
  const place = typeof before === 'object' ? before : undefined;
  return {
    sql: `SELECT a.id, a.title, a.state, ${waitingSql('a')} AS waiting, a.urgency, a.raised_at, a.snoozed_until, a.closed_at, a.close_reason, o.updated_at AS changed_at, o.action,
          CASE WHEN a.raised_by = 'agent' AND a.from_ferret IS NOT t.from_ferret THEN a.from_ferret END AS theirs
        FROM ask_objects o INDEXED BY ask_objects_topic JOIN asks a ON a.id = o.ask_id LEFT JOIN asks t ON t.id = o.topic_id
        WHERE o.topic_id = ?${state === undefined ? '' : closed ? " AND a.state <> 'open'" : ` AND a.state = ?${state === 'open' ? ` AND NOT ${onItemSql('a.id')}` : ''}`}${
          before === undefined
            ? ''
            : place === undefined
              ? ' AND o.ask_id < ?'
              : ` AND (${ENDED_SQL} < ? OR (${ENDED_SQL} = ? AND a.id < ?))`
        }
        ORDER BY ${closed ? `${ENDED_SQL} DESC, a.id DESC` : 'o.ask_id DESC'} LIMIT ?`,
    params: [
      topicId,
      ...(state === undefined || closed ? [] : [state]),
      ...(before === undefined ? [] : place === undefined ? [before] : [place.at, place.at, place.id]),
      limit,
    ],
  };
};

/**
 * The topics nothing keeps open, oldest first: open, with no open agenda, whose last agenda closed (or, with none
 * ever, which was last written) at or before the cutoff. `asks_topics` bounds the walk to the topics, never to every ask.
 */
export const planDueTopics = (cutoff: string, limit: number): Plan => ({
  sql: `SELECT id, due, version FROM (
          SELECT t.id AS id, t.version AS version, ${LAST_ACTIVITY_SQL} AS due
          FROM asks t INDEXED BY asks_topics JOIN ask_objects o ON o.ask_id = t.id
          WHERE t.state = 'open' AND t.kind = 'topic'
            AND NOT EXISTS (SELECT 1 FROM ask_objects c INDEXED BY ask_objects_topic JOIN asks a ON a.id = c.ask_id WHERE c.topic_id = t.id AND a.state = 'open')
        ) WHERE due <= ? ORDER BY due, id LIMIT ?`,
  params: [cutoff, limit],
});

/**
 * The archive's second activity read is still owed: written in the archive's own transaction (no row changed refuses it). `mark` is a
 * value no earlier mark has (the instant plus a random suffix), so the reader of THIS mark is the only one that can clear it.
 */
export const markVerifyPending = (id: number, mark: string): Statement => ({
  sql: 'UPDATE ask_objects SET verify_pending = ? WHERE ask_id = ?',
  params: [mark, id],
  expectChanges: 1,
});

/** The topic came back: nothing is owed, whatever mark was there (a reopen is the one writer that may clear another reader's mark). */
export const clearVerifyPending = (id: number): Statement => ({
  sql: 'UPDATE ask_objects SET verify_pending = NULL WHERE ask_id = ?',
  params: [id],
});

/**
 * The second activity read of THIS mark finished idle: clears it only if it is still the mark that read was given. A mark a later touch wrote
 * (work attached while the read was in flight) is another reader's and stays, so the next reconcile pass reads it again. No row changed is no error.
 */
export const clearVerifyMark = (id: number, mark: string): Statement => ({
  sql: 'UPDATE ask_objects SET verify_pending = NULL WHERE ask_id = ? AND verify_pending = ?',
  params: [id, mark],
});

/** The archived topics whose second activity read was interrupted, by id: an indexed range over the marked rows only. */
export const planVerifyPending = (after: number): Plan => ({
  sql: `SELECT o.ask_id AS id, o.verify_pending AS mark FROM ask_objects o INDEXED BY ask_objects_verify JOIN asks t ON t.id = o.ask_id
        WHERE o.verify_pending IS NOT NULL AND o.ask_id > ? AND t.kind = 'topic' AND t.state = 'archived'
        ORDER BY o.ask_id LIMIT 200`,
  params: [after],
});
