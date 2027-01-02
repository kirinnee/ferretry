# The account model

Ferretry runs Claude Code and Codex on a **machine** (one daemon). This page is the contract: what the
five things are, where they live, how to reach them, and what is refused. The reasons, the full rules,
the flows and the per-harness mechanisms are in [design/account-model.md](design/account-model.md);
where the two disagree, read that one and fix this one. The code is `packages/plugins/runtimes`, with Logins, Accounts, MCP and Skills beside it.

## The five things

On screen, the Claude, Codex and API-key logins that carry spend budgets are called **AI logins**, so they are not confused with Settings › Accounts (usernames and passwords for sites). Config paths and kinds (`config/logins/*.yaml`) do not change.

| Thing          | Is                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Machine**    | One daemon. Everything below belongs to exactly one machine. It has no permission setting of its own: **Agent permissions** (`skip` by default, which never asks; or `auto`, which asks before anything risky) is `permissionMode` in each harness's own file, `harness-claude-code.yaml` and `harness-codex.yaml`. It owns the **default runtime for new agents** (optional; must be a runtime on this machine; chosen in Settings › Runtimes), **what agents may control** (terminals/browsers/files, each on by default; Ferretry settings, off by default), and knows which tools (Claude Code, Codex) are installed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **Credential** | A login to Claude or Codex, stored once and never copied. Its store is `host` (your own `claude` / `codex` login, shared in place), `ferretry` (signed in through Ferretry) or `environment`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| **Component**  | A piece of setup saved once and referenced: Instructions, MCP servers, Skills, Settings, Hooks or a Model set.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| **Profile**    | An ordered list of layers, each a component or another profile. The newer layer wins. Its scope — Generic, Claude only or Codex only — is derived from its layers; Claude only + Codex only is refused.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| **Runtime**    | One credential plus one profile, under a name you type (`claude-default`), running ONE CLI. Every runtime may start a ferret. A runtime carries no autonomous/interactive property: the launch mode (auto or interactive) is chosen per launch, and only an auto launch gets the fixed layer, applied last (its wrapper applies it only when the pane's `FY_SESSION_MODE` is `auto`, which the daemon sets explicitly on every launch), so a run from a shell or an interactive ferret has the harness's own permissions. A **ready login with no runtime of its own has one derived at read time** (named for the login, or `<login>-<five characters of that login’s own id>` when an owner runtime holds the name, so a name never depends on any other login and a saved name whose login is gone finds no runtime; on Ferretry's default profile, never written to a file); a Claude or Codex runtime made for the same login wins (one of another tool, such as OpenCode, that spends the same key does not take it away), and a login that is not ready, or an environment login (a key or endpoint) whose variables Logins withheld, yields none. A login none of whose CLIs is installed yields none (the login stays and needs the CLI). A key or endpoint login that drives both CLIs runs the first installed one (Claude first). An old runtime file that still says `agent: …` is read and the field dropped. On a login that drives both CLIs it runs the one it names (`harness`), else the one its profile is scoped to, else the login's first. |

**Which runtime a start takes when it names none.** The saved default (`defaultRuntime` in `runtimes.yaml`), on whichever tool.
None saved, or a saved one that is gone: `claude-default` when the machine has it, whatever tool it runs in; else the first
runtime that can start, Claude Code's first. If that one was derived and the person set up another tool of their own on the
same login, and it can start, theirs is taken: a runtime nobody chose never stands before one somebody did. A default that a
file settles is answered without reading any login.

