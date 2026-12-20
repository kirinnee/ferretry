# Retention

What leaves memory and what leaves the disk, in **one** file (`config/retention.yaml`) and **one** runner (the kernel's).
It replaces `config/archive.yaml`: one setting per fact, no reader of the old file.

## The file

```yaml
format: 1
kinds:
  ferret: { archiveAfter: 72h, deleteAfter: off } # the default
  task: { archiveAfter: 7d, deleteAfter: off } # the board lane's default
  ask: { archiveAfter: 7d, deleteAfter: off } # Asks: answered and dismissed asks (an open ask is never archived)
```

| Key            | Meaning                                                                                                                                                             |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `archiveAfter` | How long after a thing ended it leaves memory (it stays on disk and readable). `1h`–`365d`, or `off`.                                                               |
| `deleteAfter`  | How long after it ended an ARCHIVED thing is deleted from disk (counted from when it ended, not from when it was archived). Default `off`: nothing is ever deleted. |

A kind with no entry keeps its default; a kind nobody offers is ignored. `deleteAfter` must be longer than `archiveAfter`.
An edit that turns `deleteAfter` on or shortens it **loosens** (it destroys data), so it is held for the owner; an
`archiveAfter` edit hides and never destroys, so it is never held. A broken file keeps its last good version in effect.

## The runner

Every plugin that has something to retire **offers** an `Archivable` for one kind (`kernel.retention.offer`). One kernel
job (every minute, housekeeping lane, under the Pacer) asks each offered kind what is **due** — `due(action, cutoff, limit)`,
an indexed query by the kind's own time, never a walk — and acts on those ids only. So a pass costs one query per kind and
action plus the due items, however much history there is. A page is 100 items; a tick takes at most 5 pages per kind and
action; a Pacer that says wait ends the tick. An item the plugin refuses (`in_use`) is not asked again for an hour.

The plugin owns the safety: `archive` and `remove` take **its own** per-id serial, re-check under it and refuse with a
reason. Contract: `Archivable` in `packages/core/kernel/contract/retention.ts`; test double and conformance checks
(`dueHolds`, `removeHolds`): `FakeRetention` from `@ferretry/kernel/testing`.

## `fy purge`

```
fy purge [--kind <kind>] [--older-than <age>] [--yes]
```

A **dry run** unless `--yes`: it lists what would be deleted (archived things only, oldest first) and changes nothing.
`--yes` deletes them, at most 500 per request and 15 s; it says when more remain. Deleting is `fleet.configure`: a remote
device must hold it and be unlocked with its passkey; the host's admin token is ungoverned. One audit line per purge
(`retention.purged`). A purge never touches a transcript, a config file or a secret.

## Purging a ferret (`kind: ferret`)

In the ferret's own lane, in this order: (1) it must still be archived (the lineage row, the only archive record) and not held in memory, and nothing may be
unfinished (a send begun and never settled, a move in flight); (2) the **tombstone** — `purge: started` on its lineage row —
is committed **before any file goes**, so every door then answers `410 ferret_purged` and a late write throws instead of
making the folder again; (3) its session folder (`state/ferrets/sessions/<id>`), then its other documents, then `ferret.json` LAST, are removed, and `purge: done` takes the row's archive facts (name, times) with it; (4) `purge: done` is committed (a commit that fails counts as "gone", never "deleted").
A crash between (2) and (4) leaves `started`, which the runner finds by one indexed query and finishes. The lineage **row
stays** (who started whom never changes) and the tombstone is **final**: a put of the same id never clears it, a boot never
reads or holds a purged ferret (even one whose `ferret.json` a crash left behind) and never forgets its row. **The boot always reads the index** (one page on a machine that never archived or purged): there is no
purge mark file and no flag to delete by hand that could make a boot skip a tombstone, so a purged id always answers
`410` and is never revived. **If the boot cannot read the index, no archive or purge runs and the database is not written** until a background read succeeds and reconciles memory with it once (CORE-79; docs/session-archive.md): the tombstone is only ever read, never guessed. (The state port's atomic write already fsyncs the folder after its rename, so the database file
and every document survive a power loss together.) A write that revives an archived ferret while a
purge is under way gets the purge's answer: `not_archived` for the purge, or `410 ferret_purged` for the write — never both. The harness's
own transcript lives outside every folder named here and is never touched.

Usage refuses cached figures for a deleted ferret as soon as its committed tombstone is visible. A fold written while
deletion is in flight is checked again after the write and removed. Any usage figures left by a crash go within
15 minutes: Usage sweeps its fold files at boot and every 15 minutes, in bounded batches. Archived ferrets keep their
figures. If Ferrets cannot prove committed retention standing, Usage removes nothing and retries on a later sweep.

### Declared gaps

- "Unfinished" (`in_use`) reads the ferret's effect ledger, its moves, and a pending or unknown receipt of the kernel's
  exactly-once store (CORE-6d) whose caller is that ferret (`ferret:<id>`). The Mailbox's own outbox rows and the
  auto-resume record are still not read: they do not answer by ferret yet.
- Per-ferret entries in global documents (`tokens.json`, `names.json`, `worktrees.json`, `restarts.json`,
  `auto-resume.json`) are not yet removed: CORE-72 turns them into per-ferret collections.
- A deletion **by the setting** (not `fy purge`) writes a log line, not an audit line: a job has no caller for Gate to record.

Usage keeps at most 2,000 disposable context folds. A new disk write evicts first: ended ferrets before live ones, oldest first, while active reads, analysis working sets and queued partial background reads are pinned. A failed removal skips the new disk write; the current answer still uses its in-memory fold. Startup repairs older homes above the cap in batches of 32. Evicted folds are rebuilt on demand, and missing transcripts remain explicitly unavailable.
