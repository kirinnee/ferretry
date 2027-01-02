---
id: nix
title: Nix Flake Configuration
---

# Nix Flake Configuration

Every tool this repository needs — Bun, go-task, GoReleaser, shellcheck, treefmt, jq — comes
from the Nix flake. Local development, CI, and CD all run the same pinned versions, so "works
on my machine" and "works in the pipeline" mean the same thing.

The configuration uses a **modular flake architecture**: `flake.nix` orchestrates, and each
concern lives in its own file under `nix/`.

## Quick reference

```
nix/
├── packages.nix   # aggregate packages from registries
├── bun.nix        # pin Bun ahead of nixpkgs (the one owner of its version)
├── ferretry.nix   # build the shipped fy and fyd Bun executables
├── bun-deps.hashes.d/ # the one owner of the Bun dependency hash (one file per digest, holding the hash)
├── env.nix        # group packages by purpose
├── shells.nix     # define dev environments
├── fmt.nix        # configure formatters (treefmt)
├── pre-commit.nix # configure git hooks
└── git-hooks.nix  # install those hooks across linked worktrees
    └── git-hooks/ # the installer and its worktree regression proof

flake.nix          # main flake (orchestrator)
.envrc             # direnv (watches nix files, loads the default shell)
```

## File structure

### flake.nix — the orchestrator

**Purpose**: define inputs (package registries) and export outputs (packages, devShells,
formatter, checks).

Inputs today:

| Input              | Provides                                      |
| ------------------ | --------------------------------------------- |
| `nixpkgs`          | every tool package (`nixos-unstable`)         |
| `flake-utils`      | `eachSystem` — per-platform outputs           |
| `treefmt-nix`      | the multi-formatter wrapper used by `fmt.nix` |
| `pre-commit-hooks` | the hook runner used by `pre-commit.nix`      |

The outputs use `with rec { ... }` so modules can reference each other. `eachSystem` enumerates
the release targets (linux amd64/arm64 and macOS arm64), so the flake does not advertise an
unsupported Intel macOS binary. Each module is
imported with only the parameters it needs, and the hook installer's `shellHook` is threaded into
`shells.nix`:

```nix
devShells = import ./nix/shells.nix {
  inherit pkgs env packages;
  shellHook = gitHooks.shellHookFor {
    configFile = pre-commit.config.configFile;
    generatedConfigPath = pre-commit.config.configPath;
    installStages = pre-commit.config.installStages;
  };
};
```

