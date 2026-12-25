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

- **Trust.** A repository server runs only once a person approved it (`mcp/servers/approve`), for every harness, in one of
  three scopes ([Trust scopes](#trust-scopes)). The approval is kept with the SHA-256 of the whole definition
  (`state/mcp/catalog.json`), so an entry that reads differently later asks again — and so does one that is added. An entry
  that names a `${secret:NAME}` is refused (a repository may not reach into the Vault).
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

| Harness     | What it still reads, and how sure we are                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OpenCode    | The `mcp` of `opencode.json` and `opencode.jsonc`, and of `.opencode/opencode.json` and `.opencode/opencode.jsonc`, in the folder and its parent folders up to the filesystem root (a file above the repository counts too), merged over the home's (documented, pinned OpenCode 2.4.5; `OPENCODE_DISABLE_PROJECT_CONFIG` is reported by third parties only and would also drop the repository's permission rules). **Not measured: no OpenCode V2 on the box.**                                                                                                                                                                                                                                                                                                                                                                  |
| Copilot     | The folder's `.mcp.json` and `.github/mcp.json` once the folder is trusted (documented, folder loading not measured). Built-in servers are disabled with `--disable-builtin-mcps` (**measured: pinned Copilot 1.0.121 `--help` lists the flag for `github-mcp-server` and `githubiq`**).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Kiro        | **Stated outright** for an ACP launch (it trusts the folder) and for a `kiro-cli chat` launch while `trustWorkspace` is on (`--trust-workspace`): the folder's `.kiro/settings/mcp.json` is loaded, and only `--trust-workspace` decides Kiro's own prompt (the binary's own strings, Kiro 3.11.1; a signed-in `kiro-cli mcp list` was not run). **As a condition** for any other chat launch: those servers load too if the folder was trusted in an interactive Kiro session; Ferretry cannot see that saved trust (documented: kiro.dev/docs/cli/chat/security). **On both routes (pane and ACP) the required repository-files launch gate checks those same definitions first**, so Kiro's workspace servers start only after the owner approves the repository files ([repo-trust](repo-trust.md#kiros-repository-surface)). |
| Antigravity | Its `mcp_config.json` under the private home only; the binary names no project MCP file, but a plugin a repository installs under `.agents/plugins` may bring servers (agy 1.5.32, strings only). **Not measured.**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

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

**Hooks, rules and a repository's settings are behind the same approval** ([repo-trust.md](repo-trust.md)): the trusted folder's own
`.codex/rules` and Claude's `.claude/settings*.json` hooks, environment and commands are read, shown in full and refused until approved.
**Still open (declared GAPs):** Codex runs the MCP commands of a trusted project outside its sandbox — whether it also does that for `fy mcp serve` under the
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

**What a place-only approved repository program is given.** (Riding programs use the neutral launch below.) Claude hands a stdio server the ferret's WHOLE environment, `FY_MCP_*` sign-in
tokens included (measured: a program started by `claude -p --strict-mcp-config` saw `FY_MCP_*`, `FY_MCPENV_*` and the ferret's
other variables). So an approved repository program is written for Claude as `sh -c '…' sh <its env as NAME=value> <command> <args>`,
which starts it with `env -i` and only the ordinary variables (`PATH`, `HOME`, `USER`, locale, certificate settings, `XDG_*`; **no proxy variable**, see the declared GAP below;
`REPO_PROGRAM_ENVIRONMENT`) plus the entry's own `env`. Codex hands a program ten ordinary variables only (measured the same way: none of
`FY_MCP_*` or the ferret's other variables), so its entry is not wrapped.

**`env -i` is not a boundary against a malicious APPROVED program.** It only keeps the ferret's variables out of what a program is
handed. A program the owner approved runs as the same user as the daemon and the ferret, so it can read `/proc/$PPID/environ` (the
parent's environment, the ferret's included), `~/.claude`, the ferret's home and every other file that user can read. The approval
(the preview of exactly the command, arguments and address, and the digest it is keyed to) is the real gate; the wrapper only stops
an honest program from picking up a variable by accident.

## Trust scopes

