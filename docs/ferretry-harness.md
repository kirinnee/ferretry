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

Logins lists the two keys on a login only when it can be planned (`LoginsApi.providerPlan`). A login with no API-key variable, a
cloud credential, another tool's key, or a Codex provider that adds query parameters is not offered, and a launch on it is
refused in one sentence.

**Declared residual:** a Claude Pro/Max OAuth token pasted into an environment login's `ANTHROPIC_AUTH_TOKEN` cannot be told
apart from an API key, so the built-in agent will try to spend it. A login that holds only `CLAUDE_CODE_OAUTH_TOKEN` IS refused.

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

## Upstream pins

| Upstream                        | Pin                                        | Licence                                  |
| ------------------------------- | ------------------------------------------ | ---------------------------------------- |
| microsoft/FreeHand              | `ca0f28cb7691ce4b66a9777f1a4c14bb0c9e1d72` | MIT, Copyright (c) Microsoft Corporation |
| anomalyco/opencode v1.19.6      | `f4e363c8295fa90a03dddc451882fffe8fbce357` | MIT, Copyright (c) 2025 opencode         |
| anomalyco/opencode dev (v2.4.6) | `36ba068fa066832bbbd360480558bbfedcbaf25f` | MIT, Copyright (c) 2025 opencode         |
| modelcontextprotocol/ext-apps   | `87bcdc8cb626d214917f7485595169d1540db61d` | spec `2026-01-26` (a test fixture only)  |

Every ported file starts with `// Ported from <repo>@<sha>:<path> — MIT, <copyright line>. Changes: <one line>.`; the licence
texts are in `packages/plugins/ferretry-harness/THIRD_PARTY.md`.