That is what installs the git hooks when you enter the shell. `checks.pre-commit-check.shellHook`
is deliberately **not** used for it — see
[Linting](../linting/index.md#hook-installation-across-worktrees) for why, and note that
`shellHookFor` asserts its own launchers agree with the stages and config filename
`nix/pre-commit.nix` declares, rather than restating them. Exported outputs are `checks`
(`pre-commit-check`, `format`), `formatter`, `packages`, `apps`, and `devShells`.

`packages.default` joins the `fy` CLI and `fyd` daemon, so
`nix --extra-experimental-features "nix-command flakes" profile install github:kirinnee/ferretry` puts both commands on `PATH`. These lines name the two features they need, so they also work on a Nix where they are switched off. The named
`packages.fy` and `packages.fyd` outputs and matching apps are available for one-binary use.

**The 5.0 preview has its own output, `packages.preview`** (with `fy-preview` and `fyd-preview`):
the deployed preview installs with

```
nix --extra-experimental-features "nix-command flakes" profile install "github:kirinnee/ferretry/rebuild/preview#preview"
```

which builds the same binaries linked to the preview's hosted app instead of production's. As soon as this is merged
(before the preview branch moves) the same output is reachable from the branch it merged into:

```
nix --extra-experimental-features "nix-command flakes" profile install "github:kirinnee/ferretry/rebuild/5.0-after#preview"
```

A nix build is pure (no environment from the caller), so the test build cannot be a switch on `default`: `preview` is its own output.
Ferretry 5 has ONE hosted app address, and `default` (also named `v5`, for machines that installed `#v5`) is the real build that links to it;
`preview` is the same address with the test switch (`FY_TRY_INSTANCE=1`, exported by the one block in `nix/ferretry.nix` that
`scripts/validate/try-instance.sh` holds). `nix/ferretry.nix` never spells an origin and reads no workflow: every build asks
`scripts/ci/hosted-app-origin.sh --defines` exactly as `scripts/release/compile.sh` does, which always prints the origin and the
release key. `scripts/validate/hosted-app-origin.sh` evaluates the build scripts and runs the script as each one would: it fails when a build names version 4's address, `default` or `v5` carries the test switch, `preview` loses it, or one of them stops passing the defines.

`v5` (with `fy-v5` and `fyd-v5`) is the SAME derivation as `default`, kept so a machine that installed `#v5` keeps updating: the real
build, without the test switch, so the passkey stays on, pairing codes keep their ordinary life and the daemon needs no `FY_PREVIEW_INSTANCE`. It differs from `preview` by exactly one block,
`tryInstanceStep` in `nix/ferretry.nix`; `scripts/validate/try-instance.sh` allows the switch nowhere else, and `check_nix` asserts
that `default` and `v5` have none of it, are the same build, and `preview` has it.

### nix/packages.nix — package aggregation

**Purpose**: combine packages from every registry into one flat attribute set that `env.nix`
consumes.

Only `nixpkgs` is wired today, so the file is a single `inherit (pkgs) ...` block:
`actionlint bash git go go-task goreleaser jq nodejs_24 pre-commit ripgrep
shellcheck treefmt wrangler yq-go`, plus `bun`, which comes from `nix/bun.nix` (below). When more
than one registry is in play, each registry gets its own group in a
`let all = { ... }` block and the groups merge with `//` in priority order — later groups win.

The shipped executables are built in `nix/ferretry.nix`: a fixed-output Bun dependency derivation
feeds native `bun build --compile` builds for `fy` and `fyd`. This keeps profile installs
hermetic without adding product packages to development-shell package aggregation. Both are built
with the same pinned Bun the shells run: `flake.nix` passes `devPackages.bun` in, and
`nix/ferretry.nix` never names `pkgs.bun`.

**The dependency derivation's name is a digest of its inputs.** A fixed-output derivation's store
path is its name plus its `outputHash` and nothing else, so a store that already holds that path
never re-runs `bun install`. With a hand-bumped name, a lockfile change that kept the old hash
passed on every warm CI cache volume and failed only on a cold one: an intermittent
`hash mismatch in fixed-output derivation` that a rerun "fixed". So `ferretry-bun-deps` is built:

- **from only its install inputs** — `bun.lock`, the root `package.json` and each
  `packages/*/package.json` — so nothing else can move its output;
- **under a name carrying a digest of those inputs**, the Bun version and the install command, so
  changing any of them is a path no store holds yet, and the next build re-runs the install. A
  stale hash fails on the PR that made it stale, on every builder, every time. Each manifest's
  `version` is left out of the digest, because the release commit restamps it and it never reaches
  `node_modules`;
- **with `--production --ignore-scripts`**: the binaries need no devDependency, and the native
  prebuilds arrive as optional packages, so no lifecycle script runs. A test-only dependency
  therefore re-runs the install but leaves the hash alone.

**One directory owns the hash, and it is looked up, not edited.** `nix/bun-deps.hashes.d/` holds one file per
lockfile state: the file is named by the `installDigest` and contains just the `outputHash`. `nix/ferretry.nix` reads
the file for the digest of the inputs as they are now. There is no `outputHash` literal and no second pin to keep in
step ([Fact Ownership](../fact-ownership/index.md): one fact, one owner). A file for any other digest is never read, so
stale and merged-in files are harmless, and a file that is not exactly an SRI hash reads as no entry. No file means
`outputHash` is `lib.fakeHash`: the build fails with a mismatch whose `got:` hash is the one to record. Never rerun it
away: the `got:` hash is the same on every builder, so a rerun that passes only found a stale cache.

**Why one file per digest.** The merged result of two lockfile changes is a third state neither branch computed, so no
merge rule can pick a correct single hash. A single edited line therefore conflicted on every pair of parallel lockfile
PRs. An appended line under `merge=union` fixed that for `git merge` but not for GitHub, whose mergeability check
ignores `.gitattributes` merge drivers: two PRs that each appended a line still showed `CONFLICTING` and needed a manual
base merge. With a file per digest, two PRs with different lockfiles add different paths, which git (and GitHub)
never see as a conflict, and no merge driver is needed.

**A missing file is caught in seconds, not in the build.** The digest in the dependency derivation's name is also its
`installDigest`, and its `recordedHash` is the file's hash found for it (or `null`). `scripts/validate/bun-deps-hash.sh`
(the `a-bun-deps-hash` hook, so pre-commit and the `gates` part of Quick Checks, which starts beside the Nix build
and ends long before it) asks Nix for both and fails when there is none. It never lists the inputs itself: it evaluates
the one list in `nix/ferretry.nix`, so the check and the build cannot disagree about what counts. Change `bun.lock`,
a manifest (other than `version`), a vendored file, the Bun version or the install command and the hook fails naming
the file to add and the one command that adds it:

```bash
scripts/validate/bun-deps-hash.sh --refresh
```

It builds the dependencies (a missing file makes the build report the hash), takes the `got:` hash, writes
`nix/bun-deps.hashes.d/<digest>` and stages it (a flake reads only what git knows), then deletes all but the newest 50
files, by the commit that last touched each, so the directory stays bounded. It never commits or pushes: commit the
file yourself. A change that leaves the hash alone (a test-only dependency) still gets its own file, with the same hash.

**After a lockfile merge this failure is expected.** Two lockfile PRs merge without a conflict, but once one lands, the
other's merged lockfile is a state nobody recorded, so its gate fails with exactly this message. Run the command above,
commit the one file, and it is green. That replaces a conflict and a long re-queue with one command.

### nix/bun.nix — the pinned Bun

**Purpose**: own the one Bun version every shell, every CI job, the release build and the flake's
own `fy`/`fyd` build run, when that version is ahead of the one `flake.lock`'s nixpkgs carries.

It is nixpkgs' own `bun` recipe with `overrideAttrs` replacing only `version`, `src` and the
per-system release archives in `passthru.sources` — one per `eachSystem` platform, hashed against
the release's `SHASUMS256.txt`. The recipe downloads and patches a prebuilt binary, so the override
costs one download and a patchelf (about 3 s), not a compile.

- **A leaf, not an overlay.** Overriding `bun` where this flake uses it changes no nixpkgs
  package's hash, so the rest of the closure still substitutes from cache.nixos.org (the comment
  on `pkgs` in `flake.nix` is why that matters). `nix build --dry-run .#devShells.<system>.ci`
  lists Bun (its archive and its package) and this flake's own derivations under "will be built",
  and nothing else. A cold store downloads about what it did with the stock Bun: the archive
  replaces the substituted binary, and autoPatchelf's build tools come from the cache.
