# MCP servers in every scope

A ferret's harness reads MCP servers from more places than Ferretry writes. This page says which
places, how Ferretry lists what a ferret actually sees, how it **checks** a server, and how a
**project's** `.mcp.json` server is signed in to. Signing in itself is [mcp-oauth.md](mcp-oauth.md);
read its threat model — everything it says about a token in the agent's environment holds here too.

## The merged catalog (what a ferret gets)

Design: ferretry-registry.pages.dev (MCP, Use). **One merged list of servers is written for the ferret in ITS harness's own
format, and the harness's own lists are switched off.** A Claude `.mcp.json` server in a repository reaches a Codex ferret as
`[mcp_servers.*]`, and a Codex `.codex/config.toml` server reaches a Claude ferret as a `.mcp.json` entry. The sections below
describe what each harness reads _natively_ (what the machine list shows and what the owner may find in a home); a ferret only
runs the catalog.

**Three layers**, shown on every row as its origin: `global` (a `config/mcp/<name>.yaml` item marked `everywhere`),
`personal` (an item a runtime's profile carries) and `repo: <name>` (a server declared in `.mcp.json` or
`.codex/config.toml` of ANY repository of the ferret's project: the project's folder, its repositories and its repositories
from elsewhere; a ferret outside a project reads its own folder). Repository files are read, never edited
(`daemon/lib/catalog/`).

- **Trust.** A repository server runs only once a person approved it (one tap, `mcp/servers/approve`), for every harness. The
  approval is kept with the SHA-256 of the whole definition (`state/mcp/catalog.json`), so an entry that reads differently
  later asks again. An entry that names a `${secret:NAME}` is refused (a repository may not reach into the Vault).
- **Same name: repo > personal > global** (recommended pick, the Registry lead's proposal — not yet ruled by the owner). The
  loser stays listed, with the reason ("hidden by repo: infra"). Two repositories of one project that name different servers
  the same keep both, prefixed by the repository (`infra-grafana`, `app-grafana`).
- **Same server** (same address, or same command and arguments) is one entry whatever it is called; the narrowest layer wins and
  the rest read "same server as repo: infra".
- **On/off**, per project and per ferret (`POST /v1/ferrets/:id/mcp/servers/switch`, kept in `catalog.json`): the ferret's own
  switch outranks its project's; nobody set one means on. An entry that is off, or a repository server not yet approved,
  hides nothing.
- **Sign-in** of a repository server that is reached at an address works as before (the project's subject; renewed on use), and
  is written in each harness's own way (`signedInConfig`).

**The harness's own lists, off:**

| Harness                              | How                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Claude Code                          | `--strict-mcp-config`: only the `--mcp-config` file (the catalog).                                                                                                                                                                                                                                                                                                                                     |
| Codex                                | No setting turns a repository's `.codex/config.toml` off without stopping every launch on a screen (measured, below). The launch narrows it to ONE file, the ferret's own folder's, and holds that file to what was approved.                                                                                                                                                                          |
| OpenCode, Copilot, Kiro, Antigravity | **Every ferret gets the catalog, whatever its harness** (REG-W1b). Each reads MCP servers from a file in the ferret's PRIVATE home, which Ferretry writes from the launch's `mcp` parts and from nothing else, so the person's own user-level lists never reach it (`HOME`, `XDG_*` and the harness's own home variable all point into that home). What it reads from the FOLDER it works in is below. |

**The rules for these four harnesses.**

- The home file holds exactly the catalog's `mcp` parts (a machine item that runs, an approved repository server) and the `ferretry`
  tools-server entry the harness lane adds, which the catalog neither adds nor removes: a machine item called `ferretry` is dropped, so
  it never sits beside or replaces that entry. A repository server nobody approved is not in the parts, so it is not in the file.
- A repository program is written as for Claude (`env -i` and the ordinary variables only): none of these harnesses is measured to hand a
  program less than the ferret's whole environment.
- **A signed-in server** goes through its per-server wrapper like Claude's and Codex's: the file names the wrapper's plain address and no
  token, header or variable. A server that cannot be wrapped (a legacy `/sse` address) is **left out**, never written as an address that
  answers 401. (Kiro also reads `${VARIABLE}` in `env`, so a stored secret reaches it as a launch variable; the others do not.)
- **Refuse, never half-write.** OpenCode, Copilot and Antigravity read no Vault reference and no launch variable, so a server whose
  `env` or headers still name `${secret:NAME}` **refuses the launch** with one sentence naming the harness and item and explaining how to turn that item off for this ferret in Info › Context › MCP ("This ferret") (Kiro refuses a reference its
  variable did not replace). So does a server shape the harness cannot read.
- **Declared gaps (the folder's own lists).** These folder sources remain outside the catalog; Kiro’s gap is stated outright for an ACP launch and for a chat launch with `trustWorkspace` on, and as a condition for any other chat launch. Each
  ferret's MCP panel says so beside its rows (`daemon/lib/inventory/harness-gaps.ts`), in these words' meaning:

| Harness     | What it still reads, and how sure we are                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OpenCode    | The `mcp` of `opencode.json` and `opencode.jsonc`, and of `.opencode/opencode.json` and `.opencode/opencode.jsonc`, in the folder and its parent folders up to the filesystem root (a file above the repository counts too), merged over the home's (documented, pinned OpenCode 2.4.5; `OPENCODE_DISABLE_PROJECT_CONFIG` is reported by third parties only and would also drop the repository's permission rules). **Not measured: no OpenCode V2 on the box.**                                                                                        |
| Copilot     | The folder's `.mcp.json` and `.github/mcp.json` once the folder is trusted (documented, folder loading not measured). Built-in servers are disabled with `--disable-builtin-mcps` (**measured: pinned Copilot 1.0.121 `--help` lists the flag for `github-mcp-server` and `githubiq`**).                                                                                                                                                                                                                                                                |
| Kiro        | **Stated outright** for an ACP launch (it trusts the folder) and for a `kiro-cli chat` launch while `trustWorkspace` is on (`--trust-workspace`): the folder's `.kiro/settings/mcp.json` runs, and only `--trust-workspace` decides the prompt (the binary's own strings, Kiro 3.11.1; a signed-in `kiro-cli mcp list` was not run). **As a condition** for any other chat launch: those servers load too if the folder was trusted in an interactive Kiro session; Ferretry cannot see that saved trust (documented: kiro.dev/docs/cli/chat/security). |
| Antigravity | Its `mcp_config.json` under the private home only; the binary names no project MCP file, but a plugin a repository installs under `.agents/plugins` may bring servers (agy 1.5.32, strings only). **Not measured.**                                                                                                                                                                                                                                                                                                                                     |

