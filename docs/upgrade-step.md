# Upgrading saved data

**One pure step per file. From the previous format only. Nothing ever reads two shapes.**

## The rule

1. A file's `defineState` says its `format: N`.
2. It may also say `upgrade: { from: N - 1, run }`: one pure function, old body in, new body out.
3. A file at `N - 1` is upgraded **once**, then read as `N`.
4. A file older than that is damaged `too_old`. A file at `N - 1` with no step is damaged `lower_format`.
5. The next `format` bump **replaces** the step.
6. Nothing is ever moved aside. `fy plugin reset <id>` stays the owner's act.

## Where the step lives

- In its own `<name>.upgrade.ts`. `run` is imported from there.
- That file may import only `@ferretry/std` and `zod`. No clock, no IO, no `process`.
- `run` takes `unknown` (no old type is kept). It checks what it reads and throws if it is wrong.
- Its answer is the new body **without** `format`. The host stamps `N` and checks the new schema.

## What the owner sees

| File                 | When it is upgraded                                                                  | Meanwhile                                                                                                                                 |
| -------------------- | ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| JSON document        | the first call that reaches it (one document, one slice)                             | that call waits one slice                                                                                                                 |
| JSONL journal        | at open, in the background, in 256 KiB slices under the Pacer                        | every call answers `store_upgrading` (503, `retry-after`, `percent`); it did nothing, so the same request id may be sent again            |
| Collection member    | its first read, or the background `state-check` walk                                 | as above                                                                                                                                  |
| Core piece           | at open, **before it serves**                                                        | Gate and Vault fail closed, as when damaged                                                                                               |
| `sqlite` (worker-db) | its own database worker: `add` at open; appended CREATEs and the `backfill` after it | every call answers `upgrading` (`DbFailure`), with a percent only for the backfill; nothing ran, so the same request id may be sent again |

A reader never sees an empty file, a damaged one or two shapes. The source is never edited in place:

- **JSON:** the new text goes to a temp file, then a rename. The rename is the commit.
- **JSONL:** lines stream into `<file>.upgrading`, then a rename. A crash leaves the source whole; the next open starts again from line 1.

## A worker-db file (`sqlite`)

`{ from: N - 1, add: [ALTER TABLE … ADD COLUMN …], backfill?: { sql, batch } }`. Only the file's own database worker runs it.

1. **Open** (one transaction): the `add` columns, and a `meta.upgrade_cursor = 0` row plus the new schema hash when there is a backfill. All or none. With no backfill the same transaction writes the new format and schema hash. `user_version` always waits for the finish.
2. **Backfill** (separate `upgrade` calls after open, one transaction per batch of `batch` rows, default 5,000): each batch commits with its cursor row. A killed worker reopens, sees the cursor row and resumes: a file at `N - 1` with a cursor row is _resuming_, not damaged.
3. **Finish** (one transaction): `user_version = N` and the cursor row deleted. The format number is written last, so a half-done file is never read as `N`.
4. **A batch that throws** marks the run failed: every call answers `damaged` `upgrade_failed` naming the file (the cursor row stays, so a fixed release resumes). The client's `health()` carries `upgrading` and `upgradePercent` for doctor and status while the backfill runs; once it has stopped, `upgrading` is gone and `lastError` holds the sentence.

**An appended CREATE is never built inside the open.** A `CREATE INDEX` over a large table can take minutes and the open has 10 s, so open runs only the head (the `ADD COLUMN`s, which only touch metadata) and says `ready`. Every CREATE appended to a store's schema list (or to the end of `add`) is then built by its own worker, one `tail` call per statement, each in ONE transaction together with the schema hash that holds once it has run. The hash is the cursor, so it is exactly-once: a killed worker reopens, finds the longest matching prefix and builds only what is left (no `IF NOT EXISTS`, no marker row). While the tail builds, every other call answers `upgrading` with **no percent** (a build has none; the answer comes from the client at once, never queued behind the build), and `health()` says `upgrading`. The tail runs before the backfill. A statement may build for up to 30 minutes (`tailDeadlineMs`; the 5-deadline watchdog does not apply to it); past that the worker is restarted and `lastError` says so. **Declared GAP:** terminating a worker cannot stop a statement already running inside sqlite, so the old thread may keep building and hold the file. A restart waits (bounded, 2 s) for the old thread to really end before it opens a new worker (CORE-80; `close()` does the same, after asking the worker to close its database, so a closed store has released its file), and an open that finds the file still held is retried with the normal backoff instead of being called damaged; past the bound the old thread may still hold it. A file already at its final format reopens safely (the format write fails fast and retries with backoff). A file still mid-step may find the file busy, or the statement already built, when the new worker runs it; that stops the tail and the store answers `damaged` `upgrade_failed` until the daemon restarts (then it resumes from the stored hash). A statement that throws stops the tail: every call answers `damaged` `upgrade_failed` naming the file, and what was built stays built and recorded. A brand-new empty file still builds its whole schema at open, in one transaction (its tables are empty, so it is instant).

