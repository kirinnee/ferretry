# Google Antigravity CLI (`agy`) harness

The Google path for the owner's personal AI Pro/Ultra plan (runtimes plan D1; `agy` replaced `gemini` for subscriptions on
2026-06-18). Terminal CLI only: this plugin never touches the desktop IDE.

Read from antigravity.google/docs/cli (2026-11-28); the ACP route was run against agy 1.5.24 (below). **No ferret has run a real turn on it**: the CLI needs the owner's own
sign-in, which this PR stops in front of (!A653). Everything below marked _documented_ is the CLI's own docs; everything marked
_unproven_ waits for that first real run.

## The isolation answer: ONE machine sign-in, no per-ferret account

- **Sign-in** is the OS keyring (Apple Keychain, Linux secret-service over D-Bus, Windows Credential Manager) — _documented_
  (`troubleshooting`, `reference` `/logout`). It belongs to the logged-in user, not to a folder.
- **State** (settings, global instructions, MCP profile, skills, conversations) lives under `$HOME/.gemini/` — _documented_.
  **No variable or flag moves it**; no `AGY_*` home or config variable is documented (the only documented variable is
  `AGY_CLI_DISABLE_AUTO_UPDATE`).
- So per-ferret **account** isolation cannot exist. The plugin is honest about that:
  - the harness declares `signIn: 'machine'` (a kit fact on its runtime descriptor): Ferretry holds **no credential**, a runtime
    of it names **no login record**, and at most **one Antigravity runtime exists per machine** — a second is refused with
    "Antigravity signs in once for the whole machine … use runtime X instead";
  - the runtime row says "Signed in on this machine through agy", status "checking" (Ferretry cannot read the keyring);
  - a start that names a Ferretry login, or a sign-in file, is refused.
- Per-ferret **state** isolation uses a private `HOME` (`<agent-home>/home`) and `TMPDIR`. This keeps each ferret's
  instructions, MCP profile, settings and history apart and never writes the owner's real `~/.gemini`. It is _unproven_ (below).

## What it does

