import { TASK_SEARCH_SCHEMA } from './task-search-schema.ts';

/**
 * The board's own tables, built once in an empty file beside the standard `requests` / `outbox` / `changes` tables the
 * worker-db gives every store (PLAN §2.2, §6, §7, §13c). The schema is an append-only list: later PRs append their
 * CREATE TABLE / CREATE INDEX statements (kernel CORE-9a runs only the new tail); never edit or reorder an existing
 * statement.
 *
 * - `tasks` holds the card MINUS its history (`body` is the rest as JSON) and the columns a read filters or orders by.
 *   `idk` is the id padded so that text order is board order (`F2` before `F10`); `ord_key` is `order`, with the
 *   largest value for an unordered card, so the lane index sorts it last. `visibility` is `public` (a card) or
 *   `private` (a step). `ferret` is the one doing it (`assignee ?? owner`): a step is archived with its ferret by one
 *   indexed UPDATE. `closed_at` is when the card entered a closed lane or was dropped, `NULL` while it is open: the
 *   archive sweep reads `(category, closed_at)`. `archived_at` is set by that sweep (B4), which finds its cards by
 *   `tasks_archive`, archives a ferret's steps with ONE `UPDATE … WHERE ferret = ?` on `tasks_ferret`, and the 30-day purge
 *   (`fy purge`) and the removal of an archived card's events find the archived rows by `tasks_archived`.
 * - `card_events` is the append-only history; `data` is the exact event, `text` its first 4 KiB for lists. `bulk` is 1
 *   for the kinds that can pile up by the thousand (`note`, `clarified`, `field-edited`): a list or snapshot read takes the
 *   structural events (`bulk = 0`) and the newest few, never the pile. NO decision reads the window: what a card needs
 *   to remember of its history is a fact kept on the card (see `contract/facts.ts`).
 * - `card_links` holds PRs, branches, commits, docs, dependency edges (`depends`, `ref` = the blocker's id; `state` =
 *   `claim` when the daemon wrote it as a claim landed), file claims (`file`, `ref` = the path, `state_at` = when it was
 *   claimed) and the waits a ferret released on purpose (`undepended`, `ref` = the blocker's id): everything another
 *   card is looked up BY, and three of the card's own facts.
 */
/**
 * The snooze deadline of a card snoozed in the lane it is stored in, and not a Work task (those are never parked by a snooze):
 * the key of `tasks_snoozed`. Frozen text, like any statement of the schema, and written ONCE: the read in
 * `snoozed-lanes.ts` repeats it (and the filter below) so SQLite can prove the index holds what the read asks for.
 * A body that is not JSON (a damaged row, which the board quarantines and never serves) yields NULL: `json_extract` throws on
 * it, and an index expression that throws would refuse the row's insert, or the index's own build over a file that holds one.
 */
export const SNOOZED_UNTIL_SQL = `(CASE WHEN NOT json_valid(body) THEN NULL WHEN json_extract(body, '$.snoozed.laneId') = lane AND json_extract(body, '$.work') IS NULL THEN json_extract(body, '$.snoozed.until') END)`;

/** The cards `tasks_snoozed` holds: public, live, not closed, with a snooze that names their lane. */
export const SNOOZED_FILTER_SQL = `${SNOOZED_UNTIL_SQL} IS NOT NULL AND visibility = 'public' AND archived_at IS NULL AND dropped = 0 AND (category IS NULL OR category <> 'closed')`;

/** The cards `tasks_dropped` holds: public, live, dropped. A dropped card reads as Done wherever it is stored (written once; the read repeats it). */
export const DROPPED_FILTER_SQL = "visibility = 'public' AND archived_at IS NULL AND dropped = 1";

/**
 * The ask id inside a task's `topic` key (`<ferret>/<ask id>`): the text after the LAST `/`. Ask ids are unique on a machine, so the
 * id alone names the topic whichever ferret wrote it. Frozen text like any statement of the schema; the read in `topic-activity.ts`
 * repeats it so SQLite can prove the index serves it.
 */
export const TOPIC_ASK_SQL = "replace(topic, rtrim(topic, replace(topic, '/', '')), '')";

