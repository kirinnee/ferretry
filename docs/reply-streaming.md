# Reply streaming

**A harness that can stream its reply shows the reply growing in the chat, and voice speaks finished lines while it
grows.** A harness that cannot stream shows the reply when its transcript has it, as before.

Owner order, 2026-12-17: "those that can stream, should stream".

## Where the words come from

| Harness                     | Source                                                                                                                                                | Why                                                                                                                                                                                                                                                                                               |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ACP (Ferretry harness, dsh) | the agent's own message chunks, held in memory until the message ends                                                                                 | native, every chunk                                                                                                                                                                                                                                                                               |
| Antigravity                 | the ACP chunks of `agy acp`, using the host login linked in place; `channel: typed` keeps the pane with no draft                                      | agy streams over ACP (agy 1.5.32: 10 chunks about 0.12 s apart on a 15-line reply); the private-HOME host-link path completed a live authenticated turn                                                                                                                                           |
| Kiro                        | ACP chunks when its runtime channel selects protocol (a default runtime needs `trustWorkspace: true`); none on the pane                               | measured streaming on 3.11.1 (9 chunks about 0.25 s apart); a default runtime stays on the pane while `trustWorkspace: false`                                                                                                                                                                     |
| Copilot                     | **ACP chunks** (`copilot --acp`) when its runtime says `channel: protocol`; **by default** the `assistant.message_delta` pieces in its `events.jsonl` | the ACP route streams every delta (575 chunks over 14.8 s, first at 0.06 s, measured), but its GitHub sign-in has never run live, so it is opt-in, and its ACP route shows no folder approval (the pane keeps Copilot's own); the pane route writes the same deltas to the file it already writes |
| Claude Code, Codex (Normal) | the harness's own reply as its TUI paints it in the pane (a **pane draft**)                                                                           | their transcript files get a message only when it is finished                                                                                                                                                                                                                                     |

Measured 2026-12-17 with a fake model streaming ~3.7k characters over ~15 s: the Claude Code TUI painted text 0.42 s after
Enter and repainted about every 0.55 s; Codex painted at 0.32 s and repainted about every 0.1 s; both transcript files got
the reply only at ~15 s. Running either harness in a structured streaming mode was rejected: it gives up the interactive
pane, approvals and the queue.

A pane draft is a masked capture of the ferret's pane (`Runner.replyPane`: the screen and at most 400 lines of scrollback,
held 150 ms so any number of readers cost one capture), read by the harness's own pure parser: the last assistant block after
the last user prompt, never a tool call, with the TUI's hard wraps re-joined where it had to wrap. Anything that is not the
assistant's words is skipped: Claude's tool headings and status rows, in the forms measured on 2.1.353 and no
others. A tool block is read by how it OPENS, never by counting its parentheses or quotes: a row that begins `Name(` with a name
of capitalised words (`Bash(…)`, `Fetch(…)`, `Web Search("…")`, `Read Notebook(…)`) or `server - tool (MCP)(` is a tool heading, and
from that row on nothing of the block is words, however the heading wraps, closes or is cut, and whatever quotes it holds.
**A block that holds a `⎿` result row is a tool's and has no draft at all**, whatever its heading says: Claude heads a running call
with the call's own description (`Listing project directory · 2s`), which reads like a sentence, and blinks its `●` about every
0.6 s, so the same call is a block of its own in one frame and rows under the finished words above it in the next. A
`Name(` heading with no `⎿` row yet and its `●` blinked off is an indented row under the words above it, which keep showing.
Claude's own news drawn with a reply's marker (`Background command "…" completed (exit code 0)`, `Agent "…" finished · 4s`,
`2 background agents launched`) is no draft. The row right above the composer is Claude's own notice (blank, `⚠ …`, `◐ medium · /effort`) and is never read. When unsure there is
no draft: the final reply still lands from the transcript, so a missed draft is the old behaviour, never a wrong reply.
A status row is dropped alone and the words around it stay: a live group (`Searching for 2 patterns… · 2s…`,
`Reading 2 files…`), a collapsed group (`Searched for 2 patterns, read 1 file · 3 failed`: the measured verbs and counted
nouns only), thinking, live or folded (`Thinking for 12s, running 1 shell command…`, `Thought for 2s, read 1 file`), `Waiting · 7s`, `Calling deploy…` and the `(ctrl+o to expand)` row. A plain sentence is words even when it
starts like one (`Found 3 viable options`, `Reading the config carefully…`, `See (1) below`). A `Name(` heading
ends the block's words: what follows it is the tool's own output. **Known gaps**: a reply paragraph that begins like
a call (`String(value) handles a literal " correctly`) shows no live draft, and the words after it in that block are not
shown either; a reply that quotes a `⎿` row loses its live draft from there on; the final reply is unaffected. Not drawn as a tool block (shown as words, not measured): a heading whose
opening parenthesis is on the next row, and a tool name that starts lowercase or holds a dot or hyphen (an MCP server or
plugin tool shown without the `(MCP)` suffix). (`4 tools · WebSearch ×4` is the chat's own group label,
never a pane row.) Also skipped: Codex's work cells (a `└` or `│` row, a diff row, an `(+N -M)` edit heading),
an approval overlay (`Would you like to …`, or a choice open in the composer) and the `Worked for` row that ends a turn,
indented or ruled. It is offered only while the turn runs. It is `covered`, and so not offered, once the transcript's newest
assistant text opens with the draft's first 60 letters and digits (a draft shorter than 60 is covered only when it equals
that whole text, so a new short block that merely starts like the landed one is still drafted). Its id is the turn's start
plus how many assistant messages the transcript already holds, so the next block is a new draft. **The screen may be older
than the transcript** (replies landed after it was painted), so under a new id the words are offered only once they are
none of the 8 newest landed replies and not the beginning of one (`lookAtScreen`): a new reply that opens like a landed one
shows its live draft from the first word that differs. When the turn is not
known (no proved transcript, or its start is outside the tail read) there is no id and no way to tell a landed block from a
new one, so **no draft is offered** and the reply lands as it did before.