| Part           | How                                                                                                                                                                                                                                                                                                                                                                                                            |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| discover       | `agy --version` (first dotted number); the binary is `harness-antigravity.yaml` `binary`, else the pinned copy Ferretry installed (must print exactly the pinned version), else `which agy`                                                                                                                                                                                                                    |
| install        | ticking Antigravity downloads the pinned 1.5.26 tarball (`daemon/lib/release.ts`: size + our own SHA-256 checked before `tar` runs) from `storage.googleapis.com`; the vendor install script, `agy install` and any sign-in never run. Bump with `bun scripts/local/pin-agy.ts <x.y.z>`, which refuses unless the vendor manifest's SHA-512 matches. Nothing auto-updates (`AGY_CLI_DISABLE_AUTO_UPDATE=true`) |
| launch         | `env -u … HOME=<home>/home TMPDIR=<home>/tmp AGY_CLI_DISABLE_AUTO_UPDATE=true agy acp`: **agy runs as an ACP agent over stdio on the ACP runner (`plugins/acp`), with no tmux pane** — the same route dsh and the Ferretry harness take. The runner accepts only that exact shape and only the program and variables this harness registered                                                                   |
| autonomy       | `permissionMode: skip` (default) → the runner takes agy's one-time allow for every `session/request_permission`; `auto` holds each request for a person (the ACP permission prompt). `--dangerously-skip-permissions` is no longer used. Loosening is held for the owner                                                                                                                                       |
| model + effort | agy's own `model` and `thought_level` config options, set with `session/set_config_option` once the session exists (`modelChoice`: a typed full slug such as `gemini-4-neon-high` is split). A name agy does not offer is logged and agy keeps its default                                                                                                                                                     |
| instructions   | `<home>/home/.gemini/GEMINI.md` (agy's documented global context file)                                                                                                                                                                                                                                                                                                                                         |
| MCP            | `<home>/home/.gemini/config/mcp_config.json`, `mcpServers`; a remote server is `serverUrl`                                                                                                                                                                                                                                                                                                                     |
| settings       | `<home>/home/.gemini/antigravity-cli/settings.json`: no tips or survey, this work folder trusted                                                                                                                                                                                                                                                                                                               |
| resume         | the runner records the ACP session id (`harnessConversation`) and a relaunch calls `session/resume` (agy advertises `resume` and `load`; `resume` replays nothing)                                                                                                                                                                                                                                             |
| transcript     | Ferretry's own `acp-v1` record of the session (prompts, agent messages, tool calls, permissions, usage), read through the ACP port and masked as it leaves — the chat shows the conversation                                                                                                                                                                                                                   |
| streaming      | the agent's `agent_message_chunk` pieces are merged in memory by the runner; the live draft of a reply is served from them (`docs/reply-streaming.md`, once the ACP draft source lands)                                                                                                                                                                                                                        |
| not a pane     | there is no terminal to attach to: the Console tab reads "Agent process", as for dsh. See "What the ACP route changes" below                                                                                                                                                                                                                                                                                   |
| picker         | the registry lists the harness; onboarding's Google "Coming" row hides itself once `antigravity` is installed                                                                                                                                                                                                                                                                                                  |

## What the ACP route changes (F10086)

agy used to run its TUI in a tmux pane and Ferretry read nothing it said. It now runs as `agy acp` on the ACP runner.

**A person gains**

- a real chat: the transcript shows what was asked, what agy said, each tool call and each permission choice;
- native streaming: the runner holds agy's `agent_message_chunk` pieces in memory, so the reply can grow in the chat
  (`docs/reply-streaming.md`);
- permissions as ACP prompts a person answers (`permissionMode: auto`), or the one-time allow taken for them (`skip`);
- a conversation that resumes after a relaunch (`session/resume`), because the session id is recorded;
- a model and effort that are agy's own options, not a guessed `--model` slug.

**A person loses**

- the tmux terminal: there is nothing to attach to (agy is a stdio child), so the Console tab reads "Agent process" and a
  terminal cannot be typed into. This is the same as dsh and the Ferretry harness; the app already draws a ferret with no
  pane (`packages/app/src/shell/ferret-workspace-model.ts`), and no dialog of the old pane reader applied to ACP.
- `--disable-telemetry` and `--add-dir`: the runner's launch guard accepts only `<agy> acp`, so no other flag is passed.

**Measured on agy 1.5.24** (a private copy of the host login in a scratch HOME, three short prompts, 2026-12-17):

- `initialize` answers in ~0.16 s with `loadSession: true` and `sessionCapabilities` `resume`, `close`, `load`, `list`,
  `fork`, `additionalDirectories`; no `mcpCapabilities` (stdio MCP only, so the MCP profile file stays the way servers
  are handed over);
- `session/new` answers in ~0.9 s with `models.availableModels`, `modes` (`default`, `accept-edits`, `plan`) and
  `configOptions`: `model`, `thought_level` (`low`, `medium`, `high`, `xhigh`) and `mode`;
  `session/set_config_option` took `model`;
- **first text and chunk cadence were NOT measured**: all three prompts (with and without a model change) were answered
  in ~0.25 s by one chunk, `⚠ Verification Required`, then `end_turn`. That is this Google account asking to be
  verified, not an ACP fault; a verified account is needed to see a real reply stream. Until then agy's chunk size and
  rhythm are unknown, and so is whether it streams within a message or sends one chunk per message.
- the host login is a file, `~/.gemini/antigravity-cli/antigravity-oauth-token` (a 17-byte `credential-user-scope` stub sits
  under `~/.config/antigravity`); a ferret's private HOME does not hold it, so **a ferret still starts signed out** (gap 0
  above, unchanged). This route does not copy it. Now that its name is known, linking it in is the open follow-up.

## Signing in from the app (F9002)

agy has no `login` command: its sign-in is its first-run screen and needs a terminal. The daemon drives it
(`daemon/lib/sign-in.ts`, `/v1/antigravity/sign-in`, `fleet.configure` + step-up like Claude's and Codex's): it runs the
PINNED agy under a pseudo-terminal (`script`, 1000 columns so the link is one line), presses the menu's first choice, publishes
Google's sign-in link, relays ONE pasted code to agy's input and lets agy write its own credential. No token passes through the
daemon, the output is read only as a bounded tail that is dropped when the flow ends, and nothing is logged.

