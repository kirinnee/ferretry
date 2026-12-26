---
title: Pane-held pipes and the same user
summary: What a child held in a pane exposes to other processes of the same account, and what keeps everyone else out.
---

# Pane-held pipes and the same user

An agent speaking over stdin and stdout can live in its own tmux pane, with a named pipe it holds open for stdin, so it
outlives the daemon that started it. Its files live in `<state>/terminals/held-pipes/<ferret>/<generation>/`. Each launch
creates a new, exclusive `0700` directory; `in`, `out.jsonl`, `format`, `pid`, `start`, `identity`, `exit`, `seen` and, only
when a limit or an erase made them, `ended` and `erased` are `0600`. `current` names the generation. **Nothing the agent
writes to its error output is kept** (it goes to `/dev/null`): it can hold a token, so there is no `err.log` to read, size
or mask.

## What the launch hides

- **Environment.** The ferret's environment is the Vault's handle, opened only inside the kernel's spawn adapter. It reaches
  the pane the way a Claude or Codex pane's does: the tmux launch client carries it, the server's `update-environment` lists
  its names for that one client, the pane copies them at fork, the names the caller asked to scrub are removed from the
  SESSION, and the option is put back. That option belongs to the whole tmux server, so **every launch of the daemon goes
  through ONE launcher with ONE queue** (`daemon/adapters/tmux/server-launch.ts`): a Claude ferret and a held one starting at
  the same moment never see each other's values. Every name of the launch is taken out of the tmux session again once the pane has copied it (nobody opens a terminal in it). The
  agent is given none of `TMUX`, `TMUX_PANE`, `TERM_PROGRAM`, `TERM_PROGRAM_VERSION` and `OLDPWD` (the `cd` into its working folder
  would otherwise export the generation's folder).
- **Nothing of the script reaches the agent.** The holder tightens its mask to 077 for its own files and gives the pane's old one
  back just before the agent runs, so what the agent makes in a person's project has the mode it always had. Every name of the
  script carries the prefix `__fy_held_`, and the agent's own shell assigns none: a ferret with `WORK`, `STATUS` or `GRACE` in its
  environment hands its agent its own values, not ours.
- **No words in a command line.** The whole holder script is written to a `0600` file `run` in the generation's folder and
  the pane is started INSIDE that folder as `sh ./run`: no process list shows the script, the agent's arguments before it
  runs, or the folder (the shell itself is named by its full path, never looked up on the ferret's PATH). The script is ONE brace group, so the shell has parsed all of it before it runs the first command,
  which deletes the file; it is also deleted by the daemon after a refused start. The agent's working folder is entered
  with `cd` just before it runs. The folder's name is in no command line and in no variable the agent sees. (It is still
  what `/proc/<agent>/fd/1` and `/proc/<holder>/cwd` show, to the same user, as below.)
- **The protocol number.** `format` holds `1` and is written before the agent starts. A reattachment that finds it missing,
  damaged or a number this build does not know answers `other-format` with the agent's `pid` and `start` (both readable
  whatever the number), the size and last change of `out.jsonl`, and a `stop` that ends exactly that agent. It sends
  nothing into the pipe and starts nothing. `pid`, `start`, `exit`, `in` and `out.jsonl` keep their names and meaning for
  ever.

## Starting, finding and stopping

A caller without a saved generation can use reattach(ferret, 'start') to discover a persisted, proved-live launch and replay
its records from the first byte not erased; it must be idempotent by run. Strict { generation, offset } resume never
crosses generations, and a place below what was erased is answered `erased`, never zeros. Discovery never launches or
guesses when proof is unavailable.

The pane shell records its generation and exact pane id. Its child records its own pid and Linux start ticks before the
agent runs. A daemon killed after pane startup therefore leaves recoverable identity without a later daemon write. Missing or
malformed proc proof never proves a process live; a readable live incarnation takes precedence over an exit file. A surviving
pane of that generation prevents a second launch even when startup proof is not yet available. A failed tmux question is
unknown and keeps blocking; only the established session/server-absence replies permit recovery. An absent pane with
identity but no pid gets a bounded startup look, then may retry. No uncertain tmux failure is treated as absence.

