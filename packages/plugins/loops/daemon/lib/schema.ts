/**
 * `loops.sqlite` (PLAN §2.3), built once in an empty file by the kernel's worker-db beside its three standard tables
 * (`requests`, `outbox`, `changes`). `schema: 1`: no format step; the one edited statement (`round_runs`) has an earlier list (`LOOPS_EARLIER`). NO COUNTERS: what a budget has used is a query over
 * `runs` (`runs.project` is stored so a project's day is one indexed range, not a join).
 *
 * The vocabularies are the contract's (`LOOP_STATES`, `RUN_STATES`) so a CHECK and a chip read the same words.
 */
import {
  LOOP_STATES,
  ROUND_ROLES,
  ROUND_RUN_STATES,
  ROUND_STATES,
  RUN_STATES,
  STEP_BACK_DECISIONS,
} from '../../contract/index.ts';
import { LOOPS_SCHEMA_784048C8F9 } from './schema-earlier.ts';

const words = (list: readonly string[]): string => list.map(word => `'${word}'`).join(',');

/** `round_runs`' CREATE: the table's own name is a parameter only so the rebuild can build it beside the old one (`LOOPS_EARLIER`). */
const roundRunsCreate = (table: string): string => `CREATE TABLE ${table} (
     task TEXT PRIMARY KEY,
     project TEXT NOT NULL,
     lead TEXT NOT NULL,
     state TEXT NOT NULL CHECK (state IN (${words(ROUND_RUN_STATES)})),
     reason TEXT,
     config TEXT NOT NULL,
     started_at INTEGER NOT NULL,
     ended_at INTEGER,
     generation INTEGER NOT NULL DEFAULT 1) WITHOUT ROWID`;

