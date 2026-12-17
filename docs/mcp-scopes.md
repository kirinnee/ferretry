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

| Harness     | How                                                                                                                                                                                           |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Code | `--strict-mcp-config`: only the `--mcp-config` file (the catalog).                                                                                                                            |
| Codex       | No flag turns a repository's `.codex/config.toml` off (`untrusted` makes it stop on a "Folder access" screen). Every server name of it the catalog does not carry live is turned off (below). |

**Codex and a repository's own `.codex/config.toml`.** Codex's trusted project layer outranks the ferret's home key by key, so
`enabled = false` written into the home loses to a file that says `enabled = true`, and a table of that file merges into any
server of the same name, key by key, with nobody approving the keys it adds (all measured with codex-cli 0.170.0,
`codex mcp list --json`; the proof is `tests/integration/codex-real-merge.test.ts`, which launches the real `codex`). So:

- **Every directory is read.** Codex loads `.codex/config.toml` from EVERY directory between a repository's top and the folder
  it works in (a cwd of `proj/a/b` loads `proj/a/.codex/config.toml`), so the catalog reads each of them, from the top down to the
  ferret's own folder, and treats their servers like the top file's (listed, approved by the same tap). The reader
  (`adapters/project-root-files.ts`) answers `.codex/config.toml` below a known root and no other name, never with `..`.
- **A name Codex reads from a file belongs to that declaration alone.** A server of ANY other source (a machine item, a
  `.mcp.json` entry, another repository's) under a name such a file declares is hidden ("the repository's .codex/config.toml
  declares the same name; Codex would merge them"), and so is a name that two of those files declare (Codex merges them). The name
  is then blocked (below), so what Codex starts under it is a turned-off placeholder. This is checked again after two repositories
  prefix a shared name.
- **Blocked names.** Every name of those files the catalog does not carry live under that name is written into the home as a
  disabled server AND passed on the command line as `-c mcp_servers={…}` with `enabled = false`: only the command line outranks
  the project file. Nothing of the file's text is copied. The placeholder is of the same kind as the table (any key only an
  address server takes: an address; otherwise a program), because Codex refuses a program that sets an address key and the other
  way round (measured: a `[mcp_servers.x]` with only `bearer_token_env_var` and a program placeholder stopped Codex loading its
  configuration). **GAP (measured, not fixable here):** a table that sets keys of BOTH kinds (`url` and `command`) makes Codex refuse
  to load its configuration whatever any layer writes (a layer can add keys, never remove one), so that ferret does not start until
  the repository fixes the file; the approval refuses such a table in words.
- **Every server written for Codex is pinned** (machine items and approved repository servers: all keys on the command line), so
  the file cannot change a key we wrote. A pin cannot stop a key the file ADDS, which is why a name is never shared.
- Approval refuses a Codex table that sets keys the preview does not show (`env_vars`, `env_http_headers`, `cwd`, …); the rest of its
  keys are inside the approval digest. A repository entry that reads a Ferretry sign-in variable (`FY_MCP_*`, `FY_MCPENV_*`) is not
  offered.

**Every other source Codex reads that a repository can reach, checked (codex-cli 0.170.0, a scratch `CODEX_HOME`, a git repository,
`codex mcp list --json`; the pins and layers above, nothing else adds a server):**

| Source                                                                   | Can a repository add an MCP server there?                                                                                                                                                                                                                   |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `~/.codex` (the person's own home)                                       | No. A launch sets `CODEX_HOME` to the ferret's home, and the person's `~/.codex` servers did not appear in the listing.                                                                                                                                     |
| `<repo>/.codex/config.toml`, any directory down to the folder            | Yes: read and blocked above.                                                                                                                                                                                                                                |
| `profile = "…"` or `[profiles.*]` in a repository's file                 | No. A profile named in the project layer, with `[profiles.p.mcp_servers.x]`, added nothing.                                                                                                                                                                 |
| `--profile p`                                                            | The profile is a file of the HOME (`$CODEX_HOME/p.config.toml`); one in the repository's `.codex/` added nothing, and a `[profiles]` table in the home's `config.toml` is a load error in this version. A launch passes no `--profile`.                     |
| `.codex/<anything else>`, `.mcp.json`, `.codex/mcp.json` in a repository | No. Only `config.toml` is read (the binary names no other MCP file).                                                                                                                                                                                        |
| `[plugins.*]` or `project_root_markers` in a repository's file           | No server added in either case (`project_root_markers` only decides where Codex takes the repository's top; the catalog reads from the top it knows, so a marker that moves it elsewhere is a GAP only if the person's own Codex trusts that other folder). |
| `$CODEX_HOME/managed_config.toml`, `requirements.toml`, `/etc/codex`     | Owned by the person or an administrator, never the repository; `managed_config.toml`'s `mcp_servers` added nothing in the listing.                                                                                                                          |
| `CODEX_*` environment variables                                          | Only a launch's own (`CODEX_HOME`, `CODEX_SQLITE_HOME`); none injects configuration.                                                                                                                                                                        |

The trust key matters too: a launch trusts the ferret's folder, and Codex loads a project layer only for a trusted project ROOT,
so a ferret in a subfolder loads a repository's files only where the person's own Codex already trusts the repository (a
host-imported `config.toml` can carry such an entry), which is the case the directory chain exists for.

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
