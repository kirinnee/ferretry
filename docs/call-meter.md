# Call meter

The call meter keeps **at least how much CPU and memory each shell command of a ferret used**, as numbers, for 30
days. It is a reader and a store: no page, no route, no setting. Usage's Time page shows it as Calls (`docs/time.md`). The code is
`packages/plugins/terminals/daemon/{lib,adapters}/call-meter/` and the thread `daemon/worker/call-meter.worker.ts`;
the port member is `TerminalsApi.callMeter?.rows(ferret, file)`.

**Linux only.** On macOS the meter is not started: the port is absent and every call reads as "not measured" (a `ps`
reader is a later change). A reader must work without the port.

## What a row says

`rows(ferret, file)` returns, for the shell calls recorded in transcript file `file` (a tail record's
`source.identity`), one row per call, found by `offset` (the tail record's `source.offset`).

| Field          | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `offset`       | where the call's record sits in `file`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `start`, `end` | epoch ms from the transcript's own times; `end` is `null` when none was seen                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `how`          | `seen` (a number), `shared` (no number: it cannot be told which command was whose), `none` (no number)                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `cpuMs`        | **AT LEAST** this much CPU, or `null`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `peakBytes`    | **AT LEAST** this much: the resident memory of the largest single process of the command at one look, or `null` (never a sum: forked children share pages)                                                                                                                                                                                                                                                                                                                                                                        |
| `seenMs`       | how long from the command's start the looks saw it: the numbers hold for that stretch; `null` if no number                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `tree`         | the **command tree**: the stacks of program words from the leader down (`direnv > bash > bun`), at most 20, each with about its CPU (`cpuMs`; all stacks together are at least-true), how long a process there was seen alive (`seenMs`, which includes the time it waited for what it started) and how much of that it had nothing running under it (`selfMs`, ABOUT) and the resident memory of its largest single process (`peakBytes`, null when none old enough was seen); `null` when not measured (see "The command tree") |
| `away`         | `true` when a program that may have worked on another computer or in a service (`nix`, `docker`, `ssh`, `aws`) was SEEN in the command (`false` means none was seen): its small CPU here is NOT the whole truth ("built elsewhere, not measured"); `null` when not measured                                                                                                                                                                                                                                                       |
| `why`          | `together` (calls sent together, or a script that ran several commands), `other` (other work began beside it, or its command was gone long before the call ended), `running` (still running after its call and not asked for), `short` (too short to measure), or `null` (not measured)                                                                                                                                                                                                                                           |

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
   look**, never a cut tree read as a whole): per process its start, parent, session, program word (see "The command tree"), `utime+stime`, `cutime+cstime`
   (`/proc/<pid>/stat`), resident pages (`statm`) and children (`task/*/children`). It is stamped after the reads.
2. **One command is one leader**: a process below the root that leads its own session (stat field 6 is its pid) with
   no other leader between it and the root. The agent, its MCP and language servers and older background builds are
   never a call's. Claude's Bash tool and Codex's shell tools each run a command in a shell that leads its own session,
   directly under the agent (measured on a made-up model, not assumed).
3. **CPU** is the largest `utime+stime+cutime+cstime` of the leader's living tree over the looks. **Memory** is the
   largest resident size of ONE process of that tree at one look: never a sum, because forked workers share pages and a
   sum would claim more than was used. Shared pages are inside that one process's number (an honest lower bound of what
   the command held), and no `smaps` is read.
