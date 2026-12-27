# Work search

One search over every **board task** and every **agenda item**, across all projects and sessions. The PWA
finder, `fy search`, the `search_work` agent tool and the related check that `fy task create` and
`fy agenda add` run before filing all ask the same daemon index, so they agree on what matches and what
counts as a duplicate.

The contract is `packages/plugins/conversation/contract/wire-search.ts`. The daemon side is
`packages/plugins/conversation/daemon/search/`; the two stores answer from their own indexes (§ Indexed search).

## Routes

| Route                     | Does                                                                                                                                                                                                                                            |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/search`          | `q`, optional `kind` (`task`, `ask`, `topic` or `agenda`), `state` (`open`/`closed`/`all`; `open=true` is `state=open`), `all=true`, `project`, `topic`, `limit`, `offset` or `cursor`, and `v=2` to ask for the paging metadata (§ Wire shape) |
| `POST /v1/search/related` | `{kind, title, ask?}` → up to 5 matches, each `strong` or `weak`                                                                                                                                                                                |

Both have **the board's grants**: `operator` minimum plus the `fleet` capability for a caller off this host
([grants.md](grants.md)). A paired device the owner keeps off the fleet gets `403` from both. A shared-catalog
member's session never reaches this route table at all. Both answers are `no-store` and are never compressed.
The related check is a `POST` only because a title and an ask do not fit in a URL. It reads and changes
nothing.

`fy task create` lists the weaker related tasks it finds ([board.md § One task, one outcome](board.md#one-task-one-outcome)); `fy agenda add` does not call the check. The daemon itself asks it when
it raises an input, to link it to the open agenda it strongly matches.

Daemons that have these routes report `work.search.1` in `GET /v1/health` features. Against an older daemon,
the app keeps searching only what it has already loaded, and the CLI files without the check.

A hit carries:

- `kind`, `id` and `sessionId`. An agenda id such as `A3` is unique only within its session.
- `title`.
- `state`: `open`, `closed` or `dropped`.
- `standing`: the lane's name, or the item's `open` / `snoozed` / `replied` / `in discussion` / `needs info` /
  `addressed` / `dismissed`.
- `projectId`, for tasks only.
- `updatedAt`.
- `match`: the field that matched and the one line it matched on.

A hit never carries the whole task or item. Reading it is the job of that task's or item's own route.

## What is indexed

The fields are a **whitelist**. A field added to a schema later is not searchable until
`lib/work-search/documents.ts` names it.

- **Task:** id, title, summary, ask and clarifications, premise, context, brief, how to test, and the text
  of its notes.
- **Agenda item:** id, title, the ask line, premise, context, and its body. The body is made of why, how to
  resolve, decided, still open, impact, the recommendation and the questions. Also indexed: its history
  notes, and once it is addressed, the resolution note and the owner's worded answer.
- **Plain notifications** (`fy notify`) are not agenda items and are not indexed.
- **An input request** carries its label. Values are never stored anywhere.

**Window:** all open work (snoozed and replied agenda items count as open), plus work closed, dropped or
addressed within the last 30 days. Two things lift it:

- **An exact id** (`F291`, `&F291`, `A3`, `^A3`) always finds its item, whatever its age.
- **`all`** (`all=true`; `fy search --all`; `search_work` with `all: true`; the ⌘K "Everything" scope) searches
  old closed work too.

Old closed work stays in the index; the window is applied when a search is answered. When the query sent
`all`, the answer carries `olderHidden`: how many older closed, dropped or addressed hits the window left out
(`0` when `all` was on). A query that did not send `all` gets no `olderHidden`, so an older client sees the same
answer as before. `fy search` and `search_work` print it as a last line, `N older closed items hidden`, with the
flag to retry with.

## Wire shape (`v=2`)

The answer every earlier caller parses is `hits`, `total`, `indexed` and (when the query sent `all`) `olderHidden`; those callers parse it STRICTLY and refuse
a key they do not know. So **the paging metadata is sent only when the request opts in with `v=2`**: `more`, `next`, `truncated`, `partial` and `building`. A
request without it gets exactly the first shape (`workSearchBaseShape`), and a test parses it with the base commit's own schema. The app and `fy search` send
`v=2`; any other `v` is a 400.

## Indexed search (5.0, Work wiring E22)

**A search never lists what it searches, and it judges nothing.** Each store keeps its own SQLite full-text index (FTS5) of the
**masked** text, and a search asks that index for candidates:

| Store                  | Index       | What is indexed (masked)                                                                                                                                                |
| ---------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Board (`board.sqlite`) | `tasks_fts` | id, title, summary, ask **and clarifications** / premise / context / brief / how-to-test / progress, the newest 20 notes. Archived tasks are not indexed.               |
| Asks (`asks.sqlite`)   | `asks_fts`  | id, title, why / recommendation / how-to-resolve / context, and **every tab in full**, AND, in a column of its own, the notice a ferret reads in place of a Warden ask. |

Both are **appended schema statements**, so there is no format step, and **nothing is cut**: the contract bounds every field (a tab set is at most 200,000
characters, an agenda's context 64,000, a task's brief 64 KiB), so a word anywhere in what a person wrote is found.

**The index holds the vault's MASKED text and nothing else.** SQL cannot call the vault, so a trigger never writes text: it only MARKS a task or an ask as
changed (`tasks_fts_dirty`, `asks_fts_dirty`: an id, a version and a `stale` flag, no text), inside the very write that changed it. A background **index job**
(`TaskSearch.kick`, `AskIndexJob`) takes the marked rows in batches bounded by WORK (`indexBatchOf`: at most 128 KiB of text and 200 rows, one short transaction
each, the worker given back between them), reads their texts unmasked, has the vault mask the WHOLE text of every field in ONE read-scoped redaction over **every durable saved value**: the
vault's secrets AND the Accounts logins' passwords and 2FA seeds (`Redaction.saved`; a declared store that cannot be opened makes the job fail closed: it indexes nothing and the search says `building`; `maskForIndex`: the text is never cut before it is masked, so a secret is replaced exactly, a neighbour of it is never touched, and the two sides can never disagree
about what a secret is), and writes only the masked text, **every C0 control character except tab and newline made a space** (a control is never part of a word, so nothing searchable
is lost, and SQLite's own excerpt marker, which is two controls, can never be mistaken for a character of the text). A row that does not fit the worker's page (a tab set of three-byte characters can be 600 KB) is read
in halves and then in **byte slices** of 48,000 bytes (`hex(substr(CAST(text AS BLOB), ?, n))`: SQLite's `substr` of a TEXT stops at a NUL, a BLOB does not), the slices joined as bytes and decoded ONCE
in the job, so it is masked as a whole and indexed: it is never skipped and never cut, and a NUL in a long field or in a short field of an oversized row loses nothing after it. A write
is guarded by the version the job read, so a row changed meanwhile keeps its newer mark and is done again.

**Nothing waits for the job, so something must start it.** The BOARD starts the task job from every write that landed (its change publication, a ferret's archive that
moved steps, a closed task's archive) and the AGENDA from every change it publishes; each store starts its job once more when the plugin starts (`board-search-index`,
`asks-search-index`: one job each, after start), so a mark left by a crash, or by the last writes before a stop, is taken with no write and no search. A search that
finds the index behind starts the job too, as a last resort, and never waits for it: it answers from the index as it was.

**A search therefore judges nothing at read time**: no secret guard, no long-text read, no settle loop, no partial-from-judging. A hit, its count, `olderHidden`
and its excerpt come from masked indexed text, so what the index matched, counted and shows is what a reader may read, and a search is no way to ask the vault a
secret one character at a time. What a hit shows of a long text is an **excerpt cut by SQLite from the masked index** (`snippet()`, then at most
`SNIPPET_MAX_CHARS` = 300 characters around the first matched word, found by SQLite's own marker, `excerptSql`), read only for the few rows of the answer's page (`WorkSource.excerpts`,
`excerpts` in the asks query), and it can never land inside a saved secret because the index holds none. **A column in which no word matched has an EMPTY excerpt**, so a non-empty one says which
column the words were in, and the service shows that line as the store cut it: no second tokenizer is asked whether SQLite's match is there (SQLite's own equivalences, a Greek final sigma, are the
matcher's). An excerpt that is late leaves its hit with a line from its short texts, else its title; it never decides what is a hit.

**When a saved value changes** (one is added, changed or deleted in the vault or in Accounts' sealed logins, by any writer), the job marks every row `stale` and records the new **saved-values identity** (`Redaction.saved.version()`) in `*_fts_state`. That identity is
ONE SHA-256 over the sorted sealed entries of both stores (the vault's names, nonces and ciphertext; Accounts' ids and ciphertext), computed once when each document is loaded or written and kept, with one small port per store (`SecretDocumentStore.identity`, `SealedDocumentHandle.identity`, `MaskSource.identity`).
It trusts no counter or token a file carries: an older binary after a rollback that removes one entry and adds another, with or without a revision field, gives a new identity and both indexes are made again, while the same entries after a restart give the same one and the indexes stay ready. It is never the per-process keyed digest of the values (`scope.fingerprint()`), which
is not written to a file, it holds ciphertext only, and nothing from `EphemeralValues` is in it. So **a value typed into a ferret, the end of its window and a restart of the daemon leave the indexes current**: search never goes `building` for them. A search that finds the stored version apart from the vault's, or any row stale, or the index never built, answers
empty, `partial: true` and `building: true` ("the index is still being built") with the other store's hits kept, and starts the job; a search that read the
version BEFORE a secret was saved and shows its hits after is made `building` too, never a hit. The version read and the opening of the mask scope are each bounded by what is left of the search's deadline: a vault that cannot answer in time leaves that store `partial` (its hits not shown, the other store's kept), never a wait. A write that only marks a row (`stale = 0`) keeps the row's last
masked text until the job replaces it, so a search is still answered. **No search or read ever runs the job, and none waits for it**: a point read behind it waits
for one bounded batch (see the fill benches). **Every step of the job costs one batch, whatever the size of the dirty set**: the page of marks it reads is picked
BEFORE anything is weighed (the next ids from the partial index of `stale = 1`, then of `stale = 0`, each an ordered walk that stops at the limit: no scan and no sort of the dirty
table, which an EXPLAIN gate pins for both stores), only those rows are then weighed, and a reseed marks the rows a batch of ids at a time and records the new identity
LAST (until then the stored one is the old one, so a search says `building` and a crash starts the reseed again). The asks fill bench runs it on 100,000 asks and on 600,000
(500,000 archived) and holds a point read, a `since=` delta and a raise to p90 <= 50 ms, no call at 10x it, while it runs. A batch that fails stops the job, said in the log, and a later search or write (at least 30 s on) starts it again. The
Board's tail reads no task, so a file whose old tasks are odd or damaged still OPENS; the job reads every shape of body as stored (a clarification may be a bare string, an
object or anything else; a body that is not JSON is not indexed). Board rows are keyed by the real rowid of `tasks_fts_ids` (`tasks` is WITHOUT ROWID: it has none),
one number per task id, so no two ids ever share a row.

- **Kinds and state.** `kind` is `task`, `ask`, `topic` or `agenda`. `ask` is every ask, as it always was.
  `topic` and `agenda` read the ask row's own kind (E22b: the two objects of [Topics](topics.md), asks of kind `topic` / `agenda`), so
  `--kind topic` finds topics only; `--kind agenda` finds every ask that is not a topic (the items `fy agenda add` raises and the agenda
  objects, so it answers as it did before topics existed). `--kind topic` is by the row's real kind: an old item used as a topic host is an
  `agenda` hit and is found by `--topic`. A hit still says `ask`. `state` is `open`, `closed`
  (closed, dropped, addressed) or `all`; `open=true` is the older spelling of `state=open`. `project`, `topic`, `all` (the 30-day
  window) and the paging below are the other filters. `topic=A12` (`--topic T12` in the command) finds the topic itself AND every agenda written on it
  (`ask_objects.topic_id`); `lead/A12` also names the ferret whose board holds the topic.
  A bare id also finds the topic's tasks whatever ferret's key they name it under (the board seeks them by the ask id alone, then walks their children); a qualified key finds only the tasks naming that key.
  **What is indexed of the two objects:** a topic's title, premise, context and **every tab** (title and body, from its document,
  not from `ask_tabs`); an agenda's title, premise, context, where we are, and its **current round** (what happens after the reply, the choice's
  reason and option labels, each form field's question and short name and every pick-one or pick-many option's label and description; a closed round leaves the index when the next one is written). All of it is masked by the
  vault like every other text. A write of an object's document marks its ask (a trigger on `ask_objects`, appended to the asks schema), and
  the topic service's own change publication starts the index job, so the first search after a write is not a firm miss.
  `fy search <words> [--kind] [--state] [--topic] [--open] [--cursor]`.
- **One matcher: the index.** The full-text index decides what matches; nothing re-matches text. The query hands the index each
  word AS TYPED as the START of a word (`"alert"*`; a plural `s` is folded off an ASCII word only), **and SQLite's own tokenizer reads
  that word exactly as it read the stored text** (`unicode61 remove_diacritics 2`): no lower-casing, accent folding, script recomposing
  or word splitting happens on the query side, so the two cannot disagree (a Hangul syllable, a decomposed accent, Cherokee or Georgian
  letters, whose case JavaScript folds differently from SQLite). Ranking is SQLite's own rank, nothing else. Every word is a prefix, the first as well as the
  last: `art relay` finds "artifact relay". **A one-character word is dropped** (the index keeps prefixes of 2 and 3 characters only, so a single
  letter would walk every word that starts with it inside one statement SQLite cannot stop; the app already asks from 2 characters), and a query of nothing but such
  words finds nothing. The service only RANKS what the index returned (BM25, then open and recent, then the
  newest id) and shows the excerpts the index cut for the final page. It judges nothing.
- **Who may read it is asked of the index.** The Asks half indexes each ask for two audiences, at write time. The owner and a device
  search the ask whole (`ident title body tabs`). A FERRET searches the audience it reads (the rule of the per-ferret board reads,
  [grants.md](grants.md)): only asks on a board it may touch (raised by, or about, itself or a ferret under it: `mayTouch` over the
  distinct boards asks stand on, handed to SQLite as a list), and for a Warden ask only the `notice` column, the three fixed
  sentences a ferret reads in its place, plus the id. What a caller reads is resolved **once per query**: the search, its excerpts and the window of older closed work share one lookup of the boards (one listing, one `mayTouch` per board, one Warden question per raiser), keyed by the query's own deadline, so the next query always asks again. The Warden's own words find nothing; "flag" finds the notice. A Warden ask is
  `raiser = 'warden'` (known from the row) or raised by a ferret the Warden started (asked of Ferrets at search time, per raiser, one
  answer per search); a raiser that cannot be placed counts as the Warden's. Every other Warden ask, and every ask on no ferret's board,
  is not matched at all, so **no text is read, counted or masked for an ask the caller may not read**. Both entry points (`GET
