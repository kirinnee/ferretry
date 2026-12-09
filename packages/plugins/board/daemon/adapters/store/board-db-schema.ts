/**
 * The board's own tables, built once in an empty file beside the standard `requests` / `outbox` / `changes` tables the
 * worker-db gives every store (PLAN §2.2, §6, §7, §13c). `schema: 1`: nothing here is ever altered — the file is frozen
 * by its hash, so every column and index a later PR needs is here NOW. B4 (steps, archive, retention) adds NEW tables
 * only (a per-ferret focus row, retention marks); it never alters one of these.
 *
 * - `tasks` holds the card MINUS its history (`body` is the rest as JSON) and the columns a read filters or orders by.
 *   `idk` is the id padded so that text order is board order (`F2` before `F10`); `ord_key` is `order`, with the
 *   largest value for an unordered card, so the lane index sorts it last. `visibility` is `public` (a card) or
 *   `private` (a step). `ferret` is the one doing it (`assignee ?? owner`): a step is archived with its ferret by one
 *   indexed UPDATE. `closed_at` is when the card entered a closed lane or was dropped, `NULL` while it is open: the
 *   archive sweep reads `(category, closed_at)`. `archived_at` is set by that sweep (B4).
 * - `card_events` is the append-only history; `data` is the exact event, `text` its first 4 KiB for lists. `bulk` is 1
 *   for the free-text kinds that can pile up by the thousand (`note`, `clarified`): a list or snapshot read takes the
 *   structural events (`bulk = 0`) and the newest few, never the pile.
 * - `card_links` holds PRs, branches, commits, docs, dependency edges (`depends`, `ref` = the blocker's id) and file
 *   claims (`file`, `ref` = the path): everything another card is looked up BY.
 */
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
  'CREATE INDEX tasks_idk ON tasks (idk)',
  // The archive sweep: closed cards by how long they have been closed.
  'CREATE INDEX tasks_archive ON tasks (category, closed_at) WHERE archived_at IS NULL',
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
];
