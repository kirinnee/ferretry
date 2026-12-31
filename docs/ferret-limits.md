# Ferret limits

Ferrets are kept **below what you can really spend**, in their own slice, so the daemon (`fyd`) is never the
one the kernel asks to reclaim memory. They are **on by default** and need no setup. This page is what is
enforced on Linux and macOS, the defaults (with a worked example), how to change them, and what needs your
confirmation. The code is `packages/protocol/src/lib/limits.ts` (the numbers, once),
`packages/daemon/src/lib/cgroups/` (the launch and the watch) and `packages/fleet`'s `config-files/`
(`limits.yaml` and its loosening rules).

## Why

On a measured box (61 GiB of RAM) the whole user slice had `MemoryHigh=48G`. Ferrets filled it; past it the
kernel makes **every task in the slice** — the daemon's main thread included — do reclaim and sleep. Swap is
a file on the same disk, so a thrashing fleet saturated the disk too, and the daemon stalled for up to 62 s,
97 % of that while the disk was saturated by swap. The fix is to keep ferrets below the user's real budget.

## The budget

The **memory budget** is `min(physical RAM, every finite memory.max and memory.high on the daemon's own
ancestor cgroups, the root group of a container included)`, read once at boot from `/proc/self/cgroup` and `/sys/fs/cgroup`. It is _not_ the RAM: a
fleet sized from 61 GiB would fill a 48 GiB cap and the daemon would stall again. The status says what set
it. Nothing is hard-coded: if the owner raises the user slice's cap, the next daemon start sees it.

The daemon keeps a **fixed 4 GiB reserve** (owner decision) for itself, its helper processes (`fyd tails`, at most 2 GiB; `fyd work`, at most 1 GiB) and the system; never more than half
of a small budget.

## What is enforced

### Linux (cgroup v2 + the user's systemd manager)

Every new ferret launches as `systemd-run --user --scope` inside its own
`<product>_fleet-<escaped-session-id>.slice`, below `<product>_fleet.slice`, with its harness
wrapped as `ionice -c2 -n7 -- <cmd>`. Supervision (the Warden and what it started) is never wrapped, and the
daemon is never launched through the wrapper.

The wrapper runs INSIDE the pane, so the pane must be able to reach the user manager: the daemon gives every
`tmux` client it starts exactly two names from its own environment, `XDG_RUNTIME_DIR` and
`DBUS_SESSION_BUS_ADDRESS` (the same two `systemctl` and `systemd-run` get, and nothing else), and a ferret's
launch copies both into its new session, so a tmux server an older build started without them still works.
The wrapper is also started as `env XDG_RUNTIME_DIR=… DBUS_SESSION_BUS_ADDRESS=… systemd-run …` with the daemon's
own values, the ones its scope proof ran with, for every limited path (a ferret, an agent terminal, an agent job):
nothing the pane or a caller's environment holds can point it at a stale bus, and no other name is widened.
Without them `systemd-run` printed "Failed to connect to bus: No medium found" and every limited pane exited 1
before its harness ran, while the daemon's own scope probe passed.

| Where           | Setting         | Default                          |
| --------------- | --------------- | -------------------------------- |
| the fleet slice | `CPUWeight`     | 50 (daemon: its unit)            |
|                 | `MemoryHigh`    | budget − 4 GiB (slows)           |
|                 | `MemoryMax`     | budget − 2 GiB (kills inside)    |
|                 | `MemorySwapMax` | 10 % of the budget               |
|                 | `TasksMax`      | 16384                            |
| each ferret     | `MemoryHigh`    | 25 % of the budget               |
|                 | `MemoryMax`     | 30 % of the budget               |
|                 | `TasksMax`      | 4096                             |
|                 | `CPUWeight`     | 100 (200 if a person started it) |
| voice           | `MemoryMax`     | 40 % of the budget, 4.5 GiB most |
|                 | `MemorySwapMax` | 0                                |
|                 | `CPUQuota`      | all processors but one, 4 most   |
|                 | `CPUWeight`     | 2000 (among the ferrets)         |
|                 | `TasksMax`      | 512                              |

| Computer | Ferrets and voice, soft / hard | Of that, voice at most | Left at the hard edge |
| -------- | ------------------------------ | ---------------------- | --------------------- |
| 4 GiB    | 2 / 3 GiB                      | 1.6 GiB                | 1 GiB                 |
| 6 GiB    | 3 / 4.5 GiB                    | 2.4 GiB                | 1.5 GiB               |
| 8 GiB    | 4 / 6 GiB                      | 3.2 GiB                | 2 GiB                 |
| 16 GiB   | 12 / 14 GiB                    | 4.5 GiB                | 2 GiB                 |

The ferrets' edges are what they were before voice moved in, on every computer, with voice or without it: only voice has an edge it did not have.

**What one call takes** (measured 2026-12-29 through the real slices on GitHub's 4-processor computers, native hearing, what the group is charged at its
highest): hearing alone 1176 MiB on ARM and 999 on Intel; with speaking and the stop words 1804 and 1700. With the voice lock the program
itself took 2109 to 2270 MiB on Intel and 2451 to 2620 on ARM there, 80 % of voice's edge on 8 GiB; 2178 to 2331 on 32 processors. In a whole call on
6 GiB of ARM, hearing and speaking without the lock, the program's own part was 2315 MiB at its highest, 94 % of voice's edge there: nothing was
ended, and what is asked for before a load (2.4 GB) is that number. **Google's larger
hearing takes more**, because its model stays mapped and is needed at once. On the same two computers, ARM and Intel: with speaking 2635 and 2621 MiB on
8 GiB, 80 % of voice's edge there; with the voice lock and the stop words as well 3560 and 3469, of which the program's own part is 1798 and 1721 and
about 690 is the fast model's file, left in memory by its Install, which the kernel drops when it needs the room. The small one with all of it: 2507 and
2527, its own part 1246 and 1269. The edge is the highest of these, 3560, divided by 0.85 and rounded up to the next half GiB.