A pane draft is the TUI's rendering, not the model's markdown: hard wraps are re-joined and formatting marks may be gone.
It is only ever shown until the real message replaces it.

### Antigravity and Kiro

**Antigravity** and **Kiro** choose their runner once per ferret (Kiro: its runtime channel and the workspace-trust rule in **Kiro**, below). Antigravity is chosen from its runtime. A runtime file's `channel` key (`default`, `typed`, `protocol`) is resolved
by the one resolver (`resolveChannel`) when a NEW ferret is created: `protocol` is the ACP runner (`agy acp`, no pane), anything else
a pane. The answer is the ferret's own `runner` in its record, and every later launch, resume, message, draft and transcript read
follows that record, never the live setting: a ferret that started as a pane stays one, and a ferret created on ACP keeps its
runner whatever its runtime says later. An old `acp:` line in `harness-antigravity.yaml` is dropped when the file is read, with no
conversion. The one exception is Stop, which Ferrets reads as a property of the harness with no ferret to ask: Antigravity names it
for every ferret, so an ACP ferret keeps its Stop (`session/cancel`) and a default pane ferret gets Escape while its pane shows work.
Measured live (agy 1.5.32, 2026-12-18): Escape cancels a turn in the pane (`Interrupted · What should Antigravity CLI do instead?`,
back to the idle `>` prompt).

**Measured on agy 1.5.32** (host login, 2026-12-17; one sample each, not a benchmark): `initialize` 0.2 s, `session/new` 1.1 s. A one-word
reply came as 1 chunk (first text 2.4 s after `session/prompt`), a 12-line count as 2 chunks 0.02 s apart, and a 15-line reply as
**10 chunks about 0.12 s apart**, mid-sentence, after 5.4 s of thinking (answered at 7.6 s). So **agy streams over ACP**, which is the
fact the harness declares (`HarnessFacts.protocol`: `acp`, streams, a pane to fall back to).

**ACP is now offered by default.** The real kernel credential path was proved in a private HOME: the token linked to the host,
an empty unified-session marker, ACP initialization, a new session and one authenticated `OK` turn; the token stayed a symlink.
Logins mints fresh opaque capabilities for each creation and revive. The kernel links the host token and, when present,
the owner's existing onboarding record in place, never copying either or generating consent. A missing host token refuses
launch with one sign-in sentence; unshareable files fail closed. `channel: typed` keeps the normal pane route.

**The Live replies switch is read one way.** Runtimes' catalogue, Codex's draft provider and the OpenCode, Copilot and Antigravity launchers all call `liveRepliesOn(kernel)` (`@ferretry/core-ferrets/contract`, next to `REPLY_DRAFTS_KEY`): the applied `streaming` entry in the kernel's plugin inventory, absent or off meaning off. With it off, a `default` runtime of OpenCode or Antigravity launches Normal (the pane) for a new ferret, as Settings says; an explicit `protocol` stays chosen. Copilot defaults to Normal either way, so the switch does not move it.

