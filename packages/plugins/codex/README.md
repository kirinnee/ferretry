# Codex

The Codex harness: it launches `codex` for a ferret, reads its rollout as the transcript, and defaults to a protocol launch while Live replies is on. The production daemon joins its pane's app-server for live reply drafts and turn operations.

## Live or Normal

A new Codex conversation follows its runtime's `channel`. Resumes and revives use Normal with the current permission policy; see
[docs/reply-streaming.md](../../../docs/reply-streaming.md).

| Channel    | What the pane runs                                                                                                                                                                                                      |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `default`  | The protocol route while Live replies is on; the plain TUI while it is off.                                                                                                                                             |
| `typed`    | `codex …` (the plain TUI, its server inside it). Explicit Normal, regardless of Live replies.                                                                                                                           |
| `protocol` | On a new conversation, `sh <home>/fy-pane.sh` starts `codex app-server --listen unix://<home>/fy/app.sock -c …`, waits for the socket, and supervises `codex --remote unix://<home>/fy/app.sock …`. Resumes use Normal. |

- One launch builder (`daemon/lib/launch.ts`); the protocol launch (`daemon/lib/app-server/launch.ts`) only wraps its argv.
  The server takes separate and attached `-c` overrides; workspace flags move off the remote TUI and merge with the correlation root on the server.
- The production daemon shares one link (`daemon/adapters/app-server-link.ts`) per proved protocol launch thread, joining through `codex app-server proxy --sock`. It never answers a
  server request (the TUI answers approvals), and it tells a dead server from a quiet one by pinging.
- A TUI joined with `--remote` refuses `--add-dir` and `sandbox_workspace_write.writable_roots`: the correlation root that
  proves a rollout is the ferret's is declared on the **server** (`codexCorrelationServerArguments`).
- The launch record (`CODEX_LAUNCH_SETTINGS`) names the `channel` the launch ran on.
- Protocol reply drafts join `item/agentMessage/delta` under a stable `<thread>:<item>` id. Item/turn completion or a gap
  ends the draft; an item whose start was missed is left to the rollout. Typed launches keep the pane draft. Live replies
  off reads neither source. Relaunch, stop, credential release and daemon shutdown dispose only the daemon's proxy.
- `CodexHarnessOptions.protocol.threads` is the shared link/view seam for drafts and protocol turn operations; the route
  types live in `contract/protocol-route.ts`. All sends use `thread/queue/add` followed by `thread/queue/start` naming
  that exact item. Both idle and busy views can be stale: `turn/start` would merge into another client's active turn,
  while queue/add alone leaves an idle item stuck on 0.170. Queue/start starts the exact item at idle, or atomically
  refuses an active/pending turn so it stays queued for the next turn. Other start refusals delete the exact item before
  allowing typed fallback; unproved deletion never resends it. If the TUI drains an item before our start request, the
  missing-item acknowledgement is uncertain too. A stale expected turn is unavailable, and a lost acknowledgement is uncertain
  so the message is never typed twice. Typed launches keep their existing `codex queue` hand-over.
- The Codex-specific `protocolTurns` / `stopProtocol` port interrupts the exact active turn through `turn/interrupt`.
  It accepts a proved turn-started event before the separate active-status notification. The shared harness Stop action
  still sends Escape; no core harness or facade hook changes in this step.
- Resumes and revives fall back to Normal, even for explicit Live. Codex 0.174 refuses permission overrides on a resumed remote TUI and restores saved permissions ahead of server startup config. The Normal TUI receives current explicit permission flags; its launch record says `typed`.
- **Which `pkill`, `killall` and `fy` a ferret's command finds.** Every Codex command is a NEW shell (`bash -lc …`, `zsh -lc …`) that reads the person's start files, which may put another program of the same name first. Four small start files of ours (`daemon/lib/start-files.ts`, written whole into the ferret's own home at every launch, never into the person's) are handed over through Codex's own `shell_environment_policy.set` (`ZDOTDIR` for zsh, `BASH_ENV` for bash): each reads the person's file first, puts Ferretry's own folders in front of `PATH`, and takes every trace of itself away before the command runs. `SHLVL=1` is set so bash does not read `.bashrc` again for each command in a sandbox. It replaces the earlier `PATH` pin and its two `apply_patch` files: Codex keeps its own folder on `PATH` now. The switch is `startFiles` in `config/harness-codex.yaml` (default `true`; off means plain Codex from the next start; an agent turning it off is held for the owner). A file of ours that cannot be written whole or read back right means plain Codex, with one log line, never a refused start. A person who names `ZDOTDIR`, `BASH_ENV` or the whole `shell_environment_policy.set` in the chosen settings keeps them, and so does one whose policy has a non-empty `include_only` or `filters.include` (Codex applies it after `set`, so some of ours could fall out; an `exclude` is applied before `set` and changes nothing here): nothing is handed over, and the log line says which; their own `set.PATH` stays and our folders stand in front of it. A launch the daemon logged as starting with the files can still be plain Codex when the pane itself finds one of the four files unreadable at that moment: the pane then says so in one sentence on its own error output, and that sentence is the final word. What it cannot do is listed in docs/ferret-limits.md.

## Measured

`protocol` is declared as streaming in `daemon/lib/facts.ts` from a recorded measurement, which this file keeps:

| Date       | Harness build     | Measurement                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---------- | ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-12-17 | codex-cli 0.174.0 | A fake model, 3.7k characters at 25 ms: 628 `item/agentMessage/delta` over 16.6 s, the first 126 ms after `turn/start`.                                                                                                                                                                                                                                                                                                    |
| 2026-12-18 | codex-cli 0.174.0 | The protocol launch in a private tmux server: `codex queue` lands for a `--remote` TUI (160 deltas at the link, reply in the rollout); Escape interrupts the shared turn; the link reconnects on the same socket (automatic TUI recovery varied across repeats); no `app-server-daemon/` folder; no process left when the pane dies mid-turn.                                                                              |
| 2026-12-20 | codex-cli 0.170.0 | M15, fake model and private tmux: a stale idle caller queues behind another client's gated turn without steering it; queue/start refuses the active turn. A stale busy caller whose turn just ended drains its exact queued item through queue/start as a different turn; an idle send also starts. Stale interrupts are refused. The test gates every attempt of the first semantic turn, not a fixed HTTP request count. |

Re-run it: `CODEX_SIT_BINARY=<the pinned codex> bun test packages/plugins/codex/tests/realworld/protocol-launch.test.ts`
(needs `tmux`; nothing but a loopback model stub is involved).

## Not built

The shared harness Stop action still uses Escape; protocol interruption is available through the Codex-specific port.
macOS (the socket path, the `sh` launcher, the proxy) is unmeasured. The claim that a turn cut by server death reads
`interrupted` is also unmeasured; the restart SIT kills an idle server. Turning Live replies off suppresses drafts;
an explicit `protocol` keeps the app-server route.