**Measured** (agy 1.5.26, sealed HOME, nothing completed; the raw bytes are `tests/fixtures/agy-1.5.26-signin.raw`): menu
`1. Google OAuth` / `2. Use a Google Cloud project`; Enter prints the link as an OSC-8 hyperlink and `paste the authorization
code below:`; `redirect_uri` is the hosted `antigravity.google/oauth-callback` page, which shows a code. The screen reader is keyed
to 1.5.26 ONLY: any other version, or a menu that is not the one read, fails closed with "This Antigravity version changed its
sign-in screen; sign in at a terminal: agy". The success and refused-code screens are NOT captured (no real account was used): success
is agy's idle prompt (`Describe your next engineering task here…`), a code agy never confirms ends after 90 s, and a refused code
shows as "did not confirm" (the `rejected` state exists on the wire but nothing sets it yet).

**Where the sign-in lands.** agy keeps its tokens in the OS keyring and falls back to a FILE under `$HOME` when there is none
(measured: `org.freedesktop.secrets was not provided by any .service files` on a headless box). The flow runs agy with
`HOME=<agent-homes>/antigravity-sign-in`, ONE machine-level home. **A ferret runs agy with its own private HOME, so a sign-in made
here is not yet usable by a ferret** (gap 1 below): the app says so ("Signed in on this machine. Ferrets can’t use it yet") and never
claims ready. The token file's name and whether a refresh rewrites it in place are unproven until a real sign-in: run
`bun scripts/local/agy-sign-in-files.ts <FY_HOME>` after one (names only, never contents), then `--again` after a refresh.

## Known gaps

- **Signing in from the app is Linux-only for now.** It runs agy under util-linux `script -c`; BSD `script` on macOS has no `-c`, and the platform is not available to this plugin without a wider permission, so on a Mac the flow ends with "Signing in from the app is not ready on macOS yet" and the terminal fallback (`agy`).

0. **A ferret cannot use the app's sign-in yet** (see above). The link from the machine home into each ferret's private home needs the
   token file's name and whether a refresh replaces it (a replace breaks a file link; then the `.config/antigravity` directory has
   to be linked instead, which the kernel's credential link does not do today).
1. **Private HOME is unproven.** Whether agy honours `$HOME` for `~/.gemini`, and whether the keyring still resolves with a
   changed `HOME` (a keyring that falls back to a file under HOME would look signed out), needs one real run after the owner
   signs in. If it fails the fix is to stop moving HOME and keep one shared agy state for the machine.
2. **A conversation continues across a relaunch only inside one ferret's private HOME.** The ACP session id is recorded and resumed with
   `session/resume`, but agy keeps the session under that HOME; a ferret whose home is gone starts a new conversation (agy answers the
   resume with an error and the start fails). `hasConversation` is not answered: agy's on-disk layout (`.gemini/antigravity-cli`) is unread.
3. **Usage and the conversation list.** Usage comes from the `usage` records the runner writes (agy reports context size, not tokens, as
   measured, so turns carry none); the owner's own agy history is not imported. `/usage` (5-hour and weekly limits) is a TUI panel only.
4. **Models are a documented fallback.** Only the Gemini rows `agy models` prints in the docs are offered. The Claude and GPT
   groups agy also serves have no documented slug. A live `agy models` read needs the sign-in.
5. **No terminal.** The pane, its screen reader and prompt typing are gone: agy's approval prompts arrive as ACP requests, messages are
   `session/prompt` calls, and a stop is `session/cancel`.
6. **Remote MCP headers.** `serverUrl` and `env` are documented for `mcp_config.json`; `headers` is not, so a server that needs
   one (the Ferretry MCP server) is unproven.
7. **Skills** are not written: agy's global skills folder is `~/.gemini/skills/` but the shared skill writer only fills a
   `skills/` folder at the home's root.
8. **Auto mode** (`--mode auto`) needs the terminal sandbox and is not offered to business accounts; the plugin uses
   `--dangerously-skip-permissions` only.
