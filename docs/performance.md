# Performance reports

When a machine feels slow, measure it, then send the report.

```bash
fy daemon profile                       # 30 s, printed as a readable report
fy daemon profile --seconds 60 --out report.json
fy daemon profile --trace-syscalls      # also count system calls from outside (asks for sudo)
```

Leave the machine idle while it runs if the question is "why is it slow when nothing is happening".

## What the report says

Every number covers only the window it measured.

- **Budgets.** What an idle daemon may cost, with each line marked `ok` or `OVER`.
- **CPU, memory, system calls, context switches** for the daemon process. Children's CPU and read/write
  system calls are measured on Linux only.
- **Event loop.** How late its timer ticks fired (p50, p95, max), and the longest stalls with what was
  running and where the sampled stack spent the time. A stall reported on `GET /healthz` and in the daemon log is
  different: it carries no stacks (and no named work in flight), only how long the loop was silent and what boot
  step the watchdog was in. That is by design (ruling "8 accept", 2026-11-16).
- **Hot functions and stacks.** Where the main thread's samples went: what the CPU time was spent on.
- **Child processes** per minute, by program and subcommand (`tmux capture-pane`, `ps`).
- **Timers and background work** (the turn watcher, the declared-wait watcher, analytics, …): how often
  each ran and how long it took.
- **Routes**, by pattern (`GET /v1/ferrets/:id`): count, latency, errors and bytes.
- **File operations** through the daemon's state-home port, by path shape.
- **Workers**: how many requests each worker thread held.
- **System calls** (with `--trace-syscalls`): `strace` on Linux or `sudo fs_usage` on macOS, by call and
  path shape, plus every program started.
- **What this report cannot see**, said out loud so a gap is never read as a zero.

## Session workers

Every running session is observed off the daemon's main thread by a **session worker**. The worker
watches the session's pane through its own observe-only tmux client, follows its transcript, and works out
its turn, questions and liveness. The main thread only writes what the workers report and serves
requests: it runs no observation loop of its own.

The workers form a **pool**, set in `config/daemon.json`:

```json
{ "sessionWorkers": { "max": 2, "fastExit": false } }
```

- **`max`** is the number of worker threads. The default is **2**. Each running session gets its own
  thread until there are `max` of them. After that, each new session joins the least-loaded thread.
- **One thread per agent:** set `max` at or above the number of sessions you run at once (up to 64).
- **`fastExit`** settles a session whose agent exited as soon as its worker sees the pane die. The default
  is **false**: the exit is settled by the next 30-second self-check, as before session workers.
- **`enabled`** is retired. Every running session has a worker. The main thread observes a session only
  while it has none — starting, backing off, or after its worker crashed five times in ten minutes. A
  daemon that still reads `enabled: false` boots normally and says once that the key can be deleted.

Why 2 is the default: on the owner-scale fleet (36 sessions, 5 running), a thread per session cost +72 MB
of memory over the main thread, because each thread carries about 14 MB of engine. One shared thread cost
+18 MB and the least CPU. Two keep one slow session from holding up all the others, at close to that cost.

`fy daemon status` shows the pool, and so does every performance report:

```
  session workers pool of 2 · 2 threads observing 3, 2 sessions
```

Restart the daemon after changing the setting: `fy daemon restart`.

## A waiting fy is small

Every agent pane keeps one `fy mcp serve` running for its whole life, and a lead blocks on `fy wait`
for each sub-ferret. On a box running thirty-odd ferrets that was about fifty `fy` processes, each holding
the whole CLI — every command group and every protocol schema, evaluated before it read its arguments.

So the `fy` entry is a router (docs/standards/three-layer-architecture/index.md § Composition Root).
`fy mcp …` and the reads (`wait`, `stream`, `events`, `logs`, `snapshot`, `attach`) load a **slice**:
their own command group on the same skeleton and the same daemon connection, and nothing else. Every
other command loads the full program as before. Idle memory, measured on Linux x64 against a daemon that
never answers:

| Command          | Before | After  |
| ---------------- | ------ | ------ |
| `fy mcp serve`   | 143 MB | 103 MB |
| `fy wait <id>`   | 144 MB | 113 MB |
| `fy stream <id>` | 144 MB | 113 MB |
| `fy status <id>` | 143 MB | 140 MB |

A bare Bun binary is 17 MB. Most of what is left in a slice is the typed daemon client
(`@ferretry/protocol/client`), which imports the schemas of every route it can call.