4. **Claude: the record `call-started`.** Claude writes a line `call-started` (the tool call's id and a time) when a command really
   begins: after hooks, permission and queueing, 5 to 30 ms before the command's own process. The Claude tail translator
   keeps only that id and time (at most 64 open ones, the oldest goes; it is kept in the cursor, which still loads when
   written before) and puts the time on the call's **tool-result** record as the optional field `startedAt`: **no new
   record kind**, the stored tail log reads a row with and without it (an older reader ignores the field), and the
   call's input never leaves the translator. The command's own leader is **the only leader that began from 50 ms before
   to 150 ms after `startedAt`** (`START_W_MS`, measured: real starts sit within 0 to 100 ms, nothing at 100 to 150 ms).
   Nothing else matters: not the call's end, not what ran beside it, not a subagent's build, not another shell call. Its total
   is taken until it is gone, also when Claude moved the command to the background. Two leaders in the window: `shared`,
   `other`. A leader inside the window of TWO started calls belongs to neither: `shared`, `together` (a call waits for a
   neighbour that has not said yet). **No record: `none`, why null**: Claude does not document the record, so without it
   there are no numbers, never wrong ones. Judged when the result comes.
   **Codex** `exec_command`, `shell`, `shell_command`, `local_shell`: the leader that began from 0.3 s before to 2 s after the call's start;
   its answer comes after the yield time (about 10 s) while the command goes on, so it is **followed until gone**. A stranger
   that begins in that window can be taken for it (Codex ferrets normally have none). **Codex `exec`** (a script that
   runs commands): exactly one leader began between its start and its end, was gone at the end AND was alive at the last
   look 0.5 s before it; still alive is `shared`, `running`; more than one, `shared`, `together`. Not proven live.
   No memory is taken from a process younger than 100 ms at a look (between fork and exec it shows its parent's pages):
   a command seen only that young has `peakBytes` null.
   **Why 150 ms (measured 2026-12-22, 10 minutes, 64 live Claude ferrets, numbers only).** Every leader that began from 1 s
   before to 3 s after a `call-started`, by its start minus the record's time:

   | delta (ms) | under -50 | -50 to 0 | 0 to 50 | 50 to 100 | 100 to 150 | 150 to 200 | 200 to 300 | 300 to 500 | 500 to 1,000 | 1,000 to 3,000 |
   | ---------- | --------- | -------- | ------- | --------- | ---------- | ---------- | ---------- | ---------- | ------------ | -------------- |
   | leaders    | 62        | 11       | 219     | 7         | 0          | 1          | 40         | 44         | 14           | 58             |

   The command's own start is the cluster at 0 to 100 ms; nothing lies in 100 to 150 ms, and what lies behind it is strangers and
   hooks. For calls with no other heard call within 2 s and exactly one leader near, the delta was p50 10 ms, p90 57 ms (the
   tail beyond is a stranger taken for a command too short to be seen). The clock for this was the reader's own `Date.now()`.

5. **A row is written only when the looks cover at least 80% of the command's run**; else `none`, `short`. No look
   between the start and the end, or no leader found for a call that ran over 3 s, is `none` with `why` null (not
   measured), not `short`. Short calls have no number, and say why.
6. **Looks** come every 1 s for a call's first 10 s, then every 2 s while a call or a leader is alive, and every 10 s once the
   last call is over 10 minutes old (a followed command that long; the 80% coverage rule still holds, its end is only seen up to
   10 s late). Shed: every 2 s, 4 s and 20 s. Their cost is measured and stated in the pull request.

## The command tree

`tree` answers "what inside the command cost the time": nix itself, or the program under it. Code: `daemon/lib/call-meter/tree.ts`.

- **A program word per process.** The name field of `/proc/<pid>/stat` (in the line the look already reads) is compared, inside
  `parseStat` and nowhere else, with a CLOSED list (`CALL_WORDS` in `contract/call-meter.ts`: nix, direnv, bash, bun, node, git, rg,
  gh, docker, cargo, tsc ...); a name on no line is `other`. A name can hold spaces and brackets, so it is cut between the first `(` and
  the last `)`; `.name-wrapped` (a Nix wrapper) reads as `name`; `MainThread` (what node's main thread is called) as `node`;
  `nix-build`, `nix-shell` and `nix-store` as `nix`; `python3` as `python`. **A program can set any name**, which is why the list is
  closed: a word means "a process that calls itself this", never what it is. `short` is not a program: it stands for **short programs,
  and the last seconds of programs that ended** (see CPU below).
- **A stack** is the words from the command's leader down, equal neighbours joined (`bash > bash > bun` is `bash > bun`), at most 8 deep
  (a deeper process is counted at its ancestor of depth 8). A process younger than 100 ms still shows its parent's name, so it takes
  its parent's word and no memory.
- **CPU by increase, no tick twice.** A process's own CPU goes to its stack by its INCREASE since the last look, to the word it has at THIS look.
  **When its word changed since the last look** (`nix` that became `bun`), what it used since then could be either's, so it goes to
  NONE: it stays in "not told apart", and so do the short children it ended since and the time it was alive between those two looks, so no
  number leans to nix or to what follows it. When a child ends, its ticks MOVE into its parent's `cutime`: what was
  already counted for the children that went away (with everything that was living or waiting under them, even a grandchild that ended
  between its parent's read and its own) is subtracted from that rise first. What is left is the stack `<parent's stack> > short`: children too
  short to be seen, AND the last stretch of children that were seen (what they used after the look that last saw them: a build on 8 cores
  that ends 1.9 s after a look can put several seconds there). A child that was killed with nobody waiting moves nothing, so what it
  used stays where it was seen and later short children of the same parent may be counted a little low: lower, never higher.
- **What "at least" holds for.** The SUM of the stacks is never above what the command used (a seeded property test holds this, and holds it
  EXACTLY when every child is waited for and no process runs another program). **One stack alone is not a lower bound**: a child
  younger than 100 ms takes its parent's word, and a process that runs another program and back to the first between two looks cannot be
  told (the change of word is seen only across looks). Each word is held to its own truth by a second property test (no word above
  what the processes with that name used), with those two cases left out of the machine.
- **Time seen alive** (`seenMs`) is added only for a process seen at two looks (same pid and start), by the stretch between them,
  once for parallel processes of one stack, and never from before the previous look: a different process at each look never adds up
  into one, and a look that missed one of two side-by-side processes does not add its time twice. It includes the time the process
  waited for what it started.
- **Own time (`selfMs`) is "about", not "at least".** A process's stretch between two looks is its OWN when it had no child at either
  look and no ended child's CPU reached its `cutime` in between. A child that used under 10 ms (a `sleep`, a `curl` that waits) moves
  nothing there, so `selfMs` can be too high by the time of such children. `seenMs` minus `selfMs` is about the time spent in what it
  started. This is what tells `nix` itself from the program under it: both are alive for the whole command, but only one of them has
  nothing below it. A page says "about" for it.
- **The stacks never hold more than the command's number.** The command's `cpuMs` is the larger of the living tree at one look and what its
  stacks hold (both are lower bounds, so the larger is one too); the rest, `cpuMs` minus the stacks, is "not told apart". At most 20
  stacks leave the meter (the largest 19 and `other`, which takes the rest); while a command runs it holds at most 64.
- **Built elsewhere.** `nix build` runs in the system's nix service as root, docker in its own, and our test servers are other computers
  (`ssh`, `aws`): their CPU cannot be seen here. A command in which one of these words was SEEN has `away: true`, and a page must say "built
  elsewhere, not measured" beside it and never show its small CPU as the whole truth. `away: false` means "none was seen", not "none ran":
  a program too short to be seen does not count. Matching such a build to its caller by time alone is NOT done.
- **Size.** The tree is one text column per row (`direnv>bash>bun,<cpu ms>,<seen ms>,<self ms>,<bytes or ->`, stacks joined by `;`):
  about 45 bytes a stack. Measured on a real sqlite file (20,000 rows each): **320 bytes a row with 4 stacks, 517 with 8, 2,113 with 20 short ones, and about 4.2 KB (4,192 bytes) at the worst: 20 stacks 8 deep of long words, one row to a 4 KB page**. The store therefore also has a limit in BYTES: about 500 MB of pages in use, oldest rows first in steps of 5,000, beside the 30 days and 2,000,000 rows (no existing limit was raised). Per day at 62 ferrets, by an ESTIMATE: at most about 34,000 commands a day (an upper bound from the 10-minute table) is about 11 MB a day at 320 bytes, 18 MB at 517, 72 MB at 2,113 and 143 MB at 4,192; over 30 days that is 0.33 GB, 0.53 GB, 2.2 GB and 4.3 GB, so the byte limit is what binds for busy trees, and the rows of the last 7 to 28 days stay.
- **Cost.** Measured on a test server with 62 panes of 20 processes and a command open in every one (`tests/realworld/daemon/call-meter-cost.test.ts`): about 670 µs of CPU a look before and after the tree (2.03% and 2.07% of one core, three alternating runs each, spread about ±10%); a real day looks at a fraction of those ferrets.

## Never read

A command line, a path, an environment, a file descriptor or the call's text, and no process name is KEPT: the look opens `stat`,
`statm`, `task/*/children` and `/proc/uptime` and nothing else. The name inside `stat` is read in `parseStat` only to be turned into one
word of the closed list (or `other`) and dropped there: it is not stored, logged, thrown, sent to the main thread or shown. What leaves the
reader is a word of that list, never the name. (The real-process integration test starts children whose names it knows and reads them back
from the real `/proc` to compare words; it prints words and numbers only.)

**To check it:** the name is touched in one function, `parseStat` in `daemon/lib/call-meter/proc.ts`, and one lookup, `wordOf` beside it; `Stat`
has no field that could hold it (a unit test pins the key list); `CALL_WORDS` in `contract/call-meter.ts` is the whole list. `proc-reads.ts` opens
the same four files as before (`rg -n "read\(" daemon/adapters/call-meter/proc-reads.ts`). Nothing else under `call-meter/` receives a string from `/proc`.
The seeded property test reads its made-up machine through the real parser, gives some processes hostile names (brackets, spaces) and holds that every
word that leaves is on the list and no name does. The main thread copies **only** the ferret, the call's id, its place in the transcript, two instants and one word: how its command is found (`stamped`, `codex`, `script`), chosen from the tool's name, which is compared with a closed list and dropped, and, from Claude, the one time `startedAt`. The call's text is never read. A row is numbers and words of the closed list; the file is owner-only (`0600`).

## Limits

|                                             |                                                                                                                                                                                                 |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reading                                     | in the worker thread only; the main thread posts ids and edges and a 1 s tick, one tick at a time                                                                                               |
| A hung worker                               | a tick unanswered for 60 s ends it; it, and a dead one, start again after 1, 5 and 25 min; after the last, nothing is followed until the next daemon start                                      |
| Machine busy (`machineHold().shedOptional`) | looks half as often                                                                                                                                                                             |
| A look over 250 ms                          | no look for the next 10 s                                                                                                                                                                       |
| Size                                        | at most 200 ferrets, 64 open calls each, 2,000 rows waiting; beyond that a call is `none` and one counter is logged (at most once an hour)                                                      |
| Rows                                        | written every 10 s in one transaction (a failed write is tried once more, then dropped and counted); kept 30 days, 2,000,000 rows and about 500 MB, trimmed 5,000 at a time                     |
| Removed ferrets                             | their rows go in steps of 5,000 when one is removed while the worker runs. If the worker was down, the numbers of a removed ferret may stay up to the 30 days. Archived ferrets keep their rows |
| A relaunch                                  | a new pane process closes the old one's open calls as `none`                                                                                                                                    |
| A call with no result                       | leaves the main thread's table after 6 hours or at a relaunch; when 64 are open the OLDEST goes (counted, one log line an hour: never silent)                                                   |
| Clock                                       | the reader stamps each look with `Date.now()` beside the uptime read: the same clock that stamps Claude's own records, corrected by itself after a suspend                                      |
| A start heard late                          | a call heard over 3 s after its own time is a replay and is dropped; a call is one row (`ferret`, `file`, `offset` are unique, a second insert is ignored)                                      |
| The file                                    | a change of its format (`CallMeterStore.format`) wipes the rows: it is a cache (format 3 added the tree; rows of format 2 are dropped)                                                          |

## Gaps

- **Lower, not exact.** A look sees only what a process has used so far: a burst after the last look, a memory peak
  between two looks, and the work of a process that left the tree (a `cmd &` orphan, a daemon it started) are not in
  the number. A command killed before its first look has no number.
- **The number holds hooks and helpers.** A hook or a status line the agent runs during a call, below the same leader,
  is inside its number; one in the agent's own session is not a leader and is not counted.
- **A call beside another is `shared`**, never split by guess: a subagent's command beginning in its window or a
  parallel call within 2 s is `other` or `together`.
- **A command no look ever saw** (too short, or refused) while a stranger began in the same 150 ms window (a PostToolUse hook, a subagent's command, a Monitor) can be taken for it: its call gets the stranger's number. The property test counts these as `gap` and never hides them (10 to 16 in 1,000 seeded machines; 0 wrong numbers for a command a look saw).
- **Codex's `exec`**: a command no look saw, together with a stranger's build (a subagent's) that ends in the last half second of the script, can be taken for it: the clear-look check keeps out only what went earlier. A call may also be written late while an earlier call that has said nothing yet (no result) is still open: it waits for that call, so its row can come late, never wrong.
- **Codex's `exec` is not proven live**: its rule is tested on made-up machines only.
- **ACP ferrets are not measured.**
- The port does **not check who asks**: the caller must apply the ferret-access rule (`mayTouch`) first.
- Ticks and pages are read as 100 per second and 4 KiB (Linux's own standard values).
- A remote MCP server, GitHub's machines and our build servers are other computers: only the wait is local.
- The thread's reads are synchronous on purpose (the sync-io ledger says why); they are on the worker thread only.
- Rows are written every 10 s, so a call that just ended is not in `rows()` yet.
