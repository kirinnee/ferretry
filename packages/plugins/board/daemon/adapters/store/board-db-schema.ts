/**
 * The board's own tables, built once in an empty file beside the standard `requests` / `outbox` / `changes` tables the
 * worker-db gives every store (PLAN §2.2). `schema: 1`: nothing here is ever altered.
 *
 * - `cards` holds the task MINUS its history (`body` is the rest as JSON) and the columns a read filters or orders by.
 *   `idk` is the id padded so that text order is board order (`F2` before `F10`); `ord_key` is `order`, with the
 *   largest value for an unordered card, so the lane index sorts it last.
 * - `card_events` is the append-only history; `data` is the exact event, `text` its first 4 KiB for lists.
 * - `card_links` holds PRs, branches, commits, docs, dependency edges (`depends`, `ref` = the blocker's id) and file
 *   claims (`file`, `ref` = the path): everything another card is looked up BY.
 */
export const BOARD_DB_SCHEMA: readonly string[] = [
  `CREATE TABLE tasks (
     id TEXT PRIMARY KEY, idk TEXT NOT NULL, project TEXT NOT NULL, category TEXT, lane TEXT NOT NULL,
     ord_key INTEGER NOT NULL, visibility TEXT NOT NULL, owner TEXT NOT NULL, assignee TEXT, parent TEXT,
     dropped INTEGER NOT NULL, title TEXT NOT NULL, summary TEXT NOT NULL, created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL, archived_at TEXT, version INTEGER NOT NULL, body TEXT NOT NULL) WITHOUT ROWID`,
  `CREATE INDEX tasks_lane ON tasks (project, category, lane, ord_key, updated_at DESC, idk)
     WHERE visibility = 'public' AND archived_at IS NULL`,
  'CREATE INDEX tasks_parent ON tasks (parent) WHERE parent IS NOT NULL',
  'CREATE INDEX tasks_owner ON tasks (owner)',
  'CREATE INDEX tasks_assignee ON tasks (assignee) WHERE assignee IS NOT NULL',
  "CREATE INDEX tasks_open ON tasks (idk) WHERE archived_at IS NULL AND dropped = 0 AND (category IS NULL OR category <> 'closed')",
  'CREATE INDEX tasks_live ON tasks (idk) WHERE archived_at IS NULL',
  `CREATE TABLE card_events (
     card_id TEXT NOT NULL, seq INTEGER NOT NULL, at TEXT NOT NULL, who TEXT NOT NULL, kind TEXT NOT NULL,
     text TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (card_id, seq)) WITHOUT ROWID`,
  `CREATE TABLE card_links (
     card_id TEXT NOT NULL, kind TEXT NOT NULL, ref TEXT NOT NULL, state TEXT, state_at TEXT,
     PRIMARY KEY (card_id, kind, ref)) WITHOUT ROWID`,
  'CREATE INDEX card_links_ref ON card_links (kind, ref)',
  'CREATE INDEX card_links_state ON card_links (kind, state)',
  'CREATE TABLE counters (prefix TEXT PRIMARY KEY, next INTEGER NOT NULL) WITHOUT ROWID',
];
