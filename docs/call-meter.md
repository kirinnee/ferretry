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

| Field          | Meaning                                                                                                                                                                                                                                                                                 |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `offset`       | where the call's record sits in `file`                                                                                                                                                                                                                                                  |
| `start`, `end` | epoch ms from the transcript's own times; `end` is `null` when none was seen                                                                                                                                                                                                            |
| `how`          | `seen` (a number), `shared` (no number: it cannot be told which command was whose), `none` (no number)                                                                                                                                                                                  |
| `cpuMs`        | **AT LEAST** this much CPU, or `null`                                                                                                                                                                                                                                                   |
| `peakBytes`    | **AT LEAST** this much: the resident memory of the largest single process of the command at one look, or `null` (never a sum: forked children share pages)                                                                                                                              |
| `seenMs`       | how long from the command's start the looks saw it: the numbers hold for that stretch; `null` if no number                                                                                                                                                                              |
| `why`          | `together` (calls sent together, or a script that ran several commands), `other` (other work began beside it, or its command was gone long before the call ended), `running` (still running after its call and not asked for), `short` (too short to measure), or `null` (not measured) |

**The numbers mean "at least".** What a running process has used so far is a true lower bound at every look, so a row
never claims more than the command used; it can be lower (CPU spent after the last look, a peak between looks). The
test holds this as a property: over seeded random machines, no number is above the truth of THAT command (20 ms
tolerance). **Zero is only ever a measured zero.** A call with no row at all was not seen (the worker was down, or the
call began before the meter followed the ferret): read it as `none`. Only shell commands have rows: **MCP calls and
other tools have none** (a page shows their time only).

## How it measures

Calls begin and end in the **tail feed** (`tool-call` / `tool-result` share `tool.id`); there is no pre-tool hook, so
an edge can be about a second late. The pane's root process is the agent (`processIdentity()` is `handle:pid:start`). **ACP ferrets are not measured**: their runner records a start that is an instant, not a process start, so they have no root.

1. **A look** reads the whole tree under the root every time (at most 500 processes and 256 threads in one; **over a cap there is no
   look**, never a cut tree read as a whole): per process its start, parent, session, `utime+stime`, `cutime+cstime`
   (`/proc/<pid>/stat`), resident pages (`statm`) and children (`task/*/children`). It is stamped after the reads.
2. **One command is one leader**: a process below the root that leads its own session (stat field 6 is its pid) with
   no other leader between it and the root. The agent, its MCP and language servers and older background builds are
   never a call's. Claude's Bash tool and Codex's shell tools each run a command in a shell that leads its own session,
   directly under the agent (measured on a made-up model, not assumed).
3. **CPU** is the largest `utime+stime+cutime+cstime` of the leader's living tree over the looks. **Memory** is the
   largest resident size of ONE process of that tree at one look: never a sum, because forked workers share pages and a
   sum would claim more than was used. Shared pages are inside that one process's number (an honest lower bound of what
   the command held), and no `smaps` is read.
