# Google Antigravity CLI (`agy`) harness

The Google path for the owner's personal AI Pro/Ultra plan (runtimes plan D1; `agy` replaced `gemini` for subscriptions on
2026-06-18). Terminal CLI only: this plugin never touches the desktop IDE.

Read from antigravity.google/docs/cli (2026-11-28). **Nothing here was run against a real `agy`**: the CLI needs the owner's own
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
| launch         | `env -u … HOME=<home>/home TMPDIR=<home>/tmp AGY_CLI_DISABLE_AUTO_UPDATE=true agy [--dangerously-skip-permissions] [--model <slug>]`                                                                                                                                                                                                                                                                           |
| autonomy       | `permissionMode: skip` (default) → `--dangerously-skip-permissions`; `auto` keeps agy's prompts. Loosening is held for the owner                                                                                                                                                                                                                                                                               |
| model + effort | `--model <slug>`; agy's slugs end in the effort (`gemini-3.8-flash-high`), so a choice + effort compose the slug (`modelSlug`)                                                                                                                                                                                                                                                                                 |
| instructions   | `<home>/home/.gemini/GEMINI.md` (agy's documented global context file)                                                                                                                                                                                                                                                                                                                                         |
| MCP            | `<home>/home/.gemini/config/mcp_config.json`, `mcpServers`; a remote server is `serverUrl`                                                                                                                                                                                                                                                                                                                     |
| settings       | `<home>/home/.gemini/antigravity-cli/settings.json`: no tips or survey, this work folder trusted                                                                                                                                                                                                                                                                                                               |
| resume         | `--conversation <id>` when an id was recorded                                                                                                                                                                                                                                                                                                                                                                  |
| picker         | the registry lists the harness; onboarding's Google "Coming" row hides itself once `antigravity` is installed                                                                                                                                                                                                                                                                                                  |

## Known gaps

1. **Private HOME is unproven.** Whether agy honours `$HOME` for `~/.gemini`, and whether the keyring still resolves with a
   changed `HOME` (a keyring that falls back to a file under HOME would look signed out), needs one real run after the owner
   signs in. If it fails the fix is to stop moving HOME and keep one shared agy state for the machine.
2. **Conversations do not continue across a relaunch.** agy cannot be told a conversation id and a TUI pane documents no way to
   report one (the id appears only in `-p` JSON/stream events), so a start records none and Ferrets starts a fresh conversation
   on a restart. `--continue` (newest of this working directory) is documented but is not used: without an id Ferretry cannot
   prove which conversation it is continuing.
3. **No transcript, no usage, no conversation list.** agy documents no on-disk conversation format. The readers answer empty
   rather than guess; `-p --output-format json|stream-json` is documented (envelope with `conversation_id` and `usage`) but a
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
