/**
 * `loops.sqlite` (PLAN §2.3), built once in an empty file by the kernel's worker-db beside its three standard tables
 * (`requests`, `outbox`, `changes`). `schema: 1`: there is no migration. NO COUNTERS: what a budget has used is a query over
 * `runs` (`runs.project` is stored so a project's day is one indexed range, not a join).
 *
 * The vocabularies are the contract's (`LOOP_STATES`, `RUN_STATES`) so a CHECK and a chip read the same words.
 */
import { LOOP_STATES, ROUND_ROLES, ROUND_STATES, RUN_STATES } from '../../contract/index.ts';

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
  // E9 (appended, CORE-9a): THE ROUND STORE. A make task's rounds, what reviewers found and said, and what a lead ruled.
  // Keyed by the task (`F12`), never by a loop: a round is the task's, whoever started it. Append more BELOW this line (E12).
  // `missed`: a round whose reviewer never came back costs no round against the cap.
  `CREATE TABLE rounds (
     task TEXT NOT NULL,
     n INTEGER NOT NULL,
     head_sha TEXT,
     state TEXT NOT NULL CHECK (state IN (${words(ROUND_STATES)})),
     started_at INTEGER NOT NULL,
     ended_at INTEGER,
     missed INTEGER NOT NULL DEFAULT 0 CHECK (missed IN (0,1)),
     checkpoint TEXT,
     PRIMARY KEY (task, n)) WITHOUT ROWID`,
  // The ferrets the engine started in a round, and the lead each was started under: the authority of a reviewer's words.
  `CREATE TABLE round_roles (
     task TEXT NOT NULL,
     round INTEGER NOT NULL,
     ferret TEXT NOT NULL,
     role TEXT NOT NULL CHECK (role IN (${words(ROUND_ROLES)})),
     lead TEXT NOT NULL,
     started_at INTEGER NOT NULL,
     PRIMARY KEY (task, round, ferret)) WITHOUT ROWID`,
  // An ISSUE is one problem across rounds and reviewers. The id is allocated by the insert itself, like a loop's.
  `CREATE TABLE issues (
     seq INTEGER PRIMARY KEY AUTOINCREMENT,
     id TEXT GENERATED ALWAYS AS ('iss-' || seq) STORED,
     task TEXT NOT NULL,
     first_round INTEGER NOT NULL)`,
  'CREATE UNIQUE INDEX issues_id ON issues (id)',
  'CREATE INDEX issues_task ON issues (task, seq)',
  // A FINDING: `id` is the engine's (a reviewer never sends one). `json` holds the words the reviewer sent, without the three
  // facts the engine owns (`id`, `issue`, `reviewer`), which live in their columns.
  // `write_id` names the ONE write that stored the row (fresh per write, kept in that write's request record), so a receipt is
  // exactly the rows of the write it answers and never rows an earlier request left under a reused id.
  `CREATE TABLE findings (
     seq INTEGER PRIMARY KEY AUTOINCREMENT,
     id TEXT GENERATED ALWAYS AS ('fnd-' || seq) STORED,
     task TEXT NOT NULL,
     round INTEGER NOT NULL,
     issue TEXT NOT NULL,
     reviewer TEXT NOT NULL,
     lens TEXT NOT NULL,
     write_id TEXT NOT NULL,
     json TEXT NOT NULL)`,
  'CREATE UNIQUE INDEX findings_id ON findings (id)',
  'CREATE INDEX findings_round ON findings (task, round, seq)',
  'CREATE INDEX findings_write ON findings (write_id)',
  // A verdict is about ONE commit. A reviewer gives one per commit per round.
  `CREATE TABLE verdicts (
     task TEXT NOT NULL,
     round INTEGER NOT NULL,
     reviewer TEXT NOT NULL,
     sha TEXT NOT NULL,
     verdict TEXT NOT NULL CHECK (verdict IN ('ready','blocked')),
     PRIMARY KEY (task, round, reviewer, sha)) WITHOUT ROWID`,
  // A locked ruling. Several may exist for one issue; `evidence_seen` is the union of the proof each one weighed.
  `CREATE TABLE rulings (
     seq INTEGER PRIMARY KEY AUTOINCREMENT,
     task TEXT NOT NULL,
     issue TEXT NOT NULL,
     round INTEGER NOT NULL,
     ruled_by TEXT NOT NULL,
     reason TEXT NOT NULL,
     finding_id TEXT NOT NULL,
     evidence_seen TEXT NOT NULL)`,
  'CREATE INDEX rulings_task ON rulings (task, seq)',
  // E12 (appended, CORE-9a): THE WATCH STORE. One watch per task (`F12`). `spec_json` is the spec as started; `approved_digest` is the
  // sha-256 of it that the OWNER approved (null: waiting), and a probe runs only when the two agree. `stats_json` is Part D's counter.
  // `broken_reported` is 1 from the first "probe broken" wake of an episode until the next good check. Append more BELOW this line.
  `CREATE TABLE watches (
     task TEXT PRIMARY KEY,
     state TEXT NOT NULL CHECK (state IN ('active','stopped','ended')),
     spec_json TEXT NOT NULL,
     stats_json TEXT NOT NULL,
     broken_reported INTEGER NOT NULL DEFAULT 0 CHECK (broken_reported IN (0,1)),
     lead TEXT NOT NULL,
     creator TEXT NOT NULL,
     approved_digest TEXT,
     approved_by TEXT,
     started_at INTEGER NOT NULL,
     generation INTEGER NOT NULL DEFAULT 1) WITHOUT ROWID`,
  "CREATE INDEX watches_active ON watches (state) WHERE state = 'active'",
  // The Log: one row per tick that was checked. The primary key is what makes a retried write a no-op.
  `CREATE TABLE checks (
     task TEXT NOT NULL,
     tick_at INTEGER NOT NULL,
     at INTEGER NOT NULL,
     outcome TEXT NOT NULL CHECK (outcome IN ('quiet','wake')),
     reason TEXT NOT NULL,
     PRIMARY KEY (task, tick_at)) WITHOUT ROWID`,
  // A wake that could not be sent (Conversation off, a refused send) waits here, to be sent again WITHOUT running the probe again.
  // The send id is the one the first try used, so a wake that did get through is still one message.
  `CREATE TABLE unsent_wakes (
     task TEXT NOT NULL,
     tick_at INTEGER NOT NULL,
     send_id TEXT NOT NULL,
     message TEXT NOT NULL,
     PRIMARY KEY (task, tick_at)) WITHOUT ROWID`,
];