**Kiro** has an ACP mode (`kiro-cli acp`, documented at kiro.dev/docs/cli/acp, streaming `agent_message_chunk`, `session/load`,
`session/set_config_option` for `model` and `effortLevel`) and it **streams: measured live** on kiro-cli 3.11.1 (2026-12-17, the host's
login, one prompt): a 1047-character reply arrived as 9 chunks about 0.25 s apart, the first at 1.46 s. Kiro declares that as
`HarnessFacts.protocol` (`streams: true`, with a pane to fall back to), so **the route is its runtime's `channel`, not an `acp` switch**:
`harness-kiro.yaml` has no `acp` key any more (a leftover line is dropped on read, never converted; set `channel: protocol` on the
runtime instead). A NEW ferret whose runtime resolves to the protocol is created on ACP when it explicitly asks for `protocol`, or when `trustWorkspace: true` permits the default; the choice is the record's own `runner`, so a ferret never changes route when the runtime's channel
changes later. The runner's launch guard cannot pass `--agent-engine=v3` or `--workspace-trust` (the engine comes from a
`acp.agentEngine` setting and the folder is trusted, Kiro's documented ACP default). With `trustWorkspace: false`, a `default` runtime stays on the pane; only an explicit `channel: protocol` selects ACP. Both routes pass the [repository files approval](repo-trust.md) before starting. Over the pane Kiro has no readable conversation,
so it cannot stream; a pane draft for it would need a working Kiro TUI to fixture, which is out of scope. **The Replies view says so too:** the resolver cannot see `trustWorkspace`, so for Kiro the view words the default as conditional (`defaultCondition` on the choice): the two choices read "Live (default when trusted)" and "Normal (default otherwise)", with the line "Kiro starts Live by default only when its workspace is trusted (trustWorkspace); otherwise it stays Normal." **While the key is left out (the default), neither choice is shown as picked** — the default is its own state, so a click on Live or Normal is always a real choice: Live writes `channel: protocol` (always Live), never the default. `fy runtime show` prints the same conditional line, never "Live (default)".

**OpenCode** (`opencode acp`, OpenCode 2.4.5) **streams: measured** against a fake OpenAI-compatible endpoint (a 3445-character reply as 138 chunks
over 14.9 s, the first at 0.18 s), so it declares that as `HarnessFacts.protocol` (`streams: true`, with its pane to fall back to) and **the route
is its runtime's `channel`**. **Its default is Live** (owner, 2026-12-20: "those that can stream, should stream"): a runtime left on `default` runs `opencode acp` while Live replies is on, and `channel: typed` (the Normal switch in Settings › Runtimes › Replies, or `fy runtime set <name> --channel typed`) keeps the pane. The launch and the Replies view call the same `resolveChannel`, so the view says what runs. A NEW ferret whose runtime resolves to the protocol
is created on the ACP runner, which runs `<opencode> acp` through the same wrapper, private home and child environment as the pane (the login's
environment, a BYOK key included, reaches it the same way and is never copied or printed); a `typed` runtime keeps today's pane, argv unchanged.
The choice is the record's own `runner`: a ferret never changes route when its runtime's channel changes later. The route is read from the runtime's own `channel` key through Runtimes' cached narrow `channel(id)` read (no catalog build, no credentials or tool discovery) and
`resolveChannel`, so it never depends on how loaded the machine is; a read that fails throws and Ferrets stamps the pane and says why. Over ACP the transcript and
usage are the runner's own `acp-v1` record and the reply draft is the runner's; a pane ferret keeps the session-export reader and has no draft.
**Declared GAP, folder trust (owner rule A703, W1d gate):** OpenCode has no folder-trust step and runs with its cwd = the work folder. It merges a project
`opencode.json(c)` up to the git root and the project's `.opencode/` (agents, commands and plugins, which are JS/TS it executes), and the wrapper does not
disable project config. This is the same exposure as the pane, now also on the ACP route, and OpenCode is not yet in the W1d gate table, so nothing gates it.
**Declared GAP:** after a daemon restart an ACP ferret with no ACP record yet reads the pane's session export, and right after a start `port.session()` can still be empty, so
that start records no `harnessConversation`. **Declared GAP:** an ACP OpenCode ferret has no Stop yet (a harness names Stop for every ferret, and OpenCode's pane has none today, so naming
one would change the pane); OpenCode's ACP `session/resume` was not run live here.

## Live or Normal, per runtime

