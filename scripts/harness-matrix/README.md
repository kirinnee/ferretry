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