- **Not a second nixpkgs input.** A newer nixpkgs just for Bun would substitute, but only at the
  version that nixpkgs happens to carry, and it adds a whole second nixpkgs to evaluate and to keep
  current.
- **Bumping it**: change `version` and the three hashes. The Bun version is part of
  `ferretry-bun-deps`'s name (above), so the next `nix build .#default` re-runs `bun install` under
  the new Bun; a hash mismatch there means the dependency tree moved and needs the `got:` hash.
- **Deleting it**: once `flake.lock`'s nixpkgs carries the pinned version or later, delete the
  file and put `bun` back in the `inherit (pkgs)` block.

### nix/env.nix — environment groups

**Purpose**: organize packages into functional groups so each shell includes only what it
needs.

| Group      | Contents                                                   | Why it exists                               |
| ---------- | ---------------------------------------------------------- | ------------------------------------------- |
| `main`     | `bash bun git go-task jq nodejs_24 ripgrep wrangler yq-go` | run and build the workspace                 |
| `lint`     | `actionlint pre-commit ripgrep shellcheck treefmt yq-go`   | the gates in [Linting](../linting/index.md) |
| `dev`      | `git go-task jq`                                           | interactive convenience                     |
| `releaser` | `git go goreleaser`                                        | release-only tooling                        |

