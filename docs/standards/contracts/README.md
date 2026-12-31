---
id: contracts
title: Contracts
---

# Contracts

A contract is a repository invariant that is checked mechanically instead of remembered. They
live in `scripts/validate/` and run from pre-commit, so breaking one fails the commit that broke
it rather than the release three weeks later.

Contracts exist for facts that are true across several files at once — a name that must match in
five places, a plugin order that must not change, a checksum step that must not disappear. If an
invariant fits in one file, a type or a test is the better home for it.

This page is the list of gates. The rule they enforce — where a fact two programs must agree on is
allowed to be defined, and why a second definition fails silently — is
[Fact Ownership](../fact-ownership/index.md). Read that first when deciding whether a new invariant
deserves a contract at all.

`conflict-markers.sh` is the one that is about EVERY file rather than a relationship between several,
and it earns its place for the reason above turned inside out: no type and no test can own it, because
the artefact it refuses is not code. `docs/grants.md` reached `main` carrying three markers behind
eleven green checks — one of them rewritten by treefmt into valid Markdown, so the formatter had
laundered a defect into something every gate was right to pass.

## Validators

| Script                       | Runs as                                                                                                        | Enforces                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `action-pins.sh`             | `a-action-pins-trusted`, `…-non-trusted`                                                                       | GitHub Action pinning policy                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `bun-deps-hash.sh`           | `a-bun-deps-hash`                                                                                              | `nix/bun-deps.hashes.d/<digest>` records a dependency hash for the current Bun install inputs: a missing file fails in seconds, with the fix command, not ten minutes into the Nix build                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `cli-contracts.sh`           | `a-cli-contracts`                                                                                              | the 16 workspace/CLI/release contracts below                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `commit-msg.sh`              | `a-commit-msg` (`commit-msg` stage)                                                                            | conventional commit subjects                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `conflict-markers.sh`        | `a-conflict-markers`                                                                                           | marker shapes occur only in explicitly declared teaching docs                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `contract-registry.sh`       | `a-contract-registry`                                                                                          | executable, documented and wired contract inventories agree                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `devshell-inputs.sh`         | `a-devshell-inputs`                                                                                            | the devshell evaluates to the same derivation from the small input folder as from the repository, so its one input list is complete                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `doc-paths.sh`               | `a-doc-paths`                                                                                                  | every repository path `docs/fy-render.md` and `docs/reference-standard.md` name is tracked (`git ls-files`), so a moved or deleted file cannot leave an instruction that points at nothing                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `executable-shells.sh`       | `a-enforce-exec`                                                                                               | every tracked `*.sh` (and the host firewall script) is executable                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `fetch-binding.sh`           | `a-fetch-binding`                                                                                              | no unbound `fetch` builtin is stored, and no PWA network call skips the carrier                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `hosted-app-origin.sh`       | `a-hosted-app-origin`                                                                                          | the hosted app's origin has one owner and every build route (app, daemon, release, signing) asks one script for it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `macos-policy.sh`            | `a-macos-policy`                                                                                               | the darwin smoke is advisory on PRs, required and retried on main and a tag; free `macos-15` only                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `no-fy-render-in-docs.sh`    | `a-no-fy-render-in-docs`                                                                                       | `fy-render` fence openers appear only in their three teaching files                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `no-owner-dates.sh`          | `a-no-owner-dates`                                                                                             | no comment or document line gives who said it and when; a list of files still to rewrite only gets shorter                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `lazy-component-copies.sh`   | `a-lazy-component-copies`                                                                                      | every `packages/*/*/app/lazy.ts` is byte-identical: one copied helper that suspends through React `use()`, never a thrown promise                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `no-legacy-state.sh`         | `a-no-legacy-state`                                                                                            | package code names no legacy state, and package source no owner fleet wrapper                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `no-accent-side-bar.sh`      | `a-no-accent-side-bar`                                                                                         | no stylesheet draws a 2-6px accent bar down the side of a selected or current item (inset shadow, side border or `::before` strip); a ledger lists the style files an open unit still owns                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `no-closed-harness.sh`       | `a-no-closed-harness`                                                                                          | a closed `'claude' \| 'codex'` set, a `KnownHarnessKey` or a harness-named `=== 'codex'` outside packages/plugins/claude-code and codex is a violation; `no-closed-harness.ts` counts by syntax over the whole file (any quote style, split lines, trailing commas, every occurrence); `no-closed-harness-allowlist.txt` lists today's rows (`path::kind=N`, exact both ways, and never above the base ledger `FY_CHECK_BASE`: no new row, no higher count; a part of runtimes plan U4b deletes its own); a third harness is read through `HarnessKey` and `harnessFacts` and refused by name, never handed Claude's behaviour                                     |
| `no-harness-literal.sh`      | `a-no-harness-literal`                                                                                         | no 'claude' or 'codex' string literal in packages/plugins/runtimes/daemon outside lib/harness-kind.ts, lib/account/schema.ts, lib/account/halves.ts and lib/config.ts: what a harness does there is its plugin's `RuntimesHarnessKit`; `no-harness-literal.ts` reads TypeScript syntax (comments and regular expressions skipped, templates read as text and `${}` code, to any depth); `no-harness-literal-remaining.txt` is a named list of what E-276 has not moved yet (`path::N`, exact both ways, never above the base list `FY_CHECK_BASE`, and never beyond `PINNED`, the four approved 17b rows: no new row, no higher count, even when the code matches) |
| `no-stray-spinner.sh`        | `a-no-stray-spinner`                                                                                           | no browser source draws a turning icon with `animate-spin`; a busy mark is the shared `<Spinner>` (themed, and a wait is gated by the one 300 ms loader threshold)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `no-pattern-kill.sh`         | `a-no-pattern-kill`                                                                                            | no test tree kills processes by pattern (`pkill`, `killall`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `settle-before-match.sh`     | `a-settle-before-match`                                                                                        | a test file that runs cases concurrently hands `.rejects` / `.resolves` only a promise that went through `settled()` (`@ferretry/kernel/testing`): Bun 1.4.4 loses a child's pipe close inside those matchers; `settle-before-match.allow` names files another change makes serial; goes with the Bun 1.5.0 bump                                                                                                                                                                                                                                                                                                                                                   |
| `integration-fixed-ports.sh` | `a-integration-fixed-ports`                                                                                    | no integration or SIT test names a fixed port (7430-7499, 7600-7699, or a literal listener port); serve on port 0 and read it back                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `no-outset-focus.sh`         | `a-no-outset-focus`                                                                                            | no outward `outline-offset` in `packages/**/*.css`; a focus ring is drawn inside its control so no overflow ancestor cuts it (reports until r11-3's gate flips it to fail)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `no-native-select.sh`        | `a-no-native-select`                                                                                           | no browser `<select>` in product code; every list choice is a `SelectBox`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `no-sync-io.sh`              | `a-no-sync-io`                                                                                                 | daemon code holds exactly the synchronous file calls its ledger declares, each with its reason                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `no-unbounded.sh`            | `a-no-unbounded`                                                                                               | daemon code holds exactly the reads that grow with history its ledger declares: a whole-store walk, a whole-file read, a json state def with no `maxBytes`, a sqlite SELECT with no LIMIT, a non-GET route (a key it cannot read counts as one; `memberRoute` writes are a declared gap) declared with neither `idempotent` nor `naturallyIdempotent` (and any route declaring both is refused outright) (`no-unbounded.ts` reads syntax; each package's `unbounded-ledger.txt` is exact both ways and holds only its own files' lines); `scripts/test/scale-home` seeds the 10k-ferret, 8,400-task, 66k-transcript home the scale acceptances use                 |
| `no-raw-yaml.sh`             | `a-no-raw-yaml`                                                                                                | product code and testing/ support parse YAML only via the shared bounded reader (`@ferretry/std/yaml`); a syntax-tree walk finds aliases, destructures, any loader, run-time paths, .yaml loads, laundering via a ledgered export; files, parsing exports, callers are ledger lines with a reason, exact both ways                                                                                                                                                                                                                                                                                                                                                 |
| `pending-tags.sh`            | `a-pending-tags`                                                                                               | every `@pending` (a ≥3-word gap of a pending port), `@public` (a kept row of its own package, a surface, or in the app shell/CLI a § ref or existing docs path) and knip `ignore` (glob keys resolved, each matching subsystem pending); other keep-alive knip keys need a reason (`ALLOWED_KNIP` for the root configs, the package's own `allowed` object in `<package>/knip.json` for its settings); a package key in a root knip config, a root `knip.json` or a part file outside a package folder fails                                                                                                                                                       |
| `pages-config.sh`            | `a-pages-config`, `task test:gate`                                                                             | the PWA build and Pages deployment publish the same directory                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `pre-push-fresh.sh`          | `a-pre-push-fresh` (`pre-push` stage)                                                                          | a pushed branch contains its base's tip; `FY_ALLOW_BEHIND_PUSH=1` pushes anyway                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `no-home-content.sh`         | `a-no-home-content`, `a-no-home-content-msg` (`commit-msg` stage), `a-no-home-content-push` (`pre-push` stage) | no ADDED line equals a line of the person's own files (agent instructions, settings, hooks, shell start files); in memory only, names the file and line, never the line                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `pinned-toolchain.sh`        | `task test:gate`, `build-pwa.sh`                                                                               | `node` and `bun` resolve inside `/nix/store`, never to the runner image                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `release-guards.sh`          | `a-release-guards`                                                                                             | only main can tag, publish a release, touch Casks/ or run semantic-release; the 5.0 preview deploys from rebuild/preview alone                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `relay-config.sh`            | `a-relay-config`, `task test:gate`                                                                             | relay code, bindings, discovery and deployment agree                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `rebuild-checks.sh`          | `a-rebuild-checks`                                                                                             | the Ferretry 5.0 checks (redesign §7.9) through their one entry, `scripts/gen/check.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `unit-budgets.sh`            | `a-unit-budgets`                                                                                               | no speed or size budget in the unit tier (perf tier owns them); `config/perf-pending.txt` only shrinks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `test-tiers.sh`              | `a-test-tiers`, `task test:gate`                                                                               | tier placement and budgets, complete groups, Quick/Full events and exact-head verdict, run-all failure reporting                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `job-ceilings.sh`            | `a-job-ceilings`                                                                                               | every workflow job states `timeout-minutes`, a whole number from 1 to 60                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `typecheck.sh`               | `typecheck`                                                                                                    | every workspace package participates in the TypeScript build                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `try-instance.sh`            | `a-try-instance`                                                                                               | the try-build switch (two-hour pairing codes, no passkey, a red banner) is set by the try and preview DAEMON builds and by no release, hosted-app, nix or CI route                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

### `unwired-seams` (a 5.0 check)

`scripts/validate/unwired-seams.ts` runs inside `rebuild-checks.sh` through `scripts/gen/check.ts`. It finds what a
manifest OFFERS and nothing wires: a hook with no taker (or one key of a closed key set with none), a hook the
offerer's own daemon code never reads, a port nothing reaches (no other plugin, no kernel bind, and no route path
named by its own app or cli half), and an unbound seam in daemon code (`unbound(`, `notBuilt*`, a hard-coded
`const x: T | undefined = undefined;`). Each is wired or listed as an `unwired/<slug>.json` file in a `ports-pending/` folder (its owning package's, or the root's when no package owns it) with a
`&F<digits>` task and one sentence on what the owner loses. The list only shrinks against the base ref, and an entry
that is stale or names something that does not exist is a finding.

Hook wiring lives in `nix/pre-commit.nix` — see [Linting](../linting/index.md).

### The pending ledger: one file per open line

`ports-pending`, `pending-tags`, `unwired-seams`, `after-merge` and `vocabulary` read ledgers that agents close in parallel,
so each open line is its own file and closing it is a deletion:

- **Close a line:** `git rm packages/<core|plugins>/<id>/ports-pending/<slug>.txt` in the branch that closes it (and
  delete or wire any code `@pending <id>/<slug>` tag that named it).
- **Add a line:** a new `<slug>.txt` in the same folder: the body is the line text, `[scope]` tag first, one line, one
  trailing newline. The slug is the GAP(...) tag plus two or three words. Adding is rare: the list only shrinks against the
  base, so a plugin that holds no gap in the base cannot gain one.
- **Count:** `ls packages/*/*/ports-pending/*.txt | wc -l`. No index file exists; nobody edits one.
- `vocabulary` keeps `<scope>/vocabulary-pending/<name>-<hash>.txt`, one per remaining hit of the old word: fix the
  sentence, then `git rm` its file (the check names it). The hash is of the line with the word masked, not of its path.

The rule and the layout live in `scripts/gen/lib/pending-files.ts`.

## Workspace, CLI, and release contracts

`scripts/validate/cli-contracts.sh <name>` runs one contract; `all` runs every one. Each derives
the PRODUCT name from the root `package.json` and the BINARY name from the CLI package's `bin`
key first, so the checks survive a rename ([Architecture](../architecture/index.md)).

| Contract                   | What it guarantees                                                                                                                                                                                                                                         |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `arch`                     | the CLI entry and terminal adapter exist, and every package's `src/lib/` contains no terminal IO (`console.*`, `process.*`, chalk/ora/cli-progress/inquirer) and no imports from `adapters/`                                                               |
| `workspace-package-scopes` | every non-CLI workspace package is named `@<PRODUCT>/<directory>`; the load-bearing CLI name remains equal to its `bin` key                                                                                                                                |
| `name-single-source`       | the Taskfile and the compile/shim/smoke scripts derive the binary name from `bin`, and every static file that must spell a name out (GoReleaser, cask, `go.mod`, installer) agrees with its source of truth                                                |
| `repo-owner-single-source` | the root `package.json` `repository` is the one source of the GitHub owner and slug: the installer, cask, GoReleaser and `RELEASE_OWNER` agree with it, and no file spells another owner on this repository's name (`scripts/local/move-repo.sh` moves it) |
| `release-backup-order`     | the first `@semantic-release/exec` step is the changelog backup, and `@semantic-release/github` is absent                                                                                                                                                  |
| `changelog-asset`          | `Changelog.old.md` is committed by the release commit and `publish.sh` passes `--release-notes ./IncrementalChangelog.md`                                                                                                                                  |
| `release-notes-render`     | the notes configuration lists a feature and a fix, and leaves chores and non-conventional subjects out (`backfill-changelog.ts --check`)                                                                                                                   |
| `release-artifacts`        | GoReleaser produces archives and a checksum file, and ships `install.sh` as a release extra file                                                                                                                                                           |
| `homebrew-cask`            | the cask is named after the product, installs the binary, targets `Casks/` in this repository, and strips the macOS quarantine attribute post-install                                                                                                      |
| `installer-checksum`       | `install.sh` downloads `checksums.txt` and verifies it (`sha256sum -c` / `shasum -a 256`) before installing                                                                                                                                                |
| `installer-timeouts`       | every `curl` in `scripts/release/` carries `--connect-timeout` and `--max-time`                                                                                                                                                                            |
| `installation-parity`      | the archive naming, the installer, `INSTALLATION.md` and the `/get-started` page describe the same artifacts and commands — docs cannot drift from what is published                                                                                       |
| `release-daemon`           | every release archive, system package, cask and normal installer carries both independently declared executables                                                                                                                                           |
| `release-helpers`          | the browser worker is the Browsers package's `bin`, and `compile.sh --list`, the GoReleaser shim, the smoke and the Nix daemon package all ship it beside `fyd`; the smoke refuses a target without it                                                     |
| `released-version`         | `VERSION`, both shipped package manifests, the bump script and release assets stamp the same released version                                                                                                                                              |
| `nix-packages`             | the Nix default package and flake check build the joined CLI-and-daemon release bundle                                                                                                                                                                     |

Why these and not others: each one has a failure mode that is invisible locally and expensive
remotely. A missing checksum verification ships a silently corruptible installer; a renamed
binary with a stale cask produces a release that installs nothing; a reordered plugin chain
produces release notes containing the entire changelog. The three `state-home-*` contracts are here
for a fourth reason: the CLI and the daemon are separate packages with no dependency between them, so
an artefact one creates and the other classifies has no compiler and no test that a single package
could own — and when they disagreed, no fresh machine could start the daemon at all.

That disagreement has now shipped three times, in the same shape each time. `logs/` was the first:
the CLI created it, the daemon read its own log directory as somebody else's data, and no clean
machine could boot. The daemon's own `start()` was the second, writing configuration into a home it
had not yet claimed and then refusing at its own next step. An early fleet scaffold (since deleted) was the third, and the
worst: a provisioned fleet in an unclaimed home was refused **permanently**, so the only move the
shipped product left an owner was to delete the installation they had just set up.

Every one of them passed its own tests, because each writer owned its own fixture — which is why
`state-home-layout-claim` pins the shared decision itself rather than only the version literal. A
client applying its own weaker rule could adopt a genuinely foreign directory, and that would trade
one silent failure for a worse one. `state-home-default` is the same class caught before it shipped:
three functions derived `~/.ferretry`, two of them from a literal, agreeing only because the product
happens to be named that — and `rename.sh` rewrites package scopes but not `.ts` literals, so the
sanctioned rename would have split one installation in two.

## Conflict-marker declarations

`conflict-markers.sh` scans every tracked file for all raw, Markdown-laundered, and setext marker
shapes. There are two populations: damaged files and documents that must show the damage accurately.
The latter declare one exact repo-relative path and a file-specific reason in
`conflict-markers-allowlist.txt`; globs, directories, duplicate paths, and missing reasons are probe
errors. Rewording or misspelling a marker to evade the scan is not an exemption.

The file set is `git ls-files`, one tracked path is one file unit, and one matching line is one finding
unit. The declared list currently includes the validator that defines the patterns and the pending
design document that specifies the gate; every other match is an unresolved conflict and fails.

## Contract registry

`contract-registry.sh` fails when a contract exists in one inventory and not the others. Before this
gate, `cli-contracts.sh all` executed eighteen names while this document listed thirteen, and four
top-level validator scripts had no row at all. Each surface was valid on its own, which is why none of
the contracts it described could report the disagreement.

It compares each registry in both directions and checks the human-facing numeric count:

| Set                 | File set                                                                                               | Extraction pattern                                                                                        | Unit                   |
| ------------------- | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- | ---------------------- |
| CLI contracts       | `scripts/validate/cli-contracts.sh` and the Workspace/CLI/release table in this document               | `cli-contracts.sh list`, column-zero case arms, first backticked table cells, and the numeric prose count | one contract name      |
| validator inventory | top-level `scripts/validate/*.sh` and the Validators table above                                       | top-level shell basenames and first backticked cells                                                      | one script basename    |
| execution wiring    | `nix/pre-commit.nix` plus `scripts/ci/test.sh`                                                         | `scripts/validate/<name>.sh` command paths                                                                | one wired script path  |
| hook inventory      | hook attributes in `nix/pre-commit.nix` and the Linting standard's inventory table                     | four-space Nix attributes and first backticked cells                                                      | one pre-commit hook id |
| validator `.ts`     | non-test `scripts/validate/*.ts` and what runs (`scripts/gen/check.ts`, the `.sh` gates, `nix/`, knip) | `scripts/validate/unreached-validators.ts`: a path or import names the file, comments do not              | one `.ts` file         |

A `.ts` gate that nothing reaches fails, except the few in `LEFT_OUT` of `unreached-validators.ts` with a reason; a line there for a file that is gone or reached fails too.

Tracked and untracked non-ignored validator scripts are included, so a new gate is visible before its
first commit. A zero-sized extraction is a broken probe and exits `2`; it is never reported as an empty
registry in compliance. A repeated contract, documentation row, or hook id also exits `2` before set
comparison; deduplicating the extraction must never hide a copied registry member.

## Closed-set agreement

`closed-set-agreement.sh` fails when either side of a registered cross-package enumeration gains or
loses a member. The live capability case is subtle: `DAEMON_CAPABILITIES` and the explicit keys in
`CapabilityGrantsDocumentSchema` agree today, but adding a protocol member alone still compiles.
Likewise, `satisfies readonly PushNotificationKind[]` prevents a wrong notification kind without
proving the PWA list contains every protocol kind. Soundness is not completeness.

The file set is five exact production files: `protocol/src/lib/grants.ts`,
`daemon/src/lib/runtime/config.ts`, `protocol/src/lib/push.ts`,
`pwa/src/lib/notification-preferences.ts`, and
`pwa/src/features/settings/notification-settings.tsx`. One structurally parsed member or key is one
unit. The parser exhaustively walks the named string arrays and the grants object's exact
`<key>: grantSchemaFor('<member>')` entries; unsupported expressions, skipped entries, ambiguous
declarations, empty parses, duplicate members, and a grants key naming another capability all exit
`2` instead of under-matching into a green result.

This is temporary detection, not permission to keep duplicate lists. The approved design's §4.6
prefers no capability-enumeration gate, and Wave 2a replaces these pairs with compiler-exhaustive
derivation. The explicit Wave A brief requires the detector until that move, when this gate, hook and
registry should be deleted rather than preserved as permanent architecture.

## Route agreement

`route-agreement.sh` fails in three directions: when a production client dials a path or verb the
daemon does not serve (`unserved`), when the daemon declares a route no production client reaches
(`unreached`), or when a route is reached only by dials whose verb cannot be read
(`verb-unproven`). The third direction declares the route's served verb, so changing that method makes
the old declaration stale and the new target undeclared rather than silently continuing to agree.

This is a lexical TypeScript pass, not a grep. Its primary route file set is every `*.ts`/`*.tsx` file
below `packages/daemon/src/lib/runtime/mounts`, `packages/daemon/src/lib/api/routes` and `packages/daemon/src/lib/catalog-members` (the member table); a containment
pass also scans all other daemon `{src,bin}` production TypeScript and exits `2` if a route-shaped
object moved outside those declared directories. Its observation set is every other workspace
package's `{src,bin}` production TypeScript. Tests are excluded because fixtures are not wires, and
`cli`, `protocol`, and `pwa` must each produce at least one dial or the probe fails as vacuous.

A route unit is one literal `{ method, path }` declaration with a statically named route handler. A
client unit is one resolved path observation at a served first-segment prefix, classified as a dial
when an enclosing call yields a verb and as a mention when code constructs the address. One source
expression may produce several units through call-site parameter specialization or returned switch-arm
specialization. Only dials satisfy route agreement; a constant or helper that merely names a path never
makes a route read as live. Comments, regex bodies and string bodies are blanked before structure is
read, constants and template interpolations are resolved, and every empty, opaque, or structurally
unreadable probe exits `2` instead of under-matching into a green result. The success line prints a
per-package breakdown so a suspiciously clean aggregate cannot hide a dropped package.

The initial route allowlist was seeded from `main` at `00b733d0` with 32 lines, then remeasured after
strict matching replaced two absorbing wildcards and unreadable verbs became explicit debt. The landing
baseline is 52 exact lines: 23 `unserved`, 13 `unreached`, and 16 `verb-unproven`. That increase exposes
previously hidden units rather than relaxing the rule; the allowlist header records the full arithmetic.
Each exact `<direction> <verb> <path>` entry has a reason, a new target fails, and a stale entry fails,
so this final baseline can only shrink as the reviewed drift is fixed.

### What route agreement cannot prove

**Route agreement proves that the two ends of a call agree. It cannot prove the client is capable of
making it.** `packages/pwa` has no service worker, so even live push routes would not make
`pushManager.subscribe` reachable in a real browser. A green route gate therefore does not mean the
feature works; it says only that the addresses and verbs inside the gate's observation set agree.
Runtime prerequisites, composition reachability, permissions, and transport availability need their
own proof.

That observation set begins at a first path segment the daemon already serves. A dial in an entirely
new namespace such as `/push/...` or `/v2/...`, or a literal-host URL whose path is not recognized at
a segment boundary, is outside the set rather than an `unserved` finding. The gate catches the shipped
`/v1/push/...` defect because `/v1` is served; a green run cannot rule out the same defect under a new
top-level prefix.

## Composition-root reachability

`composition-reachability.sh` fails when a production module under `packages/*/src/**` is never
_used_ by its package's composition root — `packages/cli/bin/fy.ts`, `packages/daemon/bin/fyd.ts`,
or, for a package with no binary, the entries in its `exports` map. A package whose programs are not
binaries names them itself in a `compositionRoots` list in its `package.json` (exact `.ts`/`.tsx`
paths, taking precedence): `packages/pwa` lists `src/main.tsx` and its service and speech worker
programs. A `./x.ts?worker&url` import is not a module edge — the bundler builds `x.ts` as a program of
its own — so a worker is a root, and the gate only checks that it exists.

It exists because the same defect appeared in three unrelated reviews: a unit builds a subsystem,
tests it to 100%, and never constructs it in the composition root. The daemon boots without it, so
the capability does not exist in the product while every gate stays green. Two mechanisms hide it:

- **Tests launder production code.** The repository Knip view (`knip.ts` and the packages' `knip.json`) lists the test globs as entry points, so a module
  only its own tests import counts as reachable. This walk never enters `tests/` at all.
- **Barrels launder production code.** `export * from './x.ts'` makes `x` load at runtime, so
  file-level analysis — including the production view (`knip.production.ts`) — reports it used even when nothing asks
  for a single one of its symbols. This walk is symbol-aware: a re-export edge is followed only for
  the names an importer actually demands, so a barrel line is not a mounting.

The walk itself lives in `composition-reachability.ts`, because a real module graph needs resolved
specifiers and named-import tracking rather than text matching. It reads a `.ts` module lexically —
comments and string literals are removed before any statement is read — and a `.tsx` module with
`oxc-parser`, so a commented-out import, a dynamic `import('…')` inside a string, template or JSX
text, and an apostrophe in JSX text can neither invent an edge nor hide one. Every tracked `.ts` and
`.tsx` module under `src/` is a candidate, and an allowlist entry may name either. The gate's own
planted violations are `packages/daemon/tests/unit/support/composition-reachability-gate.test.ts`. It
carries two tripwires that exit `2`
instead of under-reporting: every import Bun's own transpiler sees must be one the walker also saw,
and a demanded name that no module exports is a parser bug, not a silent miss.

`reachability-allowlist.txt` enumerates the modules that are unreachable today, one exact path per
line with a reason naming the PR that must wire it. Globs, wildcards, and directory entries are
rejected, so silencing a new violation always costs a reviewable line in the diff; a stale entry —
one that has since become reachable — is a hard failure, so the list can only shrink. The gate
prints its size on success to keep growth visible.

## Composition-root invocation

`composition-invocation.sh` fails when a world field on `DaemonWorld` or `CliWorld` is declared,
populated in the world literal, and read by nothing.

It is the OTHER half of the defect above, and the reachability walk is structurally blind to it: a
module the composition root imports and constructs IS reached, so it stays off the allowlist at 100%
coverage while nothing ever calls it. `SessionResumeService` sat that way through four wiring units —
`createSessionResume` was a world field nothing invoked, so `POST /v1/sessions/:id/resume` answered
`unknown_route` — and wiring it surfaced three defects no unit test had reached.

The rule is a count, not a graph: a field mentioned twice in the composition root is a declaration
and an assignment, which is nothing calling it. A third mention, or any mention in the package's own
`src/`, is a genuine read. **Comments are stripped before counting**, in the root and in every
candidate file, because this composition root is documented as densely as it is written — the first
unit to run the gate silenced it by accident with a comment explaining why a field had no caller.

Two shapes resolve a report, and neither is a suppression list: wire the field into a real caller, or
delete it when a live wiring already exists elsewhere. There is deliberately no allowlist — a field
that cannot be resolved either way is a decision for a human, and the gate holds the commit until
somebody makes it.

## Daemon scoping

`daemon-scope.sh` fails when a PWA surface could read one daemon's data as another's.

One browser can be paired to several daemons at once, and a daemon's ids — session, task, pin,
board — are unique only WITHIN the daemon that minted them. Two daemons therefore routinely hand the
same browser the same id for different things, so anything the bundle remembers about daemon-owned
data has to be keyed by `(daemonId, …)`.

That was carried by hand. Every unit brief repeated it, an audit listed 56 single-daemon
assumptions with `file:line`, and surfaces were still being found by eye afterwards. An invariant that depends on every author
remembering it is not an invariant, which is the same reason `name-single-source` and the
`state-home-*` contracts exist.

Three passes, each catching a different way a surface goes unscoped:

| Pass         | Fails when                                                                                                                                          |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `retain`     | module-scope mutable state remembers daemon data without keying through `daemonSessionKey()`                                                        |
| `access`     | a module opens a request or a socket without carrying a `DaemonConnection` — the only type that pairs an origin with the device token minted for it |
| `invalidate` | a class declares `clearDaemon()` — i.e. declares itself daemon-scoped — and the connection registry never receives it                               |

`invalidate` is the one that found a live defect. `DaemonDraftStore` was a module default inside
`composer.tsx`, which made it the only daemon-scoped store in the bundle the registry could not
reach: `clearDaemon` existed, was tested, and was called by nothing. Unpairing left that daemon's
drafts in `localStorage` under `fy-drafts-v1`, where the next pairing to mint the same daemon id
would read them back — and minting the same id is exactly what a RE-pair does.

**Why it is not a grep for `daemonId`.** That has been tried in this repo and it fails open: a file
that only MENTIONS the name in a comment passes. Every pattern here is matched against cleaned
source — comments blanked and string bodies emptied first, line numbers preserved so a report is
still a coordinate — and each pass asks a structural question (what is this map keyed BY, does this
class reach the registry) rather than a lexical one.

**It fails closed about itself.** When a container escapes into a function the pass cannot follow,
it demands an allowlist line rather than assuming the benign reading. It also refuses to report a
vacuous pass: no PWA sources, no cache registry, or a registry holding nothing exits `2`.

`daemon-scope-allowlist.txt` carries the reviewed exceptions, one exact `<pass> <target> # <reason>`
per line — no globs, so silencing a new finding always costs a reviewable line in the diff, and a
stale entry is a hard failure. Only two shapes of reason are acceptable: the value is **not daemon
data**, or a named **owner** forwards `clearDaemon` to it. "It is keyed by daemon so staleness is
harmless" is not one of them — daemon ids are durable across a re-pair.

## Action pinning

`config/action-trust.json` (`schemaVersion: 1`) classifies every action as `trusted` or
`non-trusted`. Every action, trusted or not, pins an exact 40-character SHA with its tag as a
trailing comment; a tag (a major included) fails. The validator also fails on an action used but unclassified,
and on a classification for an action nobody uses any more — so the trust map cannot rot. Full
policy in [CI/CD](../ci-cd/index.md).

## Running them

```bash
./scripts/validate/cli-contracts.sh all          # every workspace/CLI/release contract
./scripts/validate/cli-contracts.sh homebrew-cask # one, while iterating
./scripts/validate/no-legacy-state.sh             # package migration boundary
./scripts/validate/composition-reachability.sh    # production code is actually mounted
./scripts/validate/composition-invocation.sh      # every world field has a caller
./scripts/validate/daemon-scope.sh                # no PWA surface reads another daemon's data
./scripts/validate/fetch-binding.sh               # no stored fetch builtin, no direct network call that skips the relay
./scripts/validate/no-fy-render-in-docs.sh        # illustrations stay in conversation, out of durable files
./scripts/validate/doc-paths.sh                   # every path a contract document names is a tracked path
./scripts/validate/lazy-component-copies.sh       # every app half carries the same lazy-view loader
./scripts/validate/no-accent-side-bar.sh           # a selected item reads by fill and weight, never a side bar
./scripts/validate/no-closed-harness.sh            # no closed set of the two shipped harnesses outside their plugins; a ledger only shrinks
./scripts/validate/no-harness-literal.sh           # no harness string literal in the Runtimes daemon; a named list only shrinks
./scripts/validate/no-stray-spinner.sh            # a busy mark is the shared Spinner, never an animate-spin icon
./scripts/validate/no-pattern-kill.sh             # tests kill by pid or exact socket, never by pattern
./scripts/validate/settle-before-match.sh        # a concurrent test file settles a promise before .rejects/.resolves
./scripts/validate/integration-fixed-ports.sh      # integration and SIT tests serve on port 0, never a fixed port
./scripts/validate/no-native-select.sh            # list choices are a SelectBox, never the browser select
./scripts/validate/no-outset-focus.sh             # a focus ring is drawn inside its control, never with an outward offset
./scripts/validate/no-sync-io.sh                  # every blocking file call in daemon code is declared
./scripts/validate/no-unbounded.sh               # every read that grows with history in daemon code is declared
./scripts/validate/no-raw-yaml.sh                 # every YAML reader of its own in product code is declared
./scripts/validate/pending-tags.sh                # dead-code keep markers name an open fact
./scripts/validate/closed-set-agreement.sh        # copied cross-package enumerations still agree
./scripts/validate/contract-registry.sh           # every contract is documented and wired
./scripts/validate/route-agreement.sh             # paths, verbs and declared method debt agree
./scripts/validate/action-pins.sh trusted
pre-commit run a-cli-contracts --all-files       # exactly as the gate runs it
```

`./scripts/release/publish.sh --snapshot` is the offline acceptance test for the release-facing
invariants ([Semantic Release](../semantic-release/index.md)). A contract proves itself the same way
any other code does: verify it **fires** on a deliberately planted violation, not merely that it
passes on a clean tree — a gate that never fails is indistinguishable from one that does nothing.

## Adding a contract

1. Pick a name and add a `case` branch to the right validator — one contract, one name, one
   branch. Add the name to the dispatcher's single registry; `contract-registry.sh` will require the
   matching documentation and execution wiring.
2. Derive identifiers (`jq -r '.name' package.json`, `jq -r '.bin | to_entries[0].key' …`);
   never hardcode a name inside a check.
3. Assert on parsed structure, not text, when the file is structured: `yq -o=json '.' <file> |
jq -e '…'`. Reserve `rg -qF` for genuinely unstructured files.
4. Fail with a `❌` message to stderr explaining what is wrong, and exit non-zero; finish with a
   `✅` line naming the contract. Follow
   [Shell Script Conventions](../shell-scripts/index.md).
5. Widen the hook's `files:` pattern in `nix/pre-commit.nix` if the contract reads files the
   pattern does not already cover — a contract that never runs is worse than none, because it
   reads as covered.
6. Prove it fails: break the invariant on purpose, watch the hook reject it, then restore.