The `add` statements join the schema hash after the plugin's own list, so a fresh file and an upgraded one end alike.
**While a step is live, a new table or index goes at the END of `add`** (after its ADD COLUMNs; never in the plugin list, which would move the `add` statements a file at `N` was hashed with). One case builds at open: a CREATE already in the plugin list that sits before the step's last `ADD COLUMN` (a file that skipped the release that appended it) runs in the head, in the open transaction, as it did before CORE-78; only CREATEs after the last `ADD COLUMN` are deferred. A file already at `N`, or mid-backfill, builds that tail right after its next open. A plugin with a sqlite `add` step pins its schema list in its own test with `pinPluginSchema({ name, plugin, pin: { length, hash } })` (`@ferretry/kernel/worker-db`); `upgrade-fixture` fails without that call, and the call fails with "append new CREATEs to the end of add" when the list moved. **At the next format bump, move the whole old `add` (CREATEs included) verbatim to the end of the plugin's schema list** (the step is replaced, but a file at `N` was hashed with them).

Refused by sentence, before anything runs: DROP, RENAME and every other ALTER; a column with `CHECK`, `GENERATED` or `REFERENCES` (SQLite scans the whole table for those, and open has a 10 s limit); `NOT NULL` without a `DEFAULT`.
Every `add`, backfill and appended CREATE is ONE statement with no comment: a `;` before the end, `--` or a slash-star is refused (a trigger body is the one place a `;` may stand, and nothing may follow its `END`).
The backfill must be exactly `UPDATE <table> SET … WHERE rowid IN (SELECT rowid FROM <table> WHERE rowid > ? AND <column> IS NULL ORDER BY rowid LIMIT ?) RETURNING rowid` (first parameter the cursor, second the batch size), matched at both ends: the SET list has no `?` and no WHERE of its own, and `<column>` is one `add` creates. Bounded, resumable, and a row is never updated twice. The table needs a rowid. At open the statement is only compiled (`EXPLAIN`), never run.
A plain `sqlite` file opened outside worker-db gets no step: a def that carries one is refused there.

## An EDITED statement in a worker-db list (`earlier`)

The list is append-only, so editing one statement (a CHECK list that grew, because a contract list feeds it) makes every
file built before the edit `damaged`: its stored hash is the old list's. SQLite cannot widen a CHECK, and `add` cannot
DROP or RENAME, so the format step does not cover it. The one other door is `serveWorkerDb({ …, earlier })`:
`earlier: [{ list, rebuild }]`.

- `list` is the plugin list the earlier release built files with, **written out** (a literal copy, never derived from the live
  list: that grows). Its `schemaHash` is the hash such a file carries; pin that hash in the plugin's own test.
- `rebuild` is the SQLite "create new, copy, drop old, rename, recreate indexes" recipe as statements. They run in ONE
  transaction **together with the write of the hash of the current list's first `list.length` statements** (what the file now is):
  a crash leaves the old file whole with its old hash; a second open finds a current prefix hash and does nothing. Every
  statement appended after `list` is built by the normal tail, so an append made after the rebuild was written is not lost.
  A file built AFTER the edit already has a current prefix hash and never meets it.
- It runs **inside the open** (10 s, main thread of the worker only): for a table that stays small (a row per task). A big
  table needs a format step and a backfill, not this.
- Any other hash is `damaged` as before, never wiped. That includes a file of a build from before the earlier list (one whose
  list differs in other ways): it is not covered and stays untouched.
- The proof is the plugin's test: a file built from `list` with rows in every table opens, keeps every row and takes the new
  value; a failing `rebuild` leaves it whole; a file of the current list opens untouched. Example: Loops (`LOOPS_EARLIER`,
  `round_runs` gained `'completed'` in 8fa129e0df; the earlier list is the build at 784048c8f9, written out in
  `schema-earlier.ts`).
- A `rebuild` is **trusted**: its statements run as written (a DROP TABLE among them), because plugins are compiled in. The
  plugin's own tests are the guard, so they must include (1) the fixture test (rows in every table, every nullable column set,
  the rebuilt file equal to a fresh one) and (2) a wiring test that opens the plugin's REAL worker module on such a file: a
  worker that forgets `earlier` is the damaged file again, and a unit test that calls `openSchema` directly cannot see it
  (`earlier-wiring.test.ts`).
