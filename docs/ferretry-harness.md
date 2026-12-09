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
login."). Nothing is installed: once offered, discovery finds it as `builtin` (`HarnessInstallSource`). **It is not offered yet**: `FERRETRY_HARNESS_OFFERED` (`packages/plugins/ferretry-harness/contract/offered.ts`, one constant, `false`) makes `discover()` and `runtime.detect()` answer "not found" with a sentence, so no setup lists it; the launch path is unchanged and is tested by calling it directly. Flipping the constant to `true` is the whole switch.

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
| `_ferretry/app_call` request    | runner → agent | An app's request (hash and its record's server); answered masked.                      |

`AcpApi.request(ferret, method, params, deadlineMs)` is the runner's way to send an extension request.

## MCP Apps

A tool result that names a `ui://` resource is shown in the chat in an opaque-origin sandbox frame. The agent stores the HTML
content-addressed (`apps/<sha256>.html`, at most 2 MiB) and emits an `AppRef`; the page fetches the bytes through the daemon.

| Route                                          | Capability  | Answer                                                                                        |
| ---------------------------------------------- | ----------- | --------------------------------------------------------------------------------------------- |
| `GET /v1/ferrets/:ferretId/apps/:sha256`       | `fleet.use` | `{ html }`, hash re-checked on read                                                           |
| `POST /v1/ferrets/:ferretId/apps/:sha256/call` | `fleet.use` | `{ result }`, the masked MCP result of a `tools/call` or `resources/read` the person approved |

Audit: `ferretry-harness.app-called`, naming the ferret and the tool, never the arguments or the result ([audit.md](audit.md)). Both
routes answer `503` until the daemon half is built.

### What binds a call, and what does not

- **The server is bound twice.** The daemon looks the app up in THAT ferret's own record and sends that record's `server` with the
  hash. The agent refuses the call unless that server is the one that served the app (it stored the origin when it captured
  the app), so the server a consent sheet names is the server that is called.
- **Tool visibility is checked only by the agent.** The daemon has no tool list, so only the agent's MCP client checks that a
  tool's `visibility` includes `app` (a malformed `visibility` fails closed). The daemon cannot check it a second time.
- **A `csp` the host cannot read exactly means "wants network".** A domain entry with unsafe characters or the wrong type, a
  `csp` that is not an object, or more than 64 domains once the tool's and the resource's are united, is recorded as a network
  request, so the app is shown as text and never drawn in a frame. It is never repaired into a strict app.

### Declared gaps

- **The consent sheet is a client-side control.** It is drawn by the page. Any device that holds `fleet.use` and has unlocked the
  machine, including one paired with `fy pair --limited`, can `POST /v1/ferrets/:ferretId/apps/:sha256/call` directly with no
  sheet, and so run any app-visible tool of that app's server with any arguments. Visibility defaults to `["model","app"]`, so
  that is most tools. Such a call goes **around the ferret's own permission mode** (`ask` or `allow-once`) and **around the
  Warden**. It is still audited, and it is still bound to the server that served the app. Routing app calls through the agent's own
  permission path is planned in the wiring pull request; until then do not treat the sheet as the only thing between an app and
  its server's tools, and do not give `fleet.use` to a device you would not trust with every tool of every connected server.
- **The agent's home is writable by the model.** Bash runs as the owner in both modes, so a prompt-injected ferret can rewrite
  `apps/<sha>.json`, the file that records which MCP server served an app. Before the server was bound that would have sent an
  app's calls to a different connected server than the one its `AppRef` and the sheet name. Now the daemon sends the server from
  the runner's own record of that app (which the model cannot write) and the agent compares it with that file, so a rewritten
  file makes the call **refuse**, never reach another server. It also cannot add an app or change an app's HTML: the stored
  record and the hash stop that. What remains is a ferret that can still make its own calls fail.
- **App calls are not wired yet.** `_ferretry/app_call` reaches the agent's `callFromApp` on no branch until the wiring pull
  request, so the route answers `501` today.

## Strict tools: what bash sees, what output shows

The strict mode's ten tools (`agent/tools`) are OpenCode's. Output is bounded to 2 000 lines / 50 KiB, with the full text
spilled to `<FY_AGENT_HOME>/tool-output` (mode `0600`).

- **bash gets no credentials.** Its environment drops every named secret (`secretEnvNames`, the provider key variable) AND every
  name that looks like a credential (`*API_KEY`, `*_KEY`, `TOKEN`, `SECRET`, `PASSWORD`, `CREDENTIAL`), even when the mode
  hands in an explicit environment. The session's own `FY_SESSION_TOKEN` / `FY_TOKEN` are the one exception: they stay, so `fy`
  works from bash, and their VALUE is masked in every output like the rest.
- **Every tool masks secret values in its output.** The agent process holds the provider key in its own environment (it has to,
  to call the provider), and a tool can read it: `tr "\0" "\n" < /proc/$PPID/environ`, a file, a grep. So one masker, built from
  the value of every variable dropped from bash (values under 8 characters are skipped), replaces each occurrence with
  `[redacted:NAME]` in every tool's result and error, in the bash stream before it is held, and in the spill file.

## Declared gaps

- **Masking stops ACCIDENTAL leaks only.** A model that wants the key can encode it (base64, split it, reverse it), because the
  agent must hold the key to call the provider. Every harness that calls a provider itself has the same limit. What protects the
  key from a determined model is the ferret's own limits, the Warden, and the login's own scope and spend cap, not this masker.
- A value shorter than 8 characters is never masked.
- The 100 MiB spill cap and the process-group kill are best effort: they bound disk and stray processes, not what a command may do.

## Upstream pins

| Upstream                        | Pin                                        | Licence                                  |
| ------------------------------- | ------------------------------------------ | ---------------------------------------- |
| microsoft/FreeHand              | `ca0f28cb7691ce4b66a9777f1a4c14bb0c9e1d72` | MIT, Copyright (c) Microsoft Corporation |
| anomalyco/opencode v1.19.6      | `f4e363c8295fa90a03dddc451882fffe8fbce357` | MIT, Copyright (c) 2025 opencode         |
| anomalyco/opencode dev (v2.4.6) | `36ba068fa066832bbbd360480558bbfedcbaf25f` | MIT, Copyright (c) 2025 opencode         |
| modelcontextprotocol/ext-apps   | `87bcdc8cb626d214917f7485595169d1540db61d` | spec `2026-01-26` (a test fixture only)  |

Every ported file starts with `// Ported from <repo>@<sha>:<path> — MIT, <copyright line>. Changes: <one line>.`; the licence
texts are in `packages/plugins/ferretry-harness/THIRD_PARTY.md`.
