# Session archive

A daemon keeps every session it ever ran, and nearly all of them are finished. **Automatic archiving is ON** (CORE-21):
a finished autonomous ferret that ended more than **72 hours** ago leaves memory — its record leaves the ferret registry,
the session store's index and the live ferret list (`GET /v1/ferrets`). It is archived, not deleted, and
`GET /v1/archived-sessions` lists it. `config/retention.yaml` (`kinds.ferret.archiveAfter`) changes the age and `off` stops
it; deleting an archived ferret is [docs/retention.md](retention.md) (`fy purge`, or `deleteAfter`, whose first time the owner is told first).

**Boot reads only the live ferrets** (plus the lineage index, below): with 10,000 ended ferrets on disk the boot opens
the records of the ones that are not archived and nothing else.

## The lineage index

An archived ferret's record leaves memory, but **who started whom does not**. A compact **lineage index** holds one small
row for every ferret ever started — id, parent, mode, state, when it ended, archived — in `state/ferrets/lineage.sqlite`
(a worker-db file with an append-only schema) and in a plain in-memory map (about 610 bytes a row in the JS heap, M: 6.1 MB
at 10,000 ferrets; the file holds ~110 bytes of it). It is the **one authority for `mayTouch` and `isAncestorOf`**, so a
live helper of an archived lead keeps exactly the reach and the grants it had. Every caller reaches it through the registry
(`registry.mayTouch`) or through `FerretsApi.mayTouch` (Warden, Packs, Agenda routes, Usage, the conversation files menu,
turns and compact-at, the Mailbox harness seam, forks, folder listing, restarts); Asks reads `leadOf` from it through
`agenda.context`. **Fail closed:** an id the index does not know is touched by nobody, not even by itself.

- **Boot** reads the index by keyset pages (it stops when a page does not advance), then the records of ferrets that are not
  archived: both the index and the session store's archive record must say archived to skip one. With nothing archived (in the store AND in the database) the
  index is not read, and a ferret a purge began on is never held, whatever the store says. Where they disagree the safe side wins: the index says archived but the store does not (a revive
  that crashed) — the ferret is live; the store says archived but the index does not (an archive that crashed) — it is read
  once and moved. **An index that cannot be read (CORE-79) never writes the database:**
  every record on disk is read and held live this run (nothing can say which are archived), the log says so in one sentence,
  and the durable mirror is **held, not attached**. While it is held, `flush` answers "not committed" (so no archive commit and
  no purge tombstone is reported done), the archive and purge passes ask nothing (`due` and `dueDelete` answer a failure),
  and an id the index does not know is touched by nobody. The index is read again **in the background** (1 s, doubling to a
  60 s cap, forever; the daemon is up the whole time, and a read that fails part-way applies nothing). The first whole read
  reconciles memory with the database **once**: a purge mark always wins (the row is kept; a record the daemon holds running is not evicted, and a `started` purge never removes
  the files of a ferret the daemon holds: it answers `in_use` and leaves the tombstone for a later pass); an archived row wins over a ferret that is still
  `stopped` in memory **and was not touched since the database archived it** (its record's `stateAt` is not after the row's
  `archivedAtMs`; the record leaves memory, and the session store lets go of its index rows and each is announced as archived,
  as the archive pass does); a stopped ferret whose record moved after that (a write started it and it ended again) is memory's,
  written back like a revival; an archived row loses to a ferret that is running in memory (it was revived
  meanwhile: the revival is written back and its `archive_info` cleared); a ferret started meanwhile is written back; a
  database row whose ferret has no record is forgotten, a tombstone never. The declared residual: until that read, an archived
  ferret whose files remain is held live in memory (and so is listed). A write that starts it revives it for real and wins the
  reconcile; a write that moves no record (a pin, a mailbox note, a rename) leaves it `stopped` and untouched, so the reconcile
  archives it again and the write is undone until the next one (no file is lost). The retry loop ends at once when the daemon stops.
