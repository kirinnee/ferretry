# Board work bench (M1)

100,000 live cards, then 1,000,000 ARCHIVED rows beside them (B4), in the REAL `board.sqlite` on its REAL worker thread, read
through the REAL store (`lanePage`, `get`). No product code changed. Gates are in `board-work.perf.test.ts`; every gate prints
its number as `GATE <name>: <value>`.

- **Run:** `nice -n 10 bun test --config=bunfig.perf.toml --timeout 900000 packages/plugins/board/tests/perf/work/board-work.perf.test.ts`
- **Machine:** this Linux box (x86_64, 32 cores, 247 GB, shared and busy), `nice -n 10`, one bun process.
- **Date:** 2026-12-11 02:58 PST. Base `rebuild/5.0-after` @ `e8b3774127`. Wall time of the file: 85 s (seeds 4 s + 28 s).
- **Data:** 4 lanes (todo 30%, doing 20%, review 10%, closed 40% of the live cards), 1 card in 100 a private step, 2,000 ferrets, a
  third ordered by hand; 3 history events per live card. Archived rows: closed, `archived_at` set, `created` event only
  (the archive sweep removes the rest). Seeded with the store's own row shaping, store closed, then reopened.
- **Method:** 30 unmeasured calls, then 200 timed (worker round trip included); p99 = the 198th of 200.

| Gate                                                                                                     | 100k live                    | + 1M archived                | Limit |
| -------------------------------------------------------------------------------------------------------- | ---------------------------- | ---------------------------- | ----- |
| Lane page (25 rows), the four lanes, first page p99                                                      | 3.68 / 3.29 / 3.31 / 2.97 ms | 4.01 / 3.28 / 3.41 / 3.37 ms | 50 ms |
| Lane page, second page (cursor) p99, worst lane                                                          | 13.00 ms                     | 3.68 ms                      | 50 ms |
| Private lane page (steps) p99                                                                            | 3.81 ms                      | 3.39 ms                      | 50 ms |
| GET one live card p99 (random card)                                                                      | 1.27 ms                      | 1.45 ms                      | 50 ms |
| GET one ARCHIVED card p99 (random, by id)                                                                | -                            | 1.58 ms                      | 50 ms |
| EXPLAIN QUERY PLAN, 18 shapes (lane pages, children, ferret page, one card, by id, scans, events, links) | 0 `SCAN`                     | 0 `SCAN`                     | none  |
| Idle CPU, main thread + workers, 30 s                                                                    | 0.07 %                       | -                            | 0.2 % |

Idle: whole process 0.23 % (runtime helper threads; reported, not gated). Same reading rules as the Asks bench: 30 s window
(10 ms ticks), main thread + workers gated on Linux, reported on macOS.

## Finding (not one of the gates): lane counts

`SqliteTaskStore.laneCounts` (`LANE_COUNTS_SQL`, the lane headers) takes **1.2 s at 100k live cards and 1.8-1.9 s once 1M archived
rows sit beside them** (3 calls each: 1,246 / 1,233 / 1,208 ms, then 1,913 / 1,827 / 1,826 ms). The kernel's call deadline is 2 s.
Plan: `SEARCH tasks USING INDEX tasks_lane (project=?) | USE TEMP B-TREE FOR GROUP BY`. It is a SEARCH, so the "no SCAN" gate
passes, but the range is the whole project (every live public card), each row is fetched from the table for `dropped = 0`
(`tasks_lane` does not hold `dropped`), and the count grows with the live board, not with a page. The design gates the page and
the card, so this bench reports it (`INFO`) and does not fail on it.

## Reopen at 1.1M rows, cold and warm (B4)

2026-12-20 07:35-08:03 PST, a test server (r7i.8xlarge, 32 vCPU, 256 GB), base `438cef72e7`. File 5.6 GB (100k live tasks +
1M archived). One run of a probe that is not committed: it dropped the file from the page cache (`sync`, then
`dd iflag=nocache`) before each cold read, and opened a new worker.

| Read                                                     | Cold                | Warm                |
| -------------------------------------------------------- | ------------------- | ------------------- |
| "Closed, not shown" count, BEFORE (`tasks_archive`)      | 146,136 ms          | 683 ms              |
| "Closed, not shown" count, AFTER (`tasks_closed_count`)  | 579 ms              | 2.9 ms              |
| The bench's own `count(*)` of every row, no deadline cut | 103,299 ms          | 217 ms              |
| The same on the default 2 s call deadline                | `timeout` (2001 ms) | `timeout` (2002 ms) |
| First lane page                                          | 355 ms              | 4.4 ms              |

(The warm `timeout` follows the cold one: the walk the first call left behind still holds the worker.)

- **B4 "count failed"** is that `timeout`: the bench checked its seed with a whole-table walk on the call deadline. It now
  passes 300 s to that check. No product read walks the whole table.
- **The product cost it uncovered:** every board read asks for the "closed, not shown" number, and that fetched each live
  closed row (39,789 here), far past the 2 s deadline on a cold cache. `tasks_closed_count` answers it from the index alone.
  Gated by the bench (p90 1.3-2.0 ms, one project and the whole machine, budget 50 ms).
- **One-time cost:** building that index over the 1.1M-row file took 97 s cold. The kernel builds an appended index outside
  the open deadline (30 min limit) and answers `upgrading` meanwhile.
