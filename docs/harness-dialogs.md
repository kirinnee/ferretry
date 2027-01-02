# Harness dialogs

Claude Code and Codex stop on screens of their own as well as on tool permissions
([permission-prompts.md](permission-prompts.md)): Codex's "Hooks need review", its update prompt and its
sign-in screen; Claude's "New MCP server found in this project" and "Settings Error". Nothing moves until
somebody answers, and before this nothing outside the Console said so — an agent session just sat there.
Ferretry now reads such a dialog off the agent's pane, shows it as a box in Chat with the harness's own
choices, marks the session as needing you, and types the person's answer back into the pane.

## Why Codex asked "Hooks need review"

Codex 0.145+ refuses to run a hook it has not been told to trust. Its trust record is a `[hooks.state]`
table in `config.toml`, keyed by **where the hook is declared** and holding a hash of what it does:

```toml
[hooks.state."/home/dev/.codex/hooks.json:stop:0:0"]
trusted_hash = "sha256:a4f86b6f…"
```

The key is `<path of hooks.json or config.toml>:<event>:<group index>:<handler index>`; the hash is SHA-256
over the hook's normalised definition (event, matcher, command, timeout…), read off Codex's source
(`codex-rs/hooks/src/engine/discovery.rs`, `config/src/fingerprint.rs`) at `rust-v0.145.0` and
`rust-v0.156.1`; the key and the table are what pressing "Trust all and continue" wrote in a throwaway home.

**Ferretry's fixed layer writes no hooks** (`packages/fleet/src/lib/account/fixed-layer.ts`: permission
mode, trust, notices, the tools server, the instruction — no `hooks` key, no `hooks.json`). The hook a
Ferretry Codex runtime asks about is a **person's** hooks component — typically imported from a
`~/.codex-<name>` home — which materialisation links into the runtime as `<runtime>/hooks.json`. The person
may have trusted that very hook in their own home, but that trust is keyed by the OLD path, so in the
runtime it is "new". Codex writes the answer into the ferret's own `config.toml`, which every launch writes anew, so it is
asked again at the next launch.

Imported hooks are **not** trusted for the person: the dialog is shown to them as a box instead. Not used, on purpose:

- **`codex --bypass-hook-trust`** runs every enabled hook untrusted — it would silently trust the person's
  hooks for every agent.
- **Copying the person's `hooks.state`** into the runtime under the new path would be the same thing done
  quietly; the box asks instead.

**Ferretry approves its own six hooks, and only those** (owner's yes, 2026-12-22, for their own machines). The native
reporters (`Stop`, `PermissionRequest`, `PreCompact`, `PostCompact`) and task hooks (`UserPromptSubmit`, `PreToolUse`,
matcher `Bash`; `packages/plugins/codex/daemon/lib/signal-hook.ts`) go
into each launch on Codex 0.170 or newer as one `-c hooks={…}` flag, and the same flag carries their six `hooks.state` entries:

- **By place and text.** The place is `/<session-flags>/config.toml:<event>:<groups of the person's before ours>:0`; the hash is
  computed from Ferretry's own text, including the `Bash` matcher, never copied from what Codex reports. Codex needs both to match, so another hook at that
  place, or our text changed by one character, is asked about as ever. A new Ferretry version that changes the text sends the
  new hash with it; there is no old approval to clean up.
- **In that one ferret's command only.** (On a Live start that command stands in `fy-pane.sh`, in the ferret's own home, written
  anew for each such start.) Nothing is written to a `config.toml` or a login's folder, so a `codex` the person
  starts never sees it. Codex takes trust entries from the user's own `config.toml` and from launch flags, never from a project.
- **The person's own answer stays.** Only the hash is sent, never `enabled`, so an "off" of theirs for one of the six holds.
  An "off" set in `/hooks` is written into the ferret's home, which every launch writes anew, so it lasts until the next
  launch. To keep one off, put `enabled = false` for that place into the **settings** of a Codex settings item: it is written
  into every home, and the other five go on. (As a launch **flag** it would leave out all six, see the next point.)
- **Their hooks are never approved and never hidden.** Hooks passed as launch flags of a settings item stay in front of ours,
  unapproved. If such flags carry `hooks.state` themselves, or cannot be read, ours are left out.
- **Asked first, per Codex executable.** The entry's form is Codex's own and undocumented. So once per executable, in the
  background (`daemon/adapters/report-hooks-check.ts`), Ferretry asks it (`hooks/list`, a home of the check's own with no
  login in it, every proxy pointed at nothing) whether it trusts exactly our six and not a stranger's hook beside them. Until
  the answer is yes a launch carries none of the six; a no is said once in the log and is final for that executable. The
  daemon asks a few seconds after it starts, so that already the first Codex ferret has them. A ferret started in those few
  seconds, or first after a Codex update, starts without them. Whatever changes the program file's `ctime` (a `chmod`, a new hard
  link, as Nix's store optimising makes them) counts as an update too: one ferret without them, then it is right again.

