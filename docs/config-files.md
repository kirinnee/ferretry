# Configuration files

A machine's settings are **human-editable YAML files** under `<FY_HOME>/config/`, one per building
block. The files are the source of truth: the app, `fy` and agents are all editors of them, and the daemon
watches the directory, checks every file, and keeps the last good version of a file in effect while a newer
one is broken. This page is the design note; the code is the kernel's `packages/core/kernel/host/config/` (the checker and the
files' state), each plugin's `contract/` (its file's schema and what a loosening is), and the agent-reach table in
`packages/core/kernel/host/config/agent-reach.ts`.

## Layout

| File                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Holds                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `host.yaml`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | what the owner calls this machine (`name`); absent, the host name is the name. A v4 home's `machine.yaml` is not read — the 5.0 code does not use it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `plugins.yaml`, `gate.yaml`, `registries.yaml`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | person-only files: which plugins are on or off (turning one on is held), Gate's unlock, step-up and member settings, and the catalog publisher settings                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `logins/<id>.yaml`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | one login (a credential): `harness`, `store`, `label`, `env`, `disabled` ([disabling.md](disabling.md)), `budget` ([budgets.md](budgets.md)), `allowAutoMove` ([auto-moves.md](auto-moves.md))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `profiles/<name>.yaml`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `contents:` — components and other profiles, in order; a later entry overrides an earlier one; optional `compactAt` ([compact-at.md](compact-at.md))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `runtimes/<name>.yaml`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | one runtime: `login`, `profile`, `label` (the name the owner typed for it, 1 to 60 characters, shown in place of the file name, which stays its id; unique per machine ignoring case), `disabled` ([disabling.md](disabling.md)), `compactAt` ([compact-at.md](compact-at.md)), `channel` (`default` / `typed` / `protocol`: how its replies are talked to, [reply-streaming.md](reply-streaming.md); never a loosening)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `endpoints/<id>.yaml`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | a provider preset of this machine's own, or one replacing a built-in ([provider-presets.md](provider-presets.md)); a preset is a template and editing one changes no login                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `runtimes.yaml`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | which runtime is the machine's default, and the other single-file Runtimes settings; `withoutRuntime` lists the logins whose runtime the owner removed, so Ferretry derives none for them until one is added                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `mcp/<name>.yaml`, `skills/<name>.yaml`, `instructions/<name>.yaml`, `model-sets/<name>.yaml`, `models/<name>.yaml`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | one component (a profile's `contents:` names them); 4.x called these `components/<kind>/<name>.yaml`, and there is no `components/` folder in 5.0                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `claude-code/settings/`, `claude-code/hooks/`, `codex/settings/`, `codex/hooks/`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | a harness's own settings documents and hooks, one file each                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `harness-claude-code.yaml`, `harness-codex.yaml` (and `harness-copilot.yaml`, `harness-opencode.yaml`, `harness-kiro.yaml`, `harness-antigravity.yaml`, `harness-dsh.yaml`)                                                                                                                                                                                                                                                                                                                                                                                                                            | one harness: the permission mode, the program `binary` and `searchPaths` (any change held for the owner); see [Agents](#agents)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `warden.yaml`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | the Warden: on, its layers (rules always; Jev and LLM opt-in) and their caps — see [The Warden](#the-warden)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `lessons.yaml`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | lessons: `passiveDefault` for new ferrets, the schedule, the miner's agent and the scan miner ([lessons.md](lessons.md)); 4.x called it `learning.yaml`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `writing.yaml`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | the writing prompt every ferret follows for task titles and specs, agenda asks and topic tabs: one `prompt` key, in Durian Markdown ([writing-prompt.md](writing-prompt.md))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `proxies.yaml`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | the proxy pool (address, `${secret:PROXY_POOL_…}` credentials) and the machine switch (`via`, `onDown`, `scope`); a new or re-aimed proxy, `via` newly routed and `onDown: direct` are held ([proxies.md](proxies.md))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `packs.yaml`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Pack mode: on/off, who picks a sub-ferret's model, the sub-ferret `limits`, the start `probe`, and the routing prompt (its `routing` block; 4.x kept that in `models-guide.yaml`) ([pack-mode.md](pack-mode.md))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `limits.yaml`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | how much of the machine the ferrets may take: `enabled`, `ionice`, `fleet` and `perFerret` caps (`memoryHigh`, `memoryMax`, `swapMax`, `tasksMax`, `cpuWeight`, `cpuPercent`); on by default, every number computed from the machine; a raise, a removed cap, `enabled: false` or `ionice: false` is held for the owner ([ferret-limits.md](ferret-limits.md))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `accounts.yaml`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | which account a sign-in input offers first (4.x: `account-defaults.yaml`) — see [Default accounts](#default-accounts); and `switches` (what a ferret may do with each account, by handle: `auto`, `ask-first` or `never`; turning one to `auto` is a loosening, held unless the route proved the owner's `approve-account-default` passkey, [input-requests.md](input-requests.md#the-account-switch)); and `signInApproval` (`app` by default, `passkey`, `off`): how strong a ferret's just-in-time sign-in grant is ([input-requests.md](input-requests.md#the-just-in-time-grant)). Lowering it is a loosening, held unless somebody at the machine or a passkey proved it; and `dockerSignIn` (`true` or `false`, absent is off): whether a ferret may push and pull with a saved registry login through `fy account run docker` ([secrets.md](secrets.md#docker-push-and-pull-through-the-attested-credential-helper-w3-3a2-accounts)). Turning it on is a loosening, held for the owner, and a machine that is not Linux reads it as off whatever the file says; a file that does not check reads off, even though the kernel keeps its last good lines |
| `voice.yaml`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | who cleans up dictated text (provider, style, your own prompts, conversation context), and `defaultEngine` — the speech engine (`parakeet` or `browser`) a device uses until it picks its own ([voice.md](voice.md)); transcription always runs on the device                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `search.yaml`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | web search for ferrets whose runtime has none: `providers` (an ordered list, tried first to last, each `provider` (one of serper, firecrawl, brave, perplexity, exa, tavily) with its own `key`, only that provider's `${secret:NAME}` reference; there is no default provider, an agent's write that adds a key is held for the owner, and without it nothing is sent) and `dailyCap` (searches a day over all the providers, a fall-through to the next provider counting as a search; default 200; its own cap, outside the creative-tools spend cap; a raise is held for the owner)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `vault-limits/<NAME>.yaml` (a project or ferret secret: `project.<id>.<NAME>.yaml` / `ferret.<id>.<NAME>.yaml`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | one secret's limits: `hosts` it may be sent to and `programs` that may receive it, empty = any, never a value ([secrets.md](secrets.md#per-secret-limits)); adding a host or program, clearing a list or deleting the file is a loosening, held for the owner                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `agenda.yaml`, `board.yaml`, `browsers.yaml`, `usage.yaml`, `conversation.yaml`, `retention.yaml` (what leaves memory and disk, and when: [docs/retention.md](retention.md)), `terminals.yaml`, `layout.yaml`, `pulls.yaml`, `git-accounts.yaml` (also `acts`: what a ferret may do on GitHub, row by row; a change towards On is held for the owner, a broken file never loosens, [secrets.md](secrets.md#ferretrys-gh-the-connected-account-used-never-read-b9-git-accounts)), `connections.yaml`, `connector.yaml`, `create.yaml`, `tidy.yaml`, `updates.yaml`, `vault.yaml`, `warden-dialogs.yaml` | one file per plugin that has settings, each named for the plugin; the agent-reachable ones and what they replaced are in the table under [Agents](#agents)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

Every file Ferretry writes starts with `# yaml-language-server: $schema=…`, pointing at
`config/.schema/<kind>.json`, which the daemon writes from the same zod schemas it checks with
(`fy config schema <kind>` prints one). A file keeps its stem (`runtimes.yaml` is `runtimes.json`); a folder's schema
describes one item, so it ends `--item` (`runtimes/` is `runtimes--item.json`). Two declarations that would publish one
name are refused at start, in a sentence. `config/daemon.json` and `config/routing.json` live in the same
directory and are not configuration files in this sense: they are the daemon's own documents. The shell
terminals open is one of them (`terminals.shell`, [terminals.md](terminals.md)).

`fy config guide` needs no daemon, and neither do `path` and `schema <name>` (with no `FY_URL`: they answer from this home,
`schema` only for a name the daemon listed in `config/.schema/.published.json`, read as a regular file). Every other verb
asks it, because the daemon owns the checker and the files' state (any `fy` command starts one): `check` and `status`
read `GET /v1/config/status`, the schema list too, and a pinned `FY_URL` sends `path` and `schema` to the daemon it names;
`show` one file with its etag, `write`, `confirm` and `discard` change
one. `fy config write <file> [--if-match <etag>]` reads the text from stdin and is refused whole unless it checks, with
every located problem said, and `fy config confirm <file>` names the etag it reviewed; `fy config discard <file>` drops the waiting change by the same etag, and the file goes back to the version in effect. A bare `fy config` is
`check`. (Declared GAP: `check` and the schema list need the daemon; v4 ran them with it stopped.)

`fy config confirm <file>` SHOWS what waits (the sentences name only what LOOSENS, so it says that ALL of the file goes into effect and where to read it: `fy config show <file>`; a removed file is said as that), asks `[y/N]` (No is the default) and confirms exactly what it showed: after the answer it reads the waiting change AGAIN and confirms only if the etag, the sentences and the key paths are the ones shown (every held removal has the same etag, `absent`). With no terminal it refuses, unless `--etag <full etag>` is the one waiting now (a shortened or old etag is refused; a removal has no etag of its own and is confirmed at a terminal or in Settings › Files); there is no `--yes`. **Declared GAP:** a change can still arrive between that second read and the confirm (a real etag for removals is a daemon change). `fy config confirm` with no file lists what waits, each with its full etag.

`fy config show <file>` prints the file's text as the daemon holds it. When **stdout is a terminal** (stdout alone decides, not stdin; a terminal that does not say which of the two is a terminal is taken as one when it says it is a terminal at all) every control character in it (ESC, a bell, DEL, the C1 range, line and paragraph separators, invisible direction marks) is shown as a visible escape such as `\x1b`, and line breaks and tabs stay, so a comment cannot move the cursor or paint over the lines above it. A lone carriage return (one with no line feed after it) is shown too, because it can overwrite a line; a `\r\n` pair stays. Piped or redirected, the bytes are exactly what the daemon sent, so `fy config show f.yaml > f.yaml.bak` and a script that reads it are unchanged. `--json` at a terminal is the same value with the characters JSON does not escape itself (DEL, the C1 range, line and paragraph separators, direction marks) written as `\uXXXX`; piped it is untouched. `fy mcp show` and `fy harness <harness> settings|hooks show` print file text the same way. **So `fy config show f.yaml | cat` still prints the control characters raw**: `cat` is the one that reaches the terminal, and `fy` cannot see that; use `fy config show f.yaml` at the terminal, or `| cat -v`.

One item of a component folder has its own verbs, composed over the same routes: `fy mcp ls|show|add|edit|rm <name>` and
`fy harness claude-code|codex settings|hooks ls|show|add|edit|rm <name>`. An item is a file, so an `add` or `edit`
writes against the etag it read (`--file <path>`, or `--command`, `--arg`, `--url`, `--env` for an MCP server, which
edit only those keys and keep comments and hidden values), an edit or `rm` asks first unless `--yes`, and a held edit
says how to confirm it. Declared GAPs: `show` does not list which profiles use the item, and `rm
--remove-from-profiles` is refused (take it out of the profiles first).

## A new home's plugins.yaml

**A home a start MAKES (a missing or empty folder, or the scaffolding of a first start that was killed) is given `config/plugins.yaml`
with `work: on`** — Agenda, Board and Topics run from the first start, Loops stays off (owner, 26 Dec 2026: "All three on"). It is
the very next write after `home.json`, and only when no such file is there: a home that EXISTS (its `home.json` is there) is never
given it and never changed, so a home from before with no file, no `work` line or `work: off` keeps the three off, and the default in
the code stays "off". The daemon says "this text is mine" to the config service before the first load, so exactly that text is in
effect with its ordinary accepted record and nothing waits for a yes; the same text edited by anybody before that load has another
digest and is held like any unconfirmed edit. A start killed between the two writes leaves a home with the three off (turn them on in
Settings, General, Plugins); one killed after the file and before its first load asks for the yes once. A failed write is one line in
the log and the start goes on. The version before this one reads the file, whose only key (`work`) it knows.

## Daemon archive setting

The automatic session archive pass is **off by default**. Its existing switch is the daemon environment variable
`FYD_SESSION_ARCHIVE_AFTER_HOURS`: unset, empty or `off` disables automatic passes; `24` enables archiving finished
autonomous sessions after 24 hours. Archive routes, revival, `fy` commands and the app's archive footer stay available.
This is not a key in `machine.yaml` or `config/daemon.json`.
Changing it takes effect at the **next daemon start**; a release update restarts the daemon anyway.

On Linux, put `[Service]` followed by `Environment="FYD_SESSION_ARCHIVE_AFTER_HOURS=24"` in
`~/.config/systemd/user/fyd.service.d/archive.conf` (under `$XDG_CONFIG_HOME` instead of `~/.config` when set),
then run `systemctl --user daemon-reload` and `fy daemon restart`. On macOS, use
`launchctl setenv FYD_SESSION_ARCHIVE_AFTER_HOURS 24` and `fy daemon restart`; reapply after logout or reboot.
See [session archive](session-archive.md#setting) for the full examples and how to switch it off again.
The owner plans to enable it on **2026-11-07 after a clean day**; nothing activates itself on that date.

## How a file is read

Each file is checked on its own — YAML syntax, then the raw-secret detector, then its schema — and the
fleet's files are then assembled into one account model and checked together (a profile naming a component
that is not there). Three rules, in order:

1. **Last good wins.** A file that fails a check is reported with its path, line, column and a plain fix
   (`GET /v1/config/status`, `fy config check`, the daemon log, the app's Files panel), and the version the
   daemon accepted before stays in effect. Nothing half-applies. When the fleet does not assemble, every
   fleet change of that round is held back and the machine keeps the fleet it had. A YAML problem is said in
   a fixed sentence with its line — never the parser's own words, which quote the file. A YAML alias (`*name`)
   that names no anchor set before it, sits inside its own anchor, or reads out too large is such a problem:
   read out in full, the file may weigh no more than 10 000 plus two per character of its text, where each value
   weighs 1 and a string weighs its length more (an alias bomb, or one long string aliased many times, does not
   fit). So is a key that is a mapping or a list, and a YAML 1.1 tag (`!!omap`, `!!set`, `!!binary`, …) is not
   resolved: its value reads as the plain list, mapping or string it is written as. Every file is read in one pass
   whatever its aliases do. One answer lists at most 50 problems, and one more sentence counts the rest. A key
   set by `setConfigKey` does not expand aliases: an edit hands an alias bomb on as written, and the read refuses
   it, so the last good version stays in effect (v4's `setConfigKey` had no bounds at all, so this is no wider than v4).
2. **Loosening waits for the owner.** An edit that loosens what the machine may spend or what agents may do
   is HELD and the tighter version stays in effect: a Warden layer that spends switched on (Jev, LLM),
   a cap raised, something it may now do alone, its concurrency raised or its cadence shortened; lesson mining turned on or its caps raised; Pack mode switched on, Jev choosing sub-ferret models, a sub-ferret limit or depth raised; an agent control turned on (Ferretry
   settings and Page scripts included); Agent permissions set to `skip`; the public usage feed switched on; dictated text sent to a provider; a login's budget limit in `usage.yaml` raised or removed (a `budget` in a login file is refused when written and warned about when found: nothing measures it), a login's own file removed (the budgets count by its id, and the file cannot see them), a runtime moved off a login or its file removed, a FIRST `runtimes/<name>.yaml` under the name of the runtime Ferretry makes for another login (the login's id, or its id with Ferretry's suffix: that runtime is in effect without a file, so its first file on another login is a move, not something new), a login put into `withoutRuntime`, or `timeZone` set or changed ([budgets.md](budgets.md)); a login marked `allowAutoMove: true` ([auto-moves.md](auto-moves.md)); a secret's limits widened — a host or program added, a list cleared to any, or the file deleted ([secrets.md](secrets.md#per-secret-limits)); a model's own context window (`ownContext` in `config/models/<name>.yaml`) raised above what the model list allows (its usable part: Codex 95 %), because it overrides the window the harness measured and lets a too-large compact-at or a move onto a smaller real window pass — lowering it applies at once, and the harness's per-turn report is a runtime fact the file judge cannot read, so the list stands in for it (declared gap) ([model-catalog.md](model-catalog.md)). Tightening always
   applies at once. A plugin's own write holds every `${secret:NAME}` reference it adds; its one exception is
   `ConfigPort.writeAsCaller`, judged exactly as `write` except that the reference goes into effect when the
   ambient call (read by the kernel, never passed by the plugin, and judged from the standing as it is when the write
   happens — the scope includes work the call spawns) is the owner: the host admin where the request arrived on the
   host, or a governed device holding the file's `configure` and a passkey that already existed when its call was
   admitted, which the add claims once — what `PUT /v1/config/file` asks of an add (`loosen-config`; the unlock alone is
   not enough). A passkey proved after the call was admitted is never taken by that call or by work it spawns, even
   after a lock and an unlock: the add stays held and the later proof stays for the act it was given for. The same
   bound applies to a plain `write` loosening from work a call spawned. Only
   the references the caller's own edit adds are the owner's to answer for: one that only an edit already held names
   keeps the whole write held (a PATCH of a file with an edit held is made to both versions, rule 3, so the caller's
   one field never puts that held edit into effect; a WHOLE text saved over a held edit that still loosens is held whole, see below). An agent's session credential, a job and a member call keep the hold. Deleting a file is an edit to its defaults and is judged the same way. The owner confirms
   a held edit by its etag — at the machine with `fy config confirm <file>`, or in the app with a passkey
   proved for that act (`loosen-config`), from Settings › Files or the Requests window — so a confirmation can never
   put into effect an edit nobody saw. **A settings page never asks for that yes itself and never sends anybody to Settings › Files
   for it:** it draws one line for its own file, "Waiting for your OK", with one button, **Decide**, which opens the Request
   (`<WaitsForYourOk>` in `@ferretry/app/ui`; a folder such as `logins/` is one line per Request, naming its files). A device that may
   not decide reads "Waiting for an OK" and has no button. The page reads its values again once the answer came. No agenda answer confirms one in 5.0 ([agenda.md](agenda.md#confirming-a-configuration-change)).
   The owner DISCARDS a held edit (the file goes back to the version in effect, or is removed when it never was in
   effect) with `fy config discard <file>`, the **Discard** button beside Confirm in Settings › Files, or
   `POST /v1/config/discard`: a person's only (an agent credential is refused), and it asks no passkey of its own,
   because it only tightens. A discard drops the whole waiting version, so it **also drops everything else saved in
   the file since then** (the person's own save that waits with it, a hand edit), and every surface says so before:
   the button and the Request's Refuse ask once more, and `fy config discard` shows what it drops (and says it again
   after) and discards exactly that etag — asked y/N at a terminal, and without one only with `--etag <etag>`.
   **The daemon also asks the owner itself:** it raises one Request per held edit, names who made it from the session
   credential, and ends it when the edit is confirmed, discarded or changed ([agenda.md](agenda.md#the-daemon-asks-the-owner-itself)).
   Answering that Request confirms nothing: **Allow** is `POST /v1/config/confirm` and **Refuse** is `POST /v1/config/discard`,
   both a person's, from the Requests screen or Settings › Files.
   A staged login add or environment edit that names a secret reference asks for `loosen-config` bound to that
   immutable staged id, including credential changes applied through Runtimes' Logins port. Its challenge records
   that id; an unbound proof, another staged id or another act is refused before the change lands. Import and clone
   acts keep their existing unbound `loosen-config` confirmation (rule 4).
3. **The daemon's own writes are acknowledged.** A reviewed fleet change, a first-run import, a clone and
   the Warden settings form record the text they write as accepted before writing it, so the owner's own
   act is never held as if somebody else made it. **A save never discards a held edit:** while an edit to
   `warden.yaml` waits for confirmation, a save from the Warden settings form makes the owner's change to
   BOTH versions — the held edit, changed, stays in the file and stays held; the version in effect, changed,
   is what is recorded as accepted — and the form sends only the keys that changed, never a whole section.
   (On 2026-10-29 a save of the daily caps rendered the version in effect over the file and put a held price
   correction, $2 → $0.042, back to $2 a minute after it was written.) In the kernel this is
   `ConfigPort.writeAsOwner`, and a section save names its section in `within`: for each top-level key named
   there, the owner's mapping is merged into the mapping already in each version **one level deep** — a sub-key
   it names is replaced whole (`undefined` removes it), and every sub-key it does not name is kept, so the held
   version's own sub-keys survive. A named key whose new or current value is not a mapping is replaced, as any
   patch replaces a key. The schema, the loosening hold and the judge see the merged versions. The two versions
   are two writes (the version in effect is recorded as accepted, then the held text is written), so a crash
   between them keeps the held edit held and never puts it into effect.
   Gate's own writer (`ConfigFilesWriter.write`) alone also takes `within` and `deep: true` on the edit: `within` merges as above,
   `deep` (only with `within`) merges one level further, a list is replaced whole, and `deep` without `within`, a `deep`
   that is not `true` or a `within` that is not a list is refused. Its option `refuseIfHeld: true` refuses an edit that would
   be held as `would_hold` with its sentences, leaving the file and everything waiting in it untouched.
   Every PATCH of a file something waits in — `ConfigPort.write`, `writeAsCaller`, `writeAsOwner` and
   Gate's own `gate.yaml` saves — is made to BOTH versions: the caller's change is judged against the version in
   effect alone, and the held edit, changed, stays held.

   **A person's own save asks for the passkey BEFORE it writes.** Where `writeAsOwner` finds that the person's change loosens and
   Gate would let this device confirm it with a passkey, nothing is written and the answer is Gate's own
   `403 grant_step_up_required` (`loosen-config`), the one `POST /v1/config/confirm` gives. The app shows its passkey prompt and
   sends the same save again, which is then in effect; what somebody else left waiting still waits. A save that only tightens asks
   nothing. Without a passkey nothing is saved and nothing waits: the sentence names the way at the computer
   (`fy config show <file>`, then `fy config write <file>`). A ferret, a job, a device without the grant and somebody at the
   machine are answered as before. A save that names a secret goes through `writeAsCaller`: the Warden's
   route claims the one passkey before it writes, and so does Accounts' Docker switch, because a line of `accounts.yaml` takes effect only on a passkey its own route claimed; web search's keys are still held and confirmed. The kernel claims both kinds of save as the person's
   ([agenda.md](agenda.md)); a plugin's plain `write` neither asks nor is claimed.

   **A patch of a file that does NOT CHECK on disk is made to both versions too.**
   Something may have written a loosening straight onto the disk with a mistake beside it. Nothing is listed as held then,
   and a patch that replaces the mistake would put that loosening into effect.
   - The patch is in effect at once. A narrowed grant never waits for somebody else's typo.
   - If the patch repairs the file, what else loosens in it is held from then on, and named.
   - If the file still does not check, its text carries the patch too, so a later repair does not undo it. A text that is no
     mapping at all (not YAML) is left byte for byte.
   - A patch that would itself have to wait cannot wait in such a file: it is refused with the file's own problem.
   - A new file that was never in effect: a patch that repairs it is no yes to what it loosens, whoever makes it.
   - A set (`writeAll`) that still loosens over such a file is refused (`already_held`), and so is a patch in a set over a
     text that is not YAML (`yaml`): fix the file first.

   **An edit changes the key it names and no other, YAML aliases included.** `&a` and `*a` make two keys one value, so
   turning one off would turn the other off with it. Where that would happen the edit writes those aliases out in full;
   every other alias stays. A key written as an alias that repeats a key is refused, like any key written twice.

   **A WHOLE text saved over a file with a change waiting in it is held whole, whoever saves.**
   Waiting means one of three things: an edit held for the owner, a held removal,
   or an edit on disk that does not check yet (its loosening waits behind a bad key, so repairing that key is no different).
   The text is judged against the version in effect.
   If it still loosens anything, a new `${secret:NAME}` reference included, it is held.
   A passkey proof, the unlock and the host admin do not change that, with Gate's yes or without it.

   Why: the text on disk is the waiting edit with the saver's own line in it.
   A "yes" to that text would be a "yes" to a sentence nobody read.
   - Nothing is compared with the waiting sentences. A waiting 5000 does not make a saved 4999 safe.
   - The judge is not asked, so a passkey proof is not spent on a save that is held anyway.
   - A whole text that no longer loosens takes effect as before. That is how a person drops a waiting change.
   - Only `POST /v1/config/confirm`, by the exact etag that was reviewed, puts the waiting text into effect. A save gives it a new etag, so an older confirm releases nothing.
   - **A confirm does not move the etag** (it changes no text). A save that sends only the field the person changed puts back nothing they did not choose; a save that sends more than that can put an untouched value back. Budgets sends a login's whole entry (`docs/budgets.md`). These change only what the person changed: permissions, security settings, a device's permissions and unlock, the accounts' defaults, a secret's limits. Other saves may still send more.
   - A removal never puts a waiting edit into effect (the file goes back to its defaults).
   - A held REMOVAL is confirmed or discarded by an etag of its own, made of the text it would end and the sentences shown.
     So a yes to one removal never confirms a later one that ends more. The disk etag, for `ifMatch`, stays `absent`.
   - The raw editor and `fy config write` follow the same rule: saving the held text again no longer confirms it.
   - A person who repairs their own broken file and loosens in it confirms once more.

   What a person is told. Every sentence about a waiting save comes from `contract/config-waiting.ts`.
   It shows WHAT waits before it names any way to confirm, because confirming puts ALL of it into effect.
   In a terminal it names only `fy config confirm` without a file, which lists what waits.
   A ferret's words are made safe for one line first (`contract/terminal-line.ts`).
   These `fy` verbs exit non-zero when the save they made is held:
   `config write`, `machine set agent-control`, `daemon simple`, `plugin on|off`, `login budget`, `shell add` and `shell relock`,
   and every item verb (`mcp add|edit|rm`, and the same for the other item kinds).

   **What agents may control is saved one switch at a time.** `PATCH /v1/ferrets/agent-control` (Ferrets owns it) takes
   the switches the person changed and nothing else (no text, no file name, no other key), as the owner's patch of
   `agentControl`, merged one level deep into BOTH versions of `limits.yaml`. So a ferret's waiting `files: true` is neither put
   into effect nor discarded by turning `browsers` off (it keeps waiting, with a new etag: the one read before the save confirms nothing); the same switch waiting as ON
   and turned OFF by the person is off at once and the waiting ON is gone (the answer lists it as `replaced`). The route is a
   person's (a ferret and a warden are refused `owner_only`), asks `fleet.configure` and the same judge as `PUT /v1/config/file`,
   and over a `limits.yaml` that does not check it behaves as the writer does (a ferret's text is never repaired into effect: the
   person's switch is in effect at once, a text that is no YAML stays byte for byte, and otherwise the text takes the person's
   switch too and whatever else loosens stays held); it refuses (422, with only a count sentence, never the file's
   own words) a raise that must wait when there is no text to hold it in. The Agents tab starts from the switches IN EFFECT
   (`GET /v1/runtimes/machine`), shows the waiting value beside them only while the file really waits, follows a change of the file made elsewhere, and sends one call per switch it changed (off first).
   `fy machine set agent-control` sends the same call and says what is in effect from the answer.

   **A login's budget is saved one login at a time.** `PATCH /v1/usage/budget` (Usage owns it) takes ONE login with its whole
   entry (`{ login, budget }`, `budget: null` removes it) or the time zone ALONE (`{ timeZone }`), never a text, as the owner's patch of
   `budgets` merged one level deep into BOTH versions of `usage.yaml`. So a ferret's waiting raise for one login is neither put
   into effect nor discarded by lowering another login's budget; a change waiting for THE SAME login is replaced by the
   person's newer word (decided by jamila: the answer lists it as `replaced`, and the form and `fy` say so before the press
   when the file shows one waits). The zone is its own second call: any zone change loosens, so beside a lowered budget it
   would hold that budget too. The route is a person's (a ferret and a warden are refused `owner_only`), asks
   `fleet.configure` and the same judge as `PUT /v1/config/file`; a file that does not check is the writer's to handle
   (a patch over it keeps its text, a loosening that must wait over a text that is no YAML is 422 with only a count of problems, never the file's words, and the answer's
   `problem` says the file has one). The Budgets form starts from the budget IN EFFECT (`GET /v1/usage/budgets`), shows the
   waiting value beside the field while the file really waits, puts a held raise back to the value in effect, and follows a change of the file made elsewhere (a confirm elsewhere included); `fy login budget` sends the same call
   (its `--json` always carries `outcome`, `waiting`, `replaced` and `problem`).

   **Declared gaps of this rule** (named, not fixed here; the next change):
   - A grant or security save over a waiting change is answered as saved, without a word that something else waits; it is listed in Settings › Files and by `fy config confirm`.
   - Over a file with a problem, `fy login budget`, `fy daemon simple` and `fy plugin on|off` (and the app's plugin switch) may still say "already" when the file's text says so.
   - The held answer does not yet name the key paths that differ (`pending.keys`).
   - Packs, Proxies, browser identities, the raw editor and the item forms say "saved, but not in effect" without saying that the person's own change waits too.
   - **Voice files (`machine-engine-choice.tsx`, `elevenlabs-voice.tsx`, `use-machine-voice-cleanup.ts`):** the reply voice and the clean-up form say what waits (the shared words, and "Your change waits with it" when something else already waited), read the file's `pending` state also after a reload and on a `kernel.config-changed` frame, and judge a save by the PUT alone; the Speech model form shows what the machine RUNS (the engine answer), says "Your change waits with it" after a held pick, and reads the engine again on the frame; its held line goes only when voice.yaml was READ and no longer waits (its own save's frame, which can come before the save's answer, never wipes it, and no other error is cleared). What a Voice form shows while the file waits is what is SAVED, not what is in effect, and the page says so; the daemon's ElevenLabs status does not yet carry the provider that is in effect.

   The lessons settings and the default-account lines (`accounts.yaml`) go through `writeAsOwner`, with only
   the changed keys, or lines, beside a held edit.

   In every case the caller's change is judged against the version
   in effect alone. The held edit, changed too, is then judged afresh against the new version in effect and stays held
   while it still loosens it, so a person changing one field puts another caller's held edit into effect only by making
   it harmless — never by confirming it. Beside a held REMOVAL that happens when the change leaves removing the file no
   longer a loosening (a confirmed raise of a limit, after which removing the file would lower it): the caller's change
   is answered written, naming what it loosened, but it does not stay in effect — the other caller's held removal goes
   into effect instead, the file stays gone and the defaults apply, never anything looser than the caller's change. A
   patch made beside a held NEW file (no version in effect yet) is judged against no version, as the new file was. When
   it is not held, it creates the version in effect from the defaults plus that patch, and the held new file, patched
   too, stays held while it still loosens that version; when it is held, it waits with the held new file and nothing is
   in effect. What is asked of that change differs by call. `writeAsCaller`: a loosening of its own asks Gate's judge, a secret reference it
   adds asks the owner question, and one that only the held version names is never the caller's to confirm. `write`
   and `writeAsOwner`: a loosening of their own asks Gate's judge, and a secret reference they add is always held
   (they ask no owner question). Gate's own `gate.yaml` saves: Gate's routes have already decided the caller may
   make the change and pass it as confirmed (`confirmedLoosening`), so the kernel asks no judge. When the caller
   changes the very field the held edit staged, the caller's value is the value in both versions.

4. **A change of several files lands whole or not at all.** A change that spans files — a runtime, its profile
   and its model set — is ONE act in the kernel, `ConfigPort.writeAll`, never several writes a reader could see
   half of. Every document of the set is checked as a single write checks one (its own file, its name, YAML, a
   raw secret, the schema, its own `ifMatch`) and judged as a single write is judged — against the version in
   effect, by the same Gate judge with the caller's actor, an added `${secret:NAME}` held for the owner whatever
   the judge says — **before anything is written**. So one document refused refuses the set and names it; one
   stale is a conflict that names it; and **one document that would be held holds the whole set**: nothing in it
   is written or takes effect, and the answer names that document, what it loosens, and says the set is held, so
   the owner makes the change in an act Gate's judge lets through. A set that touches a file with another edit
   held is refused until that edit is confirmed or discarded (a set never discards a held edit and never carries
   one into effect), as is one that touches a file the kernel cannot read back.

   **What a crash does.** Before the first file is touched, the kernel writes an intent record
   (`state/kernel/config-write-set.json`: every file of the set and its accepted record as they were) atomically
   and synced. Files are then written one by one (each atomically, as a single write is), then their accepted
   records, and the record's removal is the commit. A daemon that stops anywhere before that removal — between
   two files included — finds the record on its next load (boot loads first) and puts every file and every
   accepted record of the set back as they were before anything is evaluated: the last good version of every
   document is in effect and none of the set is. A disk failure the daemon survives is put back the same way at
   once, and the write throws. What it does not promise: the removal itself is not synced, so a power loss just
   after a set was answered `written` can bring the record back and put the WHOLE set back — never half of it. A
   record that cannot be read is said once in the log and left alone, and its files are judged as they are.

   Gate's judge spends a remote device's one step-up proof on the first loosening it lets through, so a set with
   **two** loosening documents is held for a remote device (the second ask finds the proof spent). It fails
   closed. **An import and a clone are ONE act** (Gate's `openLooseningAct`, opened by
   `POST /v1/runtimes/proposals/:proposalId/apply` for `setup.import` and `clone.import`): they write several owners'
   files (a login, Claude Code's settings, Runtimes' own set), so a remote device's passkey proof is claimed **before
   anything is written** and covers every loosening of that one request until it ends. The proof is the one PROVED FOR
   `loosen-config` (a passkey proved for another act, or for none, never confirms an import), and the route names
   that act on its very first `403 grant_step_up_required`, so one ceremony completes it, a machine that asks a passkey
   per act with a `0`-minute window included ([grants.md](grants.md#the-unlock-and-the-passkey-step-up-inside-it)). A device with no such proof
   (an unlock is never one) is answered `403` with the `loosen-config` act and nothing written, the change still
   pending, so the app asks for the passkey and sends the same apply again. The act opens **inside the service's
   serialised apply**, once the change is resolved and before any work (an apply that raced another is judged on the
   change as it really is, never on a read taken before its turn), and it is bound to the **request's own lifecycle**:
   a request that ended while it waited its turn (a carried session that closed aborts its requests) consumes nothing,
   takes no passkey and writes nothing (`499 request_aborted`), and one that ends mid-way closes the act, so a later
   loosening of that request is held. Before this, a phone's import wrote the settings, then Runtimes' set (a new
   instructions item loosens) was held and thrown: a `409` after a partial write. Every refused, held or unfinished
   apply is one daemon log line (`runtimes: a change was not fully applied`: the change id only when this daemon minted
   it, its kind, the status and a FIXED code — never a path segment, an error's name, a sentence or a value); what an
   executor leaves held or refused behind a `200` is read from structured state it reports, never parsed from its words.
   A login's or Vault's earlier write is not undone when a later owner refuses (accepted scope limit: the `409` lists
   the settings and components that landed, not those). Any other request that writes two loosening documents still holds
   the second (declared GAP).

A home from a build that took such a first `runtimes/<name>.yaml` without a word is looked through once, at its first start: the
file stays as it is on disk and waits like a new one. `state/kernel/config-first-look.json` says that this was done; if it cannot be
read or written, the next start asks again. A file that was put right or removed since keeps the question it has; one that does not
check is looked at again at the next start. Going back to an older build and forward again asks nothing a second time: the older
build takes a waiting file into effect, and the note is still there.

What is in effect is recorded in the state home (`state/config-accepted.json`), file by file with its text,
so a last good version survives a restart and a confirmed loosening is not asked about again. A missing or
unreadable record reads as empty — every file judged against the defaults — which holds back any loosening
until it is confirmed again. **That includes every login file and `limits.yaml`: with the record lost, no ferret starts
until the owner allows the login.** `fy config status` lists what waits, one item each; `fy config confirm` (or Allow on
the request on Settings › Runtimes) puts a file back in effect.

**One bad file stops nothing else; the version in effect decides.** A login file that waits for the owner (a hand edit that
loosens it) or has a mistake goes on giving the version in effect — the old one while an edit waits, the last good one while it
is broken — to every reader: a launch, a change, a publish of the runtimes on it, the test and the usage read. Runtimes on
other logins never notice. A login with no version in effect at all (its first file never checked) is set aside alone, with
the runtimes that name it. The one thing a login still withholds is a variable of its version in effect that looks like a raw
secret: the login then keeps no variables for a home (names only, never a value), a change that would write a home with a
stand-in is refused naming `config/logins/<id>.yaml`, and no wrapper, home or manifest is ever written with a stand-in. Settings ›
Runtimes says it for both states in the same words, comparing the file with the logins the page has loaded (each of those has a
version in effect): `config/logins/<id>.yaml waits for your OK. Until then the version before it is used.` (with the one line whose Decide opens
its Request) or `has a mistake in line N. Correct it in Settings › Files. Until then the last
good version is used.`; for a login that is not in that list (its first file waits or is broken, or the record of what was in
effect was lost) a broken file says `No version of it is in effect, so no ferret can start on this login until then.` and a waiting
one `Until then this file is not used, so no ferret can start on this login.` (the request stays in Settings › Files whether or not a
page has it open). A login file that was taken away waits too (every removal of one does), and the login stays as it is until then:
`Taking away config/logins/<id>.yaml waits for your yes.`

The watcher reads a fingerprint of the tree (size, modification time and inode per file) when one of the
tree's directories reports a file event, and every 30 seconds anyway for an event the platform lost — once
a second where there are no file events — and loads after a 300 ms quiet period. Every directory is
watched on its own, because a platform watcher that follows a tree misses a file created in a new
directory, and a missed save is a broken file nobody is told about.

Readers that run on a timer — the fleet and credential catalogues, presets, model catalogs, the usage
feed, the Warden — answer from the last load and never scan the directory themselves. A load happens on
their first read, after a file event in the tree (which marks the last load stale at once, before the
watcher's debounce), when the watcher settles on a change, and after this daemon's own writes and
confirmations (a reviewed fleet change loads as soon as it is applied). Decisions about authority still
load first: an agent-control switch, Pack mode's limits, a launch, and judging a reviewed change stale —
so a tightening is in effect the moment it is saved and an edit made just before an apply is never missed.

A link is never followed — not by the daemon, not by `fy config check`. `GET /v1/config/file` returns a
file's text to a caller off the machine, so a link planted in the directory would otherwise read any file
the user can. A link, or a file over 256 KiB, is reported as unreadable and keeps its last good version; a
text over 256 KiB from an agent (`config_validate`, `config_write`) is refused in one fixed sentence before any
of it is read.

A file that is not UTF-8 still reads and keeps its last good version, but every write over it (single, owner,
held, set) is refused (re-save it as UTF-8): saving would replace the bytes nobody edited with U+FFFD. A set
refuses it even when the set only removes it, because the set's intent record keeps each file as decoded text, so
a roll-back would put U+FFFD back; the removal of the whole file by itself is not refused, as it journals
nothing. Discarding a held edit over such a file is the owner's own act and is not refused: it restores the
version in effect as UTF-8, and the held bytes go.

## Secrets never go in a file

A secret lives in the secret store (`fy secret set NAME`) and a file names it as `${secret:NAME}`
([secrets.md](secrets.md)). A file holding anything that looks like a raw key — a known provider prefix
(`sk-`, `sk-ant-`, `sk-or-`, `AKIA…`, `ghp_`, `github_pat_`, `xox…-`, `gsk_`, `csk-`, `AIza…`, `glpat-`)
anywhere, or a high-entropy value under a key ending `KEY`, `TOKEN`, `SECRET`, `PASSWORD` or `CREDENTIALS`
— is refused like a file that does not parse, and the issue never repeats the value. The text is scanned
line by line as well as by value, so a key left in a YAML comment or a tag is refused the same way, its issue
naming only the line. Before 5.0 a comment was not scanned and such a file was accepted.
A shell default (`${NAME:-literal}`, with `-` `=` `+` as well) is judged by its LITERAL alone, by the same tests, whatever its NAME: an empty one, a path, and a `${NAME:?message}` message are not secrets, and a random literal is one under a long plain NAME too; `$NAME`, `${NAME}` and `${secret:NAME}` stay pure pointers.

## What a read shows

`GET /v1/config/file` and the agent's `config_read` ask one function, so every caller is shown the same text: a
ferret's token, a `--limited` device, the owner's paired device and the host admin alike. Who may read a file is the
grant's answer; what a read shows has no "raw" class. The owner at the machine reads the raw file in their editor.

- **A value that looks like a credential is replaced by `‹hidden›`.** A launch flag or an MCP argument holding a
  token, a value after a secret-named flag or key (`--token v`, `API_KEY=v`, `Authorization: Bearer v`), a URL's
  password and a URL's secret-named query parameter are cut, value only: the flag, the key, the URL's user and host
  and every `${secret:NAME}` pointer stay. The rule is the one the Runtimes screens follow for a component's flags
  ([secrets.md](secrets.md#secret-shaped-values-in-a-files-text)).
- **The one settings rule decides the rest** (`hiddenValue`, `@ferretry/std/credential-words`; the Runtimes screens ask
  it too). After the word cutter, a string it left whole is hidden when that rule says so: a value under a sealed
  field's key (`iv`, `ciphertext`) and a key-like run (a long base64 or hex-looking run with enough variety). In a
  text with blanks (an instruction, a note) only the run is cut and the words around it stay; a text with no blanks is
  cut whole. **Still readable here, as before:** a bare 40/64-character hex (a commit id, a content hash), a kebab word
  (words joined by `-` or `_`: `review-loop-manager-for-large-pull-requests`), a `/nix/store/<hash>-name` path (its name after the hash is judged too: a key-like tail glued to it is hidden), a
  model name, a path and a URL with no credentials. **Newly hidden here, and said plainly:** a UUID (or a string that is
  one), an id such as `fy_daemon_<32 characters>`, and any other long key-like run. A file with a value hidden whole
  cannot be saved back as whole text (the mark is refused, below) or exported; edit that key at the machine, or
  patch another key. A file that writes the same hidden value in two places, one of them a comment or a key, or that
  holds more than 100 hidden parts, is withheld whole (`unmaskable`; it was shown before: the safe side). **Open gaps,
  the same on every earlier version:** a key-like run in a comment, in a mapping
  KEY, anywhere in a file that does not parse (the unparsed check does not ask the rule), and a sealed field's value
  written as a block scalar (`iv: |`), as `iv: {value: …}` or with a blank in it are still shown. After 5.0.
- **Comments, key order and layout stay.** Only the changed scalars are rewritten. The YAML library's round trip
  normalises the spacing of a flow list and the spacing before a trailing comment. A text with nothing to hide is
  returned byte for byte.
- **The etag is a keyed digest (HMAC-SHA256) of the text on disk**, not of what is shown, so a read of a masked file
  still names the file a write must match (`If-Match`). The key is the daemon's own and no reader holds it, so an
  etag cannot be used to test a guess at a hidden value (`docs/secrets.md`).
- **A masked text saved back is refused.** A write that holds more `‹hidden›` than the file on disk, or a value that
  holds one where the disk value at the same place does not, is refused as a `schema` issue at its line ("a value hidden
  from the device or agent that read this file is still ‹hidden› here; nothing was written"), so the mask is never
  written over a real value. The fix is to type the real value at the machine or replace the mark with
  `${secret:NAME}`. A patch of another key of such a file is still applied.
- **A name is read the way the write rule reads it.** A flag or key is a credential's when its name ENDS in `key`,
  `token`, `secret`, `password`, `passwd` (plural too) or `credential(s)`, dashes ignored (`--key`, `--tokens`,
  `--apitoken`, `--clientsecret`, `--ssh-key`, `SIGNING_KEY`), or holds a word such as `AUTH` or a pair such as
  `API_KEY`. It over-hides on purpose (`--model-key v` is cut; so are a path after `--ssh-key`, `--public-key` or
  `--signing-key`, `--monkey`, `--hockey`, `--key <anything of 8 or more characters>` and `--keys a,b,c`), and every
  flag secret the write rule refuses is cut, or the file is withheld (`unmaskable`).
- **Text glued to a `${secret:NAME}` pointer is cut.** `API_KEY=prefix${secret:X}`, `--token prefix${secret:X}`,
  `API_KEY=${secret:X}?model=short` and `Authorization: Bearer v${secret:X}` hide the whole value (the raw part is a
  credential written next to a pointer); one pointer alone, quoted or not, stays shown. A `,`, `;` or `&` right after
  the pointer ends the key's value, and the text after it is cut too (`--key ${secret:X},v`), unless a key of its own
  starts there (`--set=a=1,API_KEY=${secret:X},b=2` is shown). A key of its own followed by another `,`, `;` or `&`
  and text with no key (`--key ${secret:X},b=2,v`, also with several keys or quotes) is cut whole; this over-cuts
  innocent text of that shape too (`${secret:X},b=2,c`); keys only (`${secret:X},a=1,b=2`) or a trailing separator
  (`${secret:X},b=2,`) stay shown where the write rule accepts them (`--set=a=1,API_KEY=${secret:X},a=1,b=2`); under a
  credential flag (`--key ${secret:X},a=1,b=2`) it refuses them, so they are cut whole. A value that holds a pointer and raw text in any piece of it and that the write rule
  refuses whole is cut whole, value start to word end, so this over-cuts the pointer and innocent text in it too (a
  credential-named `--key prefix${secret:X},v`). A URL password glued to a pointer
  (`https://u:${secret:X}abcdefgh@h/p`) is shown, and the write rule accepts it too: a shared GAP.
- **Some texts are withheld whole.** The route (`GET /v1/config/file`) answers one comment line (a save of it is
  refused, so it never wipes the file) and `config_read` answers an empty `text` with the reason in its summary; the
  route's issues say why too. The reasons: `raw_secret` (it holds a raw secret, which is also refused on write),
  `too_large` (over the cap), `unmaskable` (a value in it could not be hidden safely: a cut value still written
  somewhere, or a text in which the write rule still finds a raw flag secret after the mask, so a mask that missed
  something shows nothing) and `unparsed` (the file does not parse as YAML, so the values to hide cannot be told, but
  only when the raw text holds a word the cutter would cut or a credential after a secret-named key; any other
  unparsed text is shown as it is).

What this does not do: a word shorter than 7 characters is never searched for a cut (`MIN_CUT_WORD`), and a value
under 8 characters is no credential by a secret name (a URL's password is cut at any length); a password stuck to `-p`
that holds a plain `=` or blank is not cut; and a text that does not parse can
show what neither check recognised. The full list is in [secrets.md](secrets.md#secret-shaped-values-in-a-files-text).

## Editing

Every program that writes a file computes the value it wants and edits the existing text with the `yaml`
package's Document API: only the keys whose value changes are rewritten, a removed key is deleted, a list is
edited item by item, and the owner's comments and key order survive. A default the file leaves out stays
left out.

| Editor                           | How                                                                                   |
| -------------------------------- | ------------------------------------------------------------------------------------- |
| Any text editor                  | edit, then `fy config check`                                                          |
| A script                         | `fy config show <file>` for the etag, then `fy config write <file> --if-match <etag>` |
| The app                          | Settings › a machine › **Files**: status, issues, Open file path, **Edit as YAML**    |
| `fy component\|profile\|login …` | reviewed fleet changes, written into the files                                        |
| An agent                         | the `config_read`, `config_validate` and `config_write` Ferretry tools                |

## Routes

| Route                          | Grant                                                                                                                                                                      | Does                                                        |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `GET /v1/config/status`        | `fleet.use`                                                                                                                                                                | every file, its state, every issue, every held edit         |
| `GET /v1/config/file?path=`    | the file's capability, `use`                                                                                                                                               | one file (or the starter a new one begins with) + etag      |
| `PUT /v1/config/file`          | the file's capability, `configure`; `If-Match: <etag>`                                                                                                                     | write a file that checks; a loosening may be held           |
| `DELETE /v1/config/file?path=` | the file's capability, `configure`; `If-Match: <etag>` (or `?etag=`) required                                                                                              | remove one declared file; a loosening removal is held       |
| `POST /v1/config/confirm`      | the file's capability, `configure`; fresh passkey remotely                                                                                                                 | confirm one held edit by its etag                           |
| `POST /v1/config/discard`      | the file's capability, `configure`; no passkey of its own (it only tightens); never an agent                                                                               | drop one held edit by its etag                              |
| `POST /v1/config/confirm-set`  | each file's capability, `configure`; ONE fresh passkey proved for this list (`loosen-config`, bound to the list's digest)                                                  | confirm up to twelve held edits by path and etag, one touch |
| `POST /v1/config/discard-set`  | each file's capability, `configure`; no passkey of its own; never an agent                                                                                                 | drop a list of held edits by path and etag                  |
| `PUT /v1/accounts/defaults`    | `secrets.configure`, and the file's `configure` (fleet); fresh passkey remotely to set or change a line, none to remove one (!A243)¹                                       | the owner sets or clears one default account line           |
| `PUT /v1/accounts/:id/switch`  | `secrets.configure`, and the file's `configure`; fresh passkey remotely (and refused to the machine's admin token) only to turn an account to `auto`, none to turn it down | the owner sets what ferrets may do with one account         |
| `GET /v1/config/asks`          | a person; `fleet.use`                                                                                                                                                      | what ferrets ask the owner for                              |
| `POST /v1/config/asks/answer`  | a person; the file's capability, `configure`; fresh passkey remotely for a yes                                                                                             | allow or refuse one ask, or put its restart off             |
| `POST /v1/config/asks/undo`    | a person; the file's capability; a fresh passkey remotely only when going back allows more                                                                                 | put back what a yes changed, or keep it, for 10 seconds     |
| `POST /v1/agent/config`        | the agent's session credential; Ferretry settings on                                                                                                                       | the `config.*` tools                                        |

**What `GET /v1/config/file` says differs in three values from the fixed file-kind list it replaces**: `kind` is the id of the
plugin that declares the file (it was a file-kind name such as `machine`), `schema` is the schema file's name
(`updates.json`; it was a schema id such as `warden`), and a file that is not there yet begins as its modeline alone
(there are no per-kind starter texts). The members, their types and the other values are unchanged, and no consumer reads
`kind` or `schema`. A confirmation names the held edit by its path and its FULL etag, and the daemon compares that etag
with the disk inside its write queue, so a file that changed after the review is never confirmed.

### One approval for several changes

A ferret that adds a model writes a login, a profile and a runtime one file at a time, and each file that loosens is held.
They are asked about **once, and approved with one passkey touch** (the owner's ask, 2026-12-25: "make many changes at once and
make 1 request for all the changes, instead of unlocking the passkey like 10 times").

- **One item for one job.** The held files **one ferret** made (named by the session credential that claimed each write)
  are one Request, raised once the ferret has been quiet for 20 seconds (at most 2 minutes after its first file), so the
  owner's phone is called once. A file that joins an open item adds nothing to the agenda; it is on the page, which draws the
  machine's held files of that maker as they are now (`GET /v1/config/status`, each pending file says its `set`). If the
  owner closed the item, a file it did not cover is a new item (key `.<n>`). Who made which file is kept across a restart in
  `state/kernel/held-makers.json` (path, etag and ferret id, at most 200; no sentence, no value); a file that cannot be read
  leaves each file alone, its maker not known, never a guessed one.
- **Some stay alone.** `accounts.yaml` (a lasting choice in the owner's name), an edit with the owner's own save in it, one with
  a later change nobody claimed, one whose maker is not known, and every file past the twelfth of one maker.
- **Nothing that loosens is hidden.** The page draws every sentence of every file, whole, above "Approve", with who made it;
  a count over a closed list is never what the owner decides on. A file that moved while the owner looked is marked "edited
  since you opened it", a file that joined "added while you were reading", and neither is ticked until the owner has looked at
  it again. A file that says it cannot be allowed here has no tick.
- **One touch for exactly this list.** `POST /v1/config/confirm-set {items: [{path, etag}]}` (one to twelve, each path once). The
  daemon makes the subject itself from the sorted `path@etag` list (`confirm-set:v1:<sha-256>`), never from the body, and
  Gate opens one loosening act bound to it (`Admission.openConfigSetAct`: the kernel is a leaf and does not open Gate's act).
  A passkey proved for that subject opens this list and nothing else: a proof for one file does not open it and a proof for
  the list does not open a single confirm. A device without one is answered `403 grant_step_up_required` whose demand names
  the subject; the app proves it and sends the same list again.
- **Look first, then claim.** Each file is looked at before any proof is taken: still held at this etag, may this device change
  it (the file's own grant, as today: `warden.yaml` asks `warden`, `browsers.yaml` asks `browser`), not a file that is
  only confirmed alone. With nothing left, no touch is asked and none is spent. Inside the act each file goes through the
  same `confirm` as alone, by path and FULL etag in the writer's queue, a login before the profile that names it and the
  runtime last, so a half that stays is the harmless half.
- **One refusal never stops the others.** The answer is one line per file: `confirmed`, `changed` (it moved after the page was
  drawn: still held), `gone`, `alone`, `cannot`, `refused`. Nothing is rolled back. `discard-set` is the same list dropped:
  no passkey, the same etag rule, never a ferret.
- **Audit.** One record per call (`config-confirm-set` / `config-discard-set`) naming the paths put into effect, never what changed.
- **The ferret hears ONE message.** After Approve all or Refuse all, Asks' kernel view tells each maker once (paths and what became of
  each, never a value or a sentence; the send id is made from the results, so the same results are one message).
- **GAP:** only a FERRET's changes are one touch. The Runtimes / Logins "apply all" for the app's own changes follows; each change
  made in the app still asks for its own touch until then. With a passkey for each act turned on, a file in a list answers
  "cannot be changed from this device", which is not true.

¹ Removing one default can still change which account an input offers first: a narrower line (a project or a folder)
that is removed lets a broader `sites` line for the same place apply. Removing never adds an account or a line, and
owner decision !A243 accepts it as tap-free.

The file's capability is `warden` for `warden.yaml` and `fleet` for everything else. A loosening `PUT` is in
effect at once only for somebody at the machine or a device that proved a passkey for the act; anyone
else's is written and held. `DELETE /v1/config/file` is bounded the same way: a declared file only, Gate asked per file
as for a write, the etag it was read at required (`428` without one, `409` when the file moved), and a removal that
loosens (a budget, a rule) is held with the file still in effect unless somebody at the machine asked. GAP: a remote
device's passkey proof is never spent on a removal, so its loosening removal is held. `PUT /v1/config/file` is a person's route (`caller: 'person'`): a ferret's
credential, or the admin token naming a ferret's session, is refused with `403 owner_only` before the body is read,
so `fy config write` from inside a ferret is refused too. A ferret's one write door is `config.write`
(`POST /v1/agent/config`), where every loosening is held. An agent never confirms, and no agenda answer
confirms for it ([agenda.md](agenda.md#confirming-a-configuration-change)): `POST /v1/config/confirm` is the one door.

### A ferret asks for a plugin or a setting

A ferret may not write `plugins.yaml`, and no other file while "Ferretry settings" is off. It may **ask**: for plugins with the tool
`plugin_ask` or, in its own pane, `fy plugin on|off <id> --why "<reason>"`; for settings with the tool `config_ask` (the file, the
setting by its names from the outside in, and the value; no value takes it away). Asking needs no switch, because an ask changes nothing.

- **The ask stands beside the files** (`state/kernel/ferret-asks.json`), not in one as a held edit does. So it never stands in the way
  of the person's own changes, and an ask to turn something off or to allow less waits too.
- **It is one Request** (raise key `ferret-ask:<id>`, the kernel's kind `ferret-ask`), drawn whole in the window, the
  asking ferret's chat, its item and a list. An answer to the agenda item itself is refused.
- **What it shows is what is done.** Plugins: every one that changes, also what comes along (what it needs, or what needs it), what each is
  for, and what it lets ferrets do or spend, in the program's words (`PLUGIN_ASKS`). Settings: every line that changes, as it is and as it
  would be, with what the file's own rule says it allows more of; what cannot be shown whole (a value that looks like a key, one that is
  too long) cannot be asked for, and a stored secret is only named. A setting stands under its plain name with its key small beside it
  (`names` of the file's own definition), and where the file says nothing, or a share of something, the Request says what holds: "Now: not
  set, Ferretry uses 28 GB" (`inForce` of that definition). The ferret's reason stands under that, marked as its own: one plain
  line, at most 280 characters, no link, no picture sign, nothing that looks like a key. The yes carries an etag over all of it and over
  the version of each file; when anything moved, nothing is changed and the Request is read again.
- **The yes to a plugin is the switch of Settings › Plugins** (`pluginSwitcher`: the same judge, writer and record). **The yes to settings**
  is one act bound to this very ask, through the person's own writer: only the asked lines move, comments and the rest stay. Both ask for
  the passkey, for less as well as for more: a plugin as its switch in Settings does, settings with one touch that covers exactly what is
  listed. A device that may not change the file in Settings cannot do it here.
- **The restart is the person's.** After the yes to a plugin the Request says what a restart does to running ferrets and offers
  **Restart now** or **With the next restart**. Nothing restarts by itself. The ferret is told the answer, and again when the plugin runs.
- **What may be asked is one file** (`packages/core/kernel/contract/ferret-ask.ts`). Plugins, on and off apart; never who gets in and how
  the machine is reached, logins, runtimes, updates, nor a guard to go off (Warden, Accounts, Agenda, Usage, Git accounts, Proxies). A plugin
  that is not in the table is never askable; a test fails when a new one is left out. Settings: the files the agent's tools may name
  ([Agents](#agents)), by that exact path, and in them never what agents may control, the Warden's switch, judgement,
  own acts and keys, the limits as a whole, the agenda's reminder, or the choices about saved sign-ins (`GUARDED_SETTINGS`). And, asked
  about but never written by a ferret, single settings of files its tools may not name (`ASKABLE_SETTINGS`): the limits of loops, watches and
  terminals, Board's limits, Tidy, web search, creative tools, the writing text, when things are archived, and
  layouts and themes. That is a list of what **may** be asked: a file or a setting nobody put there is never askable, and a test fails until it
  is sorted. Left out on purpose are the switch and the file of a single loop, the environment of terminals, shells, when things are deleted, the
  price above which a creative tool asks first, the board starting ferrets by itself, and every setting of a single project (Board's limits of one,
  pull request notices), because the Request can only show the project's number. What goes for good, costs money or reaches every
  ferret is said above the lines, and the writing text is shown whole, as it is and as it would be (at most 4,000 characters each).
- **No nagging.** One open ask per ferret (up to five plugins, or twenty settings), ten on the machine, and after a No no ferret may ask
  for the same plugin or setting for 24 hours; the refusal says until when. The person's own change is not touched by that.
- **It leaves by itself,** and says why: the person made the change by hand, its ferret ended or is gone, it would now take another plugin
  along, the setting itself moved, or another change waits in the same file. Put away in the agenda, it counts as a No.
- **A daemon that stops between the yes and the write** reads the files when it is back: the ask is open again, or allowed, or it says that
  a part may be done. A word to the ferret that could not be sent is sent later, once.

#### Undo, for ten seconds after the yes

After the yes the ask says "Changed" and offers **Undo** for 10 seconds (`UNDO_WINDOW_MS`, `packages/core/kernel/contract/ferret-undo.ts`).
A press puts every file touched back as it was, text for text.

- **The daemon owns the deadline and the earlier text** (`state/kernel/ferret-undo.json`, written in the step of the yes). The page only
  draws the seconds the daemon says are left, so a reloaded page still shows the line, and a daemon that restarts inside the ten seconds
  keeps counting. When the time is out the entry is deleted: the old text is nowhere, and no route returns it. It holds settings text
  only; a file whose earlier text looks like a key, or is too long (100,000 characters, 150,000 for one change), is not kept and no Undo is
  offered, and the ask says so.
- **The press is the person's write, as the yes was**: `POST /v1/config/asks/undo`, the same judge for each file, the version the yes
  wrote as `If-Match`. A file changed since (by the person's own hand, or another change) is never written: nothing is put back and the
  words say which file moved. Only a way back that **loosens** (the writer judges it: a limit that was lowered goes up again, a plugin
  that was turned off goes on, a new file is taken away) asks for a passkey, bound to that press, and the ask says so before it is
  pressed. A way back that narrows or gives no right goes back by one press with none.
- **What can blind the app goes back by itself** unless the person presses **Keep** (one table, `BLINDING`: `layout.yaml`, `layouts/*`,
  `themes/*`; anything not in it is harmless and gets the Undo line only, and a plugin switch is never put back by itself: it takes hold only at a restart, so a plugin that has not started has blinded nobody, and one the person restarted since is theirs). The daemon does it at the deadline
  as an act with no caller, also when the page is closed or dead, and a daemon that was stopped at that moment does it when it starts.
  It is made only when the way back narrows: the writer is not told it may loosen, so one that would loosen, or a file that changed,
  is not touched and the ask says so (such a change shows "this will not go back by itself" from the start).
  A press of Undo that is answered "passkey needed" holds its entry for a minute while the passkey is asked for: a look of the same yes that would go back by itself
  waits for that minute too (the passkey cancelled or never given: up to a minute more), and goes back when it is over, or is put back by the second press.
  The return by itself, a press of **Undo** and a press of **Keep** each leave a line in the Security log ([audit.md](audit.md)), the
  ask's id and the titles only, never text; the daemon also says it in its own log.
  A return by itself writes the file, then its line, then tells the ferret, and only then forgets the change. A daemon that ends in between finishes it when it
  starts: a file that already stands as before counts as returned, and the log keeps one line for an ask.
- **Plugins are honest:** only `plugins.yaml` goes back. A switch takes hold at the next restart, so while none happened a put back
  means nothing ever ran differently; once the plugin runs so, the words say that going back takes a restart too, which is the person's.
  What a change already did (a limit that let ferrets spend, a run that started, what Tidy cleared) is not undone: the words say so.

Declared gap: a whole file cannot be removed by an ask. Several files are
written one after another: when one moves at that very moment the others stay written, and both the person and the ferret are told which.
The ask of an ended ferret leaves about a minute after it ended; one that is owed its return (after a restart of the computer) keeps its ask, and what it has to be told waits until it is back, for a day at most.

## Default accounts

`account-defaults.yaml` says which account a sign-in input offers first, for a place where more than one account
could sign in. Three maps, each from a **place key** (a site's host such as `app.clickup.com`, or `tool@host` for a
terminal) to an **account handle**:

```yaml
sites:
  app.clickup.com: CLICKUP_A # every session on this machine
projects:
  ferretry: # a project's id, or its exact name
    app.clickup.com: CLICKUP_B
folders:
  ~/Workspace/personal/scratch: # an absolute folder, or ~/…, for a session on no project
    github.com: GITHUB_WORK
```

The daemon feeds this file to the input and to `account_hint` ([which account is first](input-requests.md#which-account-is-first-and-why)):
the project is the asking session's board project and the folder its recorded working directory (Unfiled only), both
read by the daemon and never given by a ferret. A site line also accepts a place named by an account's `match` hosts.
Changing a line is one queued read-modify-write step, so two changes made at once cannot lose one.

The input chooses by the ferret's own hint, then the project line, then the folder line, then the site line, then
the only sign-in matched ([input-requests.md](input-requests.md#the-next-time-one-tap)). A default only ever
chooses among the sign-ins the daemon already matched; it never adds one.

**Every change is the owner's.** (Honest-client until the ferret wall RF-2/RF-5: a ferret that calls the admin-token
routes without its session id is treated as the owner at the machine, and could also write `state/config-accepted.json`
directly. The held rule is a wall for the `config.write` door and the owner's route for a paired device.) Adding, changing or removing a line is a loosening in the sense of rule 2 — it
changes which account the owner is offered first, in the owner's name — so a ferret's `config.write` to this file
is only ever a **held suggestion**, removals included (!A162) ("changes which account an input offers first for `<key>` in <scope>"), and the
version in effect stays as the owner last confirmed it. The owner sets one line with `PUT /v1/accounts/defaults`
(`{ scope, within?, key, account }`; `account: null` clears it): at the machine it is direct, from a paired device
it asks the passkey step-up that confirming a held edit asks, except that **taking a default away needs no passkey** (owner decision !A243). The same holds for the owner's raw write of the file, `PUT /v1/config/file`: the daemon compares the version in effect with the new text, and a write that adds no line and changes no line's account puts the removal into effect at once; the comparison is the daemon's own and the caller's door decides who is writing, never anything a client sends. A write that removes one line and changes or adds another still asks, and nothing of it is in effect until it is confirmed. Every other door stays held: a ferret's `config.write` (any touch of this file, removals and emptying it included), and an edit made on the disk or a deletion of the file, which the daemon cannot attribute to the owner. The held item says why in its own words, "Ferretry can't tell who edited the file, so it waits for you", and a removal made through the app or `fy` takes effect at once instead. That one write goes through the comment-keeping
editor, is in effect at once, and **does not confirm anything else** — a ferret's other held lines stay held. A
defaults file that does not check is never written over; fix it first (`409 defaults_file_invalid`). A line for an
account that does not exist, or has no sign-in on that key, is refused (`409 no_sign_in_here`); clearing a line is
always allowed. The answer is the lines actually in effect after the write.

**Lines follow the accounts.** An account's rename rewrites its lines to the new handle, its delete removes them,
and a merge points the merged account's lines at the one that kept the sign-ins (the kept account's own line for
the same place wins) — all in the owner's same act. A handle that is created, or renamed to, also has any line
already naming it dropped first, so **a new account never inherits a default left behind for an old account of
the same handle** (the account's immutable key, not its handle, says whether it is the same account). Whatever the
file on disk says — a ferret's held suggestion that lacks the line, a held deletion of the file, even a file that does
not check — the version in effect is corrected in the same act, so a deleted account's line never stays in effect; a
file that does not check is left as it is for the owner to fix.

**What the daemon cannot see is a warning, not an error.** `fy config check` fails only the shape (an unknown map, a
bad host, a lower-case handle, a relative folder). The daemon adds warnings to `GET /v1/config/status` for a line
in effect that names an account that does not exist, an account with no sign-in on that key, or a project that is
not registered (or named by two). Such a line is ignored.

## The Warden

`warden.yaml` decides how the supervisor watches every ferret and what it may spend. A flag passes through
**layers**, cheapest first:

| Layer             | Key          | What it does to a flag                                                                   | Spends         |
| ----------------- | ------------ | ---------------------------------------------------------------------------------------- | -------------- |
| Rules             | — (always)   | deterministic checks raise it; what nothing settles reaches you as a Warden notification | nothing        |
| Jev               | `layers.jev` | Jev answers first: leaves it, acts on it alone when sure enough, or hands it on          | Jev            |
| LLM investigation | `layers.llm` | a read-only investigation (an assigned warden), rotated across `accounts`, as kteam does | investigations |

The rules always run while `enabled` is on. Jev and the LLM investigation are switched on independently, and
both are off on a new machine. A flag Jev did not clear — or every flag, with Jev off — goes to an
investigation while `layers.llm` is on, and **to you** while it is off: never to a spend you did not switch on.
Jev is asked once about a flag and remembered for as long as that flag stands in the same status, so a flag
waiting for you is not paid for every sweep.

### The decision API

`decisionApi` in `warden.yaml` is the one hosted yes/no model the Warden shares with Work's watches. Like `jev`, it is a
file key and not a setting: a settings save never writes it. **Which line turns on what:** `jev.key` names the key (and lets the
triage guard spend it); `decisionApi.enabled: true` lets the decision port spend it. The port needs both, and the block has no
key of its own, so naming the key alone never switches the port on and switching the port on alone never names the key.

| Key                 | Default                                | Meaning                                                               |
| ------------------- | -------------------------------------- | --------------------------------------------------------------------- |
| `enabled`           | `false`                                | the port may spend the key `jev.key` names; off: no asks              |
| `provider`          | `jev`                                  | the only provider today                                               |
| `endpoint`          | `https://api.typesafe.ai/v1/systemone` | `https:` only, and the kernel sends only to a host the manifest names |
| `model`             | `jev-latest`                           | what `decide` asks                                                    |
| `cheapModel`        | none                                   | what `decideCheap` asks; unset: the cheap model gives no answer       |
| `handoffConfidence` | `0.8`                                  | `decide` answers below this are handed on (no answer); 0.8 to 1       |
| `timeoutMs`         | `3000`                                 | one ask, 500 to 10000                                                 |
| `callsPerHour`      | `60`                                   | every caller together; over it, no answer                             |

The decision port answers a verdict (`wake` or `quiet`) with its confidence, or **no answer** (`null`) when it is not
switched on or `jev.key` is not named, the key is not held, the hour's allowance is spent, the call failed, the reply was unreadable or the
confidence was below the handoff. A caller reads no answer as doubt: a watch wakes its lead. Switching it on, a new
address or model, a lower handoff and more asks an hour are each held for the owner.

**Jev is the first responder, and it answers yes/no questions.** Instead of picking one act from seven
with one confidence — which spread its confidence so thin it was rarely sure of any — Jev walks a short
**decision tree** (`packages/daemon/src/lib/warden/jev-tree.ts`). The daemon answers every **fact**
question itself, from what it already observes, and never asks Jev; Jev answers only the **judgement**
questions, each a yes or a no with its own confidence. Each leaf is one act:

```mermaid
flowchart TB
  A{Is the agent program running?<br/>fact} -->|no| B{Did it finish on purpose?<br/>Jev}
  B -->|yes| L1[Leave]
  B -->|no| C{Out of quota or provider down?<br/>fact}
  C -->|yes| F[Resume after the reset, or failover]
  C -->|no| R1[Restart]
  A -->|yes| D{Has its output changed lately?<br/>fact}
  D -->|yes| E{Is it doing new things,<br/>not repeating itself?<br/>Jev}
  E -->|yes| L2[Leave]
  E -->|no| G{Already nudged about this?<br/>fact}
  G -->|no| N1[Nudge: you seem to be looping]
  G -->|yes| S1[Stop]
  D -->|no| H{Is it waiting on something real?<br/>a build, tests, a reply, you<br/>Jev + facts}
  H -->|yes| I{Is the wait still reasonable?<br/>Jev}
  I -->|yes| L3[Leave]
  I -->|no| N2[Nudge: check on the wait]
  H -->|no| J{Is a prompt or dialog on screen?<br/>fact}
  J -->|yes| N3[Nudge or answer the dialog:<br/>yours, never alone]
  J -->|no| R2[Restart]
```

Where each fact comes from:

| Fact (node id)                                        | Answered from                                                                                                                                  |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Is the agent program running? (`running`)             | the daemon holds a live monitor on its pane, and its status is neither finished nor a turn the harness cut off (`interrupted`, `rate_limited`) |
| Out of quota or provider down? (`quota_or_provider`)  | `rate_limited`, a recorded quota reset, a quota-reset or provider flag; a reset that has passed means **resume**, otherwise **failover**       |
| Has its output changed lately? (`output_changed`)     | the transcript, the token counter or the meaningful pane moved within `susThinkingSeconds`                                                     |
| Already nudged about this? (`already_nudged`)         | a nudge that took — Jev's or an investigation's — on this ferret for this kind of flag in the last day (the Warden's Recent triggers)          |
| Is a prompt or dialog on screen? (`dialog_on_screen`) | the ferret is parked on a question or permission prompt (`needs-input`, or an `awaiting_*` status)                                             |

"Is it waiting on something real?" is Jev's, but it is shown the facts that bear on it — how long a
command has run, a declared wait, its condition and whether it is overdue, the peer it waits on.

**One call per flag.** The facts settle every branch up to Jev's first question, so a flag leaves at most
two of Jev's questions open (waiting on something real, and whether the wait is reasonable). They go in
**one** request, each its own yes/no question phrased to stand alone, so no answer leans on another, and
the cost is what one answer cost before. When the open branches can end in a nudge Jev may send, the same
request asks which of that leaf's messages fits ("a command you started has run a long time with no
output…"); no message, no nudge. The daily and hourly Jev caps and the provider back-off apply as before.

**Acting.** An act is carried out only when **every** Jev answer on the path is at least as sure as the bar
of the leaf it reaches — the act's own `jevActs` bar, or `guard.threshold` (0.30–0.95, default 0.70) for a leave
— and the rest of the gates still hold: only the acts that fit the flag are offered (a stuck or frozen
ferret may be nudged, restarted or stopped, one whose quota came back resumed; a question waiting for you,
a finished ferret or a fault of the daemon is never acted on), an act must be allowed alone, and Jev acts
on one situation once. A dialog on screen is **always yours**: Jev's nudge there is only a recommendation.

| Jev's answers on the path                                         | What happens                                                              |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------- |
| a leave, every answer at or above `guard.threshold`               | the flag is cleared, exactly like an investigation's LEAVE                |
| an act, every answer at or above its `jevActs` bar, allowed alone | **done at once**, through the same remedies as an investigation           |
| an act it is sure of but you keep for yourself, or a dialog       | handed on; shown to you as _Jev recommends …_ if no investigation follows |
| failover                                                          | handed on — Jev cannot name the login to move to                          |
| any answer below the bar                                          | handed on, **naming that question** ("Is the wait still reasonable?")     |
| any failure, or a reply that left a question unanswered           | handed on                                                                 |

Every check records its **path** — each node, who answered it, yes or no, and Jev's confidence — on the Jev
check (`warden/jev-checks/<day>.jsonl`), on what an investigation says Jev did first, and on the
hand-on the owner's notification is written from. A notification for a flag Jev was not sure of says which
question it could not answer, what the daemon saw for itself, and every answer Jev gave.

**Handed on** means an investigation while `layers.llm` is on and under its cap, and otherwise **you**, as a
Warden notification (below).
Every failure hands on — no key, a timeout, a refusal, an answer it cannot read, the Jev cap, a provider
back-off, an act that did not take — so an unsure or broken Jev costs money or your time and never acts on
noise or hides a stuck ferret. An investigation that fails tells you, as a Warden notification.
Without a Jev key every flag is handed on.

**When the Warden needs you, it sends a notification** from "Warden" — a plain notification in your Inbox
(a notice — an agenda-route item marked `notice` — with `ping` so the phone buzzes), on the machine the ferret lives on, so
the Inbox shows every paired machine's. It is sent whenever a standing flag is yours to decide: an
investigation's explicit `Verdict: NEEDS_HUMAN`, a confident act held for your yes, an investigation that
finished without a readable verdict, a flag Jev handed on with no investigation to follow (the layer is off,
capped or has no login), or one nothing could look at. It is **one per ferret and kind of trouble**
(`warden:ask:<kind>`, on that ferret, so a tap opens its chat), refreshed while it is open rather than
repeated; a fault that names several ferrets — a daemon or liveness monitor that watches none, a provider
outage — is **one for the machine** (`warden:ask:fleet:<kind>:<key>`). It says which ferret on which machine,
what was seen, why now ("Jev could not answer “Is the wait still reasonable?” surely enough", "today's investigation budget is spent") and the recommended
remedy in plain words ("The Warden recommends a nudge"); it has no answers — you act from the ferret's chat.
**It is sent once per episode**: reading it clears it, and the Warden remembers it told you
(`notified` in its state) for as long as the flag keeps a reason, so it says nothing more until the flag
clears and comes back. It clears itself the moment the flag clears, the ferret finishes, or the Warden is
handling it again (blessed, investigating), and none is sent while the Warden is off. **Before notifications**,
an explicit NEEDS_HUMAN verdict wrote a durable item (`warden:<kind>`); the first sweep after upgrading
resolves any still open, with a note, and tells you as a notification instead. Insights › Warden links to the
Inbox's Warden notifications; nothing else lists them.

**How sure Jev must be to act alone** is `jevActs`, one bar per act, from 0.30 to 1, default 0.70 for
`nudge`, `resume` and `restart` and 0.80 for `stop`, a notch higher because it is the most disruptive. **`1` means Jev never does that act
alone.** A bar is only half the permission: the matching `mayActAlone` must be on too, and `stop` is off by
default, so out of the box a confident stop is a recommendation, not an act. Lowering a bar lets Jev act on
less certainty, so an edit that lowers one is held until you confirm it, like any loosening.

**One try per situation.** Jev acts on a ferret once per situation. The act is given its rung of the backoff
(`assignedCooldownMinutes` the first time, at least 10 minutes) to land, and meanwhile **nothing on that
ferret** is acted on, looked at or shown to you — whatever kind of flag it is. After that, the same kind of
trouble on that ferret is not put to Jev again: on the same **subject** (see below) for as long as the ferret
lives, and on a new one for a day — an act changes the subject by its own effect (a nudge starts a new turn),
so a ferret that stalls again soon after Jev's act needs someone stronger, not the same act again. It goes to
an investigation, or to you. Jev does not touch a ferret an assigned warden is investigating or waiting to.
An act that did not settle its flag is taken back out of the savings line.

**What leaves the machine.** With Jev on, a short summary of the flagged ferret — the anomaly, the sweep's
one sentence, its recent transcript lines and the tail of its screen — is sent to TypeSafe AI (Jev). Every
string in it passes the vault redactor first, the same one every operator read uses, and a snapshot that
cannot be redacted is never sent (that flag is passed on instead). The Jev key itself is spent only
through the outbound holder ([docs/secrets.md](secrets.md)); `guard.endpoint` cannot move it to another host.
Investigations run on your own login and read the transcript, pane, diffs and CI. The rules send nothing.

**What may act on a ferret: an investigation, and Jev when it is sure enough.** An investigation's explicit
`Verdict:` line is what acts — never prose — and, like Jev, only as far as `mayActAlone` allows: `nudge`,
`resume`, `restart` and `failover` default on, **`stop` defaults off**.
(The one rule that acts without an investigation, `closeLeftovers`, closes a leftover browser and never
touches the ferret — see below.)
`restart` relaunches a dead or frozen process with its conversation intact — the resume path, replacing a
pane that still looks alive — when the report recommends `RESTART`; a file that names `resume` but not
`restart` gives `restart` the same answer. An act it may not
do alone is held, and a Warden notification tells you what it recommends. Every act, every hold and every Jev leave is
listed under Recent triggers and in the journal with who decided it — Jev's with how sure it was and why.

**Which login investigates.** `accounts` is the order of logins, head first, and `failover.policy` says how
they share the work: `fallback` uses the first and moves on only when it is unhealthy, `round_robin` takes
turns — across logins on different providers too. A login that fails to start an investigation hands it to
the next one within the same sweep (at most three tries), and each failure still counts against its login.
Ferretry compiles no login in: a file that leaves `accounts` out (or sets it to `[]`) runs investigations on
this machine's **default runtime** — whatever `machine.yaml` names when the investigation starts — and never
writes that name back, so changing the default moves the Warden with it. A machine with neither has **no
investigation login**: the LLM layer is off, the status says `no_login`, and Settings › Warden asks you to
choose one (Jev needs no login). A login named here that this machine does not have — a `warden.yaml` copied
from another machine — is shown as **unknown login '‹name›' — choose one** and is skipped; the file is never
rewritten to hide it. A login is always spelled by its **runtime name** (`claude-default`), never by the opaque id the fleet manifest keeps for it: a file that stored an id, or a name the runtime had before, is read as the runtime's current name and written back as that name on the next save.

**Caps, per UTC day, per layer.** `caps.jevUsdPerDay` (default $0.50) is Jev's and
`caps.investigationUsdPerDay` (default $2) the investigations'; `caps.maxInvestigationsPerHour` (default 6)
spaces investigations. A cap that is reached turns off **only its own layer** until midnight UTC — with the
Jev cap hit, flags go straight to an investigation; with the investigation cap hit, Jev still clears what it
can and the rest wait for you — and the Warden page says so (_Jev paused: daily cap reached_).

**Paced through the day.** No layer may spend more than **a quarter of its daily cap in one UTC hour**
($0.125 of Jev's default $0.50, $0.50 of the investigations' $2), so one burst of flags cannot spend the
day before most of it has happened. A layer that reaches its share is off until the top of the next hour —
the status lists it in `spend.capsPaced` with `pacedUntil`, and the Warden page says _Jev paused until Thu 12:00 AM PST — new flags go to a full check_ (said in the zone of the device showing the page, named)
rather than _until midnight_. An investigation it holds back is queued, never dropped; a flag Jev is not
asked about is passed on as it would be with the cap hit. Jev is priced at
`guard.usdPerMillionInputTokens` (default **$0.042** per million input tokens, output free, per docs.typesafe.ai/models.md as of 2026-10-29; a setting because the price can change). An investigation is
priced from its own transcript once analytics has read it; until then it counts at the DEAREST investigation ever
priced and at least $1.00, for the cap only (the day's and the hour's share alike; a look that already runs is never stopped
by it, and the real price replaces the estimate the moment it lands). The status's savings line — (Jev's leaves + the acts it did alone) × that
average (the honest one, never the estimate), minus Jev's own cost — appears only once an investigation has been priced. The caps are unchanged by
Jev acting: an act costs the one Jev answer it came from.

**Daily history, and who acted.** The state keeps a rollup per UTC day (`daily`, the last 14 days; the status's
`history` is the last 7, oldest first, today last, and only days the daemon recorded). Each action is counted as
it is recorded, under what became of the flag — **moved** (a nudge, resume, restart or failover), **cleared**
(a bless), **stopped**, or **asked** (anything held for you) — and under who acted: **auto** (a rule: the liveness
reflex, a leftover browser) · **jev** (Jev acting alone) · **llm** (an investigation's verdict) · **owner** (_Leave it
longer_). A failed attempt and a closed leftover browser count as none. Each day also counts **Jev's checks** (`jev`, below)
as they happen. Flags raised, Jev's decisions and spend, and
investigations and their cost are folded in from the counters above, and a number only ever goes up, so a record
pruned from the capped list does not take a day's count down. A cost priced the next day lands on the day its
investigation started. An action that came from an investigation also names it (`investigator`).

**Every Jev check is kept and counted.** A flag Jev was not sure of and handed on is in none of the outcomes
above — on 2026-10-29 Jev answered 102 flags, handed every one to an investigation, and the Warden page said it
did nothing. So each check is written beside the reports, one JSON line in
`warden/jev-checks/<UTC day>.jsonl` (owner-only; the last **30 days** kept, older days dropped on the next
write): the ferret, the flag, the verdict — **healthy** (left), **acted** (done alone), **handed on** (to an
investigation or to you: not sure, below the bar, the act is yours, the call failed, the act did not take) or
**skipped** (not asked, because the day's cap or this hour's share of it is spent) — with why, where the flag
went, how sure Jev was and what the call cost. **No text**: never Jev's reason, a transcript line or the
screen. A check is written once per standing flag, and a skip once while the flag stands. A call that was never
made (a back-off, a snapshot that could not be masked) is no check. The day counts them as `jev`: `checks`
(= healthy + acted + handed on), each verdict, and `skippedForCap`; the status carries the newest 50 as
`jevChecks`. The Warden page reads them: the Flagged tile says _Jev checked N_, Jev's line spells out the
checks (_6 checks: 1 healthy · 0 acted · 5 handed on_) and says **Jev paused: daily cap reached** while it is,
the chart draws Jev's bar as its checks, and Recent triggers lists every check that settled nothing as a
_Handed to LLM_ or _Skipped_ row of Jev's. A day from before this has no `jev` and reads as it did.

**Beside every LLM result, what Jev did first.** Jev being on does not mean Jev ran: its cap may be spent,
the flag may be one it never judges, the run may be forced. So the Warden keeps Jev's last word on each
standing flag it did not settle (`jevBefore` in its state) and an investigation records it when it starts, as
`jev` on the investigation and on every act its verdict leads to: **handed on** (with why, the act Jev
chose if any, how sure it was, what the call cost and the check's time — which, with the ferret and the flag,
names its line in the check record), **skipped** (the cap), **not asked** (the owner asked for it, a forced
run, a kind Jev never judges, a back-off, a snapshot that could not be masked, Jev's own earlier act on the
same trouble) or **off**. An investigation queued before this was kept says **no record**; a fleet triage
carries one answer only when Jev said the same about every flag it covers. Still no text. The Warden page
puts it as one line in the timeline of every trigger Jev handed on, every investigation and the report —
_Jev: not sure (21%) · $0.0041 → investigated_, _Jev: skipped — daily cap spent → investigated_, _Jev: off_ —
and says today's spend at a glance (_Today: Jev $0.0055 · LLM $1.20 · together $1.21_; an amount under a
cent is shown to four places, never rounded to $0.00), what one Jev check costs, and each day's Jev and LLM
spend in the chart.

**Recent triggers: one row per trigger.** The Warden page lists a TRIGGER, not a record: one flag on one
ferret together with everything that followed — Jev's check, the investigation Jev handed it to and the final
act are ONE row. A row says **when** (time and "1h ago"), **which ferret** (callsign · task, opening its
chat), **what flagged it** (_stuck 20m_, _usage limit_, _ferret died_ …), **who** handled it (_Rule_, _Jev_,
_Jev → LLM_, _LLM_), **the runtime** of the investigation (its login and model, only when an LLM ran) and
**the result** (_Left alone_, _Nudged_, _Resumed_, _Restarted_, _Moved login a → b_, _Stopped_, _Asked you_,
_Held: reason_, _Failed: reason_; _Queued_ and _Investigating_ while an investigation is open). _Handed to LLM_ appears only for a check no investigation ever followed, and a check the cap or the hourly share skipped reads _Skipped: daily cap_ or _Skipped: hourly share_. Opening a row
shows only that trigger's timeline: flag → Jev's verdict and cost → the LLM's report → the act. Identical
repeats on one ferret fold into _3×_ only when every column is the same. The list filters by **Who** and by
**Result**, and by machine as before; it keeps the 20 newest and reveals more on request.

There is no new record on the wire. The page joins what the daemon already wrote, by the links it already
keeps: an act's `reportPath` and `investigator` name its investigation's `reportPath` and `wardenName`, and the
`jev` block on both names Jev's check by its time (`jev.at` = the check's `at`, on the same ferret and flag). An
act Jev took itself belongs to the check of the same sweep on the same ferret and flag. A record from before
those links existed falls back to the same ferret within a two-hour window, and is never joined to a report
that names a different investigation. An investigation that is only queued or still running joins the check that
handed it on the same way: by the time its `jev` names, else by the nearest handed-on check on that ferret and
flag before it (two-hour window), so a Jev check and the investigation it started are never two rows. The runtime is the investigation's `agent` and `model`.

**Investigators are named `warden-000001` … `warden-FFFFFF`**, from a counter in `warden/state.json`
(`investigatorSequence`) that wraps to 1 and skips a name a live session still holds — never from the first-name
pool, which is for real ferrets. The name is stored lowercase and shown with its digits uppercase
(`warden-00002A`) in the status, notifications, logs, and the report's provenance sidecar. If the name is taken by
the time the session starts, the next free one is tried once, without counting against the account.

**A cleared flag stays quiet until its situation changes.** Every flag on a ferret carries a **subject** —
which episode of trouble it is: its turn and the moment the episode began (the transcript last grew, the
ferret froze, it went idle), and for a stuck command that process itself, across turns. When Jev or an
investigation clears a flag, that kind of flag on that ferret is left alone **until its subject changes** —
the ferret moves and stalls again, a different command is the stuck one — for 24 hours at most, however its
status flickers meanwhile; a different kind of trouble on the same ferret
is never covered. The `blessMinutes` blessing (default 15, doubling per re-clear up to 4 hours) still
records the clear for the Warden page and _Leave it longer_, and still ends at once when the ferret changes
status — but it is no longer what keeps a cleared ferret from being looked at again.

**Each look at the same situation waits longer.** An investigation that did not clear its flag (a nudge, a
recommendation it held for you, a report it could not finish) is not repeated on a timer either: the next
automatic look at the same subject waits `assignedCooldownMinutes` (default 30), then four times that, then
sixteen, then a day — **30 min → 2 h → 8 h → 24 h**. A new subject starts again at once, so a new situation
is never hidden behind an old answer; the owner's own _Investigate_ and a forced run are never held. The
looks are remembered in `warden/state.json` (`backoff`), so a restart does not re-investigate the fleet.

**Leave it longer.** On a flagged or cleared ferret, Insights › Warden offers _Leave it longer_: an hour,
four, or until its status changes (at most a week). It covers the kinds flagged or cleared there now, never
shortens a quiet stretch already in force, takes the ferret out of the investigation queue, and counts into
no streak. It is `POST /v1/warden/leave {sessionId, duration}` — `warden.configure`, because it switches the
Warden's supervision of that ferret off for a while ([grants.md](grants.md)).

**The liveness check.** Every 15 s the Warden looks at each working ferret — a digest of its screen and
of its transcript tail, the work counters its harness paints, and which processes run under its pane — and
keeps a per-ferret ledger of when each last moved. That ledger is what the long-think and stuck-command
rules (`susThinkingSeconds`, `susSubprocessSeconds`) read, and a working ferret that **six on-time looks in a
row** (90 s of them) could not see is flagged `dead_monitor`. It is counted in looks, not minutes: a ferret started since the
last tick has missed no look, and a tick the host starved (one that started or finished well late) or one
blind to every ferret at once is the monitor's failure, not the ferrets' — when no tick has seen anything for
five minutes the sweep raises **one** `dead_monitor` for the whole daemon (`daemon:liveness-stalled`) instead
of one per ferret. Jev is never asked about `dead_monitor`: it is a fact about the daemon that no transcript
can confirm, so it goes straight to an investigation or to you. A ferret with no sign of life of any kind for its
`nudgeAfterSeconds` (default 300) is nudged once — only while `mayActAlone.nudge` is on — and one with no
transcript, counter or subprocess sign for its `killAfterSeconds` (default 900; read as "frozen", since the
Warden never kills) after that is flagged **frozen**: a restart candidate that goes through the layers like
any other flag. A ferret parked with `signal waiting`, an interactive ferret, or a tick that ran late on a
starved host is never nudged or flagged. The ledger is kept in memory: a restarted daemon starts every
clock again rather than judging silence it did not see — the long-think and stuck-command rules measure
silence from no earlier than the daemon's **first look** at the ferret, so a restart never flags a ferret on
the last-output time its documents carried over from before it.

**What counts as a running command.** Only a **tool command**: what the harness runs for the agent through
a shell (`zsh -c …`, `bash -c …`), and everything under it. The harness's own **helpers** — `fy mcp serve`,
an MCP or language server, Codex's app server, and anything they start (a Chrome an MCP server drives) — are
not, however long they live; nor is a server the agent left **listening** on a port (a dev or board server),
nor a **browser**. Only processes under the ferret's own pane are ever looked at, so another session's
process or the daemon's own tmux reader can never be blamed on it. A different command running is a new
episode, so one short command after another never reads as one long one. A small program that only passes by, a status line or a hook, does
not end the episode of the command that still runs behind it.

**Waiting on you is never investigated.** While a ferret's turn is over (`your-turn`) with no command of
its own still running, or it is parked on a question or permission prompt (`needs-input`), no long-think or
stuck-command flag is raised — and it is never nudged — because the next move is yours; a question nobody
answers is `unattended_question`, which reaches you as a Warden notification unless its board already asks you. Detection resumes by itself once it works again. A
turn that ended while a command it started still runs is **not** waiting on you: it is waiting on that
command, and a command that can never finish is exactly what the stuck rule is for.

**Stuck mid-turn.** `sus_subprocess` is raised when a tool command has run for `susSubprocessSeconds`
(default **600**, 10 min) **and nothing moved for that long**: no transcript growth, no token advance, and no
screen change once the harness's own spinner, elapsed clocks and status line are masked out. The old rule
fired on any child process alive for 15 min, so it needed the slack; requiring every progress signal to be
flat is what makes the shorter time safe — a build that prints, a watch loop that refreshes, a ferret
writing about what it is doing all count as moving. Climbing tokens still exempt a long think.
While such a command is seen running, no long think (`sus_thinking`, `susThinkingSeconds`, default **900**) is raised: a build that writes
nothing for 16 minutes is no thought, and under a running work clock the command may be quiet twice as long (20 min) before it counts as
stuck. The Warden first looks at what the command does (its processor time, its output) after 15 minutes, or after 30 for one known to run long: a
build, a test run, a server. Until that look neither flag is raised, but the quiet time counts from the last thing that really moved. So a
command that does nothing is told after about 20 minutes, a build that does nothing after about 30, and one that works is not told. One that
worked and then died is told at the next look, half an hour to an hour after the last one, with its true quiet minutes. A program that does
nothing, or prints the same lines again and again, is told to nobody while its ferret works on beside it (its model wrote in the last 20 minutes).
Should the ferret stop and wait for it, its lead is told of a program that does nothing as above, and of one that prints the same lines at the
next look, up to an hour later. Where
the command's own clock cannot tell, because it starts anew all the time, a ferret quiet for an hour longer than that is called a long
think after all; a shell at rest that only the harness's footer names changes nothing.

**Leftover browsers are closed by rule.** A ferret whose turn is over (or whose done marker is written),
with no command of its own running, whose pane has had a browser it launched for 10 minutes since the turn
ended, gets that browser closed — the browser only, never the ferret, and the pane's processes are read again at the moment
of closing. No Jev, no investigation, nothing spent. It is `mayActAlone.closeLeftovers` (default **on**);
with it off the Warden lists the recommendation once under Recent triggers instead. Every close is listed
there too, and journalled as `fleet.warden_leftover_closed`.

**Old worktrees are cleaned up by rule, and only when you say so.** `mayActAlone.cleanUpWorktrees` (default **off**, its own
switch, separate from `closeLeftovers`; switching it on is a loosening, held for the owner) lets the Warden, once an hour
and with Tidy, Projects and Pulls live, ask Tidy to move the checkout of a merged, clean, long-ended ferret into a
seven-day trash, and delete trash older than seven days. Core is handed the Warden's own "may this still happen?" and asks
it right after the queue admits the act, immediately before the rename and before every purge chunk: the setting turned
off, the Warden disarmed, a provider gone or a blessing that cannot be read at that moment is no act. With the switch off
(or a provider missing) trash that already exists is simply kept, never purged.
The same switch also turns on the hourly scratch cleanup for Claude Code's `/tmp/claude-<uid>` folders
([docs/scratch-cleanup.md](scratch-cleanup.md)); it has no Tidy, Projects or Pulls dependency.

**Tidy's own scratch sweep (`tidy.yaml` › `scratch.enabled`) is off by default.** It deletes a stopped ferret's folder for good (no
trash). It keeps any folder with a `.git` or a bare repository in a parent or inside it, a parent it cannot read, and a folder with a
live ferret above or below it, and looks again right before it deletes. A folder that is a link, or sits behind one, is
kept. Switching it on is a loosening, held for the owner; `fy gc` clears nothing while it is off, and
Settings › Tidy › Clear now (a forced sweep) still clears on an explicit ask, but now keeps any folder inside a git repository.

**A silent ferret climbs a ladder: watch, nudge, interrupt, stop.** A ferret the reflex nudged that still shows no strong
life sign (no transcript growth, counter, tokens or running command) for its frozen time is interrupted: the Warden presses
Escape through Mailbox and types "You looked stuck. Resume, or retry the last step.", writing `interruptedAt` to its
state first, so a restart never presses it twice. Five minutes after that with still no strong life sign (the first minute
is the interrupt's own echo and does not count; a restarted daemon counts five minutes it watched itself) the ferret is
stopped as the Warden, with the reason "no answer after a nudge and an interrupt", and its lead is told once (the owner
gets a quiet notice when it has none). A strong life sign at any point ends the ladder. It never enters a ferret the owner
stopped, one waiting on its owner or on a declared wait, an interactive one, or one with something of the owner's open (an
input, a prompt, a dialog): there Escape would be typing into their screen. The stop is `mayActAlone.kill` (default **on**;
turning it back on from off is held for the owner); with it off the lead is only told, and the ferret keeps running.

### Moving a ferret that hit a limit

> **5.0: the Warden proposes, you approve.** Every move this section describes goes to a different login, and the Warden
> no longer makes one by itself (no login is marked as one it may mix with). It raises one
> approval per ferret on your Asks — "Move <ferret> to <login>?" — and makes the move, through the same safety checks
> below, only when you approve it; reject it and the ferret stays where it is. It asks once per limit or ended login
> (a hard spend-limit stop is not one: Usage stops that ferret and the Warden does not move it), and a ferret that only waits for its own limit to reset is still resumed by rule. Read "is moved" below
> as "is moved once you approve". The approval is also when its background jobs are looked at: while
> jobs that block the move are running, your Yes is **kept** (`state/warden/approved-waits.json`, written before the Yes is answered), the row says
> "It moves to <login> as soon as its background jobs end (at most 60 minutes; none for a login that ended)", and the move is made without a second Yes once they have ended.
> The 60 minutes are fixed and count from your click; `waitMinutes` does not change them, and `forceStopBackground` does not either: a move you approved stops no job (see **Background jobs** below).

**On by default** (owner ruling 2026-11-15; v4 shipped it off). Unless `warden.yaml` says `enabled: false` under
this section — an explicit `false` is kept exactly as written, including in a home converted from v4 — a ferret
whose login runs out is moved to another login — the
same session, the same chat, the same task and lineage; only the login changes. It is the move `fy ferret move`
makes, through the same safety check, never with a smaller context window, and the turn the ferret is handed
opens with why, drawn as Ferretry · Warden. A rule: no Jev, no investigation, nothing spent. (In 5.0 the section is
spelled `autoMove`; the converter carries every key of v4's `autoMigrate` across unchanged.)

```yaml
autoMigrate:
  enabled: true
  when: [rate_limited, login_ended] # a usage limit; the login's sign-in ended
  targets: [] # empty: any ready login of the same harness and provider; or runtimes, in order
  forceStopBackground: true # after the wait, stop the background jobs that Ferretry does not keep; false: the ferret stays
  waitMinutes: 5 # a move by itself waits this long for the ferret’s background jobs to end
  maxMovesPerHour: 3 # 1 to 6, per ferret
  minHeadroomPercent: 3 # 0 to 90: a target must have at least this share of its quota left; 3 by default, so a login is used up to its end
  nearLimitPercent: 95 # 50 to 100: a login this full (5-hour or weekly window) has its idle ferrets moved; 100 = off. By hand only (the form does not offer it): a version before this one refuses a file that names it
  nearLimitWorkingPercent: 98 # 50 to 100: the same for its WORKING ferrets, at a break between two steps; 100 = off. By hand only, for the same reason
```

- **Before the limit.** A ferret at rest leaves a login that is `nearLimitPercent` full at the next sweep. A ferret at **work** leaves
  one that is `nearLimitWorkingPercent` full at its next **break between two steps**: every tool call it made is answered and it has not
  begun the next one. The Warden looks every 15 seconds, waits up to 12 of them for a break, and reads the break once more as the last
  thing before the pane goes; a step that has begun by then keeps the ferret where it is, and the next break is tried. The move itself
  is the cut: the ferret is never asked to stop, so nobody hears that it finished, and on the other login it is told to go on where it
  was. Nothing is moved while a message is only in its pane, a program of its own runs, or anything of the owner's is open on it, and only between
  two logins allowed for automatic moves (a working ferret is never asked about). No break before the limit: the limit's own rule has it.
  **GAP (declared):** a tool call that begins in the moment between that last look and the end of the pane is cut. It is never passed over: the
  conversation is read once more when the pane is gone, and the ferret is told which call that was and to look whether it was done before
  it makes it again. The call is named by its first words, masked.
  A move that is refused before the ferret was touched (a helper it started may still be running, say) is told to nobody: it works on where
  it is, the move is tried again after a look, and at the limit the limit's own rule speaks.
- **When.** `rate_limited`: the sweep finds the ferret waiting on a usage limit. `login_ended`: the ferret's login expired
  or was rejected. `budget_exceeded` is **not active yet**: the budget check ([budgets.md](budgets.md)) stops a ferret at its hard
  limit and never offers it to the Warden to move, so no surface offers this one and the defaults leave it out. A file that still
  names it is read as written (never refused), and `fy config check` says "not active yet" in one warning.
- **Where.** Only a login of the same harness that `fy recommend` calls ready: an agent runtime, its CLI
  installed, signed in, not switched off, not holding spend, not out of quota — and never the login that ran out,
  or another runtime on it. `targets: []` stays within the provider (a catalog's provider, the harness's own for
  a native login; a hand-made environment login is its own provider) and takes the one with most headroom. A
  named list is tried in order and is the only way a move crosses to another provider. **A non-empty `targets` is
  a hard list:** a ferret goes to a login on it or nowhere, however much room another login has — a login
  you did not list is never a candidate. When nothing qualifies
  the owner is told once, in one line naming every login tried and why it was refused.
- **One question for a login that ended.** When the source or a target has "Allow automatic moves" off, the first ferret of an ended login asks you ONE question ("Move X to Y?"); the other ferrets of the same end wait behind it, and each one's lead is told once. A **Yes** moves every one of them onto the login you said Yes to, each once, without asking again; a **No** leaves them all where they are until the login is signed in and ends anew. The question closes by itself when the login is signed in again before you answered, and a Yes in that very minute moves nothing and says the login works again. A restart in between keeps all of it (the memory is in the ledger).
- **A No is kept for the login.** Your No to a question about a login (an ended one, or one at its limit) holds for every ferret of that login for that end or that limit — also when the ferret it was asked about has since stopped, and also between two logins marked allowed. A new sign-in, or a later limit, is asked anew. **The terminal's own sign-in is never offered in a question** (a move to it is always refused, because its account is not read): if it is the only login left, the ferret is "no login could take it" with one line to its lead.
- **Nowhere to go.** The ferret stays where it is and **resumes by itself at the reset time its login showed**, with Jev and
  investigations off (a rule, listed as an `auto` resume under Recent triggers; once per reset; only while
  `mayActAlone.resume` is on, and never under something of yours). The same one notice says when, in Pacific time.
  While a login is only near its limit nothing is cut and you are not asked: each **lead** with a ferret on it hears once per login and
  window that no other login has room.
  A ferret whose limit shows no reset time waits for you.
- **On what.** The same model and effort. A ferret that was started with no model named and has not answered yet (its very first turn met a
  full login) runs on the model its runtime launches with, and keeps that one; where nothing says which that is, it is not moved.
- **Never** while the ferret has an input open, a sign-in waiting on your phone,
  holds a secure copy, handed a terminal or browser to the owner, or waits on a permission prompt or a dialog; never a Warden or anything a Warden started; never more than
  `maxMovesPerHour` times an hour, and not for a limit seen within 5 minutes of its last move: the conversation goes along and still ends on the
  limit of the login it left, until its first turn on the new one.
- **Headroom.** A target with less than `minHeadroomPercent` of its tightest window left is refused, with the
  reason, so a ferret is never moved onto a login that is about to run out too. A login whose usage is unknown
  is not refused on this rule. The same check applies to a login the Warden's Jev names for a move.
- **Readings with age.** A login's usage number counts only while it is at most `staleAfterMs` old (top level of
  `warden.yaml`, default `30000`, so 30 s; never under `10000`, a smaller value is refused). An older reading, one
  never read, one with no usable stamp, or one stamped more than 5 s in the future ("read in the future": a clock that
  stepped back) can only **lose** room, never gain it, because a share used only goes up until its window resets: a
  window it had full whose reset is still ahead, or a provider that said "no more work" with no reset since, **stays
  out of quota** ("out of quota until 14:00Z (last read 4 min ago)"), and an old reading whose most-possible room is
  under `autoMove.minHeadroomPercent` is still refused by that floor — but **it is read anew first**: before the Warden
  looks for a login, every marked login whose number is old is asked for it (the one central reader, never a new asker, at
  most once a minute), so a login that has room again is moved onto without a question. Only an old claim of room is **unknown** —
  never "100 % left" and never "0 %" — and every Warden text that would show a number says `unknown (last read 4 min
ago)` (or `unknown (never read)`) instead. An unknown login ranks **below** every login with a fresh reading, also
  on an owner's `targets` list (the owner's order holds within each group), and takes a ferret only when no login with
  a fresh reading can. A marked login whose number the ask could not bring back counts as usable until it says it is full, and a ferret goes
  onto it by itself; **a login that is not marked is still proposed**, and the approval says "no fresh reading: unknown (…)"
  instead of "has room". A login a session's pane proved out of quota
  stays out whatever its reading's age. Raising `staleAfterMs` trusts older numbers and is held for the owner; lowering
  it is not held, since it can only make more logins unknown. **Under 30 s:** Logins asks a login's maker at most once in 30 s (a Check now, the quota clock, a new sign-in), so with a `staleAfterMs` below 30 s a login can read as unknown between two reads. A move does not wait for that: it has the number read itself, whoever asked before, at most once a minute for each login. **Where a number comes from.** A login a ferret
  works on tells its own number and its maker is not asked: Claude hands it to the status line (taken at most once in 30 s for each ferret), Codex
  writes it into its log, read every 30 s. The end of a turn starts a look of the Warden, so a resting ferret is moved seconds after the turn that
  brought the number; a sweep is the fallback. The number of a **target** is asked for just before the move, at most once a minute for each login and once a minute for the whole Warden; only another move's read holds it back, and a read that was held back is no try: a minute later it is asked for again.
  A login nobody works on is read about every 15 minutes ([provider-quotas.md](provider-quotas.md#when-it-is-read)), so between two reads it shows here as unknown until a move asks.
  Declared GAPs: a Claude login whose access key has run out is asked by no timer, only by a move, and that read brings nothing until a ferret uses it; a Codex login that holds an API key
  has no such window to ask for, so before its limit it is a target only while a ferret on it has just told a number; for a ferret whose record does not say since when it
  is on its login, a number from before Ferretry first looked is left out, and its next turn brings one. Two more declared GAPs: the Warden's own
  account failover (`failover.ts`, `confirmedUsableAccount`) restores a demoted account from a feed row with no age
  (it needs a timestamp on the row), and `fy recommend` (`packs/daemon/lib/quota.ts`, `recommend.ts`) still ranks an
  unmeasured login as 100 % left, so the two copies of the quota reading have drifted.
- **Jev's `MIGRATE`.** When the Warden's Jev decides a ferret should move, the login it names goes through the
  same rules as a rule-made move: ready, same harness, enough headroom, and inside `targets` when the owner
  listed any (a login outside a non-empty list is refused, same provider or not). A named login that fails them is
  replaced by the best candidate, and the action says so; with no candidate, the move is refused with the
  reason. The sweep prompt lists every candidate with the reason it was or was not usable. When no
  mover is wired in, the move is refused, never done unchecked.
- **Background jobs.** Jobs Ferretry keeps (`fy job run`) move along and block nothing. For the others that block the move, **a move the Warden makes by itself** (between two logins that
  have "Allow automatic moves" on) **waits `waitMinutes`** (5 unless you write another): the wait starts at the first sweep that sees them
  (one line under Recent actions says so), each later sweep reads the jobs again, and a job that ends by itself lets the move go on at
  once. When the wait has run out the Warden **stops those jobs and moves the ferret**, and tells it each command with the line that starts it again
  (`fy job run --name <name> -- '<command>'`). Where the file says nothing of it, that is so from the start ([auto-moves.md](auto-moves.md)); written `true`, the same. A job is stopped from its shell down, so nothing that stood behind it on the same line is started. With `forceStopBackground: false` nothing is stopped: the ferret stays where it is, the lead is
  told once with the names of the jobs, and the Warden checks again at later sweeps. The wait is read again at every sweep. A move made BEFORE the limit
  stops nothing: it waits, without a word, until the jobs have ended or the login is full. **A move you
  approved waits too, for a fixed 60 minutes from your click** (not `waitMinutes`): the Yes is kept in `approved-waits.json`, every sweep reads the
  jobs again, and the ferret is moved once, with no second Yes, when they are gone. Nothing else moves, or asks about, that ferret meanwhile.
  The Yes ends with one row saying why when the ferret is gone or was moved by a person, a No came after it, or the 60 minutes ran out
  (the Warden switched off only pauses it: nothing moves, the time runs on); after a run-out the Warden asks again with a NEW question that says
  "Your earlier Yes ran out after 60 minutes". For a ferret at or near a **limit** the Yes also ends when the limit is over, and only with proof: its
  reset has passed (looked at first, even while the status still reads rate_limited), or for a near one a young number below the threshold, or for a
  full one five minutes of work without the limit coming back; anything unknown keeps waiting, and a near Yes is carried out at a quiet prompt (not
  when the login is full). A Yes for a login that **ended** has **no 60 minutes**: it is for every ferret of that login (kept two days), so the row says
  it moves when the background jobs end, however long that takes; it ends only when the login signs in again ("it works again"), a later No (also one for the same end on ANOTHER ferret's question), a
  person's move, the ferret is gone or the two days are over, and when the login of the Yes cannot take it any more the Warden asks ONE new question
  and moves it to no other login by itself. A move that was being made when the daemon stopped is looked at, never repeated: on the new login it
  is done, on the old one the row tells you to move it yourself (`fy ferret move <id> -a <login>`). A damaged file keeps no Yes: move it by hand.
  A ferret off its login, or at its limit, is not asked to end its jobs: it cannot answer.
- **How the stop works.** Every check of the move runs first, so no job ends for a move that is then refused, and whether something of yours is open on
  the ferret is asked again right before the first signal. Only the jobs that are PROVED to be the ferret's background work are stopped, each with
  everything it started, below its own pane: SIGTERM, then SIGKILL two seconds later, each process by its number and start time, read again before each
  signal, so a reused number is never hit. Never stopped: a job Ferretry keeps, the agent's own helpers ([jobs.md](jobs.md)), a command that may be part of an
  open call, another ferret's process, a browser window of yours, init, the daemon and its parents. A job
  that survives keeps the ferret where it is. **The move is never forced**: after the jobs are stopped the
  move's own safety check reads the pane afresh, and anything else in the way still keeps the ferret where it is. The stopped jobs are written down until
  the ferret was told: if the move is refused after all, it hears of them with the next move or when it goes on at the reset. Its lead hears one line that names them.
  Recent actions and the lead read only their pids and programs, since a command line can carry a
  credential. **A command you run yourself in the ferret's pane with the harness's `!` shell escape looks exactly
  like one of the ferret's jobs, and is stopped too.** **Declared gaps:** macOS shows neither where a command writes nor a start the check can use, so there no
  job is stopped, the ferret stays where it is and no notice speaks of its jobs; and a ferret that you resume yourself after a refused move is not told by the Warden which jobs it stopped.
- **Held for the owner:** switching it on, switching `forceStopBackground` on, adding a trigger or a target
  (including a named target where any login was allowed, or going back from a list to any login), raising
  `maxMovesPerHour`, lowering `minHeadroomPercent`, lowering `nearLimitPercent` or `nearLimitWorkingPercent` (more moves, earlier), and raising
  `staleAfterMs`.

Every move, hold and failure is a `failover` under Recent triggers by `auto`, with the login it left and the one
it went to, and is counted in Insights › Warden. The moves are kept in the Warden's own `auto-migrate.json`, which the sweep keeps under one lock, so the
hourly limit counts every move however it was reached. The ferret's own log gets `warden.auto_migrated`,
`warden.auto_migrate_asked` or `warden.auto_migrate_stopped_jobs`.

### Auto-revive

**A ferret that died abnormally is started again by rule.** No Jev, no investigation, nothing spent. A ferret is
revived only when it is `failed` and its last ending was `session.exited` with status `failed`: its terminal
disappeared, it was killed by a signal, or it exited non-zero. A non-zero exit is revived **once ever** per ferret.

**Never revived:** one that was stopped (by anyone), one that completed, one that failed to start or failed a
revive, one that exited 0, a Warden investigator, or a ferret whose lead was stopped.

**How it is paced.**

- Only deaths from the last `windowMinutes` (15).
- **Backoff:** a ferret that dies again waits before each revive: 10 s, then 20 s, 40 s … up to 5 minutes, counted from
  the death. A quiet 10 minutes starts the count over. A wait that has not run out is not a refusal: nothing is
  recorded and the next sweep asks again. A lead that is waiting holds its due helpers with it.
- **Move:** the third death in a row on one login is not revived there. The Warden PROPOSES another login to you (the
  auto-move guard: its lock, the hold read and the hourly cap) and starts nothing until you answer. The count belongs to
  one login: a ferret moved to another login starts that login's count at one. The ferret is started again on the login
  it keeps dying on ONLY when no login at all can take it. If the proposal is held (you hold the ferret, an approval is
  already open, or the Warden cannot tell), it is left stopped and the lead is told.
- Right before a ferret is started, its end is read again: a stop, a completion, a start by someone else or another death
  since the plan leaves it alone. (A stop that lands between that read and Ferrets' own launch is the one race left; it is
  closed only by Ferrets refusing a resume whose death identity changed, which core/ferrets does not offer yet.)
- Never more than 3 revives of one ferret in a rolling hour; the next death is left stopped and you get one notice per
  ferret per hour.
- A death that happened while the machine's "Auto-resume after restart" switch was off is not revived when it is turned
  back on: only deaths after the switch-on count. A switch that cannot be read counts as neither on nor off.
  The switch going off and coming back on are each journalled once (`fleet.warden_revive_switched_off` /
  `fleet.warden_revive_switched_on`), so a gap in revives has a trace.
- 3 or more deaths within 10 s are a fleet-wide death (a guess at a tmux crash, so the notice says only that "several terminals ended together"): the Warden waits until the
  tmux server answers, then revives in waves of `waveSize` (max 3), at least `waveGapSeconds` (min 10) apart.
  Interactive ferrets and leads go first; children of a revived lead go in a later wave.
- **Circuit breaker:** if two or more revived ferrets die abnormally again within 2 minutes, or more than half of a wave
  of two or more does (counted across sweeps, so members that die one after the other still add up), all auto-revives stop for `breakerMinutes` (30) and you get one notice. Open and close are journalled
  (`fleet.warden_revive_breaker_opened` / `_closed`).

**What the ferret is told.** An automatic ferret is told why in plain words and to re-read its last turn file and
continue. An interactive one gets only a notice ("Ferretry started your terminal again: it ended because ...", with the time in Pacific) and
its turn, with no instruction to act. Each ferret's own log gets `warden.revive_planned`, `warden.revived` or
`warden.revive_refused` (`stopped`, `hourly_cap`, `breaker_open`, `too_old`, `parent_stopped`, `refused:<reason>`);
each revive is a row under Recent triggers and a `fleet.warden_revived` line.

**GAP — no out-of-memory data.** Nothing records whether the kernel's OOM killer ended a process, so the Warden
never says "out of memory"; an OOM kill shows as a signal (SIGKILL). Archived ferrets are not yet excluded by a
flag of their own. A death refused by the breaker is not retried when it lapses.

**Turn it off:** `revive: { enabled: false }` in `warden.yaml`. It is also off whenever `mayActAlone.resume` is
`false`: a revive is a resume of a dead agent, so a Warden that may not resume alone may not revive alone. Other keys: `windowMinutes`,
`waveSize`, `waveGapSeconds`, `breakerMinutes`.

**When it sweeps.** Every `intervalMinutes` (1, 2, 5, 10 or 15; default 2), and also soon after a turn ends,
a question is waiting or a pane dies (`events.turnEnd`, `events.question`, `events.paneDied`), at most one
extra sweep a minute.

```yaml
# yaml-language-server: $schema=.schema/warden.json
enabled: true
layers: { jev: true, llm: true }
guard: { threshold: 0.7 }
jevActs: { nudge: 0.7, resume: 0.7, restart: 0.7, stop: 0.8 }
caps: { jevUsdPerDay: 0.5, investigationUsdPerDay: 2 }
mayActAlone: { stop: false }
investigation: { effort: low }
failover: { policy: round_robin }
blessMinutes: 15
accounts:
  - agent: claude-default
    model: claude-haiku-5-5
  - agent: codex-default
```

`POST /v1/warden/investigate {sessionId, note?}` is the owner asking for an investigation: it skips Jev
and the blessing, joins the queue ahead of the sweep's own flags, and still waits for a slot and counts
against today's cap — even with the LLM layer off, because the owner asked. `GET /v1/warden/agenda` (the Warden's notifications route) is
a thin read of the Warden's own open notifications on this machine's live ferrets — never a second list —
with a degraded banner when a board, the reports or the sweep could not be read.

### Whether a person answered the setup

The Warden keeps one tiny record of whether a **person** answered its setup question (the page in New machine setup, or
`fy daemon setup`): `state/warden/setup-answer.json` (`{ format: 1, answer, at }`, at most 512 bytes). `answer` is one of
three words: `saved` (a person saved a choice), `skipped` (a person pressed Skip: rules only) or `declined` (a person said
No to the one offer). A machine **without** the record has had no answer, whatever `warden.yaml` says: **this record is the
only thing that tells a person's answer from the default's**, and no `warden.yaml` is converted or guessed from. It survives
restarts and updates. A damaged file reads as no answer (the one quiet offer may be shown once more; never an error), and
the next answer written repairs it.

- `GET /v1/warden/setup-answer` (`warden.use`) answers `{ answer: "none" | "saved" | "skipped" | "declined", at? }`.
- `PUT /v1/warden/setup-answer` (`warden.configure`) takes `{ answer: "saved" | "skipped" | "declined" }` and nothing else; an
  answer replaces the record, and the same answer twice changes nothing (the first instant stays). Only a person calls either:
  a ferret and a connector are refused (`owner_only`). The audit log names the act and nothing more.

## Settings that are saved but not in effect

A few money and authority keys are accepted and kept but **have no effect yet on what they describe**. Each file that holds one gets ONE warning
(`fy config check`, Settings › Files, and the Allow screen of a held change), in plain words: "Not in effect yet: how many lesson miners one run may start (maxMinersPerRun). This version does not use it; a later update may, with the value that stands here." (several keys: "does not use them" and "the values that stand here"; the update is never promised, so a high amount written today is not a safe yes) It names only keys that are not at their default, so a file that never touched them is quiet, and it says what does hold. A
key goes on this list only with two proofs: the trace of why it has no effect (no code reads it, or what reads it is wired so that it does nothing), and a
test where changing the value changes nothing. One proof is "not sure" and gets no warning. The list is the table below. A page that draws one of them says "not in effect yet" beside it. No stored value is dropped.

### The list

The one place the keys are listed, one key a row, so that work which makes a setting real takes exactly its own row out. The note is made where the last column says; a hold or a confirm page (and `fy config confirm`) shows it too. A value that EQUALS the default says nothing, though it is just as unread: a note names only a value that differs, because only that one promises something.

| File                           | Setting nothing reads                                                         | Note made in                                                           |
| ------------------------------ | ----------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `lessons.yaml`                 | `maxMinersPerRun`                                                             | `packages/plugins/lessons/contract/config.ts` (NOT_IN_EFFECT_WORDS)    |
| `lessons.yaml`                 | `minSpawnGapMinutes`                                                          | `packages/plugins/lessons/contract/config.ts` (NOT_IN_EFFECT_WORDS)    |
| `lessons.yaml`                 | enabled (only the status view reads it)                                       | `packages/plugins/lessons/contract/config.ts` (NOT_IN_EFFECT_WORDS)    |
| `lessons.yaml`                 | intervalMinutes (only the status view reads it)                               | `packages/plugins/lessons/contract/config.ts` (NOT_IN_EFFECT_WORDS)    |
| `loops.yaml`                   | `usdPerDay`                                                                   | `packages/plugins/loops/contract/not-in-effect.ts` (MACHINE_DEAD_KEYS) |
| `loops.yaml`                   | `runsPerDay`                                                                  | `packages/plugins/loops/contract/not-in-effect.ts` (MACHINE_DEAD_KEYS) |
| `loops.yaml`                   | `startsPerMinute`                                                             | `packages/plugins/loops/contract/not-in-effect.ts` (MACHINE_DEAD_KEYS) |
| `loops.yaml`                   | `queueMax`                                                                    | `packages/plugins/loops/contract/not-in-effect.ts` (MACHINE_DEAD_KEYS) |
| `loop-projects/<project>.yaml` | `run.usd`                                                                     | `packages/plugins/loops/contract/not-in-effect.ts` (PROJECT_DEAD_KEYS) |
| `loop-projects/<project>.yaml` | `perLoop.usdPerDay`                                                           | `packages/plugins/loops/contract/not-in-effect.ts` (PROJECT_DEAD_KEYS) |
| `loop-projects/<project>.yaml` | `perLoop.runsPerDay`                                                          | `packages/plugins/loops/contract/not-in-effect.ts` (PROJECT_DEAD_KEYS) |
| `loop-projects/<project>.yaml` | `perLoop.maxRuns`                                                             | `packages/plugins/loops/contract/not-in-effect.ts` (PROJECT_DEAD_KEYS) |
| `loop-projects/<project>.yaml` | `perLoop.concurrent`                                                          | `packages/plugins/loops/contract/not-in-effect.ts` (PROJECT_DEAD_KEYS) |
| `loop-projects/<project>.yaml` | `haltAfter`                                                                   | `packages/plugins/loops/contract/not-in-effect.ts` (PROJECT_DEAD_KEYS) |
| `loop-projects/<project>.yaml` | `selfHalt`                                                                    | `packages/plugins/loops/contract/not-in-effect.ts` (PROJECT_DEAD_KEYS) |
| `loop-projects/<project>.yaml` | `usdPerDay`                                                                   | `packages/plugins/loops/contract/not-in-effect.ts` (PROJECT_DEAD_KEYS) |
| `loop-projects/<project>.yaml` | `runsPerDay`                                                                  | `packages/plugins/loops/contract/not-in-effect.ts` (PROJECT_DEAD_KEYS) |
| `packs.yaml`                   | `decision`                                                                    | `packages/plugins/packs/contract/config.ts:29-42`                      |
| `packs.yaml`                   | `jev.usdPerDay`                                                               | `packages/plugins/packs/contract/config.ts:29-42`                      |
| `gate.yaml`                    | `security.memberUnlockDays` (the registry reads its own in `registries.yaml`) | `packages/core/gate/contract/gate-config.ts:257-266`                   |
| `loops/<name>.yaml`            | a loop that is `on` (nothing starts a run from a loop file)                   | the loops plugin notes (PR 4805)                                       |

A launch flag the launch decides itself (a permission flag) is saved and dropped at every start: the sentence of `launchFlagsLoosen` in `packages/plugins/claude-code/contract/launch-flags.ts` and its Codex twin say so.

**Read, but with no warning yet** (no test proves the reading, so no note is made): `agenda.yaml` `deadlineWarnHours`, `harness-ferretry.yaml` `resumeCutTurn` and `showApps`, `warden.yaml` `providerOutage`.

## Copy and Export

Because the files are the settings, moving settings between machines is moving files — minus secrets, which
no file holds and no route returns.

- **What a copy does not carry:** hooks, runtimes of tools other than Claude Code and Codex, and the Warden, Voice and Lessons
  settings. Each one stays behind and is named with its reason, before anything is written. Skills, MCP servers and tool
  settings are handed to the plugin that owns them, as an import does; what is built in is used as it is and never written.
  A skill's file that looks like it holds a key stays behind too. A copy adds such parts and never changes or removes one that
  is here already: a repeat copy says so on the item, and Replace leaves them where they are.
- **Copy settings from another machine** (Settings › a machine › Runtimes › Export & copy, and New machine setup's
  _Start from…_ step) runs in the browser, which holds both pairings. It reads `warden.yaml`, `lessons.yaml`
  and `voice.yaml` from the source with `GET /v1/config/file`. **A first copy writes each here with
  `PUT /v1/config/file`** against this machine's current etag; **a repeat copy merges them key by key**
  (below). Either way the loosening rule applies exactly as to any other editor: a copied file that loosens (a
  Warden that turns on the Jev guard) is written and **held** until the owner confirms it. Profiles,
  components, runtimes and logins travel as the reviewed `clone.import` change, and the default runtime as a smaller
  `machine.settings` change; the agent controls are `limits.yaml`'s and are written there — `machine.yaml` is not copied whole, because its
  `advanced` block names this machine's own paths. Before anything is written the preview lists
  every secret and sign-in the copied settings need (`${secret:NAME}` references, the Jev, Groq or Cerebras key
  a copied Warden or voice setting spends, a login that arrives empty), each marked when this machine already
  holds it, with a field to store it through `POST /v1/secrets`. The keys of the copied API-key logins and
  settings are not left to that field: they travel sealed, for one passkey on the source, in the same Copy
  ([secrets.md](secrets.md#sign-ins-are-not-copied-api-keys-are)); a sign-in never does.
- **A repeat copy merges settings per key, never whole-file.** `POST /v1/fleet/clone/review` and
  `clone.import` in `update` mode take the source's `warden.yaml`, `lessons.yaml`, `voice.yaml` (as text; a file
  the source has none of is the empty text) and its **controls** (`agentControl.*`,
  `defaultRuntime`, as JSON) and compare them with this machine's own, key by key, against what the source held
  at the last copy (a record of digests: [design §3.8](design/account-model.md#the-last-copied-record)).
  - A **key** is a dotted path down to a scalar. A list (`accounts`) is **one value**: a reordered or edited
    list is one change. Keys both sides agree on are not shown.
  - The same table as for items: changed only on the source → **take** by default; changed only here →
    **keep**; changed on **both** → **no default, the person chooses each one** and the apply is refused until
    every one has a choice; new on the source → take; dropped by the source → keep (taking it removes the key);
    removed here since the last copy → stays removed (taking it adds it back).
  - The merged text is **this machine's own file with only the taken keys changed** (`editConfigText`), so its
    comments and key order survive. A key nobody took is never touched; a file with nothing taken is not written.
    A file this machine has none of is added as the source wrote it.
  - It is written through the **same door as `PUT /v1/config/file`** — validated, refused if the file moved
    since it was read, and **held if it loosens** — and each carried file passes the **same per-file grant
    check** (`warden` for `warden.yaml`, `fleet` for the rest) as writing it directly, so cloning cannot write
    `warden.yaml` for a device that could not. A relayed browser is a governed device for all of it. Review rows
    carry `loosens`, judged per key against what is in effect now. A loosening write is put into effect only
    when the caller is at the machine; from any other device it is **written and held** and confirmed as any held
    edit is. The controls are two keyed owners: the default runtime is a smaller `machine.settings` change with only the
    taken field, in the copy's own batch, and the `agentControl.*` switches taken are edited into `limits.yaml` as text
    and written through the same door as any settings file (Runtimes holds no copy of them). Turning something agents
    may control back **on** is a loosening of `limits.yaml`, so from a remote device it is **written and held** for the
    owner like any other; a ferret never can.
  - The record then holds the **digest of every key the source's document holds** (digests only, never a value;
    a `${secret:NAME}` stays a reference), once each write has landed or been held. A held change turned down
    later shows next time as _changed here_ — correct.
  - It never reads, writes or re-points a credential, a secret-store entry or the target of a
    `${secret:NAME}` reference (design §14.4).
- **Export settings** zips every file `GET /v1/config/status` lists, read one by one, under `config/`. A file
  the daemon refused is **left out and named**: a pasted key is exactly what makes a file invalid, and an
  invalid file is still on disk as typed. So is a file the daemon does not show whole (a value in it is hidden
  or its text is withheld): the zip never carries masked text with a gap in it. (Settings › a machine › Runtimes ›
  Export & copy.)

## Agents

"What agents may control › **Ferretry settings**" decides whether an agent may use the `config.*` tools. It
is **on by default**, and turning it on again from another device, after it was written off, needs a passkey like the other controls. It is a
kill switch, not a boundary: an agent with plain file access can edit the files too. The real guard is rule
2 — an agent's loosening waits for the owner either way, and so does a `${secret:NAME}` reference it adds: an
agent's write is as untrusted as a plugin's own. Every call is recorded in the security log as **Agent settings
were changed** (`fleet.configured`, `action: agent-config`), naming the ferret and never the file's text,
whether it came through a tool or through `POST /v1/agent/config` (that route's call is recorded as the tool it
names). Every loosening the hold held before 5.0 is still held for an agent, in every file below; a test runs each
one, extracted from the code before 5.0, through the agent's door. A runtime newly entering a shell is held too:
that key is new in 5.0, and no agent had it before.

The tools reach the files that now hold what they always reached, and no more:

| Before 5.0                                                        | The file the tools reach                                                                                                                                                                                                                                                                                |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `warden.yaml`, `voice.yaml`, `limits.yaml`                        | the same files (`limits.yaml` also holds the agent-control switches)                                                                                                                                                                                                                                    |
| `learning.yaml`                                                   | `lessons.yaml`                                                                                                                                                                                                                                                                                          |
| `pack.yaml`, `models-guide.yaml`                                  | `packs.yaml` (the routing prompt is its `routing` block)                                                                                                                                                                                                                                                |
| `account-defaults.yaml`                                           | `accounts.yaml`                                                                                                                                                                                                                                                                                         |
| `machine.yaml`: the default runtime, agenda mode                  | `runtimes.yaml`, `agenda.yaml`                                                                                                                                                                                                                                                                          |
| `machine.yaml`: keep conversations in sync                        | `conversation.yaml` (its `keepInSync` was `conversations.listComputer`)                                                                                                                                                                                                                                 |
| `logins/`, `profiles/`, `runtimes/`, `models/`                    | the same folders                                                                                                                                                                                                                                                                                        |
| `components/mcp/`, `components/skills/`                           | `mcp/`, `skills/`                                                                                                                                                                                                                                                                                       |
| `components/settings/`, `components/hooks/`                       | `claude-code/settings/`, `codex/settings/`, `claude-code/hooks/`                                                                                                                                                                                                                                        |
| `machine.yaml`: browser mode and proxy, time zone and public feed | `browsers.yaml` (a new or re-aimed proxy is held), `usage.yaml` (budget `timeZone` changes and the public feed on are held; a device’s reported reminder zone is runtime state, not in this file)                                                                                                       |
| `machine.yaml`: the agent permission mode                         | `harness-claude-code.yaml`, `harness-codex.yaml` (see below); the machine has no permission-mode setting of its own: a v4 `agentPermissions` is not carried over, `fy machine set agent-permissions` is gone, and the runtime view, an autonomous start's refusal and every launch read these two files |
| `components/modelSets/`                                           | `model-sets/`                                                                                                                                                                                                                                                                                           |

Any other file, and every person-only one (`gate.yaml`, `plugins.yaml`, `registries.yaml`), is refused on read,
check and write. A file whose text holds anything shaped like a secret — parsed or not, in a comment or a tag
included — is never shown, and an agent's text that holds one is refused.

`harness-claude-code.yaml` and `harness-codex.yaml` are reached by owner decision: they also hold the harness
`binary` and `searchPaths`, which before 5.0 lived in `daemon.json`, out of an agent's reach. A path names the
program every new ferret launches, so **any change** to either (added, changed, reordered or removed), and a
looser permission mode, is **written and held** for the owner like every other loosening; the earlier version
stays in effect until the owner confirms or discards it. An owner's own edit is not held. **A file that says no
`permissionMode` means `skip`** (owner decision !A525: Claude runs with `--permission-mode bypassPermissions`, Codex
with `approval_policy=never` and `sandbox_mode=danger-full-access`); a file that says `auto` keeps `auto`, and nothing
rewrites an explicit value. The permission hold therefore judges explicit values: `auto` turned into `skip`, or `auto`
with the key removed (which reads as `skip`), is held; no value turned into `auto` asks more and is not held.

Neither file has a question-tool setting (owner !A527, again 2026-11-17): no ferret has the harness's question tool,
so none stops on a form only the pane shows and each asks through the agenda. A file that names `questionTool` is a
broken file (unknown key), so its last good version stays in effect.

`harness-claude-code.yaml` also takes `channels` (unset by default): whether a Claude ferret gets Ferretry's message
channel (the tools server loaded as a development channel). Unset, it follows each ferret's login (**on** for a `claude_max`
login, **off** for every other type or an unreadable one); `true` or `false` wins for every login. Read at each launch;
not a loosening, so never held ([launch-settings.md](launch-settings.md#the-claude-channel)).

`harness-claude-code.yaml` also takes `hostHistory` (default `true`): whether Ferretry READS the conversations Claude holds in
the person's own `~/.claude` on this machine (listing them, previewing them, copying one into the shared pool). `false` stops
all of it, checked at every call (a source already handed to the conversation index refuses too), with no restart; ferrets' own
homes and the shared pool are not affected, and Ferretry never changes or deletes anything in `~/.claude` either way. Turning it
**on** (`false` to `true`, or removing the key so it reads as the default `true`) is a loosening, since those are the owner's private
conversations: an agent's edit is **held** for the owner and the owner's own edit is not. Turning it off is a tightening and is never held. It **fails closed**: while `harness-claude-code.yaml` is broken (invalid or unreadable) the switch reads as OFF, even though the kernel keeps the last good version in effect for everything else, and it comes back on when the file is repaired.

`harness-claude-code.yaml` also takes `dangerousRmWaiver: true` (default `false`): with it AND
bypass mode (`permissionMode: skip`) a launch sets `CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS=1`, which waives Claude's
dangerous-`rm` guard. It is a loosening, so an agent's edit turning it on is **held** for the owner like a looser permission
mode (docs/harness-dialogs.md). Not reached yet, each a declared GAP:

- `presets/` (no successor declared yet).

`instructions/<name>.yaml` (Runtimes) and `codex/hooks/<name>.yaml` (Codex) ARE reached, by owner ruling: an agent may
write them, but **every add and every change is held** for the owner (each file's rule holds all of them, not only a
loosening), because instructions are what a ferret is told and a hook is a shell command. The owner's write through `fy`, the app or
`PUT /v1/config/file` is never held (a paired device confirms it with a passkey: saving or deleting an instructions item in the app
asks for it before anything is written, because a change that is held is not written at all; so does a change that takes a runtime off its login: moving it to another login, removing it, or removing a login, with or without runtimes, one passkey bound to that staged change; only a device that takes back the login it added itself within the hour is not asked); a hand edit or a file copied onto disk is held like any unacknowledged edit until
`fy config confirm`.

`mcp/<name>.yaml` (MCP) and `claude-code/hooks/<name>.yaml` (Claude Code) are held for an **agent** the same way, and for the
same reason: an MCP server is a program (or an address) and a hook is a command, each started in every ferret that uses it. They
differ from the two above in WHO is held. The owner's ways in are many and must stay as they are (the app's MCP page and Harness
page, `fy mcp add`, `fy harness claude-code hooks add`, an import, a catalogue or registry install), and a rule in the file's
`loosens` would put a passkey on each of them from a paired device. So these two keep `loosens: neverLoosens` and say their hold in
the def's `heldForAgents`, which the kernel asks ONLY of an agent's write (`config_write`, `byAgent`), of a whole text saved over a file
with something already waiting, a text that reached the disk unacknowledged (a hand edit, a copied file, a ferret's shell), and
of a plugin's write whose ambient call is **not proved to be a person** (a ferret's own credential through `fy mcp add`, a job with no
call in progress, a judge that cannot answer all count as a ferret); never of the owner's own write (a route Gate admitted as a
person's, which says so with `byPerson`) or of a plugin's write on a person's behalf. **Every change by an agent waits**: any change of
an MCP server (a removed variable, `everywhere` on or off, a scope, a pin), and any change of a Claude Code hook **including taking
hooks away** — a hook can be a guard (a PreToolUse check), so deleting the file or taking an entry out loosens (owner correction
2026-12-23). Only the very same text, a description or label, and removing an MCP server pass at once. The words are run through the
kernel's own masking (`credential-words`) before anyone reads them; words it will not clear are replaced by the program and the
file. A held edit says what will start: the command and its arguments, an address's scheme and host only, the NAMES of the
environment variables set (a value only when the command reads it by name), the hook's event and command, and where it applies; the Request names the file. A held
removal or edit leaves the last approved version in effect, so a launch (new ferret, restart, revive) still carries the guard.
**What hides a value has no Allow: a held program is shown whole, or it cannot be allowed.** A value after a credential word (`Authorization`, `Bearer`, `Basic`, an API-key, token, secret or password name followed by `=` or `:` or a flag of that name, `-u name:`, `NAME_TOKEN=` before a command) is shown as `••••`, and the sentence says `This holds something that looks like a key, so you cannot allow it here. Store the key with fy secret set NAME and write ${secret:NAME} instead. Or open <file> and add it yourself.` No program can be trusted with a value nobody can see (it can be the package, the script or the address that runs), so a held program with a hidden value has no Allow and `POST /v1/config/confirm` and `fy config confirm` refuse it with the same words; there are no lists of runners, forms or shell signs. **The honest way costs nothing:** `${secret:NAME}`, `${NAME}` and `$NAME` hide nothing, are shown as written and keep their Allow (a secret is set only by the person; a ferret's only way is a sealed paste the person allows). A name counts only when it ENDS in the credential word (`MY_TOKEN`, `--api-key`, `x.password`): `GIT_ASKPASS=`, `credential.helper=`, `--password-command=`, `--keyserver=`, `--token-file`, `monkey=` and `--author=` start a program or name a place, so they are shown as written. A value after a flag in the NEXT word (`--token word`) is never read as a key, for it can be a package: that command cannot be allowed either, unless the word is a secret's name. What is hidden is hidden only when it is plain key letters (letters, digits, `_ ~ + = -`, or a signed token starting `eyJ`) and at most 200 characters; an address, a path, a word with a dot, a comma, a space, a semicolon, a quote or a substitution there is NOT passed off as a key, and such a command is shown as its program and the file and cannot be allowed. **Nothing is cut beside an Allow:** a command is shown whole up to 2,000 characters, an address's host up to 253, the names of an environment up to 600; longer says `too long to show here` and cannot be allowed (a text over 2,000 characters, or one with a hidden character, is not read at all, so one file cannot hold the daemon up). A command that reads a name (`$PKG`) says so with the value this server sets, whole, and that the name `is set somewhere else and can change later without asking`. **GAP, declared:** a settings file (`claude-code/settings/*.yaml`: its `env`, a `hooks` block, `statusLine`, `apiKeyHelper`) and a login's `env` are held only for permission flags and `allowAutoMove`, so a ferret can still change what such a name stands for, or start a hook there, with nothing held; **the second hold** comes first after this one and closes it, and until then nobody may say that every hook asks first. The owner's own ways to use a command that cannot be allowed: discard the hold and add it themselves in the app, `fy mcp add` or `fy harness claude-code hooks add`, which never wait. One function writes every place that shows the text (the request, the list, the notice, `fy`, the ferret's own answer and the daemon log line); no held text is written to the security log today. **An update never stops or asks for a program already in use, and there is no rule for it.** The build before wrote an accepted record (`{etag, text}`) for every file it had in effect, at every load, whoever wrote the file (the app, a hand edit, a ferret's shell) and however long ago, so after the update every program in use still has a record with its own etag and stays in effect with no press and no line. A file with **no** record (written while no daemon ran, or the records are gone) is judged as new and **waits for the owner**, shown with its sentence; the daemon log names it once (`warn`, kind and paths). A record that is deleted or cannot be read counts as no record, never as a new home, so a lost or damaged record store leaves every program waiting, not silently on and not silently off, and a load that accepts nothing writes no snapshot. The price, said plainly: a lost store makes the owner press once per file (one confirmation for all is not built: a declared GAP), and the hold stops a ferret that uses the tools and files as meant, not a program that rewrites the owner's own records on the same account. For a **hook** that cost is sharper: a hook that is a guard (a `PreToolUse` check) whose record is deleted by a shell on the same account is OFF until the owner presses, where the build before took it in again; it is inside the same declared limit, and a person at the machine sees it waiting at once. The names do not reach the security log yet: that needs a kernel event Gate records, so it comes with the contract round that also says which ferret changed which file (a declared GAP). **A new or changed MCP or hook file written onto the disk by hand waits for the owner**, because the disk cannot say who wrote it: confirm it with `fy config confirm <file>` at the machine or in the app (a ferret's own shell is the same write, and that is the point). Every way the daemon itself writes these two folders (the app and `fy` pages, an import, a catalogue or registry install, the first set-up, a copy to another account) goes through the daemon as the person's act, so none of them waits; nothing in an update, a backup or a machine move writes them on the disk. What else in a ferret's reach can start a program and is **not** held, each a declared GAP, is listed below.

`claude-code/settings/<name>.yaml`, `codex/settings/<name>.yaml`, `profiles/<name>.yaml` and `runtimes/<name>.yaml` are held for an
**agent** through the same `heldForAgents`. A settings file is the harness's own document, so a hook, a status line, a key helper, a
`notify` or an address in its `env` stands there as well, and a profile and a runtime decide which of all these files a ferret runs
with. The rule is **everything waits but a short list, never a list of bad keys**: a new harness version adds keys, and one nobody
here knows waits.

- **Settings files:** every key and every launch flag waits, taking one out and deleting the file too (a deny rule goes with
  it). The short list is `settings-hold.ts` of each plugin: a model name, how long it thinks, colours, keys, what the screen
  shows. Each entry has its one line why it can start nothing, load nothing and point nowhere, and a check of its value, so
  `model: "x; y"` waits. `outputStyle`, `language` and a `custom:` theme are not on it: they bring instructions or a file. The flags are
  read by the launch's own rule (`launchFlagsKept`), so there is one reading; a list with a word the launch leaves out (a word of
  no flag, a flag it decides itself such as a permission mode) waits whole, as it is written.
  **A change that only takes away waits for nobody** in a Claude Code settings file: a tool or rule more in `permissions.deny`, a skill set
  to `off` in `skillOverrides` or to less than this very file said before, `enableArtifact: false`. Another file of the profile may already
  hide a skill, so naming one for the first time with anything but `off` waits. Denying a tool and allowing another in the same edit waits,
  and so does taking a rule or a skill out, showing a skill again and deleting the file.
- **Profiles:** a layer pulled in, taken out or moved, and every other key. A list of models and `compactAt` pass.
- **Runtimes:** every key but `label` and `compactAt`; a new one and a deletion too. Switching one **off** waits like switching
  it on: with the default off, a start can fall to another login. In `runtimes.yaml` the default runtime
  is not held: it can only name one that is in effect, and a ferret can already start that by its name; `withoutRuntime` is.
- **A first `runtimes/<name>.yaml`** from a ferret or on the disk waits too, whatever its name. On the name of the runtime Ferretry
  makes for another login the words say that first, and what the file holds below it.

**All shown, or no Allow.** The words name every changed key with its whole new and old value; nothing is cut or counted. Where the
kernel hides a value, or the words are too long to show, the change cannot be allowed there. **The disk cannot say who wrote a
file**, so one you edit in an editor waits too: allow it in the app or with `fy config confirm <file>`. While a
profile waits like that, adding or removing one of its layers in the app is refused and says so; your edit stays as it is. Nothing
that is in effect when Ferretry is updated waits. A login's file is not covered here yet.

`agenda.yaml` also holds `deadlineWarnHours`, which before 5.0 lived in `daemon.json`, out of an agent's reach. It
only moves when a deadline warning buzzes: no spend and no authority, so an agent may change it.

The built-in **Set up Ferretry** skill teaches any agent the layout, the schemas, the commands and the rules.
Every agent runtime's system prompt carries its short form (no secret values, `fy config check` after every edit, a
loosening waits for the owner) and points at `fy config guide`, which prints the whole skill as a `SKILL.md` to drop into
any skills directory. What a person sees and hears on their own device is not a file: a ferret asks for it with
`fy setting` ([chat-settings.md](chat-settings.md)).

## Live changes

An open app never needs a reload to see a change made somewhere else. The daemon counts every change to
what a screen shows as configuration, from **any** source, and tells every open app which kinds moved:

| Source                                                                      | How the daemon notices                                                                   |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| A hand edit, `fy`, an agent, the app, another device                        | the next load finds a file different (the watcher loads within about a second of a save) |
| A reviewed fleet change applied                                             | its apply route, at once                                                                 |
| Check now, a speed-up key or test, a secret, a tool install, an MCP sign-in | the route that made it (`ANNOUNCED_ROUTES`)                                              |
| A harness sign-in finishing in the background                               | the sign-in flow completing                                                              |

`GET /v1/events?topic=config` (a WebSocket, like the session feed) sends where the revision stands first, then
one frame per change: `{ kind: "config", epoch, revision, kinds }`, `kinds` drawn from `files`, `machine`,
`credentials`, `components`, `profiles`, `runtimes`, `speedups`, `warden`, `learning`, `voice`, `presets`.
Announcements within 100 ms are merged into one revision. A quiet stream sends an `idle` proof every thirty
seconds. The frame carries kinds and a counter, never a value from a file.

The app keeps one stream for the machine on screen and re-reads only the screens whose kinds moved, keeping
what is shown until the new answer lands; an unsaved edit in a form or the file editor is kept. Nothing is read
on a timer. The revision is per boot (`epoch`), and it is how the app learns what it missed: the stream reopens
whenever the app returns to the foreground or the network comes back, and if the first frame's revision moved —
or names another boot — every screen reads again.

**The fleet is published from the files, not only from a write.** The published runtimes (each runtime's home, its
wrapper and `fleet/manifest.json`) are derived data, and the daemon derives them from `config/` **once after start and
again after every change to a runtime, profile, model-set or `runtimes.yaml` file** (and when a login changes), as v4
did after each configuration load. A machine whose files an owner wrote by hand, converted or copied therefore has its
runtimes — and with them the MCP inventory, `fy mcp ls`, Settings › MCP and a ferret's launch facts — the moment the
daemon is up, with no write through a route first. A fleet that would publish identically is left exactly as it is, a
machine with no fleet files publishes nothing, and a refusal (a file that does not parse, a login that stands in) is
said in the log once and keeps the last published fleet in effect. A COMPONENT file a profile names wakes it too: Runtimes
watches its own instruction files, and each owner (MCP, Skills, Claude Code and Codex settings and hooks) offers a `watch`
on its component source that it answers from its own configuration, so adding only the missing `config/mcp/<name>.yaml`
after a refused start publishes with no other edit — no plugin reads another's files and nothing polls.

**In the 5.0 kernel** a plugin that must pin an edit to what a caller read asks `ConfigPort.etag(def, name?)` for the
disk etag of one of its OWN files (the one `write` and `writeAll` compare an `ifMatch` with, or `absent`): the etag only,
never the text, and another plugin's file or a name that is no file of the def is refused.

A file's own moves are their own signal. `ConfigPort.watch` still fires only when the version
in effect moves; `ConfigPort.watchState` fires when one of the plugin's OWN files moves on disk or in state — an edit
written or held for the owner, a held edit confirmed or discarded, a file broken or fixed, one removed — with the
file's state (`absent`, `valid`, `invalid`, `held`) and its disk etag, never its text, a value or a sentence. The same
moves reach an open app as one `kernel.config-changed` frame each on `GET /v1/bus` — `{ plugin, path, state, etag }`,
the etag the one `GET /v1/config/file` answers — so a held edit arriving or a broken file wakes a settings panel or a
file editor at once. A frame reaches only a caller `GET /v1/config/file` would let read that file (that route's
admission, then the per-file read judge, so `warden.yaml` asks for `warden`, and anything undetermined shows nothing),
and no plugin hears the event in-process. Like every bus event it is a wake-up, at most once: the reader still reads
the file.

## Declared gaps

- The fleet's own files apply as written; a component or profile change is not judged for loosening for the
  OWNER, because it changes what an agent runs with, which every editor may already change. An AGENT's add or change of
  an MCP server, a Claude Code hook, a Codex hook or an instructions file is held (above).
- Things in a ferret's reach that can still start a program or move a key and are NOT held (each a declared GAP, listed so nobody
  believes the hold above is whole): a login's `env`, address and provider (`logins/<id>.yaml`), and a **skill** named in
  `skills/<name>.yaml` (its scripts, and what its `SKILL.md` allows). The routing prompt in `packs.yaml` is text every Pack ferret is told.
  A line in `vault.yaml` that names no secret reaches every command run with one, so a ferret that writes that file on the disk can
  change what such a command loads. A name a command reads (`$NAME`) can be set in a place Ferretry does not write, and a script a command names can change later. An
  agent with a shell can also write the files by hand today, switch on or off (the kill-switch note: "a kill switch, not a
  boundary"): a hand edit of a held file waits at the next load, it is not stopped.
- A reviewed change in the app is made against the configuration IN EFFECT. If `machine.yaml` holds a
  loosening that is waiting, a change saved from the app that still loosens waits with it (rule 3); one that loosens
  nothing takes effect and drops the waiting edit — confirm or revert it first.
- There is no back-compat: a `fleet/config.yaml` is ignored, never read, converted or refused ([account-model.md](account-model.md)).
- Live changes ([above](#live-changes)) cover the screens that show configuration. The session page's
  "This folder" rail reads its MCP sign-ins when it opens, not when one changes elsewhere.
- A login's status that moves on its own — a token refreshed or expired by the harness, with no route
  or sign-in in between — is not announced; it shows at the next read or Check now.

## The GitHub page (`acts` in `git-accounts.yaml`)

Settings › the computer › **GitHub** shows what ferrets may do on GitHub, row by row, in four groups (Changes others can see ·
Cannot be undone · Everyday · Only looking). It reads `GET /v1/git-accounts/gh-acts` (fleet.use) and saves ONE row at a time
with `PATCH /v1/git-accounts/gh-acts` (a person's only, fleet.configure, body `{row, setting, etag, from}`), which sends only
`acts.<row>` to the one writer (merged one level into `acts`, as Usage's budget save does). What the page draws is what a ferret
meets, from the same function the run uses: the file over the start values, the TIGHTER of the last good version and the start
value while the file does not check, and every row that writes closed when nothing of it is in effect. A looser press asks for the
passkey BEFORE it writes (rule 3), so a held answer only means something else already waited in the file; the page then shows ALL
that waits above Confirm, and Discard drops all of it. Merge has no choice here yet (its own gate decides), a look has Off and On,
deleting has Off and Ask me. Where nothing a ferret does is allowed yet (repository, gists, GitHub projects) the page offers no choice and says so; for a secret it says that On works only for a `gh api` request. Ask me is a real question for releases, workflows, variables and deleting ([secrets.md](secrets.md)); on the other rows the ferret is refused and told to ask. These settings are for Ferretry's own `gh`; see [secrets.md](secrets.md#ferretrys-gh-the-connected-account-used-never-read-b9-git-accounts).

## Device reminder time zone

Usage keeps two distinct zone facts, in two places. The owner-approved `timeZone` in `usage.yaml` defines budget
day/week boundaries: its first set, change or removal remains a held loosening. The zone the owner device last in use
reports is a reported fact, not an owner setting, so it is kept in Usage's runtime state
(`state/usage/reminder-zone.json`) and **never written to `usage.yaml`**: the file and its loosening check stay as
the owner left them, and a report while the file is mid-edit or broken writes nothing to it and asks Gate nothing. It
schedules reminders such as the evening sign-in prompt and is read by no budget. **A damaged
`reminder-zone.json` fails closed**: Usage answers "no zone" (the evening job stays quiet; it never falls back to the host's
zone, which would ask at the wrong local hour) until a device reports in the running daemon. The kernel never writes over the
damaged file, so that report lasts until a restart, and repairing or removing the file restores it. A fresh install (no file,
nothing reported) is not damage: it answers the host's own zone.
