# Ferretry harness

Ferretry ships its own coding agent inside the `fy` binary. `fy acp` runs it as an **ACP agent over stdio**, so the ACP runner
(`packages/plugins/acp`) starts one child per ferret, exactly as it does for dsh. The plugin is
`packages/plugins/ferretry-harness` (`@ferretry/plugin-ferretry-harness`); its contract is
`packages/plugins/ferretry-harness/contract/` and **that code is the source of truth for every shape named here**.

This page is the reader-facing summary. It owns no behaviour: when a contract moves, correct this page too.

## Two harness keys

| Key               | What it is                                                                                         |
| ----------------- | -------------------------------------------------------------------------------------------------- |
| `ferretry-free`   | A port of Freehand: a short runtime description, ONE bash tool, the model manages its own context. |
| `ferretry-strict` | A port of OpenCode: a fixed tool set, a full system prompt, reminders, prune and auto-compaction.  |

Both spend API-key, proxy and endpoint logins through the Vault (use, never read). **A Claude Pro or Max sign-in is refused**
(`SUBSCRIPTION_REFUSAL`: "Claude Pro and Max sign-ins only work in Claude Code (Anthropic's terms); pick an API key or another
login."). Nothing is installed: discovery always finds it, as `builtin` (`HarnessInstallSource`).

## Two halves

- **Agent half** (`agent/`): runs inside `fy acp`. Placeholders until their pull requests land: `agent/main.ts` (`runAcpAgent`),
  `agent/providers` (`createProvider`), `agent/modes/free` (`freeMode`), `agent/modes/strict` (`strictMode`), `agent/tools`
  (`strictTools`), `agent/mcp` (`connectMcp`).
- **Daemon half** (`daemon/`): the two `Harness` values, the ferret's agent home, and two routes (below).

The launch is `env FY_AGENT_MODE=<free|strict> FY_AGENT_HOME=<home> <abs fy> acp`. The daemon writes the login's
`ProviderPlan` (variable NAMES only: the wire, the key variable, the base-URL variable) to `provider-plan.json` in the home at
each launch; the values reach the child through the Vault's child environment.

## What the ACP runner learns (`_meta["ferretry.dev"]`)

All optional, so agents that send none (dsh, OpenCode) are read as before.

| Extension                       | Direction      | Purpose                                                                                |
| ------------------------------- | -------------- | -------------------------------------------------------------------------------------- |
| `seq` on every `session/update` | agent → runner | Monotonic per session; a record's identity is its seq, never its content.              |
| `lastSeq` on `session/resume`   | runner → agent | The highest seq recorded; the agent re-emits what is after it, the runner drops dupes. |
| `app` on `tool_call_update`     | agent → runner | An MCP App to show (`AppRef`): never the HTML.                                         |
| `compaction` update             | agent → runner | `{trigger, tokensBefore?, tokensAfter?}` → the `compaction` transcript record.         |
| `_ferretry/app_call` request    | runner → agent | An app's request the person approved, answered with the masked MCP result.             |

`AcpApi.request(ferret, method, params, deadlineMs)` is the runner's way to send an extension request.

## MCP Apps

A tool result that names a `ui://` resource is shown in the chat in an opaque-origin sandbox frame. The agent stores the HTML
content-addressed (`apps/<sha256>.html`, at most 2 MiB) and emits an `AppRef`; the page fetches the bytes through the daemon.

| Route                                          | Capability  | Answer                                                                                        |
| ---------------------------------------------- | ----------- | --------------------------------------------------------------------------------------------- |
| `GET /v1/ferrets/:ferretId/apps/:sha256`       | `fleet.use` | `{ html }`, hash re-checked on read                                                           |
| `POST /v1/ferrets/:ferretId/apps/:sha256/call` | `fleet.use` | `{ result }`, the masked MCP result of a `tools/call` or `resources/read` the person approved |

Audit: `ferretry-harness.app-called`, by name only. Both routes answer `503` until the daemon half is built.

## Free mode: one bash tool

The free mode (`agent/modes/free`) is the Freehand port: ONE tool, `bash`, run as `bash -lc` in the session's folder with its output
kept in `<session>/log/outputs/t<turn>_c<k>.txt`. The model reads and edits its own `transcript.json`.

- **bash gets no credentials, and masks what it shows.** Its environment drops the provider's variables, the daemon `FY_TOKEN` AND every
  name that looks like a credential (`*API_KEY`, `*_KEY`, `TOKEN`, `SECRET`, `PASSWORD`, `CREDENTIAL`), exactly as strict mode's bash
  does (one rule, `agent/tools/mask.ts`, shared by both modes). `FY_SESSION_TOKEN` stays, so `fy` works from a command. The agent
  process still holds the provider key, and a command can read it (`env`, `/proc/$PPID/environ`), so the SAME masker replaces the VALUE of
  every dropped variable and of the session token with `[redacted:NAME]` in the result, in the output file (rewritten once the command
  has ended) and in every `fy-mcp` answer, before the journal, `transcript.json` or the chat see it. Declared gap:
  masking stops ACCIDENTAL leaks only: a model that wants the key can still encode it (base64, split), because the agent must hold it to call the provider.
- **`transcript.json` over 16 MiB is not loaded.** The size is checked first; a larger file would exhaust the agent's memory-capped slice
  and a resume would crash-loop. The mode says so to the model (`[harness] transcript.json is N MB, over the 16 MB limit; not loaded,
previous transcript used`) and uses the loop's history, which then rewrites the file.
- **A work folder that does not exist is an error**, not a created folder: the command is not run and the result says so.
- **`fy-mcp` calls are not asked for one by one.** A command's `fy-mcp <server> <tool>` calls reach the MCP servers without the per-call
  permission ask the strict mode shows; what the person approves is the bash command itself.

## Upstream pins

| Upstream                        | Pin                                        | Licence                                  |
| ------------------------------- | ------------------------------------------ | ---------------------------------------- |
| microsoft/FreeHand              | `ca0f28cb7691ce4b66a9777f1a4c14bb0c9e1d72` | MIT, Copyright (c) Microsoft Corporation |
| anomalyco/opencode v1.19.6      | `f4e363c8295fa90a03dddc451882fffe8fbce357` | MIT, Copyright (c) 2025 opencode         |
| anomalyco/opencode dev (v2.4.6) | `36ba068fa066832bbbd360480558bbfedcbaf25f` | MIT, Copyright (c) 2025 opencode         |
| modelcontextprotocol/ext-apps   | `87bcdc8cb626d214917f7485595169d1540db61d` | spec `2026-01-26` (a test fixture only)  |

Every ported file starts with `// Ported from <repo>@<sha>:<path> — MIT, <copyright line>. Changes: <one line>.`; the licence
texts are in `packages/plugins/ferretry-harness/THIRD_PARTY.md`.
