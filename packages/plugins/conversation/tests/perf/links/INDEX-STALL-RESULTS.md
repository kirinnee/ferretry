# Index stall bench — BEFORE (card B214, PR 0)

What the conversation index costs the daemon's **main thread**, measured on the unchanged base (`rebuild/5.0-after` @ `396f77674f`,
no product code changed by this PR). Every cell is **(M)** measured here, except where a cell says **(C)** computed from (M).
The fixes after this PR (title sweep, incremental listing, parse worker) re-run the same bench and are judged against these numbers.

- **Test:** `index-stall.perf.test.ts` (generator: `tests/support/synthetic-history.ts`; meters: `tests/perf/support/loop-measure.ts`).
- **Run:** `FY_BENCH_FILES=66000 FY_BENCH_RESULTS=<file> nice -n 10 bun test --config=bunfig.perf.toml --timeout 3600000 packages/plugins/conversation/tests/perf/links/index-stall.perf.test.ts`
  (no `FY_BENCH_FILES`: the CI size, 6,600 files and 20 s windows).
- **Store:** synthetic, under `mkdtemp(os.tmpdir())`, removed afterwards. 66,000 transcripts = 600 Claude project folders × 100 + 6,000 Codex
  rollouts (`sessions/YYYY/MM/DD`, 30 a day), ~1.2 KiB each, modification times spread evenly over 180 days (about 1% under 48 h old), plus one
  100 MiB transcript (real bytes) and one 1 GiB transcript (**sparse**: first and last 320 KiB are records, the middle is a hole, so it costs
  ~0.6 MiB of disk; the index reads a file's two ends only), plus the 5 running ferrets' own transcripts.
  The parse subset is 2,000 Claude transcripts of 512 KiB (1 GiB on disk).
- **Wiring:** the real Mailbox and Conversation halves on the kernel test host, over a fake Ferrets that holds the 5 running ferrets and hands
  over the history trees (the real Ferrets half cannot be loaded from a Conversation test), in process (no port, no daemon, no network), on a **real
  clock** (so the 5 s title sweep and the 5 s listing freshness are the production ones). History sources are `historyFilesOver(diskRoot(...))`:
  the kernel's own fenced root over the real disk, so the per-entry lstat and folder checks are inside the numbers. The fake Ferrets only hands
  over the history trees.
- **Scenarios** run in one process, in this order, on one booted daemon: 1 cold build, 2 idle with the title sweep, 3 a listing every 5 s,
  4 appends, 5 one append to the biggest transcript; then 6 a separate boot for the parse cost.
- **Probes:** a bystander route, `GET /v1/ferrets/:id/queue` (Mailbox), every 100 ms for the whole window (standing in for `GET /v1/ferrets`, which
  the real Ferrets half serves: any route is served by the same main-thread loop, so its latency is the queueing a request sees); `GET /v1/links/conversations` as the scenario says (cold build: every 1 s).
- **Main busy %:** the main thread's `utime+stime` from `/proc/thread-self/stat` ÷ wall time. Linux only (macOS prints "not measured"); the
  kernel counts in 10 ms ticks, so windows under a second are rough. **Stall:** how late a 10 ms timer ran. **Process CPU:** every thread, in % of one core.
- **File calls:** "kernel fs" counts every call the kernel's fs adapter made (lstat, readdir, open, realpath …); "history" counts the
  `entries` / `stat` / `read` calls the index made on the history files. The per-refresh figure is **(C)** = total ÷ refreshes in the window.

## 66,000 files (the owner's size)

Run 2026-12-05, `nice -n 10`, one process, 60 s windows, **on a shared box (load average ~12 on 32 cores from other ferrets)**, so absolute
CPU numbers are slightly pessimistic and the p99/max stalls can include neighbour noise. Peak disk used by a store: **1,008 MiB** (the parse
subset); the main store used 366 MiB.

| #   | Scenario                                                      | secs | main busy % | stall p50 / p99 / max ms | bystander route p50 / p99 ms (n) | `GET /v1/links/conversations` p50 / p99 ms (n) | process CPU % | RSS start / peak / end MB | file calls: kernel fs / history (per refresh, C) |
| --- | ------------------------------------------------------------- | ---- | ----------- | ------------------------ | -------------------------------- | ---------------------------------------------- | ------------- | ------------------------- | ------------------------------------------------ |
| 1   | cold build (66000 tiny files: walk + per-file overhead)       | 40.1 | 86.9        | 0.1 / 18.1 / 245         | 0.2 / 1.6 (378)                  | 43.1 / 114 (39)                                | 186.5         | 262.5 / 572.7 / 374.8     | 3,763,056 (3,763,056) / 68,029 (68,029)          |
| 2   | idle 60 s, 5 untitled running ferrets (title sweep)           | 60   | 12.3        | 0.1 / 1.6 / 134          | 0.2 / 0.3 (590)                  | -                                              | 32            | 375.1 / 609.3 / 375.3     | 1,060,116 (88,343) / 7,236 (603)                 |
| 3   | a listing every 5 s for 60 s (title sweep still running)      | 60   | 19.9        | 0.1 / 6.6 / 135          | 0.2 / 0.3 (585)                  | 302 / 306 (12)                                 | 50.4          | 375.5 / 650.5 / 400.6     | 1,695,402 (141,284) / 12,120 (1,010)             |
| 4   | 100 hot appends + 1 old append, then listings every 5.5 s     | 21   | 23.8        | 0.1 / 6.9 / 147          | 0.2 / 0.3 (203)                  | 308 / 316 (4)                                  | 59.3          | 400.6 / 640.9 / 442.4     | 769,862 (192,466) / 5,659 (1,415)                |
| 5   | one append to the 1 GiB transcript, then listings every 5.5 s | 10   | 22.1        | 0.1 / 5.8 / 165          | 0.2 / 56.6 (97)                  | 307 / 307 (2)                                  | 53.3          | 442.4 / 583.3 / 464.7     | 282,671 (141,336) / 2,022 (1,011)                |
| 6   | cold build of 2000 files of 512 KiB (parse cost)              | 16.2 | 98          | 5.2 / 32.8 / 51.3        | 0.2 / 1.2 (151)                  | 2.4 / 4.1 (17)                                 | 131.7         | 2783.7 / 3114.9 / 416.7   | 205,562 (205,562) / 3,853 (3,853)                |

- **cold build (66000 tiny files: walk + per-file overhead)**: 66007 of 66007 rows indexed
- **100 hot appends + 1 old append, then listings every 5.5 s**: visible after each listing: 0/100 hot, old not seen; 100/100 hot, old seen; 100/100 hot, old seen; 100/100 hot, old seen
- **one append to the 1 GiB transcript, then listings every 5.5 s**: the append is shown by the last listing
- **cold build of 2000 files of 512 KiB (parse cost)**: 2001 rows indexed; main-thread CPU 7.9 ms per file (M), so 66,000 files of this size would take 524 s of main-thread CPU (C)
- Store: 66000 transcripts + 2 big (100 MiB, 1024 MiB; the 1 GiB one is sparse (head, hole, tail)) + 5 running ferrets' own transcripts; disk used 366 MiB for 140 MiB of written content.

### What it says (66k)

- **The title sweep alone costs 12.3% of the main thread, for ever, while any ferret is untitled** (scenario 2), and 88,343 kernel fs calls
  on every 5 s tick (plan estimate: ≥9% (C); measured is a little worse).
- **A listing every 5 s adds up to 19.9% busy** (scenario 3); each listing answers in ~305 ms because it waits the 250 ms cap on a refresh that needs
  more (141,284 kernel fs calls per listing).
- **Cold build of 66k tiny files:** 40 s at 87% of the main thread, max stall 245 ms; 3.76 M kernel fs calls (≈57 per file).
- **Parse cost:** 7.9 ms of main-thread CPU per 512 KiB file (M) → **524 s of main-thread CPU for 66,000 such files (C)** (plan guess: ~210 s).
  That subset's cold build held the main thread at 98%, peak RSS 3.1 GB.
- **Stalls stay short** (max 134–245 ms in every scenario, p99 ≤ 33 ms): the damage is busy % and queueing, as the plan said. The bystander route
  saw a p99 of 56.6 ms in scenario 5 (the 1 GiB append), and it showed in both 66k runs.
- **Appends:** the first listing after 100 hot appends + 1 old append showed **0 of 100** (it returned the stale answer inside the 250 ms cap);
  the second showed all 101. An append to the 1 GiB transcript was shown by the last listing.
- RSS climbs 375 → 650 MB through the idle/listing scenarios (end 375–465 MB): possible creep or GC lag; the later runs will show whether it moves.

## W1-4 — the lists page (AFTER, 66,000 files)

`rebuild/w1-4` on top of `4138741419`: `GET /v1/links/conversations` and `GET /v1/links/history` answer 50 rows by default (200 at most) with a cursor, a search runs on a
trigram full-text table, both answer `ETag`/`304`. Same command as above (`FY_BENCH_FILES=66000`, `nice -n 10`, one process, 60 s windows), run 2026-12-05 on the same
shared box **while another ferret's bench of this file was running**, so p99/max stalls can include that neighbour's noise. The scenarios below are the BEFORE scenarios, unchanged.

| #   | Scenario                                                      | secs | main busy % | stall p50 / p99 / max ms | bystander route p50 / p99 ms (n) | `GET /v1/links/conversations` p50 / p99 ms (n) | process CPU % | RSS start / peak / end MB | file calls: kernel fs / history (per refresh, C) |
| --- | ------------------------------------------------------------- | ---- | ----------- | ------------------------ | -------------------------------- | ---------------------------------------------- | ------------- | ------------------------- | ------------------------------------------------ |
| 1   | cold build (66000 tiny files: walk + per-file overhead)       | 46.7 | 86.5        | 0.1 / 31.3 / 244         | 0.3 / 1.6 (436)                  | 45.4 / 122 (45)                                | 174.3         | 346.7 / 605.5 / 375.4     | 3,674,713 (3,674,713) / 67,426 (67,426)          |
| 2   | idle 60 s, 5 untitled running ferrets (title sweep)           | 60   | 12.3        | 0.1 / 1.3 / 106          | 0.2 / 0.3 (589)                  | -                                              | 33.3          | 375.6 / 680.8 / 446.6     | 1,060,116 (88,343) / 7,236 (603)                 |
| 3   | a listing every 5 s for 60 s (title sweep still running)      | 60   | 20.9        | 0.1 / 5.8 / 152          | 0.2 / 0.3 (584)                  | 305 / 318 (12)                                 | 51.2          | 446.9 / 724.6 / 486.4     | 1,695,402 (141,284) / 12,120 (1,010)             |
| 4   | 100 hot appends + 1 old append, then listings every 5.5 s     | 21   | 27.1        | 0.1 / 9.1 / 178          | 0.2 / 0.3 (202)                  | 309 / 310 (4)                                  | 66.7          | 486.9 / 683.8 / 402.2     | 769,862 (192,466) / 5,659 (1,415)                |
| 5   | one append to the 1 GiB transcript, then listings every 5.5 s | 10   | 21          | 0.1 / 6.5 / 155          | 0.2 / 9.1 (98)                   | 306 / 306 (2)                                  | 51.3          | 402.5 / 563 / 535.8       | 282,671 (141,336) / 2,022 (1,011)                |
| 6   | cold build of 2000 files of 512 KiB (parse cost)              | 17.3 | 95.9        | 5.6 / 36.9 / 58.7        | 0.2 / 1.3 (162)                  | 2.5 / 5.6 (18)                                 | 128.3         | 2698 / 3046.7 / 281.5     | 205,562 (205,562) / 3,853 (3,853)                |

What moved and what did not (M unless said):

- **The history read.** BEFORE: one unbounded `history()` query, a single synchronous block of **601 ms** on a 66,000-row index (the plan's 391 ms was measured with a lighter row; same shape).
  AFTER, same 66,000 rows (`conversation-index-query.test.ts`, median of 9): first page of 50 with the count **21.5 ms**, any later page by cursor **6.3 ms**, a two-word search **25.1 ms**
  (worst of the 9: 23.6 / 7.1 / 26.5). The perf test fails if any of the four takes 50 ms or more.
- **Listing route (scenarios 3–5).** p50 305 / 306 / 309 ms against 302 / 307 / 308 BEFORE: **unchanged**, because a listing still waits up to 250 ms for a refresh that walks
  141,284 files. That wait and its walk are W1-2's (a request never refreshes), not this PR's. Each answer is now 50 rows instead of every row, which is what keeps the body under 256 KiB.
- **Main busy %, scenario 2 (idle 12.3 %), scenarios 3–5 (21–27 % against 20–24 %), and the cold build (86.5 % against 86.9 %): unchanged**; they are W1-1 (title sweep), W1-2 and W1-3.
- **Listing stall p99: 5.8 ms (scenario 3), 9.1 ms (4), 6.5 ms (5) against 6.6 / 6.9 / 5.8 BEFORE** — inside the 50 ms gate before and after, so this PR does not "earn" that gate, but it holds it and
  the gate is now ON (`GATES.listingStallP99MsMax = 50`). The stall **max** (152 / 178 / 155 ms) is the refresh's walk and is W1-2's. The idle gate (≤ 1 %) is W1-1's and the cold-build bystander gate
  (`/v1/ferrets` p99 ≤ 50 ms) is already met (1.6 ms) and left to W1-3.
- Scenario 4: the first listing after 100 appends showed 0/100 hot again (the stale answer inside the 250 ms cap): W1-2's `indexedAt`/kick.
- Not gzipped: both routes are `guard: 'secrets'`, which the kernel never compresses (`core/kernel/host/compression.ts`); a page of at most 200 rows stays inside the 256 KiB budget.

## W1-1 (title sweep reads only the running ferrets' own transcripts): BEFORE → AFTER, 66,000 files

Same bench, same box (shared, load average ~13), `nice -n 10`, one process, 60 s windows, run 2026-12-05. **BEFORE** = `origin/rebuild/5.0-after`
@ `e7cdc7d2bf` with this PR's bench file (the bench's fake Ferrets now also hands each running ferret's transcript out as a proved byte handle
(`Harness.transcriptBytes`), as the real one does, so the question watch reads them too; this is why BEFORE below is not the 12.3 % above). **AFTER** =
this PR. Every cell is **(M)**.

| Scenario                                                    | main busy % BEFORE → AFTER | stall p99 / max ms BEFORE → AFTER | kernel fs calls BEFORE → AFTER (per tick or listing, C) | history calls BEFORE → AFTER (per tick or listing, C) |
| ----------------------------------------------------------- | -------------------------- | --------------------------------- | ------------------------------------------------------- | ----------------------------------------------------- |
| 2 idle 60 s, 5 untitled running ferrets (title sweep)       | **13.6 → 2.0**             | 1.7 / 112 → 1.1 / 8.5             | 1,109,706 (92,476) → **53,010** (4,418)                 | 8,106 (676) → **930** (78)                            |
| 3 a listing every 5 s for 60 s                              | 21.4 → 10.4                | 5.7 / 132 → 1.6 / 139             | 1,746,702 (145,559) → 690,006 (57,501)                  | 13,020 (1,085) → 5,844 (487)                          |
| 4 100 hot appends + 1 old append, then listings every 5.5 s | 25 → 11.6                  | 5.9 / 166 → 4.8 / 171             | 788,672 (197,168) → 242,501 (60,625)                    | 5,989 (1,497) → 2,185 (546)                           |
| 5 one append to the 1 GiB transcript, then listings         | 22.7 → 11.4                | 7.2 / 147 → 2.1 / 148             | 292,931 (146,466) → 116,815 (58,408)                    | 2,202 (1,101) → 1,006 (503)                           |

- **Folder listings (`entries`) in the idle window: 7,236 → 0.** The title sweep no longer lists any folder; a tick opens each watched ferret's own
  transcript (one `stat`) and reads only the bytes appended since its cursor (none, when nothing was written).
- **Idle main thread: 13.6 % → 2.0 %** at 66k (12.3 % → 2.0 % against the older BEFORE above). The 2.0 % that is left is **not the sweep**: the
  same 20 s window with the sweep's own opens counted showed 20 of 70 transcript opens were the follower's; the rest are the question watch's tail
  polls of the five working ferrets (`reader/index.ts` `tail`, ~90 fenced kernel calls per stat). That is another unit's. The plan's idle target
  (≤ 1 %) is therefore **not met by this PR alone**; the gate switched on is `idleFolderListingsMax: 0` (deterministic) and `idleMainBusyPctMax: 3`
  (keeps the sweep from coming back; the target stays 1 %).
- Scenarios 3–5 improve only because the title sweep no longer runs beside the listing (the listing itself is untouched: W1-2).
- Scenario 6 (parse cost) and scenario 1 (cold build) are unchanged by this PR, as expected (cold build 89 % main, 40 s; 8.5 ms per 512 KiB file).

## 6,600 files (the CI perf tier size)

Default settings (20 s windows, 200-file parse subset). Recorded as BEFORE (PR 0). The gates are `GATES` in the test (idle main busy,
listing stall p99 ≤ 50 ms, bystander-route p99 ≤ 50 ms during the cold build, from the plan §6); each is `undefined` (off) until a fix names its
budget there. W1-1 switched on the two idle ones (no folder listed on an idle tick; idle main busy ≤ 3 %, see the W1-1 section).

| #   | Scenario                                                      | secs | main busy % | stall p50 / p99 / max ms | bystander route p50 / p99 ms (n) | `GET /v1/links/conversations` p50 / p99 ms (n) | process CPU % | RSS start / peak / end MB | file calls: kernel fs / history (per refresh, C) |
| --- | ------------------------------------------------------------- | ---- | ----------- | ------------------------ | -------------------------------- | ---------------------------------------------- | ------------- | ------------------------- | ------------------------------------------------ |
| 1   | cold build (6600 tiny files: walk + per-file overhead)        | 4    | 81          | 0.1 / 13.0 / 18.0        | 0.3 / 9.4 (40)                   | 6.6 / 8.3 (5)                                  | 194.1         | 177.9 / 269 / 184.1       | 364,941 (364,941) / 6,747 (6,747)                |
| 2   | idle 20 s, 5 untitled running ferrets (title sweep)           | 20   | 1.9         | 0.1 / 0.5 / 20.2         | 0.3 / 0.5 (200)                  | -                                              | 4.7           | 184.4 / 279.2 / 279.2     | 39,258 (9,815) / 265 (66)                        |
| 3   | a listing every 5 s for 20 s (title sweep still running)      | 20   | 3.4         | 0.1 / 0.9 / 13.4         | 0.3 / 0.4 (200)                  | 77.0 / 82.9 (4)                                | 8.8           | 279.2 / 279.2 / 204.4     | 79,432 (19,858) / 604 (151)                      |
| 4   | 100 hot appends + 1 old append, then listings every 5.5 s     | 21   | 3.5         | 0.1 / 0.9 / 16.1         | 0.3 / 0.4 (210)                  | 79.9 / 167 (4)                                 | 8.8           | 204.7 / 284.8 / 284.3     | 89,936 (22,484) / 806 (202)                      |
| 5   | one append to the 1 GiB transcript, then listings every 5.5 s | 10   | 3.5         | 0.1 / 0.9 / 15.0         | 0.2 / 1.4 (100)                  | 96.1 / 96.1 (2)                                | 8.4           | 284.5 / 284.5 / 283.3     | 39,820 (19,910) / 304 (152)                      |
| 6   | cold build of 200 files of 512 KiB (parse cost)               | 2    | 78          | 3.9 / 25.4 / 29.5        | 0.3 / 2.3 (19)                   | 1.9 / 2.0 (3)                                  | 111.7         | 426.7 / 676.9 / 457.4     | 21,761 (21,761) / 413 (413)                      |

- **cold build (6600 tiny files: walk + per-file overhead)**: 6607 of 6607 rows indexed
- **100 hot appends + 1 old append, then listings every 5.5 s**: visible after each listing: 100/100 hot, old seen; 100/100 hot, old seen; 100/100 hot, old seen; 100/100 hot, old seen
- **one append to the 1 GiB transcript, then listings every 5.5 s**: the append is shown by the last listing
- **cold build of 200 files of 512 KiB (parse cost)**: 201 rows indexed; main-thread CPU 7.8 ms per file (M), so 66,000 files of this size would take 515 s of main-thread CPU (C)
- Store: 6600 transcripts + 2 big (100 MiB, 1024 MiB; the 1 GiB one is sparse (head, hole, tail)) + 5 running ferrets' own transcripts; disk used 127 MiB for 104 MiB of written content.

## Declared gaps

- Synthetic data: Claude/Codex record shapes are the minimum the parsers read; a real store has bigger, messier records (the 2,000 × 512 KiB subset is
  the stand-in for parse cost) and no file in this store is older than 180 days.
- The 1 GiB transcript is sparse; page-cache and disk effects of really reading two ends of a dense 1 GiB file are not in the number.
- Only the owner source of each harness is listed (a real daemon also lists the pool and one source per ferret home, which multiplies the per-refresh cost).
- Linux only for main busy %. 10 ms accounting ticks.
- Page cache is warm after the store is written; a cold disk would be slower.
