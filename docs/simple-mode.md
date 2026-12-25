# Simple mode

**One switch turns off every plugin, the built-in ones too: just a chat with nothing else.** Decided by the owner on
16 Dec 2026. Design: <https://ferretry-registry.pages.dev/code-plugins/#simple>.

## What stays on

| Ring                   | Pieces                                                                                                                                                                                                                                                                         | Why                                                                                                                                                      |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Core** (always)      | `kernel`, `ferrets`, `mailbox`, `asks`, `gate`, `vault` (`CORE_IDS` in `packages/core/kernel/contract/ids.ts`)                                                                                                                                                                 | Routes, sessions, the plugin loader and the relay session protocol; start and stop ferrets; message delivery; asks; grants and step-up; the secret store |
| **Chat set** (fixed)   | `conversation`; the harness adapters `claude-code`, `codex`, `dsh`, `acp`, `ferretry-harness`, `opencode`, `copilot`, `kiro`, `antigravity`; `terminals`; `runtimes`, `logins`, `accounts`, `chatgpt-signin`; `access`, `connections`; `topics` (until it can be switched off) | The chat screen; running a ferret; which login and model a ferret uses; pairing a device and reaching the daemon from a browser                          |
| **Off in simple mode** | everything else: agenda, board, mcp, voice, projects, warden, browsers, skills, usage, …                                                                                                                                                                                       | Not needed to chat                                                                                                                                       |

A manifest says it is in the chat set with one flag, `chatSet: true` (`@ferretry/kernel/manifest`, `Manifest.chatSet`).
It is on exactly the eighteen plugins above; the CLI test `daemon-simple.test.ts` pins the list. A chat-set member whose own UI the app hides in simple mode adds `simpleModeUi: 'hidden'` (below); today `terminals`, `connections` and `chatgpt-signin`.

> This section belongs in `docs/code-plugins.md`; move it there when P1a (which creates that file) merges.

**Why each chat-set plugin is in the set** (one line each; a plugin is here because a chat cannot run or be reached without it):

| Plugin             | Why it stays                                                                                                                         |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `conversation`     | The chat screen itself: the transcript, the composer and what a ferret says.                                                         |
| `claude-code`      | Harness adapter: runs a Claude Code ferret (launch, resume, stop, read its screen).                                                  |
| `codex`            | Harness adapter: runs a Codex ferret.                                                                                                |
| `dsh`              | Harness adapter: runs a plain shell ferret.                                                                                          |
| `acp`              | Harness adapter and the `acp` runner: speaks to an agent over stdio JSON-RPC, no pane (Copilot, Kiro, Antigravity, OpenCode use it). |
| `ferretry-harness` | Harness adapter: Ferretry's own harness.                                                                                             |
| `opencode`         | Harness adapter: runs an OpenCode ferret.                                                                                            |
| `copilot`          | Harness adapter: runs a Copilot ferret.                                                                                              |
| `kiro`             | Harness adapter remains visible; new starts and relaunches require leaving Simple mode and enabling MCP for repository approval.     |
| `antigravity`      | Harness adapter: runs an Antigravity ferret.                                                                                         |
| `terminals`        | The `tmux` runner every pane-based harness launches on, and the Placement port that puts each ferret in its memory-capped slice.     |
| `runtimes`         | Which login, model and profile a ferret runs with.                                                                                   |
| `logins`           | The credentials a runtime points at, and the sign-in flows.                                                                          |
| `accounts`         | The machine's accounts: who the logins and runtimes belong to.                                                                       |
| `chatgpt-signin`   | Sign in with ChatGPT: a Codex runtime on a ChatGPT login cannot launch without it.                                                   |
| `access`           | Pairing a device and the passkey unlock and step-up that guard everything a remote device does.                                      |
| `connections`      | The carriers (direct, relay, tunnel, WebRTC) and the direct socket route: without it no browser can reach the daemon at all.         |

Their **daemon halves** stay (the runner, the carriers, the sign-in), but three chat-set members have **no UI in simple mode**, because
the owner's words for it are "just a chat … nothing else". They carry one more manifest flag, `simpleModeUi: 'hidden'`
(`Manifest.simpleModeUi`, only meaningful with `chatSet: true`); the table says what each hides and what it keeps, and why.