**One value through a barrel loads the whole barrel.** The binary is one bundle, and a module reached
through `@ferretry/protocol` (or `@ferretry/fleet`) evaluates every module that barrel re-exports,
however little of it the importer uses: one constant cost 85 MB in a probe. Code a slice reaches
therefore imports values from a leaf subpath — `@ferretry/protocol/<module>`,
`@ferretry/fleet/pane-contract`, `@ferretry/fleet/user-home` — and keeps `import type` on the barrel,
which costs nothing at run time.

## Every fy call is small

Agents run `fy` thousands of times (`send`, `status`, `task`, `agenda`, the status line), and in 5.0 every call paid for the
whole CLI before it read its arguments. Measured with `/usr/bin/time` on Linux x64 against a running daemon, the same build
before and after (2026-12-20, Bun 1.4.4, median of 5, CPU-s is user + system, on a box at load 20):

| Command            | Before             | After             |
| ------------------ | ------------------ | ----------------- |
| `fy --version`     | 0.98 CPU-s, 202 MB | 0.00 CPU-s, 24 MB |
| `fy --help`        | 0.90 CPU-s, 203 MB | 0.04 CPU-s, 44 MB |
| `fy ps`            | 1.06 CPU-s, 208 MB | 0.15 CPU-s, 71 MB |
| `fy status <id>`   | 1.01 CPU-s, 207 MB | 0.19 CPU-s, 68 MB |
| `fy daemon status` | 1.10 CPU-s, 207 MB | 0.13 CPU-s, 57 MB |

On a quieter box (load 13) `fy --version` went from 0.74 to 0.00 CPU-s and `fy ps` from 0.77 to 0.13.

Where it went, and what changed:

1. **Every plugin's manifest was imported.** The generated registry imported all of them, and a manifest evaluates every
   contract it names: zod schemas built at import, about 0.4 CPU-s. The registry now carries each manifest's **facts** as
   data (`packages/cli/src/lib/facts.ts`: title, kinds, verbs, routes, tools, ports); routing, help and the client's guard
   read those, and only the plugin whose verb runs is imported. `tests/unit/facts.test.ts` holds the facts equal to the
   manifests.
2. **The shell's own verbs and adapters were imported.** Each shell verb (`daemon`, `config`, `plugin`, `machine`, ...)
   loads when it runs, and so do the daemon control and the update machine. Runtimes' harness words, which the verb
   table names, come through the generated registry instead of Runtimes' contract barrel.
3. **Parsing the bundle cost about 0.1 CPU-s and 35 MB.** In one bundle a lazy module is not run but is still parsed.
   The release compiles `fy` split, so a call parses only the chunks it imports, and as ES-module bytecode, which skips
   most of that parse (`scripts/release/compile-executable.ts`, `isCliEntry`). `fy --version` is its own slice
   (`bin/version.ts`).

