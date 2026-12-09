/**
 * `loops.sqlite` (PLAN §2.3), built once in an empty file by the kernel's worker-db beside its three standard tables
 * (`requests`, `outbox`, `changes`). `schema: 1`: there is no migration. NO COUNTERS: what a budget has used is a query over
 * `runs` (`runs.project` is stored so a project's day is one indexed range, not a join).
 *
 * The vocabularies are the contract's (`LOOP_STATES`, `RUN_STATES`) so a CHECK and a chip read the same words.
 */
import { LOOP_STATES, RUN_STATES } from '../../contract/index.ts';

const words = (list: readonly string[]): string => list.map(word => `'${word}'`).join(',');

export const LOOPS_SCHEMA: readonly string[] = [
  // `id` is generated from `seq`, so an id is allocated by the insert itself (`L12`, one machine counter) and never by a
  // read-then-write.
  `CREATE TABLE loops (
     seq INTEGER PRIMARY KEY AUTOINCREMENT,
     id TEXT GENERATED ALWAYS AS ('L' || seq) STORED,
     slug TEXT NOT NULL UNIQUE,
     project TEXT NOT NULL,
     state TEXT NOT NULL DEFAULT 'off' CHECK (state IN (${words(LOOP_STATES)})),
     next_at INTEGER,
     fail_class TEXT,
     fail_streak INTEGER NOT NULL DEFAULT 0,
     config_etag TEXT,
     creator TEXT NOT NULL)`,
  'CREATE UNIQUE INDEX loops_id ON loops (id)',
  'CREATE INDEX loops_project ON loops (project, seq)',
  'CREATE INDEX loops_creator ON loops (creator)',
  // `seq` orders a loop's runs for keyset paging (`runs_loop_seq`); the run's own name stays `L12:r7` (`run_id`).
  `CREATE TABLE runs (
     seq INTEGER PRIMARY KEY AUTOINCREMENT,
     run_id TEXT NOT NULL UNIQUE,
     loop_id TEXT NOT NULL,
     project TEXT NOT NULL,
     trigger_key TEXT NOT NULL,
     round INTEGER NOT NULL,
     attempt INTEGER NOT NULL DEFAULT 1,
     source_event TEXT,
     state TEXT NOT NULL CHECK (state IN (${words(RUN_STATES)})),
     ferret TEXT,
     started_at INTEGER,
     deadline_at INTEGER,
     ended_at INTEGER,
     outcome TEXT,
     reason_class TEXT,
     usd REAL,
     report TEXT)`,
  'CREATE UNIQUE INDEX runs_key ON runs (loop_id, trigger_key, round, attempt)',
  'CREATE UNIQUE INDEX runs_source ON runs (loop_id, source_event) WHERE source_event IS NOT NULL',
  'CREATE INDEX runs_loop_started ON runs (loop_id, started_at)',
  'CREATE INDEX runs_loop_seq ON runs (loop_id, seq)',
  'CREATE INDEX runs_project_started ON runs (project, started_at)',
  "CREATE INDEX runs_live ON runs (state) WHERE state IN ('queued','starting','running')",
  'CREATE INDEX runs_ferret ON runs (ferret) WHERE ferret IS NOT NULL',
  // The reader's place in a source's `since=` pages, committed in the same transaction as the runs it produced.
  'CREATE TABLE cursors (source TEXT PRIMARY KEY, version INTEGER NOT NULL) WITHOUT ROWID',
  // The brake (`fy loop halt --all`): at most one row. Read BEFORE any YAML parse; it needs no config at all.
  'CREATE TABLE halt (id INTEGER PRIMARY KEY CHECK (id = 1), at INTEGER NOT NULL, by TEXT NOT NULL)',
  // §14 rule 2b: a project or the machine whose file has no last-good version starts nothing, and this row says why.
  'CREATE TABLE blocks (scope TEXT PRIMARY KEY, reason TEXT NOT NULL, since INTEGER NOT NULL) WITHOUT ROWID',
  // ── L2 (the runner): APPENDED, nothing above is edited (CORE-9a). ──────────────────────────────────────────────────
  // A loop's run sequence (`L12:r7`): an allocator, not a budget counter. Written in the same transaction as the run it numbers.
  'CREATE TABLE run_counters (loop_id TEXT PRIMARY KEY, n INTEGER NOT NULL) WITHOUT ROWID',
  // Why a run was skipped or refused, and which level (loop, project, machine) said no. One row per run, at most.
  'CREATE TABLE run_notes (run_id TEXT PRIMARY KEY, level TEXT, text TEXT NOT NULL) WITHOUT ROWID',
  // What the runner decided and why, newest last. `reason_key` is what §14 rule 6 compares: a refusal is written only when it changes.
  'CREATE TABLE journal (seq INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, loop_id TEXT, kind TEXT NOT NULL, reason_key TEXT NOT NULL, text TEXT NOT NULL)',
  'CREATE INDEX journal_loop ON journal (loop_id, seq)',
  // An ask the owner owes, exactly once per `raise_key`. L3 delivers it to the agenda and marks it.
  'CREATE TABLE raises (raise_key TEXT PRIMARY KEY, at INTEGER NOT NULL, loop_id TEXT, text TEXT NOT NULL, delivered INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID',
  // Each boot of the runner, for the crash-loop breaker (§14 rule 7).
  'CREATE TABLE boots (at INTEGER PRIMARY KEY, ok INTEGER NOT NULL) WITHOUT ROWID',
  // The day's and the last minute's counts, and the last 24 hours of endings, are range reads over these two.
  'CREATE INDEX runs_started ON runs (started_at) WHERE started_at IS NOT NULL',
  'CREATE INDEX runs_ended ON runs (ended_at) WHERE ended_at IS NOT NULL',
];