**A runtime's `channel` says whether its ferrets are talked to over the harness's own streaming protocol (Live) or by typing into the pane (Normal).** It is one key in `config/runtimes/<name>.yaml`: `default` (left out), `typed` or `protocol`. The Replies control on Settings › Runtimes › the runtime writes it (`fy runtime set <name> --channel <way>` does the same).

Only a protocol that was **measured to stream** is ever offered. A harness declares that as data (`HarnessFacts.protocol`: kind, `streams`, `typedRoute`, one evidence line); `resolveChannel` (`packages/plugins/runtimes/contract/channel.ts`) is the one place that decides:

| Asked      | The harness's protocol             | Live replies | Runs on                                                                                            |
| ---------- | ---------------------------------- | ------------ | -------------------------------------------------------------------------------------------------- |
| `typed`    | has a normal route                 | any          | typed                                                                                              |
| `default`  | streams, has a normal route        | on           | protocol (typed when the harness says `defaultsTyped` or `defaultChannel: typed`, such as Copilot) |
| `default`  | streams, has a normal route        | off          | typed (nothing would stream)                                                                       |
| `protocol` | streams, has a normal route        | any          | protocol (an explicit ask beats the global switch)                                                 |
| any        | none, or does not stream           | any          | typed; the reason is said when `protocol` was asked                                                |
| any        | the protocol is its **only** route | any          | protocol, never typed                                                                              |

| Harness          | Protocol              | Streams (measured 2026-12-17)                                                                                       | Control shown                                                                        |
| ---------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Codex            | app-server            | yes: 628 deltas over 16.6 s, first at 126 ms                                                                        | Live (default while Live replies is on) / Normal; resumes always Normal              |
| Claude Code      | none                  | n/a                                                                                                                 | one line: shows live text from its screen, nothing to switch                         |
| Ferretry harness | ACP, the only route   | yes: 139 chunks over 14.7 s                                                                                         | one line: replies always stream live                                                 |
| dsh              | ACP, the only route   | **no**: one chunk, the whole reply at the end                                                                       | one line: sends its reply when it is finished                                        |
| OpenCode         | ACP                   | yes: 138 chunks over 14.9 s, first at 0.18 s                                                                        | Live (default) / Normal                                                              |
| Antigravity      | ACP (`agy acp`)       | yes (agy 1.5.32): 10 chunks about 0.12 s apart on a 15-line reply; authenticated private-HOME host-link path proved | Live (default) / Normal                                                              |
| Copilot          | ACP (`copilot --acp`) | yes: 575 chunks over 14.8 s, first at 0.06 s, GitHub Copilot CLI 1.0.121 on a fake BYOK endpoint                    | Live (no folder approval prompt) / Normal (default): keeps Copilot's folder approval |
| Kiro             | ACP                   | yes: 9 chunks over about 1.9 s                                                                                      | Live (default only when the workspace is trusted) / Normal                           |

A harness with nothing to switch shows **one plain line and no choice, never a disabled Live**. Codex defaults to Live while Live replies is on; turning it off makes a default runtime Normal. Choosing Normal writes `typed`; an explicit `protocol` stays chosen even with Live replies off. The login and spend settings stay the same.

**Copilot** is the first harness whose launch reads it, and **its default stays Normal (the pane)**: ACP skips Copilot's native folder approval (owner rule A703), so Copilot declares `defaultsTyped` and only an explicit `channel: protocol` runs `copilot --acp`. On a `default` Copilot runtime, with Live replies on, a NEW ferret still runs the pane with argv byte-identical to before. A NEW ferret on a runtime whose channel is `protocol` is stamped with the ACP runner (`Harness.runnerFor`, asked once at creation; it reads only that runtime file's `channel` and Live replies, never the whole catalog) and runs `copilot --acp` over stdio with no pane — the same wrapper, private home, login environment and safety flags as the pane. A ferret keeps the runner its record names, so changing the channel later never moves one. Its transcript, usage and reply drafts come from the ACP runner; a pane ferret keeps reading `events.jsonl`. **The Replies control writes the key** for Copilot and for every harness that declares a protocol with a normal route (OpenCode included once it does): the write edits only the `channel` key and keeps the file's comments. A harness with no protocol, or whose protocol is its only route, still has no control and a write is refused. Not yet measured: a real GitHub sign-in over ACP.

