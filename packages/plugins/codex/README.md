# Codex

The Codex harness: it launches `codex` for a ferret, reads its rollout as the transcript, and supports an explicit protocol launch with an app-server in its pane. **The production daemon does not construct the link yet** (P6/P7).

## Live or Normal

A Codex ferret follows its runtime's `channel` at **every** launch (a start, a resume, a revive); see
[docs/reply-streaming.md](../../../docs/reply-streaming.md).

| Channel             | What the pane runs                                                                                                                                                              |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `default` / `typed` | `codex …` (the plain TUI, its server inside it). The argv is the one every earlier release built, byte for byte.                                                                |
| `protocol`          | `sh -c` that starts `codex app-server --listen unix://<home>/fy/app.sock -c …`, waits for the socket, and supervises `codex [resume <id>] --remote unix://<home>/fy/app.sock …` |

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
  types live in `contract/protocol-route.ts`. Send/stop integration remains a separate step; Codex still defaults to Normal.
- Remote resumes take approval/sandbox settings from the server: Codex 0.174 refuses permission overrides on a resumed remote TUI.

## Measured

`protocol` is declared as streaming in `daemon/lib/facts.ts` from a recorded measurement, which this file keeps:

| Date       | Harness build     | Measurement                                                                                                                                                                                                                                                                                                                                   |
| ---------- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-12-17 | codex-cli 0.174.0 | A fake model, 3.7k characters at 25 ms: 628 `item/agentMessage/delta` over 16.6 s, the first 126 ms after `turn/start`.                                                                                                                                                                                                                       |
| 2026-12-18 | codex-cli 0.174.0 | The protocol launch in a private tmux server: `codex queue` lands for a `--remote` TUI (160 deltas at the link, reply in the rollout); Escape interrupts the shared turn; the link reconnects on the same socket (automatic TUI recovery varied across repeats); no `app-server-daemon/` folder; no process left when the pane dies mid-turn. |

Re-run it: `CODEX_SIT_BINARY=<the pinned codex> bun test packages/plugins/codex/tests/realworld/protocol-launch.test.ts`
(needs `tmux`; nothing but a loopback model stub is involved).

## Not built

Production link construction and reply drafts (P6), and send and stop over the protocol (P7) (they still use `codex queue` and Escape). macOS (the
socket path, the `sh` launcher, the proxy) is unmeasured. The claim that a turn cut by server death reads `interrupted` is also unmeasured; the restart SIT kills an idle server. `default` stays typed until P6 connects drafts.
