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
login."). Nothing is installed: once offered, discovery finds it as `builtin` (`HarnessInstallSource`). **It is offered**: `FERRETRY_HARNESS_OFFERED` (`packages/plugins/ferretry-harness/contract/offered.ts`) is `true`; set to `false`, `discover()` and `runtime.detect()` answer "not found" with a sentence and no setup lists it.

Logins lists the two keys on a login only when it can be planned (`LoginsApi.providerPlan`). A login with no API-key variable, a
cloud credential, another tool's key, or a Codex provider that adds query parameters is not offered, and a launch on it is
refused in one sentence.

**Declared residual:** a Claude Pro/Max OAuth token pasted into an environment login's `ANTHROPIC_AUTH_TOKEN` cannot be told
apart from an API key, so the built-in agent will try to spend it. A login that holds only `CLAUDE_CODE_OAUTH_TOKEN` IS refused.

## Two halves

- **Agent half** (`agent/`): runs inside `fy acp`: `agent/main.ts` (`runAcpAgent`),
  `agent/providers` (`createProvider`), `agent/modes/free` (`freeMode`), `agent/modes/strict` (`strictMode`), `agent/tools`
  (`strictTools`), `agent/mcp` (`connectMcp`).
- **Daemon half** (`daemon/`): the two `Harness` values, the ferret's agent home, and two routes (below).

The launch is `env FY_HOME=<state home> FY_AGENT_MODE=<free|strict> FY_AGENT_HOME=<home> FY_AGENT_READABLE=<folders> <abs fy> acp`. The daemon writes the login's
`ProviderPlan` (variable NAMES only: the wire, the key variable, the base-URL variable) to `provider-plan.json` in the home at
each launch; the values reach the child through the Vault's child environment.

## How it gets its task

Ferretry hands every ferret its task, a revive's turn and a long queued message through a FILE and types one line that points at it.
`FY_AGENT_READABLE` names the ferret's OWN hand-off folders (`LaunchSpec.readable`: `turns/`, `channel/`, `attachments/` of its session
folder, joined by `:`). They are readable by the strict tools and never writable; the session folder around them (`environment.json`,
the effect ledger) and every other ferret's folder stay refused.

The agent opens the file itself (`agent/core/handoff.ts`), in both modes: the first model call already holds the person's words, so no
call is spent on reading them. The chat and the runner's record keep the pointer, which the app turns back into the message. Pictures the
message names (PNG, JPEG, GIF, WebP; at most 8, 3.75 MB each, 10 MB together) go in the same message. When a provider refuses the
request, or it is too large, it is asked once more with a sentence in place of the pictures; they leave the history only when that call is accepted. A document over 100 KiB is left to the model to read in pages.

**Declared gap:** the file tools return text only, so a picture that is only in the work folder still cannot be seen.

## What the ACP runner learns (`_meta["ferretry.dev"]`)

All optional, so agents that send none (dsh, OpenCode) are read as before.

| Extension                       | Direction      | Purpose                                                                                                                                |
| ------------------------------- | -------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `seq` on every `session/update` | agent → runner | Monotonic per session; a record's identity is its seq, never its content.                                                              |
| `lastSeq` on `session/resume`   | runner → agent | The highest seq recorded; the agent re-emits what is after it, the runner drops dupes.                                                 |
| `app` on `tool_call_update`     | agent → runner | An MCP App to show (`AppRef`): never the HTML.                                                                                         |
| `compaction` update             | agent → runner | `{trigger, tokensBefore?, tokensAfter?}` → the `compaction` transcript record.                                                         |
| `_ferretry/app_call` request    | runner → agent | An app's request (hash and its record's server); a `tools/call` is asked of the ferret's permission layer first, then answered masked. |

`AcpApi.request(ferret, method, params, deadlineMs)` is the runner's way to send an extension request.

## Which questions reach a person

`permissions` in `harness-ferretry.yaml` says it, one word for both agents or a word for each:

```yaml
permissions:
  free: allow-once
  strict: auto
```

| Word         | In the app     | What happens                                                                            |
| ------------ | -------------- | --------------------------------------------------------------------------------------- |
| `ask`        | Ask every time | A person is asked before each change and each command.                                  |
| `auto`       | Auto           | Local work and code run by themselves. A person is asked for what the list below names. |
| `allow-once` | Never ask      | Nobody is asked.                                                                        |

