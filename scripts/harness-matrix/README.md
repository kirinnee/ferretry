# Harness matrix

One test that runs the REAL Claude Code and the REAL Codex against a REAL compiled Ferretry daemon, with a made-up model
company (no login, no real model), through the named steps of the plan. It writes one table per program: **green**,
**red**, or **not run, because …**. Tests and scripts only — it changes no product code.

```
bun scripts/harness-matrix/matrix.ts --program claude-code|codex \
  --build <compiled folder> --sha <40-char sha> --steps 1,2,3,6,9,10,11 \
  [--before <compiled folder> --before-sha <sha>] [--after <compiled folder> --after-sha <sha>] [--n 20] [--out <folder>]
```

Servers only (it starts daemons, tmux servers and real programs): never run it on a person's own computer.

## Shape

| File               | Owns                                                                                                   |
| ------------------ | ------------------------------------------------------------------------------------------------------ |
| `model.ts`         | the made-up model company, both wires (`/v1/messages` for Claude Code, `/v1/responses` for Codex)      |
| `world.ts`         | a throwaway user home, project, `bin/`, one compiled build installed like the updater does, one daemon |
| `programs/*.ts`    | one small file per program: how to point it at the made-up company with no login                       |
| `steps/*.ts`       | each step written once; it returns **facts**, it never judges                                          |
| `judge.ts`         | the ONE place that decides green / red / not run from the facts                                        |
| `build-check.ts`   | every run prints `sha asked = compiled from = fy/fyd sha256` and refuses a build that is not that sha  |
| `compile-build.sh` | compiles one sha (kinds `test`, `rc`, `normal`) from a fresh checkout, writes `BUILT-FROM-SHA`         |
| `mcp-server.ts`    | the made-up MCP server step 11 puts in a profile                                                       |

## Steps

| Step | What                                                                                                          |
| ---- | ------------------------------------------------------------------------------------------------------------- |
| 1    | a start, a failed start pressed again (the API behind the Start button)                                       |
| 2    | the first message, N times quiet and N busy, and the daemon killed (`kill -9`) before the first task is typed |
| 3    | messages 0 / 2 / 5 / 8 s after a helper starts                                                                |
| 6    | stop and resume                                                                                               |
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

## RIG, red, not run

- **green** — the facts say the product behaved.
- **red** — the product answered wrongly: the press happened and the answer was wrong.
- **RIG** — the test rig failed (a world that did not come up, a page that did not load before a press, a missing site build):
  the step names why and exits 4. A RIG is never counted as red.
- **not run, because …** — the step cannot run on this build or program, and says why.

## Step 1c, the real click

`steps/s1-click.ts` drives the real signed app (built by `click/build-site.sh` from the daemon's own sha; `click/ensure-sites.sh`
builds the sites) in a headless real Chrome with a virtual passkey: "+ New ferret", project, runtime, task, Start. A Start that
fails is pressed again. Chrome is started under `timeout -k 5 600` so it has an end time; the step closes it and ends only the
pids it started. Normal build kind only. `click/repeat.sh` runs the step N times in a row against one build.
