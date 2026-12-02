# Kiro CLI (`kiro-cli`) harness — PR 1 of 2

AWS's Kiro CLI as an agent target on the harness kit (tmux pane, Conversation types into it), shaped like Copilot and
Antigravity. PR 2 adds the `KIRO_API_KEY` login (picker tile, create-runtime end to end).

Measured against `kiro-cli 3.8.1` in a private sandbox with no sign-in, and read from kiro.dev docs. _Measured_ = run here;
_documented_ = vendor docs; _unproven_ = waits for a signed-in run.

## What it does

| Part          | How                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| install       | `harness.update()` downloads the vendor's **pinned** tarball (URL + size + SHA-256 per platform in `daemon/lib/release.ts`), checks size and hash **before** writing or unpacking, then `tar` extracts only `kirocli/bin/kiro-cli` into this plugin's `downloads` root. Never the npm package `kiro-cli` (an unrelated placeholder) and never the vendor install script (it edits shell rc files). No package-manager plan is offered. |
| discover      | `harness-kiro.yaml` `binary`, else the pinned install, else `which kiro-cli`; then `kiro-cli --version` must print `kiro-cli X.Y.Z` (_measured_)                                                                                                                                                                                                                                                                                       |
| home          | `KIRO_HOME=<home>`, `HOME`, `XDG_{CONFIG,DATA,STATE,CACHE}_HOME`, `XDG_RUNTIME_DIR`, `TMPDIR` all under the ferret's private home (_measured_: nothing lands in the real HOME)                                                                                                                                                                                                                                                         |
| launch        | `env -u … KIRO_DISABLE_TELEMETRY=1 KIRO_NO_AUTO_UPDATE=1 … kiro-cli chat --trust-workspace [--trust-all-tools] [--resume-id <id>] [--model <id>] [--effort <level>]`                                                                                                                                                                                                                                                                   |
| approvals     | `permissionMode: skip` (default) → `--trust-all-tools`; `auto` keeps Kiro's prompts. Loosening is held for the owner. **`--cloud` and `--repo` are never produced**: the argv builder refuses them, and a test pins it                                                                                                                                                                                                                 |
| instructions  | `<home>/steering/AGENTS.md` (_documented_: Kiro reads `AGENTS.md` from `~/.kiro/steering/`)                                                                                                                                                                                                                                                                                                                                            |
| MCP           | `<home>/settings/mcp.json`, `mcpServers`: `command`/`args`/`env` locally, `url`/`headers` remotely (_documented_)                                                                                                                                                                                                                                                                                                                      |
| skills        | `<home>/skills/<name>/` through the shared skill writer (_documented_: `~/.kiro/skills`)                                                                                                                                                                                                                                                                                                                                               |
| settings      | `<home>/settings/cli.json`: autoupdate, greeting and notifications off (key names are strings the 3.8.1 binary defines)                                                                                                                                                                                                                                                                                                                |
| resume        | `--resume-id <id>` when an id was recorded                                                                                                                                                                                                                                                                                                                                                                                             |
| not signed in | the signed-out TUI (_measured_, 120x40): `You are not logged in. Login now?` / `Yes` / `No`. The reader calls it a dialog and `startFailure` says "Kiro is not signed in" plainly                                                                                                                                                                                                                                                      |

## Not done on purpose

- **Hooks** (`<home>/hooks/*.json`): the kit has no hook part and the owner's rule is no hooks.
- **KIRO_API_KEY login**: PR 2. Until then `accepts` is empty and a ferret on Kiro shows "not signed in".

## Known gaps

1. **The signed-in TUI is uncaptured.** Only the signed-out screens are read; every other screen is unreadable, so Conversation
   sends no keys until a real capture lands with the API-key sign-in (PR 2).
2. **Conversations do not continue across a relaunch.** A new chat has no session-id flag, `--list-sessions` needs a sign-in
   (_measured_: "Not logged in"), and its JSON shape is unseen, so a start records none and a relaunch starts a new conversation.
   A recorded id still resumes with `--resume-id`.
3. **No transcript, usage or conversation list.** Sessions live in `xdg-data/kiro-cli/data.sqlite3`; its layout is unseen.
4. **No model list.** `--list-models` needs a sign-in; a runtime starts on Kiro's default and a model may be named by plain id.
5. **Pinned releases:** Linux x86_64/aarch64 (glibc) and macOS universal only. A musl host gets the glibc build and reports
   "not found"; point `binary` at your own install.
6. **Settings values** (`cli.json`) are plain booleans by key name; whether the TUI honours each is unproven.
7. **Browser sign-in does not carry:** the per-ferret `XDG_DATA_HOME` is private, so a login made in the owner's own terminal is not seen.