**Nothing said means `auto` for Strict and `allow-once` for Free.** What a file says stays, for both agents when it is one word. The
setting is read at **every question**, so a changed one counts for a running ferret at its next question. A change that asks less is a
loosening and is held for the owner. The app's place for it is Settings › Agents.

**How Auto decides.** One list of fixed rules (`contract/auto.ts`), no second model and no cost per call. The agent looks at each call
before it asks, because it holds the whole input and stands beside the files: it reads a shell line (pipes, `sh -c`, variables,
loops, here-documents), follows every path to its real place and asks git where that matters (`agent/auto`). It sends its finding beside its
question (`_meta["ferretry.dev"].auto`). The daemon answers by the setting of now, and adds what the agent cannot know: a change in
another worktree asks when another ferret, not a helper of this one, works there.

**Local work and code run without a question, known word or not**: builds, tests, scripts, program text, packages, git inside the project,
services of this computer. It asks before deleting files that cannot be brought back, and before publishing, sending or changing something
outside this computer:

- deleting or writing outside the project: the home, another ferret's folder, the system. In `/tmp`, which every ferret shares, it deletes
  only what it was seen to make itself. In what it made elsewhere after a yes (a new folder, a clone) it goes on making new things
  without the same question, until its agent restarts. Writing over a thing there, or deleting it, goes only for what its own commands named and
  made and nobody has changed since; a folder with anything else in it asks.
  When a command writes in one other project and does nothing else a person is asked about, the question has a second button, "Allow in ‹project› for
  this chat". It covers new files in that project and writing over what its git has; everything else there keeps asking. Only a paired device can give
  it. The daemon keeps it with the running agent and the agent never learns of it. It ends when the agent stops or restarts, when "Ask every time" is
  chosen, or by "Take back" in the ferret's details, and it does not hold for a copy, a helper or a project inside that one. A release from before this
  button cannot read the run of an agent that has such a yes: it ends that agent safely and goes on with the chat;
- the project whole, or work git has not kept, one file like many. Git is asked first: `git reset --hard`, `rm` or `find -delete` goes while
  nothing would be lost, and so does what the ferret was seen to make itself, but not what it only moved. What a build makes again counts for nothing; an ignored key or database counts. No answer in five seconds asks;
- a push to a main or release branch or by force, a release, a deploy;
- showing or sending a key or a sign-in, sending data out;
- a cloud or a cluster (`kubectl`, `helm`, `argocd`, `aws`, `gcloud`, `az`, `terraform` and their kind): looking goes, a change asks, and so
  does a word it does not know;
- changing a database that stands on another computer. One of this computer asks only before it is emptied, also behind `docker exec`;
- emptying a database or a disk, changing this computer, ending programs it did not start, and a script it has only just loaded.

The question says why in one fixed sentence, never with a piece of the command. After a no the ferret reads the same sentence.
A command that brings files or makes a link and uses them at once is sent back without a question: the ferret runs it in two steps.

**What it does not ask about:** changing, overwriting or putting back a file (an edit, `>`, `cp` or `mv` onto it, `git restore` of a named file),
also when git has not kept your last change; a key file or a database asks. Nor a push of the ferret's own branch, or reading from the web.

**Tools of MCP servers run without a question** under Auto, whatever they do; under "Ask every time" they ask.

