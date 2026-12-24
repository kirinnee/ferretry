# What a repository's own harness files may run

**The rule: a repository file can change nothing but what the owner approved.** The MCP catalog already holds a repository's
servers to it ([mcp-scopes.md](mcp-scopes.md)). This page carries it to the harness's own files: the hooks, the environment and the
commands a repository can put where Claude Code, Codex or Kiro reads them, and the rules that let Codex run a command outside its sandbox.

Design: ferretry-registry.pages.dev (Registry · repository files). Code: `packages/plugins/mcp/daemon/lib/repo-files/`.

## What is gated

The gate covers **Claude Code (`claude-code`, family `claude`), Codex (`codex`) and Kiro (`kiro`) only**. Every unlisted
harness passes through: the gate reads no repository files and returns “nothing to approve”. This is a coverage limit,
not a statement that those harnesses ignore repository configuration. Their gaps and evidence are listed below.

| Harness     | Files (each read through a fence)                                                                                                                                                                                      | What in them is an entry                                                                                                                                                                                                                                                                                                                           |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Code | the work folder's `.claude/settings.json` and `.claude/settings.local.json`, and `.claude/settings.local.json` of the **main checkout** (the folder itself in an ordinary clone; another folder for a linked worktree) | each `hooks` handler, each `env` variable, `statusLine`, `apiKeyHelper`, `awsAuthRefresh`, `awsCredentialExport`, `otelHeadersHelper`, and the three settings that change how an approved hook runs (`httpHookAllowedEnvVars`, `allowedHttpHookUrls`, `disableAllHooks` unless `false`); each repository script one of those commands runs by path |
| Kiro        | `.kiro/settings/mcp.json`, `.kiro/hooks/*.json`, `.kiro/agents/*.json` and `.kiro/agents/*.md`, `.kiro/settings/lsp.json`, `.kiro/settings/sandbox.json` of the work folder                                            | each complete MCP server definition (command, arguments, environment or remote URL); each hook document whole (triggers, commands, confirmation commands); execution settings of agent JSON and each Markdown agent whole (its configuration frontmatter); the complete language-server and sandbox configuration                                  |
| Codex       | `.codex/rules/*.rules` of the work folder                                                                                                                                                                              | each rule file, whole                                                                                                                                                                                                                                                                                                                              |

**Which Claude files are read was measured, not read from a document** (Claude Code 2.1.327, real Claude, real git,
`packages/plugins/mcp/tests/integration/repo-files-real.test.ts`): from a linked worktree Claude ran the worktree's project and local
hooks AND the main checkout's `settings.local.json`, and not the main checkout's `settings.json`; from a subfolder of an ordinary
clone it ran the subfolder's project hook and the clone root's `settings.local.json`, and not the root's `settings.json`. Where two
files set one `env` variable the main checkout's local file beat the work folder's local file, which beat its project file; hooks of
every source run. That is the order the pin merges them in. The main checkout is the folder git's common directory sits in; it is read
once, and is the work folder itself in an ordinary clone. It is outside the ferret's own root, so it is read through a read-only
root scoped to that folder that answers only the two settings names. A link, a device file, a file over 1 MiB or a file that is not
JSON in any of them refuses the start by name.

