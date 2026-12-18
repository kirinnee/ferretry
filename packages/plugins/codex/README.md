# Codex

The Codex harness: it launches `codex` for a ferret, reads its rollout as the transcript, and (on a Live runtime) joins the
app-server its own pane runs.

## Live or Normal

A Codex ferret follows its runtime's `channel` at **every** launch (a start, a resume, a revive); see
[docs/reply-streaming.md](../../../docs/reply-streaming.md).

| Channel    | What the pane runs                                                                                                                                                           |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `typed`    | `codex …` (the plain TUI, its server inside it). The argv is the one every earlier release built, byte for byte.                                                             |
| `protocol` | `sh -c` that starts `codex app-server --listen unix://<home>/fy/app.sock -c …`, waits for the socket, and `exec`s `codex [resume <id>] --remote unix://<home>/fy/app.sock …` |

- One launch builder (`daemon/lib/launch.ts`); the protocol launch (`daemon/lib/app-server/launch.ts`) only wraps its argv.
  The server takes the argv's `-c` overrides, the TUI takes everything.
- The daemon's link (`daemon/adapters/app-server-link.ts`) joins through `codex app-server proxy --sock`. It never answers a
  server request (the TUI answers approvals), and it tells a dead server from a quiet one by pinging.
- A TUI joined with `--remote` refuses `--add-dir` and `sandbox_workspace_write.writable_roots`: the correlation root that
  proves a rollout is the ferret's is declared on the **server** (`codexCorrelationServerArguments`).
- The launch record (`CODEX_LAUNCH_SETTINGS`) names the `channel` the launch ran on.

## Measured

`protocol` is declared as streaming in `daemon/lib/facts.ts` from a recorded measurement, which this file keeps:

| Date       | Harness build     | Measurement                                                                                                                                                                                                                                                                                                                                   |
| ---------- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-12-17 | codex-cli 0.174.0 | A fake model, 3.7k characters at 25 ms: 628 `item/agentMessage/delta` over 16.6 s, the first 126 ms after `turn/start`.                                                                                                                                                                                                                       |
| 2026-12-18 | codex-cli 0.174.0 | The protocol launch in a private tmux server: `codex queue` lands for a `--remote` TUI (160 deltas at the link, reply in the rollout); Escape interrupts the shared turn; a killed server is recovered by the TUI and the link when one listens on the same socket again; no `app-server-daemon/` folder; no process left when the pane dies. |

Re-run it: `CODEX_SIT_BINARY=<the pinned codex> bun test packages/plugins/codex/tests/realworld/protocol-launch.test.ts`
(needs `tmux`; nothing but a loopback model stub is involved).

## Not built

Reply drafts from the deltas, and send and stop over the protocol (they still use `codex queue` and Escape). macOS (the
socket path, the `sh` launcher, the proxy) is unmeasured.