The `releaser` group and the `.#releaser` shell are named after their job — running
[GoReleaser](https://goreleaser.com) at release time. There is no tool of that name in this
repository; `go` is present only because GoReleaser compiles a Go stub per target, over which a
post-build hook swaps the real Bun binary.

**When to create a new group**: when a set of packages belongs in some shells but not others.
Release-only tooling is the archetype — `goreleaser` and `go` have no business in the CI lint
lane, so they live in their own group.

### One toolchain: nothing falls through to the runner image

A package in the flake is only half of "pinned": `PATH` decides which binary a script runs. Several
`node_modules/.bin` tools — `vite`, `tsc`, `biome`, `knip` — are `#!/usr/bin/env node`, so a devshell
without Node resolves the **runner image's** Node. That is how the PWA build passed on GitHub's
`ubuntu-latest` and failed on a Namespace image: `vite` loaded `packages/pwa/vite.config.ts` under a
Node that cannot strip TypeScript types (`ERR_UNKNOWN_FILE_EXTENSION: Unknown file extension ".ts"
for packages/relay/src/lib/index.ts`). The same commit built on two machines with two different
Nodes.

- `nodejs_24` is in `main`, so every shell that has `bun` has the flake's Node, and `flake.lock`
  decides its version. Node 24 strips types by default, which the Vite config load relies on.
- `scripts/validate/pinned-toolchain.sh` fails if `node` or `bun` resolves (after `readlink -f`)
  outside `/nix/store`. `scripts/ci/test.sh` and `scripts/ci/build-pwa.sh` run it first, so every CI
  test lane and both PWA builds (`ci.yaml` `pwa-bundle`, `pwa-pages-v5.yaml` `build`) refuse a drifted
  `PATH` before doing any work. The Pages release build must stay that script, not a bare `task`.
- On Linux every shell also sets `FONTCONFIG_FILE` to a flake-built fonts configuration over DejaVu
  (`nix/shells.nix`), so Chrome in the browser tiers has fonts on a host that has none; the same script
  fails when it is missing. The file is **hermetic**: one `/nix/store` font root, no `<include>` of `/etc`,
  no home, XDG or host font directory, so a font planted on the machine cannot change what the tests
  measure. `scripts/validate/fonts-config.ts` (run by the guard) fails on any `<include>` or non-store
  `<dir>`, and when `fc-list` resolves a font outside the store.
- Every shell sets `FY_OLDER_SQLITE` to SQLite's own WebAssembly build of 3.43.2 (`nix/packages.nix`, a download, nothing compiled): the tests prepare each
  statement on it ([testing](../testing/index.md)).
- Do not add a tool to a workflow with `actions/setup-node` or rely on the image's Node. If a new
  script needs another runtime, add it to the flake and to the guard's list.

### nix/shells.nix — development environments

**Purpose**: define environments by composing groups with `++`.

| Shell      | Composition                       | Used by                                            |
| ---------- | --------------------------------- | -------------------------------------------------- |
| `default`  | `main ++ lint ++ dev ++ releaser` | direnv / `nix develop` — everything                |
| `ci`       | `lint ++ main`                    | every CI job (`nix develop .#ci -c ./scripts/...`) |
| `releaser` | `lint ++ main ++ releaser`        | `cd.yaml` — GoReleaser publish                     |

**IMPORTANT**: every shell must use `inherit shellHook;`. Do not override or customize
`shellHook` in `shells.nix` — the inherited hook is what installs the git hooks, and
downstream nix-resolvers do not understand custom modifications.

**Usage**: `nix develop` for the default shell, `nix develop .#ci` or `.#releaser` for a
named one.

### nix/fmt.nix — formatters

**Purpose**: configure multi-language formatting through treefmt. Most formatters are enabled
with `program-name.enable = true`; Biome is a custom `settings.formatter.biome` that runs the
workspace's `node_modules/.bin/biome`. The config is evaluated with
`treefmt-nix.lib.evalModule`.

Enabled today: `actionlint`, `nixfmt`, `prettier` (Markdown/YAML/HTML), `shfmt`, and Biome
(TS/JS/JSON/CSS). `prettier` excludes `Changelog.md` and `Changelog.old.md` — those are generated
by semantic-release and reformatting them would churn the release commit.

treefmt therefore needs `bun install` done and node on PATH. The devshell provides both; outside
it treefmt fails loudly.

Supported programs: https://github.com/numtide/treefmt-nix#supported-programs

### nix/pre-commit.nix — git hooks

**Purpose**: declare every repository gate. Hooks are defined with `pre-commit-lib.run` and
the treefmt formatter hook comes first. The full inventory and the rules for adding one live
in [Linting](../linting/index.md); this section covers only the nix mechanics.

Three helpers keep the hooks honest:

- `validator` wraps a repo shell script in an explicit `PATH` built from a
  `pkgs.buildEnv` (bash, git, jq, ripgrep, yq-go, coreutils, findutils, grep, sed, awk). A
  validator therefore cannot accidentally depend on a host-installed binary.
- `bun-tool` invokes `./node_modules/.bin/<name>` for the JS/TS gates (Biome, Knip,
  `tsc`).
- `hook-proof` does the same for `nix/git-hooks/worktree-proof.sh`, the one gate that proves the
  devshell's own hook installation rather than a repository fact — which is why it lives beside
  the installer under `nix/` rather than in `scripts/validate/`, and why its `PATH` adds `cmp`.

**Deliberate trade-off**: the JS/TS hooks use the workspace's own `node_modules` (installed by
`task setup`) rather than a nix-built fixed-output tooling derivation. That keeps the flake
hash-free, at the cost that `nix flake check` cannot run those hooks hermetically. Run
`pre-commit run --all-files` inside the devshell instead.

