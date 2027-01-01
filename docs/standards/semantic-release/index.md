---
id: semantic-release
title: Semantic Release
---

# Semantic Release

Versioning is fully automated: commit subjects decide the number, semantic-release stamps it and
tags it, and GoReleaser publishes the artifacts. `.releaserc.yaml` is the single source of truth
for the version calculation and the release commit; nobody edits a version by hand.

## Division of labour

| Concern                                          | Owner            |
| ------------------------------------------------ | ---------------- |
| Version number from commit types                 | semantic-release |
| `Changelog.md` and release-note text             | semantic-release |
| `VERSION`, `packages/cli/package.json` version   | semantic-release |
| The `release: x.y.z` commit and the `vX.Y.Z` tag | semantic-release |
| Binaries, archives, checksums, installer, cask   | GoReleaser       |
| The GitHub Release object itself                 | GoReleaser       |

**`@semantic-release/github` is forbidden in this repository.** GoReleaser creates the GitHub
release when the tag lands, so adding the plugin would produce two publishers racing over one
release. `scripts/validate/cli-contracts.sh release-backup-order` fails the commit if the plugin
reappears ([Contracts](../contracts/README.md)).

## Configuration

`.releaserc.yaml`: `branches: [main]`, `tagFormat: v${version}`, and a plugin chain whose
**order is load-bearing**:

| #   | Plugin                                      | Effect                                                                             |
| --- | ------------------------------------------- | ---------------------------------------------------------------------------------- |
| 1   | `@semantic-release/commit-analyzer`         | `conventionalcommits` preset → next version                                        |
| 2   | `@semantic-release/release-notes-generator` | `conventionalcommits` preset → note text (see below)                               |
| 3   | `@semantic-release/exec`                    | `prepareCmd: ./scripts/release/backup-changelog.sh`                                |
| 4   | `@semantic-release/changelog`               | prepends the new section to `Changelog.md`                                         |
| 5   | `@semantic-release/exec`                    | `changelog-page.sh`: a release with a page in `docs/release-notes/` says that page |
| 6   | `@semantic-release/exec`                    | `prepareCmd: ./scripts/release/bump.sh ${nextRelease.version}`                     |
| 7   | `@semantic-release/git`                     | commits the assets as `release: ${version}` and tags it                            |

Step 3 must precede step 4. `backup-changelog.sh` copies `Changelog.md` to `Changelog.old.md`
_before_ the changelog plugin rewrites it, which is what lets `publish.sh` recover exactly this
version's section later by diffing the two files. Both files are `@semantic-release/git` assets,
alongside `packages/cli/package.json` and `VERSION`.

**The commit's message is only `release: ${version}`, never the notes.** Notes quote commit subjects. One of them with a skip marker (`[skip ci]`) in the
message of the commit a tag points at makes GitHub start nothing for that tag: no build, no cask, no app, and no error. A commit with such a
subject (`fae57bfe8d`) is in the history 5.0.0 releases. `scripts/release/tests/release-commit.test.ts` holds the message to the version.

**A hand-written page is the whole notes.** When `docs/release-notes/<version>.md` exists, `Changelog.md` and the GitHub release say that page and
not the generated list; the app's "What's new" sends the reader to the release. 5.0.0 has one: its list would be about 9,000 lines.

Committing `Changelog.old.md` is not incidental: CD is a separate workflow that checks the tag
out fresh, so the diff basis has to exist in the tagged commit. The `changelog-asset` contract
enforces both halves — the asset in `.releaserc.yaml` and the `--release-notes` flag in
`publish.sh`.

## Pre-releases: `vX.Y.Z-rc.N` from `rebuild/5.0-after`

A clean machine can install 5.0 before 5.0 reaches `main`, without moving anything a Ferretry 4 machine reads. The release is cut by
**pushing a tag** `v5.0.0-rc.N` on a commit of `rebuild/5.0-after` (semantic-release is not involved: it only ever runs on `main`).
The tag runs `cd.yaml` as any release does, with these differences, each proved by `scripts/validate/release-guards.sh`:

| Where                              | What a `-rc.N` tag does differently                                                                                                                                                                                                                                                                                                                                    |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cd.yaml` `main-only`              | the tag must be `vX.Y.Z-rc.N` (no other `-` spelling) and on `origin/rebuild/5.0-after`; every other tag must be on `main`                                                                                                                                                                                                                                             |
| `.goreleaser.yaml`                 | `release.prerelease: auto`: a GitHub **pre-release**, `make_latest: false`; the `ferretry` cask has `skip_upload: auto`; a **held** major (not `scripts/release/everyone-major`) is not `latest` either, uploads no plain cask and is not pushed to Gemfury; `ferretry@4` and `ferretry@5` are written by stable releases of their own major only                      |
| `cd.yaml` `goreleaser`             | after publishing, `gh release view --json isPrerelease` must say true or the run is red                                                                                                                                                                                                                                                                                |
| `cd.yaml` `fury`                   | skipped: no deb/rpm reaches the apt/yum channel that `apt upgrade` reads                                                                                                                                                                                                                                                                                               |
| `cd.yaml` `compile` + `goreleaser` | both pass `FY_RELEASE_TAG=${{ github.ref_name }}`; `scripts/ci/hosted-app-origin.sh` turns an `-rc.N` tag into a **real 5.0 build for the preview app** (that app's origin and release key; passkey and two-minute pairing codes stay on; `FY_TRY_INSTANCE` beside an rc tag is refused), so an rc never links to the production v4 app. Any other tag changes nothing |
| `publish.sh`                       | `bump.sh` stamps the tag's version (`5.0.0-rc.1`) into the binaries; the notes are `docs/release-notes/prerelease.md`; GoReleaser runs with `--skip=validate` because the stamp is uncommitted                                                                                                                                                                         |

**What keeps a Ferretry 4 machine from ever being offered it** (measured 2026-12-09, see the PR that added this section):
v4's two update checks (the `fy daemon update` CLI and the daemon's own check) read GitHub's `releases/latest`, which never names a
pre-release, and both drop a body flagged `prerelease: true` anyway; the v4 newest-tag reader (`parseGitHubNewestTag`,
`protocol/src/lib/daemon-update.ts`) skips every tag containing `-`; the cask, the apt/yum channel and the nix pin are not touched;
and a real GoReleaser run against a fake GitHub API sent `"prerelease": true`, `"make_latest": "false"` and no write under `Casks/`.
A 5.0 pre-release never moves down either: its own check sees latest = 4.x and `isUpdateAvailable` and the updater refuse a lower
version (`packages/plugins/updates/tests/unit/install.test.ts`, `service.test.ts`, `packages/cli/tests/unit/update/updater.test.ts`).

For continuous testing with no tag at all, the rolling `v5-preview` pre-release is published by CI on every green `rebuild/5.0-after` build
([CI/CD, "Rolling preview"](../ci-cd/index.md#rolling-preview)); it is never a `v*.*.*` tag and never starts `cd.yaml`.

Install on the clean machine (`TAG` is the pre-release's tag; the installer verifies `checksums.txt`):

```bash
curl -fsSL https://github.com/kirinnee/ferretry/releases/download/TAG/install.sh | VERSION=TAG bash
```

Cutting one is a person's act: `git tag v5.0.0-rc.1 <commit on rebuild/5.0-after> && git push origin v5.0.0-rc.1` (agents never push tags).
The macOS smoke job still gates the release, and the owner's `MACOS_SMOKE=skip` switch never skips it for a pre-release (`compile`, `smoke-darwin` and `goreleaser` read the `-` in the tag, so an rc is never published with its darwin binary unproven). The `sign` job does not run for a pre-release either: code from an unprotected branch must never reach `DAEMON_RELEASE_SIGNING_KEY`. A pre-release
does not self-update to the next one (its update check reads the stable line): run the install line again with the new tag.

## Release notes

The note text is what a person reads: `Changelog.md`, the GitHub release body and the app's
**What's new** page (Settings → About). It lists three sections, in this order, one line per change
with its PR link:

```
### Features      feat
### Fixes         fix
### Performance   perf
```

A `revert` adds a **Reverts** section and a breaking change adds **⚠ BREAKING CHANGES**. Every other
type (`docs`, `chore`, `refactor`, `test`, `build`, `ci`, `dep`, `config`, `amend`), the `release:` commit
and subjects that are not conventional commits at all (GoReleaser's "Brew cask update …") stay out.
The section names and hidden types are `presetConfig.types` in `.releaserc.yaml`, on the notes
plugin only.

**`conventional-changelog-conventionalcommits` must stay on the 9.x line.** `release-notes-generator`
14.x renders with the Handlebars writer (`conventional-changelog-writer` 8.x); the preset's 10.x line
returns function templates that writer silently ignores, so every release rendered as a bare version
header and Changelog.md, the GitHub release and the in-app page were empty for 460 releases. Upgrade the
preset only together with a notes generator that drives function templates. The
`release-notes-render` contract renders sample commits through the real configuration and fails if
the notes come out empty.

### The in-app page

The PWA reads `Changelog.md` at build time: `vite.config.ts` stamps the newest 40 sections into
`__FY_CHANGELOG__`, and `packages/pwa/src/lib/changelog.ts` parses them (no run-time fetch, so the
page works offline and always matches the build). The parser depends on the format above — a
`## [version](compare-link) (date)` heading, `###` group titles, and `* **scope:** subject ([#PR](…))
([hash](…))` bullets — so changing the notes layout means changing that parser and its test
(`packages/pwa/tests/unit/changelog.test.ts` parses the whole real file and fails on an unreadable
heading).

The page is written for people using the app, so it reads the file with two small rules: every line starts
with a capital, and a line scoped `test`, `ci` or `build` is left out (`Changelog.md` and the GitHub
release keep it).

### Rebuilding history

`bun scripts/release/backfill-changelog.ts --write` re-renders every section of `Changelog.md` from the
tags with the live configuration (dates and headers are kept). `scripts/release/backfill-release-notes.sh`
copies those sections onto the already-published GitHub releases; it is a dry run unless `--apply`
is passed, and is for the owner to run because it edits public releases. Neither knows the hand-written pages: after `--write`,
put the section of a release with a page (`docs/release-notes/<version>.md`, 5.0.0 is one) back.

## Scripts

| Script                                | Role                                                                     |
| ------------------------------------- | ------------------------------------------------------------------------ |
| `scripts/release/backup-changelog.sh` | snapshots `Changelog.md` → `Changelog.old.md` (or creates it empty)      |
| `scripts/release/bump.sh <version>`   | stamps `packages/cli/package.json` and `VERSION`                         |
| `scripts/ci/release.sh`               | the workflow entry point: setup, disable git hooks, run semantic-release |
| `scripts/release/publish.sh`          | GoReleaser side: compile, package, publish, release notes                |
| `scripts/release/fury.sh [dist]`      | Gemfury push of the deb/rpm packages, in parallel (CD's `fury` job)      |

`bump.sh` restores both version-bearing files from `HEAD` before writing, so a re-run or a
partly dirty tree cannot compound a version. It strips a leading `v`, so the file contents are
plain semver while the tag keeps its `v` prefix.

`scripts/ci/release.sh` runs semantic-release with **no git hooks at all**: the automated
`release: x.y.z` commit must not be blocked by, or reformatted by, the local hooks
([Linting](../linting/index.md)). It deletes `.git/hooks/*` and, because `scripts/ci/setup.sh` has already
pointed `core.hooksPath` at the repo's hooks (so deleting alone left the full pre-commit gate set running on a
commit that touches only generated assets: **100 s**, measured 2026-11-16), exports
`GIT_CONFIG_COUNT`/`GIT_CONFIG_KEY_n=core.hooksPath`/`GIT_CONFIG_VALUE_n=/dev/null`. That is command-scope
config, which outranks repo, worktree and global files; an inherited `GIT_CONFIG_COUNT` is extended.
`packages/cli/tests/integration/release-script.test.ts` proves a hook in the configured hooks path does not run.

## Pipeline

1. `CI` passes on `main` ([CI/CD](../ci-cd/index.md)).
2. `release.yaml` starts via `workflow_run`, in the `release` concurrency group, authenticated
   with a PAT — a tag pushed with the default `GITHUB_TOKEN` would not trigger CD.
3. `nix develop .#ci -c ./scripts/ci/release.sh` runs semantic-release, which computes the
   version, rewrites the changelog, stamps the version files, commits, and pushes the `vX.Y.Z`
   tag.
4. The tag fires `cd.yaml`, which first proves the darwin-arm64 binary on a macOS runner (required, re-queued
   up to 3 times if GitHub has no runner; see [CI/CD](../ci-cd/index.md#macos-runner-shortage); with the
   owner's `MACOS_SMOKE=skip` switch both the smoke and the `compile` that feeds it are skipped, except for a `-` pre-release tag, which always runs both), then runs
   `nix develop .#releaser -c ./scripts/release/publish.sh`. After it, `sign` and `fury` (Gemfury) run as
   separate jobs; neither blocks the other nor the GitHub release.
5. `publish.sh` compiles the standalone binaries into `prebuilt/` (it survives GoReleaser's
   `--clean`), diffs `Changelog.md` against `Changelog.old.md` into `IncrementalChangelog.md`,
   and hands that to `goreleaser release --release-notes`. It does not push to Gemfury. Before the compile it stops a stable tag that
   is not VERSION and both stamped manifests. Just before GoReleaser it looks once at `origin/main` and the tags: when a higher stable tag of the
   same major is on main, the release is **overtaken**; it still publishes its page and files, but moves no shared channel (not `latest`, no cask, no apt/dnf).
   A re-run runs the OLD tag's own workflow and `publish.sh`, so it is harmless for the channels only as a **full** re-run of a release that
   carries this guard and was overtaken inside its own major. **Never re-run** a release made before this guard (every 4.x up to now) once 5.x is out,
   nor the apt/dnf job alone (it reuses the old answer): either would put the plain cask, `ferretry@4` or apt/dnf back. Make a new release instead.
   What stays open is the short time between that look and GoReleaser's cask commit,
   and the apt/dnf push after it: CD is not serialised (a GitHub concurrency group would drop a waiting run when a third arrives).

A no-release cycle simply stops after step 3 with no tag, and CD never runs.

### A push that lands mid-release

`@semantic-release/git` pushes the release commit to `main` before the tag exists, so anything that
reached `main` after the run checked it out gets that push rejected ("fetch first") with nothing
tagged. `scripts/ci/release.sh` reads what landed against CI's own `paths-ignore`. When only ignored
files landed (CD's cask commit, a release stamp), no CI run, and so no Release, will follow, and it
releases again from the new head, at most three times. When code landed, that commit's own CI run
releases it, so this run stops green with a notice rather than ship code no CI run has passed.

## The day 5.0 is merged to `main`

Goal: a Ferretry 4 user notices nothing, and a person who asks for 5.0 gets 5.0. The pieces that hold version 4
(held channels, the cask `ferretry@5`, no deploy on the merge) are separate pull requests and must be in the 5.0 tree first.

### Before the day: two owner acts

1. **The release key for standalone updates: done 2026-12-24** ([updating.md](../../updating.md), "The release key"). The secret stands in the environment `daemon-release`, its public half in the 5.0 tree. The tree with that public half must be the one 5.0.0 is released from, or the job `Sign daemon release` is red. A version 4 release made from now on has that red job too (its list is empty); its files are published all the same.
   **On the day, tell nobody to run `fy update` before that job is green.** Only a run of a release tag can read the secret, so this is its first real use. When the secret and the list do not match, the job stops with "the signing key's public half is not listed", nothing is signed, and a standalone install answers that nothing was changed. Cure: a new key as in [updating.md](../../updating.md) and a new release; the list is part of the build, so running the job again does not help.
   **There is no copy of the key.** If the secret is lost, every person with a standalone install must run the install line once.
2. **Let the two GitHub environments accept the release tags `v*.*.*`, before the merge:** run `scripts/local/setup-pwa-release-v5.sh --rules-only`. It only sets the deployment rules of `pwa-release-v5` and `pwa-deploy-v5`: no key, no secret, no prompt, and it is safe to repeat (`--dry-run` shows what it would do and calls nothing). Without it, the app run of 5.0.0 stops at the environment gate: the run is red and the old app stays.
   To see that it is done, read the rules (read-only): `gh api repos/kirinnee/ferretry/environments/pwa-release-v5/deployment-branch-policies --jq '.branch_policies[] | "\(.type) \(.name)"'`, and the same for `pwa-deploy-v5`. Each must list the tag rule `v*.*.*`, beside the branch `rebuild/preview`. (The script change that adds the tag rule is part G, which must be in the tree you run it from.)

### Seen on real machines before the day

Nothing here was published: GitHub runners and containers, with the files 5.0.0 would have.

| What                                                                                                            | State                                                                                                                                                                                                                                                                                                                                           |
| --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Homebrew, 5 held, `ferretry@5` in the tap: `brew upgrade`                                                       | Seen on a Mac, 2026-12-24: 4.297.4 stays.                                                                                                                                                                                                                                                                                                       |
| Homebrew, the plain cask at 5.0.0: `brew upgrade` over a running version 4                                      | Seen on a Mac, 2026-12-24 ([run](https://github.com/kirinnee/ferretry/actions/runs/51650895771)): Homebrew takes 4 away, the cask's check stops 5, Homebrew puts 4.297.4 back; the daemon is the same process, its folder is unchanged; `brew upgrade` ends with exit 1 every time.                                                             |
| Homebrew's install line for a new person                                                                        | Seen on a Mac, 2026-12-24 ([run](https://github.com/kirinnee/ferretry/actions/runs/51659886658)): the short name is **refused** (untrusted tap), the full name `kirinnee/ferretry/ferretry@5` is what every line must say.                                                                                                                      |
| Homebrew, `ferretry@5` on purpose beside version 4                                                              | Seen on a Mac, 2026-12-24 ([run](https://github.com/kirinnee/ferretry/actions/runs/51662245464)): refused, the two casks conflict; 4 stays. After `brew uninstall` of 4 with its folder still there: 5 refuses, the folder is untouched, and the person has **no `fy`** until `ferretry@4` is back (that line works; the refusal now names it). |
| Homebrew, the 4-to-5 page's steps, there and back                                                               | Seen on a Mac, 2026-12-24 (same run): 5.0.0 starts empty; back on 4.297.4 the old folder serves again. **Not tried:** the computer's restart (the daemon's process was ended instead) and ferrets with open terminals.                                                                                                                          |
| First start on a Mac                                                                                            | Six counted starts came up within 8 seconds. A Mac **without tmux** ([run](https://github.com/kirinnee/ferretry/actions/runs/51679365085)): 5.0.0 serves; `fy setup` and `fy doctor` name tmux and the command that installs it. Version 4 does not start there; its page installs tmux first.                                                  |
| Linux on ARM, the deb and the install line, there and back                                                      | Seen, 2026-12-24.                                                                                                                                                                                                                                                                                                                               |
| The rpm on Fedora, there and back                                                                               | Seen on Fedora 45, 2026-12-25 ([run](https://github.com/kirinnee/ferretry/actions/runs/51817253825)): the first install by rpm and by the install line, two real restarts each, the ferret comes back with its conversation. Over a version 4 rpm it refuses and 4 stays (2026-12-24). **Not tried:** an update from an older 5.x rpm.          |
| `fy update` between two made-up 5.x releases                                                                    | Seen for the install line, 2026-12-25: 5.0.0 to 5.0.1 on a real machine by the app's button, signed files (the typed command starts the same updater, not tried by itself). **Open:** Homebrew, deb and rpm, and a plain Nix profile.                                                                                                           |
| The Get started page built with `FY_RELEASE_TAG=v5.0.0`: release install lines, Homebrew shown, no "Test build" | Seen, 2026-12-24: the installer of v5.0.0, the full Homebrew name, no preview words.                                                                                                                                                                                                                                                            |

The plain cask stays on version 4 and 5 comes only as `ferretry@5` (leads' pick, 2026-12-24; the owner is asked).

### Steps

| #   | Who          | Step                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| --- | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Owner        | Say "go". From now **nobody else merges to `main`** until step 9 is done.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 2   | Release lead | Cut the branch for `main` from the **head of `rebuild/preview`**. The live app's commit must be an ancestor of it (the app's deploy refuses anything that is not a descendant). Its tree must equal `rebuild/5.0-after`. **From here until the app of 5.0.0 is live, nobody moves `rebuild/preview`, and the automatic preview rebuild is off**: the release's app must descend from the live app, and a slot that moved after step 5 turns the app run of 5.0.0 red.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 3   | Release lead | `git merge -s ours --no-commit origin/main`, then `git checkout origin/main -- Casks/`, then commit. One **merge** commit: its tree is 5.0's, except `Casks/`, which is exactly `main`'s. Push it and open the pull request to `main`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 4   | Release lead | Wait until the pull request's own CI is **green**.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 5   | Release lead | **Immediately before the merge, every time:** run `scripts/release/merge-check.sh <the pull request's exact head>`. Every line must say OK. It fetches `origin/main` and `origin/rebuild/5.0-after` itself, proves the live app record with its signature, and prints the shas it used. Any failure: stop. If `main` or the head is not what the check printed, or moved since: **back to step 2**.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 6   | Owner        | Merge it with **"Create a merge commit"**, never a squash (a squash drops the history that makes the live app's commit an ancestor). If somebody merged anything else first, **start again at step 2**: GitHub would make a tree nobody checked. Keep the message GitHub proposes; a skip marker (`[skip ci]`) in it means no CI and so no release.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 7   | Nobody       | Do not hand-deploy anything. The merge **itself** deploys nothing: no Pages workflow, no relay deploy. The release that follows publishes 5.0, and the 5.0 app then follows that release.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 8   | Release lead | Watch CI on `main`: it must be **green**, because the release only starts from it. A red CI on `main` means **no release**, and the freeze goes on until it is fixed. Then wait for the release commit (`release: x.y.z`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 9   | Release lead | Wait for the tag `v5.0.0`. **Five minutes later, look that it really started something:** `gh run list --event push --branch v5.0.0` must show the release workflow (CD) and the app's. An empty list means nothing was started. Ask why first: `git fetch origin tag v5.0.0 && git log -1 --format=%B v5.0.0` must print `release: 5.0.0` and nothing else (an error means you have not looked yet). **It holds a marker such as `[skip ci]`:** 5.0.0 will never be built; make 5.0.1, with a page of its own in `docs/release-notes/`. **It is only that line:** do not make 5.0.1. Look at GitHub's status page, then send the tag anew, with your own GitHub sign-in and only while the run list is still empty and there is no release page v5.0.0: `git push origin :refs/tags/v5.0.0`, then `git push origin refs/tags/v5.0.0` (a second push without the first line does nothing). Look at the run list again. Then wait for CD to finish **green**, and see `v5.0.0`'s files and `Casks/ferretry@5.rb`. Only then may other merges resume: a second release that overtakes 5.0.0 would leave `ferretry@5` unwritten for 5.0.0. A **red** CD: the freeze stays. The freeze also needs the **app run of the tag green**: `scripts/ci/check-served-app.sh` says the served app is the signed release of that commit. If that run is red, follow "When the app of a release did not go live" in [pwa-release-signing.md](../../pwa-release-signing.md); the freeze (and the `rebuild/preview` freeze) stays. |
| 10  | Release lead | Look at everything under "What to look at afterwards".                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

Step 2 cuts from the **slot's head, not from `rebuild/5.0-after`**. On purpose: the slot has a merge commit of its own, so `merge-check.sh` says "NOT an ancestor" for `rebuild/5.0-after` itself. That is expected; do not "repair" it.

Why `Casks/` from `main`: the cask files on the 5.0 tree say an older 4.x than `main`'s. Homebrew calls a cask
outdated when the version is _different_, so old files on `main` would send version 4 users **back** on the next `brew upgrade`.

After 5.0.0, **never re-run the release workflow (CD) of a 4.x release made before this guard**: it runs the OLD workflow and would put the plain cask, `ferretry@4` and apt/dnf back. Make a new release instead.

### From v5.0.0 on, the test app gets no updates of its own

`https://ferretry-v5.pages.dev` is one address. Until the tag `v5.0.0` exists it shows the test build. From that tag on it belongs to the release, and only a stable 5.x release moves it.

- **A push to `rebuild/preview` then deploys nothing.** The run stays green, `Deploy PWA` is skipped, and the job "Does this ref feed the preview" says: "the tag v5.0.0 (major 5, the app's major is 5) exists: the app at this address follows its release, so a push to rebuild/preview deploys nothing".
- **An automatic preview rebuild that waits for `Deploy PWA` reads "skipped" as a failed deploy.** Nothing failed. It must stop there and leave the daemon alone. Keep it off (it is off since step 2); do not switch it on again after the release.
- **Move the test machine to the release soon after 5.0.0.** 5.0.0 is cut from the code that machine runs, so it goes on working. The first later 5.x release with changed contracts would ask it to reload for an app it does not fit.
- **Computers that follow the test build take the release by themselves.** The app's run of the tag puts the release's files on the page `v5-preview`: `fy update` and the button take them ([Updating](../../updating.md#from-the-preview-to-the-release)).
- **A Nix computer follows the branch, not the page.** Once the tag's app run is green, move `rebuild/preview` to the release's commit: `git push origin v5.0.0^{commit}:refs/heads/rebuild/preview` (a fast-forward; a job's token may not do it). That push deploys nothing. Such an entry goes on following the branch: repeat it for each later 5.x release, or have it installed anew from `main`.
- A test build that goes on beside the release needs an address of its own. That is not built yet.

### The newest version 4

Three places send a person to one version 4 release by its number: `FOUR_RELEASE` in `packages/cli/src/adapters/daemon/foreign-home.ts` (what `fy` prints), the
[4-to-5 page](../../migration/v4-to-v5-prompt.md) and the release page of 5.0.0. When a newer 4.x is out before the merge, name it in all three: a row fails when they differ.

### What to look at afterwards

Only after step 9, so a good-looking version 4 channel cannot hide a release that never came:

1. GitHub has the release `v5.0.0` with its files, and `Casks/ferretry@5.rb` is on `main`.
2. GitHub's latest release is **not** 5.x (still the newest 4.x until the later switch).
3. The plain cask `Casks/ferretry.rb` on `main` still says a 4.x version.
4. Nothing 5.x was pushed to Gemfury: apt and dnf still offer 4.x.
5. The version 4 app (`https://ferretry.pages.dev`) still serves the newest 4.x.
6. The 5.0 app (the address below) serves the matching release once it has been published; the app follows releases through its own workflow.
7. Right after the merge, signed out: [the 4-to-5 page](https://github.com/kirinnee/ferretry/blob/main/docs/migration/v4-to-v5-prompt.md) opens. Version 4 and every refusal of 5.0 link it, and it answers 404 until then.

### The later switch for everybody

The switch is one line, in `scripts/release/everyone-major`: `4` to `5`, as a `feat(release):` pull request the owner merges. The next release then goes everywhere.

**NOT before the owner has decided how version 4 people are asked.** With that line at 5, an ordinary `brew` or `apt` upgrade replaces their version 4 by a 5.0 that starts empty. Lead's pick (2026-12-23): nobody on version 4 is ever moved by an ordinary upgrade, and 5 keeps a package name of its own everywhere. Until then the line stays 4.

### Scheduled workflows start on the merge

GitHub fires a `schedule` only from the default branch, so the day 5.0 is on `main`, these start by themselves (read at the 5.0 base: two files have a `schedule:`):

- `int-after.yaml`: the nightly full tests, every day at **3 AM Pacific in winter (PST), 4 AM in summer (PDT)** (cron `0 11 * * *`, UTC). A red night opens or comments on one issue ("Nightly full CI red"); a green night closes it. Until now the lane lead dispatched it by hand.
- `realworld.yaml`: the timing, memory and rate tier, every day at **1:17 AM Pacific in winter, 2:17 AM in summer** (cron `17 9 * * *`). A red run files or updates an issue. It is advisory and gates nothing.

Neither publishes a release. `int-after.yaml` has `contents: read`, and its `preview` job (the only thing that can publish, the rolling pre-release) runs only when the ref is `rebuild/5.0-after`, which a schedule on `main` is not. `realworld.yaml` has `contents: read` and `issues: write`. Releases still start only from the CI workflow on `main`. Read, not run.

### The hosted relay after the merge

The relay is deployed **by hand only** (a manual run of `relay-hosted.yaml`). A deploy drops every connection; they come back, and the protocol promises no upper bound on how fast. By reading, the wire is the same for version 4 and 5.
One stored name did change: `tunnel:retired:` became `tunnel:deleting:`, so a tunnel that was waiting for deletion is forgotten by the new Worker.
**Deploy only a commit whose Worker reads both names** (`hosted-tunnel-control.ts`), and always start a **new** run: never re-run an old deploy run. Read, not run.

### The app's signing key

Who holds the 5.0 app's signing key, and what protects it, is in [pwa-release-signing.md](../../pwa-release-signing.md).

### The app's address

The 5.0 app is at `https://ferretry-v5.pages.dev`, and keeps it for now. This is the **one** place on this sheet that names it: if that changes, change only this paragraph.
`merge-check.sh` does not hold the address either: it reads it from the commit it checks (`preview_origin` in `scripts/ci/hosted-app-origin.sh`),
so it asks the address the app is deployed to today. After this address is the source's default, the check follows it without an edit.
Because the app refuses a machine whose core contract differs, the address may only follow releases after 5.0.0.

## Acceptance gate

```bash
./scripts/release/publish.sh --snapshot
```

This is the offline test for any release-machinery change: it compiles, packages, and builds
every artifact into `dist/` with publishing skipped, requires no tokens, and asserts the
artifacts it expects. Run it before touching `.goreleaser.yaml`, `.releaserc.yaml`, or anything
under `scripts/release/`.

To see what the version calculation would do without releasing:

```bash
./node_modules/.bin/semantic-release --dry-run --no-ci
```

## Rules

- Never hand-edit `Changelog.md`, `Changelog.old.md`, `VERSION`, or the CLI package version (regenerate
  history with `backfill-changelog.ts`).
  Prettier deliberately skips the changelog files so formatting never churns a release commit.
- Never add `@semantic-release/github`.
- Never reorder the plugin chain; the backup-before-changelog order is a contract.
- Version-relevant behavior comes from commit subjects only — see
  [Conventional Commits](../conventional-commits/index.md).
