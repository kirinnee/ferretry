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
- Do nothing in sections 2 to 4 before `verify` of the data move has passed, with two exceptions, both in section 2
  and both ordered by the migration's own phases: **stopping the preview** is done **before `start`** (`start` and
  `verify` need its port free), and, for the **manual** install kind only, **the owner's install of v5 `fy` and `fyd`**
  is done **after `convert` and before `install`** (the `install` phase has nothing to install for that kind and only
  verifies the programs, `migrate.sh:791-794`). Every other step in sections 2 to 4 still waits for `verify`.

## 1. The owner's global CLAUDE.md

The owner applies these; an agent only reports them. Every line below was checked against the 5.0 CLI declarations on
`rebuild/5.0-after`, so a line either still works, was renamed, or needs a switch turned on.

| Line (v4 wording)                                                                                                                             | At the switch                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Check                                                                     |
| --------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| "Only make a task card if I ask … or `fy board status` says the board is on"                                                                  | **Keep.** `fy board status` exists. There are two separate switches. **The plugin gate is global:** Board and Agenda share `work:` in `config/plugins.yaml`; until it says `work: on` (and the plugin's own line is not `off`, which always wins) the plugin is unavailable and `fy board …` exits 69. **The board switch is per project:** with the plugin up, `fy board status` reports that project's flag and `fy board on\|off` changes it (owner only). A project that is off is not a ban on every task: `fy task new` still lands under a live parent the ferret holds, or with the owner's Yes (`--approval`). The refusal sends only what the owner must decide or do to the agenda. | `fy board status`; `config/plugins.yaml` (`work:`)                        |
| "Task records are PER SESSION. After the human confirms a task, record it … with `fy task create`; link any PR or branch with `fy task link`" | **Change `fy task create` → `fy task new`.** 5.0 has no `create`: the shell refuses it as an unknown verb (exit 2). **Change "per session":** a task id (`&F12`) is unique on the machine (one counter per machine) and the task lives on a **project's board** (Unfiled for work outside a project), not in a session's own records. `fy task link --pr <url>` / `--branch <b>` is unchanged. `fy task …` verbs need the Board plugin up (the global gate above); `fy task new` is also subject to the project's board switch and its exceptions.                                                                                                                                             | `fy task new --help`; `fy task link --help`                               |
| "`Agenda:` cite `!A3`; add an item (`fy agenda add`) … close it (`fy agenda done`)"                                                           | **Change the citation `!A3` → `^A3`.** `!` is shell mode in an agent's composer, so 5.0 writes `^A3`; `!A3` is still read forever but never written. `fy agenda add` and `fy agenda done` exist unchanged and are core (they work with Agenda off).                                                                                                                                                                                                                                                                                                                                                                                                                                            | `fy agenda add --help`; `fy agenda done --help`                           |
| "Notices go through `fy notify`"                                                                                                              | **Keep.** `fy notify` exists (core). `--ping` is still accepted as the old spelling of `--buzz`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | `fy notify --help`                                                        |
| "Tasks: cite `#F12`"                                                                                                                          | **Change `#F12` → `&F12`.** The CLI takes `&F12` or a bare `F12` and refuses `#F12` (`requireTaskRef` → `parseTaskRef`); `#F12` is never printed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `#F12` typed into a task verb is refused ("expected a task id like &F21") |
| "Attention: cite `?A3`"                                                                                                                       | **Change `?A3` → `^A3`** (an attention item is an agenda item in 5.0). `?A3` is gone as output.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | same                                                                      |
| Worktree rule (below)                                                                                                                         | **Replace**, now that every ferret runs 5.0 (v4 ferrets have no `fy worktree fork`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | `fy worktree fork --help` shows `--project`                               |

Replace the global line "Always work in a fresh git worktree for a PR — create a new one; do not work in place on an
existing checkout." with (from PR 2740, G3 U8; raised at the switch, not before):

> - Always work in a fresh git worktree for a PR — create a new one; do not work in place on an existing checkout. In a registered Ferretry project, make it from a checkout of the project's repository with `fy worktree fork <branch> --project <project-name>` (not bare `git worktree add`; `--project` only picks the folder) so it lands in the project's worktree root and stays tracked by the project; adopt an existing one with `fy worktree adopt <path>`. Outside a registered project, `git worktree add` is fine.

`fy worktree add` is the same verb as `fork`. Details: [project-worktrees.md](../project-worktrees.md).

Lines that name no Ferretry verb (git, PR, sudo, style) need nothing.

## 2. Command names: `fy5` → `fy`, and what must be re-pointed

**What `migrate.sh` does.** `install` puts the released v5 programs in place as **`fy` and `fyd`** for the recorded
install kind (Homebrew cask, nix profile element, or standalone) and proves `fy --version` prints the tag. For the **manual** kind (module repin, deb/rpm) it installs nothing: the owner installs v5 `fy` and `fyd` **after `convert` and before `install`** (an exception to
"wait for `verify`", see the rules above), and the phase only verifies that they are the selected release (`fy` and
`fyd` print 5.x and the converter's tag, or it fails). The `start` and `verify` gates then apply as for every kind. The v5 home
is written **at the v4 home's own path** (`~/.ferretry` by default); v4's home is moved to `<home>-before-<stamp>`
and kept. The v5 daemon uses unit name **`fyd.service`** (systemd user) or **`com.ferretry.fyd`** (launchd) if the owner
installs one with `fy daemon install`. The port is `--port`, then `FY_PORT`, then the home's `direct.port` in
`config/connections.yaml` (the converter carries v4's bind there), then 7457. After it, v4 is gone and `fy5` is not
needed.

**What `migrate.sh` does not touch** (it only knows `fy`/`fyd`): the preview. The preview is the owner's `fy5` side
install **(owner's setup, not in the repo)**: binary `~/bin/fy5`, home `~/.ferretry5`, user unit `fy5.service`, port 7457. The repository's own `migration/v4-to-v5/preview/preview.sh` differs (it keeps v4 on 7457 and runs the preview on
7458 with no unit), so **read the real values off the machine first** rather than trusting either.

| What         | Today                                      | After the switch                                                                                                                          | Who          |
| ------------ | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| Binary       | `fy5` reaches the preview; `fy` is v4      | `fy` is 5.x; `fy5` removed                                                                                                                | owner        |
| Home         | `~/.ferretry5` (preview), `~/.ferretry` v4 | `~/.ferretry` is v5; v4 in `~/.ferretry-before-<stamp>`                                                                                   | `migrate.sh` |
| Service unit | `fy5.service` and v4's unit                | `fyd.service` / `com.ferretry.fyd` only if the owner installs one; `fy5.service` stopped (its unit file stays until the owner removes it) | owner        |
| Port         | v4 and the preview each hold a port        | the v5 daemon binds one: see the clash below                                                                                              | owner        |

**Order matters (port clash).** The preview daemon and the new `fy`'s daemon can want the same port, and the
`start` phase begins with `fyd --check`, which fails with exit 69 when something else holds the daemon address; `verify`
needs `start` to have passed. So the preview is stopped **before `start`**, by its own verb, never `pkill` (this is the
first of the two ordered exceptions in the rules above):

- Where the owner's `fy5` is a user unit: `systemctl --user disable --now fy5.service`.
- For the repository's own preview (no unit; its `fy5` refuses `daemon stop`): run
  `migration/v4-to-v5/preview/preview.sh stop --target <the preview home read off the machine>` and require it to
  **exit 0**. Always name the target: a bare `stop` defaults to `$HOME/.ferretry-v5` and can exit 0 on an idle default
  home while a preview on a custom target keeps the port. It SIGTERMs only the process holding that home's
  `run/daemon.lock`.

It only stops a process; `~/.ferretry5` is not deleted, and `disable --now` does not remove the `fy5.service` unit
file either.

**Re-point** (the owner or an agent with the owner's yes; grep only the places the owner names, never a credential
file): shell aliases and functions, scripts, cron or systemd timers, home-manager or other dotfile config, and any MCP
server entry that names `fy5`, `~/.ferretry5`, `fy5.service` or port 7457 — each should name `fy` (or drop the
override) and the real port. A pattern to hand the owner:
`rg -n 'fy5|ferretry5|7457' <the folders they keep dotfiles in>`.

**Check.**

1. `fy --version` prints **5.x** (it must not print 4.x; a v4 `fy` earlier on `PATH` talks to the wrong daemon). It
   reports the client only; `fyd --print-config` likewise reports what a daemon started now would use, not what is
   running.
2. `command -v fy5` is empty, or the owner confirms the leftover wrapper is intentional.
3. **Run the next two checks in the environment `preflight` recorded**, and never in the owner's live shell.
   `FY_URL` set in the owner's shell makes `fy` talk to that address, so it can still select the preview or another
   daemon: always run with `env -u FY_URL` (`printenv FY_URL` shows a leftover pin; the owner unsets it where it is set).
   Take `FY_HOME` from the notes file's `H=` line, and read `FY_PORT_STATE` from the notes file, exactly as
   `migrate.sh` pins them for its own calls (`migrate.sh:129-143`). Two branches, and the same one applies to both
   commands below (`fy daemon status` and `fyd --print-config`):
   - `FY_PORT_STATE=set`: `env -u FY_URL FY_HOME=<H> FY_PORT=<the notes file's FY_PORT=> <command>`
   - `FY_PORT_STATE=unset`: `env -u FY_URL -u FY_PORT FY_HOME=<H> <command>`. Without `-u FY_PORT` a stale
     `FY_PORT` in the live shell would be inherited and point at the wrong port.
4. Run `fy daemon status` in that environment (add `--json` for scripts). It answers with **running**, a **5.x
   version** and a `baseUrl`. Compare that `baseUrl` with the home's own **run record**, `<H>/run/daemon.json` (its
   `host` and `port`): they must agree. Run `fyd --print-config` in the same environment to see the port a daemon
   started now would use. If that effective port is `0`, whether it comes from `FY_PORT` or from the home's
   `direct.port` in `config/connections.yaml`, the daemon is **ephemeral**: `--print-config` shows `0` (an OS-assigned
   port is asked for) while the daemon binds a real port and writes it to the run record, which is the one the client
   dials (`packages/cli/src/lib/address.ts:85-95`). Compare `status` with the run record, never with `0`. For any other
   port the record and `--print-config` should show the same number.
5. **The preview is inactive**, checked on its own and for the preview that really ran. Where the owner's `fy5` is a
   user unit: `systemctl --user is-active fy5.service` prints `inactive` (or the unit is gone); `disable --now` leaves
   the unit file, so a unit still being listed is not a failure by itself. A unit check proves nothing about a preview
   that has **no unit** (the repository's own `preview.sh`): there, require `migration/v4-to-v5/preview/preview.sh stop
--target <the preview home read off the machine>` to **exit 0** for the same target as the preview. It exits 0 only
   when no process holds that home's `run/daemon.lock` (nothing held, or the holder let go after SIGTERM) and 1 when the
   lock is still held (`migration/v4-to-v5/preview/stop.ts:53-73`), so a clean exit confirms the lock was released.
6. **Only if the owner installed a supervisor** (`fy daemon install`): `systemctl --user status fyd.service` (or the launchd
   label) shows it running. With none installed there is no unit and this check does not apply; the supervisor line of
   `fy daemon status` says what, if anything, supervises the daemon.

Do not delete `~/.ferretry5` or `<home>-before-<stamp>` for the owner: both stay until the owner removes them.

## 3. The Claude connector address

**Where 5.0 shows it.** `fy connector` (or `fy connector status`) prints "The Claude connector is on." and "MCP URL: …"
only while the connector is on and reachable; the app shows the same in Settings › Claude connector, with a copy
button, and says whether it comes from `config/connector.yaml` or the built-in tunnel. Otherwise the CLI prints "The
Claude connector is off." and the reason, **with no URL** (for example "waiting for this machine's built-in tunnel" until
the tunnel has a hostname, or "starting; ask again in a moment"). The contract is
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

**What the owner does.** After `start`, run `fy connector`.

- **It prints a URL** ("The Claude connector is on."): if it equals the one already in Claude, nothing else. If it
  differs (or the preview's was added): in Claude, Settings › Connectors, remove the stale connector, add the URL
  `fy connector` printed (custom connector), choose Connect, and approve the sign-in in the app (passkey) or with
  `fy connector approve <code>`. A sign-in that was waiting at the moment of the move is not carried; Claude asks
  again.
- **It says the connector is off, and it was off before the move:** leave it off. There is no URL to compare and
  nothing to replace in Claude.
- **It says it is switched on but waiting** (for the built-in tunnel, or still starting): do not compare or replace
  anything yet. Follow what it says (the tunnel is turned on in Settings › Connection), ask again, and continue only
  once `fy connector` prints a real URL.

Never invent or type a URL from memory: copy it from `fy connector`.

**Check.** If the connector was on: `fy connector` shows "The Claude connector is on." with an MCP URL, and in Claude the
connector shows connected; `verify` compares the live grants and the switch with v4's. If it was off, the check is that
it still says off.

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
- **Board and Agenda are off after conversion**: the cards are carried, but stay off until you turn Work on (v4's agenda items are not carried: Asks start empty in 5.0, and they stay in v4's home):
  `fy plugin on agenda` (one command: it sets `work: on` in `config/plugins.yaml`, then restarts the daemon so they start;
  ferrets keep running; a person at the machine only, and held until `fy config confirm plugins.yaml` if the daemon
  asks, then `fy daemon restart`; `--no-restart` only writes). Open questions from ferrets appear under Waiting on you meanwhile.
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
