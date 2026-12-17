# Work search

One search over every **board task** and every **agenda item**, across all projects and sessions. The PWA
finder, `fy search`, the `search_work` agent tool and the related check that `fy task create` and
`fy agenda add` run before filing all ask the same daemon index, so they agree on what matches and what
counts as a duplicate.

The contract is `packages/plugins/conversation/contract/wire-search.ts`. The daemon side is
`packages/plugins/conversation/daemon/search/`; the two stores answer from their own indexes (§ Indexed search).

## Routes

| Route                     | Does                                                                                                                                                                                                |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/search`          | `q`, optional `kind` (`task`/`ask`; `agenda` is the old name of `ask`), `state` (`open`/`closed`/`all`; `open=true` is `state=open`), `all=true`, `project`, `topic`, `limit`, `offset` or `cursor` |
| `POST /v1/search/related` | `{kind, title, ask?}` → up to 5 matches, each `strong` or `weak`                                                                                                                                    |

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

## Indexed search (5.0, Work wiring E22)

**A search never lists what it searches.** Each store keeps its own SQLite full-text index (FTS5), current inside the
very write that changes a task, an agenda item or one of its tabs, and a search asks that index for candidates:

| Store                  | Index       | What is indexed                                                                                                                                           |
| ---------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Board (`board.sqlite`) | `tasks_fts` | id, title, summary, ask **and clarifications** / premise / context / brief / how-to-test / progress, the newest 20 notes. Archived tasks are not indexed. |
| Asks (`asks.sqlite`)   | `asks_fts`  | id, title, why / recommendation / how-to-resolve / context, and the first 8 tabs (each cut at 2,000 characters).                                          |

Both are **appended schema statements** (the backfill of a file that already holds rows is one statement of the appended
tail), so there is no format step. Every column is cut, so one huge item cannot make the index or a candidate read huge.

- **Kinds and state.** `kind` is `task` or `ask` (the older kind names still work). `state` is `open`, `closed`
  (closed, dropped, addressed) or `all`; `open=true` is the older spelling of `state=open`. `project`, `topic`, `all` (the 30-day
  window) and the paging below are the other filters. The `topic` kind (an agenda item as an object with its tabs) and the
  `agenda` kind arrive with the topic page (E7a, then E22b): today a topic is only a FILTER.
  `fy search <words> [--kind] [--state] [--topic] [--open] [--cursor]`.
- **Who may read it comes first.** The Asks half applies the caller before it matches, counts, ranks or quotes anything
  (the rule of the per-ferret board reads, [grants.md](grants.md)): the owner and a device read every ask whole; a FERRET reads
  an ask only when it stands on a board that ferret may read (raised by, or about, itself or a ferret under it), a Warden
  notice it may know of reads as the three fixed sentences (so the Warden's own words find nothing), and every other
  Warden ask, and every ask on no ferret's board, is not there at all. Both entry points (`GET /v1/search` and the
  `search_work` tool) pass the calling ferret; the related check offers a ferret only the asks it reads whole.
  **Visibility is applied before the window is cut**, so asks a ferret may not read never crowd out the ones it may: an ask on
  no ferret's board is left out in SQL, and the rest are taken in windows of ids and board columns only (rank order, 2,500 at
  least, so the agenda's bound is one window), judged on those columns (one answer per board) BEFORE any text is read, and the
  text is read for the readable ids alone, one window after the next until the page holds `limit` asks the ferret may read or the matches end. `more` then means "more it may read", and
  an answer cut by the deadline is `partial`. The board's tasks have no per-caller rule today (every governed caller reads the
  board), so that half has nothing to window.
- **One ranking, paged.** Each store answers the SAME window of candidates (300) for every page: the best by BM25 (title above
  summary above body above notes), then the newest id. The service masks them, scores them by the rules under § Matching, and
  ranks them in ONE order (score, then the newest, then the key); a page is a slice of that order, so pages are disjoint and
  complete. An answer names the next page as `next`, a cursor only the search that made it accepts (another search's is a
  400); `offset` (at most 250) is still taken. The window holds 300 per store, so the last reachable page ends there.
- **Counted from what the reader may read.** `total`, `more` and `next` come from the authorized, masked matches, never from the
  index's own count: a word the vault removed answers exactly like a word nobody wrote, hits, count, `more` and `olderHidden` alike.
  When the window was full, `more` says so only if something survived the masking.
- **An id names its item whatever its age.** `F291`, `&F291`, `A3`, `^A3` are asked of the store that holds that kind of work by
  its id (a point read, with no closed window and no word match), and are still subject to the filters.
- **One timestamp.** A task's and an ask's `updatedAt` is the one instant the window is applied to and the answer names (for an
  ask: when it closed, else when it was raised). `olderHidden` (when the query sent `all`) is counted from the older closed matches
  the window left out, each judged like any other hit.
- **A topic is the board's own key.** `lead/A12` (`<ferret>/<ask id>`) is kept whole to the stores: the board seeks it with an equality on
  `tasks_topic` and walks the tree under it; Asks matches the item itself on that ferret's board. A bare `A12` / `^A12` is resolved
  against the asks store AS THE CALLER MAY READ IT; an item nobody visible names finds nothing.
- **Bounded, under ONE deadline.** A search has one 400 ms budget; every read of every store (the candidate ids, the id lookup, the
  candidate rows and texts, the topic's resolution) is handed what is LEFT of it. A read that answers late or finds the worker busy
  keeps what the earlier reads gave and the answer says `partial` (and `more`); the CLI and the agent tool print it, and an empty
  partial answer reads "not found yet", never "nothing there". A candidate read that comes back too large for the worker's page is
  halved until it fits. A statement already inside SQLite cannot be stopped (the worker's declared gap), so the window, not the clock,
  is what keeps one query small.
- **Same words.** The index's query and the final ranking read words one way: lower case, accents off, a plural `s` folded off
  (`foldPlural`), every word matched as the start of a word. "alert staging" finds "Alerts staging".
- **Masked.** The index holds the STORED text. A candidate's text is read, masked by the vault, and kept only while its masked
  text still holds every word, so a hit never says that a secret appears in an item; the service masks it once more and scores
  it where it stands (no inverted index is built over a search's candidates).
- **Plan.** Every statement names the FTS table (`MATCH`); the tests fail on a scan of `tasks` or `asks`. At 5,000 tasks and 2,000 agenda
  items the p99 of the WHOLE query (both stores, rows read, masked, scored, ranked; a mix that includes an exact id, a topic and a
  deep page) is under 50 ms (`board/tests/perf/work/work-search.perf.test.ts`, with a bench per store beside it).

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

**Secrets.** Every text passes the daemon's secret redactor (vault values and saved-login values) before it
enters the index, and every answer is scrubbed again on the way out. The index rebuilds itself when the vault
or the saved-login file changes, so text containing a newly registered secret value stops being findable by
that value on the next search.

**Declared gap:** values the daemon has only just typed into a terminal (`EphemeralValues`) are masked only in
answers and in text indexed while they are held. Text written before then keeps its words in the index. Those
words never reach an answer unscrubbed while the value is held.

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
| A task written by the daemon    | On every search, the service checks each task in the board store's in-memory list. A task whose object changed is re-indexed. This is a pointer comparison with no I/O.                                                                                                                                                                             |
| A task file edited by hand      | The board store watches `board/cards/` and re-reads files whose identity moved. A file that no longer parses is quarantined, as at boot. A removed file leaves the board. Search then sees the new object. A daemon write checks the file first (one stat), so it is decided on a hand edit the watch has not reported yet and never overwrites it. |
| An agenda change                | Committed changes reach the agenda change fan-out, and the next search re-reads that session's ledger first.                                                                                                                                                                                                                                        |
| An agenda ledger edited by hand | Every 5 s, a search starts a background sweep of every ledger. The ledger repository answers it from its cache, which it checks against each file's identity. The edit is found within one sweep.                                                                                                                                                   |
| A lane renamed or recategorized | The same sweep re-reads lane sets and re-indexes that board's tasks.                                                                                                                                                                                                                                                                                |
| A new secret                    | The vault's identity changes. The next search rebuilds the whole index before it answers.                                                                                                                                                                                                                                                           |

**Known limits.**

- An editor that truncates a file and then writes it can be caught half-saved. The task is quarantined, and writes to it are refused, until the finished save is read moments later.
- A sweep checks every session's ledger: one directory listing and at least one stat per session, every 5 s while anyone is searching. Past the ledger cache's 2,048 sessions, each sweep re-parses every ledger. At this machine's ~880 sessions that is well inside the budget. Sweeping only recently changed ledgers is the next step if it is not.

## Budget

On a synthetic 2,000-task plus 500-item index, the p95 for a mixed search must stay under **30 ms**
(`tests/unit/work-search/service.test.ts`). On this machine's real data (about 480 tasks and 290 items), a full
build takes about 230 ms. A search takes about 7 ms at p95 and a related check about 9 ms.