- **The pass** picks its ferrets from the index by end time — one indexed query, oldest end first, paged by a cursor kept
  between passes, at most five pages a pass — so its cost is the due items, never the history. A kept ferret (pinned, on a
  task, with an open agenda item) at the front never starves the ones behind it. The rule and the keep signals are
  unchanged; a lead still leaves only after its helpers.
- **Order (security):** the row that says archived is committed to the index's database before the record is evicted and
  `FerretChanged` `archived` is announced. A crash in between leaves the ferret live. An index that cannot commit evicts
  nothing. **The commit takes time, so every ferret is checked AGAIN right before it leaves:** one that a resume or prompt
  put back running meanwhile (its row is reset to not archived), or that the session store no longer calls archived, is
  un-marked, kept in memory and retained in the session store, and nothing is announced; the registry itself refuses to
  evict a held record that is not `stopped`.
- **Reads** of an archived ferret (`GET /v1/ferrets/:id`, a pin, the agenda context) are answered from its documents on
  disk and bring nothing back, **and so is a read of its transcript** (Context, the chat, the commands filler), of what it is
  stopped on (`FerretsApi.prompt`, which an open page asks again and again: a page left open must not hold its ferret back from the
  archive) and of the models it may be changed to (`runtimeControl.models`, which its open chat asks; a change of the model writes). The transcript ones go through
  `FerretsApi.reading`, which builds the transcript members from the record on disk, never through `harness`, whose other
  members write. **A write brings it back:** a non-GET route naming it, a `FerretsApi` call that writes
  (resume, attach, rename, the Mailbox harness seam, ...), or any write to its session files; the record is read by id,
  once, however many writers race. The revival is announced once as `FerretChanged` `revived` (never `started`), after the
  "no longer archived" row is committed to the lineage database (a commit that failed warns once and the announcement
  follows the next commit); Board un-archives that ferret's open steps on it.

## What it does

- A session is archived when **all** of these hold:
  1. It is **autonomous** — `mode: auto`, the same fact the app's Agents filter uses. A session a person drove
     (`mode: interactive`) is never touched, whatever its age.
  2. It has **ended** (`completed`, `failed`, `stalled` or `stopped`) and records when (`finishedAt`). An ended
     session with no end time is kept: its age is not known.
  3. It ended **at least 72 hours ago** (`archiveAfter`, from `retention.yaml`).
  4. Nothing outside it keeps it (below).
  5. Every session that names it as `parent` is itself archived or archivable in the same pass. A lead outlives its
     sub-ferrets in the live set.
- **When unsure, it keeps the session.** A session whose documents cannot be read, and a keep signal that cannot be
  read, both keep it.
- **Whose child a ferret is comes from the lineage index**, which has a row for every ferret: there is no "unknown lineage" to
  guard against, and an id the index does not know is never offered to the rule.

## What keeps a session live

| Signal                          | Source                                                                      |
| ------------------------------- | --------------------------------------------------------------------------- |
| Pinned by the owner             | the agent pins                                                              |
| Owns or is assigned a live task | the board: not dropped, lane not `closed` or `shipped`; unknown lane = live |
| An open agenda item             | the session's own agenda board                                              |
| A live child, in any form       | the rule itself (5 above)                                                   |

A session that is revived, resumed, pinned, or written to for any reason comes back (below), so none of these is
decided once and for ever. (One that is only **forked from** is read, not written, so it stays archived: see **Declared
gaps**.)

## Where an archived session is