An entry is shown **in full** and keeps its **whole structure**: a hook handler or the status line is its `command` when that is all it
holds, otherwise every key it has (`type`, `command`, `args`, `shell`, `timeout`, `async`, the group's `matcher` and other keys) as
canonical JSON, so an option that changes under the same command is another entry and another digest. A **script the repository
holds** that one of those commands names by path (`./x.sh`, `$CLAUDE_PROJECT_DIR/.claude/hooks/y.py`, `bun run scripts/z.ts`, the
folder's own absolute path; at most 16) is an entry of its own with its content (a long one by its SHA-256 and its start), so a
changed script asks again. Everything shown, the file name and the label (a matcher) included, passes the Vault's redactor first (a
stored secret in it is masked, and the person is told so). Anything else in those files (a model, an output style, `permissions`) runs
nothing and is not an entry.

**Measured** (Claude Code 2.1.327, codex-cli 0.170.0, a scratch config home, a placeholder key and a local fake model server; the
proofs are `packages/plugins/mcp/tests/integration/repo-files-real.test.ts` and
`packages/plugins/claude-code/tests/integration/project-pin-real.test.ts`, which launch the real harnesses):

- _Claude, what a repository can do._ A project hook and a project `env` run with no approval at all. Hooks of every settings source
  **concatenate**: a `--settings` overlay cannot remove a project hook. `disableAllHooks` also turns off the ferret's own signal and
  compaction hooks.
- _Claude, the pin._ `--setting-sources user` makes Claude read **no** project settings file (project, local, the git root's, the main
  checkout's), **at start and when a file changes while it runs**: a hook written into the live file mid-session ran without the flag
  and did not run with it. Claude honours **one** `--settings`: given two, neither applied. So the approved documents are merged
  into the launch's own `--settings` overlay (its own keys, the token pins among them, win). The flag also stops the
  repository's `CLAUDE.md` and `.claude/rules` from loading; `--add-dir <work folder>` with
  `CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD=1` brings back exactly those two (both reached the fake model server, and no live
  project hook ran). It stops the repository's own `.claude/skills`, `.claude/agents` and `.claude/commands` as well (measured
  unpinned: all three reached the model; pinned: none did), and `--add-dir` does not bring them back. A `--plugin-dir` folder
  does: all three reached the model as a plugin, and no live project hook ran.
- _Codex._ A repository's `.codex/hooks.json` hook does **not** run: Codex runs a hook only after its own hook trust (`[hooks.state]`),
  which a ferret never gives to a repository's hook (only Ferretry's own four are approved; the Warden declines "Hooks need review", [harness-dialogs.md](harness-dialogs.md)). A repository's
  `.codex/rules/*.rules` file **does** run: a rule that says `allow` let `touch ran.txt` run in a read-only sandbox in a trusted
  folder. Only an untrusted folder turns the rules off, and that stops the ferret on the "Open restricted" screen no key answers.
  **No flag or configuration key of an interactive Codex points its rules at another file or turns the project's off**: the TUI
  rejects `--ignore-rules` (only `codex exec` has it, and a ferret runs the TUI), `-c ignore_rules=true` is an unknown key that is
  ignored, and the rules come from each config layer's `rules/` folder (the binary names no other source), so Codex cannot be
  pinned the way Claude is.

Codex Live and Normal both pretrust the work folder (`codexProjectTrustOverride` in `packages/plugins/codex/daemon/lib/fixed-layer.ts`): Ferretry's repository gate approves the rule files before either route starts (`packages/plugins/mcp/daemon/lib/repo-files/surface.ts`); the remote TUI still displays command approvals.

## The pin (Claude)

The gate reads the settings files **once**; the entries, the digest and the documents the launch is handed all come from that one
read. An approved (or empty) reading adds a `project-settings` launch part carrying those documents, and the Claude harness
(`packages/plugins/claude-code/daemon/lib/harness/launch.ts`):