What is left in a plugin verb is mostly that plugin's own contract: its zod schemas, built at import. The budget is pinned
by `packages/cli/tests/perf/startup.test.ts` on the compiled binary: `fy --version` at most 0.05 CPU-s, and `fy ps`
against a stand-in daemon at most 0.15 CPU-s and 80 MB (p90 of 11 calls, the shared helper's rule).

## A busy disk

When other programs keep the disk busy, writing a file and waiting for it to reach the disk (`fsync`)
can take seconds. The daemon keeps that wait off its main thread, so it stays responsive.

- **The session index** (`state/index/sessions.sqlite`) is read from a copy in memory. A separate
  thread, the **session index writer**, writes changes to the file in batches, a quarter second after
  they happen (later only while the previous batch is still being written). Before this, one write on a
  busy disk froze the daemon for up to 38 s.
- **The analytics index** (`state/index/analytics.sqlite`) works the same way, with its own thread, the
  **analytics writer**. It is read from a copy in memory, and the sweep that ingests finished sessions
  writes its rows there at once. The file is written a quarter second later, a whole batch in one
  transaction, so a batch lands completely or not at all. Before this, one sweep on a busy disk held
  the daemon for the length of its commit (CI saw 307 ms at boot; 1.5 s commits froze it for 1.5 s).
  It is a separate thread from the session index writer on purpose: a slow analytics commit never
  holds up the session index, and a failure in one never retires the other. The thread keeps no file
  open between batches, so it ends itself after a minute without work.
- **What a crash or power cut can lose:** only the index's last few writes, never a session's history.
  Every event is saved in its session's journal first, and that journal is synced to disk. On the next
  start the daemon checks the index against every journal and fills in anything missing.
- **Agenda versions** (`agenda-versions/<id>.sqlite`) open, initialize, import legacy JSONL, read and commit on
  the **agenda versions worker**. Archive requests are awaited in the session transaction queue, so numbering
  and commit order stay intact. A slow commit holds that session's next transaction while the main event loop
  serves other requests. This archive has no write-behind or main-thread fallback. A synced transaction intent
  preserves every draft across worker failure or uncertain acknowledgement; replay uses per-item idempotency keys.
  Closed threads leave the hot ledger only after cold archive acknowledgement, so unrelated edits no longer
  rewrite pruned lifetime conversations. Active conversations remain uncapped and are still rewritten with state.
  The intent costs one more serialization of the agenda file per change (the text it commits, written to the intent
  and then to `agenda.json` as it is) and one SHA-256 of it; the digest of the file it was prepared from is taken
  from the read the change already made, so nothing is read or parsed again. Both run on the daemon thread, so
  they grow with the agenda's size, thread text included.
- **What a crash loses from analytics:** the rows of sessions that finished in the last few seconds.
  The analytics index is disposable. Every row is rebuilt from the session's own records and
  transcript, and the next start's sweep writes again each one that is missing, so a crash costs one
  re-ingestion of those sessions and nothing else.
- **Screenshots in a transcript** are not read into memory. A pasted image is one record of several
  megabytes, nearly all of it base64. The daemon remembers where those bytes are in the file instead of
  loading them; nothing it shows today displays them.
  Asking for one (`GET /v1/ferrets/:id/transcript-images/:handle`) reads only that record, proves it
  is a PNG, JPEG, GIF or WebP from its first bytes, and checks the base64 in slices that hand the event
  loop back between them. It remembers the proof (where the bytes are, never the bytes) for the last
  128 handles, and proves at most two at a time. Measured on a 100 MB transcript holding a 2.75 MB
  base64 screenshot (three runs unthrottled, three under `MemoryHigh=250M`): the longest event-loop lag
  was 5–12 ms for a first request and 1–6 ms from a remembered proof, against the 200 ms budget; for
  comparison the transcript window was 23–108 ms and the history listing 26–41 ms. The guard is the
  image case in `io-pressure-transcript.test.ts`.
- **Transcripts are parsed on their own thread**, the **transcript worker**. That covers reading a
  window of a transcript, a whole read, a session's tail, the conversation behind a messages page, an
  image from a transcript, and the history and import listings. The worker runs the same readers the
  main thread used to, and sends the answer back in small pieces, so the main thread only ever receives
  one piece at a time. The conversation index (which proves each message against the bytes it came
  from) is built in the worker too, from the bytes the worker itself read. The thread holds about
  23 MiB on its own. **It stays warm for 10 minutes after its last answer** (`PARSE_IDLE_MS`; it used
  to end after 30 s, so the first messages read of a big session after a pause folded the whole
  transcript again — 3.4–3.6 s). While warm, a read only folds what was appended. The memory it keeps
  is bounded by size, not by that time: the conversation index holds at most 64 MiB of rows
  (`DEFAULT_CONVERSATION_INDEX_BYTES`), forgetting the least recently read session first, so an idle
  thread is about 23 MiB plus at most 64 MiB. A thread that holds an open window is kept for 6 hours,
  as before. Measured on a 100 MB transcript without a memory cap, the longest the main thread
  was held went from 60–130 ms to under 40 ms. The guard is `io-pressure-transcript.test.ts`, which
  also runs with memory capped and prints each path's longest block on a `TRANSCRIPT-BUDGET` line.
- **The conversation list.** `GET /v1/links/conversations` answers 50 rows when no `limit` is named and at most 200; the answer's `next` is the
  `cursor` of the page after it (a seek on the newest-first order, so a deep page costs what the first does), and
  `matched` is counted on the first page only. A search (`q`) is answered by a trigram full-text table over the
  index's own words, so it finds a substring without reading every row; a word of one or two letters is looked
  for in the rows the other words left. On an index that predates that table it is filled 500 rows at a time with
  the event loop handed back between slices, and a search uses the old per-row scan until the fill ends. Both
  routes answer `ETag` / `304`. They are **not gzipped**: both are `guard: 'secrets'` (the kernel never gzips a
  guarded answer), and a page of at most 200 rows is inside the 256 KiB response budget without it. Measured on
  66,000 rows: the unbounded history read was 601 ms (one synchronous block); a first page is 22 ms (with the
  count), a later page 6 ms, a two-word search 25 ms. A row rewritten while a caller pages gets a new row id, so
  it may appear again on a later page (the app shows one row per conversation) but is never skipped. The bench
  is `tests/perf/links/index-stall.perf.test.ts`, its numbers `INDEX-STALL-RESULTS.md`.
- `fyd --check` lists `agenda-versions`, `session-index`, `analytics-index` and `transcript-parse` with the other workers.
  If a session-index, analytics-index or transcript-parse thread fails five times in ten minutes,
  the daemon does its work on the main thread instead and says so once in its log. Agenda archive requests
  fail without that fallback.

The guards are `packages/daemon/tests/realworld/runtime/io-pressure-index.test.ts` and
`io-pressure-analytics.test.ts`. The agenda archive guard is `agenda-versions-responsiveness.test.ts`
in that directory: it imports 100 legacy versions sharing a 1.1 MB message and injects 1.5 s SQLite commits,
checking the same 200 ms main-loop ceiling. The index guards make every disk write take 1.5 s, and check that the event loop
(and, for the session index, a health check) stays under 200 ms. For the analytics index the same
test shows the old behaviour first: a 1,500-row sweep committing on the main thread stalled the loop
for 1,520 ms; with the writer thread the longest stall was about 85 ms.

## A page stands when its code is there

A plugin's page loads its code at the first opening and stands under a loader until it is there. React draws the end of such a wait
no sooner than 300 ms after the loader was shown, also when the code came in 20 ms from this device, and a page with a slot in it
waits twice. So the component that holds the loader asks for an ordinary draw in the moment the code arrives
(`useDrawWhenLoaded` in `packages/app/src/shell/draw-when-loaded.ts`): every lazy view says through `loading()` in its `app/lazy.ts`
what it still waits for. Code that comes late still stands under its loader. The guard is `packages/app/tests/unit/shell/draw-when-loaded.test.tsx`.

The wait before it, for the machine to say what it offers, ends the same way: the page is drawn in the turn the answer comes. A loader that
stands for a least time (`useHeldLoading`) is for the button that was pressed, never for a page: an answer after 350 ms once stood 410 ms
behind its loader, and what the page itself reads began as late.

## An opening draws the newest part of a chat

A page keeps the rows of a chat it once read, up to 1,000, so a page that stands open all day has ever more of them. Drawing all of them at
each opening held back the first word: with twenty new messages before each, 1.2 s at the first opening and 4.1 s at the nineteenth, on a
phone page with a slow processor. So an opening draws the newest 64 rows or fewer (more where folded steps would leave the window empty),
and the older ones behind them, one piece at a time from a second after the press, never while a person scrolls
(`packages/plugins/conversation/app/chat/transcript-window.tsx`). Three cases keep their own way: an older part a person scrolls to, or a
row that is asked for, is drawn at once; a chat that opens further up is drawn whole, so that the rows it was left at are there; and of a
chat longer than sixteen pieces only the part near the reader is ever drawn.

The line a person reads does not move while older pieces take their room above it. Safari does not hold it by itself, so the chat does
(`hold-line.tsx`).
The place a chat is left at is kept as the rows that stood in view and how far under the top edge each began
(`packages/plugins/conversation/app/chat/rows-in-view.ts`), with the pixels only for when none of them is there: a chat that was left while
older pieces still had an estimated room would open again at another line. Of a chat too long to be drawn whole, the part around those rows is
drawn first.

Nor does it move when a message above it gets another height. On a page loaded anew every message first stands as plain text and is laid out
again once it is read, and somebody who had gone up at once saw their line go down by more than a screen. The chat looks where the line stands
after each scroll and each layout, and puts it back before the picture is drawn (`reading-line.ts`). It looks too when the mouse comes to rest
on another message, for the time under a message goes with the mouse. After a press in a message that message is the line until the next scroll:
what was opened in it grows where the person looks, and the next one makes room. Nothing is put back while the chat still moves, a finger is on
it or words in it are marked, and there is nothing to do in a browser that holds the line by itself.

## A chat that was read before asks once for its newest words

On a page loaded anew a chat stands at the press with the rows this device keeps, and the newest ones come from the machine. Device Sync
brings them, but on a connection of its own that is dialled last, so the chat asks for them ahead, over the connection that is there first.
It asks once for what came after the kept rows, ten rows at most, and where more came the same answer brings the ten newest instead
(`newest=true` beside `afterId`). It asked a second time for those before: in a chat with twenty new messages one more way there and back
before the words somebody came for. The ten newest stand behind a gap that the live rows close. A chat with nothing new gets no row. A machine
that does not know `newest` answers with the oldest ten, and then the second ask is made as before
(`packages/plugins/conversation/app/chat/conversation-history.ts`, `newestAfterOf` in `packages/plugins/conversation/daemon/lib/tail/older.ts`).

## A page that was open before stands at the press

A page of settings or options asks the machine for each of its answers, one way there and back at the least, and on a slow link seconds. So
its last answer is kept and drawn in the turn the page is opened, the machine is asked behind it, and the new answer takes its place only
where it differs. There is one way to do it, `useKeptRead` in `packages/app/src/kept/`; a page builds no store of its own. The Options of a
ferret are read ahead in a quiet moment after the ferret is opened. What may be kept, and what never is, is
[the last answers this device shows at the press](security/kept-answers.md).

## The chats a person talks in are followed before they are opened

A chat that was not followed has to ask for what came meanwhile, and the reader waits for the way there and back. So six chats of
interactive ferrets on the machine on screen are followed from a quiet moment on, one after the other, over the connection that is open
anyway (Device Sync, which sends only what is new). Opening one draws what is already there. Up to four places go to the chats opened last
on this page, the others to the ferrets that moved last: where many ferrets write all the time, the newest alone would push out the chat a
person comes back to. A reload forgets what was opened. A ferret that works by itself is not followed, nor one that ended, and a person whose
browser asks to save data gets nothing ahead (`packages/plugins/conversation/app/chat/ready-chats.ts`).

Each new row of a followed chat is a message on the way to the page, and the relay counts messages. So the six are followed only while the page
is seen: what came stays and is shown at once, and when somebody looks again the same chats are followed again and bring what is new. They are
asked for one after the other there too, each when the one before has its news: a person who takes up the phone and presses at once waits behind
one other chat at most, and the rest wait for the one that was pressed, also when it is one that is never kept ready.

## A tab behind the chat asks less

On a phone page the Terminals and the Phones tab stand behind the chat, for their own lists make the tab row. On show they read their list
every five seconds, and at once when they come on show; behind another tab every 15. A terminal that opens, ends, changes hands or waits for
the person is told by the machine and is read at once. For phones the machine tells nothing, so one that a ferret opens can have its tab up
to 15 seconds later.

## A design that was read before stands at the press

The pages of a design are named by the checksum of their text, so a page this device keeps is never asked for again. Which version counts is
asked each time; until the machine has said it, the version read before is there to read, and no yes is taken on it
(`packages/plugins/board/app/hooks/use-design.ts`).

## A new message draws itself alone

Every message on the screen of a chat draws itself again when its entry is a new object. A turn of a ferret at work is hundreds of rows long,
and its rows are read anew as it grows, so an entry that says what it said before stays the same object
(`packages/plugins/conversation/app/chat/conversation-projection.ts`), and the list of gaps, which every row reads, stays the same list.
Without that each new message drew every other one on the screen again: a chat opened again with twenty new messages in it computed for three
seconds on a slow phone, message by message, before the last one stood.

Messages that come close together are drawn together (`packages/plugins/conversation/app/chat/rows-together.ts`): the first at once, those of
the next tenth of a second in one more draw. What is no plain addition to the log (gone, a lost link, another log) is drawn at once.

## Safe to share

The report contains no session text, no command arguments, no file contents and no secrets. Each item
is reduced to its shape:

- a file: `~/.ferretry/state/sessions/<session>/state.json`, or `~/…/.mcp.json` for a file in one of your
  own folders;
- a program: `tmux capture-pane`;
- a route: `GET /v1/ferrets/:id`;
- a stack: function names and the workspace-relative file they are in.

You can read the whole report before you send it.

## The same report elsewhere

- `GET`/`POST /v1/diagnostics/profile` is the route behind the command. It is operator-scoped, and the
  profile is started first and read afterwards, so a dropped relay connection does not lose the window.
  Schemas live in `packages/protocol/src/lib/performance.ts`.
- `scripts/local/bench-idle-daemon.ts` builds the owner-scale fleet (36 sessions, 5 running in real tmux
  panes, 2,000 Codex rollouts) and measures any `fyd` build from inside and outside. Use it for the
  before/after table in a performance PR.
- `packages/daemon/tests/realworld/runtime/idle-budget.test.ts` holds the idle daemon to ceilings in the realworld tier.
  A PR that makes something cheaper lowers that ceiling in the same commit. Ceilings only go down,
  towards the targets in `packages/daemon/src/lib/performance/budgets.ts`.

The staged plan for meeting the targets is [docs/design/event-driven-daemon.md](design/event-driven-daemon.md).
