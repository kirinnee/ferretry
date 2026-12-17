# Google Antigravity CLI (`agy`) harness

The Google path for the owner's personal AI Pro/Ultra plan (runtimes plan D1; `agy` replaced `gemini` for subscriptions on
2026-06-18). Terminal CLI only: this plugin never touches the desktop IDE.

Read from antigravity.google/docs/cli (2026-11-28). **No ferret has run a real turn on it**: the CLI needs the owner's own
sign-in, which this PR stops in front of (!A653). Everything below marked _documented_ is the CLI's own docs; everything marked
_unproven_ waits for that first real run. The one thing measured is the opt-in ACP route's handshake (`agy acp` on **agy
1.5.24**; the pinned release is **1.5.26** and was not re-measured), below.

**Two routes, chosen once per ferret.** By default a ferret runs agy in a tmux pane (everything in the table below). `acp: true` in
`harness-antigravity.yaml` (default `false`; turning it on is held for the owner) makes **new** ferrets run `agy acp` on the ACP runner
instead — see "The ACP route (opt-in)". The choice is written into each ferret's record when it is created (its `runner`), and every
launch, resume, message, draft and transcript read follows that record, never the live setting: turning the setting on or off later
changes ferrets created afterwards only.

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
| install        | ticking Antigravity downloads the pinned 1.5.32 tarball (`daemon/lib/release.ts`: size + our own SHA-256 checked before `tar` runs) from `storage.googleapis.com`; the vendor install script, `agy install` and any sign-in never run. Bump with `bun scripts/local/pin-agy.ts <x.y.z>`, which refuses unless the vendor manifest's SHA-512 matches. Nothing auto-updates (`AGY_CLI_DISABLE_AUTO_UPDATE=true`) |
| launch         | `env -u … HOME=<home>/home TMPDIR=<home>/tmp AGY_CLI_DISABLE_AUTO_UPDATE=true agy [--dangerously-skip-permissions] [--model <slug>]`                                                                                                                                                                                                                                                                           |
| autonomy       | `permissionMode: skip` (default) → `--dangerously-skip-permissions`; `auto` keeps agy's prompts. Loosening is held for the owner                                                                                                                                                                                                                                                                               |
| model + effort | `--model <slug>`; agy's slugs end in the effort (`gemini-3.8-flash-high`), so a choice + effort compose the slug (`modelSlug`)                                                                                                                                                                                                                                                                                 |
| instructions   | `<home>/home/.gemini/GEMINI.md` (agy's documented global context file)                                                                                                                                                                                                                                                                                                                                         |
| MCP            | `<home>/home/.gemini/config/mcp_config.json`, `mcpServers`; a remote server is `serverUrl`                                                                                                                                                                                                                                                                                                                     |
| settings       | `<home>/home/.gemini/antigravity-cli/settings.json`: no tips or survey, this work folder trusted                                                                                                                                                                                                                                                                                                               |
| resume         | `--conversation <id>` when an id was recorded                                                                                                                                                                                                                                                                                                                                                                  |
| picker         | the registry lists the harness; onboarding's Google "Coming" row hides itself once `antigravity` is installed                                                                                                                                                                                                                                                                                                  |

## The ACP route (opt-in): `acp: true`

`agy acp` runs as an ACP agent over stdio on the ACP runner (`plugins/acp`), with no tmux pane, the way dsh and the Ferretry harness
run. The runner accepts only `<agy> acp` and only the program and variables this harness registered.

| Part           | How                                                                                                                                                                                                                                                                                                                                                                                                  |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| launch         | `env -u … HOME=<home>/home TMPDIR=<home>/tmp AGY_CLI_DISABLE_AUTO_UPDATE=true agy acp`                                                                                                                                                                                                                                                                                                               |
| autonomy       | `permissionMode: skip` (default) → the runner takes agy's one-time allow for each `session/request_permission`; `auto` holds each for a person. `--dangerously-skip-permissions` is not used                                                                                                                                                                                                         |
| model + effort | agy's own `model` and `thought_level` options, set with `session/set_config_option` once the session exists (`modelChoice`). A name agy does not offer is logged and agy keeps its default                                                                                                                                                                                                           |
| resume         | the runner records the ACP session id (`harnessConversation`); a relaunch asks `session/resume` first (replays nothing), then `session/load` (the runner drops the replay), then starts a NEW conversation if agy has lost the session (as the pane route always did). After an attach the runner is asked to `session/cancel`, so a turn agy carried on by itself does not leave the ferret mid-run |
| transcript     | Ferretry's own `acp-v1` record of the session, read through the ACP port and masked as it leaves: the chat shows the conversation                                                                                                                                                                                                                                                                    |
| streaming      | the `agent_message_chunk` pieces are merged in memory by the runner and served as the live draft (`docs/reply-streaming.md`)                                                                                                                                                                                                                                                                         |
| signed out     | a ferret whose private home holds no agy token (`.gemini/antigravity-cli/antigravity-oauth-token`) is **refused at start in one plain sentence**, never left waiting: ACP has no terminal to sign in from                                                                                                                                                                                            |

**Not built (declared gap): restarting agy after a Stop.** After a `session/cancel` the agy process keeps running, as for dsh. A harness's `stop()` returns nothing, so it cannot hand Ferrets a new handle (the ACP handle names the child, `acp:<ferret>:<pid>:<startedMs>`); a restart-after-stop needs the runner to swap the child under a stable handle. Ferrets' own restart (the session restart service, a same-login move with resume) is a possible second route that already records a new handle. Either is a follow-up, to be built only if a live run shows agy needs it.

**A person gains** a real chat (prompts, replies, tool calls, permission choices), native streaming, permissions as ACP prompts, a
`session/cancel` stop, a resume after a relaunch and a model and effort that are agy's own options.
**A person loses** the terminal (the Console tab reads "Agent process"; there is nothing to attach to or sign in from), and
`--add-dir` / `--disable-telemetry` (the runner's launch guard accepts no other flag).

**Measured on agy 1.5.24** (a scratch HOME, three short prompts, 2026-12-17; that scratch copy of the host login has been deleted):

- `initialize` answers in ~0.16 s with `loadSession: true` and `sessionCapabilities` `resume`, `close`, `load`, `list`, `fork`,
  `additionalDirectories`; no `mcpCapabilities` (stdio MCP only, so the MCP profile file stays the way servers are handed over);
- `session/new` answers in ~0.9 s with `models.availableModels`, `modes` (`default`, `accept-edits`, `plan`) and `configOptions`:
  `model`, `thought_level` (`low`, `medium`, `high`, `xhigh`) and `mode`; `session/set_config_option` took `model`;
- **first text and chunk cadence were NOT measured**: all three prompts were answered in ~0.25 s by one chunk, `⚠ Verification
Required`, then `end_turn` (this Google account asking to be verified, not an ACP fault). A verified account is needed to see a real
  reply stream, so agy's chunk size and rhythm are unknown;
- the host login is a file, `~/.gemini/antigravity-cli/antigravity-oauth-token`; a ferret's private HOME does not hold it.

**Why it is not the default yet.** (a) The app's sign-in lands in ONE machine home and is not shared into a ferret's private HOME
(gap 0), so an ACP ferret cannot be signed in at all — hence the refusal above; the shared-in-place token link (never a copy) is the
open follow-up that unblocks it. (b) No verified-account run has shown real chunked streaming. When both are done the default can
flip and the pane becomes the opt-out.

## Signing in from the app (F9002)

agy has no `login` command: its sign-in is its first-run screen and needs a terminal. The daemon drives it
(`daemon/lib/sign-in.ts`, `/v1/antigravity/sign-in`, `fleet.configure` + step-up like Claude's and Codex's): it runs the
PINNED agy under a pseudo-terminal (`script`, 1000 columns so the link is one line), presses the menu's first choice, publishes
Google's sign-in link, relays ONE pasted code to agy's input and lets agy write its own credential. No token passes through the
daemon, the output is read only as a bounded tail that is dropped when the flow ends, and nothing is logged.

**Measured** (agy 1.5.32, sealed HOME, nothing completed; the raw bytes are `tests/fixtures/agy-1.5.32-signin.raw`; 1.5.26 read
`1. Google OAuth` / `2. Use a Google Cloud project` and a different OAuth client id): menu
`1. Continue with Google` / `2. Use enterprise SSO`; Enter prints the link as an OSC-8 hyperlink and `paste the authorization
code below:`; `redirect_uri` is the hosted `antigravity.google/oauth-callback` page, which shows a code. The screen reader is keyed
to 1.5.32 ONLY: any other version, or a menu that is not the one read, fails closed with "This Antigravity version changed its
sign-in screen; sign in at a terminal: agy". The success and refused-code screens are NOT captured (no real account was used): success
is agy's idle prompt (`Describe your next engineering task here…`), a code agy never confirms ends after 90 s, and a refused code
shows as "did not confirm" (the `rejected` state exists on the wire but nothing sets it yet).

**Measured live** (agy 1.5.32, the owner's host sign-in, Google AI Pro, 2026-12-17; tiny prompts, nothing logged). Pane: from Enter to
the first reply text 2.10 s (`Reply with the word ok.`) and 5.69 s (count 1 to 12), finished 2.18 s and 5.86 s; the 12 lines arrived
as two redraws 0.09 s apart, so treat a pane reply as one burst. While a turn runs the pane shows `⣷  Generating...` and `esc to
cancel`; idle shows an empty `>` box and `? for shortcuts`. A new folder first asks `Do you trust the contents of this project?`
(`> Yes, I trust this folder`). ACP (`agy acp`, v1 over stdio): `initialize` 0.2 s, `session/new` 1.1 s, first
`agent_message_chunk` 2.3 s after `session/prompt`, answered 2.4 s; `ok` came as 1 chunk, the 12-line count as 2 chunks (the
prompt answer then follows within ~0.05 s); a 15-line reply came as 10 chunks about 0.12 s apart, mid-sentence, after 5.4 s of thinking
(6.6 s in all). So ACP streams in many small pieces as agy writes; a short reply is just one or two. One sample each: not a benchmark.

**Where the sign-in lands.** agy keeps its tokens in the OS keyring and falls back to a FILE under `$HOME` when there is none
(measured: `org.freedesktop.secrets was not provided by any .service files` on a headless box). The flow runs agy with
`HOME=<agent-homes>/antigravity-sign-in`, ONE machine-level home. **A ferret runs agy with its own private HOME, so a sign-in made
here is not yet usable by a ferret** (gap 1 below): the app says so ("Signed in on this machine. Ferrets can’t use it yet") and never
claims ready. The token file's name and whether a refresh rewrites it in place are unproven until a real sign-in: run
`bun scripts/local/agy-sign-in-files.ts <FY_HOME>` after one (names only, never contents), then `--again` after a refresh.

## Known gaps

- **Signing in from the app is Linux-only for now.** It runs agy under util-linux `script -c`; BSD `script` on macOS has no `-c`, and the platform is not available to this plugin without a wider permission, so on a Mac the flow ends with "Signing in from the app is not ready on macOS yet" and the terminal fallback (`agy`).

0. **A ferret cannot use the app's sign-in yet** (see above; the ACP route is refused for want of it). The link from the machine home into each ferret's private home needs the
   token file's name and whether a refresh replaces it (a replace breaks a file link; then the `.config/antigravity` directory has
   to be linked instead, which the kernel's credential link does not do today).
1. **Private HOME is unproven.** Whether agy honours `$HOME` for `~/.gemini`, and whether the keyring still resolves with a
   changed `HOME` (a keyring that falls back to a file under HOME would look signed out), needs one real run after the owner
   signs in. If it fails the fix is to stop moving HOME and keep one shared agy state for the machine.
   **Messages and Stop, per route.** A message to a ferret is sent by Ferrets the way it always was for a pane ferret, and by the ACP runner's own `session/prompt` for an ACP ferret: this harness offers no `inject`, because Ferrets chooses how a message goes by whether the harness has one, and one would change every send to a default pane ferret (answered busy and queued, a Retry at an idle pane refused). **Stop is named for every ferret, not per route**: Ferrets reads `turnStop` as a property with no ferret to ask, so it cannot follow the ferret's own runner. An ACP ferret keeps Stop (`session/cancel`) whatever the setting says; a **default pane ferret now also gets Stop** (Escape, pressed only while its pane shows work, never at an idle prompt), where on base Stop was refused. A per-ferret `turnStop` needs a Ferrets contract change and is not made here.

**The ACP route refuses a keyring sign-in.** `hasToken` (`lib/home.ts`) sees only the token FILE in the private home, so a host whose agy sign-in lives in the OS keyring (macOS) is refused on the ACP route too, even when agy would run. The refusal is fail-closed, the route is opt-in, and the pane route is untouched.

2. **Conversations do not continue across a pane relaunch** (the ACP route records the session id and resumes it, inside one ferret's
   private HOME; `hasConversation` is not answered: agy's on-disk layout is unread, so a lost session is met by a fresh start). agy cannot be told a conversation id and a TUI pane documents no way to
   report one (the id appears only in `-p` JSON/stream events), so a start records none and Ferrets starts a fresh conversation
   on a restart. `--continue` (newest of this working directory) is documented but is not used: without an id Ferretry cannot
   prove which conversation it is continuing.
3. **No transcript, no usage, no conversation list in a pane.** agy documents no on-disk conversation format. The pane's readers
   answer empty rather than guess (an ACP ferret reads the runner's record); `-p --output-format json|stream-json` is documented (envelope with `conversation_id` and `usage`) but a
   ferret's pane is not a `-p` run. `/usage` (5-hour and weekly limits per model group) is a TUI panel only.
4. **Models are a documented fallback.** Only the Gemini rows `agy models` prints in the docs are offered. The Claude and GPT
   groups agy also serves have no documented slug. A live `agy models` read needs the sign-in.
5. **The screen reader is read from the docs, not from a capture.** It reports ready from agy's _documented_ prompt box (a panel
   between two horizontal rules whose first row is `> `, with the documented placeholder) so a prompted start can hand a
   ferret its first task. No real frame was captured, so any other shape (no panel, a permission question, a numbered choice,
   a cursor outside the box) stays unreadable and Ferrets sends no keys. It cannot tell a streaming turn from an idle one,
   because agy keeps the panel while it works. It never reports "working"; a message then is queued by agy's own setting.
6. **Remote MCP headers.** `serverUrl` and `env` are documented for `mcp_config.json`; `headers` is not, so a server that needs
   one (the Ferretry MCP server) is unproven.
7. **Skills** are not written: agy's global skills folder is `~/.gemini/skills/` but the shared skill writer only fills a
   `skills/` folder at the home's root.
8. **Auto mode** (`--mode auto`) needs the terminal sandbox and is not offered to business accounts; the plugin uses
   `--dangerously-skip-permissions` only.
