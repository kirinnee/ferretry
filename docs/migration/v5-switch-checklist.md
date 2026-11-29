# v5 switch checklist: what changes around the move, beyond the data

[v4-to-v5-prompt.md](v4-to-v5-prompt.md) moves a machine's **data** (`migrate.sh`, the converter). This page lists
the things **around** it that the converter never touches: the owner's own instruction file, command names, the
Claude connector address, a leftover v4 setting, and the manual steps. Run it with the owner at hand, once, at the
switch. It is a checklist for an agent, not code (owner decision A452: no migration in the product).

Each item says what changes (from → to), who does it, and how to check. Where a fact is the owner's own machine
setup and not something the repository records, it is marked **(owner's setup, not in the repo)** and the check is a
command that finds the real value, so nothing here is a guess.

## Rules for the agent following this page

- **Never edit the owner's global `CLAUDE.md` (or `AGENTS.md`).** Show the owner each change and let them apply it.
- **Never read** `~/.claude*`, `~/.codex*`, `~/.ferretry*`, `~/.kteam`, `~/.kfleet`, `~/.secrets` or any credential
  file to do this. Ask the owner for what you need; the owner may grep their own shell and service files.
- Do nothing in sections 2 to 4 before `verify` of the data move has passed.

## 1. The owner's global CLAUDE.md

The owner applies these; an agent only reports them. Every line below was checked against the 5.0 CLI declarations on
`rebuild/5.0-after`, so a line either still works, was renamed, or needs a switch turned on.

| Line (v4 wording)                                                                                               | At the switch                                                                                                                                                                                                                                                                            | Check                                                    |
| --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| "Only make a task card if I ask … or `fy board status` says the board is on"                                    | **Keep.** `fy board status` exists. **Board is OFF in 5.0 until `config/plugins.yaml` says `work: on`** (Board and Agenda share that one switch). While it is off the line is simply always "off", and `fy board …` exits 69. Only the owner turns a project's board on (`fy board on`). | `fy board status`; `config/plugins.yaml` (`work:`)       |
| "After the human confirms a task, record it … with `fy task create`; link any PR or branch with `fy task link`" | **Change `fy task create` → `fy task new`.** The old name is gone (5.0 answers "does not implement"). `fy task link --pr <url>` / `--branch <b>` is unchanged. All `fy task …` verbs need Board on; with it off a ferret's task is refused and the work goes on the agenda instead.      | `fy task new --help`; `fy task link --help`              |
| "`Agenda:` cite `!A3`; add an item (`fy agenda add`) … close it (`fy agenda done`)"                             | **Change the citation `!A3` → `^A3`.** `!` is shell mode in an agent's composer, so 5.0 writes `^A3`; `!A3` is still read forever but never written. `fy agenda add` and `fy agenda done` exist unchanged and are core (they work with Agenda off).                                      | `fy agenda add --help`; `fy agenda done --help`          |
| "Notices go through `fy notify`"                                                                                | **Keep.** `fy notify` exists (core). `--ping` is still accepted as the old spelling of `--buzz`.                                                                                                                                                                                         | `fy notify --help`                                       |
| "Tasks: cite `#F12`"                                                                                            | **Change `#F12` → `&F12`.** `#F12` is accepted as CLI input for one release and never printed.                                                                                                                                                                                           | `docs/reference-standard.md` ("What is NOT a reference") |
| "Attention: cite `?A3`"                                                                                         | **Change `?A3` → `^A3`** (an attention item is an agenda item in 5.0). `?A3` is gone as output.                                                                                                                                                                                          | same                                                     |
| Worktree rule (below)                                                                                           | **Replace**, now that every ferret runs 5.0 (v4 ferrets have no `fy worktree fork`).                                                                                                                                                                                                     | `fy worktree fork --help` shows `--project`              |

Replace the global line "Always work in a fresh git worktree for a PR — create a new one; do not work in place on an
existing checkout." with (from PR 2740, G3 U8; raised at the switch, not before):

> - Always work in a fresh git worktree for a PR — create a new one; do not work in place on an existing checkout. In a registered Ferretry project, make it from a checkout of the project's repository with `fy worktree fork <branch> --project <project-name>` (not bare `git worktree add`; `--project` only picks the folder) so it lands in the project's worktree root and stays tracked by the project; adopt an existing one with `fy worktree adopt <path>`. Outside a registered project, `git worktree add` is fine.

`fy worktree add` is the same verb as `fork`. Details: [project-worktrees.md](../project-worktrees.md).

Lines that name no Ferretry verb (git, PR, sudo, style) need nothing.

## 2. Command names: `fy5` → `fy`, and what must be re-pointed

**What `migrate.sh` does.** `install` puts the released v5 programs in place as **`fy` and `fyd`** for the recorded
install kind (Homebrew cask, nix profile element, or standalone) and proves `fy --version` prints the tag. The v5 home
is written **at the v4 home's own path** (`~/.ferretry` by default); v4's home is moved to `<home>-before-<stamp>`
and kept. The v5 daemon uses unit name **`fyd.service`** (systemd user) or **`com.ferretry.fyd`** (launchd) if the owner
installs one with `fy daemon install`. The port is `--port`, then `FY_PORT`, then the home's `direct.port` in
`config/connections.yaml` (the converter carries v4's bind there), then 7457. After it, v4 is gone and `fy5` is not
needed.

**What `migrate.sh` does not touch** (it only knows `fy`/`fyd`): the preview. The preview is the owner's `fy5` side
install **(owner's setup, not in the repo)**: binary `~/bin/fy5`, home `~/.ferretry5`, user unit `fy5.service`, port 7457. The repository's own `migration/v4-to-v5/preview/preview.sh` differs (it keeps v4 on 7457 and runs the preview on
7458 with no unit), so **read the real values off the machine first** rather than trusting either.

| What         | Today                                      | After the switch                                        | Who          |
| ------------ | ------------------------------------------ | ------------------------------------------------------- | ------------ |
| Binary       | `fy5` reaches the preview; `fy` is v4      | `fy` is 5.x; `fy5` removed                              | owner        |
| Home         | `~/.ferretry5` (preview), `~/.ferretry` v4 | `~/.ferretry` is v5; v4 in `~/.ferretry-before-<stamp>` | `migrate.sh` |
| Service unit | `fy5.service` and v4's unit                | one unit, `fyd.service` / `com.ferretry.fyd`            | owner        |
| Port         | v4 and the preview each hold a port        | the v5 daemon binds one: see the clash below            | owner        |

**Order matters (port clash).** The preview daemon and the new `fy`'s daemon can want the same port. Before the
`start` phase, the owner stops the preview: `systemctl --user disable --now fy5.service` (for the repo's own preview, whose `fy5` refuses `daemon stop`, run `preview.sh stop`, which
SIGTERMs only the process holding the preview home's lock). It only stops a process; `~/.ferretry5` is not deleted. Do **not** run `pkill`; stop it by its
unit or its own verb.

**Re-point** (the owner or an agent with the owner's yes; grep only the places the owner names, never a credential
file): shell aliases and functions, scripts, cron or systemd timers, home-manager or other dotfile config, and any MCP
server entry that names `fy5`, `~/.ferretry5`, `fy5.service` or port 7457 — each should name `fy` (or drop the
override) and the real port. A pattern to hand the owner:
`rg -n 'fy5|ferretry5|7457' <the folders they keep dotfiles in>`.

**Check.**

1. `fy --version` prints **5.x** (it must not print 4.x; a v4 `fy` earlier on `PATH` talks to the wrong daemon).
2. `command -v fy5` is empty, or the owner confirms the leftover wrapper is intentional.
3. `systemctl --user status fyd.service` (or the launchd label) is the only Ferretry unit; `fy5.service` is gone.
4. `fyd --print-config` prints the port and where it came from; `fy daemon status` answers on that port.

Do not delete `~/.ferretry5` or `<home>-before-<stamp>` for the owner: both stay until the owner removes them.

## 3. The Claude connector address

**Where 5.0 shows it.** `fy connector` (or `fy connector status`) prints "MCP URL: …"; the app shows the same in
Settings › Claude connector, with a copy button, and says whether it comes from `config/connector.yaml` or the
built-in tunnel ("waiting for the tunnel" until the tunnel has a hostname). The contract is
[mcp-connector.md](../mcp-connector.md); the built-in-tunnel serving was PR 2551.

**Does the URL change at the switch?** It depends on where it comes from, and the switch does not change that rule:

- **An explicit `publicUrl`** (the owner runs their own `cloudflared`): the converter carries the `connector` block of
  v4's `daemon.json` into `config/connector.yaml` with the same keys, address and port (default 7461), so the URL
  **does not change** and Claude stays connected. The approved apps and their sign-ins move as they are.
- **The built-in tunnel** (no `publicUrl`): the address is the tunnel's hostname, `https://<id>.ferretry.stream/mcp`.
  Claude stays connected only if the tunnel **keeps its hostname**. If the hostname differs, every old token stops
  working by design and Claude shows signed out.
- **A preview URL.** If the owner added the **preview's** connector URL to Claude, that connector points at the preview
  and goes stale when the preview stops.

**What the owner does.** After `start`, run `fy connector`. If the URL printed equals the one already in Claude, nothing
else. If it differs (or the preview's was added): in Claude, Settings › Connectors, remove the stale connector, add the
URL `fy connector` printed (custom connector), choose Connect, and approve the sign-in in the app (passkey) or with
`fy connector approve <code>`. A sign-in that was waiting at the moment of the move is not carried; Claude asks again.
Never invent or type a URL from memory: copy it from `fy connector`.

**Check.** `fy connector` shows "The Claude connector is on."; in Claude the connector shows connected;
`verify` compares the live grants and the switch with v4's.

## 4. A leftover `config/daemon.json` relay block

5.0 reads nothing from `config/daemon.json`; the relay choice lives in `config/connections.yaml`. When a leftover
`daemon.json` still holds a `relay` entry (a hand-made v5 home, or a preview home built from an old tree), 5.0 **ignores**
it and warns (PR 2736), never printing the value:

- **Boot log:** `config daemon.json: holds a relay setting 5.0 ignores; the switch is config/connections.yaml`
- **`fy doctor`:** a standing warning line `config/daemon.json holds a relay setting 5.0 ignores; the switch is
config/connections.yaml`, with the fix `set the relay in config/connections.yaml (fy config guide), then remove the
"relay" entry from config/daemon.json`. It stays while the entry is there.

The converter already carries v4's relay into `connections.yaml` (every entry keeps its order and its own on/off; an
owner's `enabled: false` stays false), so a converted home normally has no such block.

**The one safe action** (owner or agent with the owner's yes): confirm `connections.yaml` carries the same relay choice
(`fy config check`, and the owner reads the `relay:` list in `connections.yaml`), **then** remove only the `relay` key
from `daemon.json`. Do not remove it first: a home with neither takes the default (discover the hosted relay), which
is not what an owner who switched it off wants. Check by running `fy doctor`; the warning line is gone.

## 5. Other manual steps the README and prompt leave to a person

From `migration/v4-to-v5/README.md` and `v4-to-v5-prompt.md` (the prompt owns the how; this is the finder's list):

- **Repair each literal credential in a login file** (owner, masked input): choose a unique `NAME`, `fy secret set
NAME`, rewrite the login variable to `${secret:NAME}`, `fy config confirm logins/<id>.yaml`, then `fy config check`.
- **Sign in again where needed**: each Codex `store: host` login the converter moved to Ferretry's own sign-in needs
  `fy login signin <name>` once, then `fy login check <name>`. A Claude `store: host` login needs nothing.
- **Held loosening edits**: if v4 still held an edit when it stopped, v5 asks again; confirm with `fy config confirm …`
  or Allow in the app. A converter `--drop-uncarried` is the owner's choice and never a default.
- **Board and Agenda are off after conversion**: the cards and agenda items are carried, but stay off until `work: on`
  in `config/plugins.yaml`. Open questions from ferrets appear under Waiting on you meanwhile.
- **Devices unlock once**: paired phones and browsers keep working (same hosted app origin) and unlock again with their
  passkey; pairing codes and live unlocks are not carried.
- **Left behind by owner ruling (!A516)**: agents' browser sign-ins, named agent terminals, the Warden machine agenda
  item, the default routing prompt before the owner's own words, and some security history. The list is
  `migration/v4-to-v5/left-behind.txt`.
- **Running ferrets restart** into v5 harnesses; a ferret whose login needs sign-in stays on v4 until it is signed in.
- **Keep the backup** `<home>-before-<stamp>` until the owner deletes it.
- **After all machines are on v5**: the converter and this page's companions are deleted from the repository (see the
  end of the prompt).

## Known gaps

- The owner's `fy5` setup (binary, home, unit, port) is taken from what the owner told the lead, not from the
  repository, so section 2 gives commands to read the real values.
- `fy task link`, `fy agenda …` and `fy notify` were checked against the CLI declarations, not by running them against a
  live 5.0 daemon on the owner's machine.
