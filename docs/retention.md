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

**When `deleteAfter` is switched on or shortened, the first pass that finds ferrets due deletes nothing.** The setting never worked for ferrets before, so what is due can have
piled up for months. The owner gets one agenda item: how many, the first ten by name, title, folder and the day they stopped, all of them with
their ids in a tab, and a **Keep** press beside each and for all (`fy session pin <id>` works too). Its two buttons are
**Delete them in 7 days** and **Never delete any** (which sets `deleteAfter: off`). **Nothing goes until they press the first one, and then for
seven more days** in which the computer runs (one look counts at most a day, so a clock that leaps ahead does not end them), however long that takes; then the setting works as written for that age and any longer one. **Off forgets the yes, and a shorter age is asked
afresh** with its week: both may find a pile nobody has looked at. Off, or any other age, also ends a pass that is deleting, before its next ferret. Closing the item starts nothing, and it asks again a week later; Later only puts it off. Until it has begun: switched off, or
nothing due any more, ends the warning; a changed age is asked again with a week of its own, and so is an item that ended without the owner;
an item that cannot be raised, or a step that cannot be read or written (`state/ferrets/delete-warning.json`), deletes nothing.
`fy purge` never waits for it. The one yes stands for all that become due later. The brake is `DeleteWarning` in Ferrets, asked through `Archivable.mayDeleteBySetting`.

**Keep.** The owner can keep an archived ferret: on that item, and for every archived one in Settings › ‹machine› › Old ferrets. It stays
archived (a pin is another thing) and nothing deletes it, `fy purge` included, until they let go of it **and one more day has passed**: once
deleting has begun the next pass is a minute away, so a press by mistake is seen ("Let go: goes tomorrow, Dec 30") and taken back first. The marks are
`state/ferrets/kept-ferrets.json`; one that cannot be read deletes nothing, and the mark is asked for in the same step that writes the
tombstone, so a Keep pressed until then counts. "Keep all" is every one there is in the moment of the press, not only those on the screen.
Keep asks for `fleet.use`. Letting go (`POST /v1/archived-ferrets/let-go`) and the two buttons (`POST /v1/archived-ferrets/deleting`) ask for `fleet.configure`,
like the purge; a ferret may press none of them.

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
(`retention.purged`). A purge never touches a transcript, a config file or a secret, and where ferrets are deleted (the dry run, the
result, and the question an edit of `deleteAfter` asks the owner) it says so: "What was said stays on this computer in the agent's own files."

## Purging a ferret (`kind: ferret`)

In the ferret's own lane, in this order: (1) it must still be archived (the lineage row, the only archive record) and not held in memory, and nothing may be
unfinished (a send begun and never settled, a move in flight); (2) the **tombstone** — `purge: started` on its lineage row —
is committed **before any file goes**, so every door that looks it up through Ferrets then answers `410 ferret_purged` and a late write throws instead of
making the folder again; (3) its session folder (`state/ferrets/sessions/<id>`), then its other documents, then `ferret.json` LAST, are removed, and `purge: done` takes the row's archive facts (name, times) with it; (4) `purge: done` is committed (a commit that fails counts as "gone", never "deleted").
A crash between (2) and (4) leaves `started`, which the runner finds by one indexed query and finishes. The lineage **row
stays** (who started whom never changes) and the tombstone is **final**: a put of the same id never clears it, a boot never
reads or holds a purged ferret (even one whose `ferret.json` a crash left behind) and never forgets its row. **The boot always reads the index** (one page on a machine that never archived or purged): there is no
purge mark file and no flag to delete by hand that could make a boot skip a tombstone, so a purged ferret is never revived.
Its whole id answers `410 ferret_purged` at every door that looks it up through Ferrets; its old name answers `404`, because its names went with its documents. Its chat, open or opened by an old link, says that the ferret was deleted, asks nothing more and has no box. Words a person had
started to write there stand under it, from this device, with Copy; files that were added and not sent are named.
A page left open does not hold its ferret back. **If the boot cannot read the index, no archive or purge runs and the database is not written** until a background read succeeds and reconciles memory with it once (CORE-79; docs/session-archive.md): the tombstone is only ever read, never guessed. (The state port's atomic write already fsyncs the folder after its rename, so the database file
and every document survive a power loss together.) A write that revives an archived ferret while a
purge is under way gets the purge's answer: `not_archived` for the purge, or `410 ferret_purged` for the write — never both. The harness's
own transcript lives outside every folder named here and is never touched. Claude Code would delete a chat of its own that is older than 30 days each time it starts; a ferret's settings say 90 days (`cleanupPeriodDays`, `kept-chats.ts` of its plugin), unless the person's own settings name a number. **The agent's private home stays too** (`state/<harness>/agent-homes/<id>`): some agents
keep what was said inside it, and every deletion says that this stays.