**Hook naming convention**: prefix custom hook names with `a-` (`a-shellcheck`, `a-biome`,
`a-cli-contracts`). The prefix sorts repository-owned hooks together, ahead of the
upstream-named ones. Two hooks do not carry it: `treefmt`, which is the upstream formatter hook,
and `typecheck`.

Hook types:

| Type      | Purpose             | Example in this repo                 |
| --------- | ------------------- | ------------------------------------ |
| Formatter | Runs treefmt        | `treefmt`                            |
| Linter    | Checks file quality | `a-shellcheck`, `a-biome`            |
| Enforcer  | Validates policies  | `a-cli-contracts`, `a-action-pins-*` |

### nix/git-hooks.nix — hook installation

**Purpose**: put the hooks `pre-commit.nix` declares into the Git common directory, from any of
this repository's mandatory linked worktrees, concurrently, without writing anything once the
state is already right. The full design and the decisions behind it are in
[Linting](../linting/index.md#hook-installation-across-worktrees); this section covers only the
nix mechanics.

- `launchers` is a directory of one small launcher per installed stage, built with `writeText`
  rather than `writeShellScript` **because the latter writes a store path as the shebang**. A
  launcher must be byte-identical on every revision, or two worktrees on two `flake.lock`s
  rewrite each other's on every entry.
- `shellHookFor` takes `configFile`, `configPath` and `installStages` from
  `checks.pre-commit-check.config` and asserts the last two match what the launchers baked in, so
  a stage added in `pre-commit.nix` fails evaluation instead of silently never being installed.
- `runtime` is this module's `validator`-equivalent `PATH`, used by both the installer and the
  proof gate.
- `nix/git-hooks/install.sh` holds the logic, so it is a real `*.sh` — shellcheck-clean and
  executable under the same gates as every other script — rather than an inline nix string.

**Deliberate trade-off**: `a-git-hooks-worktree` runs the working tree's `install.sh` but the
_store's_ launchers, so a change to `nix/git-hooks.nix` needs a `direnv reload` before the gate
measures it. `install.sh` is where the behaviour lives; the launcher is six lines and no store
path.

### .envrc — direnv configuration

**Purpose**: load the default dev shell automatically and reload it when its input files change.

```bash
devshell_src=""
for _ in 1 2 3; do
  devshell_watch="$(./scripts/local/devshell-source.sh --watch)" || break
  watch_file ${devshell_watch}
  devshell_src="$(./scripts/local/devshell-source.sh)" || { devshell_src=""; break; }
  [ "$(./scripts/local/devshell-source.sh --watch)" = "${devshell_watch}" ] && break
  devshell_src=""
done
if [ -n "${devshell_src}" ]; then
  unset IN_NIX_SHELL
  for devshell_try in "${devshell_src}" "${devshell_src}" "${devshell_src}" $(ls -td "${PWD}"/.direnv/devshell-src/[0-9a-f]* 2>/dev/null); do
    use flake "path:${devshell_try}" || true
    [ -n "${IN_NIX_SHELL:-}" ] && break
  done
  if [ -z "${IN_NIX_SHELL:-}" ]; then
    log_error "no devshell could be loaded (nix's error is above): fix the nix file, or run direnv reload"
  elif [ "${devshell_try}" != "${devshell_src}" ]; then
    log_error "the nix files do not evaluate (nix's error is above): this is the LAST GOOD shell of this worktree"
  fi
else
  log_error "devshell-source.sh failed: using plain 'use flake', which copies this whole checkout into /nix/store"
  watch_file flake.nix flake.lock scripts/local/devshell-source.sh
  while IFS= read -r -d '' devshell_name; do watch_file "${devshell_name}"; done < <(find nix \( -type d -o -type f \) -print0 2>/dev/null)
  use flake
fi
```

1. **Why not plain `use flake`**: nix-direnv runs `nix flake archive` on the checkout to root it, so every
   new worktree copied the whole repository (about 170 MB) into `/nix/store`, rooted by that worktree's
   `.direnv/flake-inputs`, and nothing collected it (954 copies on one machine, 3,357 on a test server).
   The shell derivation does not contain the repository, so it is built from a small folder instead.
2. `scripts/local/devshell-source.sh` is the **one owner of the input list**: `flake.nix`, `flake.lock`
   and every file under `nix/` that git tracks or could track (so staging a file changes nothing).
   It copies the present files from the working tree (a dirty edit counts) into
   `.direnv/devshell-src/<hash of the copied bytes and exec bits>/` **inside the worktree** (ignored by git,
   gone with the worktree) and prints that path. Two folders with the same content give the same
   `/nix/store` path, so worktrees need share nothing: the same inputs add **nothing** to the store, and a
   changed input names a **new** folder, hence a new profile and a new shell. An existing folder of that name
   is compared with the fresh copy (names, bytes, exec bits, nothing extra) and used only when identical;
   otherwise the run uses its own copy. The copy is published with `rename(2)` (`mv -T`, or perl where `mv`
   has no `-T`, as on macOS), which never lands inside an existing folder; with neither, the run uses its own
   copy. Other folders there go once a week old (residual: a folder untouched for a week that two shells start
   using in the same second can vanish under the second one; nix then errors loudly and `direnv reload`
   makes a new one).
3. `watch_file` — the input files, every directory under `nix/` (empty ones too, so a new or restored file is
   seen) and the script itself, registered **before** the copy is taken, so an edit made while the script
   runs re-runs this file instead of being missed. The watch list is read again after the copy, and when
   it moved (a file appeared meanwhile) the file goes round again, up to three times, then falls back.
   **Known limit, as before**: direnv watches modification times, so a change of only a file's executable bit is
   not seen until `direnv reload`.
   **Several shells at once**: nix-direnv deletes every other `flake-profile*` of the worktree after its own load,
   and two contents now have two profile names, so a second entry beside one that has just changed an input could
   take the first's shell away before it was read (measured: 20 of 64 entries without a shell, old `.envrc`: 0 of
   24). `.envrc` therefore looks whether the shell came (`IN_NIX_SHELL`) and asks again, three times.
   **A nix file that does not evaluate** (a syntax error, or a merge conflict in `flake.nix`, `flake.lock` or
   `nix/*.nix`) brings no shell from the new content: `.envrc` then loads the **newest older folder of this
   worktree** (its profile is the last good shell, in a new AND in an open terminal) and says so with a loud
   `LAST GOOD` line; nix's own error, with file and line, stands above it (`error: syntax error, unexpected '<'` at
   `flake.nix:126:2`; the path names the copy under `.direnv/devshell-src/<hash>/`, the line numbers are the real
   file's). With no older folder (a fresh worktree) there is no shell until the file is fixed:
   `direnv exec . <command>` exits 1 with nix's error and a `no devshell could be loaded` line. **A new
   `flake.nix` input with no lock entry** does load, but nix can no longer write `flake.lock` into your checkout:
   run `nix flake lock`.