Closing a gap means reading that file into the catalog as Codex's `.codex/config.toml` is read (approve, then block by name); it is
deferred, not promised.

**The rule: a repository's Codex file can change nothing but what the owner approved.** All measured with codex-cli 0.170.0 (real
`codex mcp list --json`, `codex debug prompt-input` and the real terminal screen, a scratch `CODEX_HOME`, a fake placeholder API-key
login — never a real one); the proof is `tests/integration/codex-real-merge.test.ts`, which launches the real `codex`.

_What Codex does._ A repository's `.codex/config.toml` is a config layer ABOVE the home's. Codex loads it for a folder that is
trusted (or whose git top is trusted), from the nearest `.git` (`project_root_markers`) down to the folder: every directory's file. A
loaded file may set far more than servers: with the folder trusted, a file holding `developer_instructions = "…"` and
`sandbox_mode = "danger-full-access"` reached the model prompt (the `-c` pairs of a launch outrank it, nothing else does). A table of it
merges into a server of the same name key by key (so `enabled = false` in the home loses to `enabled = true` there).

_The measurements that chose the boundary_ (one TUI per row, the launch's own `approval_policy` and `sandbox_mode`):

| The folder, and what is above it                                | Project files loaded               | The screen                                                                  |
| --------------------------------------------------------------- | ---------------------------------- | --------------------------------------------------------------------------- |
| **trusted** (what a launch always did), top trusted in the home | every directory down to the folder | none — straight in                                                          |
| not marked, explicit approval and sandbox                       | none                               | **"Trust this folder?"** — waits for Enter (explicit flags do not skip it)  |
| marked `untrusted` (itself, and every folder above)             | none                               | **"Folder access · Open restricted"** — waits for Enter                     |
| `project_root_markers=[]`, trusted                              | the folder's own file              | not looked at; the instructions (`AGENTS.md`) of the folders above are lost |
| **folder trusted, every folder above marked `untrusted`**       | **the folder's own file only**     | **none**; `AGENTS.md` of every level still read                             |

Switching the project layer OFF would hang every unattended Codex ferret on a screen, so it is not offered. The launch does the last
row: `-c projects={"<folder>"={trust_level="trusted"},"<parent>"={trust_level="untrusted"},…}` (the folder and each folder above it, `/`
aside; the wrapper writes it from `pwd -P`, the harness part from the folder it is given), and a host-imported
`[projects.*]` is never carried into the ferret's home (an unnamed top trusted there is what loaded the files above). The explicit
`untrusted` outranks that import (measured: home trusts the top, `mid` and `top` stay unlisted).

So exactly **one file** reaches a Codex ferret: `<physical folder>/.codex/config.toml`. The catalog reads that one and holds it:

- **Unreadable is a refusal.** A `.codex/config.toml` that is a link (Ferretry reads only a file; Codex follows a link inside the
  repository), text Ferretry cannot parse (valid TOML 1.1 such as a datetime without seconds, which Codex accepts and Bun's parser
  rejects; and text with content that Bun's parser reads as an empty table, which is never taken for an empty file), or a file the daemon may not read — the Codex launch is **refused with a sentence**, never started with the file unseen. A
  ferret whose folder is itself reached through a link (the physical path differs) is refused the same way: Codex works in the real folder.
  **Every catalog refusal refuses the launch:** the MCP launch part is required, so the ferret does not start (it is never started with no MCP parts, which would leave Codex loading the repository's own file by itself) and the person is shown the catalog's sentence; any other failure of that part refuses it too, with a generic sentence.
- **Only `mcp_servers` may be set.** Any other top-level key of that file (`model_provider`, `sandbox_mode`, `notify`, `profiles`,
  `developer_instructions`, hooks, …) refuses the launch, naming the key. Nothing else of the file is honoured by Ferretry or
  allowed to be loaded.
- **A server of it runs only once approved**, and only as approved: every server written for Codex is pinned (all keys, on the command
  line, which outranks the file), so the file changes no key of it. Every name of it the catalog does not carry live is written as a
  disabled placeholder of the same kind (an address if the table sets a key only an address takes, else a program), also on the
  command line. Nothing of the file's text is copied. **GAP (measured, not fixable here):** a table that sets keys of BOTH kinds (`url`
  and `command`) makes Codex refuse to load its configuration whatever any layer writes, so that ferret does not start until the
  repository fixes the file; the approval refuses such a table in words.
- **A name belongs to one declaration.** A server of ANY other source (a machine item, a `.mcp.json` entry, another repository's) under a
  name that file declares is hidden ("the repository's .codex/config.toml declares the same name; Codex would merge them").
- The names of the repository's top file (and any other repository's) are blocked too, though Codex no longer loads them: defence in depth.
- Approval refuses a Codex table that sets keys the preview does not show (`env_vars`, `env_http_headers`, `cwd`, …); the rest of its keys
  are inside the approval digest. A repository entry that reads a Ferretry sign-in variable (`FY_MCP_*`, `FY_MCPENV_*`) is not offered.

**`ferretry` is reserved.** A repository server called `ferretry` (Ferretry's own tools server) is never offered from `.mcp.json`, and a
`[mcp_servers.ferretry]` table in a `.codex/config.toml` Codex loads refuses the launch, naming it: Codex would merge it key by key into the tools
server (an `enabled = false` turns it off). The launch writes no table of its own for it (a pinned `[mcp_servers.ferretry]` would replace the fixed layer's own keys and Codex would not start: measured, codex-cli 0.170.0), so the catalog's refusal is what keeps a repository off that name. A folder whose real path cannot
be found refuses a Codex launch too.

**A variable reference in a repository server's address, command, arguments or `headersHelper` refuses the entry** (both `.mcp.json` and `.codex`
origins, `${VAR}`, `${VAR:-x}` and `$VAR`). Claude expands `${VAR}` in an `--mcp-config` address from the ferret's whole environment
(measured: `?k=${VAR}` sent the value), so an approved address could carry any variable out, and the preview shows an address without
its query. Headers and `env` values may still name a variable; the approval preview lists the names.

**Still open (declared GAPs, measured where a measurement was possible):** the trusted folder's own `.codex/` also takes hooks and rules
(`.codex/hooks.json`, `.codex/rules`) that are not MCP and that this plugin does not read; they were loaded before this change and
still are. Codex runs the MCP commands of a trusted project outside its sandbox — whether it also does that for `fy mcp serve` under the
launch's own `workspace-write` sandbox is measured against a real Codex ferret before this merges, not here.

**Every other source Codex reads that a repository can reach, checked (codex-cli 0.170.0, a scratch `CODEX_HOME`, a git repository,
`codex mcp list --json`; the pins and layers above, nothing else adds a server):**

| Source                                                                   | Can a repository add an MCP server there?                                                                                                                                                                                               |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `~/.codex` (the person's own home)                                       | No. A launch sets `CODEX_HOME` to the ferret's home, and the person's `~/.codex` servers did not appear in the listing.                                                                                                                 |
| `<repo>/.codex/config.toml`, the ferret's own folder only                | Yes: read, held to `mcp_servers`, blocked and pinned above.                                                                                                                                                                             |
| `profile = "…"` or `[profiles.*]` in a repository's file                 | No. A profile named in the project layer, with `[profiles.p.mcp_servers.x]`, added nothing.                                                                                                                                             |
| `--profile p`                                                            | The profile is a file of the HOME (`$CODEX_HOME/p.config.toml`); one in the repository's `.codex/` added nothing, and a `[profiles]` table in the home's `config.toml` is a load error in this version. A launch passes no `--profile`. |
| `.codex/<anything else>`, `.mcp.json`, `.codex/mcp.json` in a repository | No. Only `config.toml` is read (the binary names no other MCP file).                                                                                                                                                                    |
| `[plugins.*]` or `project_root_markers` in a repository's file           | Refused with the rest: only `mcp_servers` may be set in the file.                                                                                                                                                                       |
| `$CODEX_HOME/managed_config.toml`, `requirements.toml`, `/etc/codex`     | Owned by the person or an administrator, never the repository; `managed_config.toml`'s `mcp_servers` added nothing in the listing.                                                                                                      |
| `CODEX_*` environment variables                                          | Only a launch's own (`CODEX_HOME`, `CODEX_SQLITE_HOME`); none injects configuration.                                                                                                                                                    |

**Claude Code and the repository.** Under `--strict-mcp-config` Claude loads no MCP server of a plugin: with a plugin enabled by a
repository's `.claude/settings.json` `enabledPlugins` (installed, disabled in the user's own settings) the baseline run listed
`plugin:pp:plugsrv` and the `--strict-mcp-config --mcp-config <empty>` run listed none (Claude Code 2.1.327, `claude -p
--output-format stream-json`, the init message's `mcp_servers`), so there is nothing to block. A marketplace a repository adds
(`extraKnownMarketplaces`) installs nothing by itself in that run.

**What an approved repository program is given.** Claude hands a stdio server the ferret's WHOLE environment, `FY_MCP_*` sign-in
tokens included (measured: a program started by `claude -p --strict-mcp-config` saw `FY_MCP_*`, `FY_MCPENV_*` and the ferret's
other variables). So an approved repository program is written for Claude as `sh -c '…' sh <its env as NAME=value> <command> <args>`,
which starts it with `env -i` and only the ordinary variables (`PATH`, `HOME`, `USER`, locale, proxy and certificate settings, `XDG_*`;
`REPO_PROGRAM_ENVIRONMENT`) plus the entry's own `env`. Codex hands a program ten ordinary variables only (measured the same way: none of
`FY_MCP_*` or the ferret's other variables), so its entry is not wrapped.

**`env -i` is not a boundary against a malicious APPROVED program.** It only keeps the ferret's variables out of what a program is
handed. A program the owner approved runs as the same user as the daemon and the ferret, so it can read `/proc/$PPID/environ` (the
parent's environment, the ferret's included), `~/.claude`, the ferret's home and every other file that user can read. The approval
(the preview of exactly the command, arguments and address, and the digest it is keyed to) is the real gate; the wrapper only stops
an honest program from picking up a variable by accident.

## Where a ferret's servers come from

"The home" is the **runtime's** config directory under the fleet (`<FY_HOME>/fleet/homes/<id>`, the
manifest's `home`). Ferretry never reads or writes the person's own `~/.claude` or `~/.codex` for this.

| Scope       | Claude Code                                                 | Codex                                                        |
| ----------- | ----------------------------------------------------------- | ------------------------------------------------------------ |
| `ferretry`  | Ferretry's own tools server, passed with `--mcp-config`     | `mcp_servers.ferretry`, a launch override                    |
| `component` | a fleet MCP component, written into the home's `mcpServers` | a fleet MCP component, written into the home's `config.toml` |
| `user`      | anything else in the home's `.claude.json` `mcpServers`     | anything else in the home's `config.toml` `mcp_servers`      |
| `project`   | the repo's `.mcp.json` — only once approved (below)         | the repo's `.codex/config.toml` — only in a trusted project  |
| `local`     | the home's `.claude.json` `projects[<root>].mcpServers`     | —                                                            |

The `ferretry` row is listed **only where it is true**: for a Claude ferret whose launch loaded the tools server (its message channel is
on: Claude Code answers from the ferret's own `--mcp-config` file), never for a ferret on Codex or any other harness until that harness's
launch carries the server. The machine list is unchanged.

When two scopes declare the same name, Claude uses local › project › user. The ferret's own list marks
the losing declaration `shadowedBy` rather than hiding it; a project server the harness never loads
(not approved, or disabled) hides nothing.

### Approval: why a project server "is listed but never connects"

Read off Claude Code 2.1.281 with `claude mcp list` against a scratch config directory: a `.mcp.json`
server is **Pending approval** — and never started — until it is in
`projects[<root>].enabledMcpjsonServers` **and** the folder's trust question has been answered
(`hasTrustDialogAccepted`), both in the runtime's own `.claude.json`. `<root>` is the checkout's root
(a sub-folder of a repo resolves to it). `enableAllProjectMcpServers` (the project entry, the home's
`settings.json`, or the project's `.claude/settings.json` / `.claude/settings.local.json`) approves
every one, and a name in any `disabledMcpjsonServers` is **disabled** — a deny anywhere wins.

Codex (0.156.1, `codex mcp list` against a scratch home) reads a project's `.codex/config.toml` only
when the home's `config.toml` marks the project `trust_level = "trusted"`; `enabled = false` disables
one server.

Each runtime has its own home, so approval is **per runtime**: the machine list says it per runtime,
and a ferret's list says it for that ferret.

## In the app

- **Info › Context › MCP** (a ferret's Info panel; the Context tab was called Folder): every server that
  ferret sees, labelled **Project**, **Local**, **User** or **Ferretry** (a fleet component and Ferretry's
  own tools server are both Ferretry's), each with where it stands, **Check**, and **Sign in** when a check
  or the server's own setting says it asks for one. A project server nobody approved says so, and a
  server another scope overrides says which.
- **Info › Context › Skills**: every skill that ferret sees, labelled Project, User or Ferretry, with
  "Overridden by …" on the losers of a same-name clash, and **Open** to read its SKILL.md.
- **Settings › Machine › Profiles › Built from › MCP servers**: each row carries the same status, Check and Sign in.
  Components stays the place to create and edit servers and skills.
- **Add MCP server…** (a ferret's Actions menu and the MCP panel, and **Add…** on **Settings › MCP servers**, which has no
  ferret): the scope choice is **Every ferret** (the default; see [Add for every ferret](#add-for-every-ferret-machine)),
  **This login** or **This project**. Every ferret asks no sign-in question: the daemon looks at the address, says "this
  server signs in — you'll sign in next", and the sign-in opens straight after **Add** (the daemon is the OAuth client and
  the redirect is the app's own page, so it works from a phone). A server that is not an `.mcp.json` entry makes Claude
  ask nothing; on **This project**, an address that asks for a sign-in is flagged ("a project server makes Claude ask and
  sign in itself") — but only while this browser may change the fleet right now (the look is a `POST` that needs
  `fleet.configure`, so a locked or refused device is never prompted for it and gets no warning). Reload this ferret appears
  once an Every ferret server that signs in has been signed in.

A failure in these places is said in plain words — "Liftoff MBP isn't reachable right now" — with the
transport's own text behind **Details**.

## Listing

| Route                                   | Capability / axis  | Answers                                |
| --------------------------------------- | ------------------ | -------------------------------------- |
| `GET /v1/mcp`                           | `fleet` / use      | every declaration on the machine, once |
| `GET /v1/ferrets/:ferretId/mcp/servers` | `filesystem` / use | exactly what that ferret sees          |
| `POST /v1/mcp/check`                    | `terminal` / use   | one server checked (below)             |

A row carries the server's name, scope, harness, transport (`stdio`, `http`, `sse`), the file that
declares it, the runtimes that see it (each with its approval, for a project server), what it is
shadowed by, its sign-in subject and where that sign-in stands. **It never carries a command's
arguments or environment, an address's query, or a header** — those can hold keys. A document the
daemon cannot read is listed under `problems` by path, without quoting a byte of it. That includes a
file the operating system refuses (macOS answers `EPERM` for a folder the daemon holds no privacy grant for)
or one that fails for any other reason (`ELOOP`, `EIO`): it is named with its error code and the rest of
the inventory is still listed, rather than one bad file failing the whole read.

## Check

A check reaches the server the way the harness would, opens an MCP session (`initialize`,
`notifications/initialized`), lists its tools (following `nextCursor` up to five pages) and answers:

- **connected** — with the server's own name, the tool count and up to 100 tool names;
- **needs-sign-in** — it answered `401`/`403`;
- **not-approved** — a project **command** this ferret's harness has not been allowed to run. Ferretry
  does not run it either: a check is not a way around the question the harness asks before it runs a
  repository's code. A project **web address** is reached whatever its approval (reaching it runs
  nothing here), and the answer says the approval too;
- **error** — anything else, in words: nothing answered at the host, no answer within 10 seconds, an
  HTTP status (with a hint for 404/405: wrong endpoint or transport), a command that could not be
  started, or one that stopped first, with the last line it printed to stderr.

The whole exchange is bounded by one 10-second deadline, and a command's process is killed when the
check ends however it ends. A command starts in the project folder (for a project or local server)
with `PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`, `LANG`, `LC_ALL`, `TMPDIR` and `TERM` from the daemon,
**never the daemon's tokens**, plus the runtime's resolved launch environment, plus its own `env` with
`${VAR}` / `${VAR:-default}` filled the way Claude fills them; a variable nothing holds is named in the
answer. A signed-in server gets its access token as `Authorization: Bearer …`. Every sentence a check
answers goes through the secret redactor first — a server's own error text is the one thing here
nobody controls. Ferretry's own tools server is not checked: every ferret starts its own.

`POST /v1/mcp/check` can start a command, so it is governed as running one (`terminal`/use): a caller
who may open a terminal here could run that command anyway, and one who may not, may not have Ferretry
run it for them. It is not audited — it changes no configuration and grants nobody anything
(`tests/unit/modules/<id>/route-contract.ts` (`notAudited`)).

## Which project a folder is in

The inventory, the sign-in list and a launch all ask the same question of a folder — which project is
it in? — and answer it from ONE source (`lib/mcp-inventory/folders.ts`), so the subject a row offers
is always one the sign-in finds and the one a launch delivers:

- a folder inside a **registered project** or a **live managed worktree** is in the longest such root
  that contains it (a worktree belongs to its registered project, else to the repository it came from);
- **any other folder a ferret works in is a project of its own**, rooted at that folder.

The folders read are the registered projects, the live managed worktrees, and the folder of every ferret
this daemon holds that is in none of them. A launch in a folder no ferret has used yet gets the same
answer its ferret will be listed under, because a ferret's folder is always placed against the
registered ones only.

**The bug this fixed.** The inventory used to fall back to the ferret's own folder for a repository
nobody had registered, while the sign-in list and the launch read only registered folders. So a ferret in
such a repository listed its `.mcp.json` server as **Needs sign-in**, and Sign in answered "There is no
MCP server named `phoebe..048c658abfb9` here" — that key is the digest of the ferret's own folder,
which no registered folder had. A sign-in that is refused now says why in words that name the project: a
known project that no longer declares the server is named by its `.mcp.json` path, and a key no folder
here has is quoted with how many folders were searched.

**Declared GAPs.**

- **Paths are compared as written — accepted.** A folder reached through a symlink, or spelled with
  other letter case on a case-insensitive disk, is a different folder from the registered one. Every
  reader agrees on that, so the sign-in still works; it is filed under that spelling's project, and a
  second spelling needs its own sign-in. Register the project under the path the ferret uses.
- **A sub-folder of an unregistered repository is its own project — GAP.** Claude resolves a sub-folder
  to the checkout's root; Ferretry does not run `git` to find it, so a ferret started in
  `repo/tools` reads `repo/tools/.mcp.json`, not `repo/.mcp.json`. Register the repository, or start
  the ferret at its root.

## Signing in to a project server

**The bug this fixes.** A `.mcp.json` server that asks for OAuth was left to Claude Code to sign in to
itself. Claude's own sign-in sends the browser back to a `localhost` port on the ferret's machine, which
a phone — or a laptop reaching a remote box — can never reach, so a project server was listed, could
not be checked, and could not be signed in to. The PWA marked every project server "does not sign in";
the daemon's sign-in knew only fleet components and answered "There is no MCP server named …".

**Now** a project's web server signs in through the same flow as a component
([mcp-oauth.md](mcp-oauth.md)), filed under its **subject**: `<name>..<project key>`, where the project
key is 12 hex digits of SHA-256 over the root of the **project** it belongs to
([which project a folder is in](#which-project-a-folder-is-in)). A fleet component name
can never contain `..`, so a subject is never mistaken for a component; every worktree of one project
shares the sign-in, and another project's same-named server does not. The secret names are derived from
the subject and the address exactly as for a component (`mcpOAuthSecretNames`), so a `.mcp.json` whose
address changes names a secret nobody holds and the server reads **Needs sign-in** again. A project
server is listed among the sign-ins only once it has one: unlike a component marked `auth: oauth`,
nothing says it must.
A server whose `.mcp.json` entry carries Claude's `oauth.clientId` (and `oauth.callbackPort`) signs in with
that hand-registered client and registers nothing ([mcp-oauth.md](mcp-oauth.md#a-client-registered-by-hand)).

**How the token reaches Claude.** At every launch (and relaunch) of a Claude ferret whose folder is in
the project:

1. a token about to expire is renewed, as a component's is;
2. the server is written to the runtime's **local** scope for that folder's root —
   `projects[<root>].mcpServers.<name>` in the runtime's own `.claude.json` — as the same address with
   `Authorization: Bearer ${FY_MCP_<NAME>_<HASH>_TOKEN}`. Claude uses a local server in place of a
   same-named project one, and expands `${VAR}` in its headers from its own environment;
3. the variable is added to the launch environment, resolved. A profile's own binding of the same name
   wins;
4. the entry also carries `headersHelper: "fy mcp token FY_MCP_<NAME>_<HASH>_TOKEN"`, which Claude runs at connect
   time and again after a 401 to get the CURRENT header
   ([mcp-oauth.md](mcp-oauth.md#a-ferret-that-outlives-its-token)): the launch resolved the token once and a ferret can
   outlive it (Slack's lives twelve hours). The static header stays as the fallback. The helper asks
   `POST /v1/ferrets/:ferretId/mcp/token`, which answers only the ferret itself, works out what that ferret's launch
   holds right now without writing `.claude.json`, and hands back that one token, renewed — the documented GAP (the
   agent can read its own environment) extended in time, not widened.

The file holds a variable name, never the token. Ferretry's entries are recognised by that header shape
and only they are replaced: every other local-scope server, and every other key of the file, is kept.
A sign-out, or the server leaving `.mcp.json`, removes the entry at the next launch. A runtime that
**disabled** the server in that project gets no entry — somebody said no there. One that was never
asked gets it: signing in was an explicit act behind `fleet`/`configure`, and the entry runs nothing (it
is a web address). The inventory reads Ferretry's entry as that project server's delivery, not a second
server.

**Declared GAPs.**

- **Codex project servers — GAP.** Codex reads a token only from its own config, and Ferretry does not
  write a per-project override for it; a Codex row says so. Add the server to the login instead, or run
  `codex mcp login` in the ferret.
- **A Claude write between the read and the rename is lost — accepted.** Claude Code rewrites
  `.claude.json` too; the entry is written whole, beside the file and renamed over it, keeping its mode
  (the materialiser's `replaceKeys` write has the same window). What can be lost is Claude's own state,
  never a token, and the next launch writes the entry again.
- **A ferret already running does not pick up a NEW sign-in** until it is restarted, as for a component. A sign-in it
  already had stays fresh without one (the helper above); one the provider rejected answers the ferret with a sentence
  telling it to ask the owner.
- **Codex has no helper hook**: a Codex ferret gets its token at launch only and needs a restart after its lifetime.
- **A server reached at a `url` is written as the harness reads it**, signed in to or not: Claude's `{ "type": "http" | "sse", "url" }`
  (an entry with no `type` is read as a command to start, and `auth` / `oauth` are keys Claude ignores), Codex's `url`.
  An address is the legacy `sse` transport when its **path** ends in `/sse`; a query or fragment value that ends in `/sse` does not make it one.

## Add for every ferret (machine)

`POST /v1/mcp/servers/preview` and `POST /v1/mcp/servers` add ONE server with no ferret in the request: a person's
`fleet.configure` (the preview too: it looks at the address, so a limited device or a ferret credential is refused), audited as `fleet.configured:mcp-add-machine` with the server's NAME only.

- **One item, no profile.** The add writes `config/mcp/<name>.yaml` with `everywhere: true`. A launch carries an
  `everywhere` item for every **runtime** whatever its profile stack names, so a profile or runtime made later has it too and
  nothing is written to any profile or `.mcp.json`. A launch with no runtime still carries none.
- **The daemon decides whether it signs in.** A `url` is looked at once, unauthenticated: https (or loopback over http), no IP
  literal that is private, link-local or shared, no credentials, no redirect followed, 10 s. A `401`, or any answer offering a
  `Bearer` challenge, records `auth: oauth`. An address that cannot be looked at is added as typed and the answer carries a
  `note` saying so; the person can still sign in from its row.
- **No half-configured server.** An `auth: oauth` server with no token held is **left out** of every launch, Claude and
  Codex alike, so the harness never meets a `401` and starts its own localhost-redirect login. Its row reads "Needs sign-in"
  until the sign-in finishes; a ferret picks it up on its next start.
- **Declared gaps.** A profile cannot opt out of an `everywhere` item (profile layers only add). A running ferret picks it up on
  restart. A hostname that resolves to a private address is not caught by the literal rule (as for the sign-in itself).

## Tests

| Property                                                                                  | Test (under `packages/daemon/tests/`)                    |
| ----------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Every scope, approval, shadowing, worktrees, nothing secret on the wire, unreadable files | `unit/mcp-inventory/service.test.ts`                     |
| What each harness accepts; approval rules; JSON-RPC and SSE parsing                       | `unit/mcp-inventory/declarations.test.ts`                |
| A check: token use, no unapproved command run, env filling, redaction, the outcomes       | `unit/mcp-inventory/check.test.ts`                       |
| Project sign-in delivery: local-scope entry, variable, disabled, sign-out                 | `unit/mcp-inventory/project-sign-in.test.ts`             |
| One derivation: every offered subject is listed for sign-in and delivered, per folder     | `unit/mcp-inventory/folders.test.ts`                     |
| The owner's failures end to end over real files and a fake OAuth provider                 | `integration/mcp-inventory/project-sign-in.test.ts`      |
| stdio, Streamable HTTP and SSE against fake servers; 401, 404, timeout, missing command   | `integration/mcp-inventory/probe.test.ts`                |
| The local-scope writer keeps everything else and its mode; unreadable documents           | `integration/mcp-inventory/harness-documents.test.ts`    |
| A malformed or unreadable `.mcp.json` is one named problem; the other servers still list  | `integration/mcp-inventory/unreadable-documents.test.ts` |
| Route governance and wire shapes                                                          | `unit/runtime/mounts/mcp-inventory.test.ts`              |

The browser's end is `packages/pwa/tests/integration/mcp-project-sign-in.test.ts`: the PWA's own calls
through the daemon's real routes, a fake MCP server and OAuth provider on loopback, and the local-scope
entry Claude reads, for a repository no project is registered for.
