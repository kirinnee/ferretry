---
id: linting
title: Linting
---

# Linting

Every repository gate is declared in `nix/pre-commit.nix` and runs in the nix environment, so
the same hooks and the same pinned tool versions run on a laptop and in CI.

## Commands

```bash
task lint                                        # local: every gate
pre-commit run --all-files                       # identical, one layer down
nix develop .#ci -c ./scripts/ci/pre-commit.sh   # the whole gate in one process (CI runs the hooks as per-hook buckets)
```

`task lint` is `pre-commit run --all-files`. The CI script adds dependency installation and
`--show-diff-on-failure`, so a formatting failure prints the patch instead of just a red X.

In CI the same hooks run split by where they are cheapest (`scripts/ci/gate-hooks.ts` discovers them from
the generated config, so there is no second inventory): Quick runs `treefmt` over every file plus every
other hook as its own bucket, in parallel; the `Full Gates` job runs `a-deadcode`, `a-deadcode-production`
and `a-route-agreement` serially (Knip needs more than 4GB). `treefmt` runs in Quick only.
`scripts/test/ci-sets.ts` proves the two sets together are exactly the configured hooks. The preflight (`scripts/ci/preflight.sh`) runs the
same `quick` list; the few hooks it and the pool do not run are named, with a reason each, in `LEFT_OUT` in `gate-hooks.ts`, and a configured hook that is
neither run nor listed there is an error.

## Hook inventory