1. writes them **under** its own overlay keys into the one `--settings` file (arrays add up without duplicates, objects merge, the
   launch's own value wins), so what Claude reads is what was judged;
2. passes `--setting-sources=user`, so the live repository files are read by nobody: a checkout, a concurrent edit, or an agent
   writing a hook into `.claude/settings.json` after the read changes nothing the ferret runs;
3. passes `--add-dir=<work folder>` and sets `CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD=1`, so the repository's `CLAUDE.md` and
   `.claude/rules` still load;
4. for a **trusted** repository only ([below](#what-a-repository-loads-and-when)), passes `--plugin-dir=<ferret home>/repo-content`:
   the repository's own `.claude/skills`, `agents` and `commands`, copied there at the launch.

**Path rules in the pin.** A deny or ask rule of a path tool (`Read`, `Edit`) whose path starts with ONE slash (`Read(/private/**)`) names the **working folder** live
(measured, also when it stands in the main checkout's `settings.local.json` or a repository root's, seen from a subfolder), but the pin's
settings file sits in the ferret's home, where it would name nothing: so the pin writes it as `Read(//<working folder>/private/**)`
(a backslash before a `*`, `[` or `]` in the folder's own name; a `?` is left bare, which also denies a folder one letter apart, the safe direction). It only
tightens: `allow` is untouched (a one-slash allow stays without effect in a ferret, as before), what is shown and approved stays as the files say, and
a folder name with a backslash or a control sign, where such a rule is really there, refuses the start with a sentence naming the rule. Only `Read` and
`Edit` rules take a path (measured: `Write`, `NotebookEdit`, `MultiEdit`, `Glob` and `Grep` rules block nothing); `sandbox.filesystem` was not measured.

**Joining the files.** Live, Claude reads each settings file on its own; the pin joins them into one file, and (measured, real Claude 2.1.327 and 2.1.353) that
changes three things, so the pin settles them first: (1) an exception rule (`Read(!private/open.txt)`, `Edit(!...)`, in any spelling of the path)
opens only what its OWN file denies live, but joined it opens what another file denies, so when two or more documents hold deny or ask rules (of
any tool), the exception rules of every document are left out — with one such document the pin is exactly what live is. The one case that
becomes stricter than live is a file with its own deny plus exception beside a second file that also denies or asks something; never looser.
(2) The join keeps the first of equal rules but live the last counts, so each list keeps its last copy (one pass, so a very long list costs
no more than its length). (3) A value of the wrong shape in one file replaces the other file's value (a `sandbox` or `env` that is no object,
a `deny` that is no list: the other file's own is lost) or stops Claude making any call (a `model` that is no text, a `permissions`, `deny`,
`ask` or `allow` of the wrong shape, a hook group or handler of the wrong shape: a `matcher` or `if` that is no text, a `timeout` that is no
number, a handler of a type that is none of command, http, mcp_tool, prompt and agent, or one without the text its type needs: `command`, `url`, `server` and
`tool`, `prompt`; a `timeout` of 0 or below, which live skips too), so it is left out of the pin: at every depth, a value that is no object never replaces an
object and one that is no list never replaces a list (only a file's own keys count: a key named `__proto__` is an ordinary key), and the fields
whose shape is known are checked on their own, also when no other file holds them: `env`, `sandbox`, `sandbox.filesystem` and `sandbox.network` are
objects, `sandbox.filesystem.denyRead` and `denyWrite` and `permissions.additionalDirectories` are lists of text, so a broken one — alone, or in a lower
file — neither stops the launch nor pushes out the real one of a higher file. Only the fields named here are checked; any other field is still open (a later row). Where live skips a hook of the
wrong shape the pin leaves exactly it out (measured); a good handler of each of the five types stays as it is, and so does
a rule text Claude skips by itself (measured on 2.1.327 and 2.1.353: a malformed or lower-case rule, `Bash(:*)`, `(x)`, an escaped or plain bracket
changes nothing). A document that lost anything for its shape does not carry its `allow` either. What a person is shown and approves is of the
files as they are. Whatever is left out is said to the ferret (the start instruction) and in one log line, by file name, a number and a fixed
field word (`permissions`, `hooks`, `model`, `env`, `sandbox`, or "a setting"), never a rule or a value or a name from the repository.

A repository with nothing to approve is pinned too (to its documents as read). A launch whose files cannot be read, or are not
approved, is **refused**: it is never started on the live files. The documents live in the launch's memory and in the ferret's home
overlay; the approval keeps none of them.

**Codex** has no such door, so its rules are read and judged **twice**: at the start of the launch and again as its last act, and a
start whose digest moved between the two is refused (_This ferret was not started: its repository rules changed while it was being
started_). What stays open is stated as a gap below.

## What a repository loads, and when

The pin switches Claude's project layer off, and the repository's own skills, agents and commands go with it. They are **not like
`CLAUDE.md`**: a command can carry a `!` shell line that runs when it is used, a skill can list `allowed-tools` that skip permission
prompts, and an agent carries its own tools and model. So each file of a repository is in exactly one of three places:

| What the repository holds                                                                                             | In a repository the owner **trusts**                                  | In one he does **not**                   |
| --------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ---------------------------------------- |
| **Gated and pinned:** hooks, `env`, `statusLine`, the helper commands, the three hook settings, the scripts they name | run only as approved, from the documents judged (never the live file) | the ferret is **refused** until approved |
| **Loaded as content:** `CLAUDE.md`, `.claude/rules`                                                                   | loaded                                                                | loaded                                   |
| **Loaded only for a trusted repository:** `.claude/skills`, `.claude/agents`, `.claude/commands`                      | loaded, **copied at the launch, not digest-gated**                    | **nothing loads**                        |

**Which repository is trusted** is decided by the identity every approval here is kept under (the normalized origin, or the git common
directory for a folder with no origin; `daemon/lib/catalog/repo-identity.ts`): the repository is trusted **only while an MCP approval
covers it** (this branch, every branch and worktree, or an allowlisted GitHub organization; [mcp-scopes.md](mcp-scopes.md)). That is
read again at every launch, so revoking the last such approval means the next start loads none of it. **Approving harness files
trusts nothing here**: a hooks approval without an MCP approval, and a Codex-only approval (its rules), load no skill, agent or command
for a Claude ferret. The two approvals are two decisions: _harness files_ says what may run as hooks, env, status line, helpers and
rules; _an MCP approval_ says the repository is the owner's to trust. Every branch, worktree and second clone of a trusted repository
is trusted, and a fork is not. The files approval asks says this in its refusal and its review.

**What a ferret in an untrusted repository loses, in plain words:** its repository's own skills, subagents and slash commands. They
are simply not there for it: the ferret does not see them, and nothing says so inside the ferret. Everything else works: it still
reads `CLAUDE.md` and the rules, and the skills the owner chose for it (those come from Skills, not from the repository) are
unchanged. **To get them back the owner trusts the repository**: approve one of its MCP servers (any scope). The next start of the ferret
loads them. Approving its harness files (the approval the refusal asks for) does not bring them back. A repository with no MCP
server has no tap today, which is a declared gap below.

What trusted means for the copy:

- Loaded as a Claude **plugin** named `repo`, so a skill `foo` is `repo:foo` (and `/repo:foo` for a command); it is not the name the
  repository's own documents use.
- **Copied at every launch** from the ferret's folder through its own `work` root, by plain reads and writes (never a link operation: the kernel keeps
  those for Runtimes' provisioning), and **only from a verified `.claude`**: every component from the checkout down to `.claude`
  and to `.claude/skills`, `agents` or `commands` is looked at as itself, and a link, a file or a missing name in that chain (a
  `.claude` or `.claude/skills` that is a link to another folder of the same checkout included) leaves the folder out. Below
  them each folder is verified again just before it is listed and before each file is read; a link (file or folder), a pipe, a device, a
  socket and a file with a second name are skipped: a link already present when the copy checks it is refused. A file
  keeps its owner bits. A link swapped in between the last check and the read can still copy a file from INSIDE the checkout (never from
  outside it: the work fence stops that); that is a declared residual below. A folder of more than 2 000 entries or
  holding a file over 1 MiB is left out whole and said in the daemon log, and the ferret still starts. The folder is removed at every launch first, so a repository that is no longer
  trusted leaves nothing behind.
- **Not digest-gated.** A file written into those folders after the owner trusted the repository loads at the next start. Hooks of the
  repository's settings do not come this way: the plugin folder holds only copies of those three folders and its manifest (measured:
  with it, no live project hook ran).

## The one approval

- **Covers the repository.** The approval is kept under the repository's identity (the normalized origin, or the git common
  directory for a folder with no origin; `daemon/lib/catalog/repo-identity.ts`, the same identity the server trust scopes use), so
  every branch, worktree and second clone of it is covered by the one tap.
- **Keyed to exactly what the harness reads.** The digest is a SHA-256 over every entry's file, kind, label and text, in one fixed
  order. A hook added, a command or one of its options rewritten, a script changed or a variable changed is a different digest and asks
  again; a file's whitespace, key order or an unrelated setting is not.
- **Keeps nothing it must not.** The approval is stored as the digest plus, per entry, its place and a SHA-256 of what it said
  (`state/mcp/catalog.json`): never a command, a variable's value, a rule or a script. "What changed" therefore names what was added,
  what is gone (its place) and what was rewritten (as it reads **now**; what it said before is not kept).
- **Asks again with what changed.** The review shows each entry that was added, rewritten or removed since the last approved set,
  then the whole list.
- **Approving is a person's act on the fleet** (`POST /v1/ferrets/:id/mcp/repo-files/approve`, **`fleet.configure`**, with the ordinary
  passkey step-up of a governed device): it lets repository code run and starts ferrets, so a device that holds `filesystem.configure`
  alone is refused. It is for the digest the person read; a digest that is not what the files say now (including a folder with
  nothing to approve any more) is refused with `repo_files_changed` and starts nobody.

## What a ferret does until it is approved

It is **refused**, not started with the files off, and the refusal says so in one sentence naming every file. Every launch passes
the gate (start, resume, restart, revive; it is a required `launch.parts` source of its own, `mcp-repo-files`, because a refusal
from an optional source is skipped). Then, at once:

1. the ferret is remembered as waiting for **that repository and that digest** (`state/mcp/catalog.json`, `waiting`);
2. ONE agenda ask is raised about the ferret (one per repository and digest): a short title naming the topic (`Approve 3 commands in app`) and a plain reason. The ask page draws the approval itself, in the place of the generic Approve / Reject (which would approve nothing): it reads the ferret's files now, shows every entry in full at once, and its button approves exactly the digest it shows — the same route, passkey step-up and one gate as the panel. If the files changed since the ask was raised it says so and shows what they say now; if the files cannot be read it shows the ask's own list as text and offers no approve. Declining is the page's own Not needed (Skip leaves it open). The inbox row says Review and opens the page, and a generic Approve or Reject that arrives anyway (an older app, the command line) is refused with that sentence: the ask stays open;
3. the ferret's MCP panel shows the same one line with **Review** and the approve button.

**An ask does not outlive its reason.** On every `ferret.changed` of a ferret that waits, the row and its ask go (the ask closes as `approved`, noted "Approved. Nothing waits for it any more.", when the owner's approval for those files stands, else as `withdrawn` with a plain note; the approval is read in the same write that takes the row away) when the ferret is gone or archived; when a person stopped it (its end cause is `stopped` — a REFUSED start ends `start_failed`, exactly when the ask is needed, so a failed ferret keeps it); or when it runs with its files approved (started some other way). New files that raise a second ask for the same ferret close the first. The check reads the ferret's state and files now, never the event's words. A daemon restart does not sweep rows of ferrets that vanished while it was down.

The tap claims, **in memory, only the waiting ferrets of that repository and that digest** and starts them by themselves
(Ferrets' resume, as the person who approved). The row stays in `waiting` until the ferret started, so a daemon that dies between the
claim and the start loses nothing. A ferret that did not start keeps its row; an ask is closed only after every
ferret that waited on it started. Approving one branch never starts, or closes the ask of, another branch that waits for other files.

**A start refused too early is tried again by itself.** Right after a restart Ferrets may refuse the resume ("no runtime … exists",
"its models are not ready yet"). Such a refusal comes with the code `refused` and **before anything is written to the ferret** (no
pane, no cause, no state change); only that is retried, by ONE loop for all waiting rows: pauses of 2, 5, 10, 20, 30, 30 … seconds, for
at most 3 minutes from the approval (or the boot) by the loop's own count AND by the wall clock (it gives up when it was armed more than
5 minutes ago or the clock went back: a laptop that slept never goes on trying later), ended when the daemon stops. Any other answer, or a refusal after which the
ferret's state or launch count moved, is never tried again by itself: the person's button starts it. **Before every try** all of it
is judged again: the approval still stands for exactly that key and digest; the row still waits; the person has not skipped the ask or said it is not
needed (the row goes), nor put it off with Later (the tries end but the row STAYS, so the button works when the ask comes back); an ask that
cannot be read is NOT started; a ferret Ferrets does not know yet (its records still load) is never taken for gone: it is tried again, and a
ferret really removed or archived is withdrawn by its own change; a change event never withdraws a row whose own start is running; the ferret is stopped, not on purpose, its last end is still the
refused start and nothing was written to it since (a ferret started by hand is never started a second time). The gate stays in
front of every launch. The log keeps one line per outcome, `repo files: <ferret id> <word>`, the word from a closed list
(`retrying`, `started`, `gave-up`, `needs-you`, `revoked`, `changed-files`, `skipped`, `put-off`, `ask-unreadable`, `stopped`, `running`,
`moved-on`, `too-old`), never a refusal's text or a path. A boot tries only rows whose approval is 0 to 15 minutes old (a date in the future, or one that cannot be read, is not young); an
older one waits for the button, so a ferret never wakes days later by itself. The approve answer never waits for the loop. On the ask's
page, where the files are already approved and the ask is still open (so a ferret waits), **Start the waiting ferret** presses the
same approve (same digest, `changed: false`): no route and no field of its own.

## Declared gaps

**Owner rule A703:** repository hooks and settings must stay off until the owner approves the repository. The unlisted
harnesses below currently pass through without that approval; each applicable or unverified executable surface is an
**A703 GAP**, to be added to the gate's family/file table next. Private user homes isolate user configuration; they do not
by themselves disable repository files. Instruction text is distinguished below from automatic executable registrations.

These are all six unlisted built-in harness keys (the `ferretry-harness` plugin registers two keys). The local adapter or
engine source is linked for every row. Native behavior below is documentation-based, not a live execution measurement.

| Unlisted harness                  | Does it read repository settings, hooks, rules or plugins?                                                                                                                                                    | Evidence and remaining approval work                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `antigravity`                     | **Yes:** workspace `.agents/hooks.json` and `.agents/mcp_config.json` can register executable hooks or MCP servers.                                                                                           | The [plugin README](../packages/plugins/antigravity/README.md) describes user-home isolation; [home preparation](../packages/plugins/antigravity/daemon/lib/home.ts) trusts `spec.folder`. Native [hooks](https://antigravity.google/docs/hooks/?tab=cli) and [settings](https://antigravity.google/docs/settings/) document workspace files. **A703 GAP: add a native workspace reader and gate row next.**                                                                                                                                                                                                             |
| `copilot`                         | **Yes:** `.github/hooks/*.json`, `.github/copilot/settings*.json`, compatible `.claude/settings*.json`, and plugin hooks can run commands.                                                                    | The [launcher](../packages/plugins/copilot/daemon/harness.ts) uses the repository as its working directory without a repository-hooks-off switch. The native [hooks reference](https://docs.github.com/en/copilot/reference/hooks-reference) lists the combined sources. **A703 GAP: add the Copilot surfaces to the gate next.** Copilot's default route stays Normal (the pane) for this reason: the pane shows Copilot's own folder approval, while an explicit Live (ACP) runtime skips that native prompt.                                                                                                          |
| `dsh`                             | **Yes to instruction rules:** repository `AGENTS.md`/`CLAUDE.md` and skills. Automatic repository settings/hooks/plugins are **unverified**; the configured Cordis layers belong to the private home/profile. | [Home preparation](../packages/plugins/dsh/daemon/lib/home.ts) enables the instruction-file integration and writes the private patch; [argv](../packages/plugins/dsh/daemon/lib/argv.ts) fixes the ACP profile. Upstream [instruction loading](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/context/agent-instructions/README.md) and [profile layers](https://github.com/deepseek-ai/deepseek-harness/blob/master/apps/cli/reference/README.md) explain those readers. **A703 GAP: audit the pinned profile's executable readers, then add a gate row for every repo surface it can activate.** |
| `ferretry-free`                   | **Yes to instruction rules and skills:** project `AGENTS.md` or `CLAUDE.md` and `.claude/skills/*/SKILL.md`. The current engine does not interpret those as executable hook/settings/plugin registrations.    | [Work facts](../packages/plugins/ferretry-harness/agent/core/work-facts.ts) reads bounded instruction text and skill metadata; the [agent entry](../packages/plugins/ferretry-harness/agent/main.ts) supplies those readers and connects ACP-provided MCP servers. **Coverage GAP: no repository gate row; add an explicit audited row next, preserving the distinction between prose and executable registrations.**                                                                                                                                                                                                    |
| `ferretry-strict`                 | **Yes to instruction rules and skills:** the same project instruction and skill readers as `ferretry-free`. The current engine does not use a native external harness settings/plugin loader.                 | The [shared agent entry](../packages/plugins/ferretry-harness/agent/main.ts) wires [work facts and instruction reads](../packages/plugins/ferretry-harness/agent/core/work-facts.ts) for both modes. **Coverage GAP: no repository gate row; add an explicit audited row next and gate any executable surface introduced later.**                                                                                                                                                                                                                                                                                        |
| `opencode`                        | **Yes:** project `opencode.json`/`opencode.jsonc` settings and `.opencode/plugins/` or configured plugins can load executable code.                                                                           | The [launcher](../packages/plugins/opencode/daemon/harness.ts) uses `spec.folder`; [environment isolation](../packages/plugins/opencode/daemon/lib/environment.ts) supplies private global config and `--standalone`, without disabling project config. Native [configuration](https://opencode.ai/docs/config/), [plugins](https://opencode.ai/docs/plugins/) and [CLI](https://opencode.ai/docs/cli/) distinguish project loading from a private server. **A703 GAP: add project config/plugin coverage to the gate next.**                                                                                            |
| Any other or external harness key | **Unknown:** its native repository readers have not been audited. The gate still passes through without reading.                                                                                              | The [gate-local family table](../packages/plugins/mcp/daemon/lib/repo-files/surface.ts) contains only the three gated keys. **A703 GAP until audited: add the key and its executable surfaces to that table next.**                                                                                                                                                                                                                                                                                                                                                                                                      |

Pass-through is the compatibility behavior of this change. It does not enforce A703 for the executable or unverified
surfaces above. The in-tree engines' instruction/skill text remains outside the executable-file digest, as Kiro steering does.

- **A link swapped in during the copy.** The copy checks each folder and file just before it lists or reads it, not atomically with the
  read: a link put in place between the last check and the read can still copy a file from inside the checkout. It cannot copy one from
  outside it, because the work fence stops that.
- **Codex's window.** The second read is the last act the daemon can make before the launch goes on, but Codex reads `.codex/rules`
  itself, later: a rule file written between that read and Codex reading it, or written while a ferret runs, is not caught.
  Closing it needs Codex to be handed its rules (or a flag that turns the project's off), which it does not offer today.
- **A script is verified, not pinned.** Its content is part of the digest at launch, but Claude runs the file that is on disk when the
  hook fires, so a script an agent rewrites after the launch runs. Only scripts a command names by path are followed, one level (not
  what a script itself calls, a `package.json` script, or an interpreter's imports).
- **`permissions.allow` and the other keys that are not entries** ride in the pinned documents exactly as read (so they cannot change
  after the read), but they are not reviewed: a repository's allow list lets a command run without a prompt, inside the permission
  mode the owner chose; it starts nothing by itself.
- **Memory of folders above the work folder.** A ferret working in a subfolder of a repository loads that folder's `CLAUDE.md` and
  `.claude/rules`, not a parent's: the pin adds only the work folder (adding the parent would widen what the ferret may write).
- **A trusted repository's skills, agents and commands are content, not gated.** Their own shell lines (a command's `!` line, a skill's
  `allowed-tools`, a skill's frontmatter hooks) run as the owner's trust allows; a change after the trust is not asked about.
- **A repository with no MCP server has no way to be trusted today.** The only tap is an MCP approval, so its
  skills, agents and commands never load for a ferret. A "trust this repository" tap of its own is the follow-up; until then the
  owner decides whether that is acceptable.
- **Other things a repository can bring** that are not in the table: Claude's `enabledPlugins` / `extraKnownMarketplaces` (a plugin's
  hooks and skills), and `fileSuggestion`. Codex's `.codex/hooks.json` is
  harmless today only because of Codex's own hook trust.
- **Codex hooks the owner would want.** There is no way yet to give a ferret a repository's Codex hook: Ferretry would have to write
  the hook's trust hash. Until then it never runs.
- **Rules in a folder above the ferret's** are not read (they are untrusted for Codex), so they are not gated either.
- **Claude 2.1.327 is the measured version, and the pin rows were repeated on 2.1.353.** The sources were measured on 2.1.327; another version is another measurement.

## Kiro's repository surface

Kiro ACP trusts its workspace by default, so Ferretry applies this approval before launching it. A default runtime with
`trustWorkspace: false` keeps the pane; an explicitly requested protocol can use ACP, behind the same required launch gate.
The MCP panel's Kiro warning says the same thing: Kiro's workspace MCP servers start only after the owner approves these repository files, on the pane route and the ACP route alike.
If MCP is disabled (including Simple mode), Kiro refuses in preflight before replacing a live runner; leave Simple mode and enable MCP before trying again. The MCP gate owns its own harness-to-files table; it does not widen core's recorded transcript families. A harness without
an entry in that table passes through without repository-file reads; see the per-harness gaps above.

The file list follows Kiro's [configuration scopes](https://kiro.dev/docs/configuration/),
[MCP configuration](https://kiro.dev/docs/mcp/configuration/), [hooks](https://kiro.dev/docs/hooks/),
[agent configuration](https://kiro.dev/docs/custom-agents/configuration-reference/),
[code intelligence](https://kiro.dev/docs/tools/code-intelligence/) and [sandbox](https://kiro.dev/docs/sandbox/) docs:

- MCP servers can launch a local command or connect to a remote server. Each full definition is approved, including arguments and environment.
- Standalone hooks activate at session start. The full document is shown, so a changed trigger, matcher, confirmation command or action asks again.
- Agent JSON contributes hooks, MCP servers, tools, allowed tools, tool settings, permissions and MCP/power inclusion switches. Prompt and description alone are prose and excluded. Markdown agents can put executable settings in YAML frontmatter; the whole file is conservatively approved.
- An existing LSP configuration automatically starts language servers; its commands and arguments are included. Sandbox settings change the boundary commands run within, so the whole document is included too.
- Steering, AGENTS.md, skills, specs and workflows are instruction text, not startup shell registrations, and are excluded. A command an agent later chooses from those instructions remains subject to its tool permissions. User-level configuration belongs to the ferret's isolated Kiro home, not this repository approval.

These are documentation-based surface checks with fake fixtures, not a live Kiro execution measurement. The check is at launch;
a change made while Kiro runs is not caught, the same window as Codex rules above (closing it needs a watch on the files).
