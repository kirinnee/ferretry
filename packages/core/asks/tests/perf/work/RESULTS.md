# Asks work bench (M1)

100,000 asks in the REAL `asks.sqlite` on its REAL worker thread, read through the REAL Find reader and the service's `show`.
No product code changed. Gates are in `asks-work.perf.test.ts`; every gate prints its number as `GATE <name>: <value>`.

- **Run:** `nice -n 10 bun test --config=bunfig.perf.toml --timeout 900000 packages/core/asks/tests/perf/work/asks-work.perf.test.ts`
- **Machine:** this Linux box (x86_64, 32 cores, 247 GB, shared and busy), `nice -n 10`, one bun process.
- **Date:** 2026-12-11 02:55 PST. Base `rebuild/5.0-after` @ `e8b3774127`. Wall time of the file: 41 s (seed 4 s).
- **Data:** open 5,000 / answered 40,000 / dismissed 25,000 / archived 30,000; 2,000 ferrets; titles 120-240 chars; `why` 400-2,000 chars.
  Seeded in ONE transaction with the store closed, then the real store reopened on the file. 30 real raises afterwards give `since=` a log head.
- **Method:** 30 unmeasured calls, then 200 timed calls from the caller's side (worker round trip included); p99 = the 198th of 200.

| Gate                                                                                             | Measured              | Limit  |
| ------------------------------------------------------------------------------------------------ | --------------------- | ------ |
| Find first page (25 rows) p99                                                                    | 2.59 ms               | 50 ms  |
| Find first page size                                                                             | 12.25 KiB             | 16 KiB |
| Find second page (cursor) p99                                                                    | 2.87 ms               | 50 ms  |
| Find `state: answered` / `archived` / all states p99                                             | 2.38 / 2.44 / 2.77 ms | 50 ms  |
| Find by urgency / type filter / machine-own p99                                                  | 4.11 / 2.51 / 2.30 ms | 50 ms  |
| Find one ferret / one card / by reference p99                                                    | 1.15 / 0.78 / 1.32 ms | 50 ms  |
| Find `since=` 1 / 10 / 30 changes behind p99                                                     | 0.46 / 1.61 / 2.64 ms | 50 ms  |
| show by `^A` p99 (random ask, any state)                                                         | 0.61 ms               | 50 ms  |
| EXPLAIN QUERY PLAN, 113 shapes (4 states x 13 shapes x with/without cursor, deltas, child reads) | 0 with a `SCAN`       | none   |
| Idle CPU, main thread + workers, 30 s                                                            | 0.07 %                | 0.2 %  |

Idle: the same run reads the whole process at 0.21 % (the runtime's GC and helper threads, reported not gated). A thread's
time moves in 10 ms ticks, so a 30 s window is the shortest that resolves 0.2 % (= 60 ms). The gate covers the main thread and
the worker threads only (Linux `/proc`; on macOS it is reported, not gated). It measures the store half idle (worker open on 100k
rows, nothing asked); the kernel host's own timer jobs are not in this file (the board scale bench meters them).

**Not built yet:** `test.skip('archived asks ... (needs R1)')` — the archived-asks case waits for R1 (PR not merged); tiffiny adds
it after R1 (1M archived asks, Find / `since=` / show of an archived ask, EXPLAIN again).