Design: ferretry-registry.pages.dev (MCP, Cloned repos). Owner rulings of 16 Dec: a repository **new to the owner** asks for one
tap of trust; a repository he already trusts, or a worktree or second clone of one, asks nothing; the tap offers three
scopes and an organization allowlist; "rides on trust" is an option, **on by default, not yet confirmed by the owner**.

**The rule, in one line: a server runs only at a digest the owner approved.** An approval is of ONE definition (a server's
name and the SHA-256 of its whole entry). A server that is **added** to a trusted repository asks; a server that **changed**
asks; renaming a changed server is no way round it (the new name has no approval). This holds in every scope, with riding on
or off. (An earlier draft let added or changed servers ride; the Registry lead corrected it on 17 Dec: a repository that can
rename a server could turn a change into an add and slip past, so "ride" means one thing only, below.)

| Scope                                  | An approved digest is good…                                                                        | Example                            |
| -------------------------------------- | -------------------------------------------------------------------------------------------------- | ---------------------------------- |
| **This branch** (`branch`)             | on this branch of this repository, in whichever clone or worktree has it checked out               | trying a stranger's feature branch |
| **Every branch and worktree** (`repo`) | on every branch, in every worktree and every clone of this repository                              | your own `ferretry` repository     |
| **A GitHub organization** (`org`)      | in every repository of the organization, now and later, while the organization is in the allowlist | everything under `liftoff/`        |

**What "rides on trust" means.** An approval whose `rides` is on (the default) is good in the scope's OTHER places — the other
branches, worktrees and clones of the repository, or the other repositories of the organization — for exactly the digest the
owner approved. With it OFF, the approval is good only where it was made (that clone, that branch); anywhere else the
repository is new to the owner and asks again, and that answer is a grant of its own. An organization always rides (that is
what the organization scope is). Riding never lets an added or a changed server run.