/v1/search` and the `search_work` tool) pass the calling ferret; the related check offers a ferret only the asks it reads whole, and it has ONE deadline like a search (the budget for the whole call): a store, the index or the display that is late gives no match, and an ask that could not be read in time is not offered. The
  board's tasks have no per-caller rule today (every governed caller reads the board), so that half has nothing to filter.
- **Small windows.** The window statement answers `id`, `rank` and `notice` only (about 80 JSON bytes a row, so 301 rows are about
  25,000 of the worker's 262,144-byte page cap), and the lookups that precede it list ids at most 200 a page (200 x (6 x 128 + 40) =
  163,200 bytes even for 128-character ids). The candidate rows carry NO long text (only the columns the answer needs; they are read for the
  window's rows, the query's limit and one more, in chunks halved while one comes back too large), and the excerpts are a second read for the
  page's rows alone, for the same number of rows whoever asks: owner, ferret, a lead of every board.
- **One ranking, paged.** Each store answers the SAME window of candidates (300) for every page: the best by BM25 (title above
  summary above body above notes), then the newest id. The service masks them and ranks them in ONE order (the index's rank read
  against that store's own best, then open and recent, then the key); a page is a slice of that order, so pages are disjoint and
  complete. An answer names the next page as `next`, a cursor only the search that made it accepts (another search's is a
  400); `offset` (at most 250) is still taken. **A cursor carries the instant its search began** (`<offset>.<asOf>.<digest>`): the first page fixes it, and EVERY page, the
  first included, judges the window of closed work and how recent a hit is at that carried instant, never at the clock of the moment, so a page never moves because
  time did, a clock set back or forward between two pages included. **A cursor is only ever issued from a complete
  page**: a partial answer (a store busy, late or still building) has no `next` and `more` is false, because a cursor into a ranking that lacks what was not read
  would repeat or skip hits; ask the same request again. **Cursors reach every candidate of every store** (300 per store, 600 for two): `total`
  counts exactly what the cursors can reach, and `more` and `next` are the same fact (another page exists and can be asked for), never
  one without the other. When a store's window was full (more matched than 300) the answer says `truncated: true`: the pages end at the
  window, so narrow the query. `truncated` is about rows that were really cut: a store that answered nothing (late, busy, failed) makes the answer `partial`, never `truncated`.
- **Counted from what the reader may read.** `total`, `more` and `next` come from the authorized, masked matches, never from a count of
  unmasked text: a word the vault removed is in no index row, so it answers exactly like a word nobody wrote, hits, count, `more` and `olderHidden` alike.
  `truncated` says so only if something survived. A page is a slice of ONE ranking that is the same for every page of an unchanged board (no candidate is
  dropped after it was ranked), so a cursor never repeats a hit or skips one.
- **An id names its item whatever its age.** `F291`, `&F291`, `A3`, `^A3` are asked of the store that holds that kind of work by
  its id (a point read, with no closed window and no word match), and are still subject to the filters.
- **One timestamp.** A task's and an ask's `updatedAt` is the one instant the window is applied to and the answer names (for an
  ask: when it closed, else when it was raised). `olderHidden` (when the query sent `all`) is counted from the older closed matches
  the window left out, each judged like any other hit.
- **A topic is the board's own key.** `lead/A12` (`<ferret>/<ask id>`) is kept whole to the stores: the board seeks it with an equality on
  `tasks_topic` and walks the tree under it; Asks matches the item itself on that ferret's board. A bare `A12` / `^A12` is resolved
  against the asks store AS THE CALLER MAY READ IT; an item nobody visible names finds nothing. A lookup that could not tell (the agenda
  busy, late or failed, the lineage read late) is never "nothing": the answer is `partial`.
- **Bounded, under ONE deadline.** A search has one 400 ms budget; every read of every store (the lineage and Warden lookups, the
  candidate ids, the id lookup, the candidate rows and excerpts, the topic's resolution) is handed what is LEFT of it. The two lookups
  that end on lineage reads nobody can bound (which boards a ferret may touch, which raisers it leads) are raced against that one deadline, not given a share of it: one `mayTouch` that hangs costs the AGENDA store its answer (that store is `partial`, the board's is not), and no more than the budget. A vault that cannot name its saved secrets or open its mask scope in time leaves that store `partial` too, and the answer is `partial`. A read that answers late or finds the worker busy
  keeps what the earlier reads gave and the answer says `partial` (and, while a store's index is still being filled, `building`); the CLI and the agent tool print it, and an empty
  partial answer reads "not found yet", never "nothing there". A candidate read that comes back too large for the worker's page is
  halved until it fits. A statement already inside SQLite cannot be stopped (the worker's declared gap), so the window, not the clock,
  is what keeps one query small.
- **The command bar** draws a status line BESIDE the rows that are ready, and an empty list of an answer that is not whole is never "Nothing matches": while it
  asks again (2 s on, at most 5 times, and only while those words own the bar) the line says "Still indexing, showing what is ready…"; once it asks no
  more (the retries ran out, or the new ask was refused) it says "Search is incomplete, results may be missing. Change the words to search again."
- **Masked.** The index holds MASKED text, so what it matched is what a reader may read; a hit is masked once more for display (a short title or summary a row
  hands over as stored), and "alert staging" finds "Alerts staging".
- **Plan.** Every statement names the FTS table (`MATCH`); the tests fail on a scan of `tasks` or `asks`. At 5,000 tasks and 2,000 agenda
  items the WHOLE query (both stores, rows read, masked, scored, ranked; a mix that includes an exact id, a topic and a
  deep page) has a p90 under 50 ms for each kind of query, and no answer is cut short (`board/tests/perf/work/work-search.perf.test.ts`, with a bench per store beside it).

The in-memory index below still serves the **related check** (it needs every item's words to say how rare each is) and any
source that has no index of its own (a test stub). **Declared gaps:** the related check lists the whole agenda, so a ferret is offered
only the asks it reads whole; messages of an ask, spec text of a task and a task's older notes are not indexed; the board's search
reads a task's stored text, not its hydrated fields, so a hit's matching line names the field `body` or `note` where the in-memory
index named `ask`, `premise` and the like; `indexed` counts only the in-memory index.

## Where it is asked

- **`fy search`, `search_work`, ⌘K:** the routes above.
- **Inbox Find (app):** the Inbox is not a daemon search. With words typed, Find looks in **every tab at once** —
  Open (including items on a ferret), Snoozed, Replied, Resolved and Tasks to test (snoozed ones too) — and each
  row carries a **state chip**: `Open`, `With <ferret>`, the task's lane, `Snoozed · tmrw 09:00` (full wording in the tooltip), `Replied` or
  `Resolved`. An empty Find is not a search: each tab keeps its own list. The logic is
  `packages/pwa/src/lib/agenda-inbox-find.ts`; the rows are `features/agenda/inbox-find-results.tsx`.
- **Composer `&` / `!` autocomplete:** asks with `open: true` and shows each hit's `standing` as its chip.

Unsaved, memory-only staged 2FA seeds are masked only in live answers, like typed ephemeral values; saving one changes the sealed-entry identity and rebuilds both indexes.

**Secrets.** Every text of the two indexed stores passes the redactor over **every durable saved value** before it enters the index: the vault's secrets AND the logins' passwords and 2FA seeds Accounts holds. A search matches by prefix, so a value
left in the index could be read back a character at a time; none is, and the same holds for both stores. Every answer is masked again on the way out with the **live** scope (all of those, and the values typed into a ferret). The indexes are made again when a
saved value is added, changed or deleted in either store (the saved-values identity above), so text containing a newly saved value stops being findable by that value on the next search. If a declared source cannot be opened or cannot name its identity, the job writes nothing and a search refuses: text is never indexed unmasked.

Transient values — ones **typed into a ferret** (`EphemeralValues`) and unsaved memory-only 2FA stages — never rest on disk, so they are masked **in answers only**: the title and the short excerpts of a
hit are masked with the live scope at answer time. An excerpt is 300 characters cut from the index, so a typed value cut by the edge of an excerpt can leave a fragment of itself at that edge.

## Matching and ranking

A token is a run of letters or digits, lower-cased, with accents removed and a plural `s` dropped. Queries
are ranked in this order:

1. **An exact id** wins: `F303`, `&F303`, `#F303`, `A3`, `^A3`.
2. **Every word must match somewhere.** The last word matches as a prefix, so a half-typed word already finds
   results. A word scores by the best field it appears in: title, then summary and ask, then premise and
   context, then everything else. The whole query found as a phrase in a title scores extra.
