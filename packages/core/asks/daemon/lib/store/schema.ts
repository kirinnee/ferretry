/**
 * The tables of `asks.sqlite` beside the three the kernel's worker-db gives every store (`requests`, `outbox`, `changes`).
 * `schema: 1`, APPEND-ONLY (kernel CORE-9a): a later PR appends statements, nobody edits or reorders one. No migration,
 * no v4 import (5.0 starts on a clean machine). The worker builds these once, in an empty file, with a hash of the list.
 *
 * Every query the service makes names one of these indexes (`tests/unit/daemon/store/explain.test.ts` fails on any `SCAN`).
 */
export const ASKS_SCHEMA: readonly string[] = [
  // The agenda: ONE per machine. The id is `A<id>`, unique on the whole machine, allocated from `counters`.
  `CREATE TABLE asks (
     id INTEGER PRIMARY KEY,
     kind TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'open',
     title TEXT NOT NULL, why TEXT NOT NULL, recommendation TEXT, how_to_resolve TEXT, context TEXT,
     options_json TEXT, fields_json TEXT, urgency INTEGER NOT NULL DEFAULT 1,
     waiting TEXT NOT NULL DEFAULT 'owner', snoozed_until TEXT,
     about_kind TEXT NOT NULL, about_ref TEXT,
     from_ferret TEXT, raised_by TEXT NOT NULL,
     raiser TEXT NOT NULL,
     raise_key TEXT,
     raised_at TEXT NOT NULL, closed_at TEXT, close_reason TEXT,
     answer_json TEXT, answered_by TEXT,
     version INTEGER NOT NULL DEFAULT 1, summary TEXT NOT NULL,
     wording TEXT NOT NULL)`,
  // The key ledger: unique per (caller, raise key), pointing at the CURRENT ask for the key. A standing raise after a close
  // repoints it; a plain key names its ask for life.
  `CREATE TABLE raise_keys (
     raiser TEXT NOT NULL, raise_key TEXT NOT NULL, ask_id INTEGER NOT NULL,
     PRIMARY KEY (raiser, raise_key)) WITHOUT ROWID`,
  // Open-first lists (state first, so any one state is a range of the index; the sort columns follow).
  'CREATE INDEX asks_state_at ON asks (state, raised_at, id)',
  'CREATE INDEX asks_state_urgency ON asks (state, urgency, raised_at, id)',
  'CREATE INDEX asks_ferret ON asks (from_ferret, state, raised_at, id)',
  'CREATE INDEX asks_about ON asks (about_kind, about_ref, state, raised_at, id)',
  // `in: machine-own`: the asks about the machine that no ferret raised.
  "CREATE INDEX asks_machine ON asks (about_kind, from_ferret, state, raised_at, id) WHERE about_kind = 'machine'",
  'CREATE INDEX asks_sweep ON asks (state, closed_at)',
  'CREATE INDEX asks_raiser ON asks (raiser, state)',
  // Children, point-read and paged by their primary key; never in a list.
  `CREATE TABLE ask_tabs (
     ask_id INTEGER NOT NULL, tab TEXT NOT NULL, ord INTEGER NOT NULL, body TEXT NOT NULL,
     PRIMARY KEY (ask_id, tab)) WITHOUT ROWID`,
  `CREATE TABLE ask_messages (
     ask_id INTEGER NOT NULL, seq INTEGER NOT NULL, who TEXT NOT NULL, text TEXT NOT NULL, at TEXT NOT NULL,
     PRIMARY KEY (ask_id, seq)) WITHOUT ROWID`,
  `CREATE TABLE ask_versions (
     ask_id INTEGER NOT NULL, v INTEGER NOT NULL, at TEXT NOT NULL, summary TEXT NOT NULL, content_json TEXT NOT NULL,
     PRIMARY KEY (ask_id, v)) WITHOUT ROWID`,
  // THE ANSWERS FEED: every owner act with its effect (a dismissal included), in the machine-wide owner order `seq`.
  // `by` and `raise_key` are stored WITH the act, so no restart can turn a lead's answer into the host's.
  `CREATE TABLE ask_acts (
     answer_id TEXT PRIMARY KEY, seq INTEGER NOT NULL UNIQUE, ask_id INTEGER NOT NULL, raiser TEXT NOT NULL,
     raise_key TEXT, by TEXT NOT NULL, effect TEXT NOT NULL, answer_json TEXT NOT NULL, at TEXT NOT NULL)`,
  'CREATE INDEX ask_acts_feed ON ask_acts (raiser, seq)',
  'CREATE INDEX ask_acts_ask ON ask_acts (ask_id, seq)',
  'CREATE TABLE counters (name TEXT PRIMARY KEY, value INTEGER NOT NULL) WITHOUT ROWID',
  "INSERT INTO counters (name, value) VALUES ('ask-id', 0), ('owner-seq', 0)",
  // Work wiring E7a (appended): the TOPIC and AGENDA objects. Each is an `asks` row (kind `topic` / `agenda`, so its `^A12` is an AskRef
  // like any other) and the part an ask row has no column for is the document here: a topic's tabs, an agenda's rounds and links.
  // `topic_id` is an agenda's topic. A one-off request that belongs to no work gets its own small topic, pruned like any other.
  `CREATE TABLE ask_objects (
     ask_id INTEGER PRIMARY KEY, topic_id INTEGER,
     body_json TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  'CREATE INDEX ask_objects_topic ON ask_objects (topic_id, ask_id) WHERE topic_id IS NOT NULL',
  // The topics, by state: what the pruning job and a topic list walk (never the whole of `asks`).
  "CREATE INDEX asks_topics ON asks (state, id) WHERE kind = 'topic'",
  // The type of an agenda's current action, written with its document, so a list of agendas reads rows and never a document.
  'ALTER TABLE ask_objects ADD COLUMN action TEXT',
  // A round's answer that is being applied (JSON `{ answerId, by, at }`), written BEFORE the raiser's `apply` starts and cleared when the answer is
  // recorded or refused: while it is set the agenda is not rewritten, and a timed-out answer that succeeds later is recorded on the round it answered.
  'ALTER TABLE ask_objects ADD COLUMN answering TEXT',
  // An archive whose second activity read has not finished (a mark: the instant it was archived or last touched, then a random suffix; NULL once the reader of that mark finished): only these rows are re-checked after a crash.
  'ALTER TABLE ask_objects ADD COLUMN verify_pending TEXT',
  'CREATE INDEX ask_objects_verify ON ask_objects (ask_id) WHERE verify_pending IS NOT NULL',
  // Work wiring E24 (appended): the REQUEST fields of an agenda. `request_json` is the document (place, expiry, default, problem key, who waits…);
  // the four columns beside it are what the sweeps and the one-per-problem join read WITHOUT parsing it. All NULL on a row written before them.
  'ALTER TABLE ask_objects ADD COLUMN request_json TEXT',
  'ALTER TABLE ask_objects ADD COLUMN place TEXT',
  'ALTER TABLE ask_objects ADD COLUMN expires_at TEXT',
  'ALTER TABLE ask_objects ADD COLUMN expired_at TEXT',
  'ALTER TABLE ask_objects ADD COLUMN problem_key TEXT',
  'ALTER TABLE ask_objects ADD COLUMN pushed_at TEXT',
  // The expiry sweep: the Requests still waiting for their time, soonest first.
  'CREATE INDEX ask_objects_expiry ON ask_objects (expires_at, ask_id) WHERE expires_at IS NOT NULL AND expired_at IS NULL',
  // The stack of Requests (place request), soonest expiry first.
  "CREATE INDEX ask_objects_requests ON ask_objects (expires_at, ask_id) WHERE place = 'request'",
  // One per problem: the agendas that carry a key, by key.
  'CREATE INDEX ask_objects_problem ON ask_objects (problem_key, ask_id) WHERE problem_key IS NOT NULL',
];