| Plugin           | Hidden in simple mode (its manifest `ui`)                                                                                                                    | Kept                                                                                                                                                                                                                                                   | Why kept                                                                                                                                                                                                                                                             |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `terminals`      | The three ferret side panels (Terminals, Console, Processes), the Terminals and Ferret limits settings tabs, and the `%terminal` reference renderer.         | The `tmux` runner, the Placement port, every route and tool; limits still apply from `limits.yaml`.                                                                                                                                                    | A pane-based ferret cannot start without them. None of them is a screen a chat needs: the chat shows the ferret's own transcript.                                                                                                                                    |
| `connections`    | The Connection settings tab, the carrier panel in the machine status, and the device-level Connection panel (the carrier choice and the live-carrier block). | All four carriers and the direct socket route; the app half's **shell parts** (the carrier router, the pairing walk, the relay-fallback notice, the carrier escape, the link-quality indicator and the "pair again" offer), which are not manifest UI. | Pairing and reaching the machine need the carriers and the walk, not a settings screen. Pair again is a device view mounted at the frame root; it draws by itself while the Connection panel is not on screen, so a machine left unreachable can still be re-paired. |
| `chatgpt-signin` | Nothing today: its app half has no screens, panels or tabs. The flag keeps that true if one is added.                                                        | Its routes and its daemon half.                                                                                                                                                                                                                        | A Codex runtime on a ChatGPT login cannot launch without them. The sign-in a person walks through is the one the logins screens open, and `logins` stays.                                                                                                            |

The trade-off said out loud: in simple mode the app no longer names the **live carrier** (direct, WebRTC, tunnel, relay) on a
screen, because that block is the Connection panel. The link-quality indicator and the machine stop screen stay. A person who wants the
carrier choice turns simple mode off.

Still there, on purpose: the composer's `%` menu lists a ferret's terminals, because it comes from the Terminals **daemon half's** reference catalog, which this change leaves alone. Hiding the `%` family in simple mode is a follow-up. A plugin that leaves its UI out also leaves out its command-bar entries (the finder's "Ferret limits", for one): they only open its own screens.

**How the app does it.** The daemon says it booted in simple mode on the plugin list it already serves: `GET /v1/plugins` carries
`simpleMode: true` (and no field otherwise). The app's one listing of what a person is offered (`ShellRuntime.listedSurfaces`) then
lists a plugin that asks for it **without its `ui`**, so no slot, route, settings tab, nav entry, finder entry or renderer of it is
drawn. The plugin itself stays listed and allowed, so its client and its shell parts keep working. A deep link to a hidden settings tab
finds no such tab. With several paired machines the UI is left out only where **every** machine says it is in simple mode; a machine
that is not, still offers it. The flag is remembered with the rest of a machine's shape, so a reload does not flash the hidden UI.

- **The chat set is closed.** A chat-set plugin may only _need_ ports of the core or of another chat-set plugin, and the
  kept set must still **provide** what a ferret and a browser need: a taker of `Runners` `tmux` and `acp` (every
  `RUNNER_KEYS` key), of `Carriers` `direct` and `relay`, and the `placement` port. The `chat-set-closed` check
  (`scripts/validate/chat-set-closed.ts`, run by `fy check` and the pre-commit hook) fails on a `needs` outside the set and
  on any of those left without a provider in it; it runs on the real registry, so it is what would have caught a set that
  could not run a ferret. A `uses` (optional) or a taken hook may still name a plugin outside the set: those plugins are
  simply absent in simple mode and the chat set runs without them, which
  `packages/core/kernel/tests/integration/host/simple-mode.test.ts` proves on the real host. (Today those optional edges are:
  `accounts` and `logins` use `browsers`, `board`, `projects`, `feed`; `claude-code` uses `projects` and takes Warden's dialog rules; `codex` takes Warden's;
  `runtimes` uses `usage`; `kiro` uses `mcp` and refuses starts/relaunches while that required approval gate is absent.)
