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