4. **Completeness is a gate, not a promise**: `a-devshell-inputs` (`scripts/validate/devshell-inputs.sh`)
   evaluates the default and ci shells of every supported system from the small folder and from the whole
   repository and fails unless the derivation is the same, so a nix file that starts reading anything outside
   the list is red.
5. If the script fails (an input file name with a space or odd character, a symlink among the inputs, or a checkout
   path with any character outside `A-Za-z0-9._+/@=,:~-`: an accent, a space, `%`, `[`, `^`, `#`, `?`), the `else`
   branch is plain `use flake` (with the reason said) — it copies the whole checkout as before, never no shell.
   The script also unsets `GIT_DIR`, `GIT_WORK_TREE` and `GIT_INDEX_FILE`, so a caller's git variables cannot
   move it to another checkout.
6. A worktree that took the OLD `.envrc` is asked once for `direnv allow` when it takes this one; until
   then its shell is not loaded (git and the already-installed hooks keep working). Once it loads anew,
   nix-direnv drops that worktree's root on the old 172 MB copy, which a nix GC can then free.
7. Optional `PATH_add` — for repo-local paths only (see below).

**PATH_add rules**: you may add `PATH_add` entries for paths whose existence is **declared by
a file checked into the repository**. The path need not be inside the repo, but the reason it
exists must be traceable to repo config. These are a dev convenience only; all primary tool
installation stays in nix.

