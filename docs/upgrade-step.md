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

| File                 | When it is upgraded                                            | Meanwhile                                                                                                                      |
| -------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| JSON document        | the first call that reaches it (one document, one slice)       | that call waits one slice                                                                                                      |
| JSONL journal        | at open, in the background, in 256 KiB slices under the Pacer  | every call answers `store_upgrading` (503, `retry-after`, `percent`); it did nothing, so the same request id may be sent again |
| Collection member    | its first read, or the background `state-check` walk           | as above                                                                                                                       |
| Core piece           | at open, **before it serves**                                  | Gate and Vault fail closed, as when damaged                                                                                    |
| `sqlite` (worker-db) | `add` = `ALTER TABLE … ADD COLUMN` only; `backfill` in batches | built in CORE-76b; refused with one sentence until then                                                                        |

A reader never sees an empty file, a damaged one or two shapes. The source is never edited in place:

- **JSON:** the new text goes to a temp file, then a rename. The rename is the commit.
- **JSONL:** lines stream into `<file>.upgrading`, then a rename. A crash leaves the source whole; the next open starts again from line 1.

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
