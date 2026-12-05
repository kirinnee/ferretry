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
