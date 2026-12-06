# Board scale bench — BEFORE (F8127)

What Board, its GitHub watcher and Asks (the agenda) cost the daemon's main thread on a board the size of the owner's v4 board.
No product code changes; every gate in `board-scale.perf.test.ts` is OFF until the fixes switch it on.

- **Base:** `rebuild/5.0-after` @ `4066548058` (run 1). Machine: this Linux box, `nice -n 10`, one bun process.
- **Data:** synthetic only (`mkdtemp`), REAL Board and Asks daemon halves on the kernel's REAL disk state port, fake `gh`/`git`.
- **Run:** `FY_BENCH_TASKS=8400 nice -n 10 bun test --config=bunfig.perf.toml --timeout 3600000 packages/plugins/board/tests/perf/scale/board-scale.perf.test.ts`
- **Budgets** (never-block §1.2): idle main ≤ 2 %, slice ≤ 50 ms, GET p99 ≤ 50 ms, write p99 ≤ 100 ms, O(changed) per tick, RSS ≤ 1 GiB.

## Owner scale (M)

Tasks: 8,400 (synthetic: 7,400 finished, of them 400 still in a shipped lane; 1,000 open, 40 with a live PR). Agendas: 400 ferrets × (100 closed + 2 open). Roster: 2,000 ferrets. Idle window: 90 s.

| #   | Scenario                                                                | secs | main busy % | stall p50 / p99 / max ms | route p50 / p99 / max ms (n) | bystander GET p50 / p99 ms (n) | RSS start / peak / end MB | fs reads / writes (per op)      |
| --- | ----------------------------------------------------------------------- | ---- | ----------- | ------------------------ | ---------------------------- | ------------------------------ | ------------------------- | ------------------------------- |
| 1   | first read after boot (loads every task file)                           | 5    | 77.7        | 0.1 / 9.7 / 130          | 4954 / 4954 / 4954 (1)       | -                              | 299.4 / 724.4 / 666.9     | 11,604 / 0 (11,604 / 0.0)       |
| 2   | GET one OPEN task ×100                                                  | 15.3 | 61.8        | 0.0 / 5.2 / 20.5         | 151 / 249 / 249 (100)        | -                              | 667.1 / 877 / 795.8       | 160,400 / 0 (1,604 / 0.0)       |
| 3   | GET one CLOSED task ×100                                                | 14.5 | 65.1        | 0.0 / 3.2 / 9.6          | 141 / 251 / 251 (100)        | -                              | 795.8 / 897.3 / 862.1     | 160,400 / 0 (1,604 / 0.0)       |
| 4   | GET the board (open tasks, one page) ×20                                | 4.4  | 76.9        | 0.0 / 77.3 / 152         | 208 / 357 / 357 (20)         | -                              | 862.1 / 941.1 / 762.5     | 32,080 / 0 (1,604 / 0.0)        |
| 5   | agenda roll-up: every ferret’s board (400 ledgers) ×20                  | 1.4  | 61.1        | 0.0 / 0.2 / 0.4          | 67.5 / 111 / 111 (20)        | -                              | 762.5 / 887.6 / 887.6     | 16,020 / 0 (801 / 0.0)          |
| 6   | GET one lead’s agenda (100 closed + 2 open) ×20                         | 0    | 62.3        | 0.1 / 0.7 / 0.7          | 1.3 / 4.8 / 4.8 (20)         | -                              | 887.6 / 889.4 / 889.4     | 120 / 0 (6 / 0.0)               |
| 7   | asks.answers(task) — what every gate sweep reads ×20                    | 1.7  | 65.5        | 0.1 / 8.6 / 9.4          | 82.1 / 115 / 115 (20)        | -                              | 889.4 / 942.1 / 697.6     | 16,020 / 0 (801 / 0.0)          |
| 8   | move one task ×20                                                       | 45.8 | 25.9        | 4.3 / 25.9 / 31.5        | 2188 / 4213 / 4213 (20)      | -                              | 697.6 / 977.1 / 698.8     | 120,620 / 2,160 (6,031 / 108.0) |
| 9   | one agenda change (raise + close) on an agenda at the 100-closed cap ×5 | 16.5 | 10.6        | 5.0 / 15.9 / 33.4        | 3247 / 3479 / 3479 (5)       | -                              | 699.1 / 862.3 / 862.3     | 132 / 1,070 (26 / 214.0)        |
| 10  | idle 90 s (60 s sweep + gate sweep, 30 s GitHub watch, Asks sweeps)     | 90   | 8.2         | 0.1 / 0.4 / 9.4          | -                            | 152 / 212 (78)                 | 862.3 / 1040.5 / 738.1    | 125,115 / 0                     |