**Declared GAP (folder trust, owner rule A703, W1d gate):** `copilot --acp` showed **no folder-trust dialog**, so the ACP route effectively trusts the work folder and loads that folder's own instructions, hooks and agents (`.github/…`) with no prompt. The pane route stops at Copilot's own "Confirm folder trust" dialog for a person to answer; nothing pre-trusts the folder. Copilot is **not yet in the W1d gate table** (docs/harness-dialogs.md), so nothing proves a person agreed to the ACP route's implicit trust. This is why the ACP route is opt-in and not the default: **Copilot's default stays Normal (lead decision, 2026-12-20)** until its surfaces join the repository gate, because flipping it would silently remove the only approval before repository hooks run. **The Replies view says so:** Normal reads "Normal (default): keeps Copilot's folder approval" and Live reads "Live: no folder approval prompt" (`choiceNotes` on the choice). An explicit Live stays available. Like Kiro and OpenCode, Copilot fixes its runner when an agent is created, so the note under the choices says a change applies to new agents only (`newAgentsOnly`).

**Built.** The production Codex link supplies reply drafts from app-server deltas and sends messages through `thread/queue/add` and `thread/queue/start`. Its Codex-specific stop port interrupts the exact active turn; the shared harness Stop action still uses Escape. A new Codex conversation follows its runtime's resolved channel. Resumes and revives use Normal to enforce the current permission policy (see below). ACP harnesses choose their runner at creation (with the harness-specific guards above).

## The Codex route

**A Live Codex ferret runs one `codex app-server` in its own pane, and its TUI joins it with `--remote`.** The production daemon joins as a second client for drafts, send and Codex-specific stop, sharing one connection per proved launch thread.

**Folder and command approvals (A703).** Both production routes pretrust the work folder through `codexProjectTrustOverride` (`packages/plugins/codex/daemon/lib/fixed-layer.ts`); Ferretry's [repository gate](repo-trust.md) approves its executable files before either launch. The Codex surface is defined in `packages/plugins/mcp/daemon/lib/repo-files/surface.ts`: `.codex/rules/*.rules` are gated, while repository hooks still require Codex's own hook trust, which a ferret never grants. On 0.170.0 with isolated homes and a fake model, production Normal and Live both reached the composer without a folder prompt, and both displayed the same escalated-command approval. Raw Codex without Ferretry's flags showed folder trust only on Normal; that is not either production launch.

```text
pane (supervisor, tmux)                     daemon (P6/P7)
  sh fy-pane.sh ──forks──▶ codex app-server  ◀──── codex app-server proxy --sock <home>/fy/app.sock
                ──forks──▶ codex --remote unix://<home>/fy/app.sock   (the TUI)
```

- **One app-server per ferret**, started by the pane's own shell with `--listen unix://<ferret CODEX_HOME>/fy/app.sock` (folder `fy/`, mode 0700; its log is `fy/app-server.log`, never the pane). The shell supervises both children. On exit or HUP it sends TERM, waits at most one second, then sends KILL and reaps them. The pane-death SIT starts a slow turn before killing the pane.
- **One launch builder.** The TUI argv is the same `buildCodexLaunchArgv` every Codex launch uses, with `--remote unix://…` on a new Live conversation. The server gets that argv's `-c` overrides and nothing else of it, so the model settings, permission, project trust, MCP servers and the `ferretry` tools server (`-c mcp_servers.ferretry…`) are the TUI's, from one place. Each value in the pane's script is quoted for `sh` one by one; nothing is spliced.
- **The script is a file, not command-line text.** `fy-pane.sh` in the ferret's own Codex home (mode 0600), written fresh before every protocol launch (a revive whose conversation is not found is a new start, so it writes one too), so the living line reads `sh …/fy-pane.sh` and a search by name (`pkill -f wait`) no longer meets the script's words. The shell reads it whole before its first command, so a later change to the file cannot change a running ferret. When it cannot be written, the script goes on the command line as before and the daemon's log says so; a file the ferret left there is never run.
- **Bounded wait.** The shell looks for the socket every 0.1 s for at most 10 s. A server that dies, or never opens it, ends the pane with one sentence and the last lines of its log, and the launch is refused. An existing socket is probed with the Codex proxy first. A successful or timed-out connection refuses the launch; only a failed connection permits removing the stale socket.
- **A typed runtime is untouched**: its argv is byte-identical to a launch that was never told a channel (a golden test), and the launch record names the channel it ran on (`channel` in `CODEX_LAUNCH_SETTINGS`, not a fingerprinted section).
- **The thread's identity moves to the server.** A TUI joined to a server refuses `--add-dir` ("is not supported with --remote") and any `sandbox_workspace_write.writable_roots` of its own, so the correlation root (`<home>/codex-correlation/unreachable`) is given to the SERVER as `-c sandbox_workspace_write.writable_roots=[…]`. The thread it starts writes it into `session_meta.runtime_workspace_roots`, exactly as `--add-dir` did, in a sandbox that grants nothing too (measured). The effective configured roots (settings document, then command-line overrides) and settings `--add-dir` paths are merged with the correlation root on the server. Workspace flags are removed from the remote TUI. Both attached `-cKEY=value` and separate `-c KEY=value` overrides reach the server.
- **The link tells a gone server from a quiet one.** The `proxy` child does **not** close its output when the server behind it is killed (measured), so the link pings every 5 s and drops a connection that heard nothing for two intervals; it then reconnects with a gap marker and a fresh snapshot.
- **Approvals stay on the TUI**: the link never answers a server request.
- **Declared GAP: resume and revive always use Normal, including an explicit Live runtime.** Codex 0.174 refuses permission overrides on `resume --remote`. Its app-server restores a saved thread's permission settings ahead of server startup config, so startup flags alone cannot enforce a machine's move from `skip` to `auto`. Until remote resume can enforce the current policy before accepting input, the production lifecycle falls back to the Normal TUI with current explicit approval/sandbox flags and records `channel: typed`. The same conversation and home are kept; Live replies can still show the Normal pane draft. Settings Replies and `fy runtime show` say "Live for new conversations; a resumed conversation runs Normal." Lifting this gap requires a protocol resume that explicitly supplies the current approval/sandbox policy, verifies it before either client accepts input, and passes the pinned skip-to-auto approval regression.