**Nothing moves.** The session's directory stays under `state/sessions/<id>/` with its documents, journal, agenda,
channel and media. **The lineage index is the only archive record** (CORE-20b; there is no `archive.json`): the ferret's
lineage row carries the archived flag, and one small `archive_info` row beside it, in the same database and the same
transaction, carries what an archived ferret keeps — when it left, the agent name it answered to, its configuration times
(what the callsign hold is measured from) and the journal sequence it ended on. A revive or a purge deletes that row with
the flag. Boot, the archive pass, a revive, the purge and every listing (`GET /v1/archived-sessions`, `fy send <name>`,
the name hold) read the index in memory; none reads a document. Archiving in place was chosen over moving directories
because every subsystem that writes into a session directory (the agenda, the channel, the board's stamps) keeps working
with no second path to teach it, and a crash can never strand half a move. The "archived" row is committed to the database
**before** the record leaves memory, and an index that cannot be read makes every session live again — the safe direction.

An archived session is **out of**: the session store's index and the live ferret list, `GET /v1/ferrets` (a stopped ferret is in
exactly one of `GET /v1/ferrets` and `GET /v1/archived-sessions`; one whose record says it is running is listed live even
while the archive still names it, see **Coming back**). Nothing is deleted to do it: the list leaves out what the archive
document names for a stopped ferret, so a revival puts it back with no other write.

An archived session is **out of** the ferret registry's memory too (its record, details and wait are dropped; its lineage row
stays) and so out of every walk of the registry. Its record on disk is untouched.

An archived session **still answers**:

- `GET /v1/ferrets/:id` (by id or by name), its transcript, journal replay and history — lazily, from disk. A read
  does not bring it back.