**On screen a runtime is a name.** Settings › Runtimes is one flat list. A row is the name (`label` in the runtime's file, which
the person types; until then its login's name, with a number where two would read alike), a badge with its ONE
harness, its login and model, and the one number that is left. Two runtimes on one login are two rows. **Add runtime** asks login,
harness, model and name; the file name is made for the person and stays the runtime's id. A label is unique on the machine,
whatever its capitals, and never another runtime's id; a start or a move takes it wherever it takes the id, while a restart reads the
id its record holds and nothing else. A derived runtime is an ordinary row: naming it writes it to a file, adding a second Claude or
Codex runtime on its login writes it too (both stay), and removing it writes its login under `withoutRuntime` in `runtimes.yaml`, so
it is not derived again until a runtime is added on that login. Only beside another tool the person set up on that login is it left off
the list, unless it is the default. Which harnesses a login can be used with is
said on the login's own page and in Add runtime, nowhere else. New ferret shows the same names and badges: those that can start
as choices, the rest folded under one line.

**A derived runtime's model never moves by itself.** The first time Ferretry sees a login with a harness it records the
model that login launches with, read through THAT login's own catalog (a provider login uses its provider's default, not
the harness maker's starter), under the login's id and the harness (the plugin's state file `starter-pins.json`). From then on resolution
reads that pin and nothing else: a catalog that names another default only OFFERS it, and "Update now" or an owner edit
is the only thing that changes the pin. A pinned model its login's catalog no longer offers REFUSES the runtime
("<model> is no longer offered for <login>; pick a model or use Update now") and never falls back to the live default.
A missing pin file is the first run (empty) and is accepted; a pin file that exists and cannot be read refuses every
derived runtime ("model pins unreadable: <file>") and is never rewritten. A login's pins are pruned when the login is
removed, so a new login (even one that takes the same id) is pinned to the then-current default. Saving or renaming a
derived runtime into a file writes a real profile and model set holding its pinned model, never a reference to the
generated one.

A credential's status is one of **Ready**, **Refresh due**, **Needs sign-in** or **Checking**. Ferretry
never refreshes a login on a timer and never spends a model turn to learn a status. A Claude login whose short access
token ran out while it still holds its renewal token is **resting**, not due for anything: Claude Code renews it itself on next use,
so no surface asks a person for it (a login with no renewal token, or one the provider refused, still says sign in). History is one pool
per harness, shared by every runtime of that harness.

An `environment` credential is no sign-in at all: a named set of variables put into the CLI at launch,
each a plain value, a `${secret:NAME}` reference or — for a cloud — a reference to a credential this
machine already has (`aws-profile:<name>`, `gcloud-adc`, `azure-cli`). It is usually made from a
**provider preset** (GLM, DeepSeek, Bedrock, OpenRouter…), has a **Test** instead of Check now, and is
copied by Clone as plain values and secret NAMES, and its keys follow in one sealed copy the source confirms with a
passkey ([secrets.md](secrets.md#sign-ins-are-not-copied-api-keys-are)). A provider that serves
both CLIs makes ONE environment login with a `claude:` and a `codex:` half and one secret, so it drives
either. Its scope chip — **Claude only**, **Codex only** or **Claude + Codex** — comes from the CLIs it
drives, and every place that picks a login for one CLI offers only logins with a half for it. A dual login
fits a Claude-only and a Codex-only profile alike: the runtime runs the CLI the profile is scoped to. See
[provider-presets.md](provider-presets.md).

### The address belongs to the login

One runtime goes to one place, and the login says which:

- **A signed-in login** (`store: host` or `ferretry`, or a one-year token) goes to its maker. To send it to a gateway, set
  **Address** on the login's page (`address: https://…` in its file). The sign-in itself is then sent there, so the page says
  so before Save. Written by anyone but the owner, a new, a changed and a removed address waits for the owner, in a new file too. The free read of what is left, a check and a
  renewal go to the maker as before. An address is `https` (plain `http` only on this computer), with no name, password, query or
  `${secret:…}` in it. A login whose variables name an address has none beside them.
- **A login with an address of its own** (a preset, or a base URL among its variables) goes there.
- **A login with only a key** goes where the profile says, or to the maker when it says nothing. A Codex sign-in that holds an API key
  is one of these. When it holds both a key and an account, the one Codex itself would send counts.

What a Codex sign-in holds is looked at again at each start, in a terminal too: sign in with an account in place of the key, and the
address of the profile is not used from the next start on. When Ferretry cannot read the sign-in and it matters, nothing is started, and it says
what to do: put the address on the login, or, if its sign-in file is damaged, sign in to it again. A Codex home named elsewhere by
`CODEX_HOME` is not read, so there only the address on the login helps.

What a profile's Settings say about an address or a key is not used beside the first two. The one exception is a profile that
brings a whole pair beside a signed-in login: then the login is not sent, only what the profile brings is. A pair is an address with
`ANTHROPIC_AUTH_TOKEN` or a filled `apiKeyHelper` for Claude Code, and a chosen provider with a table and a base URL of its own for
Codex, which does not ask for the OpenAI sign-in. `ANTHROPIC_API_KEY` never makes a pair, with nobody signed in as well: Claude Code asks
about that key and has a switch for it, and with the key off it would send the account. The runtime's page, its start in a terminal and one
notice on the agenda say so, with what keeps the gateway working: name the key `ANTHROPIC_AUTH_TOKEN` (it goes out as `authorization`), or let
`apiKeyHelper` print it (it goes out as `x-api-key` too).
The runtime's page and New ferret name what is not used, by name and never by value. The profile's file is never changed, and
a line such a runtime's own settings file still holds from before is taken out of it and named on the page. When Ferretry cannot
prove that it wrote the line, the file goes aside first, as it was: `settings.json.before-<time>` beside it (`config.toml.before-…`
for Codex), readable by its owner only, never replaced; the page and the daemon's log say where, and it is yours to delete. A line
nobody can account for beside a login with only a key stays, and is named there too. Claude Code's `--settings` flag brings a whole
settings document, so beside the first two it is not used at all. A project's own settings are the project's
([secrets.md](secrets.md)). A ferret takes a changed address when it is started again.

A tool a person started in a terminal reads its settings while it runs, so a settings file with an address or a key in it, before or after a
change, is not touched while a window of that runtime is open, whoever changes it. The runtime's page says that the change waits. A start in a
terminal settles it first: with another window still open nothing is started, and the sentence names the program to close. Ferretry
asks the computer which programs run there and remembers none, so a crash leaves nothing behind. Where it cannot tell (a program may
hide this), the file stays as it is; a ferret can be started from Ferretry all the same, because it has a home of its own.

A launch file asks Ferretry when a change waits, and when the home's own settings file holds a word that may name an address
(`_BASE_URL`, `CLAUDE_CODE_USE_` and a few more), an address for traces among them. Such a start in a terminal needs a running Ferretry.

## Where state lives

The configuration is **one human-editable YAML file per building block** under `<FY_HOME>/config/` —
`machine.yaml`, `logins/<id>.yaml`, `components/<kind>/<name>.yaml`, `profiles/<name>.yaml` (its
`contents:` are the layers), `runtimes/<name>.yaml` — and the files are the source of truth: the app,
`fy` and agents are all editors of them. How they are read, checked and edited, and what happens to a
broken one, is [config-files.md](config-files.md).

Under `<FY_HOME>/fleet/`:

| Path                   | Holds                                                                       |
| ---------------------- | --------------------------------------------------------------------------- |
| `assets/components/**` | component bodies                                                            |
| `credentials/<id>/`    | a `ferretry`-store login (never a `host` one, which stays in your own home) |
| `shared/<harness>/`    | the history pool                                                            |
| `ids.json`             | each runtime's opaque id                                                    |
| `manifest.json`        | the runtimes Ferretry published, which launches read                        |

**A restart changes no row and no id.** A search for a tool that has no answer (its plugin has not started yet, is off, or the
search failed) is not "not installed": the runtimes made from a login for that tool stay in the published list, and are published
again when the tool answers. Until then a login's runtime keeps the tool it has, no other login is moved to that tool, and the
runtime's own command in a terminal refuses in a sentence. Only a runtime made by hand whose tool was looked for and is not there
keeps the plain command (`claude`, `codex`), because its owner's terminal may find what the daemon does not. A tool that is really gone, or a login that needs signing in, still takes them out.

A change is a reviewed **proposal**: the person or agent proposes it, reads what it would do, and
applies it. No route, command or log line ever returns a credential value
([secrets.md](secrets.md)).

## Setting a machine up

**Starting a daemon imports nothing.** A machine is _not set up_ (`GET /machine` answers
`setUp: false`) until somebody chooses what to bring in, and then it is one reviewed `setup.import`
change, like every other. There are three ways to choose, and they ask the same questions:

- **The app** opens the first run by itself for a machine that is not set up: right after pairing,
  and whenever Settings → Machines lands on it. One question per screen: install what is missing,
  then "We found Claude Code on _machine_. Use your login and setup?" (**Import** · **Skip**), the
  same for Codex, then the runtime names. A tool that is installed but not signed in offers **Sign
  in now**, which adds the person's own login (`credential.add` with `store: host`), signs it in
  there, and returns to the step; the import then reuses that login. Skipping both ends on "Nothing
  is set up on _machine_ yet", with the way back.
- **`fy daemon setup`** asks the same questions in a terminal, one at a time. With no terminal it
  refuses and names `fy runtime link`.
  After the runtimes are named and applied it asks ONE more block, how the Warden helps: rules only
  (the default, free), + Jev, or + the LLM Warden (an account of this machine, a small model by the catalog's
  `fast` tier, else `balanced`, never `best`, and a daily limit). A Jev key is typed with no echo and goes only
  to the secret store; `warden.yaml` changes through `PATCH /v1/warden/config`, and an edit the daemon holds
  for the owner is said as "Waiting for your OK", never as an error. A machine that already has a
  `warden.yaml` is asked only "Change how the Warden helps?" (default no).
- **`fy runtime link claude|codex`** imports one tool with no questions, for scripts, under
  `--name <runtime>` or the suggested name (`claude-default`).

A `setup.import` may carry `skip`: item ids (`claude-code:mcp:notes`, `codex:skill:review`,
`claude-code:instructions`, `:settings`, `:env`) for what the person chose not to bring in. A skipped item brings no
component, no file and no secret. **Hooks are never imported** (they run commands): the scan counts them and
says where to add one. What stays behind is said before anything is imported, on the page and in the terminal, one line for each
thing really found: hooks (Codex's in `hooks.json` and in `config.toml`), settings that run a command, the person's own commands and
helper agents (Claude Code) and prompts (Codex) with their count, and a permission mode, sandbox or approval that is tighter than the
mode this machine runs ferrets in now, which does not count for a ferret (Settings, Agents decides). Not said there: an MCP server
that is switched off in Codex, and a value that looks like a secret (the import itself reports it). The sentences are
`packages/plugins/runtimes/contract/left-behind.ts`, carried as ordinary scan notes. No file is opened to count it, and a folder too large to count gets no number. The scan also lists Claude's project folders and Codex's `[profiles.*]` (name, model, effort) as hints;
project instructions stay in their projects and nothing inside a project folder is read.

`fy daemon start` at a terminal on a machine that is not set up ends with one line naming the app and
`fy daemon setup`. The top-level `fy setup` is a different verb: it finishes an install (the daemon as a
user service, a wait until it answers, the pairing QR, then `fy onboard`), and it does not set a machine up.

## Reaching it

**Browser:** Settings → **Machines** → a machine → Runtimes, Agents, Sign-ins, Profiles (with its Components section), Browser,
Machine. The link is `#machines/<name>/<tab>`.

**Terminal** (`fy`; the name is derived from `packages/cli/package.json`):

| Verb                                                                                                                                                                       | Does                                                                                                    |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `fy daemon setup` / `fy runtime link claude\|codex [--name <runtime>]`                                                                                                     | the first run and "import again", asked; or one tool, unasked                                           |
| `fy machine` / `fy machine set default-runtime\|agent-control\|auto-resume\|agenda-mode …` / `fy machine install <tool…>\|all`                                             | facts, installing any tool the machine lists (`all` skips opt-in ones such as dsh, which must be named) |
| `fy machine export` / `fy machine clone <file> [--dry-run] [--replace\|--alongside] [--theirs\|--mine\|--remove\|--skip <item...>]` / `fy machine clone --forget <source>` | copy a setup to another machine (a sign-in is never copied: an empty slot)                              |
| `fy runtimes` / `fy runtime add\|show\|set\|rename\|disable\|enable\|rm`                                                                                                   | runtimes                                                                                                |
| `fy login ls` / `fy login add\|check\|signin\|signout\|label\|disable\|enable\|rm`                                                                                         | logins, their status and usage                                                                          |
| `fy profiles` / `fy profile ls\|show\|build\|edit\|rm`                                                                                                                     | profiles, each with its scope                                                                           |
| `fy components [kind]` / `fy component show\|add\|edit\|rm <kind>/<name>`                                                                                                  | components                                                                                              |
| `fy start --agent <runtime>`                                                                                                                                               | launch an agent runtime                                                                                 |
| `fy recommend <task…>`                                                                                                                                                     | which agent suits a piece of work                                                                       |

## Renaming and removing a runtime

**Browser:** each runtime's row and its own page carry **Rename** and **Remove**, both `fleet.configure`
acts ([grants.md](grants.md)): a device that may not make them sees them disabled with the reason.
**Terminal:** `fy runtime rename <name> <new-name>` and `fy runtime rm <name>`, each with `--dry-run`,
`-y` and `--json`.

### Renaming a runtime

A rename is one reviewed `runtime.rename` change. **Nothing restarts**: a running ferret keeps its
process, and its runtime label follows the runtime to the new name. The runtime's opaque id never
changes (R6), so everything keyed by the id stays exactly where it is.

| What                                                                  | On a rename                                                                                                                                                  |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `runtimes/<name>.yaml`                                                | moved to `runtimes/<new-name>.yaml`, with your comments                                                                                                      |
| `ids.json`                                                            | the same id under the new name; the old name is added to its `formerNames`, so `fy start --agent <old>` keeps starting it                                    |
| `machine.yaml` default runtime, `advanced.commands[].runtime`         | re-pointed, in the same apply                                                                                                                                |
| `warden.yaml` Warden logins, `learning.yaml` lesson-miner runtime     | re-pointed, in the same apply (swapping the word loosens nothing, so nothing is held for confirmation)                                                       |
| the wrapper on `PATH` (`<FY_HOME>/fleet/bin/<name>`)                  | renamed: the old wrapper is removed and the new one written by the same apply                                                                                |
| the config directory (`fleet/homes/<id>`), its login and history pool | **kept** — keyed by id                                                                                                                                       |
| every session record on it (`config.agent`, `command[0]`)             | re-pointed at the new name and wrapper once the apply lands, ended sessions included; a record that cannot be rewritten still resolves through `ids.json`    |
| usage and quota rows                                                  | follow it: they are built live from the published names and the re-pointed records                                                                           |
| a running process's `FY_RUNTIME`                                      | **kept** as the old name until it next starts; it is read only for a sentence                                                                                |
| analytics history                                                     | **kept**: past sessions stay recorded under the name they ran as                                                                                             |
| Warden failover strikes, the retired quota-failover pool              | **not renamed**: strikes start over under the new name, the retired quota-failover service is gone and `<FY_HOME>/quota-failover/` is unused, safe to delete |

A new name follows the runtime-name rules and is refused when it is another runtime, a command, or a
name or id another runtime is still known by. Renaming back to a name it had before is allowed.

### Removing a runtime

The dry run says what removing it does **first**: how many ferrets are running on it, by name. They
keep running, but restarting one later needs another runtime. The app offers **Move them to …**,
which restarts each one on the picked runtime with its conversation (resumed on the same CLI,
converted across to the other) before removing; if any cannot be moved, nothing is removed. The
machine's **default runtime for new agents** is refused until another default is picked, and the app
offers that picker inline. Past sessions stay in history.

## Removing a login

**Browser:** every login's row and its own page carry a red **Remove**, a `fleet.configure` act
([grants.md](grants.md)): a device that may not make it sees it disabled with the reason.
**Terminal:** `fy login rm <id>`, refused while a runtime file still uses the login (a runtime derived from it goes with it).

A paired device confirms it with one passkey, bound to that change, before anything is written: a budget may count on
the login. Not asked: the same device taking back, within the hour, a login it had just added under a new name, while nobody
changed the file, no budget names it and no ferret runs on it (a key typed wrong, say). A ferret cannot remove one. A `logins/<id>.yaml` deleted by hand waits for the owner, and the login stays in
effect until then ([config-files.md](config-files.md)).

Both use one `credential.remove` change. **Sign out keeps the login but it needs sign-in again. Remove
deletes it.** They are different acts and the app says so beside the button.

The dry run says what removing it does **first**: which runtimes use the login (`Used by 2 runtimes: a, b`
or `Not used by any runtime`) and how many ferrets are running on them — they keep running. For each
runtime that uses it the app asks for a choice, and the choices go into the **same change**, so one apply
does everything or nothing:

| Choice                          | In the change                   | What the daemon checks                                                                                           |
| ------------------------------- | ------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| **Switch to** another login     | `switchRuntimes: {runtime: id}` | the target exists, is not the login being removed, and drives the runtime's CLI (`runtimeHarness`)               |
| **Remove the runtime too**      | `removeRuntimes: [runtime]`     | the same rules as removing a runtime above: its default runtime is refused unless `defaultRuntime` names another |
| a new default, when one is lost | `defaultRuntime: runtime`       | it is a runtime that stays                                                                                       |

A runtime that uses the login and is in neither list is refused, so nothing is left pointing at a login
that no longer exists. Ferrets running on a runtime that goes can be moved first (the app's **Move them
to …**, as for a runtime removal); if one cannot be moved nothing is removed.

### What removing deletes — and what it does not

| What                                                           | On a removal                                                                                                                                                                               |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `config/logins/<id>.yaml`                                      | **deleted**                                                                                                                                                                                |
| its label and its place in each runtime's config               | **deleted** / re-pointed at the login picked                                                                                                                                               |
| a `ferretry` login’s saved sign-in (`fleet/credentials/<id>/`) | **kept**, unless the app's **Sign it out first** box is ticked: that runs the existing sign-out, which deletes it, and only then removes. A sign-out the tool refuses stops the removal.   |
| a `host` login (your own terminal's sign-in)                   | **never touched**: Ferretry only stops using it                                                                                                                                            |
| an `environment` login's secrets (`${secret:NAME}`)            | **kept** in the secret store. The dry run lists the names that nothing else uses now; deleting a secret is a `secrets` act of its own ([secrets.md](secrets.md)), never a side effect here |
| past sessions and analytics                                    | **kept**                                                                                                                                                                                   |

No credential value is read, shown, copied or logged by any of this: the change names logins and secrets
by id, the preview carries names only (`orphanedSecrets`), and the secret store keeps its _use, never
read_ contract.

## Routes

All under `/v1/fleet`. Reads need `fleet.use`; every write is `fleet.configure`, and a caller that is
not on the host also needs a passkey step-up ([grants.md](grants.md)); nothing is typed.

| Route                                                                                | Does                                                                    |
| ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| `GET /machine`                                                                       | settings, tools, setup state, and the caller's authority to apply       |
| `POST /machine/tools/install`                                                        | install a named tool (the command is shown first)                       |
| `GET /setup/scan`                                                                    | what a first run would import (key names only, never a value)           |
| `GET /credentials`, `POST /credentials/:credentialId/check`                          | logins with status and usage; Check now                                 |
| `POST /credentials/:credentialId/test`, `GET /presets`                               | an environment login's Test; the provider presets (provider-presets.md) |
| `POST /login`, `GET\|POST\|DELETE /login/:flowId`                                    | sign a credential in, through the harness's own flow                    |
| `GET /components`, `GET /profiles`, `POST /profiles/preview`, `GET /runtimes`        | read the catalogue; preview a profile's stack before saving             |
| `GET /export`                                                                        | the clone bundle: no login, no history                                  |
| `POST /proposals`, `GET /proposals/:proposalId`, `POST /proposals/:proposalId/apply` | stage, read and apply any change                                        |

## The single file is retired

A `fleet/config.yaml` — any version — is **ignored**: this Ferretry never reads it, never converts it and
never deletes it, and a machine that still has one boots and runs as if it were not there. Each login,
component, profile and runtime is its own file under config/ in the state home. (Version 4 refused a stray
single file by sentence; 5.0 does not, by owner decision — no compatibility code for a file nobody edits.
Parity row F-0423 is removed by design.)

The state home's layout version is 2. A version-1 home is upgraded in place — only its marker changes —
so paired devices, sessions and secrets survive, and an older Ferretry refuses the upgraded home rather
than acting on a configuration nobody edits.

A `config/daemon.json` that still has an `accountModel` key, or the retired `fleet.prepareDefaults`
key (which every earlier boot wrote itself), still boots; the key is ignored and the boot says so
once. Delete it.