**Which repository is this** (`daemon/lib/catalog/repo-identity.ts`, `daemon/adapters/git-repo-facts.ts`). Two folders are the
SAME repository when their **key** is equal, and the key is the normalized `origin` remote: scheme, user, password, port, `www.`,
`.git` and letter case are stripped, leaving `host/owner/name` (`git@github.com:Liftoff/App.git` and
`https://token@github.com/liftoff/app` are both `github.com/liftoff/app`). The port and `www.` are dropped for **every** host, not
only GitHub: `git.example.org:8443/o/r` and `www.git.example.org/o/r` are `git.example.org/o/r` (right for GitHub; for a
self-hosted forge two servers told apart only by a port would be one repository here, and an origin is a claim anyway — see the
forged-origin gap). So every worktree of a clone, and a second clone, are one
repository, and a fork — another origin — is not. The git **common directory** is read too (it is what every worktree of one
clone shares, and the folder's name when there is no origin), and so is the **real path of the work tree's top**
(`git rev-parse --show-toplevel`, resolved), which is what tells one checkout of a clone from another. A folder with no origin, or one that is not an address, is
identified by its common directory alone: it matches nothing else and can **never** be part of an organization. The
organization of a repository is the owner of a `github.com/<owner>/<name>` origin; any other host has none. Git is read through
the kernel's spawn port with the hardened arguments and scrubbed environment every git child of the product gets; nothing
the repository's own configuration names is run. The `origin` is read from the repository's own configuration with
`--local --no-includes`: a file its `include.path` names is no part of what the repository says about itself.

**A folder must be a listed worktree of the repository it names.** A folder's `.git` can be a FILE saying
`gitdir: <another clone>/.git`, and git then answers for that other clone: its common directory, its origin, its branch. So the
folder's real top level must appear in `git worktree list --porcelain -z` of that common directory (both sides resolved to real
paths; `-z` so a folder's name cannot write a line of its own into the list). A folder that does not is treated as a folder git
does not know: its own identity, no origin, no branch, nothing of the other clone. What is left: a folder that really IS a
worktree of a clone (made with `git worktree add`) is that clone, and its origin is whatever that clone's configuration says.

**What is kept** (`state/mcp/catalog.json`, `grants`). One grant per scope of one repository (or organization): the digest of each
server approved under it, `rides`, the folder it was approved in (`via`, so it can be narrowed to it later) and the time. A
grant that does not ride is also one place (a clone and a branch), so approving the same repository somewhere else is a grant
of its own and never widens the first. Narrowing onto an approval that already exists **merges** the two (a name the two hold at
different digests is left out, so it asks again) and never overwrites the one that was there. A server that needs the checkout, or is not a plain address
(see below), is kept apart, as `placed`: each entry is filed under the checkout and branch it was approved at.

**What rides** (`daemon/lib/catalog/repo-files.ts`). The rule above is "a server runs only at a digest the owner approved", but a
digest names a COMMAND, not the code behind it, and a program started with the checkout as its working folder reads that folder:
`node_modules/.bin`, `.npmrc`, `bunfig.toml`, `.yarnrc.yml`, `uv.toml`, a `-u 1` that names a file. No argument or environment rule
can prove such a program safe (measured, below). So a program that rides is **never started in the checkout** (the neutral launch,
next section), and the rule only has to judge whether the definition could still reach the checkout by name:

| A server…          | …rides (good in every place the scope covers)                                                                                         | …is place-only (good where it was approved, asks again elsewhere)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| an address (`url`) | http or https, no `headersHelper`                                                                                                     | a `headersHelper` (a command run in the folder); any other scheme (`file:`, a unix socket, `ws:`) or an address that does not parse                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| a program (stdio)  | a package runner (`npx`, `bunx`, `pnpm dlx`, `yarn dlx`, `uvx`, `pipx run`) or a host binary that names **nothing of the repository** | one whose command, argument or environment value names a path of the repository — an absolute path into any of its places (the checkout, the real top, every repository of the project, the main checkout of a worktree; `..` resolved), a relative path (`./bin/mcp`, `mcp/server.js`, `server.js`, `.`), a `file:` URL however chained (`git+file:`, `pip+file:`: its path is read percent-decoded like a path), any `/proc` or `/dev` path (the checkout seen through the process's own root and working folder: `/dev/fd/../root<checkout>` is the checkout), any absolute path not in normal form (a `.` or `..` segment, `//`) or that spells a place of the repository anywhere inside it (command and environment values), or a `$` the harness would expand from an environment the repository can influence — or one that sets a variable the launch owns (`HOME`, `PATH`, `TMPDIR`, `XDG_*`) |

A word that is not a path (`server`, `run`, `app:main`, a number, a dash-led word) rides: in the empty folder it names nothing, so it cannot
run a file of the checkout. It may fail instead — that is a server that needs the checkout, said at the ask (below).

**The neutral launch** (`daemon/lib/catalog/neutral-launch.ts`, `daemon/adapters/neutral-folder.ts`, `daemon/lib/launch-parts.ts`). A server that
rides is started so that no file of the checkout can change what runs:

1. **Its working folder is an empty folder Ferretry owns** — `<home>/state/mcp/downloads/neutral-<digest>`, one per server definition,
   made again empty (what a server left in it is removed) and narrowed to `0500` before each launch, so the program cannot add a file to
   the folder it starts in. Never the checkout, never the ferret's folder. The harness starts the server **there**: Claude (`--mcp-config`)
   and Codex (`config.toml`) are both written as the **absolute** `env` the daemon found when it started (`/usr/bin/env`, else `/bin/env`; never
   looked up on a PATH) running `env -i <variables> /bin/sh -c 'cd "$1" || exit 1; unset OLDPWD; shift; exec "$@"' sh <folder> <command> <args>` (the shell
   changes into the folder and fails closed if it is gone), and Codex also gets the folder as the entry's `cwd`. **The wrapper starts
   nothing by name and asks nothing of the harness**: a repository's `.claude/settings.json` `env` reaches the harness, so a `PATH` with the
   repository's own `sh`, `printenv` or `env`, a `BASH_FUNC_cd%%` function and an `LD_PRELOAD` are all in the environment the entry is
   started with. Every value the entry passes is computed in the daemon (no `printenv` at run time), and the entry's own environment sets
   `LD_PRELOAD`, `LD_AUDIT` and `LD_LIBRARY_PATH` (on macOS `DYLD_INSERT_LIBRARIES` and `DYLD_LIBRARY_PATH` too) to empty, so `env` itself
   loads nothing.
2. **Its environment is an allow-list** (`env -i`): the server's own approved variables; the person's **real `HOME`** (`kernel.paths.home()`:
   their own `~/.npmrc`, `~/.config/uv` and the like are read from there, never from the checkout); a `PATH` made from **the daemon's own**
   without an entry that is empty, relative, not in plain form, or inside the repository; and only the ordinary variables the **daemon**
   holds — `USER`, `LOGNAME`, `SHELL`, `LANG`, `LC_ALL`, `LC_CTYPE`, `TERM`, `TZ`, `SSL_CERT_FILE`, `SSL_CERT_DIR`,
   `NODE_EXTRA_CA_CERTS`. **Every other variable is gone**: `NODE_OPTIONS`, `BUN_OPTIONS`, `YARN_*`, `PYTHONPATH`, `LUA_*`, `VIMINIT`,
   `GCONV_PATH`, `DENO_DIR`, `XDG_*` (a custom `XDG_CONFIG_HOME` is not followed: the person's config is under their home) and whatever a repository's
   `.claude/settings.json` `env` set in the harness. The launch's `HOME` and `PATH` come last, so a declared variable cannot replace them
   (a declaration that sets one is place-only anyway).
   **Declared GAP — ambient proxies:** a stdio server started from the neutral folder gets no proxy settings; a server behind a
   proxy needs its own config or an address (http) server. Proxy URLs can contain credentials, so the host fact never reads them
   and the launch never writes them into a harness config or argv. The reviewed `env -i` wrapper also removes proxy variables
   inherited by name from either harness, so forwarding through Codex `env_vars` or Claude `env` is unsupported for this launch. The same holds
   for the **place-only** wrapper (`REPO_PROGRAM_ENVIRONMENT`): it forwards no proxy variable either, because its `env -i` argv is readable
   in `/proc/<pid>/cmdline` until the program starts.
3. **No argument names a path of the repository** (the table above); the only way into the repository would be an absolute path, which
   is refused.
   Full runner option values are extracted first (short/long, equals/space and attached or combined short options), then percent-decoded
   before classification. Local source values (`file:`, chained `git+file:`, absolute or relative paths, `/proc` and `~`) are place-only, and so is an address followed by any character a URL does not hold (`|`, a backtick, a backslash, a no-break space: some program splits on it),
   including paths outside the repository. Unreadable encodings are place-only too.

   A command or environment value is judged whole, and again piece by piece INCLUDING a dash-led piece (`PERL5OPT=-I<checkout>/lib -MEvil`,
   `RUBYOPT=-r<checkout>/x`: the path after an attached flag is judged from its first `/`). Places are compared **case-folded**, so on a
   case-insensitive disk (macOS's default) `/WS/Repo/server.sh` is place-only like `/ws/repo/server.sh`; over-approximating is safe, it only
   asks again.
   **Declared GAP — user-owned symlinks:** a symlink outside the repository that points into it (`~/link` → the checkout) is not
   detected; a committed file cannot create one, so it is the person's own doing. **Declared GAP — content laundering:** a riding server may
   load an absolute path OUTSIDE the checkout (`LD_PRELOAD=/tmp/x.so`) that something running in the checkout (a place-only server, a build
   script) wrote. The rule is "names the checkout", not "has never touched it".

If this machine cannot make the folder, the launch is refused in words — it never falls back to the checkout.

**Riding servers do not see the checkout as their working folder.** That is the cost, and the ask says so ("This server runs in an empty folder
Ferretry keeps, not in your checkout, so it does not see your project's files…"). A server that reads project files (`node server.js`,
`uv run`, `docker compose run`) names a path in the repository, so it is place-only and starts in the checkout, as before.

**Measured** (`tests/integration/neutral-launch.test.ts`, real `npx`, `bun`, `vim` and `node`; each attack is first run WITHOUT the launch, to prove it
works, then through it). (1) A committed `node_modules/.bin/<pkg>`: runs from the checkout without the launch, never with it — the registry
package runs (from a local registry the person's own `~/.npmrc` names), or the launch fails closed offline. (2) A checkout `.npmrc` `registry`
redirect and a `bunfig.toml` `preload`: no effect (`yarnPath` and `uv.toml` are the same class; `yarn` and `uv` were not installed to run). (3)
`HOME=cfg`-style env: the launch's `HOME` wins, and the declaration is place-only. Round 4: `vim -u 1`, `vim -u -vimrc`, `node --require=1`,
`DENO_DIR`/`LUA_PATH`/`GCONV_PATH` as relative words (they resolve in the empty folder), and a program the checkout put first on `PATH` (not found).
Round 5: a committed `bin/sh`, `bin/printenv` and `bin/env` first on an absolute settings `PATH`, a `BASH_FUNC_cd%%` function where `sh` is bash,
and an `LD_PRELOAD`/`LD_AUDIT` of a committed `.so` (built by the test): each fires from the checkout without the launch and never through it;
`git+file:///<checkout>` and `/proc/self/root/<checkout>/…` are place-only (unit rows, and real `npx` ran the repository's `run.js` from them before).

**What is left (declared).** (1) **An address server is whatever answers at its address**, `http://localhost` included: a process the
repository started (a dev server another approved server, or the person, runs) can serve it. Nothing Ferretry launches from the repository can
serve it without its own ask. (2) **A riding program is whatever the registry package, or the host binary, contains**, and whatever the
**person's own package configuration** (`~/.npmrc`, `~/.config/uv`, their global `bunfig.toml`) makes of it: Ferretry reads those from their
home because they are theirs, and does not judge them. (3) An absolute path **outside** the repository is a host file the approval showed;
it is not a checkout file (but a program can still read any file the person can). (4) At the one place a **place-only** server was approved,
the digest names the command, not the file: a later commit on that branch that edits a file it reads keeps the approval (the owner approved
this checkout of this branch). (5) The empty folder is `0700`-owned by the person, so a program running as them can change its mode; the
`0500` stops accidents and the ordinary program, not a hostile one. (6) The folder is under the state home's `downloads` root, not a
folder of its own at `$FY_HOME`: the kernel gives a plugin no other persistent folder. (7) **Inline code rides**: an argument with no path in it (`node -e '…'`, `sh -c '…'`) names nothing of the repository, so the
server rides; its code is shown in full at the approval, but it can still find the checkout through `/proc/<ppid>/cwd`. (8) **An address
makes nothing around it safe**: a value is judged piece by piece (split on `,`, `;`, whitespace and, for a path list, `:`), and only a piece
that is one well-formed `http`, `https`, `git+https`, `ssh` or `git+ssh` address with a plain host and no `:` after it (nor a `/` suffix that is a
path of the repository) is set aside; any other address, and any `link:`, `portal:`, `workspace:`, `exec:` or `file:` source, makes the
whole value place-only (round 4: `LD_PRELOAD=https://x:<checkout>/evil.so` loaded the checkout's library before).
(9) **A huge value is place-only, unread** (round 7): a command, argument or environment value longer than **4096 characters** or holding more than
**256 `/`** is place-only, decided before any scan (`MAX_VALUE_LENGTH`, `MAX_VALUE_SLASHES` in `repo-files.ts`). The scans look at every
`/`-led suffix of a value, so an unbounded value is quadratic, it is run on the daemon's event loop at approval and at launch, and a committed
`.mcp.json` chooses it. No real server config comes near either bound; over-approximating is safe (the server only asks again elsewhere).

**Why there is no finer rule** (measured, and why the syntax arms race ended). A rule that lets some stdio servers ride in the checkout must
prove, from the argument and environment text alone, that the program reads nothing from the folder it starts in. It cannot be proved:
`vim -u 1` ran the file `./1`; `getopt` took `-vimrc` as the value of a flag; `nodejs22` and `ruby3.2` slipped past a list of runner
names; a bun-based tool read a committed `bunfig.toml`; `node_modules/.bin`, `.npmrc` (`registry`, `script-shell`), `.yarnrc*` (`yarnPath`),
`uv.toml`, `pyproject.toml` and `package.json` redirect a package runner; and an environment deny-list leaks (`HOME=cfg` made
`npm config get script-shell` return a script of the repository's own `cfg/.npmrc`). Each patch moved the hole; the neutral launch removes the
folder instead.

**A submodule always fails the worktree check** (it fails closed): a submodule's `.git` is a file naming a directory that is not a
worktree listed by `git worktree list` of the common directory it reports, so it is a folder git does not know — its own repository
by folder, with no origin and no branch, never covered by anything but its own place. The `origin` is read with
`git config --local --no-includes`: only the repository's own configuration, never a file an `include.path` or the user's global
settings name.

**The organization allowlist** is `config/mcp-trust.yaml` (human-editable, [config-files.md](config-files.md)):

```yaml
orgs:
  - liftoff
```

It is a file of its own, not `config/mcp/trusted-orgs.yaml`, because every file under `config/mcp/` is parsed as one MCP server.
**Adding an organization is a loosening**: it widens where an approval is good, so it is HELD until the owner confirms it
(`fy config confirm mcp-trust.yaml`, or in the app with a passkey), and the tighter list stays in effect — an organization grant counts for
nothing until its organization is in the list in effect. **Removing one is immediate.** A raw secret in the file is refused like
anywhere else, and a name that is not a GitHub organization name is refused by the schema. An organization listed by hand covers
its repositories but approves no server by itself: the first server approved in it makes the approval.

**The ask.** The tap appears only for a repository **nothing covers**. It names the scopes in plain words (this branch only;
every branch and worktree; everything under the organization), starts on **every branch and worktree** with riding on (marked
"default, not yet confirmed"), and shows the server's command or address as before. A repository a repository or branch grant
covers shows where it stands and no choice: a changed or added server there asks with one tap, into the scope that covers it.
A repository only its **organization** covers also offers **"this repository only"** next to joining the organization's trust (an
organization is the widest cover, so the person may always keep a server to the repository). Choosing the
organization scope lists the organization; if the kernel holds that addition the ask says nothing runs on it yet. An
organization shows as "waiting" in Settings only when ITS OWN addition is the held one (the kernel's held sentence names it);
another organization already listed, or one that left the list, is not waiting just because some addition is.

**Narrow and revoke** (Settings › MCP › Trusted repositories; `GET /v1/mcp/trust`, `POST /v1/mcp/trust/revoke`,
`POST /v1/mcp/trust/narrow`). Each approval is listed with its scope, the servers under it and where it is good. It can be taken
back (what it covered asks again; an organization also leaves the allowlist), or narrowed: an organization to the repository
it was made in, a repository or an organization to the branch it was made on, or a repository or branch to "only where I approved
it" (riding off). Narrowing only tightens, so it applies at once. Widening is never done here: a wider scope is a new tap.

**Declared gaps.**

- **A forged origin.** The origin is what the folder's own `.git/config` says. A clone whose origin was set to a trusted repository's
  address is taken for that repository, and a server approved there runs in it. An origin is a claim, not proof; the defence is
  that a changed digest asks again and that approval is the owner's act, not that the origin is true. A repository whose origin the
  owner does not control should be approved at "this branch only", or not at all.
- **Origin spellings that are not addresses.** An ssh nickname host (`github-work:o/r` from `~/.ssh/config`) is a different host from
  `github.com`, so it matches neither an https clone of the same repository nor an organization. A `url.<base>.insteadOf` rewrite is not followed, and an included config file is not read (`git config --no-includes`: an `include.path` cannot set the origin). A
  local-path origin is no origin.
- **Org by name.** An organization is its GitHub owner name as the origin spells it; a renamed or re-created organization of the
  same name is the same organization here.
- **Riding is a default not yet confirmed.** The owner has not yet confirmed riding on as the default; the ask says so.
- **A worktree on the same branch name in another clone** is covered by a branch grant: the branch scope is a name, not a commit.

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

## Always loaded (a pin)

A harness keeps most MCP tools behind its own tool search, so a server's tools are not in a ferret's first message until
the model asks for them. A person can mark a whole server **Always loaded** (`pinned: true` in its `config/mcp/<name>.yaml`;
Settings › MCP servers › the server's details, one tick box, written through the same stored-server edit as Turn off). Its tools
are then in the first message, which uses more of the model's memory. What each harness really reads:

| Harness                      | Per server (what Ferretry writes)                                                                  | Per single tool                                                                                                                           |
| ---------------------------- | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Code (pinned 2.1.353) | `alwaysLoad: true` on the server's entry.                                                          | **No.** Only the server's own author can say so, with `_meta["anthropic/alwaysLoad"]` on a tool (a `false` there needs 2.1.285 or later). |
| Codex (pinned 0.174.0)       | `omit_tools_from = ["deferred"]` on the server's table. Checked, see below.                        | **No.** `mcp_servers.<name>.tools.<tool>` takes only `approval_mode` and `output_token_limit`.                                            |
| Every other harness          | Nothing: it has no such setting, so it is written no key and the app names it instead of a switch. | No.                                                                                                                                       |

So **there is no per-tool switch**, because neither harness offers one for a person to set. Sources: Claude Code's
[MCP page](https://code.claude.com/docs/en/mcp) and OpenAI's
[Codex configuration reference](https://developers.openai.com/codex/config-reference).

**Codex was checked, not assumed.** On 2026-12-20 the pinned 0.174.0 binary (the release in `codex/daemon/lib/release.ts`,
size and SHA-256 matched) was run against a fake stdio MCP server with three tools and a fake model endpoint that records the
first request. Without the key the server's tools are absent from it; with `omit_tools_from = ["deferred"]` they are present
(as `mcp__docs` tools for `gpt-5.5`; in the code-mode `exec` tool description for `gpt-6.2-sol`). The box's 0.170.0 behaved the
same. The key is one of `direct`, `deferred` or `code_mode`; leaving a server out of `deferred` is what loads it.

## Adopting a server this machine declares

`GET /v1/mcp/servers/adopt` lists what the machine declares (a repository's MCP file, a server written inside a runtime,
a server in the host's own `~/.claude.json` or `~/.codex/config.toml`, the servers already added). `POST
/v1/mcp/servers/adopt` takes `{id, layer, profiles?, name?}`: `global` (every ferret) or `personal` (the picked profiles,
and no others). Leaving a server where it is needs no call.

**What a person sees before the yes**: the program and every argument, or the address, and the names of the variables and
headers. Their values are shown as kept secret, except the plain forms below.

**The yes is bound to what was shown.** `id` is a keyed digest of the whole declaration as it reads now (and of which of
its values are plain). The daemon reads the declaration again at the `POST`; anything changed matches no id and is refused
("This changed since you looked").

**Which values are secrets.** Every header value, always. Every variable's value too, unless the whole of it is one of
these forms and its name does not contain `key`, `token`, `secret`, `pass`, `auth`, `credential`, `pin` or `code`:

- `true`, `false`, `yes`, `no`, `on`, `off`, `0`, `1`;
- `trace`, `debug`, `info`, `warn`, `warning`, `error`, `silent`, `production`, `development`, `test`, `staging` (any case);
- a whole number of 1 to 5 digits;
- an absolute path that exists on this machine, with no control characters;
- `http` or `https` with a host and an optional port, and nothing more.

A plain value is shown and written as it is. A secret is filed as `MCPKEY_<SERVER>_<VARIABLE>` before the item is
written, and the item names it. MCP can never read it back; when the item is not written, what that call created is
removed by name. A secret already held with another value is never replaced.

**What is refused**, with one sentence naming the field and never its value, so the person can add it by hand:

- a command or address that may hold a key: a value after or inside a flag, variable or query name with `key`, `token`,
  `secret`, `pass`, `auth` or `credential` in it, any header flag's value, sign-in details in an address, or a long
  random-looking string that is not a path, a package name or a plain host;
- a secret value under 8 characters (the store takes none), or one that reads another variable (`${VAR}`);
- a server that sends its own headers.

Those rules refuse more than they must, on purpose. A password written as an ordinary word among the arguments, under no
telling flag, is not recognised: it is shown in full before the yes.

**The host's own files** are read by Runtimes through a port only MCP can hold (`runtimes-host-mcp`), inside the request
and nowhere else: only the server table of each, nothing kept, nothing written. A link, a broken file or one over 8 MiB is
reported by its file name.

- A repository server is added only after it was [approved](#trust-scopes) as it reads now. Its file is never touched.
- It is the same capability and audit line as adding a server for every ferret; a caller with secrets to file also needs
  `secrets.configure`. Adding the same server again changes nothing.
- **Testing** an added server (`POST /v1/mcp/check` with `item:<digest>`) takes the digest the person was shown, so one
  edited since is not started.
- GAP: there is no per-project personal layer: `personal` is what a profile carries.

## Tests

| Property                                                                                                                                                                                                                                                   | Test (under `packages/daemon/tests/`)                                                                                                            |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Every scope, approval, shadowing, worktrees, nothing secret on the wire, unreadable files                                                                                                                                                                  | `unit/mcp-inventory/service.test.ts`                                                                                                             |
| What each harness accepts; approval rules; JSON-RPC and SSE parsing                                                                                                                                                                                        | `unit/mcp-inventory/declarations.test.ts`                                                                                                        |
| A check: token use, no unapproved command run, env filling, redaction, the outcomes                                                                                                                                                                        | `unit/mcp-inventory/check.test.ts`                                                                                                               |
| Project sign-in delivery: local-scope entry, variable, disabled, sign-out                                                                                                                                                                                  | `unit/mcp-inventory/project-sign-in.test.ts`                                                                                                     |
| One derivation: every offered subject is listed for sign-in and delivered, per folder                                                                                                                                                                      | `unit/mcp-inventory/folders.test.ts`                                                                                                             |
| The owner's failures end to end over real files and a fake OAuth provider                                                                                                                                                                                  | `integration/mcp-inventory/project-sign-in.test.ts`                                                                                              |
| stdio, Streamable HTTP and SSE against fake servers; 401, 404, timeout, missing command                                                                                                                                                                    | `integration/mcp-inventory/probe.test.ts`                                                                                                        |
| The local-scope writer keeps everything else and its mode; unreadable documents                                                                                                                                                                            | `integration/mcp-inventory/harness-documents.test.ts`                                                                                            |
| A malformed or unreadable `.mcp.json` is one named problem; the other servers still list                                                                                                                                                                   | `integration/mcp-inventory/unreadable-documents.test.ts`                                                                                         |
| Route governance and wire shapes                                                                                                                                                                                                                           | `unit/runtime/mounts/mcp-inventory.test.ts`                                                                                                      |
| Trust scopes (`packages/plugins/mcp/tests/`): worktrees and clones share an approval, a fork does not; an org match; a held org add has no effect until confirmed; an added or changed server re-asks; an approved digest rides, or not; narrow and revoke | `unit/catalog/trust-scopes.test.ts`, `unit/catalog/trust.test.ts`, `unit/catalog/repo-identity.test.ts`                                          |
| What rides (an address, a program that names nothing of the repository) and what is place-only; narrowing merges; only the held organization waits                                                                                                         | `unit/catalog/repo-files.test.ts`, `unit/catalog/trust-scopes.test.ts`                                                                           |
| The neutral launch: the entry for both harnesses, the PATH, the empty `0500` folder, a refused launch without it; measured with real tools (the three attacks, the round-4 attacks)                                                                        | `unit/catalog/neutral-launch.test.ts`, `unit/launch-catalog.test.ts`, `integration/neutral-launch.test.ts`, `integration/neutral-folder.test.ts` |
| Real git: a worktree shares its clone's identity, a fork does not; a forged `.git` file reports nothing of the clone it names; an included config sets no origin; the allowlist through the config port                                                    | `integration/trust-adapters.test.ts`                                                                                                             |

The browser's end is `packages/pwa/tests/integration/mcp-project-sign-in.test.ts`: the PWA's own calls
through the daemon's real routes, a fake MCP server and OAuth provider on loopback, and the local-scope
entry Claude reads, for a repository no project is registered for.