- **one agenda change (raise + close) on an agenda at the 100-closed cap ×5**: 202 SQLite version archives opened per raise + close (2 changes)
- **idle 90 s (60 s sweep + gate sweep, 30 s GitHub watch, Asks sweeps)**: board sweep: no tick ran in the window; GitHub watch: no tick ran in the window; spawns in the window: gh 0, git 0
- Task files: 8,400, 49.4 MiB on disk (6,161 bytes each). One agenda ledger at the cap: 231,474 bytes; 400 of them.

## Reading it

- **One task read = every agenda read.** A one-task GET does 1,604 file calls at 400 agendas (4 per agenda): p50 151 ms,
  p99 249 ms — 3–5× the 50 ms budget, and it grows with agendas, not with the task.
- **An agenda change rewrites the whole closed history.** On an agenda at the 100-closed cap, one raise + close opens 202
  SQLite version archives and takes 3.2 s; a task move pays it on the assignee's agenda (p50 2.2 s, 108 writes per move).
- **Boot:** the first read loads 8,400 task files (49 MiB): 4.95 s, a 130 ms stall, RSS 300 → 724 MB.
- **Idle rows:** the test host runs a job only when asked; scenario 5 runs each timer job and meters each tick (see the
  timer-ticks row once re-run at owner scale). At 168 tasks the one-time gate backfill already took 33.6 s / 1,184 writes.
- **Row 10 above is from run 1's 90 s idle window, which ran NO job** (the test host does not run timers by itself), so its
  125,115 reads are only the once-a-second one-task GET probe (78 × 1,604). Scenario 5 replaced it with metered job ticks.

# Board scale bench — AFTER fixes A, B, C, D, J (F8160, PR G)

