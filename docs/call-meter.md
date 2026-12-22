# Call meter

The call meter keeps **how much CPU and memory each command, tool and MCP call of a ferret used**, as numbers,
for 30 days. It is a reader and a store: no page, no route, no setting. Usage shows it later. The code is
`packages/plugins/terminals/daemon/{lib,adapters}/call-meter/` and the thread
`daemon/worker/call-meter.worker.ts`; the port member is `TerminalsApi.callMeter?.rows(ferret, file)`.

**Linux only.** On macOS the meter is not started: the port is absent and every call reads as "not measured"
(a `ps` reader is a later change). A reader must work without the port.

## What a row says

`rows(ferret, file)` returns, for the calls recorded in transcript file `file` (a tail record's
`source.identity`), one row per call, found by `offset` (the tail record's `source.offset`):

| Field          | Meaning                                                                                                                             |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `offset`       | where the call's record sits in `file`                                                                                              |
| `start`, `end` | epoch ms from the transcript's own times; `end` is `null` when none was seen, or a background command's end was not seen within 6 h |
| `cpuMs`        | CPU the call used, or `null`                                                                                                        |
| `peakBytes`    | the largest resident memory its own processes held at a look, or `null`                                                             |
| `how`          | `own` (its own processes, or the ferret alone), `shared` (calls overlapped and could not be told apart), `none` (not measured)      |
| `looks`        | how many looks the call had: weigh a number by it                                                                                   |

**Zero is only ever a measured zero.** Nothing measured is `null`. A call with no row at all was not seen (the
worker was down, or the call began before the meter followed the ferret): read it as `none`.

## How it measures

Calls begin and end in the **tail feed** (`tool-call` / `tool-result` share `tool.id`); there is no pre-tool hook, so
an edge can be about a second late. For each ferret the meter knows the pane's root process (`processIdentity()` is
`handle:pid:start`; the pid and start are read from it in one place, and **the start is always checked**, so a reused
pid is never read).

1. **A look** is one read of the tree under the root (at most 500 processes): per process its start, parent,
   `utime+stime`, `cutime+cstime` (`/proc/<pid>/stat`), resident pages (`statm`), and its children
   (`task/*/children`). Nothing else is opened.
2. **WORK** = every process's own CPU plus its finished children's, less the root's own CPU (the agent). A child that
   ends moves its CPU into its parent's `cutime`, so WORK never loses it. **A call's CPU = WORK at its end less WORK at
   the last look before it began** (or, if that look is over 3 s old, at the first look after: the start edge is late
   by up to a second, so a very early burst can be missed). A look is taken at **every start and every end**, so a
   100 ms command is counted.
3. **Memory**: every 2 s while a call is open or followed, the largest sum of resident pages of the call's own
   processes. A peak shorter than 2 s can be missed.
4. **Calls at once.** A process that began within 1.5 s of a call's start, whose parent did not, is that call's top
   process, and its subtree is the call's own, when exactly one call and one process fit each other. Then the call is
   `own` with the subtree's CPU, if it was seen at two looks or more. If that is not clear, the calls **share** the
   reading: `shared`, `cpuMs` and `peakBytes` `null`, never split by guess. So two calls that began together, or that
   overlapped for under about 2 s, are `shared`.
5. **A command that outlives its call** (a background one) is followed until it ends, at most 6 h, and its row is
   written then, with `end` the moment it was seen gone. A process that left the tree (its parent ended and it was
   adopted elsewhere) is lost: the row says what was last seen.
6. **MCP calls.** The server is a child of the agent, so WORK covers it. Alone: `own`. A remote server shows near 0:
   that is right, it is another machine.
7. A helper ferret's tree is never counted in its lead's: a look does not descend into another ferret's own pane.

## Never read

A command line, a path, a process name, an environment, a file descriptor or the call's text. The look opens
`stat`, `statm`, `task/*/children` and `/proc/uptime` and nothing else, and skips the name in `stat` by position. The
main thread copies **only** the ferret, the call's id, its place in the transcript and two instants from a feed
record: the record's text and the tool's name are never touched. A row is numbers; the file is owner-only (`0600`).

## Limits

|                                             |                                                                                                                                                   |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reading                                     | in the worker thread only; the main thread posts (ferret, id, edge, time) and a 2 s tick                                                          |
| Machine busy (`machineHold().shedOptional`) | periodic looks every 10 s instead of 2; starts and ends stay                                                                                      |
| A look over 250 ms                          | no look for the next 10 s (a call that ended in it is `none`)                                                                                     |
| Size                                        | at most 200 ferrets, 64 open calls each, 2,000 rows waiting; beyond that a call is `none` and one counter is logged (at most once an hour)        |
| A dead worker                               | started again after 1, 5, 25 min, then not until the next daemon start; while it is down nothing is measured                                      |
| Rows                                        | written every 10 s in one transaction; kept 30 days and at most 2,000,000 rows, oldest first, trimmed 5,000 at a time; a removed ferret's rows go |

## Gaps

- **Estimates, not truth.** CPU is exact for a call that ran alone; with calls at once it is the subtree's, from looks
  2 s apart. Memory is a peak seen at a look. A call that overlapped a still-running background command is not made
  `own` by guess.
- The port does not check who asks: the reader (Usage) applies the rule for who may see a ferret.
- A ferret's own helpers started by the daemon are not under its root; one that is is skipped by its own root, so it
  is counted in itself and not in its lead.
- Ticks and pages are read as 100 per second and 4 KiB (Linux's own standard values).
- A remote MCP server, GitHub's machines and our build servers are other computers: only the wait is local.
- The thread's reads are synchronous on purpose (the sync-io ledger says why); they are on the worker thread only.
- Rows are written every 10 s, so a call that just ended is not in `rows()` yet.
