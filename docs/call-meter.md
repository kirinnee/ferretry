# Call meter

The call meter keeps **at least how much CPU and memory each shell command of a ferret used**, as numbers, for 30
days. It is a reader and a store: no page, no route, no setting. Usage shows it later. The code is
`packages/plugins/terminals/daemon/{lib,adapters}/call-meter/` and the thread `daemon/worker/call-meter.worker.ts`;
the port member is `TerminalsApi.callMeter?.rows(ferret, file)`.

**Linux only.** On macOS the meter is not started: the port is absent and every call reads as "not measured" (a `ps`
reader is a later change). A reader must work without the port.

## What a row says

`rows(ferret, file)` returns, for the shell calls recorded in transcript file `file` (a tail record's
`source.identity`), one row per call, found by `offset` (the tail record's `source.offset`).

| Field          | Meaning                                                                                                                                                                                      |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `offset`       | where the call's record sits in `file`                                                                                                                                                       |
| `start`, `end` | epoch ms from the transcript's own times; `end` is `null` when none was seen                                                                                                                 |
| `how`          | `seen` (a number), `shared` (no number: it cannot be told which command was whose), `none` (no number)                                                                                       |
| `cpuMs`        | **AT LEAST** this much CPU, or `null`                                                                                                                                                        |
| `peakBytes`    | **AT LEAST** this much private resident memory at one look (shared pages not counted), or `null`                                                                                             |
| `seenMs`       | how long from the command's start the looks saw it: the numbers hold for that stretch; `null` if no number                                                                                   |
| `why`          | `together` (calls sent together), `other` (other work began beside it), `running` (still running after its call and not asked for), `short` (too short to measure), or `null` (not measured) |

**The numbers mean "at least".** What a running process has used so far is a true lower bound at every look, so a row
never claims more than the command used; it can be lower (CPU spent after the last look, a peak between looks). The
test holds this as a property: over seeded random machines, no number is above the truth of THAT command (20 ms
tolerance). **Zero is only ever a measured zero.** A call with no row at all was not seen (the worker was down, or the
call began before the meter followed the ferret): read it as `none`. Only shell commands have rows: **MCP calls and
other tools have none** (a page shows their time only).

## How it measures

Calls begin and end in the **tail feed** (`tool-call` / `tool-result` share `tool.id`); there is no pre-tool hook, so
an edge can be about a second late. The pane's root process is the agent (`processIdentity()` is `handle:pid:start`; a
start that is an instant, as an ACP runner records, is compared with the process's own start and must be within 1 s).

1. **A look** reads the tree under the root (at most 500 processes and 256 threads in one; **over a cap there is no
   look**, never a cut tree read as a whole): per process its start, parent, session, `utime+stime`, `cutime+cstime`
   (`/proc/<pid>/stat`), resident pages (`statm`) and children (`task/*/children`). It is stamped after the reads.
2. **One command is one leader**: a process below the root that leads its own session (stat field 6 is its pid) with
   no other leader between it and the root. The agent, its MCP and language servers and older background builds are
   never a call's. Claude's Bash tool and Codex 0.170's `exec_command` both run each command in a shell that leads its
   own session, directly under the agent (measured on a made-up model, not assumed).
3. **CPU and memory** are, over the looks, the largest sum of `utime+stime+cutime+cstime` and of private pages (`statm` resident minus shared, so a page shared by many workers is never added once per worker) over
   the leader's living tree.
4. **A leader is a call's** when ALL hold, else the call is `shared`: it began from 0.3 s before to 2 s after the
   call's start; it is the only leader that began in that window (`other`); only one shell call of the ferret started
   within 2.3 s of it (`together`); and it was gone at the first look after the call ended (`running`), unless the call
   asked for the background (`run_in_background`, the one thing read of the call's text, by a fixed test): then it is
   followed until gone. Codex's `exec_command` answers after its yield time (about 10 s) with "Process running with session ID …" while the command goes on: when the answer says so, that is the same yes/no, passed with the end edge, and the leader is followed until gone (proved on a made-up model: one `sleep 25`, yield 10 s: `seen`, 24 s seen; without the answer's words: `shared`, `running`). Later `write_stdin` polls start nothing.
5. **A row is written only when the looks cover at least 80% of the command's run**; else `none`, `short`. No leader
   seen at all is the same. So short calls have no number, and say why.
6. **Looks** come every 1 s for a call's first 10 s, then every 2 s while a call or a leader is alive (shed: every 2 s,
   then 4 s). In a call's first 4 s a look reads the whole tree (newcomers show); after that only the known leaders'.

## Never read

A command line, a path, a process name, an environment, a file descriptor or the call's text. The look opens `stat`,
`statm`, `task/*/children` and `/proc/uptime` and nothing else, and skips the name in `stat` by position. The main
thread copies **only** the ferret, the call's id, its place in the transcript, two instants and one yes/no: the
background flag, found by one fixed test of the call's text (for Codex's `exec_command`, of the first 600 characters of its answer, which stay on the main thread) and never kept (the tool's name is compared with a closed
list and dropped). A row is numbers and one word; the file is owner-only (`0600`).

## Limits

|                                             |                                                                                                                                                               |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reading                                     | in the worker thread only; the main thread posts ids and edges and a 1 s tick, one tick at a time                                                             |
| A hung worker                               | a tick unanswered for 60 s ends it; it, and a dead one, start again after 1, 5 and 25 min; after the last, nothing is followed until the next daemon start    |
| Machine busy (`machineHold().shedOptional`) | looks half as often                                                                                                                                           |
| A look over 250 ms                          | no look for the next 10 s                                                                                                                                     |
| Size                                        | at most 200 ferrets, 64 open calls each, 2,000 rows waiting; beyond that a call is `none` and one counter is logged (at most once an hour)                    |
| Rows                                        | written every 10 s in one transaction (a failed write is tried once more, then dropped and counted); kept 30 days and 2,000,000 rows, trimmed 5,000 at a time |
| Removed ferrets                             | their rows go in steps of 5,000; at every worker start the rows of ferrets that no longer exist go too (an archived ferret counts as gone)                    |
| A relaunch                                  | a new pane process closes the old one's open calls as `none`                                                                                                  |
| The file                                    | a change of its format (`CallMeterStore.format`) wipes the rows: it is a cache                                                                                |

## Gaps

- **Lower, not exact.** A look sees only what a process has used so far: a burst after the last look, a memory peak
  between two looks, and the work of a process that left the tree (a `cmd &` orphan, a daemon it started) are not in
  the number. A command killed before its first look has no number.
- **The number holds hooks and helpers.** A hook or a status line the agent runs during a call, below the same leader,
  is inside its number; one in the agent's own session is not a leader and is not counted.
- **A call beside another is `shared`**, never split by guess: a subagent's command or a parallel call beginning
  within 2 s is `other` or `together`.
- The port does **not check who asks**: the caller must apply the ferret-access rule (`mayTouch`) first.
- Ticks and pages are read as 100 per second and 4 KiB (Linux's own standard values).
- A remote MCP server, GitHub's machines and our build servers are other computers: only the wait is local.
- The thread's reads are synchronous on purpose (the sync-io ledger says why); they are on the worker thread only.
- Rows are written every 10 s, so a call that just ended is not in `rows()` yet.