On a small computer the voice lock stays out first (up to about 6 GiB, with Google's larger hearing up to 8), then speaking, and hearing last. A computer with 4 GiB hears, and this device reads its replies:
hearing asks for 1.6 GB (Google's larger one 2.3, the small one 1.2), speaking for 0.8. While voice hears there, about 0.5 GiB is left for
ferrets below the soft edge; when they need more, voice is ended, not they.

**An edge is never lowered under use.** When a person lowers `memoryMax` below what the ferrets hold now, the old hard edge stays: writing it would end
ferrets at once. The soft edge is written at once and brings the use down; the next ferret or voice host that starts asks again. When the slice is there and
does not say what it holds, the edge waits as well: in doubt no ferret is ended.

### Voice

The voice host ([voice/host.md](voice/host.md)) starts in `<product>_fleet-voice.slice`, **inside** the ferrets' slice. So ferrets and voice
together never take more than the ferrets may, and the order is: Ferretry itself, then voice, then the ferrets. (It was planned above the
daemon once, `docs/design/voice-modes.md` D3 b; changed on 2026-12-28.)

- Past its hard edge the kernel ends the voice host alone. The next use starts it again.
- Terminals makes the slice ready before EACH start (`PlacementApi.voice`), and the kernel starts the child in it (`SpawnOptions.slice`, the
  manifest's `permissions.slices`). The voice plugin never runs `systemd-run` itself.
- **Where there is no fence** (a Mac, a container without a user manager, `enabled: false`) voice starts as any child, and the daemon log
  says why. It is still ended first when memory runs out ([Who is ended first](#who-is-ended-first)), but it has no hard edge there.
- With `enabled: true` written by the owner on a computer that cannot keep limits, voice does not start and says that sentence, as a ferret does.

**Before each model is loaded** the daemon asks how much room voice has (`PlacementApi.voiceRoom`): the smaller of what is left below voice's own
edge and below the ferrets' **soft** edge, never the computer's free memory. Old files and file names the kernel can drop count as free, files
that running programs have mapped do not. A voice program that is still ending is waited for first, and one that is only kept by a
download after an Install proved itself in it (10 s at most): what it holds is about to be free, and nothing new is
opened in it meanwhile, not even a sound codec. When a longer download keeps it and
nothing fits beside it, the call says so: "Voice is still downloading. Try again when the download is done." Without a
fence it is voice's own cap, and on Linux what the computer (or the container around the daemon) still has. A model that does not fit is
not started, and the call ends with one sentence: "Voice needs 1.6 GB, 0.6 GB is free. Nothing was started." and what
a person can do about it (only a few minutes' wait, when what voice itself still holds from before is all that is missing): stop a ferret, change from Google's larger listening to the fast one (or to the small Google where a Google model was picked), or dictate on the device itself. An Install that was on its way when voice made room for the ferrets says that, and
Install goes on from there. When only the reply voice does not fit, this device's own voice reads
the whole call and one sentence says why; when it stops fitting in the middle, the call goes on as text. The
device's own voice never takes over in the middle ([One voice, always](voice/reply-voice.md)); `reply-out.ts` is the one place that says why
there is no speaking (`reply_voice_no_room`, and `replyWhy: no_memory` on the stream: a call that begins so is read by this device from its first word). No ferret is ever stopped for voice.

**What a loaded model does not hold yet is taken all the same.** A model that has only just loaded holds little and grows with the first sentence it
works on, so the models that stand count with what they were let in for, or with what voice holds when that is more. (On 6 GiB speaking was let in
beside Google's larger hearing in the second it had loaded, and voice then stood at its edge: seen on 2026-12-29.) So there the larger one hears, and
this device reads the replies.

**An Install's own test may wait.** When both installs run at once on a small computer, one test finds no room beside the other. It waits a minute at
most, as long as another part of voice holds memory, Settings says so, and Cancel ends the wait. A call never waits: it is refused with its sentence.

**A download is asked for too.** It loads no model, but it is saved by the voice program, which takes memory like any start of it. After voice ran out of
memory twice within ten minutes, or while the ferrets stand at their edge, no further file is fetched: Install says why, and goes on from there.

**While a model is loaded** the daemon looks once a second. It ends voice in order when two looks in a row say that ferrets and voice stand at
97 % of their soft edge, or, without a fence, that voice holds more than its cap: every open call is told "Voice stopped so that your ferrets can
go on." and how to start it again; over its own cap it is told that voice needed more memory than it may use. When memory runs out faster than that, the kernel ends voice alone, and the call says
"Voice ran out of memory and was ended." Either way the page does not open the call again by itself (close code 4413). **The rule is the daemon's, not
the page's:** after two endings within ten minutes nothing is loaded until somebody presses voice, and a page that opens the same call again
is no press.

- **GAP:** on a Mac the computer's free memory is not read, so there only the cap holds voice back.
- **GAP:** what each model needs is a measured number in the code (`voice/daemon/lib/room/room-keeper.ts`), not learned on this computer.

**No CPU quota by default** — a hard quota idles cores the machine has. A weight only matters when the
machine is busy, which is exactly when it should. An operator can still set one (`cpuPercent`).

Swap is limited because swap thrash is what saturates the disk: past the swap limit the fleet is throttled
and then the kernel stops a process _inside the fleet_, never the daemon. One ferret has no swap limit of its own:
its memory limit counts memory only, and what it has in swap comes on top.

**Disk priority (`ionice`) only works if the disk's IO scheduler honours it.** BFQ honours it fully,
mq-deadline by class only, and on `none` (most NVMe) or kyber it does **nothing**. The status reads
`/sys/block/<disk>/queue/scheduler` for the disk under the state home and says which applies. It uses the
best-effort class at the lowest level (`-c2 -n7`), not idle: idle can starve a ferret outright under BFQ.

If the user's systemd manager does not answer (a system service, a container, a plain `su`) or the host is not
cgroup v2, ferrets launch without a limit (their place in the end order stays, below) and the computer's first page, Settings › Ferret limits and
`fy daemon status` say **`Ferrets have no memory limit on this computer`**, the last two with why and what to do. A launch
that fails re-checks (at most every 30 s). If you wrote `enabled: true` yourself, a ferret that cannot be limited
**fails to start** instead — you asked for a guarantee.

Only **new** launches get the slice. A running ferret is never moved; relaunch it (Restart) to bring it under.
Ferrets and terminals started before this update keep their earlier layout and allowances until relaunch.
Legacy scopes outside the new fleet slice are not covered by its ceiling or watcher.

**A scope is proven before a ferret is put in it.** The launch first starts the exact scope (same slice, same
properties) around `true`. If the user's manager went away since boot, or refuses a property, the ferret starts
unconfined with a loud warning in the daemon log, the status says why and the host is probed again (at most every
30 s) — it never becomes a pane that dies before the harness ran. Only a manager that dies in the milliseconds
between that proof and the real start can still catch one launch; the next launch's proof then reports it.

**An ACP agent runs in the ferret's slice too.** The ACP runner (dsh, OpenCode and the Ferretry harness are ACP agents) starts its
one child per ferret through Terminals' **Placement** port (`PlacementPort`, `packages/plugins/terminals/contract/port.ts`), which answers with
the same wrapper a tmux pane gets: `systemd-run --user --scope` in the ferret's own `<product>_fleet-<escaped-session-id>.slice` behind `ionice`
on Linux, `taskpolicy -c utility nice -n 10` on macOS, and the command unchanged when limits are off, the ferret is exempt or the host cannot
enforce them. The wrapper execs in place, so the runner's pid, process group and child ledger are the agent's own; the agent's
`/proc/<pid>/cgroup` names the ferret slice. An owner's `enabled: true` that the host cannot honour refuses the start (nothing is spawned).

**A terminal an agent opens shares the opener's allowance.** The harness and every terminal opened by that
session credential run in separate scopes below the **same per-ferret slice**. Memory and task caps and any
CPU quota apply to their combined usage, so opening six terminals still gives one allowance. The session id
is escaped for systemd unit names (a literal dash is `\x2d`), keeping each ferret slice directly below the fleet.
Who opened it comes from the credential and the tool route, never a field the agent supplies. Cross-session
terminal creation is supported: a terminal in another session still uses its **opener's** limits and priority.
The Warden exemption follows the opener, never the target session. A terminal the owner opens from the app or
on the host stays outside: it is the person's shell.

**The agents' shared Chrome is NOT fenced yet (declared gap).** Its launch is written (`browserCommand`: one allowance from
`perFerret` in `<product>_fleet-browser.slice`, below the fleet's ceiling), but nothing hands it to the browser plugin, so Chrome and its
worker run in the daemon's own group without a cap. What does hold: when memory runs out they are ended before the daemon, and
their end does not stop it (next section).

**A daemon stop stops no pane.** tmux puts each pane it spawns in a `tmux-spawn-*.scope` that is
`PartOf=` the unit the tmux server runs in, and the daemon's server is born inside the daemon's own unit. So
`KillMode=process` alone did not keep panes alive: stopping `fyd.service` propagated to every pane scope, and
any ferret still in one (no ferret scope because the manager timed out, the Warden, limits off) got SIGTERM and
SIGHUP. So the daemon puts the server in a scope of its own BEFORE the first pane exists: any command that can start
the server (`new-session`, `start-server`) first starts it empty (`exit-empty off`) and asks the user manager to move it
into `<product>-tmux-<nonce>.scope` in its own slice, then waits until the move has happened, and only then runs. Every pane
is therefore `PartOf=` that scope, which lives as long as the server, and a daemon stop or restart stops none of them. The
daemon names the manager's bus itself (`busctl --address=…`, from its own `DBUS_SESSION_BUS_ADDRESS` or
`XDG_RUNTIME_DIR`), because a child of the daemon is given neither variable, and Terminals' manifest declares `busctl` for
exactly these calls (`StartTransientUnit` with `PIDs=`, and `AttachProcessesToUnit`). The limits tick still looks every 30 s as a backstop, and a
server it cannot move is said in the daemon log and in the doctor (`tmux-scope`) with the reason, because then a daemon stop
WOULD stop its panes. A failed move is believed for 60 s (two ticks): a wedged user manager costs one wait a minute, not the
10 s `busctl` timeout on every pane, job and ferret open, and the pane still starts meanwhile. The guard is in place from the
first instant of boot (a command that starts the server before the host's facts are read waits for them). Where the daemon has
no bus (a container: neither variable), nothing is started or moved and the doctor row says so instead of warning. Declared gaps: the server now outlives its last pane (an idle empty server is the price of never
having a pane born before the move), and a server reborn by a path that does not go through the terminal port is in the
daemon's unit until the next tick.

**A pane tmux took out of its ferret's group is put back, or said.** tmux built with systemd support gives each pane a
`tmux-spawn-*.scope` of its own, and our wrapper (`systemd-run --scope --slice=<the ferret's slice>`) puts the same pane in the
ferret's scope: the later of the two wins. About 1 pane in 100 on a busy computer ended in tmux's scope, outside the ferret's
memory cap, CPU share and own kill, and nothing said so. The wrapper cannot know whether the tmux in use does this, so the START
looks, in the pane's own cgroup file: first it waits while the pane still runs the launch wrapper (`env`, then `systemd-run`, the
same process number) and looks every 250 ms, 60 s at most, because a slow wrapper is not a stray (after 60 s the pane is "not
known" and one line goes to the daemon log); then it looks, and again 1.5 s later. Only a pane that stands in a `tmux-spawn-*.scope`
is ever moved; any other foreign group is left where it is. A pane in tmux's scope is moved with the user manager's own call (`StartTransientUnit` with `PIDs=`, into a NEW scope of the same slice, so the same limits hold), the pane
ALONE, so a child that ended meanwhile cannot make the manager refuse it. The pane's start time is read at the first look and
every later read must match, so a reused number is never moved. Once the pane stands in its new scope the answer is always
"moved": the processes under it that are still in the old group are attached afterwards (`AttachProcessesToUnit`, which systemd
grants only on a scope that says `Delegate=yes`, so the new one does; a refused call is tried once per child) and what cannot follow is
one line in the daemon log and, for as long as it runs, a warning in Ferret limits and `fy daemon status`, never a stray. The pane is looked at again after the call, for up to 10 s because the manager does the move as a job: an accepted call proves
nothing, only the cgroup file does. A stop then reads the
NEW scope. A pane that is still not in its scope is said in the daemon log and as a warning on the `tmux-scope` doctor row, naming
the ferret (a ferret that does not run any more is left out: only a later start clears it); a pane that ended meanwhile is not said; a place that cannot be read is "not known", never "ok". Nothing is killed
or restarted. Where limits are off, or the system is not Linux with cgroup v2, no pane is wrapped and nothing is looked at.
Declared gaps: only a ferret's own pane is looked at (an agent's terminal and a job are not yet), and the look takes place after
the start returns and is made ONCE (tmux asks for a pane's own scope once, so a pane taken out again seconds after the look was made would stay out and nothing would say it), so for about a second and a half a stray pane is outside its group, a ferret that strayed before an update is
seen only at its next start, and a daemon restarted during the look leaves the pane where it is until that ferret's next start.

### macOS (no cgroups)

Ferrets launch as `taskpolicy -c utility nice -n 10 <cmd>`: the QoS is clamped to `utility` (still every core,
but yielding to your own work) and the BSD priority is lowered. Not `-b`: that throttles far below real time
(`docs/design/voice-modes.md` §2.5). `-c utility` is documented in `taskpolicy(8)`; a `-d` disk policy is
**not** used, because the man page documents only `default` and `throttle` as symbolic values. If `taskpolicy`
refuses the clamp the launch falls back to `nice -n 10` alone, and to nothing if neither runs. The wrapper is
proven around `true` before each launch; one that stops working starts the ferret unwrapped with a warning.
macOS is best effort: `enabled: true` cannot demand a guarantee a Mac cannot give, so it never fails a launch there.

> **macOS: lower CPU and disk priority only; memory is watched, not capped.**

Every 30 s the daemon sums each ferret's process-tree memory and **reports** one over its per-ferret share. It
does not stop it.

## What you see

`fy daemon status` has a **Limits** block, the app's Settings › Ferret limits tab (read-only; a Terminals tab, found in the command bar by "memory", "slow", "limits.yaml"…) shows the same
lines, and a ferret's Info › Overview says when _it_ was slowed or stopped. For the box above:

```text
ferrets: memory 44 GiB soft / 46 GiB hard of a 48 GiB user budget · CPU weight 50 (daemon 100; among the ferrets voice 2000) · disk priority: no effect on this disk (scheduler none)
each ferret: memory 12 GiB soft / 14.4 GiB hard · up to 4096 processes
swap: up to 4.8 GiB, shared by all ferrets; it comes on top of their memory limits
3 ferrets slowed for memory now: gertrude, …
killed for memory: gertrude 23:04 (bun test, 9.1 GiB)
```

**The numbers are what the kernel holds**, read back from the cgroup files on the same 30 s look — not what
`limits.yaml` asks for. Before any ferret has launched there is nothing to read, and the status says
**"configured, not yet applied"**. An unreadable control file shows **"unknown"**, never the requested
value. CPU weights and quotas are also read back; the API keeps configured defaults for new launches separate
from applied running limits. Task counts are compared exactly; only memory byte caps allow page rounding.
After you tighten a cap, fleet and per-ferret slices keep their earlier values until the next launch using
that slice: the status keeps showing the held
numbers and adds one line saying what the file now asks for and how many running ferrets keep earlier limits.

When the ferrets _together_ go past the fleet's soft limit while each stays under its own, the kernel counts it
on the fleet slice's own `memory.events.local`. The hierarchical `memory.events` also includes child events,
so a single ferret crossing its own soft limit never implies that all ferrets are slowed. Where the local file
cannot be read, only high events not explained by the observed children count as shared pressure.
The status then says **"all ferrets are slowed for memory now"**, and each ferret running
at that moment gets one journal note marked shared — it is not pinned on one ferret the evidence does not name.

A slowed ferret (`high` rose) and a killed one (`oom_kill` rose) each get a note in their own journal
(`session.memory_throttled`, `session.memory_killed`). If the **agent itself** was killed that way its end
reason says "killed for memory" instead of "ended by signal 9". The watcher reads two small files per ferret
every 30 s and never on a request.

### Who is told what

`GET /v1/cgroups/config` (which `fy daemon status` and the app read) is **built for one caller**. A person sees every row.
A **ferret** gets the machine's settings and only the live rows of itself and its helpers (the `mayTouch` rule every
per-ferret read uses): the data is cut first, then the sentences and counts are built from what is left, so "3 ferrets
slowed" counts only its own. A kill with no known owner, and a launch failure that is not its own, are left out; a call whose
ferret cannot be established, or whose lineage check fails, sees no rows. "All ferrets are slowed" (the shared fleet limit)
stays, because it is about the caller too. What a killed ferret was running is its program's own name plus a second word
**only** from a short list (`test`, `run`, `build`, `install`, `typecheck`…); any other argument is dropped everywhere
(view, journal note, end reason), so a secret typed as an argument never appears.

### Leftover slices

A ferret's slice (`<product>_fleet-<id>.slice`) and its drop-ins under `/run/user/<uid>/systemd/user.control` are not removed
by systemd when the ferret ends (an empty slice stays active). Two things keep that cheap and bounded:

- **The look opens only running ferrets' slices** (plus the groups the previous look saw, so a ferret killed whole is still
  blamed and noted), never the whole folder.
- **An ended ferret's slice is removed**, five per tick: `systemctl --user stop` (only when the group has no child and
  `cgroup.events` says `populated 0`, read just before) and then `revert` (removes the drop-ins), both with `--no-reload` (a reload of the user manager takes minutes on a loaded machine and answers nothing meanwhile). A slice is touched only if its
  name maps to a ferret **this** daemon knows and knows to be ended — an older daemon's, or a stranger's, never — and never the
  fleet's or the browser's. The ferret's launch lock is shared with the launch planner, and a launch in the last ten minutes
  blocks removal (the real scope starts just after the plan). A refusal is retried after 5 minutes, doubling to an hour.

## Who is ended first

Limits keep ferrets below what you can spend. This is the second net, for when memory runs out all the same: something outside the
limits grew, limits are off, or the computer cannot enforce them. Linux then ends one process, the one with the highest score: its
share of the memory in thousandths, plus its number in `/proc/<pid>/oom_score_adj`. Under systemd's user manager everything begins
at 200, the daemon and the ferrets alike, so the biggest was ended, and that is often the daemon. The numbers now (`END_ORDER` in
`packages/std/src/end-order.ts`):

| Who                                                        | Number      | Set by                                                                         |
| ---------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------ |
| speech (the voice host)                                    | 1000        | itself, at its start; the next use starts it again                             |
| a ferret, its terminals and jobs, the daemon's children    | 800         | `choom -n 800` in front of the command; the daemon for a child it starts       |
| a terminal or job a person opened                          | 500         | `choom -n 500` in front of the shell                                           |
| the daemon's helpers (`fyd tails`, `fyd work`)             | 300         | the daemon, when it starts them                                                |
| the daemon, and the terminal server that holds the ferrets | 100 or less | the daemon lowers itself at its start (never up: by hand from a shell it is 0) |

- **It needs no sudo, no systemd and no cgroups**, so it also holds in a container, for `fyd` started by hand, and with
  `enabled: false` (it is not a limit). A number that cannot be set changes nothing and fails nothing.
- **Everything a process starts inherits its number.** The Warden keeps the daemon's.
- **Ferrets that ran before an update** get it from the new daemon at its first look, half a minute after it starts, with everything
  under their pane. Terminals, jobs, Chrome and ferrets without a pane (the ACP runner) that ran already get it at their next start.
- **A container with a number of its own** (`--oom-score-adj`) allows nothing below it. Each number is proven before it is used, so a shell
  that may not have 500 starts without one.
- **A `fyd` that a ferret starts for a test** lowers itself too and then stands beside the real one. That is only for people who build Ferretry.
- **It is an order, not a lock.** A program of the same user may lower its own number again (down to 100 under systemd). Chrome does it
  for its page processes: they stand at 300, still before the daemon.
- **One program's end no longer ends the ferret.** Its scope says `OOMPolicy=continue` too, so a test that runs out of memory ends with 137 and
  the agent goes on and reads it. A scope takes that word from systemd 253 on; an older one refuses it, so it is proven first and left out.
- **Nor does it end all ferrets.** The scope of the terminal server says the same: a program a ferret started in its first instant can stay
  in that scope, and systemd stopped the server, and every ferret with it, when such a program was ended. A server that ran before an
  update keeps its old scope until the computer is started again: it lives on without ferrets, so stopping them all does not help.
- **With limits off, a ferret's pane has only tmux's own scope**, which keeps systemd's rule: a test that is ended there can end that one ferret.
- **A helper's end no longer stops the daemon.** systemd's own rule for a unit is `OOMPolicy=stop`: when one process of it is ended for
  lack of memory, the whole unit is stopped. Speech and Chrome are such processes, so the unit says `OOMPolicy=continue`. A daemon that is
  itself ended is started again by `Restart=always`.
- **Ubuntu's desktop also runs `systemd-oomd`**, which ends whole groups under memory pressure and does not look at these numbers. The unit
  says `ManagedOOMPreference=avoid`, which it honours for memory pressure. For a full swap it honours that only from root's units: declared gap.
- **`fyd.service` is written anew at every `fy daemon install`, start and update**, as before. Your own lines belong in a drop-in
  (`systemctl --user edit fyd`): that is never touched, and it wins.
- **Not there:** macOS has no such number; a Linux without `choom` (util-linux) starts ferrets as before.

## When the disk is nearly full

New ferrets that nobody pressed for (a helper, a loop, the board) wait while **both** are true of the disk Ferretry's state lives on: under
**5 %** of it is free, and under **20 GB**. They go on when 6 % **or** 24 GB are free again. So a big disk is judged by the room it has (5 % of
1.9 TB would be 95 GB), a small one by its share. A ferret you start yourself always starts, and one that runs is left alone.

| disk   | they wait under | they go on at |
| ------ | --------------- | ------------- |
| 100 GB | 5 GB            | 6 GB          |
| 400 GB | 20 GB           | 24 GB         |
| 1.9 TB | 20 GB           | 24 GB         |

The refusal, the notice and Usage's System page say what is free and what they wait for ("19 GB free, new ferrets wait for 24 GB"). A disk that
cannot be read holds nothing. The rule is `packages/core/kernel/host/lib/disk-start-hold.ts`.

## Worked example

A box with **61 GiB RAM, 32 cores, and `MemoryHigh=48G` on `user-1000.slice`** (an earlier state of the box
this was measured on):

| Quantity                 | Value                                 |
| ------------------------ | ------------------------------------- |
| memory budget            | min(61, 48) = **48 GiB**              |
| reserve                  | **4 GiB**                             |
| fleet `MemoryHigh`       | 48 − 4 = **44 GiB**                   |
| fleet `MemoryMax`        | 48 − 2 = **46 GiB**                   |
| fleet `MemorySwapMax`    | 10 % × 48 = **4.8 GiB**               |
| fleet `CPUWeight`        | **50**                                |
| each ferret `MemoryHigh` | 25 % × 48 = **12 GiB**                |
| each ferret `MemoryMax`  | 30 % × 48 = **14.4 GiB**              |
| each ferret `CPUWeight`  | **100** (**200** for your own ferret) |

This is asserted by `packages/protocol/tests/unit/limits.test.ts` and
`packages/daemon/tests/unit/cgroups/ceiling-and-units.test.ts`. After the owner lifted that slice to
`MemoryHigh=57G`, the budget is 57 GiB and the fleet gets 53 GiB / 55 GiB — with no change here, because the
cap is read, not remembered.

## Changing them: `limits.yaml`

`<FY_HOME>/config/limits.yaml`, like every setting (`fy config path`, `fy config guide`, `fy config schema
limits`, `fy config check`). Every field is optional; **absent means computed**.

```yaml
enabled: true # absent = on. `false` switches limits off.
ionice: true # absent = on.
fleet:
  cpuWeight: 50
  memoryHigh: 40G # bytes, a size (512M, 40G, 1.5GiB), a percent of the budget (80%), or infinity
  memoryMax: 90%
  swapMax: 2G
  tasksMax: 16384
  cpuPercent: 50 # optional hard quota: a share of the WHOLE machine
perFerret:
  cpuWeight: 100
  interactiveCpuWeight: 200
  memoryHigh: 10G
  memoryMax: 12G
  tasksMax: 4096
  cpuPercent: 25
```

A new launch reads the file in effect; no restart.

### What needs your confirmation

A **loosening** is held until the owner confirms it (`fy config confirm limits.yaml`, or in the app), and the
tighter version stays in effect meanwhile — the same rule as every other file, so an agent with file access
cannot give itself the machine:

- raising any cap or weight above what it resolved to before (judged by the bytes it means on this machine —
  `memoryMax: 30G` against a computed 46 GiB is a tightening and applies at the next start, or as soon as the ferrets hold less than it);
- taking a cap away (back to the default can't be proved tighter, so it is held);
- switching limits off (`enabled: false`) or `ionice: false`.

Tightening, and anything new that is no looser, applies at once. Where the budget is unknown (`fy config check`
on another host) only an edit provably not looser passes: write caps as a percent of the budget to tighten
without a confirmation. A soft limit written above its hard limit is used as the hard limit, and the status says so.

### The retired `cgroups/config.json`

Limits used to be off by default, configured from a JSON document the app wrote. On the first start with this
version the document is moved to `limits.yaml` and kept as `cgroups/config.json.migrated`: `enabled` is carried
either way (`true` stays the explicit kind that fails a launch), a percentage you changed becomes the matching
cap as a percent of the budget, and the old defaults are not carried (they are computed now). A document that
doesn't validate is left alone and said so. The settings panel no longer edits anything.

## The daemon outranks the ferrets

CPU weights compare **siblings**. Under the user's manager the siblings are `app.slice` (the daemon, 100) and the
fleet slice (50), so when the machine is busy the daemon gets twice a busy fleet's share. Inside the fleet's share voice (2000) stands
before the ferrets (100, or 200 for one a person started), up to its own processor cap. The daemon's own unit adds `CPUWeight=200`,
which only orders it against the other services inside `app.slice`.

**`fy daemon status` and the app's Limits panel print what the kernel holds, not these defaults.** The daemon's
weight is read from its own cgroup's `cpu.weight` and the voice worker's from `<product>_fleet-voice.slice`, counted only
while a worker scope is alive in it (otherwise "not running; gets 2000 when it starts"). A file that cannot be read
is "unknown", and macOS prints neither. So `systemctl --user set-property` or an edited unit shows up as what it is.

The slice names carry **no dash** on purpose: systemd reads a dash in a slice name as hierarchy
(`systemd.slice(5)`), so `<product>-fleet.slice` would have sat inside a `<product>.slice` — a second root-level
sibling of `app.slice` at the default weight 100 — and, as its only busy child, taken that whole weight. The fleet
would then have competed with the daemon at parity instead of at half. `<product>_fleet.slice` is a direct child of
the user manager, so 50 against 100 against 200 is what is actually weighed.

`fyd.service` is rendered with `CPUWeight=200` and `MemoryLow=4G`. **`MemoryLow` protects the daemon only if
every ancestor also has a `MemoryLow=`**, and a stock `user@.service` does not.

### When a cap above the daemon is below the machine's RAM — one optional owner step

If something above the daemon holds the user below the machine's RAM, the status says so and gives the exact
commands, generated from this machine's facts. For the 48 GiB example:

```text
your user slice caps memory at 48 GiB (set in /etc/systemd/system/user-1000.slice.d/50-devbox-memory.conf); ferrets get 44 GiB. To give them RAM - 4 GiB, an owner runs:
  sudo mkdir -p /etc/systemd/system/user-1000.slice.d
  printf '[Slice]\nMemoryHigh=61G\nMemoryMax=infinity\n' | sudo tee /etc/systemd/system/user-1000.slice.d/60-ferretry-memory.conf
  sudo systemctl daemon-reload
  sudo systemctl set-property user-1000.slice MemoryHigh=61G MemoryMax=infinity
  sudo systemctl set-property user@1000.service MemoryLow=4G
```

**Ferretry never runs these, and nothing at runtime needs `sudo`.** It is an optional, one-time step for the
owner; without it the ferrets simply get the budget minus 4 GiB. On a box with no such cap there is no step.
(The measured box has had it applied by hand and needs none.)

## When the machine is full: the start line

A ferret that **another ferret** asks for (`fy new`, a pack) while the machine is holding starts is not refused any
more. It is **put in line**. There is **one line for the whole computer**; the daemon decides when from what it measures
(nobody passes an amount of load), and the lead only waits, cancels, or hears when it starts. The machine holds starts
when its memory, disk or Ferretry's own memory is too high, the load average is high, **or the whole machine is stalled**
(Linux pressure-stall files, so another project's builds that no lead here can see count too):

| Stall (last 10 s, share of time some task waited) | Holds at | Opens again at or below |
| ------------------------------------------------- | -------- | ----------------------- |
| CPU (`/proc/pressure/cpu`, `some`)                | 50 %     | 25 %                    |
| Memory (`/proc/pressure/memory`, `some`)          | 10 %     | 2 %                     |
| IO (`/proc/pressure/io`, `full`)                  | 25 %     | 10 %                    |

Two lines each, so a reading that hovers does not flap (the numbers are the design's, §3.1). Where a file is missing
(macOS, a kernel without PSI, a container that hides it) that signal is **off**, never read as zero. A stall hold reads
as "waiting for the machine to be less busy". The file is read off the main thread every 5 seconds, never in the start.

A ferret in line:

- it gets its real id and callsign at once, and `fy new` answers at once with
  `nova waits for memory, 2 ahead of it. It starts by itself, and you are told when it does.` (the last half only when the
  ferret has a lead, which is who the line tells), then how to wait for it or cancel it;
- the line is **first come, first served**; every 5 seconds the daemon looks at the load guard and, when it is no
  longer holding starts, starts the **oldest** one (one per look, so the guard has re-read the machine before the next);
- when it starts, the ferret that asked gets **one message**: `nova started after waiting 6 min for memory.`;
- `fy stop <id>` cancels it before anything launches;
- when its lead ends, the next lead above that is alive has it: it keeps its place, starts as that one's helper, and that one hears
  when it does. With no lead left above, it is cancelled (it would report to nobody);
- it is visible as the words **waits for memory, 2 ahead of it, starts by itself** in `fy new`, `fy ps`, `fy status <id>`, the
  app's ferret list and `fy daemon status` (`start line  3 waiting …`);
- while disk or memory is what is full, the owner's one notice about it says how many ferrets wait, and for memory which ferret
  uses the most. The notice changes in place and goes away by itself;
- when there is room and still none of the line starts for 10 minutes, the line itself is broken: the Warden puts one notice on the
  owner's list, which goes away by itself once one starts. Time in which the computer was full or slept does not count;
- it survives a daemon restart (its request is a `start-queue.json` beside its record, `0600`; the line is rebuilt
  from those files and a restart releases nothing by itself);
- the Warden does not treat it as a stalled start, and it counts as a helper of its lead against the lead's limit.

**Owner first:** a person's own start never waits (it was never held), so it always goes ahead of the line. A recovery
and the Warden's, the board's and loops' starts are **never** put in line either: they keep today's behaviour. At most 200 starts wait; the 201st is refused as before. The per-lead limit (`limit_reached`) and
`depth_exceeded` are still refusals. The plan this was cut from, and what v1 left out, is
[design/ferret-capacity.md](design/ferret-capacity.md).

## pkill and killall

A ferret that cleans up with `pkill -f nothing` used to end other ferrets' processes: the real `pkill` judges the whole
computer. Every ferret now finds Ferretry's own `pkill` and `killall` first, with the gaps below. They ask the real `pgrep` which processes match,
look at **each match's own cgroup**, and send the signal only to those in **this ferret's own slice**
(`ferretry_fleet-<escaped id>.slice`, compared as one whole path step, so ferret `a1` is not `a10`). Who the ferret is comes from
the script's own cgroup, never from an environment variable. What it leaves, it says:

> Sent TERM to 2 of yours. Left 19 that are not yours: 17 belong to other ferrets, 2 are not a ferret's. If one of them really
> has to end, name its number to the person and ask.

"Sent" is not "ended": a signal can be ignored, and the real `pkill` does not wait either. The exit code is 0 only when a signal
went out, none failed and nothing was left; with no match it is silent and 1, like the real one (`killall` says
`<name>: no process found`, silent with `-q`).

**How they come first.** Three small `sh` files (`pkill`, `killall`, and `fy`: see below; and where a real direnv is installed a fourth, `direnv`: [project-tools.md](project-tools.md)) in one folder inside the state home (`state/agent-homes/own-kill`, never on the daemon's
own `PATH`), written by Ferrets at boot (so a daemon restarted from inside a ferret has a fresh number in them) and at a launch when
their text changed or a file is gone, and put first on every pane's `PATH` by a launch part. For
Claude a `SessionStart` hook also appends two shell functions (`function pkill { …; }`, written that way because an alias of
the person's breaks the other form) to the environment file Claude names (`CLAUDE_ENV_FILE`), and two small functions.
`_fy_own_front` puts our folder first on `PATH` when it is not first and remembers what `PATH` was and what it made of it: called
once, and under zsh added LAST to `chpwd_functions`, so it runs again at every `cd` inside a command. `_fy_own_back` is added
FIRST: when `PATH` is still exactly what `_fy_own_front` made, it gives the old one back, so the person's functions (a direnv helper)
look at the `PATH` they would see without us; a `PATH` anyone changed since is never touched. Both stand back when the `cd` comes from
inside another `chpwd` function (a name on `funcstack` is in `chpwd_functions`: the helper runs `cd` in a subshell to ask direnv, and
would otherwise cache our `PATH`); a ferret's own `cd`, also in `( cd )`, `$( cd )`, a function of its own or an `eval`, is acted on.
That sign needs zsh's `zsh/parameter` module, tried silently. A zsh that is installed where it was built for loads it (a system zsh, a Nix one);
where it cannot load (a zsh that was unpacked and not installed, so its module folder is not where it looks) they act as if they had no sign, and one ordinary
`cd` row, `cd B && cd A && cd B` in one command, then costs more direnv reloads (24 against 12 measured): only slower, nothing breaks and
the other rows are equal. A helper that is the function `chpwd` itself, not an entry in `chpwd_functions`, runs before
ours and may reload more often. Each is there once however often the
file is read. A function is not inherited by a new shell, so without this a
`bash -c`, a script or a `bun`/`make` task would find a person's own `procps` first (a Nix wrapper's, or a project's through direnv).
The order is a fact about Claude, not something we arrange: it writes one file per start hook and reads them in order, the person's
own settings hooks before the ones of `--settings` (measured 20 of 20 starts with Claude 2.1.353, also with a slow hook of the
person's and on resume), so at the start ours runs after a person's direnv helper, and at a `cd` our `_fy_own_back` runs before the helper and
`_fy_own_front` after it: the helper reloads exactly as often as without us (counted, not timed: 20 commands in the start project,
20 `cd B && …`, 20 alternating, `cd B && cd A && cd B` in one command, and leaving a project for a folder with no `.envrc` and
back, from outside and in one command — equal with and without us, 0 where it is 0 without us). A helper that adds itself to
`chpwd_functions` after this file was read comes after `_fy_own_front`, sees our `PATH` and may reload more often: that is not
cured. If ours ever came first, only a `cd` into another direnv project falls back to what it was before; nothing breaks. `PATH` afterwards is our folder and exactly what
was there, in the same order, none lost and none twice; a folder that is gone leaves it as it is; the function and its variable
carry our `_fy_` prefix. Only our own folder and that one per-session file are written; the person's `.zshrc`, `.bashrc`,
`.profile`, `.envrc`, `~/.claude` and `~/.codex` are never touched.

**Terminals and jobs a ferret opens.** The same files come first on the `PATH` of a terminal or job an **agent** opens (a
limited job), through the one member `ownKillFolder` of Ferrets' port: Ferrets owns the files and names the folder, Terminals
keeps no copy. The `PATH` is composed as a pane's is: ours, then the `PATH` of `terminals.yaml` if it sets one, else the daemon's.
A person's own terminal is never touched. If Ferrets cannot make sure of the files the terminal still opens, with one log
line. Terminals already open keep what they have.

**Behind a start file that rebuilds `PATH`.** A terminal or job an agent opens is a login shell, and a profile that builds `PATH`
from nothing (Debian's `/etc/profile` does) would put the real tools first again. So these also carry the two functions bash reads
from its environment, `BASH_FUNC_pkill%%` and `BASH_FUNC_killall%%`: a function is found before any `PATH`, so a `bash -c`, a script
or a nested bash below the login shell still takes ours (a bash script, not a `#!/bin/sh` one). One function in Ferrets writes the text (a folder with a space or a quote
is quoted), and the open never fails because of it. A terminal gets them through `tmux new-session -e`; a job's wrapper runs under
`/bin/sh`, which can be `dash` and drops such names from its environment, so the job gets them as two words and its login shell is
started through `env`. Nothing of this is set for a person's own terminal or job, in the daemon's
own environment, or in a ferret's own pane (its start passes through a `/bin/sh` that would drop them).

**Never sent a signal, although own:** the script, its helpers and the shells above it (neither counted nor said); the harness,
found from its **group**: the oldest process of each harness scope of the ferret's own slice whose parent is the `tmux: server`
(the pane's process is started by tmux; a leftover of an older scope after Restart CLI was handed to systemd and is not a harness,
so it can be ended). From the harness's process down the chain, the first process that is not a shell is the harness proper
(a wrapper script that does not `exec` is a shell): it and everything it runs for itself that is not a shell (MCP servers, the
Codex app-server, `fy mcp serve`) are spared, and only the shell directly below it is a tool command that may end. Every
`tmux: server`; this home's daemon (by number and start time) and what it started that stands in the voice slice, or without limits in its own cgroup (the voice host).
These are said once as "Left 1 that keeps this ferret running." When the harness is above the script and a signal went out, it is
not said (a common word on its command line would report it every time); when nothing went out, it is. A harness that is started through a
launcher runs as `node` (or `bun`, `MainThread`) then `codex` or `claude` (npm's Codex launcher, 0.170.0, replaces node with the native binary through `process.execve` where Node has it (22.15 and later): measured on Node 24, the harness is plain `codex`; on an older Node the launcher spawns it and stays as its parent, which is the case this rule is for, tested with stand-ins only): when the first non-shell is one of those three and the next
process's name begins with `codex` or `claude`, that one is the harness. Only below a node-like process is a name matched: a Nix
copy is called `.claude-unwrapp` and is found by its parent, not by its name.

**When no harness can be named, nothing is sent.** If the harness scopes list processes we can see but none has the tmux server as its
parent, and no entry is `0`, the harness itself would count as the ferret's own, so the script says "this ferret's own harness could
not be found, so nothing was sent" and stops. Codex in auto mode (workspace-write) runs commands in its own process namespace:
`cgroup.procs` there lists `0` for what it cannot see (measured: `0 0 0 1 2 3 10 0 39 40 41`, the zeros being Codex itself), so the
harness cannot be hit, a dev server the command started ends, and another ferret's process with the same word is not even visible.
Codex's sandbox needs bubblewrap: without it Codex 0.170.0 refuses every command (exit 101, "bubblewrap is unavailable"), so there is
no run without a namespace in that mode. With sandboxing off (`danger-full-access`, the skip mode) the harness is visible as
`codex` under the tmux server, a tool command is `sh` below a `bash` below it, and the dev server ends.

**Options.** An exact list, everything else (a shortened long option included) is refused by name and nothing is sent: for
`pkill` `-f -x -i -u -U -g -G -P -t -s -r`, their long forms, `--`, one pattern and a signal (`-9`, `-TERM`, `-SIGTERM`,
`--signal`); for `killall` `-q -r -e -I -u -s --` and a signal. `-v`, `--inverse`, `--cgroup`, `--ns`, `-c`, `-l`, `-a`, `-d`,
`-n` and `-o` are refused: they turn the choice round, change what `pgrep` prints, or pick "the newest of all". A `pgrep` line
that is not digits only refuses everything. Signals are the usual names and numbers up to 99.

**With limits off, on a Mac, without Terminals:** there is no slice, so nothing is sent and it says so.

**Plain `kill` (Claude's own shell).** The same hook appends one more function, `function kill`, that stays in the shell (job words such as `%1`
live only there) and asks a small `sh` program of ours, `kill-look` (in a folder of its own, `state/agent-homes/kill-look`, never the `PATH`
one), which of the NUMBERS of the line it must leave alone; then it runs the shell's own `builtin kill` on the rest, words and order
unchanged (when something is left out, what stays always gets the signal named, TERM when none was written, and a `--`, so a later `-9`
can never become the signal). The program only reads and prints. It protects: systemd (found by what the process is, never by its number), every `tmux: server`,
this home's daemon (number and start time) with the voice host, **every process in another ferret's
group** (its shells, servers, tests, harness and Codex: the one group rule `pkill` uses, one text in `group-rule.ts`), the operand `-1`,
and a process group that holds any of these. A ferret's own group and background jobs, a person's own shell and a process in no ferret's
group are free. A process whose group cannot be read is refused only when its environment names another ferret (`FY_SESSION_ID`,
compared and never printed). Only the signal place is read for a skip: a first word `-X`, or `-s X` / `-n X`, then one optional `--`;
signal 0 and `-l` / `-L` there never ask, and neither does a line of job words. Every other word that holds a digit and is no job word goes
to the program, which reads it as bash does (blanks round it, a plus or zeros in front, e.g. `"   1181"` from `$(ps -o ppid= -p …)`) and
answers with the word's place in the line (`R 3`), never its text. One look per line however many numbers (120 numbers,
100 protected, all 100 stay), limited to 3 seconds where `timeout` exists. A mixed line runs for what is free and says, in one line,
whose the others are and the way (`fy stop <id>` for your own child, else your lead or the agenda), and the exit code is 1:

> kill: left 1 alone: 4242 (ferret my0x-abc). A ferret that is your own child: fy stop <its id>; any other: ask your lead or the agenda.

In doubt (the program is missing, fails, is slower, or its answer was read in part) the real kill runs and one line says the look could not
be made. Linux only (it reads `/proc`); a ferret without a slice of its own (the Warden, limits off) is told from other ferrets by the
`FY_SESSION_ID` of its shell, so the rule about other ferrets holds for it too. A process group is read with the real `pgrep -g` where
there is one that knows it, else by a pass over `/proc`.
**Not covered, said so:** a child that calls `kill` itself, `/bin/kill`, `env kill`, `xargs kill`, `sh -c` and scripts, and Codex.

**What it does not stop** (it stops accidents, not intent): `/usr/bin/pkill` by its path, `sudo`, a plain `kill` of any other shell (Claude's own is covered above),
`kill $(pgrep …)`, `systemctl`, `tmux kill-server`, docker. A second command of the same ferret that only _mentions_ a word
(`bash -c` holds the whole command text, so `pkill -f vite` matches another own `bash -c "…vite…"`) is own and is sent the
signal. A program in the ferret's own `tmux new -d` may sit outside the slice and is left, called "not a ferret's". Under
Claude, on a computer where `claude` comes through a Nix wrapper that puts another `procps` first, or in a project whose direnv puts
its own first, a new shell (`bash -c`, a script file, `bun`/`make` tasks, `xargs`, `timeout`) takes OURS, because the hook puts our
folder first on `PATH`; `command pkill` and `env pkill` look on `PATH`, so they take OURS too; only a path (`/usr/bin/pkill`)
takes the one it names. Codex: the pane's `PATH` carries ours only where the launch pins it; elsewhere a person's own shell file that
rebuilds `PATH` wins. For the terminals and jobs a ferret opens (a login shell), the functions above hold with bash behind a profile
that rebuilds `PATH`. **Still open, and said so:** in a terminal or job an agent opens, a program that looks on `PATH`, or starts
`pkill` itself, behind a rebuilt `PATH`, in bash too (`command pkill`, `env pkill`, `xargs`, `timeout`: a function is not seen by
them); zsh as the login shell on Debian (zsh ignores the variable and its start file rebuilds `PATH`); `sh -c` and a script with
`#!/bin/sh` there (dash does not read the variable); under Claude, `bash -l` behind a start file that rebuilds `PATH`, `nix develop
-c` and `direnv exec` (they build a `PATH` of their own below the hook); Codex when a person's start file puts another folder with a
`pkill` first; a person's own function or alias called `pkill` (theirs wins, rightly); a terminal opened before the daemon had the
folder keeps what it has. An agent a person starts by hand with a runtime's command in their own terminal is refused `pkill` and
`killall` there, because the runtime's own settings keep the ban and that agent is not a ferret, so it has no Ferretry `pkill` to use.

**A start never gets a poorer `PATH` because of this.** The part puts our folder first and the daemon's own search path behind it. When the daemon's own search path cannot be read or is empty, the part is left out (no `PATH` is set by it, one log line says so) and the ferret starts exactly as it would without this feature, with the real `pkill`. The terminals and jobs a ferret opens follow the same rule: with no `PATH` to put behind our folder, nothing is put first. The folder holds `pkill`, `killall` and `fy` and nothing else. The third file is named by the identity's client name (`fy`) and is two lines that `exec` the client this daemon belongs to by its absolute path: the one BESIDE the running daemon, the install's link and not the store path behind it, and never one found on a `PATH` (a computer with version 4 beside 5.0 would give the wrong one, and a daemon started inside a ferret has our own folder on its `PATH`). A ferret therefore never runs another client that stands earlier on its `PATH`. It is written at boot and at each launch, so a ferret that lives on follows an update. Where no client lies beside the daemon (one run from source), the two others only are written, with one log line; where a file of ours already stands, it says on standard error that the client is not installed beside the daemon any more and ends 127 (never a dead path, never another client).

**What is ours and what is not, behind another `procps` (a Nix wrapper's, a project's through direnv, or a person's start file).**

| the call                                                             | Claude, zsh or bash tool shell | Codex, when a start file or a helper puts another `pkill` first |
| -------------------------------------------------------------------- | ------------------------------ | --------------------------------------------------------------- |
| `pkill` typed                                                        | ours (function)                | **the real one**                                                |
| `bash -c "pkill …"`, a `#!/bin/bash` or `#!/usr/bin/env bash` script | ours (`PATH`)                  | **the real one**                                                |
| a `#!/bin/sh` script, `sh -c`, a `bun` or `make` task                | ours (`PATH`)                  | **the real one**                                                |
| `cd other-project && …` in the same command                          | ours (zsh follows the `cd`)    | **the real one**                                                |
| the person's own function or alias `pkill`                           | theirs wins, rightly           | theirs                                                          |

Still the real one, not a Claude tool shell: `bash -l` behind a start file that rebuilds `PATH`, `nix develop -c`, `direnv exec`.
Codex stays open: it has no session file to write to, and its login shell reads the person's start files after ours.

**Doctor.** The `own-kill` row of Ferrets' doctor runs nothing and reads no start file. It says ok, with the same sentence as
the doctor shows (ours first under Claude, also behind a Nix wrapper or direnv; where a start file or a program builds `PATH` from
nothing the real ones can come first again); warns, with the reason and what to do, when the folder is not a plain folder only the person can change or a
file cannot be written; and is not applicable when ferret limits are off, or on a computer that is not Linux ("only on Linux:
a ferret has no group of its own here, so they send nothing").

**Measured, and not.** Run on test servers with real systemd scopes named as Ferretry names them, a stand-in `tmux: server` as the
harness's parent (a real ferret's was read: parent `tmux: server`, harness `.claude-unwrapp` under Nix, `claude` from npm), a real
tmux in a `t` scope as the agent terminal, an MCP server of the harness, and a second ferret in its own slice: Claude Code 2.1.327
and 2.1.353 under bash and under zsh, five rows each (a dev server started with `&` ends; the harness and its MCP server live; the
other ferret lives; a program in the agent terminal ends when asked from Claude's Bash; the harness lives when asked from the
terminal): all pass. Codex 0.170.0 in auto mode, with the sandbox off, and installed with npm. With the real `procps` first on `PATH` (a Nix wrapper's doing) and the
product hook on, our function still wins in bash and zsh for `pkill` typed in Claude's Bash; a new shell (`bash -c "pkill
…"`) took the real one before `_fy_own_front` and takes ours with it, measured in the five ways of the table below. The
harness's parent was a stand-in called `tmux: server`; the real parent was only read on a live ferret. Not measured: a
nixpkgs-built Claude, `nix develop` shells, a subagent or ACP agent, the Codex TUI, a Debian image.

## Declared gaps

- **A Stop with limits off finds a program only below the ferret.** With limits on, everything a ferret started stands in its group and a Stop ends
  it there. Without that group a Stop ends what stands below the ferret's agent, and what that starts while the Stop is on. A program that had
  detached itself before (`setsid`, and its parent ended), or one started during the Stop whose parent ended at once, stands nowhere a Stop can look.
  A ferret without a window meets this more often: the shell of each of its commands ends with the command.
- **One Stop for every kind.** A ferret in a terminal window (Claude Code, Codex) and one whose agent speaks over a pipe (Antigravity, Copilot, Kiro,
  OpenCode, dsh, the built-in agent and every other ACP agent) end by the same rule, the same guards and the same words when something still runs.
- **A done is a Stop.** `fy signal done` is answered when the ferret has been stopped, and the program that asked is one of the ferret's: it
  ends with it. A command that stands after it (`fy signal done && …`) does not run; whatever has to happen comes before the done.
- **A Stop leaves the person's own browser running.** When a ferret opened a page and no browser ran, the browser stands below the ferret. A program
  there that took a desktop's group (`app-….scope`, as Chrome does) is left with all it started, and the daemon's log names it. A browser that a
  test or a tool drives (`--headless`, `--remote-debugging-…`, `--enable-automation`) and one that takes no such group are ended with the ferret.
  Of a driven browser whose starter had ended before the Stop, only what still stands in the ferret's group is found.
- **What a Stop could not end is remembered until the daemon restarts.** A Stop says which program still runs, and pressed again it begins
  with that one. After a restart a program outside the ferret's group is no longer known to it.
- **A guard against accidents, not a lock.** A ferret's programs run as the same user, and that user owns every group below their own manager: a
  program may write its group's limit and the slice's above it (measured on systemd 255, with and without `Delegate=yes`). A lock would need another
  user or root.
- **The warning about programs outside a limit lives in the daemon's memory.** After a restart of the daemon it is gone, though such a program may still
  run. A restart of the ferret ends those that hang on its pane; one that detached itself (`setsid`) goes on until it ends.
- **With limits switched off, nothing keeps the daemon quick.** While the memory is full it may not answer until some is free: every program that
  asks for memory, the daemon too, first searches the whole computer for a free page. Memory reserved for the daemon (`MemoryMin=`) did not shorten
  that, not even set by root up to `user.slice` (one run each on Intel and ARM, 2026-12-28).
- A kill is attributed to a ferret from the kernel's counters on the fleet slice and its scopes; when several
  ferrets' scopes vanish in the same 30 s the one with the most memory at the last look is named. What was
  using the memory is the biggest process at the last look near the limit, not at the instant of the kill.
- The "killed for memory" end reason applies to the self-check's exit pass; a pane exit a session worker
  settles keeps its ordinary wording.
- Removing a slice is stop-then-revert with the checks above read just before; systemd offers no "stop only if empty", so a
  process placed into that slice by something other than this daemon's launch path in that instant would be stopped.
- The look reads the slices of ferrets running now and of groups an earlier look in this daemon process saw. A ferret that was
  stopped before this daemon process ever saw it running, and whose scope still holds processes, is not watched for memory
  until it runs again (it is still capped by its slice; only the slowed/killed report is missing).
- macOS memory is observed on a timer, so a spike between two looks is not seen.