const ROUND_RUNS_CREATE = roundRunsCreate('round_runs');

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
  // E10 (appended): the make tasks the round runner is driving, one row each. `config` is the lead's start request as parsed
  // (folder, runtimes, repo), so a restart resumes from rows alone. Append more BELOW this line.
  // `generation` counts the STARTS of the task's run (1, 2, ...): every request id the runner mints carries it, so a restarted
  // run is a new actor and never replays the old run's ending, and a write of an old run is dropped (see `RoundGuard`).
  ROUND_RUNS_CREATE,
  'CREATE INDEX round_runs_state ON round_runs (state, started_at)',
  // `rev` counts the accepted writes of a round row: a runner write names the rev it read and lands only if it is still that
  // one, and its request id carries it, so the same head visited twice (A, B, A) is two different writes.
  'ALTER TABLE rounds ADD COLUMN rev INTEGER NOT NULL DEFAULT 0',
  // The head a finding was raised on (the round's head at the time): the judge counts only the current head's findings.
  'ALTER TABLE findings ADD COLUMN sha TEXT',
  // When the runner saw a role's ferret no longer live (never cleared): the ceilings scan only roles with no `ended_at`.
  'ALTER TABLE round_roles ADD COLUMN ended_at INTEGER',
  'CREATE INDEX round_roles_unended ON round_roles (started_at) WHERE ended_at IS NULL',
  // E10 fix 2 (appended): THE EPOCH. A round, a role and a start intent carry the GENERATION of the run that made them, and a run
  // reads only its own generation (a restart never judges, resumes or counts an old one). `spec_digest` is the approved spec's
  // digest when the round opened; `visit` counts the round's checkpoints (a head moved under it is a new visit).
  'ALTER TABLE rounds ADD COLUMN generation INTEGER NOT NULL DEFAULT 1',
  'ALTER TABLE rounds ADD COLUMN spec_digest TEXT',
  'ALTER TABLE rounds ADD COLUMN visit INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE round_roles ADD COLUMN generation INTEGER NOT NULL DEFAULT 1',
  "ALTER TABLE round_roles ADD COLUMN slot TEXT NOT NULL DEFAULT ''",
  'ALTER TABLE round_roles ADD COLUMN visit INTEGER NOT NULL DEFAULT 1',
  // A START INTENT: what a role will be started with (request id, runtime, the exact prompt) and the head the work starts FROM,
  // persisted BEFORE the launch. A replay launches this row and never re-reads the head; `ferret` is set when the launch lands.
  `CREATE TABLE round_starts (
     task TEXT NOT NULL,
     round INTEGER NOT NULL,
     slot TEXT NOT NULL,
     visit INTEGER NOT NULL,
     generation INTEGER NOT NULL,
     role TEXT NOT NULL CHECK (role IN (${words(ROUND_ROLES)})),
     request_id TEXT NOT NULL,
     runtime TEXT NOT NULL,
     title TEXT NOT NULL,
     prompt TEXT NOT NULL,
     base_sha TEXT NOT NULL,
     ferret TEXT,
     created_at INTEGER NOT NULL,
     PRIMARY KEY (task, round, slot, visit)) WITHOUT ROWID`,
  // THE OUTBOX: what the runner tells (a board built move, a note, a wake). A row is written in the SAME transaction as the
  // decision or the head move it is about, and delivered afterwards, each part recorded as done, until it lands. Keyed
  // (task, generation, round, visit, kind).
  `CREATE TABLE round_outbox (
     seq INTEGER PRIMARY KEY AUTOINCREMENT,
     task TEXT NOT NULL,
     generation INTEGER NOT NULL,
     round INTEGER NOT NULL,
     visit INTEGER NOT NULL,
     kind TEXT NOT NULL,
     terminal INTEGER NOT NULL CHECK (terminal IN (0,1)),
     recipient TEXT NOT NULL,
     message TEXT NOT NULL,
     built TEXT,
     noted INTEGER NOT NULL DEFAULT 0,
     sent INTEGER NOT NULL DEFAULT 0,
     tries INTEGER NOT NULL DEFAULT 0,
     done INTEGER NOT NULL DEFAULT 0,
     voided TEXT,
     created_at INTEGER NOT NULL)`,
  'CREATE UNIQUE INDEX round_outbox_key ON round_outbox (task, generation, round, visit, kind)',
  'CREATE INDEX round_outbox_pending ON round_outbox (seq) WHERE done = 0',
  // E10 fix 4 (appended): VISIT BINDING AND THE NEEDS LEDGER. A finding and a verdict store the VISIT of the round they were
  // recorded on (a head visited twice is two visits), and a verdict counts only for its own visit. A need (a finding that blocks)
  // is open from the moment it is recorded until a LATER visit's verdict addresses it: `need_closures` is the only thing that
  // closes one, keyed by finding id.
  'ALTER TABLE findings ADD COLUMN visit INTEGER NOT NULL DEFAULT 1',
  'ALTER TABLE verdicts ADD COLUMN visit INTEGER NOT NULL DEFAULT 1',
  `CREATE TABLE need_closures (
     task TEXT NOT NULL,
     finding_id TEXT NOT NULL,
     round INTEGER NOT NULL,
     visit INTEGER NOT NULL,
     reviewer TEXT NOT NULL,
     sha TEXT NOT NULL,
     outcome TEXT NOT NULL CHECK (outcome IN ('resolved','not-reproduced')),
     PRIMARY KEY (task, finding_id)) WITHOUT ROWID`,
  // E10 fix 6 (appended): THE OPEN-NEEDS VIEW. What the dampener's own grouping said of the run's open needs the last time the
  // runner read the ledger: a row per open need (`merged_into` NULL) and a row per finding the dampener merged into one. A verdict
  // may address only an open need of this view that is not closed yet, and it closes that need and the findings merged into it
  // here, exactly. Nothing is matched by dedupe key at close time.
  `CREATE TABLE need_view (
     task TEXT NOT NULL,
     finding_id TEXT NOT NULL,
     merged_into TEXT,
     PRIMARY KEY (task, finding_id)) WITHOUT ROWID`,
  'CREATE INDEX need_view_into ON need_view (task, merged_into)',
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
  // E14 (appended): HOW A WINDOW ENDED, kept until it is told. Written by the same write that ends or stops the watch (so a crash
  // loses nothing), then delivered in two steps, each recorded: the BOARD is told (`board_reason` is its answer, null until then;
  // it moves the watch task and, for a quiet covered window, proves its parent) and the LEAD is told (the row is then deleted).
  // Keyed (task, generation): a restarted watch is a new one. `notify` is 0 when the lead made the stop himself.
  `CREATE TABLE window_ends (
     task TEXT NOT NULL,
     generation INTEGER NOT NULL,
     lead TEXT NOT NULL,
     state TEXT NOT NULL CHECK (state IN ('passed-quiet','passed-with-wakes','stopped')),
     can_prove INTEGER NOT NULL CHECK (can_prove IN (0,1)),
     checks INTEGER NOT NULL,
     wakes INTEGER NOT NULL,
     expected INTEGER NOT NULL,
     notify INTEGER NOT NULL CHECK (notify IN (0,1)),
     ended_at INTEGER NOT NULL,
     board_reason TEXT,
     PRIMARY KEY (task, generation)) WITHOUT ROWID`,
  // STEP BACK AFTER ROUND 3. `round_judged`: what the judge saw OPEN when it gave a round its CHANGES verdict (issue and file of each
  // need), written in the transaction that moves the round on; the step-back rule compares two of them. `round_designs`: the one design
  // review of a run generation, written when the review STARTS (so the rule never fires twice, even when the review is missed) with
  // the head and visit it was started for; `deadline` is stored when the seat is launched, `launch_failures` counts refusals to start
  // it. Keyed (task, generation).
  `CREATE TABLE round_judged (
     task TEXT NOT NULL,
     generation INTEGER NOT NULL,
     round INTEGER NOT NULL,
     needs TEXT NOT NULL,
     PRIMARY KEY (task, generation, round)) WITHOUT ROWID`,
  `CREATE TABLE round_designs (
     task TEXT NOT NULL,
     generation INTEGER NOT NULL,
     round INTEGER NOT NULL,
     head_sha TEXT NOT NULL,
     visit INTEGER NOT NULL,
     ferret TEXT,
     decision TEXT CHECK (decision IN (${words(STEP_BACK_DECISIONS)})),
     invariant TEXT,
     why TEXT,
     started_at INTEGER NOT NULL,
     deadline INTEGER,
     answered_at INTEGER,
     launch_failures INTEGER NOT NULL DEFAULT 0,
     PRIMARY KEY (task, generation)) WITHOUT ROWID`,
  // E17f (appended): what the judge decided when it sent a task to ANOTHER round (the head it judged and its reasons), written in the
  // transaction that advances the round, so the detail can show the last result while the new round waits. Keyed (task, generation, round).
  `CREATE TABLE round_judgements (
     task TEXT NOT NULL,
     generation INTEGER NOT NULL,
     round INTEGER NOT NULL,
     head_sha TEXT NOT NULL,
     reasons TEXT NOT NULL,
     judged_at INTEGER NOT NULL,
     PRIMARY KEY (task, generation, round)) WITHOUT ROWID`,
  // Money: immutable membership and ended-session finals, never a mutable running sum. Earlier schema is a strict prefix.
  `CREATE TABLE round_money_runs (
     task TEXT NOT NULL, generation INTEGER NOT NULL, project TEXT NOT NULL,
     started_at INTEGER NOT NULL, ended_at INTEGER, spec_digest TEXT, spec_version INTEGER,
     unknown_ms INTEGER NOT NULL DEFAULT 0, stop_key TEXT, allowed_limits TEXT,
     PRIMARY KEY (task, generation)) WITHOUT ROWID`,
  'CREATE INDEX round_money_runs_day ON round_money_runs (started_at, project)',
  `CREATE TABLE round_money_members (
     ferret TEXT NOT NULL, task TEXT NOT NULL, generation INTEGER NOT NULL, project TEXT NOT NULL,
     started_at INTEGER NOT NULL, ended_at INTEGER, start_usd_micros INTEGER NOT NULL DEFAULT 0,
     final_usd_micros INTEGER, final_partial INTEGER NOT NULL DEFAULT 0 CHECK (final_partial IN (0,1)),
     intent TEXT, pending INTEGER NOT NULL DEFAULT 0 CHECK (pending IN (0,1)),
     closed INTEGER NOT NULL DEFAULT 0 CHECK (closed IN (0,1)), close_wait_ms INTEGER NOT NULL DEFAULT 0,
     detached INTEGER NOT NULL DEFAULT 0 CHECK (detached IN (0,1)), PRIMARY KEY (ferret, task, generation)) WITHOUT ROWID`,
  'CREATE INDEX round_money_members_run ON round_money_members (task, generation, ferret)',
  'CREATE INDEX round_money_members_day ON round_money_members (started_at, ended_at)',
  `CREATE TABLE round_money_stops (
     key TEXT PRIMARY KEY, scope TEXT NOT NULL, subject TEXT NOT NULL, day_start INTEGER NOT NULL,
     sentence TEXT NOT NULL, at INTEGER NOT NULL, details TEXT NOT NULL, cleared_at INTEGER) WITHOUT ROWID`,
  'CREATE INDEX round_money_members_closed ON round_money_members (closed, ferret, task, generation)',
  'CREATE INDEX round_money_members_ended ON round_money_members (ended_at, ferret, task, generation)',
  'CREATE INDEX round_money_runs_hold ON round_money_runs (stop_key, task, generation)',
  // The last good look of the money watcher, at most one write a minute: after a restart a blind stop is told from an ordinary one by it.
  'CREATE TABLE round_money_look (id INTEGER PRIMARY KEY CHECK (id = 1), at INTEGER NOT NULL)',
];