| Hook                        | What it enforces                                                                                                                                                                                                                                                                                  |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `treefmt`                   | formatting: Biome (TS/JS/JSON/CSS), prettier (Markdown/YAML/HTML), actionlint, nixfmt, shfmt                                                                                                                                                                                                      |
| `a-biome`                   | Biome lint on TS/JS (Biome formats through `treefmt`, configured in the same `biome.json`)                                                                                                                                                                                                        |
| `typecheck`                 | `tsc --noEmit` across the workspace, one run per machine at a time (see below)                                                                                                                                                                                                                    |
| `a-deadcode`                | Knip, repository view (`knip.ts`) — includes tests                                                                                                                                                                                                                                                |
| `a-deadcode-production`     | Knip, production view (`knip.production.ts`) — from the bin entry                                                                                                                                                                                                                                 |
| `a-shellcheck`              | shellcheck on every `*.sh` and `scripts/host/ferretry-loopback-firewall`                                                                                                                                                                                                                          |
| `a-enforce-exec`            | tracked shell scripts are executable                                                                                                                                                                                                                                                              |
| `a-action-pins-trusted`     | trusted GitHub Actions pin a major tag                                                                                                                                                                                                                                                            |
| `a-action-pins-non-trusted` | everything else pins a 40-char SHA plus its tag in a comment                                                                                                                                                                                                                                      |
| `a-cli-contracts`           | the release/architecture invariants in [Contracts](../contracts/README.md)                                                                                                                                                                                                                        |
| `a-conflict-markers`        | marker shapes appear only in declared teaching documents                                                                                                                                                                                                                                          |
| `a-contract-registry`       | executable, documented and wired contract inventories agree                                                                                                                                                                                                                                       |
| `a-fetch-binding`           | the PWA never stores a `fetch` builtin or calls the network past the carrier                                                                                                                                                                                                                      |
| `a-git-hooks-worktree`      | commit linting works from a linked worktree, concurrently and repeatedly                                                                                                                                                                                                                          |
| `a-lazy-component-copies`   | every app half's `app/lazy.ts` is the same copy, suspending through React `use()`                                                                                                                                                                                                                 |
| `a-macos-policy`            | the darwin smoke is advisory on PRs, required and retried on main and a tag; free `macos-15` only                                                                                                                                                                                                 |
| `a-no-fy-render-in-docs`    | `fy-render` fence openers appear only in their three teaching files                                                                                                                                                                                                                               |
| `a-no-owner-dates`          | no comment or document line gives who said it and when; the files still to rewrite are listed and the list only shrinks                                                                                                                                                                           |
| `a-doc-paths`               | every repository path `docs/fy-render.md` and `docs/reference-standard.md` name is tracked, so a moved file cannot leave a contract that points at nothing                                                                                                                                        |
| `a-no-legacy-state`         | package code cannot reference predecessor state or identifiers                                                                                                                                                                                                                                    |
| `a-no-accent-side-bar`      | no stylesheet draws an accent bar down the side of a selected item                                                                                                                                                                                                                                |
| `a-no-closed-harness`       | product code outside the two harness plugins names no closed set of the shipped harnesses (union, array, `KnownHarnessKey`, `=== 'codex'` on a harness); a ledger holds today's rest and only shrinks                                                                                             |
| `a-no-harness-literal`      | no `'claude'` or `'codex'` string literal in the Runtimes daemon outside its four word files; a named list holds what is not moved yet and only shrinks                                                                                                                                           |
| `a-no-stray-spinner`        | no browser source draws its own `animate-spin` icon; a busy mark is the shared `Spinner`                                                                                                                                                                                                          |
| `a-no-pattern-kill`         | test code never kills processes by pattern (`pkill`, `killall`)                                                                                                                                                                                                                                   |
| `a-settle-before-match`     | a test file that runs cases concurrently hands `.rejects` / `.resolves` only a promise that went through `settled()`                                                                                                                                                                              |
| `a-integration-fixed-ports` | integration and SIT tests serve on port 0, never a fixed port (a literal can name a real daemon)                                                                                                                                                                                                  |
| `a-no-outset-focus`         | a keyboard focus ring is drawn inside its control, never with an outward `outline-offset` (reports until r11-3's gate)                                                                                                                                                                            |
| `a-no-native-select`        | the app draws every list choice as a `SelectBox`, never the browser `<select>`                                                                                                                                                                                                                    |
| `a-no-sync-io`              | daemon code declares every synchronous file call in `scripts/validate/sync-io-allowlist.txt`                                                                                                                                                                                                      |
| `a-no-unbounded`            | daemon code declares every whole-store walk, whole-file read, json state with no `maxBytes`, sqlite query with no LIMIT and non-GET route (an unreadable key counts) with no `idempotent`/`naturallyIdempotent` mark in its package's `unbounded-ledger.txt` (a route with both marks is refused) |
| `a-no-raw-yaml`             | product code parses YAML only through the shared bounded reader (`@ferretry/std/yaml`), or a file `scripts/validate/raw-yaml-allowlist.txt` names with its reason                                                                                                                                 |
| `a-pending-tags`            | every `@pending`/`@public`, knip `ignore` and other keep-alive knip key is tied to an open gap, a kept row, a surface or an allow-list reason                                                                                                                                                     |
| `a-hosted-app-origin`       | the hosted app's origin has one owner and every build route asks one script for it                                                                                                                                                                                                                |
| `a-try-instance`            | the try-build switch is set by the try build and by no release, preview, nix or CI route                                                                                                                                                                                                          |
| `a-bun-deps-hash`           | `nix/bun-deps.hashes.d/` has a file for the current Bun install inputs, so a missing hash fails in seconds, not in the Nix build                                                                                                                                                                  |
| `a-devshell-inputs`         | the files the devshell is built from (one list, `scripts/local/devshell-source.sh`) are everything it depends on                                                                                                                                                                                  |
| `a-release-guards`          | only main can tag, publish a release, touch Casks/ or run semantic-release; the preview deploys from rebuild/preview alone                                                                                                                                                                        |
| `a-pages-config`            | the PWA build and the Pages deployment publish the same directory                                                                                                                                                                                                                                 |
| `a-relay-config`            | relay code, bindings, discovery and deployment configuration agree                                                                                                                                                                                                                                |
| `a-rebuild-checks`          | the Ferretry 5.0 checks (redesign §7.9) through their one entry, `scripts/gen/check.ts`                                                                                                                                                                                                           |
| `a-unit-budgets`            | no speed or size budget in the unit tier (the perf tier owns them); `config/perf-pending.txt` only shrinks                                                                                                                                                                                        |
| `a-test-tiers`              | tier placement and budgets; complete groups; Quick/Full event, verdict and run-all contracts                                                                                                                                                                                                      |
| `a-job-ceilings`            | every workflow job states `timeout-minutes`, so a wedged job fails in minutes                                                                                                                                                                                                                     |
| `a-commit-msg`              | conventional commit subject (`commit-msg` stage)                                                                                                                                                                                                                                                  |
| `a-pre-push-fresh`          | a pushed branch contains its base's tip (`pre-push` stage; `FY_ALLOW_BEHIND_PUSH=1` pushes anyway)                                                                                                                                                                                                |
| `a-no-home-content`         | no added line equals a line of the person's own files (instructions, settings, hooks, shell start files); names file and line, never the line                                                                                                                                                     |
| `a-no-home-content-msg`     | no line of a commit message equals a line of the person's own files (`commit-msg` stage)                                                                                                                                                                                                          |
| `a-no-home-content-push`    | the same over every commit a push sends (`pre-push` stage), so a commit made with hooks off is caught                                                                                                                                                                                             |

The root `typecheck` project does not include `scripts/test/**`, and the E2E harness project does,
under the same strictness plus `strict`. `task test:e2e` typechecks that project before running any
journey, so a type error in a fixture such as `ci-sets.ts` used to pass Quick and then fail every E2E
shard in seconds (E2E is advisory, so the PR still went green). `a-e2e-harness-typecheck` runs the exact
command `scripts/test/run-e2e.sh` runs, in Quick's parallel buckets, so it fails first.

**Where a package's Knip settings live.** Each package owns its own entry points, ignores and kept exports:
`<package>/knip.json` is its workspace block for the repository view and `<package>/knip.production.json` for the
production view (a package owns them when it is `packages/std`, `packages/cli`, `packages/app` or
`packages/core|plugins/<id>`). A package with no special setting has no file; the `packages/core/*` and
`packages/plugins/*` blocks in the root cover it. The root `knip.ts` and `knip.production.ts` keep only what is global
(the rules, the tags, the root workspace `.` and those two globs) and call `composeKnip`
(`scripts/gen/lib/knip-config.ts`), which reads every package's file into the one config Knip runs. A setting that keeps
code alive without a pending-port tie (an entry that is no test, view or bin file, `ignoreDependencies`,
`ignoreIssues`) names its reason in the same file, in an `allowed` object (`"entry:app/surfaces.tsx": "why"`).
`a-pending-tags` refuses a package key in a root config, a root `knip.json`, and a file outside a package folder, so the
settings cannot grow back into a file every feature edits.

Two Knip passes exist on purpose: the production view starts from the binary entry point and
therefore catches files that only tests reach, which the repository view considers used.

Neither Knip pass can see a module that a barrel re-exports but nobody uses, because loading a file
counts as using it. `a-composition-reachability` closes that hole — see
[Contracts](../contracts/README.md#composition-root-reachability).

**One typecheck at a time.** A `tsc` over this workspace peaks at about 4.5 GB (measured 2026-11-06, Linux
x64), and a machine running many agents commits from many worktrees at once. `typecheck.sh` therefore
takes a per-user `flock` in a directory only the user can write (`$XDG_RUNTIME_DIR`, else
`${XDG_CACHE_HOME:-$HOME/.cache}/ferretry`, created `0700`, used only if it is a real directory that user owns
and no one else can write — otherwise the check runs unlocked and says why) and a second run queues behind the
first. The lock is opened append-only (`exec 9>>"$lock"`), the script writes nothing into the directory, and a
lock path that is a link or not a regular file is refused. The directory check is best effort: someone who
owns a parent directory (in practice only root or the user) can swap it after the check. At worst that defeats
serialization (two checks at once, as before the lock), leaves an empty file created, or puts a FIFO in place so
the open itself blocks — before the bounded wait below applies, so that commit hangs until interrupted. It can
never truncate or write to an existing file. A check started from inside a locked one inherits
descriptor 9; when that descriptor is the same file as the lock it reuses it (`flock -n 9` succeeds at once,
because the lock belongs to the open file description) instead of waiting on its own ancestor, and a
descendant that closed descriptor 9 waits like anyone else. The wait on the lock lasts at most `TYPECHECK_LOCK_WAIT` seconds (600)
and then checks anyway, so a stuck neighbour cannot block a commit. CI never takes the lock (`CI` is
set and each job runs one check), and a machine with no `flock` runs unlocked as before.

`prettier` skips `Changelog.md` and `Changelog.old.md` — semantic-release owns those files and
reformatting them would churn the release commit.

**Biome formats code, prettier formats prose.** `nix/fmt.nix` hands TypeScript, JavaScript, JSON(C) and
CSS to the workspace's own `node_modules/.bin/biome` (the version `a-biome` lints with) and leaves
Markdown, YAML and HTML to prettier. The formatter options in `biome.json` mirror `.prettierrc` (120
columns, single quotes, trailing commas, `arrowParens: avoid`); Biome formats the repository in ~2 s
against prettier's ~40 s on 32 cores. Its few known differences from prettier were applied once, in
one reformat commit.

## Configuration rules

- Add custom hooks in `nix/pre-commit.nix` with an `a-` prefix. (`treefmt` and `typecheck` are
  the two hooks without it.)
- Use nix-provided tool paths or the repository's `validator` wrapper, which pins an explicit
  `PATH`. Hooks must never depend on a host-installed binary. JS/TS gates go through the
  `bun-tool` wrapper (`./node_modules/.bin/<tool>`), which requires `task setup` first.
- Give each independent enforcement mechanism its own hook, with a `files:` pattern narrow
  enough that unrelated commits do not pay for it.
- Policy enforcers are shell scripts under `scripts/validate/`, not inline nix strings — see
  [Contracts](../contracts/README.md) and [Shell Script Conventions](../shell-scripts/index.md).

## Diagnosing a failure

```bash
pre-commit run a-cli-contracts --all-files        # one hook, whole tree
pre-commit run a-shellcheck --files scripts/ci/test.sh
```

The `commit-msg` hook is not part of `--all-files`; drive it with the stage flags:

```bash
pre-commit run a-commit-msg --hook-stage commit-msg --commit-msg-filename .git/COMMIT_EDITMSG
```

> `pre-commit run` stashes unstaged changes for the duration of the run. Finish or stage
> in-flight edits before running it if anything else is writing to the tree.

## Pushing a branch that is behind its base

Agents rebase their own branch before every push (owner, 2026-11-16). `a-pre-push-fresh` enforces it on the
`pre-push` stage through `scripts/validate/pre-push-fresh.sh`: after a quiet `git fetch origin <base>` it refuses
the push unless `git merge-base --is-ancestor origin/<base> <pushed sha>` holds, and says:

```text
<branch> is behind <base>: bring it up to date first: rebase if this branch was never pushed, otherwise merge origin/<base> in. Set FY_ALLOW_BEHIND_PUSH=1 to push anyway.
```

- **Branch and commit** are the push's DESTINATION (`refs/heads/<branch>`) and the pushed sha, so `git push origin <sha>:refs/heads/<branch>` is gated like a branch push.
- **Base** is `git config branch.<name>.ferretry-base` when set, else the branch this one was cut from (its upstream
  while that is another branch, as after `git worktree add -b <name> origin/<base>`), else the nearest of origin's
  long-lived branches (`origin/HEAD`'s branch, `main`, and the version-named `rebuild/<digit>*` and
  `release/<digit>*`; never a PR branch such as `rebuild/c58-…`) read from refs already fetched: the one
  whose fork point with the pushed commit is newest. When several are equally near the push passes if it contains
  any of them, and when no base can be told with confidence it passes with a warning. Set `ferretry-base` to
  be certain. No network call asks a PR's base (`gh pr view` is not used).
- **Bring the base in** before a push: rebase a branch that was never pushed (`git fetch && git rebase origin/<base>`); merge the
  base into one that was. Never force-push a branch somebody has read, nor a release, integration or stacked branch.
- **Skipped:** tag pushes, branch deletes and a push of the base branch itself.
- **Offline:** when the fetch fails the push is allowed, with a warning. The gate never blocks on the network.
- **Escape:** `FY_ALLOW_BEHIND_PUSH=1 git push …`. `scripts/validate/pre-push-fresh.sh --help` prints the same.
- Only the first branch of a multi-ref push is checked (pre-commit runs a `pre-push` hook once per push).

The hook is installed by the same devshell launcher as `pre-commit` and `commit-msg` (`nix/git-hooks.nix`).

## `.pre-commit-config.yaml` is generated

Nix writes `.pre-commit-config.yaml` from `nix/pre-commit.nix`, and it is gitignored. Never
edit it and never treat it as the source of configuration — the next `direnv reload` overwrites
it. The hooks are installed into `.git/hooks` by the devshell's `shellHook`
([Nix](../nix/index.md)).

## Hook installation across worktrees

Work in this repository happens in mandatory linked worktrees, and `direnv exec` runs the
devshell's `shellHook` before **every** command in **every** one of them. Installation is
therefore a concurrent write to shared state, and it is designed as one:

**`nix/git-hooks.nix` is the single owner.** `checks.pre-commit-check.shellHook` is deliberately
not sourced into the devshell — it calls `pre-commit install` without `-f`, which engages
migration mode against whatever occupies the hook path, and it rewrites the shared
`core.hooksPath` on every entry. The check itself is untouched and still runs under
`nix flake check`; only installation moved.

**The same launchers are installed in two places, and both are load-bearing.**

- The common directory's `hooks/` is the **baseline**. `hooks/` lives in the _common_ Git
  directory, so `git rev-parse --git-path hooks` from a linked worktree resolves to the main
  checkout's `.git/hooks` — which means a worktree nobody has ever opened a devshell in, including
  every worktree `packages/daemon` creates, has working hooks the moment it exists.
- A private `<worktree gitdir>/ferretry-hooks`, selected by a **worktree-scoped**
  `core.hooksPath`, is what makes _this_ worktree's linting survive its neighbours. The
  measurement below is why it is not optional.

**The launcher names no worktree and no revision.** Not the worktree: `--config` stays relative,
and pre-commit resolves it against the working tree Git handed the hook, so every checkout lints
at _its own_ revision of the generated config. Not the revision: a `/nix/store` path in the
launcher — an interpreter, or the shebang `writeShellScript` would emit — differs between two
worktrees sitting on two `flake.lock`s, and each entry would then rewrite what the other just
installed. That is last-writer-wins moved from the config to the launcher, so the launcher
resolves `pre-commit` from `PATH` (which in a devshell is already the pinned one) and falls back
to a GC-rooted `ferretry-pre-commit` link in the common directory, written only when it is
missing or dangling.

**Nothing is written once the state is right.** `nix/git-hooks/install.sh` compares before it
writes and exits before taking a lock. Only a genuine repair serialises on a `mkdir` lock in the
common directory, stages the launcher under a temporary name and `mv`s it into place — a commit
in another worktree can `exec` that exact path mid-install, and half a launcher fails a commit
for the wrong reason.

**`core.hooksPath` is written once per scope, never unset and reset.** The previous
installation's unset/set pair on every entry was a window in which a concurrent worktree saw no
hooks path at all. The worktree-scoped value names this worktree's private directory; the shared
value is pinned to the absolute common hooks directory, because the previous installation writes
it relative to whichever worktree ran it and a relative `.git/hooks` names a _file_ in a linked
worktree, so every worktree reading it resolves no hooks at all.

**A hook this repository did not generate is kept**, moved to `<hook>.legacy`, which the launcher
still runs. A `.legacy` that is itself a generated launcher is deleted: that is the
self-referential pair pre-commit's migration mode creates, and it fails _every_ commit —
including one whose subject the gate has just reported as `Passed`.

### Why a worktree needs its own hooks directory

A worktree on a branch cut before this change still runs the previous `shellHook`, whose
`pre-commit install` demotes whatever occupies the shared hook path on **every** entry. Sharing
one hooks directory with those worktrees was tried first and measured on this repository rather
than argued about: sampling `.git/hooks/commit-msg` twice a second for a minute recorded **twenty
takeovers**, with the shared launcher owned by a stale worktree in **96 of 120 samples**. In that
state every commit fails — valid subject and invalid subject alike, the valid one after the gate
has printed `Passed` — so a commit from a fixed worktree succeeded roughly one time in five. A
commit attempted while writing this was refused twice in a row for exactly that reason.

"Fail-closed and self-healing" is true of that design and still unusable. So each worktree gets
its own hooks directory, selected by a worktree-scoped `core.hooksPath` — which needs
`extensions.worktreeConfig`, the one repository-level setting this installer writes. It works at
`core.repositoryFormatVersion` 0, and it takes nothing away from any other worktree: a worktree
without a scoped value keeps reading the shared value and the shared launchers.

Two consequences are deliberate:

- **The shared install stays.** A per-worktree hooks path on its own would leave every worktree
  `packages/daemon` creates — none of which ever enters a devshell — with no hooks at all, which
  is fail-_open_. The baseline is what prevents that, and `a-git-hooks-worktree` proves it with a
  worktree the proof never installs into.
- **Enabling the extension is skipped, not forced, where it would change meaning.** Git reads
  `core.bare` and `core.worktree` from the shared config for every worktree once
  `extensions.worktreeConfig` is on. Neither is set in an ordinary clone of this repository;
  where one _is_ set, migrating it is the repository owner's call rather than a `shellHook`'s, so
  isolation is skipped, the reason is printed, and the shared baseline carries that worktree.

**Residual exposure, stated rather than hidden:** a stale worktree still demotes the _shared_
launchers, so a worktree that has never entered a devshell is broken until the next entry from any
updated one reclaims them. That window is fail-closed — every commit is refused, loudly, with
pre-commit naming the remedy — and the proof pins both the refusal and the recovery. It closes for
good once no checkout runs the previous `shellHook`.

To undo the extension: `git config --unset extensions.worktreeConfig`, then
`git worktree list` and remove each `ferretry-hooks` directory.

Because the JS/TS hooks use the workspace's `node_modules` rather than a nix-built tooling
derivation, `nix flake check` cannot run them hermetically. `pre-commit run --all-files` inside
the devshell is the real gate.

## Home content stays out of the repo

The repo is public and people work on it from computers full of their own text: agent instructions, settings, hooks, shell start
files. `scripts/validate/no-home-content.sh` refuses an **added** line that equals a line of those files, so a copy cannot become
public by accident. It runs in four places, because a commit made by plumbing (`git commit-tree`) or with hooks off skips the first:

1. **commit** (`a-no-home-content` on the staged change, `a-no-home-content-msg` on the message at the `commit-msg` stage).
2. **pre-push** (`a-no-home-content-push`): every commit about to leave, each commit's own added lines AND its message, so a line
   added and taken out again is still found. A merge counts only lines no parent has. The names of the pushed refs and the message of a
   pushed tag are public too and are judged the same way (a name is compared as its letters and digits).
3. **`server-commit.sh`**: before anything leaves the computer. It runs where the files are; a test server has none. It runs a COPY of the checker kept beside it (`no-home-content.ts` in the heavy folder; its first line names the repo sha it comes from) over the carrier commit and every unpushed commit; a missing, unreadable or broken copy refuses, never skips. `FY_HOME_CONTENT_OK` is not honoured there.
4. **The round tool** (`speed/rounds/README.md` step 4): before a `tmp/` or `train/` branch is pushed.

- **Files looked at** (at run time, missing ones skipped): `~/.claude/CLAUDE.md`, `~/.claude/settings*.json`,
  `~/.claude/hooks/*`, `~/.codex/AGENTS.md`, `~/.codex/config.toml`, the Ferretry instructions of version 4
  (`~/.ferretry/config/components/instructions/`) and 5 (`~/.ferretry5/config/instructions/`, `codex/hooks/`) and the shell start
  files. Symlinks are followed.
- **Rule:** the trimmed line (CRLF, indentation, a leading `+`, `>` or list marker ignored) has 25 letters or more and is
  equal to a line of one of those files. Lines the repo already has at the base do not count, compared trimmed, so text the repo
  ships and Ferretry installs into a home folder is not red for ever.
- **Nothing is kept.** The home lines live in the process's memory; no line, hash or temp file is written, candidate lines go to
  `git grep` on stdin (never an argument), and a refusal names the repo file, its line number and the home file: never the line.
- **Said, never silent:** a file the guard cannot compare is named: `not compared: <path> (binary)`, a file with more than 200000 added lines or
  a line over 20000 characters, and a home file that is too large, binary or unreadable. A refusal about a message or a ref name says
  `commit-message:<line>`, `tag-message:<line>` or `ref-name <n>`, never the text or the name.
- **A home folder that cannot be read** (for example `~/.claude/hooks`) is named: `not compared: <folder> (cannot be read)`.
- **Names of logins and runtimes (a warning, never red):** the names of the logins and runtimes of both homes (`~/.ferretry/config` and
  `~/.ferretry5/config`, `logins/` and `runtimes/`: the file name and its `label:` field (the name a person typed; `LoginFileSchema` and
  `RuntimeFileSchema` hold it) or `name:`, nothing else; a label may hold spaces, `@`, `+` and `·`; a file named like a credential is not read) are read at run time. An added line, a file name or a message line that holds one as a whole word (4 letters or more) prints
  `<path>:<line> holds the name of one of your logins or runtimes: is it a made-up one?` — never the name — and goes on. A name that stands
  in the newest base tree is an ordinary word of the product: it does not warn and a path under it is shown as it is. A name that does not stand there is
  never printed: a path that holds it reads `a file whose name holds one of your logins or runtimes #<n>` (the printed escape names it `#<n>` too). **A picture cannot be read**: it is said as
  `not compared`, and for a picture the text that was drawn counts, so the scene's data is what is looked at. Test data uses made-up names.
- **Key-shaped text (a warning, never red):** an added line of a scene, fixture, test or doc (paths under `tests/`, `fixtures/`, `scenes/`,
  `docs/`, `realworld/`, `*.test.*`, `*.md`) that holds a usual key beginning (`sk-`, `ghp_`, `xoxb-`, `AKIA`, a JWT) or a run of 32 or more
  mixed letters, digits, `-` and `_` (not hex, not an ordinary word) whose own text does not say `example`, `fake` or `not-a-key` (the mark must be in the key: `api.example.com` elsewhere on
  the line says nothing about it) prints
  `<path>:<line> holds text shaped like a key or token…` — place only, never the text. A pretend key reads `sk-example-not-a-key`; **a real one: stop, do not push, replace the key.** It does not look at `src/`, config files or
  commit messages (declared gap). What it
  adds to gitleaks: `server-commit.sh` already REFUSES real shapes (gitleaks' default rules, before anything leaves); this warns at commit and
  push time, and also for a made-up key that is not marked pretend, so a stand-in is never mistaken for a real one by the next reader. A line
  gitleaks refused never gets here (it stops first), a line that copies a home file is red already, and lines the base already has do not count.
- **No files at all** (another person's computer, CI, a server): passes silently. Some files unreadable: `not compared: <file>`
  and it goes on. None of the files that exist readable: it refuses (exit 2), because it compared nothing.
- **A false alarm:** change the line. If it really is the repo's own text, the lead decides, and
  `FY_HOME_CONTENT_OK=<commit>:<path>:<line>` (the refusal prints exactly that, with the first 12 characters of the commit; for the staged
  change and a message file the id is the staged tree) lets exactly that line through for that commit (the output says so). An entry
  names its commit, so it ends by itself: exported in a shell, it lets nothing of a later commit through. There is no switch for
  everything and nothing is stored. A ref name cannot be let through: change the name.
- **Declared gaps:** a changed or shortened sentence passes (it catches copies, not paraphrases). A name written as one word
  (`zebrafishMain` for the label `Zebrafish Main`) is not seen: words are told apart by a space, `-`, `_` or `.`, never by a capital. `git push` with several refs at
  once (two branches, `--follow-tags`): pre-commit hands a `pre-push` hook only the **first** ref, so the generated pre-push launcher
  (`nix/git-hooks.nix`) reads git's ref lines itself and, only when there is more than one, runs `no-home-content.sh --push <remote>` over
  all of them (120 s limit; a guard that refuses or does not finish refuses the push) before pre-commit gets the same lines. A usual push
  of one ref starts no extra process (the launcher reads with shell builtins). A worktree on a revision without the script skips it.
  **Squashed history and the first push of a clone:** the guard judges the commits a push SENDS, so a squash is judged as the
  one commit it became (the commits squashed away are never judged), and a clone that has not fetched the remote's refs (a fresh `git init`,
  a shallow or single-branch clone) sends every commit it holds, so a copied line in older private history shows then; lines the base
  already has do not count either way. **A push with no new commit** (a tag, or a new branch name, on a commit that is already public) does not run the
  `pre-push` hook at all: pre-commit skips it when nothing is new, so the message of that tag and that branch name are judged only by
  `--push`, by `server-commit.sh` and by the round tool. When pre-commit gives no `TO_REF` (a commit without a parent, a push by address),
  the hook takes the tip from the local ref and leaves out what any remote has; if it can tell nothing at all it refuses (exit 2), it never
  says "nothing to push". A `#` line of a finished commit or tag message counts (git keeps it); only a message FILE skips `#` lines and
  stops at the scissors line of `git commit -v`. `--no-verify` skips the hooks; the guard in `server-commit.sh` and the round tool does not depend on them.