Measured on the pinned codex-cli 0.174.0, a fake model, a private tmux server, `tests/realworld/protocol-launch.test.ts`:

| #   | Question                                                        | Result                                                                                                                                                                                                                                                                                                                                                           |
| --- | --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M10 | Does `codex queue` still land for a `--remote` TUI?             | **Yes.** `Queued message … for thread …`; the turn ran, 160 `item/agentMessage/delta` reached the link, the reply is in the rollout.                                                                                                                                                                                                                             |
| M11 | Does Escape in the `--remote` TUI interrupt the shared turn?    | **Yes.** The link saw `turn/completed` with status `interrupted`.                                                                                                                                                                                                                                                                                                |
| M12 | The app-server dies (SIGKILL) while the TUI lives               | The link reconnects on the same socket. TUI recovery varied: a prompt ran after restart in one run, but a repeat submitted no prompt within 8 s. Automatic TUI recovery is not guaranteed; relaunch may be needed. **A turn cut by server death was not measured**: the restart checks killed an idle server. Escape interruption was measured separately (M11). |
| M13 | Do the TUI's flags reach the thread?                            | `--model`, `--ask-for-approval`, `--sandbox` and `-c` are accepted; the rollout's `turn_context` shows the model, `effort: low`, `approval_policy: never` and the danger-full-access sandbox. `--add-dir` and `writable_roots` are **refused** over `--remote` (see above), so the server declares them.                                                         |
| —   | A managed `app-server-daemon/` folder beside the pane's server? | **None** under the home after a run.                                                                                                                                                                                                                                                                                                                             |
| —   | Pane killed                                                     | Supervisor, TUI and server before; the SIT kills the pane **mid-turn** and requires **0** matching processes after.                                                                                                                                                                                                                                              |
| M16 | macOS: socket path, `sh` launcher, proxy                        | **Not measured** (this host is Linux).                                                                                                                                                                                                                                                                                                                           |