/**
 * Files of the 5.0 build at 784048c8f9 carry the hash of `LOOPS_SCHEMA_784048C8F9` and a `round_runs` CHECK without `'completed'` (the
 * state came with 8fa129e0df, train 18, Dec 21). SQLite cannot widen a CHECK, so the kernel's open rebuilds that one table (create new,
 * copy, drop old, rename, recreate its index) in ONE transaction, stamps the hash of the first 56 statements of TODAY'S list (what
 * the file now is) and builds every statement appended since in the normal tail. A file built after that commit already has a current
 * prefix hash and never meets this. A file of an even older build (a list that differs elsewhere) is not covered: it stays `damaged`.
 */
export const LOOPS_EARLIER: readonly { readonly list: readonly string[]; readonly rebuild: readonly string[] }[] = [
  {
    list: LOOPS_SCHEMA_784048C8F9,
    rebuild: [
      roundRunsCreate('round_runs_new'),
      `INSERT INTO round_runs_new (task, project, lead, state, reason, config, started_at, ended_at, generation)
         SELECT task, project, lead, state, reason, config, started_at, ended_at, generation FROM round_runs`,
      'DROP TABLE round_runs',
      'ALTER TABLE round_runs_new RENAME TO round_runs',
      'CREATE INDEX round_runs_state ON round_runs (state, started_at)',
    ],
  },
];