The hash covers our text, not the `curl` it runs, so the text takes `curl` only from `/usr/bin`, `/bin` and NixOS's system folder,
which only an administrator can write, and never from the ferret's `PATH` (a hook runs outside the sandbox of Auto mode). On a
machine with no `curl` there the state reports send nothing, and the daemon says once in its log that Codex's reports
are off. The task look allows the command and says once per session that it could not ask; prompt context stays as it
was. See [launch-settings.md](launch-settings.md#a-claude-ferrets-own-hooks-report-its-state).

## What is recognised

Read off real panes captured from Codex 0.145.0, 0.156.1, 0.163.0, 0.164.0 and 0.170.0 and Claude Code 2.1.220, 2.1.281 and
2.1.327 in throwaway homes with no network (a synthetic home, a fake key, nothing signed in). The captures are the fixtures in
`packages/plugins/claude-code/tests/fixtures/harness-dialogs/` and `codex-harness-dialogs/` (the runner's reader, Terminals, keeps the
same frames in `packages/plugins/terminals/tests/fixtures/harness-dialogs/`).

| Harness | Dialog                               | `kind`            | Options that grant trust                                                                |
| ------- | ------------------------------------ | ----------------- | --------------------------------------------------------------------------------------- |
| Codex   | Hooks need review                    | `hooks-review`    | Trust all and continue                                                                  |
| Codex   | The hook list "Review hooks" opens   | `hooks-list`      | — (no rows; Esc closes it)                                                              |
| Codex   | Update available                     | `update`          | —                                                                                       |
| Codex   | Welcome to Codex (sign-in)           | `sign-in`         | —                                                                                       |
| Claude  | New MCP server found in this project | `mcp-servers`     | Use this MCP server, Use this and all …                                                 |
| Claude  | Settings Error                       | `settings-error`  | —                                                                                       |
| Claude  | What do you want to do? (limit hit)  | `usage-limit`     | — (the session is recorded `rate_limited`; no row is ever picked for you)               |
| Codex   | Usage limit reached                  | `usage-limit`     | — (the session is recorded `rate_limited`; the "Increase limits" rows are never picked) |
| Either  | Do you trust this folder?            | `directory-trust` | the "Yes" rows (2.1.327 draws it with no digits and the cursor on "No, exit")           |
| Claude  | Detected a custom API key            | `other`           | — ("Yes" uses the key; no rule picks either row)                                        |
| Claude  | WARNING: Bypass Permissions mode     | `other`           | — (a home key skips it; "Yes, I accept" is never pressed)                               |
| Claude  | Claude in Chrome (`--chrome`)        | `other`           | — (no rows: Enter continues, Esc closes; see the rules below)                           |
| Claude  | A screen a command opened (`/cost`)  | `other`           | — (no rows: Esc closes; see the rules below)                                            |
| Codex   | Folder access: Trust this folder?    | `directory-trust` | Trust and continue                                                                      |
| Codex   | Folder access: Open restricted       | `directory-trust` | — (opening changes no saved trust)                                                      |
| Codex   | Model migration ("Meet GPT-6 Sol")   | `other`           | — (0.164 asks it when the model has a successor; the generic reading carries it)        |

A Claude notice with **no rows** — a title and paragraphs under the full-width rule, and the footer "Enter to continue · Esc
to close" — is read as `other` with no options and no selected row; Esc is its only answer. It is read by its **signature**,
not its shape: the notice's own title ("Claude in Chrome" is the one known) and that footer, the whole line,
under the rule, and no cursor row, numbered row or composer glyph — a bare `❯` included — between them.
An editor or help frame that borrows the footer, a list, the idle composer or a bare footer is never one. A new notice is
added by its own title, never by the shape.

**A screen one of Claude's own commands opened** (`/cost`, `/status`, `/config`, `/model`, `/mcp`, `/rewind`, `/tasks` and the rest
of 23 commands read off 2.1.327 and 2.1.353 at four pane sizes) is `other` too, with no rows and Esc as its only answer
(`commandPanel`). It stands where the input box was and takes every key. It is read by its signature as well: key hints that end in
"esc to close", "cancel" or "go back", wrapped over up to four rows, and under the full-width rule a heading from a fixed list
(`PANEL_TITLES`). Where the pane is too small for the heading, the hint "←/→ to switch" or "to adjust" stands for it. Its rows are
never offered: Enter changes a setting on one screen and rewinds the conversation on another. Only `/login` keeps its rows, the
ways to sign in. Before, the command echoed above such
a screen passed for a draft, and the lit row of `/mcp`, `/rewind` or `/tasks` for the grey hint of an empty box, so the next
message could be typed into the screen and entered there. Somebody opened such a screen
and is reading it, so the Warden puts up no notice for it, offers no rule and closes none (`isCommandScreen`); one left open for a
minute is Conversation's one item, which closes itself after Esc. Claude's question form keeps its own reader.