**Base:** `rebuild/5.0-after` @ `d2b68c5790` (bench #2806, fixes A #2811, B #2807, C #2810, D #2819 watcher, J #2829 gate-job boot reads). Same box, `nice -n 10`, one bun
process, load average ~23 on 32 cores (other ferrets' jobs ran beside it, so read the millisecond figures as upper bounds; the read and write counts are exact).
Run: `FY_BENCH_TASKS=8400 FY_BENCH_RESULTS=… nice -n 10 bun test --config=bunfig.perf.toml --timeout 3600000 …/board-scale.perf.test.ts` (6.7 min at 8,400, 8 min at 10,000; not 30: the fixture builds faster since fix A).
The 10,000-card run is the owner's stated size. The BEFORE column is the table above (run 1), which ran no timer job in its idle window, so its idle CPU was never measured.

| Measure                                  | BEFORE 8,400     | AFTER 8,400  | AFTER 10,000 | Budget   | Met (8,400 / 10,000)                   |
| ---------------------------------------- | ---------------- | ------------ | ------------ | -------- | -------------------------------------- |
| One-task GET p50 / p99 (open), ms        | 151 / 249        | 3.9 / 11.8   | 4.2 / 10.6   | p99 ≤ 50 | yes / yes                              |
| One-task GET (closed) p50 / p99, ms      | 141 / 251        | 3.4 / 6.0    | 4.1 / 7.0    | p99 ≤ 50 | yes / yes                              |
| One-task GET file reads per request      | 1,604            | 2            | 2            | -        | -                                      |
| Board page p50 / p99, ms                 | 208 / 357        | 54.4 / 74.1  | 64.3 / 91.9  | -        | -                                      |
| Loop stall max, one-task GET windows, ms | 20.5             | 1.9          | 2.1          | ≤ 50     | yes / yes                              |
| Loop stall max, worst window, ms         | 152 (board page) | 234 (timers) | 166 (timers) | ≤ 50     | NO / NO                                |
| Raise + close wall p50 / p99, ms         | 3,247 / 3,479    | 233 / 253    | 233 / 251    | -        | -                                      |
| Raise + close writes per op / archives   | 214 / 202        | 15 / 3       | 15 / 3       | -        | -                                      |
| Task move p50 / p99, ms                  | 2,188 / 4,213    | 642 / 751    | 683 / 881    | -        | -                                      |
| Task move writes per move                | 108              | 8.5          | 8.5          | -        | -                                      |
| Idle main-thread CPU (calculated)        | not measured     | 81.8 %       | 105.1 %      | < 5 %    | NO / NO (see bs-K: 0.6 % / 0.6 %, yes) |

What the idle figure is made of: the 60 s sweep costs 315 ms of main CPU per tick (0.5 %); the GitHub watch costs 24.4 s per 30 s tick at 8,400 (31.4 s at 10,000), which is
the whole of it. D did not reduce it in this bench (26.2 s per tick before D and J; 34.4 s at 10,000). The gate job now reports two rows: its first tick
(boot backfill) costs 16.0 s of main CPU at 8,400 (17.2 s at 10,000; 108.9 s and 127.5 s before J) and its steady ticks 0.33 s (0.41 s), so J worked. The 234 ms / 166 ms
timer-window stall is the gate job's first tick plus the watch.

# Idle CPU, read right (bs-K, F8183)

**Base:** `rebuild/5.0-after` @ `0aa3755778`. Same box, `nice -n 10`, one bun process, both sizes run in full.

The 81.8 % above was the bench's arithmetic, not the watch's steady cost. The idle share divided the AVERAGE of three watch ticks by 30 s, and
the first of those ticks is a one-time catch-up: it reconciles every task the watcher has not seen yet. In this fixture that is the 400 finished
tasks still in a shipped lane and the 40 with a live PR, written once each. After it, nothing is left to write. Timers inside `tick()` (8,400 tasks):

| Part of one watch tick                          | First tick (catch-up) | Each steady tick |
| ----------------------------------------------- | --------------------- | ---------------- |
| tasks watched / tasks written                   | 1,400 / 440           | 1,000 / 0        |
| writing the tasks (`record`)                    | 129,931 ms            | 0                |
| `wouldChange` (dry run of every update)         | 51.0 ms               | 2.8-3.7 ms       |
| `candidates` (branches, transcripts, D's stamp) | 15.8 ms               | 3.8-4.1 ms       |
| `updateFor` (every watched task)                | 15.0 ms               | 2.3-2.4 ms       |
| `poll` (gh, faked)                              | 4.4 ms                | 0.1-2.7 ms       |
| `BoardIndex` + claimed set, `snapshot`, filter  | 7.7 ms                | 5.0-5.6 ms       |

Not (a): the bench runs the daemon's own wiring, whose transcript port (`ConversationMessages`) offers `stamp`, so D's cache holds after the first
tick. The real daemon pays the same. Not (b): the whole-board passes cost about 20 ms per tick at 8,400.

The bench now reports each job's first tick apart and judges the idle share on the steady ticks:

| Measure                                      | 8,400 tasks                                   | 10,000 tasks                                    | Budget  | Met       |
| -------------------------------------------- | --------------------------------------------- | ----------------------------------------------- | ------- | --------- |
| Idle main-thread CPU (steady ticks)          | 0.6 %                                         | 0.6 %                                           | < 5 %   | yes / yes |
| GitHub watch, steady tick: wall / main CPU   | 25.9 ms / 25 ms                               | 26.8 ms / 25 ms                                 | -       | -         |
| GitHub watch, steady tick: fs reads / writes | 2 / 0                                         | 2 / 0                                           | -       | -         |
| 60 s sweep, steady tick: wall / main CPU     | 596 ms / 310 ms                               | 737 ms / 310 ms                                 | -       | -         |
| **GitHub watch, FIRST tick (catch-up)**      | **189.7 s wall, 67.4 s main CPU, 840 writes** | **249.9 s wall, 88.7 s main CPU, 1,000 writes** | -       | -         |
| Loop stall max, timer window                 | 173 ms                                        | 195 ms                                          | ≤ 50 ms | NO / NO   |

**The catch-up is the next cost, and it is real.** Each daemon task write costs ~420 ms wall (~150 ms main CPU), so a burst of N writes holds the
board for N × 0.4 s: the first tick after boot, a release that ships many tasks, a lane edit that moves many. One write, timed at 8,400 tasks and 400
agendas (average of the 400 watch writes):

| Step of one write (`recordPullRequests`)                                      | ms per write | Where                                                        |
| ----------------------------------------------------------------------------- | ------------ | ------------------------------------------------------------ |
| `GateItems.written` → `obligations.answered(task)`: reads every agenda ledger | 196.9        | `daemon/lib/board/gate-items.ts:366` → `adapters/asks.ts:54` |
| `GateItems.written` → `obligations.open(task)`: reads every agenda ledger     | 193.1        | `daemon/lib/board/gate-items.ts:368` → `adapters/asks.ts:45` |
| `GateItems.written` → `board.card(id)` (the task's view)                      | 9.0          | `daemon/lib/board/gate-items.ts:217`                         |
| `KernelTaskStore.write` → `state.write` (the task file)                       | 8.3          | `daemon/adapters/store/task-store.ts:111`                    |
| `BoardService.context()` (of it `BoardIndex` over every task, 1.9)            | 3.1          | `daemon/lib/board/service.ts:1283`                           |

Everything else (`applyPrUpdate`, schema checks, the move hooks, `board.changed`) is under 0.5 ms. About 93 % of a write is the two Asks scans the
per-write gate pass makes with no shared pass, and both grow with agendas, not with the task. Not fixed here (bs-L).

## Gates (board-scale.perf.test.ts)

- **ON:** one-task GET p99 ≤ 50 ms (owner-scale runs, `FY_BENCH_TASKS` set: met at 8,400 and 10,000) and one-task GET file reads ≤ 10 per request (every size: 2 measured).
- **ON, idle CPU < 5 % (every size):** steady ticks, 0.6 % at 8,400 and at 10,000. RED on the base bench with only this gate switched on (8,400:
  `Expected: <= 5, Received: 76.19`), because it averaged the watch's first tick into the 30 s cadence.
- **OFF, loop stall max ≤ 50 ms:** missed in two windows: the timer window (234 ms at 8,400, 166 ms at 10,000; 184 / 116 ms over; 173 / 195 ms in the bs-K runs, the watch's catch-up writes) and the board page (64.6 ms at 8,400, 14.6 ms over;
  83.1 ms at 10,000, 33.1 over). The one-task GET windows (1.9 / 2.1 ms), the task move (36.2 / 42.8 ms) and the agenda change (40.4 / 41.8 ms) meet it. Not loosened.

## CI size

The default run (840 tasks, 40 agendas, 30 closed each) is in the perf tier already (`scripts/ci/test.sh perf` finds every `tests/perf/**` file) and takes about 26 s. A p99 gate there could not fail: on the commit before board A (`da16832e1b`, with this bench copied onto it) the CI-size one-task GET measured p50 17.0 / p99 31 ms, under 50, and on the new code p99 12.1 ms. So the CI gate is the deterministic count: reads per GET, 164 on `da16832e1b` and 2 now, budget 10. Proof: the same test file is RED on `da16832e1b` (`Expected: <= 10, Received: 164`, test 2) and green on this branch. The owner-scale runs stay manual (`FY_BENCH_TASKS`), because the fixture takes minutes to build.

# Board scale bench — AFTER bs-L (one task write reads only the ledgers that changed)

Same box, `nice -n 10`, one bun process, one run at a time, 8,400 and 10,000 tasks, 400 agendas. BEFORE = base with the index switched off; AFTER = this branch.
`afterWrite` is the wall time of `BoardService.afterWrite` (focus + `board.changed` + `gates.written`), timed by a temporary probe that is not in the tree, over EVERY
board write of the run (the watch's PR writes, the gate backfill's writes, the bench's moves): 800 writes at 8,400, 1,000 at 10,000.

| Measure                                | BEFORE 8,400    | AFTER 8,400   | BEFORE 10,000   | AFTER 10,000  |
| -------------------------------------- | --------------- | ------------- | --------------- | ------------- |
| afterWrite mean / p50 / p99, ms        | 217 / 254 / 675 | 13 / 12 / 159 | 286 / 339 / 740 | 13 / 11 / 138 |
| Task move p50 / p99, ms                | 611 / 849       | 364 / 483     | 518 / 717       | 319 / 373     |
| Task move fs reads per move            | 3,628           | 1,698         | 3,628           | 1,701         |
| Task move stall max, ms                | 140             | 42.6          | 156             | 41.8          |
| Timer window fs reads (all jobs)       | 1,235,331       | 98,841        | 1,690,465       | 115,653       |
| Timer window stall max, ms             | 57.1            | 158           | 176             | 223           |
| Steady gate tick (wall / main CPU), ms | 998 / 300       | 500 / 260     | 1,137 / 330     | 648 / 310     |

The p99 that is left is the writes that RAISE an ask (Asks' own cost of a new ask, 4 writes each), not the look at a task's asks.
The timer-window stall is NOT fixed: it is the gate job's first tick (the boot backfill, 16.8 s of main CPU, unchanged by this PR), so the loop-stall gate (≤ 50 ms) stays OFF.

# Board scale bench — AFTER bs-M (the boot backfill gives the loop a turn)

Same box, `nice -n 10`, one bun process, one run at a time, 8,400 and 10,000 tasks, 400 agendas. BEFORE = `rebuild/5.0-after` @ `16bc69b7e7` (bs-L merged); AFTER = this branch.
The stalls were found with a temporary 5 ms loop-lag probe plus marks (not in the tree), over the gate job's first tick at 8,400 tasks.

**Where the stall was.** Not in the Board's own loop: `board.cards()`, the Asks reads and the per-task loop never passed 40 ms. Every stall over 40 ms (458 of
them per run) sat inside ONE ask raise, in Asks' version archive: `SqliteAgendaVersionStore.record` made a NEW archive file per ask and did
`open()` in one synchronous stretch (create + WAL + 4 CREATE TABLE commit): 30 ms p50, 59 ms max; then the insert transaction 3.9 ms and the close 3.9 ms.
The ledger's digest (0.2 ms) and `JSON.stringify` (0.7 ms) of its 180-230 KB document are not the cost, and the awaited `writeAtomic` is 9 ms of real I/O.

| Measure (gate job, first tick, 8,400 tasks) | BEFORE          | AFTER                                               |
| ------------------------------------------- | --------------- | --------------------------------------------------- |
| stalls over 40 ms (5 ms probe)              | 458             | 4-5                                                 |
| one new-archive `open()`, p50 / max, ms     | 30 / 59         | split: connect / tables / insert, each its own turn |
| first tick wall / main CPU                  | 65.9 s / 15.9 s | 68.5 s / 17.8 s                                     |
| steady tick wall / main CPU                 | 687 ms / 230 ms | 855 ms / 270 ms                                     |
| timer window loop-stall max (full bench)    | 158 ms (bs-L)   | 179 ms                                              |

| Measure (full bench)                          | 8,400                   | 10,000                  |
| --------------------------------------------- | ----------------------- | ----------------------- |
| gate job first tick wall / main CPU / writes  | 68.5 s / 17.8 s / 4,080 | 77.9 s / 19.8 s / 4,854 |
| gate job steady tick wall / main CPU          | 855 ms / 270 ms         | 629 ms / 370 ms         |
| timer window loop-stall max (before: bs-L)    | 179 ms (158)            | 191 ms (223)            |
| task move stall max / agenda change stall max | 24.8 ms / 20.7 ms       | 29.0 ms / 22.3 ms       |

**What is left, and why the loop-stall gate stays OFF.** The one stall over 50 ms in the first tick is a **major garbage collection** (the probe saw the heap go
338 -> 201 MB across a 172 ms stall); it comes once per first tick and moves with the heap, not with any slice of Board code. The raises themselves now stay at
40-47 ms at worst (they were 45-59 ms with a 154-165 ms tail). Not loosened. What would remove the rest: **one archive per ledger, opened once** (a NEW SQLite
file per ask is itself the waste: create + WAL + 4 CREATE TABLE per ask, `sqlite-agenda-versions.ts` `record` / `ensureTables`), and far less garbage per raise
(a 231 KB ledger is parsed and written per ask); closed asks are cleaned by board E/F, which waits on the owner.
