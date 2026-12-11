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

## Archived asks: 1M archived beside the 100k (M1b)

The same file adds a second store: M1's 100k (5,000 open / 40,000 answered / 25,000 dismissed / 30,000 archived) **plus
1,000,000 more archived asks**, so 1,030,000 archived + 70,000 live-ish = 1,100,000 asks in the REAL `asks.sqlite`, with its own
worker and file (the 100k gates above run on their own file and keep their numbers). No product code changed.

- **Shape (R1, PR #3144, `adapters/store/retention-db.ts`):** an archive is ONE transaction: `UPDATE asks SET state='archived',
version=version+1` (the row stays in `asks`; `closed_at`, the answer or dismissal and the words stay) and `DELETE FROM
ask_versions` of every version but the last. So each seeded archived ask has `version = 3`, 60 % answered-origin / 40 %
  dismissed-origin fields, and EXACTLY ONE `ask_versions` row (`v = 1`, the words). The first test asserts that shape on the file.
  Not seeded: `requests` / `changes` rows of the archives (the kernel sweeps both after 7 days) and `ask_acts` (R1 does not touch them).
- **Run:** the same command as above. **Date:** 2026-12-10 22:09 PST. Base `rebuild/5.0-after` @ `73b4f5a9f7`. Same machine and method.
- **Cost:** seed of the 1.1M file **136.5 s** (one transaction); the file is **6.60 GiB** (the 100k file seeds in 4 s). Whole bench file
  (both stores, 12 tests incl. the 30 s idle window): **180 s**. Both files are deleted in `afterAll`.

| Gate (1.1M asks, 1.03M archived)                         | Measured              | Limit  |
| -------------------------------------------------------- | --------------------- | ------ |
| Find first page, default open view, p99                  | 2.53 ms               | 50 ms  |
| Find first page size                                     | 12.25 KiB             | 16 KiB |
| Find `state: archived` first page p99                    | 2.43 ms               | 50 ms  |
| Find `state: archived` first page size                   | 12.28 KiB             | 16 KiB |
| Find `state: archived` cursor (second) page p99          | 4.78 ms               | 50 ms  |
| Find `since=` 1 / 10 / 30 changes behind p99             | 1.14 / 1.48 / 1.70 ms | 50 ms  |
| show by `^A` of a random ARCHIVED ask p99                | 0.27 ms               | 50 ms  |
| EXPLAIN QUERY PLAN, the same 113 shapes on the 1.1M file | 0 with a `SCAN`       | none   |