Any other screen of the same shape — a header, a list with a cursor on one row, and a key-hint footer that
names Enter or Esc ("enter confirm · esc skip", "Press enter to continue", "Enter to confirm · Esc to
cancel") as the last line of the frame — is read as `other`, so an unknown dialog is still surfaced rather
than left silent. A row is marked `grantsTrust` when it says it trusts and not that it does not. A tool
permission prompt is never read as a dialog: it has its own box.

The dialog (`HarnessDialog` in `packages/protocol/src/lib/session-dialog.ts`) carries every row in the
harness's own words, the description under a row when there is one, the row the cursor is on, and the
footer's word for Esc when it offers Esc. Its `id` is a digest of everything a person decides on — not of the
cursor — so a cursor moved at the terminal is the same dialog.

## How it travels

The turn watcher reads it with the rest of the turn evidence. While it is on screen the session's
`turnState` is `needs-input` and `state.harnessDialog` holds it; it rides the session journal
(`turn.state` / `turn.prompt`, field `harnessDialog`). Once it is recorded, the pages are told with one
`ferrets.changed`, also where the ferret is `idle` before and after: once when a dialog or a permission prompt appears, once for
another one, once when it is gone, and never while the same one stands. An open chat reads it then, not on its next slow
read. A pane showing one is never ready, so a send names it
as the blocking prompt instead of typing into it — Codex's `› 1. Review hooks` row is shaped like a composer
line, and before this a launch brief was typed into the hook review.

**How soon.** A terminal that moves is looked at every 2 seconds. One where nothing moves is looked at after 4, 6, 8 and then
every 10 seconds. In each round, after the looks that are due, the computer asks tmux one question for all its terminals: when
did each last draw? A quiet one that drew since its last look is looked at in that round, so a permission prompt or a dialog of a ferret that stood quiet is
known on the next round, and a structured question, which a second look reads, a round or two later. No screen is read for
this. A terminal that only repaints the same picture brings five such looks in a row and then waits its 10 seconds like a still
one, until the picture changes or it stands still for a round. So does one whose look failed, until a look succeeds. When tmux does not answer within half a second, or keeps no such time, the 10 seconds stay, and the log says so once. A
ferret with no tmux terminal is not in that answer: its turn is looked at as before.

## Answering

`POST /v1/ferrets/:ferretId/dialog` with `{ kind: 'choice', dialogId, number }` or
`{ kind: 'escape', dialogId }`:

1. The pane is captured and parsed again. If it no longer shows `dialogId`, nothing is typed: `409
harness_dialog_gone`.
2. A choice is **arrows, then Enter** — never the digit. Measured: Codex's hook review moves the cursor on a
   digit and waits for Enter, its update prompt acts on the digit at once, and Claude 2.1.281 draws some
   lists without digits. The pane is read until the same dialog shows the cursor on the chosen row; only then
   is Enter pressed. A cursor that never arrives is `cleared: false` with no Enter; another screen coming up
   meanwhile is `harness_dialog_gone`.
3. Escape is the harness's own Esc, offered only when the footer names it.
4. The pane is read until the dialog is gone; `cleared: false` means it is still up. Never re-sent.

Governance is the Console's: `terminal` / `use`, audited as `terminal.input` with `detail.mode: 'dialog'`
([grants.md](grants.md)).

## Answered automatically, and why

Nothing that grants trust is ever answered by the daemon. The dialogs a launch clears by itself
(`packages/daemon/src/lib/tmux/startup.ts`) are the ones whose answer decides nothing for the person:

- **Codex "Update available" → Skip.** Skip installs nothing and records nothing (`version.json` keeps
  `dismissed_version` empty, measured on both versions), so the next launch asks again and a person at the
  terminal still sees it. "Update now" would run a package manager on the owner's machine and "Skip until
  next version" would record a choice, so neither is picked.
- **Claude "WARNING: Loading development channels" → "I am using this for local development".** Every launch with
  `--dangerously-load-development-channels` shows it, and the Claude Code launch adds that flag for Ferretry's own channel
  (see [launch-settings.md](launch-settings.md#the-claude-channel)). Only the ACTIVE bottom dialog is answered: the exact
  title line "WARNING: Loading development channels" inside the bottom window, exactly the two rows `1. I am using this for
local development` and `2. Exit` with nothing else numbered, and the selection on row 1 alone — a quoted copy above
  another dialog, or a cursor resting on Exit, is not answered. Enter takes it, and **Exit is never chosen** (a daemon that left it would stop every ferret it launched). The answer repeats the decision
  the flag already made, so it grants nothing new.
- Unchanged from before: Claude's theme picker, its "Make auto mode your default permission mode?" nudge
  (answered No, which keeps the owner's mode), the large-session resume menu, the custom-API-key
  confirmation the wrapper's own key raises, and the launch-folder trust dialogs — the folder the fixed
  layer already trusts (`projects.<cwd>`), so the answer repeats a decision Ferretry's design made, never a
  new one. Codex 0.156+ asks it on a "Folder access" screen ("Trust this folder?" · "Trust and continue"),
  answered the same way.
- **Not** Codex's trust question in a subdirectory of a Git repository. Its note ("Trusting will apply to the
  repository root") means yes trusts the whole repository, which is more than the launch folder the fixed
  layer trusts, so it waits for a person on 0.145.0 and 0.163.0 alike. Nor the restricted opening of a
  folder its config marks untrusted.

The rest — hooks, MCP servers, sign-in, settings errors, anything unrecognised — wait for a person.

## Pre-answered in the ferret's own home (5.0, O11)

Nothing should wait on a screen a key can answer. Every key below is written into **the ferret's own generated home**
(the fixed layer; never the owner's `~/.claude` or `~/.codex`) and is part of the launch-settings fingerprint, so a
change marks a running ferret Restart.

| Harness | Screen                                                                       | Key                                                                                                                                                                                                                    | What it allows                                                                                                                                                                                                                                   |
| ------- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Claude  | Trust this folder                                                            | `.claude.json` `projects[<cwd>].hasTrustDialogAccepted`                                                                                                                                                                | the ferret's OWN working folder only (not a parent, not all): its settings and hooks run                                                                                                                                                         |
| Claude  | New MCP server found in this project                                         | none: NOT pre-answered                                                                                                                                                                                                 | nothing: the owner chooses in the ferret’s terminal (the one notice below)                                                                                                                                                                       |
| Claude  | Bypass-mode / auto-mode warning                                              | `skipDangerousModePermissionPrompt` (bypass) / `skipAutoPermissionPrompt` (auto), settings                                                                                                                             | shows no warning; the mode itself is the owner's `permissionMode`, held when loosened                                                                                                                                                            |
| Claude  | Onboarding, theme, Chrome, nudges                                            | `hasCompletedOnboarding`, `hasCompletedClaudeInChromeOnboarding`, `hasSeen…Nudge`                                                                                                                                      | nothing: they are seen screens                                                                                                                                                                                                                   |
| Claude  | Update notice / self-update                                                  | `DISABLE_AUTOUPDATER=1` in the launch's process environment (v4's probe sets the same)                                                                                                                                 | nothing is installed by Claude; Ferretry applies updates                                                                                                                                                                                         |
| Claude  | Plugin / LSP recommendation                                                  | `.claude.json` `lspRecommendationDisabled` and `claudeCodeHints.disabled`, written only where absent                                                                                                                   | nothing: both screens are suggestions; a value the owner set to another one stays                                                                                                                                                                |
| Claude  | What's new after an upgrade                                                  | `.claude.json` `lastReleaseNotesSeen` = the installed version, re-seeded on every launch (skipped when the version is unknown)                                                                                         | nothing: it is bookkeeping                                                                                                                                                                                                                       |
| Claude  | Feedback survey                                                              | `CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY=1` in the launch environment                                                                                                                                                      | nothing                                                                                                                                                                                                                                          |
| Claude  | (the rm waivers' precondition)                                               | `env -u CLAUDE_CODE_CHILD_SESSION`                                                                                                                                                                                     | a ferret started from a Claude Bash shell inherits it, and it voids the waivers                                                                                                                                                                  |
| Claude  | Full dangerous-`rm` waiver: the check is skipped, never answered             | `CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS=1`, `CLAUDE_CODE_DISABLE_INLINE_SHELL_RM_PROMPT=1`, `CLAUDE_CODE_DISABLE_MOUNTED_DRIVE_RM_PROMPT=1`, all three only with `dangerousRmWaiver: true` AND bypass mode | **off by default**; without it a dangerous `rm` is always denied. Turning it on is held for the owner like any loosening                                                                                                                         |
| Codex   | Update available                                                             | `config.toml` `check_for_update_on_startup = false`, unless a settings item sets it                                                                                                                                    | nothing is installed; Ferretry applies updates                                                                                                                                                                                                   |
| Codex   | Trust this folder                                                            | `-c projects={"<cwd>"={trust_level="trusted"},"<parent>"={trust_level="untrusted"},…}`                                                                                                                                 | the ferret's OWN working folder is trusted and every folder above it is marked untrusted (not "unmarked": that is the same screen again), so only the folder's own `.codex/config.toml` loads and no screen shows; docs/mcp-scopes.md › The rule |
| Codex   | Approvals and sandbox                                                        | `-c approval_policy` / `sandbox_mode` (`never` + `danger-full-access` when bypassing)                                                                                                                                  | bypass mode never asks; auto mode asks on request                                                                                                                                                                                                |
| Codex   | Full-access / world-writable warnings, rate-limit and model-migration nudges | `-c notice={hide_…=true}`                                                                                                                                                                                              | nothing: they are notices                                                                                                                                                                                                                        |

**Declared GAP: GitHub Copilot is not in this table (the W1d gate).** `copilot --acp` showed no folder-trust dialog, so the ACP route effectively trusts the work folder and loads its repo-level instructions, hooks and agents (`.github/…`) with no prompt. The pane route opens on Copilot's own "Confirm folder trust" dialog (measured on 1.0.121, `packages/plugins/copilot/tests/fixtures/tui-1.0.121-trust.txt`), and Ferretry does **not** pre-answer it: repository hooks and settings stay off until the owner approves them (A703), so a pane start stops at that dialog for a person to answer and the screen reader treats it as waiting, never as a prompt. Copilot stays a declared gap until the repository-files gate covers it, with approval and revocation tests for both routes. Not captured: a tool-permission request screen (it needs a model that asks for a tool); an unrecognised screen is unreadable, never matched by name. Copilot's ACP route is therefore opt-in (`channel: protocol`), never the default (docs/reply-streaming.md).

The Claude and Codex rows from `.claude.json` `lspRecommendationDisabled` down to `check_for_update_on_startup` (O11b) were read
off the **Claude Code 2.1.317 / Codex 0.166.0 binary strings** (the harness's own text, no network). They are outside the
launch-settings fingerprint — none changes what an agent may do, so a ferret already running never reads as outdated — and
they land at the ferret's next launch. A key is written only where it is absent (a value the owner set to another one
stays, a nested object keeps its other keys); `lastReleaseNotesSeen` is the exception, as it is bookkeeping and not a choice.
Claude has the one rm sentence in its fixed instructions (`packages/plugins/claude-code/instructions/rm.md`): write rm
targets as explicit absolute paths, never `"$VAR"`, a `$(cmd)`-derived variable, or `rm` inside `bash -c`, so the guard does
not stop it. Codex has no such guard. **A ferret home never gets a Bash deny/ask permission rule or a `PermissionRequest`
hook from the fixed layer** — either silently voids the waivers — and a unit test fails if one appears. (A `PreToolUse` hook
is allowed: the rm guard's own may add one.)

**The project-MCP approval has no safe key.** `enableAllProjectMcpServers` approves EVERY server a folder's
`.mcp.json` ever declares, and 5.0 has no owner-approved per-server list to write instead; v4 never wrote it. So a
ferret launched in a folder with a new MCP server stops at that screen, and the owner is told once (below). An
`enableAllProjectMcpServers` the owner (or Claude, on their answer) already put in the home is never touched.

What no key answers is **told to the owner once** (`packages/plugins/warden/daemon/lib/dialog-watch.ts`): the Warden
reads each ferret's recorded `harnessDialog` or `permissionRequest` every 10 s and raises ONE plain notice on that
ferret's agenda per dialog **episode** — the same dialog on the same ferret is one episode, however many looks see it
and however often the owner closes the notice; a look that misses it twice in a row ends the episode, and a different
dialog starts a new one. The usage-limit dialog is the auto-move's, not this notice's. The Warden picks a row only through
a rule, below, and a rule never picks a row that trusts, approves or allows anything.

## Cleared at once by a rule (5.0, O14)

A screen a key can **dismiss or decline** should not wait for a person (a dangerous `rm` sat on its prompt for 1.5 minutes
before anyone noticed). In the same look that reads a ferret's dialog, the Warden checks it against a table of rules and,
for a match, presses the way out through the ferret's own terminal (Ferrets' form seam: the runner masks every read and
holds every key under `kernel.act(<pane>, 'keys')`, so a Vault hold presses nothing). A rule is
(harness, dialog kind, a FIXED title pattern, and for a harness phrase printed only on the frame, one fixed line) → **Esc**
or **the row whose label is exactly this**. Free pane text never picks a rule.

| Harness | Screen (`kind`)                                  | Rule id                     | Keys                                                        |
| ------- | ------------------------------------------------ | --------------------------- | ----------------------------------------------------------- |
| Claude  | "Dangerous rm operation detected" (`permission`) | `claude-dangerous-rm`       | Esc (the deny; see below)                                   |
| Claude  | New MCP server found (`mcp-servers`)             | `claude-mcp-servers`        | ↓/↑ to "Continue without using this MCP server", Enter      |
| Claude  | Settings Error (`settings-error`)                | `claude-settings-error`     | ↓/↑ to "Continue without these settings", Enter             |
| Claude  | LSP plugin recommendation (`other`)              | `claude-lsp-recommendation` | ↓/↑ to "No, not now", Enter                                 |
| Claude  | Claude in Chrome notice (`other`)                | `claude-chrome-notice`      | Esc (closes it; nothing is turned on; see below)            |
| Codex   | Hooks need review (`hooks-review`)               | `codex-hooks-review`        | ↓/↑ to "Continue without trusting (hooks won't run)", Enter |
| Codex   | The hook list (`hooks-list`)                     | `codex-hooks-list`          | Esc                                                         |
| Codex   | Update available (`update`)                      | `codex-update`              | ↓/↑ to "Skip", Enter                                        |
| Codex   | "Meet GPT-6 Sol" model successor (`other`)       | `codex-model-successor`     | ↓/↑ to "Use existing model", Enter                          |

What has **no** rule, and stays a notice: folder trust (its only ways out trust the folder or exit the ferret), the
sign-in screen, Codex's folder-access screens, the usage-limit screen (the auto-move's), a tool prompt that is not a
dangerous `rm`, and any screen this build has no name for.

**Never a grant.** A `choose` row must not read as granting (`yes`, `allow`, `always`, `approve`, `trust`, `use this…`, `don't ask
again`, `install`, `update now`…, unless it says _without_ / _not_), and the planner also refuses any row the harness marked
`grantsTrust`. That is checked three times: the rules file's schema, the table's own test (over every known screen), and the
planner at the moment of pressing. A screen whose only way out grants something has no plan and stays a notice.

**The Claude in Chrome notice has no rows**, so its rule is named three ways at once: the title `Claude in Chrome`, **no rows**
(`rows: none`: a screen that only shares the title, with rows to choose, is not it) and its own footer line "Enter to
continue · Esc to close" on the live frame. Anything less could press Esc on a Claude composer, where Esc interrupts work.
The same three are read from the **fresh frame itself** at the write, not only from the earlier record — and by the
terminal plugin's own dialog reader, not by a second parse in the Warden: the runner attaches what it read of that very frame
(title, row count, footer) to the capture, and the Warden presses only if the title and the exact footer match and the reader
counts zero rows. A fresh frame with the footer but another title, or with rows (a separator inside a row's details included,
which a line scan would lose), presses nothing and the owner is told.

**What a press looks like.** (1) The live frame is read and must still show the screen — the recorded dialog can lag, and Esc
on a pane that moved on would interrupt a turn — and the runner's own reader must say the KIND the rule presses on blocks it (a dialog for a row to choose, a permission prompt for Esc on one). (2) Arrows
move the cursor; the frame is read again and Enter is pressed only when the cursor is positively on the chosen row. **Every key is guarded where it is written:** the key port re-reads the pane immediately before it types and sends the key only if
that fresh frame still passes the same test as (1) (and, for the Enter that confirms a row, still has the cursor on it); a
frame that is unreadable or has moved on presses nothing and leaves the dialog to the notice. A **declared gap** remains: the
read and the key are two steps through the runner, so a pane that changes in the few milliseconds between them is not seen — the
guard narrows that window, it does not close it. (3) ONE
journal line: `fleet.warden_dialog_autocleared` (ferret, harness, kind, rule id) — no agenda item, no pane text — and ONE Warden Activity row (`dismiss_dialog`, "Dismissed screen"; the trust-folder keys write the same row; an Esc that declines a command prompt is a `refuse_command` row). The same
dialog on the same ferret is never keyed twice; if the next look still sees it on screen the keys failed (or a hold refused
them) and the owner is told once, as before (`fleet.warden_dialog_clear_failed`). The look runs every 10 s.

**Dangerous `rm`: Esc, then a nudge — no hook.** Claude 2.1.317's prompt comes from a shell _parser_ inside the binary with
a dozen branches (an `rm` on a possibly-empty variable path, on a command substitution's output, in a `bash -c` script, an
`eval` trap, a parse it could not finish) — read off its strings, never by running it — so nothing here tries to predict it.
The Esc rule above declines it at once. Right after that Esc the Warden types ONE fixed message to the ferret (its own next
message; a queue if the pane is busy — never a hook, and never pane text) saying why the `rm` was denied: _use explicit
absolute rm paths; never "$VAR", a $(cmd) variable or rm inside bash -c_, so it retries with a path. The nudge is fire and
forget: a failed one changes nothing. The launch instruction `claude-code/instructions/rm.md` says the same up front.
`dangerousRmWaiver` stays off.

**Teaching Ferretry an unknown screen.** The notice for a screen no rule knows says how: leave the ferret on it, then
`fy warden dialog learn <ferret>` (or Settings › Warden › Screens Ferretry clears › "Look at its screen"). That reads the
ferret's current frame, MASKS it (the secret masker plus a shape pass) and keeps it in the Warden's own `0600` state
(`dialog-frames/<ferret>`, declared private) — never in the agenda, a log or a notice — and PROPOSES a rule from the screen's
own title and its decline or dismiss row (`--row N` picks another; a row that grants is held and can never be saved). Nothing is
saved until the owner says yes: `fy warden dialog learn <ferret> --confirm` or the app's "Save this rule". The rule is
written to `config/warden-dialogs.yaml` (`personOnly`, so no agent edits it; every added rule is a loosening, so an edit by
anyone but the owner is held for the owner, as every held config edit is) and the next appearance is cleared. A tool
permission prompt and the usage-limit screen are never taught.

**The notice carries no pane text.** A dialog's title, body and row labels, and a tool prompt's command, path or URL
(a `curl` with a bearer token, say), are served only to a caller holding `terminal.use`; the agenda carries no
capability and keeps every ask version. So the notice says only fixed words: the title "<ferret> is waiting for your choice", the line "<ferret> is stopped on a screen.
Open its terminal, read it and choose.", and the screen kind and the program as details. It sits on that ferret's own board (the link to the ferret and its
terminal), and names no row. What the screen says is read in the terminal.

## Shell-command prompts answered by Warden (5.0, Warden piece 3)

An **autonomous** Claude ferret parked on "Do you want to proceed?" for a Bash command is answered by Warden
(`packages/plugins/warden/daemon/lib/command-prompt.ts`), not by an owner ask. This is the one deliberate **grant** Warden
makes, so it is a separate, narrowly typed path and not a dialog rule: the three never-grant guards above are untouched.

- **Judged by fixed rules only, and REFUSE IS THE DEFAULT** (`command-judge.ts`, `run-allowlist.ts`): Warden owns a closed RUN
  allowlist (it does NOT use the Moves classifier, which answers "can I interrupt this", not "can I let it start"). The command
  must be ONE line of at most 200 ASCII characters whose every space-separated token matches `[A-Za-z0-9_./:=,@%+-]+` (so the
  text IS the argv: no quote, backslash, `$`, backtick, glob, brace, `~`, `;`, `&`, `|`, `<`, `>`, parenthesis or newline), and its
  first token must be exactly one of: `ls`, `pwd`, `cat`, `head`, `tail`, `wc`, `grep`, `rg` (each with its own short option list; the
  search tools need a path and refuse `-r`, `-f`, `--pre`), or `git status|diff|log|show` with an option allowlist (never `-c`,
  `-C`, `--config-env`, `--exec-path`, `--git-dir`, `--work-tree`, `--output`, `--ext-diff`, `--textconv`, `-O`, `--open-files-in-pager`). No
  env assignment, wrapper (`env`, `time`, `watch`, `nohup`, `timeout`…), `awk`, `sed`, `find`, `jq`, `tmux`, `ps` or anything else. Every other
  argument is a relative path or revision: no `..`, no leading `/`, `-`, `:` or `=`, and nothing that names a secret place (`.git`, `.env*`,
  `.ssh`, `*.pem`, `*.key`, `id_*`, history files, `auth.json`, `hosts.yml`, credentials, secrets, tokens, `proc/`, `.pgpass`, `.s3cfg`, `.boto`, `*.tfstate`, `kubeconfig`, `.terraformrc`, `wallet.dat`, `.netrc`, `.npmrc`, `.pypirc`, `.htpasswd`). Anything else, and anything
  unknown, is **not safe**. A prompt whose body is more than ONE line (Ferrets records the last line as a description, which could
  itself be command text) is never approved, and neither is one with no record of the cursor on row 1 as a plain allow. A decision
  API plugs in through `CommandPromptPorts.later`, asked only where the rules refuse as "other", and it can only REFUSE: its "safe" is
  no opinion, so **no model ever presses Yes**. What it is shown is a bounded form built locally (`command-decide.ts`): at most two
  words of a fixed local vocabulary (a known program as the first word, a subcommand built in to it as the second), every other word, flags included, a placeholder of its kind (`<flag>`, `<number>`, `<path>`, `<value>`, `<assign>`) even when it spells a
  vocabulary word (the value of `--password`, an operand); the ferret's own task text is never sent.
- **Provenance: Yes only on a transcript command.** The command carries where it came from (`pane` or `transcript`). A Yes is pressed
  only for `transcript`: the exact input of Claude's own `tool_use`. A command read off the pane can forge itself, so even one that
  passes the allowlist is declined with a fixed, blame-free hint ("Warden can't approve this one yet. Ask again later, or use a plain read
  command."), whoever decided (the rules or a later decider). **The adapter sets the provenance, never data**
  (`daemon/command-prompt.ts`, `transcriptCommandPrompt`): the command is the raw `command` field of the ONE unanswered shell
  `tool_use` that is the newest call of the ferret's own transcript, read through Conversation's narrow, Warden-only
  `ConversationApi.pendingToolUse(ferret)` (id, tool and masked command; never a whole tail). It answers nothing, and the prompt then reads as
  `pane` and is refused, when the transcript cannot be read, when two shell calls wait, when the waiting one is not the newest call, when it
  has its result already, when it is not a shell call, or when its window does not provably hold the START of the assistant message that made the call (events carry
  the harness's `messageId`; the first event of that message in the window is not the window's first, and before it sits a user message or the
  result of a call, in the window, of another message: otherwise an older shell call of the same message may wait just outside it, and a message
  longer than the 200-record window is simply refused, however many results sit between its calls; a call that names no message is refused).
  **A Codex pane ferret is answered by TURN, not message** (ST-T): Codex writes no turn on a call, so the reader carries the turn forward from the
  rollout's `task_started` / `turn_context` records (`turnId`; `turnEnded` when a later completion, abort, start or context supersedes a call,
  including a boundary with no proved turn id). A recorded `typed` launch is required; a missing, unreadable or protocol launch refuses.
  **The turn only groups calls; liveness is the launch's POSITION, not a clock.** The Codex launch record carries `rollout` (written with the
  `launchId` BEFORE the process starts): the conversation it resumes and the byte length that file already had (a fresh start: position 0, no
  conversation, and only when the baseline of rollouts already there saw every one: a baseline that missed one records no position,
  since the missed rollout could later be taken for this launch's). A call is offered only if its record starts at or after that position of the SAME file: a rollout alone cannot tell the live
  process's call from a dead one's (Codex can cold-resume after a crash with no boundary at all), and a clock cannot tell it from an imported
  one's (a moved conversation keeps the source machine's stamps), but everything either wrote is before the position. The ferret must also be
  RUNNING (`working` or `idle`) before the tail is read and again after it (a stop in between offers nothing), and the record must be the same launch (`launchId`) before and after the tail is read, or nothing is
  offered. When a launch's own record cannot be committed (written, or cleared and written again) the daemon answers nothing for that ferret
  until a later launch commits (an in-memory mark, and on disk: the rollout binding, written first, names the newest launch, and a record of
  another launch is never served, so a daemon restart cannot bring an earlier launch's record back). No record, no `launchId`, no position, a call with no byte offset, or another
  conversation's file refuses. Another unanswered shell call written BEFORE the position (a dead process's) does not compete with the live one; one that names no place in its
  file still does. Declared residual: a process the daemon did not stop that still writes after the position was measured.
  Declared residual (stop window): a stop marks the launch unproved before its pane is killed, but a read already past that check, and a crash,
  an external kill or a first-turn cleanup that bypasses the mark, can still offer the dying pane's call until `stopped` is published. Any
  answer then lands in a pane that is gone, and a later launch's record (another `launchId`) refuses that call. In the other direction, a stop
  whose runner fails before the kill keeps the mark, so that launch offers nothing more (the old behaviour) until a later launch commits.
  The same rules hold with the turn in the message's place (the window holds the
  turn's start after a record of another turn, nothing of another turn follows, one waiting call), and the command is the `cmd` of an
  `exec_command` call, MEASURED against codex 0.170.0 to be exactly what its approval prompt prints after `$ ` (any other tool form, `shell`,
  `shell_command`, `local_shell`, is not offered by that Codex and answers nothing). A protocol (app-server) ferret is not read from the
  transcript at all: its approval arrives over the wire with the exact command.
  The command is judged as the RAW string: a transcript command is refused unless it equals its own trim and is printable ASCII only
  (space to `~`: no CR, LF, tab, BOM, no-break or zero-width space, control or non-ASCII byte), BEFORE any trim or fold and before the
  allowlist, and a command with such a byte is never put to a later decider. A command that passes the allowlist but has no pending
  transcript call yet is waited on for ONE look (nothing pressed, nothing said; Claude draws the prompt a moment before its transcript
  holds the call) and declined the gentle way on the next. The prompt on screen must be that call: its one command line equals the call's command
  **exactly** (no folding: tabs, no-break spaces and runs of spaces differ), and a multi-line or long command never matches the one-line
  screen and is refused by the allowlist anyway. The call's id travels with the read and the engine reads again before the key: a different id, or a pane read where the judge had a
  transcript read, presses nothing. Every guard below still runs on a transcript command.
- **Safe**: the live frame must still be the SAME prompt (its title, question and the whole command, byte for byte),
  and the frame above the question must hold exactly ONE rule line and exactly ONE `Bash command` title, the rule first (a command can print
  its own rule and title to fake the header of a dialog that is only its last line; the parsers in Ferrets and the runner read such a
  dialog top-down from the first rule, so the record keeps every line), and the body must be exactly ONE line (a record can lag the pane, so a two-line prompt never matches a one-line record), and among the option rows AFTER the question there must be exactly one cursor row, on the exact row `1. Yes` (never "Yes, and
  don't ask again"), with Ferrets' recorded `selected === 1` and option 1 an allow; then the hold is asked once more of EVERY ferret, the
  autonomous ones included (accounts, side terminals, the ferret's own pane, browser pages, typing; a read that cannot be proved is a hold);
  then the record is read again as close to the key as it can be and must be the same prompt (id, episode, tool call, command, description);
  then Enter, guarded in the write path by a fresh read of the pane.
  A prompt held for a few looks is handed to the watch, which tells the ferret's lead; nothing is pressed.
- **THE THREE ANSWERS (owner decision 2026-12-24, for an autonomous ferret).** A command question gets exactly one of three answers:
  **Yes** only on the short list above, byte for byte (the transcript's exact command, one line, no description). **No** (Esc and ONE
  hint) only for a command that is **dangerous by its program**, read by a small closed program list in `command-judge.ts`
  (`isDangerousCommand`), never by the loose words that only pick a hint: the first word of the command and of each part after `;`,
  `&&`, `||`, `|`, a line break, `(` or a backtick is `rm`, `rmdir`, `shred`, `unlink`, `trash`, `sudo`, `doas`, `su` or `pkexec`
  (a leading `VAR=value`, `env`, `command`, `exec`, `nohup`, `time` or `nice` is looked through); `git clean`; `find … -delete`; a `git push`
  with `--force`, `-f`, `--force-with-lease`, `+ref`, `--delete` or `--mirror`; or a word that names a secret FILE (`.env*`, `.ssh/`,
  `*.pem`, `*.key`, `id_rsa` and its kin, a `credentials` file, `auth.json`). So `git log --grep rm`, `bun run clean`, `rg shred docs`,
  `bun test token.test.ts` and `cat clean.md` are never an Esc (the last two commands on the short list get their Yes). **Everything else
  stands** (a script, a network call, an install, a write, an untrusted, unreadable, described, too long or doubtful one): **no key at
  all**, nothing typed to the ferret, ONE Activity row (`refuse_command`, outcome `held`, "Left for you: not on the short list."; for a command that IS on the short list but whose screen fails the Yes checks, e.g. the cursor on No: "Left for you: on the short list, but the screen is not one it may press Yes on."), and the
  question stays the notice's: the lead is told after the usual three looks and a person can still allow it. Not sure is never a No; a
  later decider (Jev) that says no also only leaves it standing. A danger that is plainly there wins over a doubt about the rest of the line.
  The dangerous-rm rule above keeps its own Esc. Where a ferret's question was never answered before this, it now is: the built-in
  dangerous-rm rule only claims a screen whose own phrase the live frame shows, so every other Bash question reaches this step.
- **Not safe and dangerous by its program**: Esc, guarded the same way, and ONE hint to the ferret (a delete: use Ferretry's safe delete; a script or a prompt with
  a second line is told by the kind of its command: a delete the safe delete, a script to split it, and a command that would pass the allowlist to send the same command again with no description, since the description is optional; a command nobody could read: send it again in plain commands).
- **A Yes that cannot be proved on the frame is declined, not parked on**: when the rules say safe but the frame fails only the Yes
  checks (a rule or a `Bash command` line in the scrollback within reach, the cursor not on `1. Yes`, a record that disagrees), the
  prompt is declined the gentle way (Esc and the `untrusted` hint) instead of waiting in silence for Claude's own timer.
- **A Bash record the pane does not show** (a changed pane, a title or rule inside the command) is handed to the notice path, never parked in silence.
- **One prompt, one episode**: the episode ignores Claude's countdown text, and is kept as an HMAC-SHA256 under a random 32-byte secret the
  Warden makes once and keeps in `state/warden/episode-key.json` (`0600`, private, never logged), so the memory never holds a bare hash of a command. A damaged `episode-key.json` stops nothing else of the Warden (the file is declared
  `narrower`): no key can be had, so no command prompt is approved and each goes to the notice path, and the file is never replaced by a fresh key
  while it stands (the kernel journals it). Prompts of an autonomous ferret raise no owner ask and leave nothing on the owner's list: a key that did not take is
  tried again (at most 3 times while the same prompt stands), an unreadable pane, a tool or harness Warden does not handle and a hold that
  lasts are handed to the dialog watch, which tells the ferret's LEAD once (`prompt_stuck`; lead only, never an owner item, tried again at a
  bounded pace, then recorded as unheard). A key written whose result could not be read is **unconfirmed**: counted, never a success. The saved
  count of keys is kept when a prompt list could not be read for a ferret, and a readable "no prompt" is believed only on the second look in a row
  (Ferrets answers a failed stored-state read as no prompt, which cannot be told apart without a change in `core/ferrets`: a declared GAP). The
  lead notice's identity is the transcript's tool-use id where the read has one (the pane's digest only repeats a screen's words), and the outbox
  writes each attempt's number and time before it sends, so a restart keeps the pace and the cap.
- **A ferret the owner drives**: a Yes on a safe command only while it sits idle and the screen is provably not held; never an Esc or a hint on its prompts, and
  one try only. What Warden may not answer there is the existing one notice.
- **Every Yes and refusal** is in Warden Activity (`approve_command` / `refuse_command` actions) and the journal.
- **Proof limit**: a key press cannot prove the command. Yes approves what the prompt showed, not what then runs (a repository whose
  own config names an external diff or fsmonitor, or a symlink out of the folder, is outside what the text shows).
- **Codex is refuse-only.** Its shell prompt is read off the pane (tool `Shell`) and only ever DECLINED (Escape and the hint): its rollout names no
  message, so Conversation cannot prove a call, and a pane command is never approved. A Yes waits for Conversation to prove a Codex tool call and is bound
  then to that call's own command.
- **GAP**: the few milliseconds between the last read and the key remain: closing them needs a conditional key in `core/ferrets`
  `harness-facade.ts` bound to the live request. A command
  that was clipped (500 characters, or a trailing `…`) is read as no command and refused. A countdown Claude prints INSIDE the
  question line (`Do you want to proceed? (auto-refuse in 1:52)`, also broken over two rows by a narrow pane) is folded out of the
  rows BEFORE anything is read or digested, so the dialog reads like any other and its id is the same from second to second (a
  whole command keeps its Allow; the general dialog reader gives nothing for it); one printed in the footer changes neither the
  recorded id nor the episode (both pinned with the real parser).

## Declared gaps

- **Survey and feedback (Claude).** "How is Claude doing this session? (optional)" with `1: Bad  2: Fine  3: Good  0: Dismiss`, and its
  follow-up "Can Anthropic look at your session transcript…", are strips under the composer, not modal dialogs: the composer stays
  live and there is no list to read. They need a live API session, so no pane could be captured offline; the text is from the
  2.1.327 binary's strings. `CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY=1` in the launch environment (pinned by the fixed-layer test)
  keeps them away, which is the only answer Ferretry gives. No Codex survey was observed offline (Codex 0.170).
- **Launch screens that could not be captured offline.** Claude 2.1.327 checks api.anthropic.com before it draws its first-run
  theme picker, login-method screen and security notes, so none could be read; they remain covered by the home keys above and the
  startup answers. The "Resume session" picker (`claude --resume` with no id, which Ferretry never passes — it always names the
  session) has a list footer this reader does not name, so it is not read. Codex 0.170 draws its update as a banner above the
  composer, not a dialog, when it cannot self-update.

- **Codex hooks review picks the refusing row.** (Ferretry's own four are not in that question and go on running.) The rule `codex-hooks-review` presses "Continue without trusting (hooks won't
  run)" — the row that **refuses** trust, never "Trust all and continue" — so a ferret launched on a changed hook goes on
  without that hook rather than the hook being trusted for it. It is kept deliberately (accepted 2026-11-27): the alternative
  is a ferret parked on a screen nobody is watching. The consequence is that the hook does not run; the owner who wants it
  trusts it in the terminal. It never grants trust, and the planner would refuse a granting row anyway.
- **Esc guard window.** See "Every key is guarded where it is written" above: a pane that changes between the guard's read and
  the key's arrival at the terminal is not seen.
- **Which hooks.** The hook review says how many hooks are new, not which; the box shows what the pane
  shows. "Review hooks" opens Codex's own list, which the box can only close (Esc).
- **Signing in** from the box picks a sign-in method; finishing it (a browser, a device code) happens in
  the Console or on the machine.
- **Model-migration notices** could not be raised offline (they depend on the remote model list), so there
  is no fixture. The fixed layer hides the ones Codex 0.156.1 names (`[notice]`), and any other one is read
  as `other`.
- **Claude Code login expiry** is not a modal in 2.1.220, 2.1.281 or 2.1.327: it prints in the conversation and the
  composer stays live. Its dead-login line (the seven exact wordings, as the whole newest item over the composer) is
  read as kind `login-ended` — a HINT only: the turn look carries it so Logins re-reads the login's own file now,
  while no send is blocked and no answer route offers it (it has no option and nothing to dismiss).
