# Harness matrix

One test that runs the REAL Claude Code and the REAL Codex against a REAL compiled Ferretry daemon, with a made-up model
company (no login, no real model), through the named steps of the plan. It writes one table per program: **green**,
**red**, or **not run, because …**. Tests and scripts only — it changes no product code.

```
bun scripts/harness-matrix/matrix.ts --program claude-code|codex \
  --build <compiled folder> --sha <40-char sha> [--steps 1,1c,2,3,6,9,10,11] \
  [--before <compiled folder> --before-sha <sha>] [--short] [--n 20] [--out <folder>]
```

Servers only (it starts daemons, tmux servers and real programs): never run it on a person's own computer.

## Shape

| File               | Owns                                                                                                                                                                                                    |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `model.ts`         | the made-up model company, both wires (`/v1/messages` for Claude Code, `/v1/responses` for Codex)                                                                                                       |
| `world.ts`         | a throwaway user home, project, `bin/`, one compiled build installed like the updater does, one daemon                                                                                                  |
| `programs/*.ts`    | one small file per program: how to point it at the made-up company with no login                                                                                                                        |
| `steps/*.ts`       | each step written once; it returns **facts**, it never judges                                                                                                                                           |
| `judge.ts`         | the ONE place that decides green / red / not run from the facts                                                                                                                                         |
| `build-check.ts`   | every run prints `sha asked = compiled from = fy/fyd sha256` and refuses a build that is not that sha                                                                                                   |
| `compile-build.sh` | compiles one sha (kinds `rc`, `normal`; the passkey-skipping preview build is made only by `scripts/local/try/`, never here) from a CLEAN checkout, writes `BUILT-FROM-SHA`, `TREE-CLEAN`, `SHA256SUMS` |
| `judge.test.ts`    | for every rule of the judge, made-up facts the old judge passed and this one fails (run with `bun test`)                                                                                                |
| `mcp-server.ts`    | the made-up MCP server step 11 puts in a profile                                                                                                                                                        |

## Steps

| Step | What                                                                                                          |
| ---- | ------------------------------------------------------------------------------------------------------------- |
| 1    | a start, a failed start pressed again (the API behind the Start button)                                       |
| 2    | the first message, N times quiet and N busy, and the daemon killed (`kill -9`) before the first task is typed |
| 3    | messages 0 / 2 / 5 / 8 s after a helper starts                                                                |
| 6    | stop and resume                                                                                               |
| 6b   | a stop at its prompt, with words in its box, over a dialog, at work, with a job behind it, and while it hangs |
| 9    | update the daemon's build in the middle of a turn: its tools and its queue still work                         |
| 10   | the ferret's own `fy` with ANOTHER `fy` first in its shell                                                    |
| 11   | the profile's rules, tool, skill and forbidden command reach the program                                      |

A step is only trusted once it is **red on a build that had the fault** and green on the build with the cure. A step with
no known red is said to be "not proven" in the table, never made red by bending the test.

## Reading a time

Every step's row carries the machine's load average at its start and end and its CPU count. A time on a loaded server is not a
quiet-server time.

## Short form and full form

`--short` is the form to run before every round: 5 quiet and 5 busy first messages and 3 kills (`--n` and `HM_KILLS` change
that), and step 2 stops at the THIRD miss (`HM_MAX_MISSES`) with RED and the count so far. The full form (`--n 20`, 10 kills)
is for the night. A short form that misses a known fault is worth nothing, so it was checked against the faults the full form
found: Codex first messages lost (quiet 3 of 5 missed) and Claude Code / Codex first task lost after `kill -9` (0 of 3).

## One rule: every row asked for was really done

A row that was asked for and is missing, empty, "not run", or has fewer rounds than asked is **not green and the exit is not 0**
(1 red, 3 not run, 4 RIG). Rows that are n/a or OLD PANE never fail the exit, but a run with nothing else in it exits 3: nothing was proved. The diagnostic probes `x1` and `x2` are never in the default list and never make a run green.
Step 9 ends on `--build` (the build under test): `--before` is the build it starts from, and `--after` no longer exists.
Every task and message carries its own nonce (`MXN-…`); the made-up model answers `ACK <nonce>`, and an answer counts only when the
**program's own transcript** holds it too. `NO-NONCE` / `NO-FILE` answer a task whose file has none or cannot be read.
A row may be **n/a, because …** only when the program's own file (`programs/*.ts`, `notApplicable`) declares it before the run;
the table prints it beside the green count (for example "15 of 15 rows green, 1 n/a: Codex 11d") and `judge.test.ts` pins the list.
The running daemon's own executable is hashed (`/proc/<pid>/exe`) against the installed program, and every build must match its
`SHA256SUMS` and `TREE-CLEAN`, or the run stops as RIG.

## RIG, red, not run

- **green** — the facts say the product behaved.
- **red** — the product answered wrongly: the press happened and the answer was wrong.
- **RIG** — a NAMED fault of the rig (a build that is not what it says, a program of another version, a page that did not load before
  the first press, a missing site build): the row names why and exits 4. Anything that breaks AFTER a press or in the middle of a step is
  **red** with the reason, never RIG.
- **OLD PANE, expected** — row 9 only, a narrow excuse the JUDGE decides from facts (never a step): the ferret was started before the
  update, so its pane has no `FY_HOME` and a foreign daemon on the well-known port said "unauthorized" to a tool call. It holds only when
  every such call was made between the swap's start and its end, no other refusal text stands beside it, nothing else in row 9 is wrong
  (daemon back, new pid, the build under test, every message answered once), and the same run proves the cure: a fresh ferret started
  after the update AND the old ferret after the app's own Restart CLI call both carry `FY_HOME`. Never in row 9a. It is not green.
  Codex cannot get it: the made-up model marks every Codex tool result as no error, so no call counts as "unauthorized" and a Codex row 9 on a
  server with a foreign daemon is red or green on its own facts. A red there is then NOT a product fault until the answer texts are read. Only a
  Claude Code tool call's refusal is timed against the swap; a refusal that shows only in fy's own text in the queued message is not, and a lasting
  one is caught by the message 45 s later.
- **not run, because …** — the step cannot run in this setup (for example step 9 without `--before`), and says why. It fails the exit.
- **n/a, because …** — only what the program's file declares, fixed before the run.

## Step 1c, the real click

`steps/s1-click.ts` drives the real signed app (built by `click/build-site.sh` from the daemon's own sha; `click/ensure-sites.sh`
builds the sites) in a headless real Chrome with a virtual passkey: "+ New ferret", project, runtime, task, Start. A Start that
fails is pressed again. Chrome is started under `timeout -k 5 600` so it has an end time; the step closes it and ends only the
pids it started. Normal build kind only. `click/repeat.sh` runs the step N times in a row against one build.
