---
title: Pane-held pipes and the same user
summary: What a child held in a pane exposes to other processes of the same account, and what keeps everyone else out.
---

# Pane-held pipes and the same user

An agent that speaks over stdin and stdout (an ACP agent) can run in a tmux pane of its own, holding a named pipe for its stdin,
so it keeps running when the daemon stops and a later daemon reattaches to it. Its folder is
`<state>/terminals/held-pipes/<ferret>/`: `in` (the pipe), `out.jsonl` (what the agent writes to stdout, appended, never
rotated), `err.log`, and the small `pid`, `start`, `exit` and `lock` files.

**What keeps other accounts out.** The folder is `0700` and every file in it `0600` (the shell sets `umask 077` first). Another
local user could neither list the folder nor read the transcript nor write the pipe (measured). The shell refuses to open
`in` unless it is a real pipe and not a link, because opening a missing path read-write would make a regular file and the agent
would read end-of-file at once.

**Declared gap: other processes of the same account.** A `0700` folder protects against other users, not against other
processes of the same user, and that includes the ferret's own tools and every other ferret. Anything the agent runs can write
`in` (a forged message or approval answer reaches the agent as if it came from Ferretry) and can read `out.jsonl` (the agent's
replies, already masked only as far as the agent itself masked them). The agent's own children also inherit the pipe as their
stdin. Only a sandbox that denies this folder to tool processes closes it; none is in place.

**What is not a gap.** The daemon never keeps the agent's stderr as text (it can carry a token); `err.log` is the agent's own file.
A command's arguments are visible in the process list to every account on the host, so a secret never goes in an argument.

**Windows of exposure.** A message handed to the writer is in the pipe until the agent reads it (at most 8 KiB on a busy machine,
64 KiB otherwise); if every holder of the pipe dies those bytes are lost, and a half message left by a killed writer is ended
by a newline the next writer sends first, so it costs one rejected line and no valid message.

macOS is not covered: its atomic write is 512 bytes and the launch has not been measured there.