- A later append to the plugin list is safe: the stamped hash is the current list's prefix of `list.length` statements, so the
  tail builds the appended statement. Never cut or edit `list` to make a test pass: that would mark an old file current
  without the table.

## What a step failing looks like

`upgrade_failed`: the file is named (and the line, for a journal), and it is exactly as it was.
It is asked again only when the file changes.

## Declared choices

- **One upgrade per file.** However many calls reach a journal at once, one stream runs; the others are refused with `store_upgrading`.
  The background walk upgrades one journal at a time and leaves the next member for its next page.
- **A bad line stops a journal's upgrade** (decided, N3). One line that cannot be parsed in the middle of an `N - 1` journal makes the whole upgrade `upgrade_failed`, naming the line, and nothing is written. Today's reader would skip such a line; the upgrade does not drop data on its own.
- **Restoring an `N - 1` file at a path that was already upgraded** (an owner copies an old file back) reads `lower_format` until the daemon restarts: the host remembers a path it has brought to `N` (N5). `remove` is refused while its upgrade runs.

## `upgrade: { none: '<reason>' }`

For a file whose data is **not** upgraded when its format changes. The reason is mandatory and a reviewer reads it.
`vault/holds.jsonl` is one: hold evidence is never rewritten, so its format changes only in a major release.
A `sqlite-cache` needs none: it is dropped and rebuilt.

## The check that keeps it honest

`scripts/validate/upgrade-fixture.ts` runs in `fy check`:

1. A step needs a fixture `tests/fixtures/upgrade/<name>.v<N-1>.<ext>` in its own package (real bytes the old release wrote; a JSON or JSONL fixture says `"format": N-1` first) and a test that names it.
2. A `format` bump against the base branch on a def with **no** `upgrade` fails (a cache, a secret and `none` are exempt). It compares with `origin/rebuild/5.0-after`, and compares nothing when that ref is not in the checkout.
3. `run` comes from a `<name>.upgrade.ts` that imports only `@ferretry/std` and `zod` and names no clock, IO or randomness.
4. `one-format` stays: the **reader** accepts exactly one format.

Design: `docs/design/redesign.md` §9.1 rule 3 and §9.3.

## The schema record: a changed schema without a step is red

`scripts/validate/store-schemas.ts` runs in `fy check` (so in the `a-rebuild-checks` hook and preflight). The incident it
exists for: a word added to `ROUND_RUN_STATES` changed a CHECK inside `loops.sqlite`'s schema list, the stored schema hash
no longer matched, and every existing file was `damaged` (`StoreDamagedError`), because no step was written. From the day the
owner's data is never wiped, that cannot reach a release.

`config/store-schemas.tsv` has one row per declared stored file: `id` (`<package id>:<path>` of its `defineState`; the path, not
the def's name, so a rename keeps its history), `kind`, `format`, `statements`, `hash`, and `covered` (how the last change was
covered). The hash is **computed**, never typed:

- **sqlite:** the kernel's own `schemaHash` (the value stored in the file's `meta` and compared on open) over the list the file's
  worker serves with, plus the step's `add`. The worker modules are read through the kernel's `takeServed`, so a CHECK built
  from a contract list is in the hash exactly as it is in the file.
- **`json` / `jsonl` with a zod `schema`:** sha-256 of the canonical JSON Schema of the reader's input side (`.strict()`, enums,
  literals, defaults, `format` fields). There is no kernel hash for a document, so this is the one hash the check defines. The
  conversation `*.jsonl` files, and every document whose reader parses in `daemon/`, carry no `schema` on their defs (a schema there
  would change the read), so the check hashes the schema `LINE_SCHEMAS` names for each: the export the reader really parses with
  (`file` + `name`). Where the reader walks an envelope by hand (`restarts.json`: `{ queued: [entry] }`), the entry says `wrap` and the
  check puts the envelope together over the entry schema; `store-schemas-writers.test.ts` proves what the REAL writer writes passes it,
  strictly. A name that no longer imports is a gap that says so, red when the base had hashed it.

The check says:

1. **The record is the code.** A new store, a changed hash or a changed `format` with the row left behind is red, naming the
   store, the recorded and the new hash. `bun scripts/validate/store-schemas.ts --write` rewrites the record.