```bash
# OK — existence declared by repo config files
PATH_add node_modules/.bin           # declared by package.json

# NOT OK — arbitrary external paths not traceable to repo config
# PATH_add /usr/local/custom-tool/bin
# export TOOL_HOME=/some/path
```

This repo currently adds nothing to `PATH`: scripts and hooks call `./node_modules/.bin/<tool>`
explicitly, which is unambiguous and works identically in CI.

**Do not** use `.envrc` to install tools, export environment variables, or add arbitrary
external paths.

## Data flow

```
Registries (flake.nix inputs)
           |
    packages.nix (aggregate into attrset, merge with //)
           |
       env.nix (group into named lists)
           |
     shells.nix (compose lists with ++)
           |
    flake.nix (export as devShells, checks, formatter)
```

## Common operations

### Adding a package

1. **Add it in `nix/packages.nix`** — extend the `inherit (pkgs) ...` list (or the right
   registry group if more registries are wired):

```nix
{ pkgs }:
{
  inherit (pkgs)
    # ... existing packages ...
    new-package
    ;
}
```

2. **Add it to an environment group** in `nix/env.nix`:

```nix
lint = [ existing-package new-package ];
```

3. **Apply**: `direnv reload`.

### Removing a package

1. Remove the name from `nix/packages.nix`.
2. Remove it from every group in `nix/env.nix`.
3. Apply: `direnv reload`.

### Adding an environment group

**When**: a set of packages belongs in some shells but not others.

1. **Add the group** in `nix/env.nix`:

```nix
{ pkgs, packages }:
with packages;
{
  # ... existing groups ...
  my-new-group = [ package1 package2 ];
}
```

2. **Use it in shells** in `nix/shells.nix`:

```nix
my-shell = pkgs.mkShell {
  buildInputs = main ++ my-new-group;
  inherit shellHook;
};
```

### Adding a shell

**When**: a distinct workflow needs a different package combination — a new pipeline lane, for
example.

```nix
{ pkgs, packages, env, shellHook }:
with env;
{
  # ... existing shells ...
  my-shell = pkgs.mkShell {
    buildInputs = lint ++ main;
    inherit shellHook;
  };
}
```

**IMPORTANT**: always `inherit shellHook;`. Then use it: `nix develop .#my-shell`. If a CI or
CD job needs the new shell, wire it in the workflow as
`nix develop .#my-shell -c ./scripts/ci/<script>.sh` — see [CI/CD](../ci-cd/index.md).