- Task links and the app's "open session": they name the id, and the id resolves.
- `findSession`: an archived id is a session that exists, so references to it (a task's owner, an agenda owner) do not
  go stale.
- A name: the lineage index keeps each archived session's agent name, so `fy history <name>` finds it and `fy send <name>` resumes it,
  as they did when it was live, with no read of its documents.

## What the archive deliberately still honours

Three facts were derived from the live list, and would have changed silently when a session left it:

- **Callsigns.** A name is held for five days after its session ends. The lineage index keeps the configuration times that
  hold is measured from, so an archived session keeps its name for the same five days and `fy send <name>` never meets
  a second session of that name.
- **Analytics.** Ingestion forgets a stored row only when the ferret's folder is really gone. Ferrets names the archived
  ones to Usage (`archivedFerrets()` on the insights port: ids only, newest archived first, from the lineage index in memory, no
  disk walk), so the rows ingested when they ended stay. A stored row whose ferret is in neither the live list nor the archive is
  not simply dropped: Usage asks Ferrets (`foldersGone(ids)`, only for the ids about to go) and a row goes when the answer is a
  finished purge, or an id this machine never held. A ferret whose record could not be loaded at boot is in neither list while its
  folder is there, so its row stays. While the lineage index is still loading, or could not be read, both answers are `undefined`
  ("not known", never "nobody") and a pass deletes nothing. Each pass reads the live list FIRST and the archived list after, so a
  ferret archived between the two is in at least one. An archived session with no proven row (the store was rebuilt, an older
  daemon swept it, or its transcript could not be read when it was brought back) is read on demand from its own documents and its
  transcript, newest first, **48 a pass** (`ARCHIVED_READS_PER_PASS`; one pass a minute while any are owed, so 10,000 archived
  ferrets take about 3.5 hours; the never-read go first and only they ask for the next pass in a minute). One read without a
  proven row (nothing came back, the gate refused it, or its transcript was refused) is asked again after 15 minutes, as a live
  session's is, with only what is left of the 48 after the never-read ones; after three such reads in a row it waits a day. Rows are keyed by session id, so a session brought back is
  never counted twice. A **revive** is not a deletion of history: while it runs it is no ended session, so its row is dropped as
  before, and the next pass writes it again when it ends for real. A row stored with "no price" for its model stays so: a stored,
  proven row is never read again, so a price added later than the archive does not reach it.
- **Session credentials** do not resolve for an archived session, because an archived ferret is a STOPPED one and a
  stopped ferret's token authenticates nobody (`bearers:ferret`). The archive itself cuts nothing: the token directory
  is not touched, and a resume issues the ferret a fresh credential.

## Coming back

A **write** brings an archived session back into the live set: an event appended, its state or config written or
updated. That covers resume, revive, send and any other path that writes the session's own documents.
**Adopting a live pane back into a ferret** (`attach`, the Ferrets port's way for another plugin to hand one over) is not
one of them: it writes only the ferret's registry record (`working`), and the session's documents follow the registry
afterwards, on their own lane. `GET /v1/ferrets` therefore does not wait for that write: it leaves out an archived ferret
only while its record says **stopped**, so a ferret that is starting, working or idle is always listed, whatever the
archive says. The live index row is rebuilt first, then the archived flag (and its `archive_info` row) is cleared in the lineage database. If
rebuilding any session or ancestor fails, archive membership stays available for retry. Retention also repairs a missing live
row when the session is no longer archived, so a retry can recover an incomplete restoration.

**Pinning an archived ferret also restores live membership** (`POST /v1/ferrets/:id/pin`), including its ancestors,
through the same idempotent storage revival path, after the pin is saved. The journal index is rebuilt, so the ferret
returns to `GET /v1/ferrets` without another session write. If revival fails after the pin was saved, the pin answers
the failure, and pinning the same ferret again retries the revival without rewriting the pin document.

**A task or an agenda item does NOT revive an archived ferret in 5.0**: Board and Agenda publish nothing Ferrets
hears when one is attached. A task still in flight and an open agenda item keep a ferret from being archived in the
first place (`session.archive-keeps`); one attached after it left the live set leaves it archived until a write or a
pin brings it back. A keep that appears while a pass is committing is caught by the pass's own re-check of the keep
signals (below), not by the publisher.

## When it runs

The schedule runs unless `archiveAfter` is `off` (see **Setting**).

- **The kernel's retention job** (docs/retention.md) ticks every 60 seconds, asks the ferret kind for what is **due** by the
  cutoff `now - archiveAfter` (one indexed query of the lineage index, never a walk) and archives each, one by one, with
  the checks below. Ferrets owns no timer, no pass and no setting: a ferret leaves the minute it is old enough and not kept.
- **Bounded**: at most 200 sessions a pass. A pass that left qualifying sessions behind is followed one tick (a minute) later, not
  an hour later, so a first run over two thousand sessions finishes in a few passes without holding the event loop.
- Documents are read paced (25 at a time, the loop handed back between batches) and through the storage's document
  cache. The lineage database is normally written once per pass; a canceled commit or late revival writes its correction.
- Archiving holds the lineage root gates and sessions' lanes and re-reads each one as it is **now** before it goes, so a session revived
  between the decision and the act stays live.
- That check is of the **whole group**, not of each session alone. At the commit boundary the roster is rebuilt (the
  whole current live roster, every configuration read afresh in paced batches) and the keep signals are asked again; a lead
  goes only when every session naming it as lead has gone before it in the same commit. A child that revived, or was
  started, between the decision and the locks keeps its lead live; a pin, task or agenda item that appeared meanwhile
  keeps its session live. Every config write and the commit share one keyed gate per current lineage root: a writer
  already publishing finishes before verification; a writer queued behind the commit restores archived membership
  through the normal write path. Unrelated roots do not wait for each other. Child creation retains its lead and
  lets the config writer take the gate, so nested config writes never wait on a creation gate they already hold.
- **Reparenting has one revive-after window.** A config write holds only its current root gate. If publication changes
  its parent, it releases that gate and then retains the new parent and its ancestors through the ordinary keep path.
  A new parent archived during that window is immediately restored before the config write returns. Two roots are
  never held by a config writer at once, avoiding a lock-order cycle between opposite reparentings.
  A failed post-write config proof or parent restoration returns an error saying the config is already committed.
  Retrying the same write repairs any archived session in its parent's lineage, even when the parent is unchanged.
- A queued config writer or commit rechecks its root after acquiring the gate. If another write moved it, it releases
  the stale gate and queues again. Four unsuccessful acquisitions stop with an explicit retry error; a later archive
  pass can retry, so continual reparenting cannot trap a pass in a retry loop.
- The keep signals are also checked after the commit, with no document lanes held, to reconcile a signal that landed
  during the commit. That re-check, a write and a pin are the only revivals in 5.0 (Board and Agenda publish none).
- The archive record is changed **one turn at a time, in the store's own queue**: a change is applied to the lineage index as it
  is when the turn comes, and the turn ends when the database has COMMITTED it (a commit that fails un-marks everything and
  archives nothing). A revival and an archive pass on different sessions therefore never overwrite one another's change.
  Reconciliation and full index rebuilds use that same lane after taking their document barrier, so neither can
  erase a live row between restoration and the flag being cleared. Retention takes no document lanes and remains safe
  when a board publisher already holds them.
- Archiving **closes the file watches** held on the session's marker, config and state documents and recounts the
  cache and watch bound for the smaller live set. A later read of an archived session may watch again, within the bound.

## Seeing it

- `GET /v1/archived-sessions?limit=N` — `{ count, sessions }`: how many, and the newest `N` (default 100, at most 500)
  as ordinary session views. `limit=0` asks only the count. It is a separate route so an archived session can never
  slip into the hot live list. Like `GET /v1/ferrets`, it is not narrowed per caller (as today's route).
- `fy daemon status`, `GET /v1/health` and the app's "K older finished sessions archived" footer do not show the
  archive in 5.0 yet (declared below).

## Setting

One file, `config/retention.yaml` (the app and `fy config` edit it like any other config file); the ferret kind's key is
`kinds.ferret.archiveAfter`:

```yaml
format: 1
kinds:
  ferret: { archiveAfter: 24h }
```

| Value               | Meaning                                                                                |
| ------------------- | -------------------------------------------------------------------------------------- |
| `archiveAfter: 24h` | Whole hours or days a finished autonomous ferret stays live; `72h` is the default.     |
| absent              | **72 hours** (on): a finished autonomous ferret leaves memory 72 hours after it ended. |
| `off`               | Nothing more is archived; existing archives remain readable and revivable.             |

It is read at every tick of the retention job, so an edit takes effect within a minute, and a bad value is refused by the
config writer (the last good file stays in effect). `archiveAfter` never destroys anything, so no edit of it is held; only
`deleteAfter` is. It replaces `archive.yaml` and the `FYD_SESSION_ARCHIVE_AFTER_HOURS` variable: no plugin reads the environment.

**Board and Agenda must both have answered.** A pass runs only while Board (which ferrets own or hold a task still in
flight) and Agenda (which ferrets have an open agenda item) have each contributed their half of the `session.archive-keeps`
hook. While either is missing no pass runs, and a half that fails keeps every ferret it was asked about: an absent answer is
"keep live", never "archive". **Every answer is parsed** at the Ferrets boundary: Board's must be a list of exactly
`{ owner, assignee, dropped, category? }` with ferret ids (never callsigns) and a boolean `dropped`, Agenda's must be a
boolean, and an answer of any other shape, one that throws and one that does not come within 10 seconds all read as
"unreadable", which keeps every ferret it was asked about. The 10 seconds is one deadline for a WHOLE check (however many
ferrets it asks about), not one per question, and it also ends when the daemon stops the job: every ferret the check had
not yet heard about is kept, and the session lanes the commit-boundary check holds are released at that deadline. A contributed item that is not a keep source is refused by
the hook and counts as that half not answering. A ferret the daemon still holds as running is kept too, whatever its
state document says, and so is one whose registry record does not say `mode: auto`.

Both halves are taken. **Board** answers every task as stored, closed and dropped included: its owner, its assignee,
whether it was dropped and its lane's category as Board resolves it; Ferrets' rule keeps the owner and assignee of every
task that is not dropped and not in a `closed` or `shipped` lane, and a lane Board cannot name counts as in flight.
**Agenda** answers whether the ferret's own board holds an item still open (an unanswered ask, an open notice or a
parked item). Each is read afresh on every pass. A board that cannot be read, an answer that is not that ferret's own
board, and an agenda board with entries that did not parse all reject, which keeps the ferret live.

**Board answers only ferret ids.** It stores a task's owner and assignee as plain text, and Ferrets parses its whole
answer against `ArchiveCardStandingsSchema` (in Ferrets' contract, beside `ArchiveTaskStanding`), so one standing that
is not a ferret id would make every pass keep every ferret. Board therefore leaves out a party that is not a ferret id:
such a string can never match a ferret the archive decides about, so nobody is kept less than before. A task whose owner
is not a ferret id but whose assignee is answers with the assignee as its owner (the rule keeps owner and assignee
alike); a task with neither names no ferret and is left out. Board checks its answer with the same schema before it
leaves, so a standing Ferrets would refuse is a rejection there too (keep live).

## Declared gaps

- **A ferret that stopped before it was stamped is kept.** A stop writes `finishedAt` on the ferret's state document, which
  is what its age is measured from; a ferret stopped by an earlier build has none, so its age is not known and it stays
  live (an ended session with no end time is always kept).
- **Switch and account sections are not compared.** `restart --outdated` and the per-ferret `outdated` mark on
  `GET /v1/ferrets` and `GET /v1/ferrets/:id` (`{ sections }`, kept 5 s, as today) compare the instruction entries a
  launch tells a ferret (the words, by fingerprint); a section a switch turns on (hypermedia, Pack, Agenda, Lessons) or an
  account's own variables are not. `GET /v1/restarts` asks afresh on every request, as today.
- **Listing an archived ferret's work folder answers "unknown"**: the folder is in its record, which is not in memory.
- **An archived ferret's index row is gone, only its few facts stay**: the name, the configuration times and the journal sequence
  live in the lineage index (about 100 bytes per archived ferret, in memory); the ferret records themselves are gone. An
  archived ferret's view reports that sequence and no journal fingerprint.
- **A v4 `archived-sessions.json` becomes lineage rows**: the one-time v4 → v5 converter writes each archived ferret into
  `state/ferrets/lineage.sqlite` (the archived flag and its `archive_info`, with the daemon's own statements), so it arrives
  archived and nothing else is converted into an archive document.
- **Restart by NAME or id of an archived ferret** brings it back first (after the lineage check, so only a caller that may
  touch it does), then answers as for any stopped ferret ("not running"). **Signal by name** resolves the name but does not
  revive it (it runs through the in-process resolver, not a route); `fy resume` / `fy send` do.
- **Warden's auto-revive reads a lead missing from the fleet list as stopped.** The fleet list leaves out an archived lead,
  so its dead helper is not auto-revived under it (an archived ferret is a stopped one). A lead gone for good reads the same.
- **A damaged lineage row is dropped, never read as a lead:** a `parent` that is not a ferret id drops the whole row (the
  ferret is then unknown to the index, touched by nobody, and its record is read at boot). An index that fails part-way
  clears what it had read, so the boot reads every record and evicts nothing.
- **Board and Agenda do not revive.** A task or an agenda item attached to an archived ferret does not bring it back
  (above); a write or a pin does. Today a task write (`fyd.ts:2087`) and an agenda ledger write (`fyd.ts:9746`) both
  revived the session and its leads; that is NOT carried, because it needs a retain or revive port in Ferrets' contract,
  which only the lead can grant. Once the archive is on, a ferret archived and then handed a new task or ask stays out of
  `GET /v1/ferrets` until something writes to it or pins it.
- **A quarantined task keeps nobody.** A task Board cannot read is not in its snapshot, so it is not answered and keeps
  nobody, as today. Agenda's unparsed entries, by contrast, keep their ferret (above), so the two treat damaged data
  differently: Board's way keeps the archive working while any task is quarantined.
- **A switched-off Board or Agenda stops the archive quietly.** Board and Agenda are off in a home from before unless `config/plugins.yaml` says `work: on` (a NEW home is given that line by its first start), and it can turn either off on its own line; no pass
  then runs (fail safe), and only a debug log says so, so an owner who sets `archiveAfter` sees nothing happen.
- **Who answers is not checked.** The hook says which KIND of keep a contribution is, not which plugin sent it: the
  kernel names no contributor, so any plugin that contributes `kind: 'board'` counts as Board for "both have answered".
  It cannot remove the real Board's keeps (the answers are a union), but it can let passes run while the real Board is
  absent. Plugins are installed by the owner; binding a kind to a plugin needs the kernel to name the contributor.
- **No status surface.** `fy daemon status`, `GET /v1/health` and the app's archive footer do not count archived
  sessions yet; `GET /v1/archived-sessions` is the only reader.

- **Forking from an archived session** reads it and writes only the new one, so the source stays archived. It is
  still readable, which is all a fork needs.
- **A direct write into an archived session's files** (a hand edit or a channel append) does not revive it: it
  changes the files, not the live set. It does no harm — the session stays readable — and a session with an open
  agenda item is kept in the first place.
- **Opening an archived ferret** reads it through `GET /v1/ferrets/:id`, which writes nothing, so it stays archived;
  a resume, a message or any other write brings it back.
- **Scratch**: archiving reclaims none of a session's scratch files (snapshots, turn captures); whatever collects them
  does so on its own terms. They are the bulk of an archived session's directory, so they are the first thing to
  reclaim if disk matters.
- **No reclaim of the session's own weight**: archiving takes a session out of the live set. It does not delete
  directories, transcripts, worktrees or panes.
- **Memory**: an archived ferret costs its lineage row (~610 B in the heap, M) and the session store's archive row, against the
  full record, summary, details and index rows it had.

## Where it is in the code

| Part                              | File                                                                                                      |
| --------------------------------- | --------------------------------------------------------------------------------------------------------- |
| The rule (pure)                   | `packages/core/ferrets/daemon/lib/session/archive/policy.ts`                                              |
| Keep signals                      | `.../archive/keeps.ts`, `.../archive/open-tasks.ts`                                                       |
| The pass                          | `.../archive/service.ts`                                                                                  |
| Who is archived (the one record)  | `.../lib/registry/archive-membership.ts` over the lineage index (`archive_info` table)                    |
| The lineage index and its store   | `.../lib/registry/lineage-index.ts`, `lineage-store.ts`, `lineage-schema.ts`, `workers/lineage.worker.ts` |
| Boot, revive, archived reads      | `.../lib/registry/roster-load.ts`, `ferret-disk.ts`, `archived-access.ts`                                 |
| Archive, revive, fallback reads   | `packages/core/ferrets/daemon/adapters/storage/session-storage.ts`                                        |
| The session ports and the factory | `packages/core/ferrets/daemon/adapters/session/archive/`                                                  |
| `GET /v1/archived-sessions`       | `packages/core/ferrets/daemon/lib/runtime/mounts/session-archive.ts`                                      |
| The job, the answer parsing       | `packages/core/ferrets/daemon/modules/archive.ts`                                                         |
| The keep hook                     | `packages/core/ferrets/contract/hooks/session-archive-keeps.hook.ts` (`ArchiveKeeps`)                     |
| The live list and the pin revival | `packages/core/ferrets/daemon/index.ts`                                                                   |
| Board's half of the keep hook     | `packages/plugins/board/daemon/adapters/archive-keeps.ts`                                                 |
| Agenda's half of the keep hook    | `packages/plugins/agenda/daemon/lib/archive-keeps.ts`                                                     |