2. **A change must be covered, judged against the base branch's record** (the merge-base with `origin/rebuild/5.0-after`, or
   `FY_CHECK_BASE`; a shallow clone reads the ref's tip; a base the checkout does not hold compares nothing locally and
   **fails the job in GitHub Actions**; a base with no record yet, the change that introduced the file, compares nothing).
   - **A sqlite file is covered only if the KERNEL opens the old file.** The check builds the old file in memory (the recorded
     list is a prefix of the new one, or an `earlier` list) and runs the kernel's own `openSchema` on it with the new list, then
     every deferred statement. What the kernel refuses is red here with the kernel's sentence. So: `tail` is statements
     APPENDED at the same format that the kernel builds (CREATE TABLE/INDEX/VIEW/TRIGGER, one statement, no comment; an `ALTER`,
     an `INSERT` or a commented CREATE is refused); `step <from>→<format>` is the format up by one, a real `upgrade: { from, add }`
     and the old list a PREFIX of the new one (an edited CHECK with a format bump and an `add` is refused: the kernel says
     `damaged`); `earlier` is an edit whose old plugin list the worker registers, matched by the hash of that list ALONE (never
     with the step's `add`), with a non-empty `rebuild`, a test in the worker's package that names the old hash, and a rebuild
     that leaves the tables, columns and indexes a fresh file has. `upgrade: { none }` is refused on a sqlite file: it has no wipe
     path.
   - **A document** needs `format` up by one and the def's `upgrade` (`{ from, run }`, or `{ none }` which a reviewer reads).
   - Anything else is red. **There is no "compatible" marker and no escape hatch**: adding an optional field to a document is a
     hash change too and takes a format bump with a step (an identity `run` is a step). `--write` refuses a change this rule
     refuses, so it cannot be used to launder one. A row may not leave the record while its store is declared.
3. **A store the check cannot hash is a recorded gap, never silence.** Its row has kind `uncovered` and the reason; a NEW such
   store is red until the row is committed on purpose, a hashed store that stops being hashable (a worker module no longer
   readable) is red, and so is one the base had hashed. `bun scripts/validate/store-schemas.ts --list` prints them. **Declared
   gap:** a change to the shape of an `uncovered` file is not caught. Naming its reader's schema in `LINE_SCHEMAS` (or giving its def a
   zod `schema`) closes it. Five declared files are gaps today because no code parses them as a document (`NO_DOCUMENT` in the check
   holds each reason): `advertisement.json`, `limits-applied.json`, `moves/*.json`, browsers `data.json`, and `monitor-tick.json` (rewritten
   at every tick, nothing kept). The day a reader appears, its row turns into a hashed one in the same change.
   `sqlite-cache` (dropped and rebuilt), `secret` and `opaque` files carry nothing an upgrade could keep and have no row.

**Declared gap, document hash:** the hash is of the JSON Schema, so a `.refine()`, `.superRefine()`, `.transform()` or
`z.custom()` is invisible to it: a change to only such a check does not move the hash. A step is still needed when it narrows what
old files hold; the check cannot see that.

