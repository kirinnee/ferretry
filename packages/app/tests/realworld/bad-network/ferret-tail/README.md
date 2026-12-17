# Ferret-tail rig (CORE-47, FT-1)

Rows H1–H20 of the ferret-tail build plan, measured on the real 5.0 app and a sandbox daemon over the bad-network shaper. It reuses the bad-network world, its talking ferret and its chat steps; this folder adds what they did not have. **No model call, no login.** BEFORE numbers: [RESULTS-ferret-tail-before.md](./RESULTS-ferret-tail-before.md). FT-26 runs the same rig after the tail lands.

## Run it

```sh
FY_FERRET_TAIL=1 bun test --config=bunfig.realworld.toml --timeout 28800000 \
  packages/app/tests/realworld/bad-network/ferret-tail/ferret-tail.test.ts
```

Off unless `FY_FERRET_TAIL=1`; never in the default unit run. Run it alone, on a quiet box. It starts its own sandbox daemon (own temp home, ephemeral loopback ports, its own tmux socket under that home) and never names port 7457, the owner's home or tmux.

| Knob                      | Meaning                                                                                                                                 |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `FY_FERRET_TAIL_PROFILES` | `clean,A,B` (default all). A profile not run is written `not run (time)`, never left out.                                               |
| `FY_FERRET_TAIL_RUNS`     | runs per cell (default 5)                                                                                                               |
| `FY_FERRET_TAIL_ONLY`     | `openCurrent`, `send`, `reply`, `resume` (the bad-network steps) and `proven`, `stream`, `freeze`, `reconnect`, `cpu`, `sends`, `held`  |
| `FY_FERRET_TAIL_OUT`      | where `results.json`, `RESULTS-ferret-tail-before.md` and `run.log` go. An existing `results.json` there is merged, so A can run later. |

## What reads what

| Row          | Source                                                                                                                        |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| H1, H2       | `sendRuns` in `../chat.ts` (6a bubble, 6b Delivered)                                                                          |
| H3           | `provenRuns`: tap → the transcript the stand-in `claude` writes holds the line                                                |
| H4           | impossible today (said as a sentence)                                                                                         |
| H5, H7       | `chatReplies`, `chatResume` in `../chat.ts` (7a, 7c)                                                                          |
| H6           | `streamRuns`: 60 records of 160 B, one a second                                                                               |
| H8           | `freezeRuns`: the page frozen over the DevTools protocol, its sockets gone, 30 s (`freeze.ts`)                                |
| H9, H10      | `coldOpens` in `../measure.ts` (open), `reconnectRuns` (per reconnect)                                                        |
| H11          | blocked: the sandbox daemon is in the rig's process and cannot be restarted (reason in the table)                             |
| H12          | `faultSendRuns`: 200 Sends, aborted and retried under one request id, link resets; judged against the transcript (`stats.ts`) |
| H13          | `cpuRuns`: this process's CPU and the page's `TaskDuration`, idle taken off                                                   |
| H14–H18, H20 | tail-only: written as such; AFTER fills them                                                                                  |
| H19          | `heldRuns`: a request from another process while this one is held 2 s (`held-probe.ts`)                                       |

## The fakes

Test-only; the base cannot launch the Codex or ACP ones as a ferret yet, so the BEFORE run proves they work end to end (`fakes/self-check.ts`) and the tail PRs consume them.

- **Claude transcript writer:** `../talk.ts` (`TalkTranscript` + `fake-claude.sh`).
- **Codex app-server** (`fakes/codex-app-server.ts`): the S2 spike's method list on a unix socket (WebSocket, JSON-RPC text frames). `FakeCodexCore` is pure; a turn moves only when `advance` is called.
- **ACP agent** (`fakes/acp-agent.ts`, `acp-agent-bin.ts`): the S1/S6 method list on stdio.

Unit tests of the pure parts: `packages/app/tests/unit/bad-network/ferret-tail/`.

## Honest limits

The link is the shaper's model, not a radio. The box is loaded, so numbers compare a build with itself on the same rig, not with a phone. The daemon runs in the rig's process: H13's main-thread CPU is an upper bound that includes the rig. A frozen iOS page is modelled as a frozen Chromium page whose link is cut; Safari is not measured.
