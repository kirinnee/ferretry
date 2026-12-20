---
title: Pane-held pipes and the same user
summary: What a child held in a pane exposes to other processes of the same account, and what keeps everyone else out.
---

# Pane-held pipes and the same user

An agent speaking over stdin and stdout can live in its own tmux pane, with a named pipe it holds open for stdin. Its
files live in `<state>/terminals/held-pipes/<ferret>/<generation>/`. Each launch creates a new, exclusive `0700` directory;
`in`, `out.jsonl`, `err.log`, `pid`, `start`, `identity`, `exit` and `lock` are `0600`. `current` names the generation.
Arguments must contain no secrets: process lists expose them. Executable lookup resolves argv's first word before launch;
the child shell executes quoted argv, so reserved words and assignment-like names never become shell syntax.

The pane shell records its generation and exact pane id. Its child records its own pid and Linux start ticks before executing
the agent. A daemon killed after pane startup therefore leaves recoverable identity without a later daemon write. Missing or
malformed proc proof never proves a process live; a readable live incarnation takes precedence over an exit file. A surviving
pane of that generation prevents a second launch even when startup proof is not yet available.

Lifecycle actions share one queue per ferret. Stops and kills verify the current generation, exact pane id and full session
name immediately before asking tmux to end that pane. Terminals never signals the agent through a numeric pid. The pane's
process group receives the hangup; there is no numeric proof-then-signal PID reuse window in this path. tmux session names
hash the complete, case-sensitive ferret id and include the generation; exact lookup never accepts a shorter prefix.

The writer is a single Bun worker exec'd by util-linux `flock --no-fork --nonblock`. It opens only a real FIFO, with
`O_NOFOLLOW | O_NONBLOCK`. A competing lock returns `writer-busy` before a writable handle is returned. Cancellation ends the
lock holder itself. FIFO retries are nonblocking, so parent loss remains observable: a daemon SIGKILL also ends a stalled
worker and releases its lock. A new worker writes a newline fence before any message.

Input reservations count bytes actually still waiting to enter the FIFO. Only worker acknowledgements of successful write
byte counts release them. A message is waiting until all its bytes are handed over; outstanding bytes become in doubt when
the worker dies. Neither unrelated output nor replayed backlog acknowledges input. Handed over proves only that bytes entered
the pipe, never that the agent processed them. Retry needs an application acknowledgement with the generation and request id.
If every pipe holder dies, buffered bytes are lost; a killed writer may leave one torn line for the next worker's fence.

Output is read on demand from one pinned descriptor, in bounded pieces. Each whole-line record carries its own resume offset;
the caller must save both atomically with its durable sink. No reader means no output buffering. Normal process exit does not
throw unread final records away. A line longer than the configured byte limit (excluding its newline) is discarded through
its newline and reported as an `oversize` record with its complete half-open byte range. Reading then continues. An unfinished
oversize line holds only a byte count until its newline arrives. Output is never rotated by rename.

Old generations are cleaned only by known names, after checking their plain private directory. Kernel removal checks every
parent below the configured home and refuses links; it never follows a final link. A refused cleanup leaves its directory.
At four retained generation directories a new launch refuses, bounding accumulation rather than deleting unfamiliar entries.
An already attached reader pins its output file, so cleanup cannot erase its unread output.

**Declared gap: other processes of the same account.** Private modes keep other accounts out, not other processes with the
same uid, including the agent's tools. They can read transcripts, forge pipe input, replace metadata or swap a path between
its validation and use. No sandbox prevents those actions. Directory validation and unlink are separate operations; the
same-account race remains. The daemon never reads the stderr file as text.

**Platform and home gaps.** This is Linux only; macOS remains off pending the measured pipe and service-lifetime brief.
Kernel removal preserves a configured symlink at `FY_HOME` itself. Existing metadata and exclusive-directory operations still
refuse such a home; held-pipe launch consequently refuses it. Canonicalizing the home is a separate change. Survival of the
real daemon unit depends on its tmux server having a separate scope, as described by the launch spike.