**JSON columns.** A worker-db column that holds a JSON document (`body_json`, `request_json`, a task's `body`…) is a stored form too:
the CREATE text says TEXT, the zod schema is what the document must be. `scripts/validate/stored-columns.ts` lists every one (`COLUMNS`),
and each is a row of its own in the record (`<store id>#<table>.<column>`, kind `column`, the store's `format`).

- **Which schema.** The one the READER parses with. Where the reader only casts (`JSON.parse(x) as T`), the one the WRITER checks the
  document with, put together in the check from the program's own exports (`read: 'cast'`): `body_json` is the agenda document
  (`whereWeAre`, `rounds`, `links`, the item `page`) or a topic's, `content_json` a version row of either kind. Nothing is invented for
  the program, and `stored-columns.test.ts` proves that what the REAL writer writes passes it, strictly (no key left over).
- **What is red.** The same rule as for a file: the record must equal the code (`config/stored-columns/<id>.json` holds the JSON Schema
  itself and is written by `--write`), and a change is judged against the base's file.
- **What covers a change.** A column has no step of its own: the kernel refuses a step with no `ADD COLUMN`, and a step only goes up from
  the format just before, so a computer that skipped one update could not open its asks. So a change is covered when the check PROVES from
  the old and the new schema that every old document is still right (`widerProblem`): a new property that is not required, a new member of
  an enum or a union, a looser limit, a requirement dropped. The row then says `wider`. Or when the store's own `format` moves up by one with
  an `upgrade` that has a `backfill` (`step <from>→<format>`). **Red:** a property gone or renamed, one that became required, a type
  changed, an enum or union member gone, a tighter limit, a `default` changed, and every keyword the comparison does not know. On a column
  the reader only casts, a new property with a `default` is red too: a cast fills no default. There is no word a person can write to say "it is fine".
- **A new column, or a column named `*_json` that is parsed as JSON, must be named.** `stored-columns.test.ts` reads every worker-db
  store's tables and goes red on a column that ends in `_json`, or that its package parses with `JSON.parse` / `json_extract` / `json_each` /
  `json_valid`, and is neither in `COLUMNS` (with its schema, or a gap with its reason) nor in `NOT_JSON` (with the reason it is no document).
  **Declared limit:** a column parsed through a helper the scan cannot see is not found.
- **Gaps** (no schema on either side, each with its reason in `COLUMNS`): `ask_objects.answering`, `rounds.checkpoint`,
  `round_outbox.built`, `round_judged.needs`. The kernel's standard tables (`requests`, `outbox`, `changes`) are the kernel's own format.
  The Tail host's two files (`tails.sqlite`, `launches.sqlite`) are not worker-db stores; their JSON text columns are not covered.
- **The other databases.** Only a worker-db store keeps data a person made, so only those are rows. Every other SQLite file in the
  repo is a `sqlite-cache`, dropped and built again by the kernel on a format change from other files, so a changed form costs nothing
  and none has a row: the ferrets session index (`index.sqlite`, from the session folders), the conversation index (two files, from the
  transcripts), the registry search index (`find-index.sqlite`, from the lists), the usage analytics (`analytics.sqlite`, the next
  ingestion pass writes it again from the session documents) and the terminals call meter (`calls`: built from the ferrets' tool records;
  only its last 30 days are lost, nothing the owner wrote). The lineage store is worker-db and a row of its own; its columns hold no JSON,
  which the guard checks. If one of these ever stops being a cache, its def stops saying `sqlite-cache` and the check goes red for it.
- **Declared gap, as for a file:** a `.refine()`, `.superRefine()`, `.transform()` or `z.custom()` is invisible to a JSON Schema.

Way forward only: old data read by new code. Nothing checks that an old release can read a newer file; the product does not
support that. The two sqlite files the Tail host keeps (`tails.sqlite`, `launches.sqlite`) are declared in the check itself because
no `defineState` names them; they have no `format`, so only appending (columns included, as the host opens them) is covered.
A step upgrades from `format - 1` only: a record at format 1 and code at 3 is refused (`too_old`), unless the def says `{ none }`.

**A store cannot leave the record by vanishing from the code.** A row the base recorded whose store no def declares now (a `sqlite`
def turned into a `sqlite-cache`, whose opener WIPES the file on a format change; a path or package that moved; a def the scan can
no longer name) is red until the record says it was deleted and why:
`bun scripts/validate/store-schemas.ts --write --deleted '<id>=<reason>'` (a `deleted` row stays in the record). A `defineState`
whose name is not a literal or a same-file constant is itself a recorded gap (`<package>:unnamed@<file>#<n>`), unless it
states a `sqlite-cache`, `secret` or `opaque` store (the sealed-document and stuck-frame factories).
The same hash with the format moved is judged like any other change: a sqlite file needs `upgrade: { from, add }`, a document its
`upgrade`; `{ none }` on a sqlite file is refused.

**Declared limits.** (1) A base commit that holds no record (a pull request into a branch before this file existed, or the
`check-base.sh` ANCHOR fallback) compares nothing: only rule 1 runs there. (2) The probe file is empty, so a `UNIQUE` index added
over rows that already hold duplicates passes the check and fails on the owner's file; a new `UNIQUE` index needs a reviewer's
eye. (3) The `earlier` check proves the rebuild's SQL runs and leaves the same tables, columns, CHECKs and indexes as a fresh file;
it does not copy rows, which is what the test the row requires is for.

**The join step.** After merging a change that adds an `earlier` entry or a step (loops' `earlier-schema`, or any later one), run
`bun scripts/validate/store-schemas.ts --write` and commit `config/store-schemas.tsv`: the row moves to the new hash with its cover
(`earlier`, `step <from>→<format>`, `tail`). Until then the check is red on that store, which is the point.

**What a reviewer must read.** The check proves a cover is real; it cannot judge it. A reviewer reads every row whose `covered` is
`none` (data dropped on purpose), `earlier` (the `rebuild` SQL and whether it keeps every row) and `deleted` (the reason), and every
new `uncovered` row. A step removed later at the same hash and format is not seen by the check (the package's own tests guard it), and a
file that changes from `json` to `jsonl` with the same schema is hashed the same: say so in review.
