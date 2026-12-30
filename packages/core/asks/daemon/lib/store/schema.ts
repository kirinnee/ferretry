import { ASK_OBJECT_SEARCH_SCHEMA, ASK_SEARCH_SCHEMA } from './search-schema.ts';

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
  // Work wiring E22 (appended): the full-text index of asks and their tabs, its backfill and the triggers that keep it current.
  ...ASK_SEARCH_SCHEMA,
  // Work wiring E7a (appended): the TOPIC and AGENDA objects. Each is an `asks` row (kind `topic` / `agenda`, so its `^A12` is an AskRef
  // like any other) and the part an ask row has no column for is the document here: a topic's tabs, an agenda's rounds and links.
  // `topic_id` is an agenda's topic. A one-off request that belongs to no work gets its own small topic, pruned like any other.
  // Its columns past the document: `action` is the type of an agenda's current action, written with its document, so a list of agendas
  // reads rows and never a document. `answering` is a round's answer that is being applied (JSON `{ answerId, by, at }`), written BEFORE the
  // raiser's `apply` starts and cleared when the answer is recorded or refused: while it is set the agenda is not rewritten, and a timed-out
  // answer that succeeds later is recorded on the round it answered. `verify_pending` is an archive whose second activity read has not
  // finished (a mark: the instant it was archived or last touched, then a random suffix; NULL once the reader of that mark finished): only
  // these rows are re-checked after a crash. They are columns of the ONE CREATE (never an ALTER): an existing file builds only an appended
  // tail of CREATE TABLE / INDEX / VIEW / TRIGGER statements, so an ALTER here would leave every existing asks.sqlite unopened.
  // One read asks the documents themselves: which OPEN agendas name a ferret's tasks (`links.tasks`, `find/plans.ts`). The database looks into
  // them and hands out rows, so it is still a list that reads no document.
  `CREATE TABLE ask_objects (
     ask_id INTEGER PRIMARY KEY, topic_id INTEGER,
     body_json TEXT NOT NULL, updated_at TEXT NOT NULL,
     action TEXT, answering TEXT, verify_pending TEXT)`,
  'CREATE INDEX ask_objects_topic ON ask_objects (topic_id, ask_id) WHERE topic_id IS NOT NULL',
  // The topics, by state: what the pruning job and a topic list walk (never the whole of `asks`).
  "CREATE INDEX asks_topics ON asks (state, id) WHERE kind = 'topic'",
  'CREATE INDEX ask_objects_verify ON ask_objects (ask_id) WHERE verify_pending IS NOT NULL',
  // Work wiring E24 (appended): the REQUEST fields of an agenda, in a TABLE OF THEIR OWN (`ask_objects` is released: an existing file only ever gets
  // CREATE statements appended, never an ALTER). One row per agenda that carries them, none for any other. `request_json` is the document (place, expiry,
  // default, yes, problem key, who waits…); the columns beside it are what the sweeps and the one-per-problem join read WITHOUT parsing it.
  `CREATE TABLE ask_requests (
     ask_id INTEGER PRIMARY KEY, request_json TEXT NOT NULL, place TEXT NOT NULL,
     expires_at TEXT NOT NULL, expired_at TEXT, problem_key TEXT NOT NULL, pushed_at TEXT)`,
  // The expiry sweep: the Requests still waiting for their time, soonest first.
  'CREATE INDEX ask_requests_expiry ON ask_requests (expires_at, ask_id) WHERE expired_at IS NULL',
  // The stack of Requests (place request), soonest expiry first.
  "CREATE INDEX ask_requests_stack ON ask_requests (expires_at, ask_id) WHERE place = 'request'",
  // One per problem: the agendas that carry a key, by key.
  'CREATE INDEX ask_requests_problem ON ask_requests (problem_key, ask_id)',
  // Work wiring E22b (appended): a write of an object's document marks its ask for the search index (a topic's tabs, an agenda's round).
  ...ASK_OBJECT_SEARCH_SCHEMA,
  // Owner answers remain consumed after the request ledger is swept: old answers never restore a revoked grant.
  'CREATE TABLE ask_topic_autonomy_answers (answer_id TEXT PRIMARY KEY, caller TEXT NOT NULL, topic_id INTEGER NOT NULL, autonomy TEXT NOT NULL)',
  // Ferrets tidy up by themselves (the owner, 2026-12-29): ONE line per act (a topic or item closed, a topic deleted, a topic or item joined
  // into another), appended as a table of its own because an existing file takes no ALTER. `asks.state` stays the one word every build reads
  // (archived); an older build ignores this table and shows an ordinary archived topic. `v` is the asks.version the act made: the line counts
  // only while the row is still at it, so a later write by anybody ends its Undo by itself. `until` is 30 days after `at`.
  `CREATE TABLE ask_tidy (
     id INTEGER PRIMARY KEY, ask_id INTEGER NOT NULL, kind TEXT NOT NULL, what TEXT NOT NULL, into_ask_id INTEGER, project TEXT,
     by TEXT NOT NULL, by_name TEXT NOT NULL, why TEXT, at TEXT NOT NULL, until TEXT NOT NULL, v INTEGER NOT NULL,
     moved_json TEXT, undone_at TEXT, undone_by TEXT)`,
  // The line of one ask (its newest first), and the redirect of a joined number to the one it was joined into.
  'CREATE INDEX ask_tidy_ask ON ask_tidy (ask_id, id)',
  'CREATE INDEX ask_tidy_into ON ask_tidy (into_ask_id, id) WHERE into_ask_id IS NOT NULL',
  // The Agenda's closed list and the 30-day clean-up: the lines Undo can still take back, soonest to end first.
  'CREATE INDEX ask_tidy_live ON ask_tidy (until, id) WHERE undone_at IS NULL',
];