- **Remote devices keep connecting.** `connections` is in the set, so all four carriers (direct, relay, tunnel, WebRTC) and the
  direct socket route stay on; a paired device reaches a simple-mode daemon the way it did before, and `access` pairs a new one.
- **Sign-ins keep working** through the secret store, which is core, and `logins` and `chatgpt-signin`.
- **Where the passkey unlock and step-up UI lives:** in `access` (`packages/plugins/access/app/step-up-shell.tsx`,
  `step-up-client.ts`, `pair-page.tsx`), mounted over every page by the app shell's frame
  (`packages/app/src/shell/passkey-mount.tsx`). The decision itself is core `gate`. So it is on in simple mode because
  `access` is in the chat set.

## The switch

One key of `config/plugins.yaml`, the file that already says which plugins are on:

```yaml
simple: on
```

| Way                              | What it does                                                                                                                                                                                                                                                           |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fy daemon simple`               | Says whether it is on.                                                                                                                                                                                                                                                 |
| `fy daemon simple on`            | Prints which running plugins go off and what stays, then writes `simple: on` and restarts the daemon (`--no-restart` only writes). A **tightening**: in effect at once.                                                                                                |
| `fy daemon simple off`           | Writes `simple: off`. A **loosening**: the daemon holds the edit for the owner (`fy config confirm plugins.yaml`, or Confirm in Settings), like any plugin turned on.                                                                                                  |
| Settings › General › Simple mode | The same switch. Turning it on first opens a confirm listing the plugins that go off and what stays (the same list); then it says to run `fy daemon restart` (the app's one restart button belongs to Updates, which is not in the chat set). Confirm for a held edit. |

While simple mode is on, `fy plugin on|off` and the plugin switch (`POST /v1/plugins/switch`) still write the line but say
**"simple mode is on — this has no effect until you turn it off"** instead of reporting success (the answer carries
`simpleMode: true`, and no restart is offered).

With `simple: on` the loader's one enabled-set rule is: core and `chatSet` plugins on, every other plugin off, **whatever
any `plugins:` line says** (an `on` line cannot bring a plugin back; an `off` line on a chat-set plugin is ignored). The
daemon picks its plugins at boot, so the switch is real after a restart (`fy daemon restart`; ferrets keep running). If
the file would strand a plugin the daemon falls back to its last accepted set, narrowed to the chat set while simple mode
is on.

An off plugin answers as every off plugin does: its routes are not mounted (`404`), `GET /v1/plugins` says `on: false`,
and the app shows none of its surfaces.

## Asks without Agenda: the "Waiting on you" panel

An ask a ferret raises reaches the owner without Agenda. Core `asks` draws a plain **Waiting on you** panel inside the chat,
above the composer (`ferret-asks`, `packages/core/asks/app/features/asks/ferret-asks-panel.tsx`): each of this ferret's
open asks with its answer controls (choices, typed answer, Approve/Deny), through the same core routes `fy ask` uses. It
draws nothing while Agenda is on (Agenda then shows the ask) and nothing while there is nothing to answer. Core's
"Waiting on you" screen lists every ferret's asks.

What a plugin asks about a task (Board: the yes to a plan, "no review can run here", the result of a job) is an agenda object, which no ferret's
board holds. The core draws those too while Agenda is off (read whole from `GET /v1/questions`, the owner's alone), in three
places: "Waiting on you", the chat of each ferret that leads its topic, holds the task or works on it, and the task's own page. They are
answered by the same route as in the Agenda, so switching it on again moves and repeats nothing. **Gap:** an item with several fields to fill in
is shown but filled in only with the Agenda on.

## Declared gaps

- A chat-set plugin's own `off` line is ignored **only in simple mode**; outside it `fy plugin off <chat-set plugin>` still
  works as before (the existing recovery and switching tests rely on it). The set cannot be switched off _by simple
  mode_; making it unswitchable in general is a later, separate decision.
- The closure check covers `needs` only; `uses` and taken hooks are optional by definition.
- The switch needs a restart: a plugin is not stopped live.