A box whose sandbox cannot make user namespaces (bubblewrap) cannot start the app-server in `workspace-write` (it exits with Codex's own sentence, now shown in the pane); that is the same sandbox a typed TUI needs.

## The wire

`GET /v1/events?sessionId=<id>&draft=1` adds `draft` frames to a session's own stream
(`SessionReplyDraftSchema`, `packages/core/ferrets/contract/view/session-live.ts`):

- `{ kind: 'draft', draft: { sessionId, id, turn?, at, from, text } }` — from character `from` on, the draft is `text`. The
  first frame a socket gets for an `id` has `from: 0`. A reader applies it with `applyDraftPiece`; a piece past what it
  holds means it missed one, and it waits for the next `from: 0`. `turn` (optional) names the turn the block belongs to: every
  block of one turn shares it and a new turn has a new one (Claude Code and Codex send it; a harness that cannot tell omits it).
- `{ kind: 'draft', draft: { sessionId, id, at, end: true } }` — that draft is over.

A draft frame is not a journal event: nothing is stored and nothing replays. At most one burst of frames per 150 ms per
socket. Characters are UTF-16 code units (JavaScript `length`) everywhere:

- **One frame carries at most `SESSION_DRAFT_PIECE_MAX_CHARS` (8 000).** A session stream sends a text frame as one sealed
  record and closes the whole stream on an oversize one, so the daemon splits a longer piece into consecutive pieces.
- **A whole draft holds at most `SESSION_DRAFT_MAX_CHARS` (65 536).** Past it the daemon ends the draft and the final
  message lands as before.
- **`end` goes out once** for the id the socket last got, when the harness has no draft, the id changes or the turn
  stops working.
- **Mask before you cut.** The daemon masks the whole draft with its redaction, then holds back any trailing run that
  could be the start of a secret value until it is complete; at the end it is never sent, because the final message
  carries it, masked. Sending the cut first would hand a reader a secret's prefix before the mask could cover it.
- **Only the reply.** A pane draft carries the reply block the transcript will hold, never other pane content, so a
  device that may read the chat learns nothing it would not read there.

A harness offers drafts through the optional `Harness.replyDraft(ferret, signal)`: the whole draft so far and a stable id,
asked only while a `?draft=1` reader watches a working turn. An ACP source holds back its own runner-only secret values
(an MCP server's env and headers, which the daemon's redaction does not know): a trailing run that may be the start of one is
cut from the draft until the value is whole and masked, while the daemon's hold-back covers the vault's values. Its id names
the agent's life as well as the block, so the first reply after a restart or resume is a new id.

## The chat

The app applies pieces where the socket is (one held text per draft id) and hands the whole text to whatever draws or
reads it, so a reader that joins mid-draft never needs a `from: 0` of its own.

The draft is drawn as the last assistant message until the transcript holds a message that **covers** it: an assistant
message after the turn's last user message (or a send of theirs still landing) that the chat did NOT already hold when it first
held the draft, that no other draft covered, and whose text, reduced to lowercase letters and digits (a link's address and a
fence row's marks and language are left out first: a terminal draws neither), starts with the draft's
first 60 such characters (a draft with fewer than 60 is covered only by a message that reduces to exactly the same text). The draft
goes in the same render the real message appears, so there is no duplicate, no
flicker and nothing lost.

**A held spoken turn and a draft.** A spoken send the harness holds (native inline, native file, revive, or Ferretry's own
queue) trails the conversation until the harness takes it up. Only a draft of a turn AFTER the one the send was held in proves that, and only for a send still
travelling (sending or queued): the next block of the SAME turn, and a draft after a settled (cancelled or timed-out) note, take
nothing up. The chat remembers the turn a send was held in when it first sees the send pending, and only when it has seen a
draft of the current turn (no later user message since). When it has not (a turn that opens with a tool and has written no text
yet, or a reload in the middle of a turn) that turn is UNKNOWN and no draft takes the send up: it trails until delivery evidence
or the echo. The same holds when the person's own direct message (one the harness does not hold) is still travelling and not yet echoed:
it already opens a new turn the chat cannot see, so a send held after it has an UNKNOWN held-in turn too. "Has a user message arrived since" is judged on the rows as DRAWN (the person's own delivered send wears its echo as `send:<id>`), because the remembered draft's row ids are drawn ids. A draft that names no turn keeps the older rule: any new draft takes the oldest held send up. The anchor is chosen
once, kept in draw memory and persisted on this device until the echo lands.

A draft that ended and is never covered (an interrupted turn) goes once the machine was heard for 10 s after its end or when the
next user message appears. Time the line was dead does not count: its message could not come then. So one silence between two frames counts as 5 s at most. It also goes when a newer reply appears that did not match its words, unless that reply is another
draft's or was already on screen when the chat first held this one.

**Words once shown stay until their message replaces them, in the same place:**

- **The next block starts first.** When the stream goes on to the next block of the same turn before the transcript brings the
  message of the one before it, the earlier draft stays above the new one, by the same rules as an ended draft. Such a row, and a
  draft whose stream dropped, is drawn and not offered to other plugins: it can lack its last characters, and Voice would take it for finished. Its message,
  when it comes, is what Voice reads.
- **The person's own message is late.** A message the daemon has proved delivered, but whose transcript row this device does
  not have yet, is what the next draft answers, typed or spoken: that draft, and the turn's later blocks, are drawn below it.
- **The stream drops.** The draft stays on screen. The reopened stream names it again from its start (`from: 0`), or says nothing
  about it for 2 s after its first frame, and then it ended while the stream was away. The person's next message in the
  transcript also ends it. Only a refusal clears it at once.

## Voice

The message that covered a draft is the same row on screen as the draft, redrawn in place: a new row would show its raw
text until it is read. The first words of a draft do show as raw text for a frame or two, in the type of the read document. It carries the draft's row id as its `speechId`, and Voice's reader keys every row by
`speechId ?? id`. So the `<voice>` lines a draft closed are spoken while it grows, and the real message does not speak them
again. The unclosed answer is said once at turn end, as before (`docs/voice/reply-voice.md`).

The machine-side tail speaker (`startTailSpeak`) is still not connected: it needs a tail host that does not exist yet.
While the chat is open, the phone path above speaks the draft.

## The switch

Live replies is a plugin: **`streaming`, shown as "Live replies", on by default** (a plugin is on unless
`config/plugins.yaml` says off). It owns the policy over a draft: masking before cutting, the cap and one shared ask per
ferret. Ferrets owns the rest: the `?draft=1` flag, the sampler, the per-socket diff and the read of the harness.

- **Where to switch it.** `fy plugin off streaming` / `fy plugin on streaming`, or the line `streaming: off` under
  `plugins:` in `config/plugins.yaml` (person-only; turning it on again is held for the owner, like any plugin). The daemon
  picks its plugins at boot, so the change takes a restart (`fy plugin` does it). In the app, Settings › General ›
  Plugins has the Live replies row: the page says "Restart to apply" and offers Restart now
  (`docs/design/plugin-system.md` §4.4).
- **Off is today's behaviour exactly.** Ferrets offers the hook `ferrets.reply-drafts` and the plugin fills it; with no
  provider a `?draft=1` stream starts no sampler and sends no `draft` frame, and no harness's `replyDraft` is ever
  called, so no pane is captured for a draft. A reply appears when the transcript has it.
- **A runtime's own switch** (Settings › Runtimes › the runtime › Replies, or `channel:` in its file) decides Live or Normal for new Codex conversations. Resumes and revives always use Normal until the permission gap above is closed. The global switch only moves what `default` means.
- **Voice follows the switch.** Voice speaks a draft's closed lines early only because the draft row exists; with no
  draft row the voice reader sees only the transcript's message, as before.

## Mask before you cut

The plugin masks the whole draft with the daemon's redaction, then holds back the trailing characters that could be the
start of a secret value (`RedactionScope.heldBack`, the Vault's: the last 11 characters, and more when the matcher's
anchor sees a longer prefix of a value). A prefix shorter than 12 characters cannot be recognised without a hash of it, so
a draft never shows its last 11 characters until more text arrives; the final message carries them, masked. A redaction
that cannot say what to hold back sends no draft.

## One ask per ferret

The plugin shares one harness ask per ferret across every reader (within 150 ms). That ask runs under its **own** abort signal,
handed to `Harness.replyDraft` through `read(signal)`: it is aborted when it is given up (still unanswered after 5 s, so a
hung pane capture never stacks a second ask behind it) and when no reader still waits on it. One reader's socket closing only
ends that reader's wait. A ferret nobody has asked about for 60 s is forgotten, so the table follows the ferrets being read.

## Status

Built: the wire contract, the `Harness.replyDraft` member, the daemon's `draft` frames (`?draft=1`, sampled every 150 ms
while a turn works, diffed per socket, split into frames of at most 8 000 characters, `end` once per id), the Live
replies plugin with its switch, the ACP drafts (`AcpApi.draft`, served by the Ferretry harness and dsh;
Antigravity only for a ferret created on the ACP runner, and Kiro when its runtime channel and workspace trust select ACP), the pane
drafts for Claude Code and Codex (the runner's `replyPane` capture, one pure parser per harness, `replyDraft` in both
harnesses), the Copilot source (it tail-reads the last 256 KiB of the proved `events.jsonl`, skipped when the file has
not moved, and drafts nothing when a block began before that window), the chat's draft row, the `covered` rule and
`speechId` on the covering message (Conversation `app/chat/reply-draft.ts`), and Voice keying every row by
`speechId ?? id` (reader and reply picker), and the Codex protocol route (the app-server in the pane, the TUI joined with `--remote`, the production link supplying drafts, send and Codex-specific stop, selected at every launch from the runtime's channel). Codex defaults to Live while Live replies is on and offers Normal per runtime.