**The agent leads its own process group** (`setsid`: its pid stays the agent's, so `pid` and `start` name it). A stop proves
the LEADER (pid, start mark, and for the daemon also that it leads its own group) and signals the GROUP in the same step:
TERM, the grace, prove again, KILL. So an agent's own children go with it. A leader that is gone is **never** followed by
a signal to the group number: what is left of that group belongs to the ferret's slice, as for any grandchild. One small
race stays: a leader could exit between the proof and the signal and its number be reused as a group leader; there is no
pidfd binding.

A launch that is slow past its deadline first proves its agent gone (the same stop as below) and only then says `not-started`; an agent
that cannot be proved gone is `already-running`, and nothing starts beside it.

Two things end an agent:

1. **The holder.** The pane shell traps HUP and TERM: it ends its agent's group, records `exit` and leaves. The pane being
   ended, the daemon's stop and the holder's own watcher all land there.
2. **The daemon, when the holder is gone.** If the holder died (SIGKILL, out of memory) the agent lives on in its own
   session and nobody hears "end the pane". After the holder had its time, and with tmux having PROVED the pane absent
   (an unreadable answer is not proof), the daemon proves the leader by pid AND start mark AND "it leads its own group", then
   signals that group itself: TERM, the grace, the proof again, KILL. A process that has only the agent's old number is not
   touched. Not provable is `still-running`, which cannot authorise a replacement; `alive` says true and a launch is refused
   in that state.

## Limits the holder keeps by itself

With no daemon at all, a holder ends its own agent, writes the reason into `ended` BEFORE `exit` (`too-much-unread` or
`nobody-came`), and the reason comes back with the exit:

- more than 256 MB of `out.jsonl` on DISK (blocks, not length: erased bytes do not count) = `too-much-unread`;
- no daemon for 24 hours (the attached daemon touches `seen` every few minutes) AND no output for 1 hour = `nobody-came`.
  The watcher COUNTS ITS OWN LOOKS and reads no clock: `seen` unchanged for 1,440 looks AND `out.jsonl` unchanged for 60 looks (at one
  look a minute); any change of either file's full modification time or size sets its counter back to 0. A computer that slept for a
  day, or a clock that jumps, ends nothing.

One watcher beside the blocked holder looks every 60 s (it proves the holder is still its parent, writes the reason and
sends HUP to the holder, whose trap ends the agent). The holder ends the watcher and its sleep when the agent ends, so a
resting ferret costs two extra processes and a normal exit is seen at once. All numbers stand in `HELD_PIPE_LIMITS`.

## Erasing what was read

`out.jsonl` is the agent's raw output, kept only until its caller has saved it. `erase(upTo)` punches a hole over
`[0, upTo)` with `fallocate(2)` (`PUNCH_HOLE | KEEP_SIZE`, through `bun:ffi`: one call, never a process each): later places
stay right and erased bytes read as zero. The caller decides when, after saving the records and their place. The `erased`
file is written BEFORE the hole, so a crash in between loses nothing (the caller already holds those bytes) and the next
erase covers the rest. A line that begins with erased bytes never reaches the caller. The mark never goes back (a handle begins with the mark on disk, and two calls at once go one after the other). The launch finds out whether the disk
can do this with a try in the same folder (it asks for a hole of 4 KiB in 8 KiB, so a disk with larger blocks is refused too, on the safe side); a disk that cannot refuses the launch (`no-erase`) and the caller runs the agent
the old way. Not tried: btrfs, ZFS, network and compressed volumes.

## The writer

The daemon writes the pipe itself. A second daemon on one home is refused (`run/daemon.lock`, held by the daemon for its
whole life, `fy daemon adopt` stopping the other first), so no second process of ours writes it: there is no lock file and
no helper process. The pipe is opened `O_WRONLY | O_NONBLOCK | O_NOFOLLOW` and must be a real FIFO; a full pipe never
blocks anything (the writer looks again after 2 ms, doubling to 50 ms, back to 2 ms after any write; a turn hands the
kernel at most 256 KB). On a REATTACH a newline fence goes first, so half a line a killed daemon left becomes one bad line, not a glued
next message; the first start has none (the pipe is new, and not every agent accepts an empty line). The outbox is bounded; only bytes the kernel took leave it. `detach()` FINISHES the line it has begun (at most
2 s) and says whether a line stayed torn and how many accepted messages were never begun; handed over proves only that bytes
entered the pipe, never that the agent processed them. If every pipe holder dies, buffered bytes are lost.

Output is read on demand from one pinned descriptor, in bounded pieces. Empty reads back off from 10 ms to at most 200 ms;
any byte resets the interval to 10 ms. Each whole-line record carries its own resume offset; the caller must save both
atomically with its durable sink. A line longer than the configured byte limit is discarded through its newline and reported
as an `oversize` record. Output is never rotated by rename.

Old generations are cleaned only by known names, after checking their plain private directory. Kernel removal checks every
parent below the configured home and refuses links. A refused cleanup leaves its directory; at four uncleanable reservations
a new launch refuses `generation-limit`.

## Declared gaps

**Other processes of the same account.** Private modes keep other accounts out, not other processes with the same uid,
including the agent's tools and the other ferrets. They can read transcripts, **write into a running agent's input pipe and
so forge a message or an approval**, replace metadata or swap a path between its validation and use. No sandbox prevents
those actions, and a process of the same user could already reach a private pipe through `/proc` or type into the tmux of a
Claude or Codex ferret. Nothing the daemon holds is protected from the agent's own account. [docs/security.md](../security.md)
says this in plain words.

**Descendant gap.** A group member that has left the agent's group (a `setsid` of its own) and a group whose leader is
gone are not reached. Tree-wide lifetime enforcement belongs to the ferret placement/cgroup layer.

**Platform and home gaps.** This is Linux only; macOS remains off pending the measured pipe and service-lifetime brief.
Kernel removal preserves a configured symlink at `FY_HOME` itself. Existing metadata and exclusive-directory operations still
refuse such a home; held-pipe launch consequently refuses it. Survival of the real daemon unit depends on its tmux server
having a separate scope, as described by the launch spike.