**It is a help and no lock.** A script a ferret writes and runs may do anything, and the look is made in the ferret's own process.
A pattern over more than 20,000 names is not searched for links when it only reads or writes; a delete then asks.
What has a gate of its own (a right a ferret asks for, the owner's own yes, a secret) keeps that gate in every mode.

An agent that was started before Auto was there sends no finding: under `auto` its questions are asked until it is restarted.

## What a question shows

A tool call an agent asks about is shown **whole, or it can only be denied**. A command stands bare, exactly as it runs; other short
fields of the call (`workdir`) are named beside it. The request carries up to 16,000 characters (`REQUEST_SHOWN_LIMIT`). A long one
stands in a box that scrolls, Allow waits until its end was in sight, and Deny never waits. A longer one can only be denied, and says so.
A question that is open stands in the ferret's `state.json` too, which is why that file is at format 2.

## MCP Apps

A tool result that names a `ui://` resource is shown in the chat in an opaque-origin sandbox frame. The agent stores the HTML
content-addressed (`apps/<sha256>.html`, at most 2 MiB) and emits an `AppRef`; the page fetches the bytes through the daemon.

| Route                                          | Capability  | Answer                                                                                        |
| ---------------------------------------------- | ----------- | --------------------------------------------------------------------------------------------- |
| `GET /v1/ferrets/:ferretId/apps/:sha256`       | `fleet.use` | `{ html }`, hash re-checked on read                                                           |
| `POST /v1/ferrets/:ferretId/apps/:sha256/call` | `fleet.use` | `{ result }`, the masked MCP result of a `tools/call` or `resources/read` the person approved |

Audit: `ferretry-harness.app-called`, naming the ferret and the tool, never the arguments or the result ([audit.md](audit.md)). Both
routes answer `503` until the daemon half is built.

**A call runs a tool, so it runs once per request id.** The call route is `idempotent` (CORE-6b): the caller sends
`x-fy-request-id` (one fresh id per app call; a retry of that call reuses it, and a call without one is `400 missing_request_id`).
A repeat of the same id is answered from the kept receipt and never reaches the agent, so the tool does not run twice. If the
daemon went away between the call and its answer, the repeat is `409 outcome_unknown` and the route is never run again. The
route's reconcile read is `GET /v1/audit` (the `ferretry-harness.app-called` row is the one durable trace of a call), which needs
`pairing.configure`: **a device holding only `fleet.use` cannot run it**, so after a `409 outcome_unknown` that caller is told the
outcome is unknown and must not retry on its own; the person decides whether to ask again, under a new id. No call log of its
own exists yet.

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

- **An app's tool call is asked of the ferret's own permission layer; on `allow-once` that is an automatic yes.** The consent sheet
  is drawn by the page, so it is not the gate. The agent finds the app by the hash in the session's own journal, then sends
  `session/request_permission` (kind `other`, the server, the tool and its arguments, one-time options only) on THAT session, and
  calls the MCP server only on an explicit allow. A ferret on `ask` or `auto` shows its person the question (recorded like any other tool's ask; under `allow-once` it is only the automatic "chose" line), so a
  device that posts `POST /v1/ferrets/:ferretId/apps/:sha256/call` directly (including one paired with `fy pair --limited`) can no
  longer run a tool unseen. A ferret on `allow-once` (free mode's default) answers yes by itself, exactly as it does for its own
  tools, so on such a ferret an unlocked `fleet.use` device can still run an app-visible tool of that app's server with any
  arguments (visibility defaults to `["model","app"]`, so that is most tools). Every call is audited and bound to the server that
  served the app. A `resources/read` of the app's own `ui://` resource is a read and is not asked. Do not give `fleet.use` to a
  device you would not trust with the tools of an `allow-once` ferret.
- **An app's ask ends with its request, and only one is held at a time.** The daemon waits 120 s (the runner's own cap) for the whole
  call. The agent ends its ask 35 s before that (the call's own 30 s and a 5 s margin kept back), and when the request ends, for any
  reason, the runner answers a question still held for it `cancelled` and drops it. So an Allow that comes too late finds no question and
  nothing runs, an app that was told "failed" never has the tool run behind its back, and the model's own asks are not blocked by a
  stale one. The runner holds one question per ferret, so while one app ask is held a second concurrent app call (or a model ask) is
  refused `invalid params` and the app sees the one fixed refusal; nothing queues.
- **The agent's home is writable by the model.** Bash runs as the owner in both modes, so a prompt-injected ferret can rewrite
  `apps/<sha>.json`, the file that records which MCP server served an app. Before the server was bound that would have sent an
  app's calls to a different connected server than the one its `AppRef` and the sheet name. Now the daemon sends the server from
  the runner's own record of that app (which the model cannot write) and the agent compares it with that file, so a rewritten
  file makes the call **refuse**, never reach another server. It also cannot add an app or change an app's HTML: the stored
  record and the hash stop that. What remains is a ferret that can still make its own calls fail.
- **A refusal is one fixed sentence.** The agent's answer to a call it will not make (not allowed, not its app, the MCP server's
  own refusal) never carries the server's text or an argument, so the page can show only that it did not happen.

## A key that expires: the ChatGPT sign-in's renewal

A launch whose key is a Sign-in-with-ChatGPT access token (an hour's life) says so in its provider plan: `renew: "chatgpt"`, written
by the daemon from the login's kind, one word and no value. On a `401` before any reply the provider adapter asks `renewKey()`
**once**, and sends the same request again with the answer. The call is composed by `fy acp`'s slim root, which may import the
sign-in's client where this plugin may not: it posts `{variable: "OPENAI_API_KEY"}` to `/v1/ferrets/<own id>/chatgpt/token` with the
ferret's own `fys_` credential as the bearer, and that credential never leaves the slim root's transport (the agent does not hold
it). The route decides again whether this launch would bind that variable to a ChatGPT login (harness, login kind, binding), so a
plan edited to say `renew` gains nothing. The fresh key is held in memory only: it replaces the key the next call starts with,
and is masked in every tool's output (strict tools, free mode's bash, MCP output) like the first; it is never logged, journaled, put in a tool's environment or in an error. Any other answer
(a refusal, a sign-in that must be redone, a limit, a daemon that is away) gives no key and the person sees the provider's own 401.
`chatgpt` is **not** in the harness's `accepts` yet (the approved sign-in button and the plan notices come first), so no ferret
carries the marker today.

## The last step may not call a tool

The loop hands every mode its own step limit (`PrepareCallInput.maxSteps`). On the last allowed step strict mode adds its
MAX-STEPS reminder and returns `toolChoice: "none"`, which the wires send **to the two first-party APIs only** (`api.anthropic.com`, `api.openai.com`; `tool_choice` `none`, the tools
stay declared so the cached prefix is unchanged), so a model that would rather call one is told, and made, to answer in text.
A compatible service (DeepSeek, GLM, MiniMax, a local server) may answer that field with a 400 or ignore it, so it is never sent
there; the reminder still reads the same and the turn loop's own step cap ends the turn if the model calls a tool anyway.

## Strict tools: what bash sees, what output shows

The strict mode's ten tools (`agent/tools`) are OpenCode's. Output is bounded to 2 000 lines / 50 KiB, with the full text
spilled to `<FY_AGENT_HOME>/tool-output` (mode `0600`).

- **bash gets no credentials.** Its environment drops every named secret (`secretEnvNames`, the provider key variable) AND every
  name that looks like a credential (`*API_KEY`, `*_KEY`, `TOKEN`, `SECRET`, `PASSWORD`, `CREDENTIAL`), even when the mode
  hands in an explicit environment. The ferret's own credential (`FY_SESSION_TOKEN`, `FY_SESSION_BOARD_CAPABILITY`) is the one exception: it stays, so `fy`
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

## Free mode: one bash tool

The free mode (`agent/modes/free`) is the Freehand port: ONE tool, `bash`, run as `bash -c` (no login profile) in the session's folder with its output
kept in `<session>/log/outputs/t<turn>_c<k>.txt`. The model reads and edits its own `transcript.json`.

- **bash gets no credentials, and masks what it shows.** Its environment drops the provider's variables, the daemon `FY_TOKEN` AND every
  name that looks like a credential (`*API_KEY`, `*_KEY`, `TOKEN`, `SECRET`, `PASSWORD`, `CREDENTIAL`), exactly as strict mode's bash
  does (one rule, `agent/tools/mask.ts`, shared by both modes). `FY_SESSION_TOKEN` stays, so `fy` works from a command. The agent
  process still holds the provider key, and a command can read it (`env`, `/proc/$PPID/environ`), so the SAME masker replaces the VALUE of
  every dropped variable and of the session token with `[redacted:NAME]` in the result, in the output file (a command’s stdout and stderr come back through
  pipes and are masked as they are written, so a job it leaves running that writes later is masked too) and in every `fy-mcp` answer, before the journal, `transcript.json` or the chat see it. Declared gap:
  masking stops ACCIDENTAL leaks only: a model that wants the key can still encode it (base64, split), because the agent must hold it to call the provider.
- **`transcript.json` over 16 MiB is not loaded.** The size is read from the open file (fstat) and at most that many bytes are read; the last-good copy has the same cap and the anchor a 4 KiB one; a larger file would exhaust the agent's memory-capped slice
  and a resume would crash-loop. The mode says so to the model (`[harness] transcript.json is N MB, over the 16 MB limit; not loaded,
previous transcript used`) and uses the loop's history, which then rewrites the file.
- **The agent core wires it.** `runAcpAgent` passes the shell environment and the names to mask as `shellEnv` / `secretVars` on the deps given to `freeMode`; an explicit option still wins.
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