export const BOARD_DB_SCHEMA: readonly string[] = [
  `CREATE TABLE tasks (
     id TEXT PRIMARY KEY, idk TEXT NOT NULL, project TEXT NOT NULL, category TEXT, lane TEXT NOT NULL,
     ord_key INTEGER NOT NULL, visibility TEXT NOT NULL, owner TEXT NOT NULL, assignee TEXT, ferret TEXT NOT NULL,
     parent TEXT, dropped INTEGER NOT NULL, title TEXT NOT NULL, summary TEXT NOT NULL, created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL, closed_at TEXT, archived_at TEXT, version INTEGER NOT NULL, body TEXT NOT NULL) WITHOUT ROWID`,
  // A lane page: one lane column, in board order (public, unarchived cards only).
  `CREATE INDEX tasks_lane ON tasks (project, category, lane, ord_key, updated_at DESC, idk)
     WHERE visibility = 'public' AND archived_at IS NULL`,
  // A card's steps, and a ferret's steps (archived with the ferret).
  'CREATE INDEX tasks_parent ON tasks (parent) WHERE parent IS NOT NULL',
  "CREATE INDEX tasks_ferret ON tasks (ferret) WHERE visibility = 'private'",
  // A whole-board scan pages on `idk`: the open set, or every row.
  "CREATE INDEX tasks_open ON tasks (idk) WHERE archived_at IS NULL AND dropped = 0 AND (category IS NULL OR category <> 'closed')",
  // A whole-board scan of every UNARCHIVED card (closed ones included) pages on `idk`; the open scan above is narrower.
  'CREATE INDEX tasks_idk ON tasks (idk) WHERE archived_at IS NULL',
  // The archive sweep: closed cards by how long they have been closed.
  'CREATE INDEX tasks_archive ON tasks (category, closed_at) WHERE archived_at IS NULL',
  // The purge and the archive's own clean-up: archived rows by when they were archived (the index above holds only live rows).
  'CREATE INDEX tasks_archived ON tasks (archived_at) WHERE archived_at IS NOT NULL',
  `CREATE TABLE card_events (
     card_id TEXT NOT NULL, seq INTEGER NOT NULL, at TEXT NOT NULL, who TEXT NOT NULL, kind TEXT NOT NULL,
     bulk INTEGER NOT NULL, text TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (card_id, seq)) WITHOUT ROWID`,
  'CREATE INDEX card_events_core ON card_events (card_id, seq) WHERE bulk = 0',
  `CREATE TABLE card_links (
     card_id TEXT NOT NULL, kind TEXT NOT NULL, ref TEXT NOT NULL, state TEXT, state_at TEXT,
     PRIMARY KEY (card_id, kind, ref)) WITHOUT ROWID`,
  'CREATE INDEX card_links_ref ON card_links (kind, ref)',
  'CREATE INDEX card_links_state ON card_links (kind, state)',
  'CREATE TABLE counters (prefix TEXT PRIMARY KEY, next INTEGER NOT NULL) WITHOUT ROWID',
  // B4 (appended, CORE-9a): a ferret's focus, one row per ferret that is not archived; the ferret's archive deletes it.
  'CREATE TABLE focus_rows (ferret TEXT PRIMARY KEY, task TEXT, anchor TEXT, skip_reason TEXT, skip_at TEXT) WITHOUT ROWID',
  // B4 (appended): the retention job's own memory (when it last ran, how far the event purge has read).
  'CREATE TABLE retention_marks (name TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID',
  // B3 (appended): a lane page of the PRIVATE tasks ("Show private"); the public index above never holds them.
  `CREATE INDEX tasks_lane_private ON tasks (project, category, lane, ord_key, updated_at DESC, idk)
     WHERE visibility = 'private' AND archived_at IS NULL`,
  // B3 (appended): a ferret's cards by who owns them and who holds them (the chat panel's and a ferret's page).
  'CREATE INDEX tasks_owner ON tasks (owner, id) WHERE archived_at IS NULL',
  'CREATE INDEX tasks_assignee ON tasks (assignee, id) WHERE assignee IS NOT NULL AND archived_at IS NULL',
  // B6 (appended): the lane headers' counts read this index alone, in lane order. Its partial filter is LANE_COUNTS_SQL's own
  // (public, unarchived, not dropped), so a project's count costs its live cards' index entries, never a row or the archive.
  // The three filtered columns are trailing keys on purpose: SQLite calls an index covering only when every column the query
  // names is in it, even one the partial filter already settles (measured: without them it fetched every row, 160 ms @100k).
  `CREATE INDEX tasks_lane_count ON tasks (project, lane, visibility, dropped, archived_at)
     WHERE visibility = 'public' AND archived_at IS NULL AND dropped = 0`,
  // Work wiring E1 (appended): a Work task's stage and its top task's topic, both indexes written with the row. A task stored
  // before them reads NULL in both and is never rewritten for it.
  'ALTER TABLE tasks ADD COLUMN stage TEXT',
  'ALTER TABLE tasks ADD COLUMN topic TEXT',
  'CREATE INDEX tasks_topic ON tasks (topic) WHERE topic IS NOT NULL',
  // Work wiring E1 (appended): a spec's TEXT, one row per task, so a page of tasks never reads it (the row holds its summary).
  'CREATE TABLE work_specs (task_id TEXT PRIMARY KEY, version INTEGER NOT NULL, markdown TEXT NOT NULL) WITHOUT ROWID',
  // Work lanes (appended): the lane headers' Parked count. An index of only the SNOOZED cards (a snooze that names the lane
  // the card is stored in, not a Work task), per project and stored lane, keyed by an expression over the body, so a task
  // stored before it needs no backfill and nothing is written. The filtered columns are trailing keys on purpose: SQLite
  // calls an index covering only when every column the read names is in it (as at `tasks_lane_count`), so the read never
  // fetches a row and never walks the open set.
  `CREATE INDEX tasks_snoozed ON tasks (project, lane, ${SNOOZED_UNTIL_SQL}, visibility, dropped, archived_at, category)
     WHERE ${SNOOZED_FILTER_SQL}`,
  // Work lanes (appended): the lane headers' Done count while dropped tasks are shown. `tasks_lane_count` is partial on
  // `dropped = 0`, so it cannot serve this; this index holds only the DROPPED cards, per project and stored lane, with the
  // filtered columns as trailing keys so the read is covering (as at `tasks_lane_count`). No backfill, nothing written.
  `CREATE INDEX tasks_dropped ON tasks (project, lane, visibility, dropped, archived_at)
     WHERE ${DROPPED_FILTER_SQL}`,
  // Work wiring E22 (appended): the full-text index of tasks and the triggers that keep it current (a file that already holds tasks is filled by a background job, never here).
  ...TASK_SEARCH_SCHEMA,
  // Work wiring E5 (appended): the Work tasks a ferret is assigned, ARCHIVED ones included. A ferret keeps its slot until it
  // stops, whatever became of its task (`tasks_assignee` holds the unarchived only), and the planner asks for one such task
  // per live ferret by (assignee, id). Only Work tasks are held, so a ferret with thousands of legacy cards costs nothing.
  'CREATE INDEX tasks_work_assignee ON tasks (assignee, id) WHERE assignee IS NOT NULL AND stage IS NOT NULL',
  // Perf B (appended): a board read's "closed, not shown" number reads this index alone. It holds only the live closed
  // tasks, with every column `closedCount` filters on, so no row is fetched (measured at 1.1M rows: 650 ms without it).
  `CREATE INDEX tasks_closed_count ON tasks (project, visibility, owner, assignee, category, dropped, archived_at)
     WHERE category = 'closed' AND dropped = 0 AND archived_at IS NULL`,
  // Asks' topic pruning (appended): the tasks that name a topic, found by the ask id alone (the ferret in the key is whoever wrote it).
  `CREATE INDEX tasks_topic_ask ON tasks (${TOPIC_ASK_SQL}) WHERE topic IS NOT NULL`,
  // The project-wide history (E20b, appended): the STRUCTURAL events of every task, newest first by (at, task, seq), so a page is one
  // index walk from the cursor and never a sort. The bulk pile of notes is not in it.
  'CREATE INDEX card_events_at ON card_events (at DESC, card_id DESC, seq DESC) WHERE bulk = 0',
  // Work wiring E3' (appended): every spec VERSION, kept as written (one row per task and version, never updated): `work_specs` holds only the version that stands, and a change of mind needs the old ones.
  'CREATE TABLE work_spec_versions (task_id TEXT NOT NULL, version INTEGER NOT NULL, markdown TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (task_id, version)) WITHOUT ROWID',
  // Work dispatch E6h-v2 (appended): 1 while a Work task holds an OPEN dispatcher intent (`work.intent` with no outcome), else NULL. The
  // reconciler reads every open intent by this index, whatever became of the task (dropped and archived rows included): an intent
  // is only ever closed by the reconciler, so no row can hide an effect it still owes.
  'ALTER TABLE tasks ADD COLUMN intent INTEGER',
  'CREATE INDEX tasks_intent ON tasks (idk) WHERE intent = 1',
];
