# What a repository's own harness files may run

**The rule: a repository file can change nothing but what the owner approved.** The MCP catalog already holds a repository's
servers to it ([mcp-scopes.md](mcp-scopes.md)). This page carries it to the harness's own files: the hooks, the environment and the
commands a repository can put where Claude Code, Codex or Kiro reads them, and the rules that let Codex run a command outside its sandbox.

Design: ferretry-registry.pages.dev (Registry · repository files). Code: `packages/plugins/mcp/daemon/lib/repo-files/`.

## What is gated

The gate covers **Claude Code (`claude-code`, family `claude`), Codex (`codex`) and Kiro (`kiro`) only**. Every unlisted
harness passes through: the gate reads no repository files and returns “nothing to approve”. This is a coverage limit,
not a statement that those harnesses ignore repository configuration. Their gaps and evidence are listed below.

A ferret reads these files of ITS OWN folder (nothing above it: a launch marks every folder above it untrusted for Codex, and Claude
reads `.claude/` only from the folder it works in).

| Harness     | File                                                     | What in it is an entry                                                                                                                |
| ----------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Code | `.claude/settings.json`, `.claude/settings.local.json`   | each `hooks` handler, each `env` variable, `statusLine`, `apiKeyHelper`, `awsAuthRefresh`, `awsCredentialExport`, `otelHeadersHelper` |
| Kiro        | `.kiro/settings/mcp.json`                                | each complete MCP server definition (command, arguments, environment or remote URL)                                                   |
| Kiro        | `.kiro/hooks/*.json`                                     | complete hook document, including triggers, commands and confirmation commands                                                        |
| Kiro        | `.kiro/agents/*.json`, `.kiro/agents/*.md`               | execution settings in JSON; Markdown agent whole, including configuration frontmatter                                                 |
| Kiro        | `.kiro/settings/lsp.json`, `.kiro/settings/sandbox.json` | complete language-server and sandbox configuration                                                                                    |
| Codex       | `.codex/rules/*.rules`                                   | each rule file, whole                                                                                                                 |

An entry is shown **in full**: the hook's command, the variable's value, the rule file's text (a stored secret in it is masked, and the
person is told so). Anything else in those files (a model, an output style, `permissions`) runs nothing and is not an entry.

**Measured** (Claude Code 2.1.327, codex-cli 0.170.0, a scratch config home, a placeholder key and a local fake model server; the
proof is `packages/plugins/mcp/tests/integration/repo-files-real.test.ts`, which launches the real harnesses):

- _Claude._ A project hook and a project `env` run with no approval at all (a `SessionStart` hook saw the repository's variable).
  Hooks of every settings source **concatenate**: a `--settings` overlay cannot remove a project hook, and `env` of the overlay wins
  only key by key. The only two switches are `disableAllHooks` (it also turns off the ferret's own signal and compaction hooks,
  and plugin hooks) and `--setting-sources user` (it also turns off the repository's `CLAUDE.md`: a request to a local fake model server
  carried the `CLAUDE.md` text without the flag and not with it; `.claude/rules` is read from the same settings source). Neither can start a ferret
  "with the files off" without breaking the ferret, so an unapproved start is refused instead.
- _Codex._ A repository's `.codex/hooks.json` hook does **not** run: Codex runs a hook only after its own hook trust (`[hooks.state]`),
  which a ferret never gives (the Warden declines "Hooks need review", [harness-dialogs.md](harness-dialogs.md)), and a hook state in
  the repository's `config.toml` is refused as any non-MCP key is ([mcp-scopes.md](mcp-scopes.md)). A repository's
  `.codex/rules/*.rules` file **does** run: a rule that says `allow` let `touch ran.txt` run in a read-only sandbox in a trusted
  folder. Only an untrusted folder turns the rules off, and that stops the ferret on the "Open restricted" screen no key answers.

## The one approval

- **Covers the repository.** The approval is kept under the repository's identity (the normalized origin, or the git common
  directory for a folder with no origin; `daemon/lib/catalog/repo-identity.ts`, the same identity the server trust scopes use), so
  every branch, worktree and second clone of it is covered by the one tap.
- **Keyed to exactly what the harness reads.** The digest is a SHA-256 over every entry's file, kind, label and text, in one fixed
  order. A hook added, a command rewritten or a variable changed is a different digest and asks again; a file's whitespace, key
  order or an unrelated setting is not. Entries sorted, so no spelling of the same content differs.
- **Asks again with what changed.** The review shows each entry that was added, rewritten (before and after) or removed since the
  last approved set, then the whole list.
- **Approving is a person's act** (`POST /v1/ferrets/:id/mcp/repo-files/approve`, `filesystem.configure`, passkey step-up from a
  remote device), for the digest the person read; a digest that no longer matches is refused.

## What a ferret does until it is approved

It is **refused**, not started with the files off, and the refusal says so in one sentence naming every file. Every launch passes
the gate (start, resume, restart, revive; it is a required `launch.parts` source of its own, `mcp-repo-files`, because a refusal
from an optional source is skipped). Then, at once:

1. the ferret is remembered as waiting for that approval (`state/mcp/catalog.json`, `waiting`);
2. ONE agenda ask is raised about the ferret (one per repository and digest), naming each file and showing each command in full;
3. the ferret's MCP panel shows the same one line with **Review** and the approve button.