### Adding a formatter

1. **Enable it in `nix/fmt.nix`**:

```nix
programs = {
  formatter-name.enable = true;
};
```

2. **Optionally exclude files**:

```nix
programs.formatter-name.excludes = [ "pattern" ];
```

### Adding a pre-commit hook

**Convention**: prefix custom hook names with `a-`, and route repo scripts through the
`validator` wrapper so the hook's `PATH` stays explicit.

```nix
# In nix/pre-commit.nix, add to hooks:
hooks = {
  a-my-linter = {
    enable = true;
    name = "Display Name";
    entry = "${packages.my-tool}/bin/my-tool --args";
    files = "\\.(ext)$";
    pass_filenames = true;
    language = "system";
  };

  a-my-enforcer = {
    enable = true;
    name = "Policy Check";
    entry = validator "scripts/validate/my-check.sh";
    files = "^config/.*$";
    pass_filenames = false;
    language = "system";
  };
};
```

New policy enforcers belong in `scripts/validate/` — see [Contracts](../contracts/README.md).

### Adding a registry

1. **Add the input** in `flake.nix`:

```nix
inputs = {
  # ... existing inputs ...
  my-registry.url = "github:myorg/nix-registry";
};
```

2. **Wire it** in the outputs function parameters and pass it to `packages.nix`.

3. **Use it in `nix/packages.nix`** — add the parameter and create a group:

```nix
{ pkgs, my-registry }:
let
  all = {
    nixpkgs-group = { inherit (pkgs) bun jq; };
    my-org = with my-registry; { inherit tool1 tool2; };
  };
in
with all;
nixpkgs-group // my-org
```

### Adding a binary to PATH

**All tool binaries must be managed through nix.** That is what makes local dev, CI, and CD
reproducible.

1. Find the package that provides it (`nix search nixpkgs <name>`).
2. Add it to `nix/packages.nix` → `nix/env.nix`.
3. It lands on `PATH` in every shell whose groups include it.

**If a binary cannot be packaged in nix** (it only exists via `npm`/`bun install`, say), either
add its path via `.envrc` `PATH_add` when the path is repo-declared, or invoke it explicitly
from the task runner or hook — this repo's convention is the explicit
`./node_modules/.bin/<tool>` call.

## Usage commands

| Action            | Command                        |
| ----------------- | ------------------------------ |
| Enter shell       | `nix develop` or `cd` (direnv) |
| Specific shell    | `nix develop .#ci`             |
| Update registries | `nix flake update`             |
| Search packages   | `nix search nixpkgs <name>`    |
| Show flake info   | `nix flake show`               |
| Reload direnv     | `direnv reload`                |

## Key concepts

### Modularity

Each file has a single responsibility:

- `packages.nix` = what packages exist (aggregation)
- `bun.nix` = which Bun every shell and build runs, while it is ahead of nixpkgs
- `env.nix` = how packages are grouped (purpose)
- `shells.nix` = which shells include which groups (composition)
- `fmt.nix` = how files are formatted
- `pre-commit.nix` = what runs before commits
- `git-hooks.nix` = how those hooks reach every linked worktree
- `.envrc` = watches nix files and loads the default shell

### Composability

Groups are defined once and composed into multiple shells:

```nix
# Define groups once in env.nix
lint = [ pkg1 pkg2 ];
releaser = [ pkg3 pkg4 ];

# Compose differently in shells.nix
default = main ++ lint ++ dev ++ releaser;
ci = lint ++ main;                          # no release tooling
```

### Separation of concerns

- **Package source** (where it comes from) vs **group** (what it is for) vs **shell** (when it
  is available).
- **Formatter** (how to format) vs **hook** (when to run).
- **Definition** (in `nix/`) vs **orchestration** (in `flake.nix`).
- **Default shell** (direnv, `nix develop`) vs **named shells** (`.#ci`, `.#releaser`).

## See also

- [Linting](../linting/index.md) — the hook inventory and how gates run.
- [CI/CD](../ci-cd/index.md) — which shell each pipeline job uses.
- [Taskfile Conventions](../taskfile/index.md) — the task surface that runs inside the shell.
