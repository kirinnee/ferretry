# Simple mode

**One switch turns off every plugin, the built-in ones too: just a chat with nothing else.** Decided by the owner on
16 Dec 2026. Design: <https://ferretry-registry.pages.dev/code-plugins/#simple>.

> This section belongs in `docs/code-plugins.md` ("Simple mode"). That file is created by the plugin wave's P1a, which
> had not merged when this was written; move this page there when it does and delete this file.

## What stays on

| Ring                   | Pieces                                                                                                                                                                                  | Why                                                                                                                                                      |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Core** (always)      | `kernel`, `ferrets`, `mailbox`, `asks`, `gate`, `vault` (`CORE_IDS` in `packages/core/kernel/contract/ids.ts`)                                                                          | Routes, sessions, the plugin loader and the relay session protocol; start and stop ferrets; message delivery; asks; grants and step-up; the secret store |
| **Chat set** (fixed)   | `conversation`; the harness adapters `claude-code`, `codex`, `dsh`, `acp`, `ferretry-harness`, `opencode`, `copilot`, `kiro`, `antigravity`; `runtimes`, `logins`, `accounts`; `access` | The chat screen; running a ferret; which login and model a ferret uses; pairing a device                                                                 |
| **Off in simple mode** | everything else: agenda, board, mcp, voice, connections, projects, warden, terminals, browsers, skills, usage, …                                                                        | Not needed to chat                                                                                                                                       |

A manifest says it is in the chat set with one flag, `chatSet: true` (`@ferretry/kernel/manifest`, `Manifest.chatSet`).
It is on exactly the fourteen plugins above; the CLI test `daemon-simple.test.ts` pins the list.

- **The chat set is closed.** A chat-set plugin may only _need_ ports of the core or of another chat-set plugin. The
  `chat-set-closed` check (`scripts/validate/chat-set-closed.ts`, run by `fy check` and the pre-commit hook) fails on
  any other `needs`. A `uses` (optional) or a taken hook may name a plugin outside the set: those plugins are simply
  absent in simple mode and the chat set runs without them, which `packages/core/kernel/tests/integration/host/simple-mode.test.ts`
  proves on the real host. (Today those optional edges are: `access` and `conversation` use `connections`; `accounts`
  and `logins` use `browsers`, `board`, `projects`, `feed`; `acp` uses `terminals`; `claude-code` uses `projects` and
  takes Warden's dialog rules; `codex` takes Warden's; `runtimes` uses `usage`.)
- **Remote devices keep connecting.** The relay session protocol is the kernel's, so a paired device reaches a
  simple-mode daemon the same way. The `connections` plugin (carrier choice, tunnel pool, WebRTC) is off, so the
  carrier walk is whatever the kernel's own default offers, the relay.
- **Sign-ins keep working** through the secret store, which is core.
- **Where the passkey unlock and step-up UI lives:** in `access` (`packages/plugins/access/app/step-up-shell.tsx`,
  `step-up-client.ts`, `pair-page.tsx`), mounted over every page by the app shell's frame
  (`packages/app/src/shell/passkey-mount.tsx`). The decision itself is core `gate`. So it is on in simple mode because
  `access` is in the chat set.

## The switch

One key of `config/plugins.yaml`, the file that already says which plugins are on:

```yaml
simple: on
```

| Way                              | What it does                                                                                                                                                          |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fy daemon simple`               | Says whether it is on.                                                                                                                                                |
| `fy daemon simple on`            | Writes `simple: on` and restarts the daemon (`--no-restart` only writes). A **tightening**: in effect at once.                                                        |
| `fy daemon simple off`           | Writes `simple: off`. A **loosening**: the daemon holds the edit for the owner (`fy config confirm plugins.yaml`, or Confirm in Settings), like any plugin turned on. |
| Settings › General › Simple mode | The same switch, with Confirm for a held edit.                                                                                                                        |

With `simple: on` the loader's one enabled-set rule is: core and `chatSet` plugins on, every other plugin off, **whatever
any `plugins:` line says** (an `on` line cannot bring a plugin back; an `off` line on a chat-set plugin is ignored). The
daemon picks its plugins at boot, so the switch is real after a restart (`fy daemon restart`; ferrets keep running). If
the file would strand a plugin the daemon falls back to its last accepted set, narrowed to the chat set while simple mode
is on.

An off plugin answers as every off plugin does: its routes are not mounted (`404`), `GET /v1/plugins` says `on: false`,
and the app shows none of its surfaces.

## Asks without Agenda: the Request panel

An ask a ferret raises reaches the owner without Agenda. Core `asks` draws a plain **Request** panel inside the chat,
above the composer (`ferret-asks`, `packages/core/asks/app/features/asks/ferret-asks-panel.tsx`): each of this ferret's
open asks with its answer controls (choices, typed answer, Approve/Deny), through the same core routes `fy ask` uses. It
draws nothing while Agenda is on (Agenda then shows the ask) and nothing while there is nothing to answer. Core's
"Waiting on you" screen lists every ferret's asks.

## Declared gaps

- A chat-set plugin's own `off` line is ignored **only in simple mode**; outside it `fy plugin off <chat-set plugin>` still
  works as before (the existing recovery and switching tests rely on it). The set cannot be switched off _by simple
  mode_; making it unswitchable in general is a later, separate decision.
- The closure check covers `needs` only; `uses` and taken hooks are optional by definition.
- The switch needs a restart: a plugin is not stopped live.