3. **Open work and recent work are lifted.** Open work scores ×1.25. Recency adds up to 50%, with a 14-day
   half-life.

## The related check

The check scores a new title and ask against each task and item in two ways. Each shared word counts by how
rare it is across the index.

- **Title similarity** is weighted Jaccard between the two titles: the share of both titles' words they have
  in common.
- **Body similarity** is cosine similarity between the new title plus ask and the document's title, summary
  and ask.

A match is `strong` when either is true:

- the titles are the same, or title similarity is at least 0.6;
- body similarity is at least 0.45 and title similarity is at least 0.25.

Otherwise it is `weak` if title similarity is at least 0.3 or body similarity is at least 0.25.

Closed work is at most `weak`, because a near copy of finished work is more often a follow-up than a mistake.

These thresholds were tuned on a real board of about 480 tasks and 290 agenda items. On that board the check
flags pairs like "Agenda focus view" and "Agenda item focus view", or "Phone scroll and header" and "Phone
Scroll Header Broken". A long ask that only mentions a short title's words stays `weak`.

## Freshness

The files are the truth. The index is an in-memory copy that is rebuilt at every boot and built about 5 s
after boot, away from the boot's own reads.

| Change                          | How the index sees it                                                                                                                                                                                                                                                                                                                               |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A task written by the daemon    | The write marks it, and the board starts the task index job as the write lands; the next search after the job settles finds it by its new words and its new state. Nothing waits for the job.                                                                                                                                                       |
| A task file edited by hand      | The board store watches `board/cards/` and re-reads files whose identity moved. A file that no longer parses is quarantined, as at boot. A removed file leaves the board. Search then sees the new object. A daemon write checks the file first (one stat), so it is decided on a hand edit the watch has not reported yet and never overwrites it. |
| An agenda change                | Committed changes reach the agenda change fan-out, and the next search re-reads that session's ledger first.                                                                                                                                                                                                                                        |
| An agenda ledger edited by hand | Every 5 s, a search starts a background sweep of every ledger. The ledger repository answers it from its cache, which it checks against each file's identity. The edit is found within one sweep.                                                                                                                                                   |
| A lane renamed or recategorized | The same sweep re-reads lane sets and re-indexes that board's tasks.                                                                                                                                                                                                                                                                                |
| A new saved value               | The saved-values identity (the vault's and Accounts' sealed entries) changes. The agenda's and the board's indexes are marked stale and made again by their jobs; their searches say `building` meanwhile, and the in-memory index rebuilds before the next search answers. A value typed into a ferret, or a restart, changes nothing.             |

**Known limits.**

- An editor that truncates a file and then writes it can be caught half-saved. The task is quarantined, and writes to it are refused, until the finished save is read moments later.
- A sweep checks every session's ledger: one directory listing and at least one stat per session, every 5 s while anyone is searching. Past the ledger cache's 2,048 sessions, each sweep re-parses every ledger. At this machine's ~880 sessions that is well inside the budget. Sweeping only recently changed ledgers is the next step if it is not.

## Budget

On a synthetic 2,000-task plus 500-item index, the p95 for a mixed search must stay under **30 ms**
(`tests/unit/work-search/service.test.ts`). On this machine's real data (about 480 tasks and 290 items), a full
build takes about 230 ms. A search takes about 7 ms at p95 and a related check about 9 ms.