The tap starts every ferret that was refused for those files **by itself** (Ferrets' resume, as the person who approved), and closes
the ask. A change after an approval asks again at the next start.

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
| `copilot`                         | **Yes:** `.github/hooks/*.json`, `.github/copilot/settings*.json`, compatible `.claude/settings*.json`, and plugin hooks can run commands.                                                                    | The [launcher](../packages/plugins/copilot/daemon/harness.ts) uses the repository as its working directory without a repository-hooks-off switch. The native [hooks reference](https://docs.github.com/en/copilot/reference/hooks-reference) lists the combined sources. **A703 GAP: add the Copilot surfaces to the gate next.**                                                                                                                                                                                                                                                                                        |
| `dsh`                             | **Yes to instruction rules:** repository `AGENTS.md`/`CLAUDE.md` and skills. Automatic repository settings/hooks/plugins are **unverified**; the configured Cordis layers belong to the private home/profile. | [Home preparation](../packages/plugins/dsh/daemon/lib/home.ts) enables the instruction-file integration and writes the private patch; [argv](../packages/plugins/dsh/daemon/lib/argv.ts) fixes the ACP profile. Upstream [instruction loading](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/context/agent-instructions/README.md) and [profile layers](https://github.com/deepseek-ai/deepseek-harness/blob/master/apps/cli/reference/README.md) explain those readers. **A703 GAP: audit the pinned profile's executable readers, then add a gate row for every repo surface it can activate.** |
| `ferretry-free`                   | **Yes to instruction rules and skills:** project `AGENTS.md` or `CLAUDE.md` and `.claude/skills/*/SKILL.md`. The current engine does not interpret those as executable hook/settings/plugin registrations.    | [Work facts](../packages/plugins/ferretry-harness/agent/core/work-facts.ts) reads bounded instruction text and skill metadata; the [agent entry](../packages/plugins/ferretry-harness/agent/main.ts) supplies those readers and connects ACP-provided MCP servers. **Coverage GAP: no repository gate row; add an explicit audited row next, preserving the distinction between prose and executable registrations.**                                                                                                                                                                                                    |
| `ferretry-strict`                 | **Yes to instruction rules and skills:** the same project instruction and skill readers as `ferretry-free`. The current engine does not use a native external harness settings/plugin loader.                 | The [shared agent entry](../packages/plugins/ferretry-harness/agent/main.ts) wires [work facts and instruction reads](../packages/plugins/ferretry-harness/agent/core/work-facts.ts) for both modes. **Coverage GAP: no repository gate row; add an explicit audited row next and gate any executable surface introduced later.**                                                                                                                                                                                                                                                                                        |
| `opencode`                        | **Yes:** project `opencode.json`/`opencode.jsonc` settings and `.opencode/plugins/` or configured plugins can load executable code.                                                                           | The [launcher](../packages/plugins/opencode/daemon/harness.ts) uses `spec.folder`; [environment isolation](../packages/plugins/opencode/daemon/lib/environment.ts) supplies private global config and `--standalone`, without disabling project config. Native [configuration](https://opencode.ai/docs/config/), [plugins](https://opencode.ai/docs/plugins/) and [CLI](https://opencode.ai/docs/cli/) distinguish project loading from a private server. **A703 GAP: add project config/plugin coverage to the gate next.**                                                                                            |
| Any other or external harness key | **Unknown:** its native repository readers have not been audited. The gate still passes through without reading.                                                                                              | The [gate-local family table](../packages/plugins/mcp/daemon/lib/repo-files/surface.ts) contains only the three gated keys. **A703 GAP until audited: add the key and its executable surfaces to that table next.**                                                                                                                                                                                                                                                                                                                                                                                                      |

Pass-through is the compatibility behavior of this change. It does not enforce A703 for the executable or unverified
surfaces above. The in-tree engines' instruction/skill text remains outside the executable-file digest, as Kiro steering does.

- **A change while a ferret runs** is not caught: the check is at every launch. Claude reads its settings again when they change, so
  a hook an agent writes into `.claude/settings.json` mid-session runs. Closing it needs a watch on the files.
- **Claude `permissions.allow`** of a repository stays in effect: no flag turns a repository's allow list off without also dropping
  its `CLAUDE.md`. It lets a command run without a prompt, inside the permission mode the owner chose; it starts nothing by itself.
- **Other things a repository can bring** that are not in the table: Claude's `enabledPlugins` / `extraKnownMarketplaces` (a plugin's
  hooks and skills), a skill, command or agent file with its own shell lines, and `fileSuggestion`. Codex's `.codex/hooks.json` is
  harmless today only because of Codex's own hook trust.
- **Codex hooks the owner would want.** There is no way yet to give a ferret a repository's Codex hook: Ferretry would have to write
  the hook's trust hash. Until then it never runs.
- **Rules in a folder above the ferret's** are not read (they are untrusted for Codex), so they are not gated either.

## Kiro's repository surface

Kiro ACP trusts its workspace by default, so Ferretry applies this approval before launching it. A default runtime with
`trustWorkspace: false` keeps the pane; an explicitly requested protocol can use ACP, behind the same required launch gate.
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
changes made while Kiro runs remain the same watch gap described above.