**What Terminals keeps goes a little later**: the closed lines of the ferret's agent (`state/terminals/held-pipes/<id>`), its control history and its launch scope
(`terminals.json`). A purge announces nothing, so Terminals asks Ferrets after a start and every ten minutes, and removes only what Ferrets says is a finished
purge; an answer that cannot be given keeps everything, and an agent that cannot be proved gone keeps its lines.

**An answered item that is archived** goes on saying what became of its answer (it waits for a stopped ferret, it arrived, the ferret is gone).

### Declared gaps

- Sends do not use the attempt ledger yet (`SEND_THROUGH_TAIL` in `packages/core/mailbox/daemon/index.ts` is off), so no home holds an attempt file and the next point describes what waits. A message to a ferret on a linked computer is refused meanwhile.
- Mailbox removes its per-ferret `state/mailbox/<ferret>/attempts.jsonl` after listen and every ten minutes: one nonoverlapping pass asks Ferrets for positive completed-purge evidence, eight files per loop turn, and closes each writer before deleting. An unavailable answer keeps the file until a later pass. Immediate purge notification is deferred. Only Tail-owned prepared and handed-unanswered attempts block purge; acked, unknown and unconfirmed attempts do not. The attempt file keeps ids, times and unresolved-word fingerprints. A word claim also keeps the actual outbound text and its masked fingerprint, including after an unconfirmed fate, so a later positive own-words probe can resolve queue inheritance. Ending that claim drops the text in the same write.
- **An item that waits for the owner keeps its ferret while the age rule deletes by itself** (`remove(id, true)`, asked of the Agenda as the archive asks it): its answer would
  reach nobody. `fy purge` is a person's own word and is not stopped.
- "Unfinished" (`in_use`) reads the ferret's effect ledger, its moves, and a pending or unknown receipt of the kernel's
  exactly-once store (CORE-6d) whose caller is that ferret (`ferret:<id>`). The Mailbox's own outbox rows and the
  auto-resume record are still not read: they do not answer by ferret yet.
- Per-ferret entries in global documents (`tokens.json`, `names.json`, `worktrees.json`, `restarts.json`,
  `auto-resume.json`) are not yet removed: CORE-72 turns them into per-ferret collections.
- A deletion **by the setting** (not `fy purge`) writes a log line, not an audit line: a job has no caller for Gate to record.

Usage keeps no context fold files. Context and sessionSpend share a memory-only LRU: at most 2,000 folds and 64 MiB estimated heap (four times JSON character count), with a 4 MiB per-fold share. Active readers are pinned. Eviction or restart rebuilds from the transcript; giant reads show progress. A fold that cannot advance within its share stays partial and its worker goes idle. A purged or unreadable transcript drops its fold when next read.

Context validates file identity (the harness token includes inode), size, mtime and a bounded tail checkpoint before serving a warm fold. Replacement, truncation, same-size edits or checkpoint mismatches restart the read. Declared limit: an edit far back combined with an append during the same read can escape the tail check; supported harnesses only append.