4. **A plain call is recognised by its end.** It returns when its command ends, so its leader was alive at the last look at least
   0.5 s before the call's end and is gone at the first look after it. If exactly one leader fits that, began from 0.3 s before
   the start to 2 s after it, and no other leader of the call's window went in the last 10 s before the end (a hook may have run on
   after the real command), it is the call's, whatever else ran (a subagent's build that goes on, or ended earlier, cannot fit). More than
   one fits, or the one began later than the window: `shared` (`together` when another shell call began within 2.3 s, else `other`).
   Nothing fits: the rules below judge.

   **A leader is a call's** when ALL hold, else the call is `shared` (or not measured): it began from 0.3 s before to 2 s
   after the call's start, and **never after the call ended**; it is the only leader that began between the call's start
   and its end (`other`); only one shell call of the ferret started within 2.3 s of it (`together`); and, for a plain
   call, it was gone at the first look after the call ended (`running`) and **not clearly gone before the call ended** (a
   leader last seen alive over half a second before the end was another command's: `other`). A call that asked for
   the background (`run_in_background`, found by one fixed test of its text) is followed until gone. **Codex**
   (`exec_command`, `shell`, `shell_command`, `local_shell`): its answer comes after the yield time (about 10 s) while the
   command goes on, so the one leader of its window still alive at the call's end is **followed until gone**, as if
   background; no answer text is read. **Codex's `exec`** (a script that runs commands): exactly one leader began
   between its start and its end is that one (the window ends at the call's end); more than one is `shared`, `together`.

5. **A row is written only when the looks cover at least 80% of the command's run**; else `none`, `short`. No look
   between the start and the end, or no leader found for a call that ran over 3 s, is `none` with `why` null (not
   measured), not `short`. Short calls have no number, and say why.
6. **Looks** come every 1 s for a call's first 10 s, then every 2 s while a call or a leader is alive (shed: every 2 s,
   then 4 s). Their cost is measured and stated in the pull request.

## Never read

A command line, a path, a process name, an environment, a file descriptor or the call's text. The look opens `stat`,
`statm`, `task/*/children` and `/proc/uptime` and nothing else, and skips the name in `stat` by position. The main thread copies **only** the ferret, the call's id, its place in the transcript, two instants and one word: how its command is found (`plain`, `background`, `codex`, `script`), chosen from the tool's name, which is compared with a closed list and dropped, and, for the background, one fixed test of the call's text that is never kept). A row is numbers and one word; the file is owner-only (`0600`).

## Limits

|                                             |                                                                                                                                                                                                 |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reading                                     | in the worker thread only; the main thread posts ids and edges and a 1 s tick, one tick at a time                                                                                               |
| A hung worker                               | a tick unanswered for 60 s ends it; it, and a dead one, start again after 1, 5 and 25 min; after the last, nothing is followed until the next daemon start                                      |
| Machine busy (`machineHold().shedOptional`) | looks half as often                                                                                                                                                                             |
| A look over 250 ms                          | no look for the next 10 s                                                                                                                                                                       |
| Size                                        | at most 200 ferrets, 64 open calls each, 2,000 rows waiting; beyond that a call is `none` and one counter is logged (at most once an hour)                                                      |
| Rows                                        | written every 10 s in one transaction (a failed write is tried once more, then dropped and counted); kept 30 days and 2,000,000 rows, trimmed 5,000 at a time                                   |
| Removed ferrets                             | their rows go in steps of 5,000 when one is removed while the worker runs. If the worker was down, the numbers of a removed ferret may stay up to the 30 days. Archived ferrets keep their rows |
| A relaunch                                  | a new pane process closes the old one's open calls as `none`                                                                                                                                    |
| A call with no result                       | leaves the main thread's table after 6 hours or at a relaunch; when 64 are open the OLDEST goes (counted, one log line an hour: never silent)                                                   |
| Clock                                       | the main thread sends its wall time with every tick; between ticks the worker adds the monotonic difference, and the next tick corrects it after a suspend                                      |
| A start heard late                          | a call heard over 3 s after its own time is a replay and is dropped; a call is one row (`ferret`, `file`, `offset` are unique, a second insert is ignored)                                      |
| The file                                    | a change of its format (`CallMeterStore.format`) wipes the rows: it is a cache                                                                                                                  |

## Gaps

- **Lower, not exact.** A look sees only what a process has used so far: a burst after the last look, a memory peak
  between two looks, and the work of a process that left the tree (a `cmd &` orphan, a daemon it started) are not in
  the number. A command killed before its first look has no number.
- **The number holds hooks and helpers.** A hook or a status line the agent runs during a call, below the same leader,
  is inside its number; one in the agent's own session is not a leader and is not counted.
- **A call beside another is `shared`**, never split by guess: a subagent's command beginning in its window or a
  parallel call within 2 s is `other` or `together`.
- **A command no look ever saw** (refused, or over before the first look) cannot be told from a neighbour's leader that is the only one nearby: its call can get that neighbour's number (a subagent's build, or a hook that ran on after it). The property test counts these as `gap`, never hides them: 8 in 1,000 seeded machines, 0 wrong numbers for a command a look saw.
- **Codex's `exec` is not proven live**: its rule is tested on made-up machines only.
- **ACP ferrets are not measured.**
- The port does **not check who asks**: the caller must apply the ferret-access rule (`mayTouch`) first.
- Ticks and pages are read as 100 per second and 4 KiB (Linux's own standard values).
- A remote MCP server, GitHub's machines and our build servers are other computers: only the wait is local.
- The thread's reads are synchronous on purpose (the sync-io ledger says why); they are on the worker thread only.
- Rows are written every 10 s, so a call that just ended is not in `rows()` yet.
