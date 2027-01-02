---
id: ci-cd
title: CI/CD Workflows
---

# CI/CD Workflows

GitHub Actions supplies triggers, permissions, runners, and secrets. Repository logic lives in
executable `scripts/` files and runs inside the matching nix shell, so every job is a one-liner
and every job is reproducible on a laptop.

```yaml
- run: nix develop .#ci -c ./scripts/ci/pre-commit.sh
```

If a workflow step contains repository logic beyond that shape, the logic is in the wrong place
— move it into a script ([Shell Script Conventions](../shell-scripts/index.md)).

## Ferretry 5.0 rebuild: what CI runs today

The 5.0 layout (`docs/rebuild/spine.md`) replaced `packages/{daemon,protocol,fleet,pwa,relay}`. The
sections below still describe the 4.x pipeline in places; on the 5.0 tree the differences are:

- **Removed, returning with their ports:** the PWA screenshot gate (`pwa-relevance`, `pwa-screenshot`),
  the E2E tier (`relevance`, `journeys`, `summary`, `e2e-slow.yaml`, `tests/e2e`), Harness Contract
  (`harness-contract-latest.yaml` and its realworld leg), and Realworld's macOS containment, Safari and
  tmux 3.8 proofs. Realworld is nightly and dispatch only (#1573).
- **Quick Checks** on every pull request: **two shard jobs, `Quick Shards (a)` and `(b)`, then one judge named `Quick Checks`**.
  Each shard job installs (whose `postinstall` regenerates the plugin registries, `scripts/local/gen.sh`) and runs, three at once on its own 8x16,
  the unit groups and the repository tooling's `scripts-N` parts that `config/test-groups.json` gives its job (`quick.sh --job <a|b>`: 13 unit groups
  split by package, 3 scripts parts dealt by measured seconds, none over 780 s); the judge downloads both jobs' reports and runs the coverage
  ledger over every `lib/` directory at any depth, the guarantee proof and the parity ticks (`quick.sh --judge`) and is red when a shard was.
- **Static Checks** (two legs, `Static Checks (a)` typecheck, build, then guards and `(b)` format + gates; one job id, so `needs.static.result` is one answer; `quick.sh --static --job <a|b>`, `--static --list` prints the legs, `scripts/ci/static-split.test.ts` holds the matrix, the list and the old one-job list to each other) on exactly the same events, BESIDE Quick: treefmt, every
  pre-commit hook (typecheck of every workspace package, `scripts/` and the v4 to v5 converter `migration/v4-to-v5` (so a contract export a pull request deletes fails THAT pull request, not the later Migration run), the 5.0 checks through
  `scripts/validate/rebuild-checks.sh`), and the build part (Nix `fy` + `fyd`, the Worker rehearsals once
  ported, the app bundle once it has a build script), and the `guards` part: the repository-tooling tests that open
  the real tree's TypeScript program (`config/static-tests.txt`, today `scripts/gen/tests/fleet-link-callers.test.ts`).
  That guard takes ~25 s alone but hit its 180 s timeout beside the six unit groups in Quick (PR 1715 run
  43840838787 and two more); Quick's `scripts` part runs every other scripts test, and
  `scripts/ci/static-tests.test.ts` proves the two parts cover every scripts test exactly once. `guards` runs
  in Static leg (a), after the typecheck and the build, alone: beside the typecheck gate it got `tsc` OOM-killed on the 8x16 (PR 1730
  run 43860826531). Both always run; a failure in either fails Static. Never scoped.
- **Full set** (`full-ci` label): integration groups (none configured until an integration test exists),
  Knip, the cross-compile of `fy` (packages/cli) and `fyd` (packages/core/kernel `bin`) plus SIT, and the
  Linux and darwin smokes — which are the launch stage only (`--version`) until the hosts gain the
  session journey.
- Gates that still name a not-yet-ported Worker or app file report it as **PENDING** by name
  (`relay-config.sh`, `pages-config.sh`, `build-checks.sh`) rather than passing it silently.
- **Landing is moving to the merge train** (owner decision 2026-12-18): no CI while a PR is in progress, one cheap
  `Ready CI` run once it is reviewed, and the full set on a `train/<n>` PR (a manual `full-ci` override stays), cut by a timer
  on the owner's machine. The rules, the cutter's `config/train.yaml`, what is built so far and the runbook are
  [Merge Train](./merge-train.md); until its status table says a part is built, this page describes what runs.

## CI cost: decisions and numbers

Owner, 2026-12-17: "we cant cost too much per push, that's crazy. CI should be cheap!" Targets: a PR at most about
$1 in all, a non-final push at most 50 unit-min, the final full proof at most 300 unit-min for a plugin-only change.
Unit-min is vCPU x minute; Namespace charges $0.0015 each. **Modelled** is arithmetic or a simulation; **measured** is
read from real runs. The detail lives in the linked section, not here.

| Decision                                                 | Before (unit-min)                           | After (unit-min)                                                                                       | Decided                                              | Detail                                                                                                     |
| -------------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| A push into `rebuild/5.0-after` runs nothing             | Quick, Static, counters and perf, each push | 0 (modelled; PR [#3644][p3644])                                                                        | owner, 2026-12-18 (A730, picks delegated A778)       | [Ready CI](#ready-ci-and-no-ci-while-in-progress)                                                          |
| Ready CI once per reviewed PR                            | n/a (ran on every push)                     | ~135, ~100 after the hub scope PRs (modelled)                                                          | owner, 2026-12-18                                    | [Ready CI](#ready-ci-and-no-ci-while-in-progress)                                                          |
| The full set once per train, not per PR                  | ~690 a run, once per PR                     | ~690 a run, once per train of up to 15 (modelled)                                                      | owner, 2026-12-18; eject-first by delorise, same day | [Merge Train](./merge-train.md#why-trains)                                                                 |
| Per-PR total: 135 + 690 / members                        | ~1,770 = $2.66 (modelled)                   | 4 members: ~308 = $0.46; 10 members: ~204 = $0.31 (modelled)                                           | owner, 2026-12-18                                    | [Merge Train Evidence](./merge-train-evidence.md)                                                          |
| Perf runs only what a PR reaches                         | ~42 a push                                  | mean ~28; 0 for a push that reaches none (measured on 300 commits)                                     | owner, 2026-12-17                                    | [Performance Tests](#performance-tests-report-only-on-prs-blocking-on-main-a-pr-runs-only-what-it-reaches) |
| 7 slow perf files: half fixture, p90 of 11 (PR 1c)       | long perf process 829 s, wall 14.0 min      | 730 s, wall 12.2 min (measured, two CI runs)                                                           | owner via lizzette, 2026-12-17 ([#3605][p3605])      | [Performance Tests](#performance-tests-report-only-on-prs-blocking-on-main-a-pr-runs-only-what-it-reaches) |
| Targeted bisect on a red train                           | 2,070 to rerun the full set 3 times         | ~60 planned (base + 3 prefixes, ~15 each), ceiling 320 (modelled; PR [#3633][p3633])                   | owner, 2026-12-18                                    | [A red train](./merge-train.md#a-red-train)                                                                |
| int-after reuses a proved train tree on landing          | ~560 (2 jobs of 8 vCPU, ~35 min)            | 0 for a reused landing; no saving when the 2 h window already covered it (modelled; PR [#3645][p3645]) | owner, 2026-12-18                                    | [Landing](./merge-train.md#landing)                                                                        |
| Perf gates on p90 and an over-10x stall; p99 report-only | flaky reruns, whole tier again              | fewer flaky reruns, no budget widened (not costed; PR [#3635][p3635])                                  | owner, 2026-12-18                                    | [Performance Tests](#performance-tests-report-only-on-prs-blocking-on-main-a-pr-runs-only-what-it-reaches) |
| One bun process per perf file                            | cross-file GC stalls                        | +~0.3 s a file, ~18 s a half of ~60 files (measured locally; PR [#3720][p3720])                        | lizzette, 2026-12-18 (F10914)                        | [Performance Tests](#performance-tests-report-only-on-prs-blocking-on-main-a-pr-runs-only-what-it-reaches) |

[p3644]: https://github.com/kirinnee/ferretry/pull/3644
[p3605]: https://github.com/kirinnee/ferretry/pull/3605
[p3633]: https://github.com/kirinnee/ferretry/pull/3633
[p3645]: https://github.com/kirinnee/ferretry/pull/3645
[p3635]: https://github.com/kirinnee/ferretry/pull/3635
[p3720]: https://github.com/kirinnee/ferretry/pull/3720

Numbers that did not check out, and what this table uses: PR 1c's long perf process is 829 s before and 730 s after
(the doc's two real runs), which is 13.8 and 12.2 min, not 14.0. The per-PR total is the simple sum; the evidence page's
model, which adds ejections and reruns, gives ~362 (~$0.54) at a cap of 15.

**Against the owner's targets**

- **Non-final push, at most 50: met.** It costs 0 on this base. (Other bases still run Quick, Static, counters and perf.)
- **Final proof for a plugin-only change, at most 300: met from 5 members per train, not met at 4.** The full set is
  always unscoped, so the proof is the Ready run plus a share of 690: 135 + 690/4 = ~308 (or ~273 with the ~100 Ready
  run), 135 + 690/10 = 204. One train run alone is 690, over 300.
- **PR total, about $1: met.** $0.46 at 4 members, $0.31 at 10, $0.54 in the evidence model, against $2.66 before.

## Ready CI and no CI while in progress

**Since 2026-12-21 (owner, task I39) GitHub CI runs only for the last train:** a pull request runs only when its head is `train/**` (base `rebuild/5.0-after`) or its base is `main`, and a push runs only on `main` (plus `workflow_dispatch`). Every other pull request into `rebuild/5.0-after`, the `ready` and `full-ci` labels included, starts **no job** (each job's `if` opens with that head guard; a trigger cannot filter by head) and is proved on the test servers. The `ready`, `ready-drop` and manual `full-ci` rows below are therefore historical until the Ready CI jobs are removed.

On a pull request whose base is exactly `rebuild/5.0-after` a push starts **no Namespace job**; a reviewed pull request gets
**one cheap run**; the full set belongs to a merge-train head. `main` and every other base keep the rows above untouched.
The merge-train doctrine (why, the cutter, the ruleset) is `docs/standards/ci-cd/merge-train.md`; this section owns what
`ci.yaml` does about it, and `scripts/test/ci-sets.ts` pins every row.

| Event (base `rebuild/5.0-after`)                            | Runs                                                                            | Status                                                                      |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| opened / reopened / pushed, no `ready`, head not `train/*`  | nothing (no `Full CI Pending` either)                                           | none                                                                        |
| pushed while `ready` is on                                  | nothing since 2026-12-21 (was `ready-drop`)                                     | `Ready CI` pending: "pushed after ready: re-review, then re-add ready"      |
| `ready` labeled (or a retarget while `ready`)               | nothing since 2026-12-21 (was `local-proof` -> scoped Quick)                    | `Ready CI` pending, then success or failure                                 |
| head `train/*`: opened, pushed, `full-ci` labeled           | the full set, always unscoped, with or without its labels yet                   | `Full CI` with `; tree <hex>`, and `Train CI` once the head is the cutter's |
| `full-ci` labeled by hand on a member                       | nothing since 2026-12-21 (a member is proved on the test servers)               | `Full CI` only, never `Train CI`                                            |
| `reviewing`, `train-ejected`, `train-now`, `hotfix` labeled | nothing; own run-id group, cancels nothing                                      | none                                                                        |
| `train` labeled on a train head                             | `train-verdict` (GitHub) reads the original completed full run; no second suite | `Train CI` copies that run’s success/failure and evidence URL               |
| `ready` labeled on a pull request into any other base       | nothing                                                                         | none                                                                        |

- **`Train CI`** is posted beside `Full CI` by the verdict (`full-status.sh`) only on a train head: head ref `train/*` into
  `rebuild/5.0-after`, label `train`, and a last commit that is the cutter's `chore(train): manifest` (labels and commit are read
  from GitHub at verdict time). It is the status the ruleset on the base requires; no member can carry it. A red train head
  **keeps** `full-ci` only into this exact base (the cutter's fix pushes must rerun the full set); a red member still loses it.
- **Late train labels** recover the original full run’s verdict on GitHub’s runner. The source must be from `github-actions[bot]`, link to the canonical run URL, belong to this train PR and its head/base refs, and name the same tested merge tree. Another PR’s manual Full CI on a shared head SHA cannot supply that evidence. If the verdict is still running, recovery waits for its Full CI job; lookup errors fail as infrastructure. The opening triggers the suite once.
- **Delayed ready drops** check the current head and newer ready-label events before removing the label or posting pending. If a re-review overlaps the label deletion, the drop restores `ready` and preserves the newer Ready CI run’s verdict. Drop-only pushes use a separate concurrency group, so a late drop cannot cancel a manual full run.
- **Perf on a train head** always runs the whole tier (Perf Scope receives the full override even before labels arrive). It is report-only until the workflow env switch `FY_TRAIN_PERF_BLOCKING` is flipped to `'true'` (set after a green
  bare-base perf run under the p90 rule); then it blocks with the main rule, one automatic re-run of just the failing files.
- **The local proof** is checked on GitHub's runner (about 30-60 s: a Bun install, then `local-proof-check.ts`; no Namespace
  minute). It is accountability and a cost guard, not a security boundary.
- **Cost** (units of vCPU-minutes, modelled 2026-12-17, `docs/standards/ci-cd/merge-train.md`): a push into this base now costs
  0 (it used to start Quick, Static, the counters and perf); the Ready run is about 135 (about 100 after the
  hub scope PRs); the full set is about 690 and now runs once per train, not once per pull request.
- **Labels** (created once by hand, not by CI): `ready`, `reviewing`, `train`, `train-ejected`, `train-now`, `hotfix`.

## Runners

**Quick Checks runs on every PR push; the full set runs before merge** (into `rebuild/5.0-after` that reads differently: [Ready CI](#ready-ci-and-no-ci-while-in-progress)). Both run on
`main` and manual dispatch. A PR opts into the full set with the `full-ci` label;
every subsequent push with that label runs it again, proving the exact head SHA.
Adding any other label uses its own concurrency group, so it cannot cancel a running set. On a train head the `train` label recovers the existing verdict without starting another suite.

| Set / job                                                | PR runner           | Other events                       | Work                                                          |
| -------------------------------------------------------- | ------------------- | ---------------------------------- | ------------------------------------------------------------- |
| Quick Shards (a), (b)                                    | Namespace 8x16 x2   | Namespace 8x16 x2; dispatch picks  | 13 unit groups + 3 scripts parts, three side by side per job  |
| Quick Checks (the judge)                                 | Namespace 4x8       | GitHub                             | merges both shards' reports: unit ledger, guarantees, ticks   |
| Static Checks (a) 8x16, (b) 4x8                          | Namespace 8x16, 4x8 | Namespace 8x16, 4x8                | a: typecheck, build, guards; b: format, every other gate      |
| Integration Shards (a), (b), (c), (d)                    | Namespace 8x16 x4   | Namespace 8x16 x4                  | 24 groups, six side by side per part                          |
| Integration Tests (the judge)                            | Namespace 4x8       | GitHub                             | merges the four parts: integration ledger, guarantees         |
| Counter Gates                                            | GitHub              | GitHub                             | the count gates (0.6 min): no Namespace core                  |
| Full Gates                                               | GitHub              | GitHub                             | both Knip checks and route agreement (4 vCPU / 16 GB)         |
| Compile Binaries                                         | Namespace 2x4       | GitHub                             | cross-compile and upload the binaries (~110 s)                |
| SIT (a), (b), (c)                                        | Namespace 2x4 x3    | GitHub                             | SIT on the downloaded binaries, one third of the seconds each |
| E2E shards                                               | Namespace 2x4       | GitHub                             | journeys and advisory policy as before                        |
| PWA Settings / Gallery                                   | Namespace 2x4 / 4x8 | GitHub                             | existing geometry assertions and evidence                     |
| Realworld Tests (advisory, nightly only)                 | not run             | Namespace 8x16 (nightly, dispatch) | machine budgets on a quiet dedicated VM                       |
| Linux smoke and macOS jobs                               | GitHub              | GitHub                             | stock platform proofs; existing macOS policy                  |
| Full CI Pending, Full CI, PWA/E2E relevance, E2E summary | GitHub              | GitHub                             | seconds of API/shell work, no Nix                             |
| Proof Reuse                                              | GitHub              | GitHub                             | a few API calls, no Nix                                       |
| Folder Checks                                            | GitHub              | not run (no body)                  | git and Bun on a few files; train head and `main` PRs only    |
| Perf Scope                                               | GitHub              | GitHub                             | seconds, no Nix, except a scopable PR: Nix + `bun install`    |

The owner's **2026-11-06 direction (Go given)** supersedes the Oct 30 prohibition
on processes inside a job for **Quick Checks and Integration Tests only**: consolidate
onto larger machines, share setup once, and run their existing parts as processes. The same
direction permits the one new job `Full Gates` (below), which keeps Knip and the route check out
of the compile job's critical path.
No check, group or shard is dropped. Other jobs retain their existing runner choices
and `vars.CI_RUNNER_POOL` escape hatch; this change does not alter repository variables.
Quick and Integration deliberately always use Namespace with the cache volume.

The Oct 30 per-job table is historical: two pre-commit runners (2x4/4x8), a 2x4
build runner, three 2x4 unit runners, six 2x4 integration runners and two ledger runners
attached separately. Measurements through Nov 6 found about 136 unit-minutes per PR
push, with runner queues and repeated pushes dominating the bill. The consolidated
Quick and label-triggered Full sets replace that shape; PR CI runs supply the new timings.

- **One shared Nix cache.** Every Namespace job retains `-with-cache`, tag
  `ferretry-nix`, `nscloud-cache-size-10gb` and
  `nscloud-cache-allow-commit-from-main`. The setup action (`install-nix`) mounts `/nix`
  as its first step. Only `main` commits the volume; Quick Checks now owns
  its prune step (`scripts/ci/nix-store-hygiene.sh`), preserving both the dev shell
  and documented install bundle. The label requests 10 GB but measurements and the
  provider's minimum show a roughly 20 GB volume; it does not halve snapshot charges.
- **One install before parallel work.** Quick and Integration enter the dev shell once
  (including hook setup), run locked workspace setup once, and set
  `FY_CI_SETUP_DONE=1` for their children. PWA and Worker builds reuse those links.
  Coverage, configs, logs and pre-commit caches are separate per part. Format checks
  run on an independent tracked-file snapshot: treefmt rewrites files even when
  reporting a formatting failure, so it must not alter inputs under the other parts.
  Integration's
  `swept.sh` creates a unique short `/tmp/fyt.*` root and sealed HOME for every
  process; fixtures place Chrome profiles and tmux sockets there and request ports
  from the OS. Chrome warms once before the six groups start.
  Format-checking **all files** runs in Quick only (it is in the verdict's needs, so the full set
  cannot pass without it on the same SHA); the full-only `Full Gates` job does not repeat it.
  Changed-file-only formatting was declined by the owner; a separate formatter change can
  improve its speed later.
- **Every part reports.** `scripts/ci/parallel.sh` captures each part's log and exit
  status, waits for all parts even after a failure, and writes per-part durations to
  the job summary and `coverage/ci/<set>/results.tsv`. Each tier's 100% ledger runs
  in the same job after its groups; a missing or failed group keeps the job red.
  `parallel.sh` is a POOL: the next part starts the moment any running part ends, so parts are listed longest
  first. The contention rule still holds - no test budget is raised to make room for other work - and is now met by
  RUNNER, not by ordering: the static parts (format/gates/build, `nice -n 10`) run in their own `Static Checks` job,
  so Quick's 8x16 runs only the unit groups and the scripts tests, three at a time (six, then four, OOM-killed a unit group on 2026-12-20; the `ferrets` unit group alone peaks near 7.9 GB). Static
  Checks is an 8x16 leg and a 4x8 leg: (a) runs the typecheck and then the build (which carries the Nix install bundle and the four Worker dry-runs), one at a time (tsc never beside another part); (b) runs format and the gates as a pool of two (the gates one at a time); the guards are in leg (a), after the build: the first CI run showed that on a 4x8 the whole-tree guards test hit its 180 s timeout with an OOM kill (the TypeScript 7
  tsc was OOM-killed on a 4x8 with four gates and with two). The first 8x16
  run doubled the archive unit test from 3.819 to 8.371 seconds when gates shared its cores; that is why they moved
  instead of interleaving. Quick's summary names each group's slowest test and duration from JUnit, with
  `unit-timings.tsv` in the part artifact.
- **Why six integration shards and a 40-minute cap (measured 2026-11-22, E12).** One integration group `all` ran 880 files
  in ONE serial bun process and was cancelled at the 20-minute cap with 31 files done (run 45041640864, 1,166 s of test
  time, the visual files in packages/app ~37 s each). By estimate the tier holds ~9,400 s: 208 visual files (~7,700 s) and 672
  others (~1,600 s). The shards (`shard-1` … `shard-6` in `config/test-groups.json`) balance by those seconds to ~1,560 s
  each, so six parallel streams on the 8x16 need ~26 min: that is why the `int` job ceiling is 40, not 15 (`int-after.yaml` allows 60: it runs the set at most once per 2 h and a timeout there is red). Fitting 15 min would need ~11 parallel streams, i.e. a bigger runner. A plugin stays whole (the ledger passes an
  adapters file only when ONE shard covers it 100%); `packages/app` has no `adapters/` directory, so its files are split by
  the first letter of the file name. **The shards partition the tier**: `scripts/validate/test-tiers.sh` refuses an
  integration test that no shard or more than one shard claims. A plugin or core folder no prefix pins is placed by a
  stable hash of the folder among the `folderDefault` shards (`scripts/ci/test-group-owners.ts`), so a new plugin
  edits nothing here. A new `packages/app/tests/integration/<letter>…` file whose
  first letter no shard lists fails that gate: add the letter to the lightest shard. Re-balance from per-file timings in
  the `integration-parts` artifact, never by guessing.
- **Why the cap is now 60, round-safe has its own shard, and a shard runs in chunks (measured 2026-12-05).** Run
  47517863279 summed ~14,300 s of test time (~40 min across six slots even if perfectly balanced, plus ~2 min setup) and was
  cancelled at 40 with two shards unfinished, so ci.yaml's `int` cap is 60 like `int-after.yaml`. Its memory low point was
  230 MB and the kernel's OOM killer took `shard-4`'s runner, the one running `round-safe-settings` (~1,250 s) after
  `round-safe-routes` (~700 s), and with it every later file of that shard. So `shard-4` is now only
  `packages/app/tests/integration/round-safe-` and is listed FIRST (the pool starts parts in list order, longest first);
  its other prefixes moved to `shard-3`. And `test.sh` runs an integration group as fresh `bun test` processes in a row of
  at most `FY_TEST_CHUNK_FILES` files (default 40, a package kept whole but for ferrets and board: `scripts/test/chunk-files.ts`), so each chunk
  gives back its runner heap and its Chromium, and a kill ends one chunk. Each chunk prints `📝 chunk i of n: exit X`. The
  memory log's `groups=<group>:<tree MB>/<runner MB>` column says whether a runner grows from file to file: raise or lower
  the chunk size from that, not by guessing.
- **Why the integration set is ten shards in two jobs (measured 2026-12-10; `int-after.yaml` and ci.yaml).** Dispatch run 48618228003
  (50d8e6c6da) hit the 60-minute job cap at 60m13s and was cancelled: four of six shards had ended at 3.35-3.46k s and `shard-1`
  was still going. The green run 48607820690 (4c60118e87) took 45m04s. Slowest shard in the full runs of that day (`integration-parts`
  `*.tsv`, seconds): 2,644 (48607820690), 2,613 (48590488826), 3,101 (48579067797), 2,815 (48555533769), 2,847 (48555525819); the job
  is the slowest shard plus 56-69 s. On the 60 cap that is 14-33 % headroom, so under load the timeout became the flake, on the PR
  side (full-ci runs of 45-58 min) as on the base. **The ceiling stays 60** (`scripts/validate/job-ceilings.sh` allows no more),
  so the set is split instead: the per-file test seconds of those five runs sum to 14.1-16.9k s, and ten groups packed first-fit
  from the per-file maximum of the five runs weigh 1,762-1,764 s each (M; the largest placement unit is `round-safe-`, 1,558 s).
  A run's wall time is the slowest group, so a group of ~1.8k s (~2.0k s under load) is ~40 % under 3,600 s with the setup paid.
  Ten streams do not fit one 8x16 (a seventh OOM-killed a shard, run 48268618789; six peaked at 12.5 GB of ~16, ~2.1 GB each, run 48607820690) and a 16x32 is a shape nothing here uses, so the groups run as **two jobs on the 8x16 shape: five streams each**.
  Every int group names its job in `config/test-groups.json` (`"job": "a"` or `"b"`, each job ~8.8k s of tests;
  `scripts/validate/test-tiers.sh` refuses a group with no job and a job with more than `FY_INT_MAX_STREAMS` (6) groups); a job runs
  `integration.sh shards <job>` and uploads `coverage-int-<job>` and `integration-parts-<job>`. One last job, still named
  **`Integration Tests`** (so the gate, the guard, the verdict and the required status keep their name), downloads both, runs
  `integration.sh ledger` (the 100 % ledger, the guarantee proof, the parity ticks) over every group and is red when a part was.
  The gate and the guard read a run's integration part as the shards plus that judge: a shard that ended red makes the run
  non-covering at once, even while the judge still waits. Placement units are the old prefixes (a plugin stays whole: the
  ledger needs it) and every folder is now pinned, so the new group count cannot move a plugin by the folder hash; the four
  lightest groups keep `folderDefault` for a new plugin. The same 1,170 test files run before and after (verified from
  `group-files.sh`: every file in exactly one group). The shard growth warning fires at 2,100 s of a shard's file seconds
  (`FY_INT_SHARD_WARN_SECONDS`). **Files that bind the same fixed port stay in one shard.** The first dispatch (48645910011) and the
  first PR run (48645846899) both ended red on one file: `inbox-second-refusal.visual.test.ts` died with `EADDRINUSE` on 7489 while
  `move-machine.visual.test.ts`, in another shard of the same job, held it. Four files bind 7488 or 7489 (relocate, access, agenda, one
  connector file by pid parity) and two more 7490 and 7491 (connections, browsers); the shards of one job run side by side on one
  runner, so those folders are packed as one unit each and `scripts/ci/test-group-owners.test.ts` fails when they are split.
  Runner minutes (M for before, G for after): one 8x16 for ~48 min becomes two 8x16 for ~35 min
  (~70) plus a ~4 min judge on a 4x8 (PR) or `ubuntu-latest`.
- **Why the integration set is 24 groups in four parts (measured 2026-12-21; the 20-minute final run, task &I39).** The final root run took 47-53 min:
  integration part b alone was 47.2 min (five groups, then cut to THREE streams after OOM kills of the ferrets chunk), and Quick Checks 17.4 min
  (one 8x16, one unit group of 747 files alone 769 s). CPU was never the limit: too few streams and a few huge serial units were. The int set is
  **four parts of six groups** (`part` a-d, `FY_INT_MAX_STREAMS` 6 in every part): 14,330 s of test time (`config/test-seconds.tsv`) over 24 groups is ~600 s a
  group, and the slowest group sets a part's wall. The groups are packed longest first: a plugin's `app/` visual tests and `packages/app` files (86 % of the
  seconds, no `adapters/` source) are placed one by one; a plugin's other tests stay whole in one group (the int ledger judges `adapters/` and needs one group
  to reach 100 %). **The int tier's owner is the LONGEST matching prefix**, so a pin may name one file inside a folder pin
  (`scripts/ci/test-group-owners.ts`; two groups with the same longest prefix is still the gate's failure). **The ferrets package is split in two**: its
  daemon tests (136 files, ~4.5 GB in one process: the measured OOM cause) and the rest; a three-way split of the daemon tests was RED in the ledger
  (`ferrets/daemon/adapters/storage/{journal-read,session-storage,session-storage-support}.ts` reached 100 % only across chunks), so the daemon chunk is one group.
  The three files that bind a fixed port, and everything the agenda folder holds, share one group (`test-group-owners.test.ts`). **No group is over 780 s**
  (`bun scripts/ci/test-seconds.ts budget int` prints every group and each part's total; `group-files.sh` fails the build past 780 s, naming the group).
  What a part costs in memory is read from `memory-<part>.log`: `bun scripts/ci/int-memory.ts coverage/ci/int/memory-<part>.log` prints each group's peak and
  each part's largest SUM of its groups at once, and exits 1 over 13,000 MB (an 8x16 holds ~13 GB of its 16).
- **The time gates (owner order 2026-12-21: each segment under 10 minutes, the whole run under 10; target, not yet met).** Three checks
  run in Static (`scripts/validate/test-tiers.sh`) and read the measured seconds in `config/test-seconds.tsv`:
  (1) **no test file over 30 s** (`scripts/ci/slow-files.ts`): a file measured over 30 s must be split, given a fake clock, or cut. The files that were
  already over when the gate landed are in `config/slow-files.txt`, each with a cap it may not grow past; the list is a ratchet (a cut deletes a line,
  nothing is added, a file that got fast or was deleted is a warning naming its line). the judge (`quick.sh --judge`, `integration.sh ledger`) runs the same rule over the run's own JUnit
  reports, with 1.5x headroom for a listed file, so a NEW slow file the table never measured fails on its first run. **A slow runner does not turn a round red
  (2026-12-22, `stuck-ladder.test.ts` took 33 s beside others):** a file over its line in a real run is run ONCE MORE ALONE at the END OF THE TEST JOB that ran it (`slow-files.ts record`, called by `quick.sh --job` and `integration.sh shards` on the machine and in the setup that ran the file; the record rides in the folder the job uploads, `slow-alone-<job>.tsv`) and the judge job only READS it (`junit --recorded --alone=<file>`: a file over its line with no record is red); where the tests ran on this very machine (preflight, a local `quick.sh`) `slow-files.ts junit` looks itself (the same sealed
  command as its group, its tier's config, no `--coverage`, its report under the temporary directory, never where a ledger or the guarantee proof reads), after
  every other test of that caller has ended (inside `ready.sh`/preflight "alone" can still have tsc, knip or SIT running beside it: that can only turn a pass red too often, never a red green), and only that number judges it: still over = red with both numbers; under = a warning with both numbers and a line
  in the step summary; a second run that is red, killed or leaves no report = red (an integration file gets the pinned Chrome on `PATH` and one warm start first, like its shard; **the Chrome limit:** a file that needs more than that fails its second run, red as it was before, not worse); more than 3 files over their line in one run = red with no second run. The 30 s,
  the list and the 1.5x headroom are unchanged, and `slow-files.ts check` (the table) stays exact. (2) **no group over 780 s**
  (`group-files.sh`, `test-seconds.ts budget <tier>`). (3) **no segment over its minutes** (`scripts/ci/segment-budget.ts`, budgets in `config/ci-budget.json`):
  a segment's predicted time is its slowest job: the job's groups fitted longest-first onto the runner's slots (a group is its files' rows in
  `config/test-seconds.tsv` plus its own extra), plus three MEASURED parts (the setup before the main step, the step's end after its last group, the tail).
  The total is the slowest segment plus the judge. `minutes` (**7**) is the cap that FAILS Static, `warnMinutes` (**6.5**) only warns, `targetMinutes` (10)
  is the owner's number. **Every time in the model comes from `config/ci-real-times.tsv`** (the run ids, GitHub's job and step times, each group's real wall and
  its files' own JUnit seconds, over the newest 6 green first-attempt `train/*` rounds), and a per-group extra needs a median over at least 4 rounds:
  `bun scripts/ci/real-times.ts refresh` is the ONE command that re-measures it and rewrites `config/test-seconds.tsv` (the median per file; the by-hand pins in
  `config/test-groups.json` are never touched); run it BY HAND (nothing calls it yet: it must first run the gates itself and write nothing when one is red, a follow-up) after a landing and whenever `segment-budget.ts` says the
  newest round is older than 7 days (said out loud, never red). Why: on 2026-12-23 a stale table predicted int job a at 7.7 min while GitHub measured 4.9 to 5.4;
  141 of the 152 s gap was one group's stale rows. Every round now prints **predicted beside real** at its judges (`segment-budget.ts report <segment>`, the step
  "Predicted against real"), and a unit test holds the prediction within half a minute of the recorded rounds' median. **A file with `.concurrent` counts the time the FILE took** (bun's own file-level suite time in the JUnit, never more than the sum of its cases), not its longest case: the longest case dropped every serial case of a file that mixes both, and 10.2 s of the browser gate's 446 were hidden that way, in 6 of its 94 files, until 2026-12-23 (`junitSeconds` in `scripts/ci/test-seconds.ts`).
- **`tsc` runs alone in Static (2026-12-22).** `Static Checks` died twice (trains 16 and 17) with `tsc` "Killed", exit 137: `tsc` over this workspace
  peaks at 10-11 GB cold (3-6 GB incremental), and `quick.sh --static` ran it as one of the parallel `gates` hooks beside the format and build parts.
  The `typecheck` hook is now its own static part (`scripts/ci/gate-hooks.ts alone`, `pre-commit.sh typecheck`), run after the pool has finished and before
  `guards`, by itself; the pool's hook list (`gate-hooks.ts quick`) no longer holds it, and `scripts/test/ci-sets.ts` pins that quick, alone and full
  together are every pre-commit hook exactly once. Its peak on a server run is recorded below.
- **`tsc` has a soft memory limit in Static (2026-12-28).** Leg a was OOM-killed twice in one evening, once in `typecheck` and once in `guards`. Each part alone,
  cold, on 8 cores under a hard cap of 16,000 MB, without a limit: `typecheck` 13.6 to 14.4 GB, `build` 2.7 GB, `guards` 15.2 GB (`fleet-link-callers` opens the whole
  TypeScript program beside `bun`). TypeScript 7 is a Go program and obeys `GOMEMLIMIT`, set on the step in `ci.yaml`: at 8GiB `guards` held 10.9 GB, at 11GiB
  `typecheck` held 12.8 GB. One checker instead of two saved 2 GB in `typecheck`, cost over a minute and did nothing for `guards`.
  The job prints two numbers: **the peak of the job** counts the cache of files, so it stood at 15.2 GB of 16 with the limit and at 15.4 without; **the programs' own
  memory** (`scripts/ci/own-memory.sh`, a look every 2 s) is the one that says how near a kill is.
- **The nightly (`int-after.yaml`).** Pull requests run the cheap set; the night runs the whole integration set (there is no full visual grid: owner order 2026-12-22, "remove 99% of the browser tests"; the ~90 that remain have one part of their own and a count that only goes up with a written reason, `scripts/ci/browser-tests.ts`), the speed checks are NOT here (they run once a day in `perf-daily.yaml`, [The daily speed check](#the-daily-speed-check)), and a red night opens or comments on ONE issue assigned to the named owner (`FY_NIGHTLY_OWNER` at the top of the
  workflow: change the name there and nowhere else), listing the failing shards and files. `schedule` cannot fire from a non-default
  branch, so the lane lead dispatches one run a day; the push trigger still runs it at most once per 2 h window.
- **Why Quick is two jobs, and no group is over 780 s.** The unit groups and the scripts parts add up to ~2,850 s of test time; one 8x16 ran them three at a
  time for 17.4 min. `quick-shards` (a, b) now runs a balanced half each (~1,430 s over three slots, ~9 min on a loaded server), and the judge `Quick Checks` merges
  both reports (ledger, guarantees, parity ticks) in ~2 min. The scripts tests are dealt by `scripts/ci/test-seconds.ts partition` (longest first, the lightest part next)
  into `scripts-1` .. `scripts-3`, so no config lists their files; `release-guards.test.ts` was one file (288 s of cases, 48 s as a file) until PR 4583 split it into `release-guards.test.ts`, `release-guards-pwa-deploy.test.ts` and `release-guards-hosted.test.ts` (about 10, 19 and 20 s; the last one grew past 30 s and gave half of its cases to `release-guards-token-job.test.ts`), so `partition` deals the parts like any other file.
- **Why `Integration Shards (b)` was red so often (measured 2026-12-17 from every `integration-parts-b` artifact GitHub kept:
  300 runs, 2026-12-14 13:49 → 2026-12-17 09:00 PT, PRs and `int-after`).** 63 of 300 runs had a failing test; no shard hit
  its ceiling and `oom_kill` was 0 in every `memory-b.log`. **39** of the 63 were one test: `layout-shift.visual.test.ts`,
  route `projects` (the registry's loader swapped for its project list under an already-drawn suggestions block, measured only when
  the registry answered after the measuring began; red and green on the same SHA 9 times). Fixed by #3582. **4** were
  `relaunch-origin-real-disk.test.ts` hanging to its 120 s ceiling: the Ferrets lineage index is a REAL worker thread whose
  write deadline and retry run on the test's DRIVEN clock, so a step that moved the clock faster than a loaded runner's
  worker answered timed the write out, and the retry (a driven timer) never fired once the helper's fixed 60 steps had
  stopped moving the clock. Its `bootPass` now drives the clock until the pass ends, with a 5 ms real pause per step and a
  90 s real-time bound that fails by name. **4** were `receipts-caps.test.ts` (one main-thread slice of 224-545 ms against a
  50 ms max: the runner took the core away). The rest were 1-2 sightings each. **The rule this teaches:** a test that drives
  a clock must keep driving it until the thing it waits for ends (bounded in real time), and must not let that clock time out
  work a real thread is doing.
- **The full counts (`int-after.yaml` `full-counts`, `scripts/ci/full-tests.sh`, `config/full-tests.txt`).** Some tests run a sample in the blocking run and the whole family with `FY_TEST_FULL=1` (30 of 300 seeds, 25 of 200 rounds, 20 of 100 clicks). Nothing ran the full counts until train 19: the nightly job (a schedule or a dispatch, never a push: the preview waits for the verdict after every train. The schedule is `0 11 * * *`, 3 AM Pacific, ~9 min on one 8x16, ~72 vCPU-minutes or ~$0.07 a night, but GitHub fires a schedule only from the default branch, so until 5.0 reaches `main` the lane lead's daily dispatch is the nightly) runs the 13 listed files (8 integration, 5 unit; ~7 min side by side on an 8x16), never blocks a merge, and a red job turns the night red through `FY_NIGHTLY_FULL_RESULT` so the verdict files the one issue. `bun scripts/ci/full-tests.ts check` (Static, in `test-tiers.sh`) fails when a test reads `FY_TEST_FULL` (or imports the runtimes blocking sample) and has no row, so a new full version cannot be forgotten. A `sit` row is a whole road over a real daemon that is too long for every round (a ferret that leaves its login before the limit, ~2 min with Claude and ~4 min with Codex): without `FY_TEST_FULL=1` it runs a part or nothing, and the night runs it last, alone, with the pinned Codex, red when that one is missing.
- **One Chrome (`config/chrome-pin.json`, `scripts/ci/pin-chrome.ts`).** GitHub's runners carried Chrome 156 and the test servers' profile 154, so a green browser run on a server did not prove GitHub's (the same visual number read 15.67 and 14.855). With `CI=true` (CI and the test servers) the integration tier puts ONE pinned Chrome for Testing build first on `PATH`: downloaded once into `~/.cache/ferretry/chrome/<version>`, SHA-256-checked before a byte is unpacked (a mismatch is refused loudly), nothing installed system-wide. `FY_CHROME_PIN=0` turns it off, `=1` turns it on outside CI. `warm-chrome.sh` prints a loud warning (and a step-summary line) when the Chrome in use is not the pinned major. Changing the version means changing the file and its hash together; the visual numbers are then re-measured.
- **The READY check, side by side: ONE command** (`scripts/ci/ready.sh`, on a test server: `remote.sh <lane> <full sha> ./scripts/ci/ready.sh`, base from `FY_PREFLIGHT_BASE` as for the preflight).
  It runs what a lead used to run one part after the other, with nothing dropped and nothing copied: the preflight (unchanged), every hook of `gate-hooks.ts alone` (`typecheck`) and of `gate-hooks.ts full` (both knip runs) through CI's own `gate-hook.sh`, and SIT only when the diff touches `packages/cli`, ANY test file under a `tests/sit/` folder (whatever its name: the tier `test.sh` counts), a `tests/support/` file that one of those imports, or a compile script (the table names the file that asked; `FY_READY_SIT=1` asks anyway); SIT then runs as CI's SIT leg does: compiled first (`compile.sh`), then `test.sh sit` with `CI=true`, `swept.sh` and the pinned Codex. Setup and the generators run once, then the parts start: tsc FIRST when the server has room (`typecheck.sh` counts its slots once, from the load at its start, so the preflight must not be running yet; the preflight follows 3 s later), the knips beside the preflight only while the 1-minute load is below the cores (looked at again every 15 s), and in any case when the groups end, so it is never worse than one after the other; the table says `waited N s: server full`. The tsc slot stays with `typecheck.sh`; with `READY_VERBOSE=1` (set for the hook parts; `gate-hook.sh` then prints what a passing hook said) the table also says how long tsc waited for the slot and how long it worked, or `waited 600 s, checked anyway` when the wait ran into its limit. `FY_READY_SERIAL=1` is the old order, one part after the other, with the load maximum read too. A red part does not stop the others. The end is one table (part, seconds, GREEN / RED / KILLED / NOT RUN / SKIPPED) and a last line `READY: GREEN` or `READY: RED (parts)`; the exit code is 0 only when every part that must run ran to its end and was green, and a part that was killed, never started or left no result is red (a preflight that exits 0 without its `✅ READY` line too). Each run writes its logs into its own `ready-XXXXXX` folder, so two checks on one machine share no path. `remote.sh` weighs it 6 CPU units (the case line before the `bunfig.int`, `tsc` and `knip` lines).
- **The preflight: ONE command before READY** (`scripts/ci/preflight.sh`, on a test server: `remote.sh <lane> <full sha> ./scripts/ci/preflight.sh`).
  Its three branches (the static gates with the counter gates and the tooling tests, the int groups with their ledger, the unit groups with their ledger) run BESIDE one another, each on its own logs and coverage folders, and the gaps are listed in the one fixed order (static, int, unit); `FY_PREFLIGHT_SIDE_BY_SIDE=0` (exactly `0`; it must stand INSIDE the server command, `remote.sh <lane> <sha> env FY_PREFLIGHT_SIDE_BY_SIDE=0 ./scripts/ci/ready.sh`, because in front of `remote.sh` it never reaches the run) runs them one after the other. Measured 2026-12-23 on two real changes: 382 s with the READY parts one after the other, 238 s with them side by side, 152 s with the preflight's branches side by side too; but a test with a 5 s limit turned one green change red once at load 107 on 32 cores. So **a red test group is run ONCE MORE, WHOLE and ALONE, after every branch beside it (and under `ready.sh` every other part of the check) has ended** (`scripts/ci/rerun-alone.ts`): `./scripts/ci/test.sh <tier> <group>`, the very script of the first run, so the sealed home, the launch guard, the leak check, the stall watch, the chunks, the coverage ledger and the quarantine are the real ones (a rerun of single files with a plain `bun test` was softer and let tests that spoil each other in one process pass). Both results are printed. It is red at once, with nothing run again, when the group left no report or log (a chunked or multi-process group is read through its chunks and processes), the reports name no failing test, Bun counted errors outside a test or a failure count the reports do not match, more than 3 files of the group are red, or more than 3 groups of the run are red; and it stays red when the run alone fails (exit code included: a leaked process makes test.sh end non-zero), leaves no report, runs FEWER tests than the first run (skipped and todo tests are not counted as run), or does not report a red test as PASSED. A group that is green alone prints `green alone, red beside others: <file> › <test>` (and the list again before the end). The first run's `junit.xml` is kept as `junit.first.xml`. It is not a quarantine: no list, nothing carried to the next run. **Known gap:** the preflight's hooks, counter gates and tooling tests also run beside the groups and get no second look: a hook that goes red under load stays red. A group that is green only alone and whose test lies in a file of the diff, or in a package the diff touches, is marked `in your change, look at it` in the table and counted in the last line: those are the cases the mark can see where "load, not the change" may be wrong (a race or a tight limit the change brought in shows only under load); it does not see a change in a package the test only uses, nor one under `scripts/`, so no mark is not proof that it was load, and a diff that could not be read says "look at it yourself". **tsc and both knips are not run again** when the quick gates of a join (`quick-gates.sh`) just passed them on this very head: its one-line proof in the checkout's git dir (`quick-gates-green`: head, tree, time, `bun.lock` and hook-config hashes) is accepted only when the head and tree are the same, the tree is clean NOW, the proof is under 15 minutes old, the hashes are equal, and neither `FY_READY_REUSE=0` nor the old way (`FY_READY_SERIAL=1`) is set; any doubt runs the parts as before, and the table says `reused: quick gates, N min ago`.
  It runs the static gates CI runs, all but `tsc` and the builds, whatever the diff (a docs-only one too: `doc-paths` reads docs): each hook of
  `scripts/ci/gate-hooks.ts quick`, through the same `parallel.sh` and `gate-hook.sh` CI's Static job uses, 4 at once, then Static's `format` and `guards` parts, then
  `scripts/ci/counter-gates.sh` (the Counter Gates job: the blocking-call ledger and the counter tests). It copies no list. Each red hook is its
  own gap: the hook id, the script it runs, the end of its log. An empty or unreadable hook list, or a hook that left no result, is a gap too.
  The hooks it leaves out are named, with a reason each, in ONE place: `LEFT_OUT` in `gate-hooks.ts` (`a-deadcode`, `a-deadcode-production`
  and `typecheck`, which the READY job runs beside it; `treefmt`, which the preflight runs as CI's own format part (`quick-part.sh format`, ~12 s); `a-commit-msg`; `a-pre-push-fresh`). A hook in the config that is neither run nor
  in that list is an error in `gate-hooks.ts`, so CI and the preflight both go red; a new `scripts/validate/*.ts` that nothing runs is red too
  (`unreached-validators.ts`, called by `contract-registry.sh`). The Folder Checks (one-folder, composition guard, size-churn) stay a tolerated
  report: not run and not blocking here.
  It also reads `base...HEAD` and runs what the full check would judge, with the real gates, then prints `READY` or the exact gaps: for each changed `adapters/`
  file the int groups that own the integration tests of its package or that import it, then `coverage-ledger.sh int` judges THAT file (100% in ONE
  group); the same for each changed `lib/` file with the unit groups; and, when a `manifest.ts` changed, the `scripts/gen` tests plus the app and usage
  unit groups. It copies no rule: `FY_LEDGER_ONLY` (a file of paths) is the one switch the ledger gained, and the group owner is
  `test-group-owners.ts`'s first owner. When anything under `packages/app/src/ui/` changed, every `*.visual.test.ts` runs through the int groups that own them (the kit's barrel once broke the scenes of four plugins). A changed or deleted test runs its owner group; the ledger of its package's source files is not judged for a test change (a note says so). Not judged: `tsc` and both knip runs (the READY job runs them beside the preflight), Static's `build` part, the Folder Checks, the strict guarantee proof from test results, the whole-repo ledgers, SIT, the browser tier.
  A file only a test of ANOTHER package reaches is the gap its group choice can miss; the report names the groups it ran.
  The test-tiers gate is one of those hooks, so it runs whole on every diff, through the same `a-test-tiers` hook GitHub runs and so with the same PATH (the validator runtime only): the tiers, `test-groups.json`, `test-seconds.tsv`, the segment budget, the browser-test cap and the committed slow-files table. After the groups it runs `slow-files.ts junit` over the JUnit reports they just wrote, the way `quick.sh` and `integration.sh` do (unit, int and the tooling tests it ran). Only `test-seconds.tsv`, `ci-budget.json`, `browser-tests.tsv`, `slow-files.txt` and `full-tests.txt` count as judged by the gate; `test-groups.json`, `test-quarantine.json` and the workflows stay on the NOT JUDGED list. The 30 s file gate reads this machine's times and GitHub is slower, so a file near 20 s here can still be red there. It is the real gate, not a copy of it (train 21 went red on a segment over budget and a browser-test cap that no preflight had run). The caps and budgets are WHOLE-TREE sums and Static does not run on member PRs: two PRs that each fit alone can be over together, so run it again on the train tip after a late join.
- **A push to `rebuild/5.0-after` runs the full integration tier unless a run of the last 2 hours already has it (decided 2026-12-11 by the lead after a skipped push hid a base break (#3183)).** `int-after.yaml` runs the integration shards and the judge `Integration Tests` on a push exactly as on a dispatch, except when some other run of the workflow on that branch STARTED its integration part in the last 2 hours (`FY_NIGHTLY_GATE_HOURS`) and that part is green or still running: the push is skipped, and `Gate`, `Verdict` and `Guard` say "covered by run N (started <time>)". A red, timed-out or cancelled run never takes the slot, so a fix pushed after one runs; a broken gate (GitHub cannot be asked) runs. The skipped push is green only if its covering run ENDS green: `Guard` waits for that run (up to 55 minutes) and fails the push on any other end, and `Verdict` still fails any skipped push that names no covering run, so a skip is never silent. A run per push would be ~45 runner-hours a day and would starve the pull requests' `full-ci`; one run per 2 h window is at most 12 a day. A push whose waiting run a newer push replaced (shards `cancelled` before any file started, and a newer run of the workflow exists on the branch) is not red: `Verdict` says "superseded by run N", exits 0 and opens no issue; a cancel with no newer run, or after a file started (a timeout), stays red. A plain dispatch always runs, and a dispatch with `gate: true` uses the same 2 h rule. **The scheduled run (`0 11 * * *`, 3 AM Pacific) is inert for now**: GitHub fires `schedule` only from the default branch and this workflow is not on `main`, so the lane lead dispatches one full run on the base head each morning until 5.0 reaches `main`. A build for an owner's test install still comes only from a SHA with a green EXECUTED run (a push skipped under a covering run is not one) or one whose tree a green train executed ([Proof reuse on the base branch](#proof-reuse-on-the-base-branch): the push then skips the set before the window is asked). Pull requests keep their `full-ci` label gating.
- **Why the Guard waits for a running covering run (`int-after.yaml`, `scripts/ci/nightly-int-verdict.sh guard`).** Push 217c8d1762
  was skipped by the once-a-day gate because a dispatch (run 48629912947's day) was still running, the Guard saw "going" and passed,
  and the dispatch was then cancelled: the push was green and nothing had tested it. The Guard now accepts a covering run only when
  its integration part (the shard jobs plus the judge `Integration Tests`) ENDED `success`. While it is still going the Guard polls
  every `FY_GUARD_POLL_SECONDS` (60) for at most `FY_GUARD_WAIT_SECONDS` (3,300 s = 55 min) and takes what it ends as: failed,
  cancelled, timed out or skipped is red; a run that outlasts the bound is red ("did not finish"). The first failed read is red at
  once; once the run was seen going, three failed reads in a row are red (one flaky read in a long wait is not). The Guard job's
  `timeout-minutes` is 60, the most `scripts/validate/job-ceilings.sh` allows, so the bound is 55 minutes and not the 100 a
  covering run could in theory take; a covering run is at most ~35 min of shards plus the judge, and it started before the push
  that waits. Nothing here starts a run: the next push's gate sees the red covering run and runs the set. Cost (G): one
  `ubuntu-latest` runner idling at most 55 min on a push that is skipped under a running run, at most once per 2 h window.
- **Why the shards were re-balanced on 2026-12-08 (measured twice: nightly 48115115154 on 40bbc60ebb, then the full-ci run 48137989203 of the first re-balance).**
  The night ended at the 60-minute cap: per-file test seconds summed to `shard-1` 2.6k, `shard-2` 2.9k (385 s of them red
  timeouts), `shard-3` 3.1k, `shard-4` 3.1k, `shard-5` 3.5k and `shard-6` 3.6k, while a shard has only ~3.2k s (3,600 minus ~390 s of
  setup). `shard-5` ran out in front of `relocate/` (`move-machine`, ~27 s a case, was started and never finished; two files
  never started): it is not slow for its kind, it was last in an over-full shard. The first re-balance (moving `st`, `t`,
  `cli/`, `pulls/`) was still not enough: the next full run grew by the onboarding pages (`agents-step` 743 s, `sign-in-step` 412 s,
  `end-page-defaults` 306 s in `shard-6`, 3.4k and unfinished). The assignment now balances the state AFTER the red tests are
  fixed and the two largest matrices (`round-safe-settings`, `step-frame-centred`) have moved to `tests/realworld`: there are SIX shards of ~2.68k s each
  (2026-12-09, from the per-file seconds MEASURED at six concurrent streams; total 16.1k s once the two matrices below left). The cap is not the sum of
  the file seconds: run 48253609164 (six shards packed to ~2.71k s from unloaded sums) measured 2.8-3.2k s of WALL per shard, ~1.15x the sum, and shard-1
  was cancelled at the 60-minute cap (3,600 - ~390 s of setup = ~3.2k s a shard may use). So the packing uses the larger of the per-file seconds of runs 2927,
  48233824032 and 48253609164, longest unit first, and splits the big onboarding files out of their folder by file prefix (`agents-step`,
  `sign-in-step`; a prefix claimed by two shards fails `test-tiers.sh`). `agents-step` (1,454 s) and `first-ferret-step` (1,274 s) are each ONE visual matrix and
  moved to `tests/realworld` (the testing standard's "Moving a matrix"; the blocking file keeps every state at two looks, ~50 s). **Six concurrent streams
  are the most an 8x16 holds.** A SEVEN-shard pool (run 48268618789) fell to 233 MB of free memory about 50 minutes in (bun 10.5 GB + Chrome 5-9 GB), the cgroup OOM-killed
  shard-5 (exit 137) and every per-file time rose ~12% (the same files summed 21k s against 18.7k); at six, free memory never went below ~7.7 GB with `oom_kill` 0.
  `integration.sh` starts every group at once (its pool limit is the group count, no longer a literal 6), so adding a shard adds a stream: do not add one without
  measuring memory first, and prefer moving a matrix to `tests/realworld`. `app/tests/integration/s` is written as its letter pairs so `st` can move alone. The cap is not raised; the total is what leaves so little margin, so
  re-measure from the `integration-parts` artifact after each batch of new browser files rather than guessing.
- **Why six unit groups (measured 2026-11-16, owner ask "speed it up significantly").** One `all` group ran 3,398
  files / 52,909 tests in ONE bun process: 794 s of Quick's 925 s step, on one core of an 8x16. By package: kernel
  260 s (its `tests/unit/host-config/` alone 147 s), runtimes 149, voice 75, conversation 58, catalogs 31, std 24,
  browsers 23, terminals 23, board 20, ferrets 20, everything else ~118. The groups balance by those seconds:
  `runtimes` (~150), `kernel-host-config` (~145), `conversation-voice` (~133), `kernel` (the rest, ~110), `plugins-a`
  (catalogs, browsers, terminals, std: ~100) and `everything-else` (~160). **2026-12-20:** `everything-else` (then ~55,000 tests in one bun process) was OOM-killed (exit 137) on the 8x16 in train 13, so `core/ferrets` and `app` moved to their own `ferrets-app` group; that group was OOM-killed in turn (in `parity/routes-write.test.ts`), so they are now two groups, `ferrets` and `app` (eight groups). A plugin package stays whole (the ledger
  passes a file only when ONE group covers it 100%); the kernel is split by test folder because it has a single
  `lib/` file (`app/lib/`), which its `kernel` group covers alone, so the split cannot move a judged file between
  groups. **Board stays in `everything-else`**: its watcher-stall test (no synchronous slice of 100 ms while a 3,600-task
  tick writes) passed every time behind app, cli, core and the plugins before it in one process, and missed the budget
  (128-164 ms) twice as the FIRST files of a fresh process - with six and with four processes at once, so not CPU. The
  budget is unchanged; the test keeps the position it always passed in. Rebalance from
  `unit-timings.tsv` and the JUnit per-file times, never by guessing.
  **2026-12-21 (the 20-minute final run, "Why Quick is two jobs" below):** the unit tier is now twelve groups
  and the repository tooling's tests three `scripts-N` parts, in two jobs; `conversation-voice` (747 files, 769 s in one process) is `voice-daemon`
  (506 s: it must stay ONE group, because five `voice/daemon/lib/stream/*` and `engine/offline-turn.ts` files reach 100 % only with every stream test;
  a split into `stream-s` and the rest was red in the unit ledger), `voice-app` and `conversation`; `everything-else` is two groups by plugin folder letter. A SCOPED run may leave a group with no file;
  only then is an empty group not a failure (`group-files.sh` says so, `test.sh` leaves an empty ledger and a
  `scoped-out` marker).
- **One-folder rule.** `scripts/ci/one-folder.ts` checks that every changed file outside the PR's home package is named under `## Outside files` in the PR body, with a reason (the rule is
  [Architecture, "One feature, one folder"](../architecture/index.md)). **It is no GitHub workflow of its own any more** (owner, 2026-12-21, task I39: 831 runs, 43% red, nothing waited on it); it has exactly two callers of `scripts/ci/node-proof-folder.sh`. (1) The tree-train node proof on the test servers, beside `quick.sh --static`. A lead runs the one-liner, with the node's real base and its FULL head sha:
  `gh pr view <n> --json body -q .body > /tmp/body && scripts/ci/node-proof-folder.sh --base <the node's base> --head <sha> --body-file /tmp/body`
  (exit 0 all three rules hold, 1 a rule failed, 2 a broken invocation; every rule runs even after a failure). (2) The **`folder` job of `ci.yaml`** (Folder Checks), on the final train root: the train head into `rebuild/5.0-after`, on GitHub's free runner, reading the body from the event payload as data. It is a REPORT (`continue-on-error`, and `full` does not need it): a train joins many homes and cannot name one, so the nodes are where the rule binds. No other base has the rule, so the job does not start there. `edited` starts no job, so a body fixed afterwards counts on the next push or a close and reopen; a re-run replays the old payload. `scripts/test/ci-sets.ts` pins that the job exists, starts on a train head only and is the only caller in a workflow.
- **Composition guard.** The same `node-proof-folder.sh` runs `scripts/ci/composition-guard.ts` as its second rule, and `size-churn.ts` as its third (the rule is
  [Architecture, "A feature adds files and lines; it never rewrites shared code"](../architecture/index.md)). Each package
  declares its hand-written seams and registries in `<package>/composition.tsv` (the repository root's holds `scripts/`):
  a tab-separated file, fixed header `kind, path, limit, expires, reason`, sorted by path then kind, marked `merge=union` in
  `.gitattributes` so two packages' adds never conflict; `kind` is `composition`, `registry` or `oversize` (read by the H6 size
  check). `scripts/ci/lib/composition.ts` is the one reader; the `composition` check (`scripts/validate/composition.ts`, part of
  `fy check`) holds the format and that every path exists. A PR that edits a declared file fails unless its body has a
  `## Contract change` section naming the file by full path with a reason (the same body parser as `## Outside files`). The
  declarations are read at the PR's merge-base, so a PR cannot un-declare a file and edit it in one go. Exempt: one added line in its
  sorted place in a `registry`, an edit of a `composition.tsv` that only adds lines (a package declaring more files). The `ports-pending/` ledger is no composition file (one file per open line). Generated files are never
  declared (a hand edit already fails `registries.ts --check`). `bun scripts/ci/composition-guard.ts --replay <ref> [count]` reads
  history and prints which merges the rule would have failed.
  The third rule also compares **added test lines to added product lines** over the PR's merge-base diff, never net
  lines; unchanged renames add no lines. At 200 or more added test lines (`TEST_ADDED_FLOOR`), tests may exceed product additions only with non-empty
  text under `## Test size` in the PR body; below 200 the ratio rule does not apply. It reuses size/churn's `.ts`/`.tsx`
  source classification: test/support/fixture paths and `.test`/`.spec` files count as tests; other source files count
  as product. Generated files, `node_modules`, `migration/`, declarations and non-source files count toward neither.
  The existing node proof and `ci.yaml` `folder` job pass that body to the check; no additional job is needed.
- **Changed-plugin scope.** A pull request into exactly `rebuild/5.0-after` without the `full-ci` label runs only the
  plugins it changes, the plugins that depend on them, and every platform package's tests (core, app, cli, std), because
  the unit tier was 86% of Quick's median 14 minutes. Everything else - a push, `main`, `rebuild/5.0`, manual dispatch, any
  other base, the label, a missing merge-base, any doubt - runs the whole set exactly as before. `scripts/ci/scope.ts`
  decides (`scope.test.ts` and `quick-scope.test.ts` hold it); `scope-fetch.sh` deepens the checkout until the merge-base of
  the PR's base and head exists; `quick.sh`, `group-files.sh` (which `test.sh` runs) and `coverage-ledger.sh` read the decision. **A wrong filter skips tests
  silently, so the rules are an allowlist:**
  - The changed set is `git diff --name-only --no-renames <base>...<head>` (both sides of a rename are listed).
  - A file may be scoped only under `packages/plugins/<one>/` of a workspace package, and never that package's
    `package.json` or `manifest.ts`, and never a `ports-pending` record (a ledger file or a folder of them: the
    validation reads every one). Any other path (core, app, cli, std, scripts, nix, `.github`, docs, root manifests, `generated/`, a path nobody
    has seen) makes the run FULL. A new top-level path is therefore FULL until someone allowlists it in `scope.ts`.
  - The dependency graph is the UNION of workspace `package.json` dependencies (all four kinds), the manifests' `needs` /
    `uses` / hook `takes` / `order` edges (consumer to provider), and the REAL imports of every source file of every package (src,
    contract, app, daemon, cli, tests, support: static imports, re-exports and literal dynamic imports, plus a stylesheet's `@import`,
    resolved against the importing file by `scripts/gen/lib/imports.ts`), so a relative path into a sibling plugin is an edge exactly
    like `@ferretry/plugin-x`. A file that does not parse, or a relative import that leaves the repository, makes the run FULL and the
    log says which file and line. A **computed** `import(x)` makes its package depend on everything (it runs whenever any plugin changes;
    in a platform package it makes every plugin a hub, so FULL), unless the line above it says `// scope-deps: manifests` (it loads
    plugin manifests only, and a changed plugin manifest is FULL); a template with a relative prefix (`` `./views/${name}.tsx` ``) lands
    under that prefix. Dependents are followed transitively **between plugins**. They are never followed through a platform package,
    since every plugin depends on the kernel and the app; instead a plugin that a platform package depends on is a **hub**
    (today `connections`, `runtimes`, `conversation`, ...) and a change that reaches one is FULL. Selecting every plugin is FULL too.
  - **Source-tree readers always run.** The graph sees imports only, so a test that READS source files by path (a
    `readFileSync(join(import.meta.dir, '../app/x.ts'))`, a `Bun.Glob` scan of every app, a copied folder) has an input no
    import names, and skipping it with its plugin silently drops a guard. `scripts/ci/scope-readers.ts` classifies every plugin test
    file, and the test helpers it imports transitively (relative imports into a tests / testing / support / fixtures / helpers
    folder, and a package's `testing` subpath), by static AST scan, and **fails closed**: a test is a reader when it anchors to its
    own location (`import.meta.dir|url|dirname|file|path`, `__dirname`, `process.cwd()`, `Bun.main`), or calls a read API
    (`readFile*`, `readdir*`, `stat*`, `exists*`, `cp*`, `copyFile*`, `createReadStream`, `Bun.file`, a Glob `scan`, ...) with a path
    that is not provably derived from `mkdtemp*` / `tmpdir()` / `fixture()`, or cannot be parsed or resolved. A reader inside a
    skipped plugin is **kept** (`keep <file> (<why>)` in the decision log; `alwaysRun` in `scope.json`; `filterFiles` honours it).
    A reader may instead carry a **checked declaration** `// scope-deps: <item>, ...` where an item is `all` (whole-repo scan: always
    runs), `self` (its own package only), `@ferretry/x`, or a repo-relative file, folder or glob; every named input becomes a real
    graph edge of the test's package (so the test runs when its input's plugin changes), and a declaration can only add edges or keep
    the test, never merely silence the detection. `bun scripts/ci/scope.ts check` is the **declaration gate**: `quick.sh` runs it first
    on EVERY run (scoped or not) and fails on an item that names nothing that exists, is not a plain repo path or a missing package.
    GAPs: a spawned process, or a production function, that reads a path the test spelled as a plain string is not seen.
  - Always run, scoped or not: all platform tests, format, every gate hook, the build part (whole-repo typecheck), the `scripts`
    part (registry and contract tests), the `guarantees` check and ports-pending.
  - **What a scoped run does NOT prove, and says so.** The unit coverage ledger judges the platform packages and the selected
    plugins only and ends with `SCOPED coverage ledger ... NOT the complete unit production ledger`, never the complete-ledger
    sentence. The guarantee proof is by test existence (`--existence-only`): a skipped plugin's tests did not run, so their PASS
    is proved by the full set (the `full-ci` label, `main`). The per-file 100% rule applies to the touched plugin's files, which are
    always selected.
  - **The decision is printed at the top of the `Run the quick set` log and in the step summary**: `CI scope: SCOPED - n of m plugins
run ...` with one `run` / `skip` line per plugin and why, or `CI scope: FULL - <reason>. Every unit test runs.` `scope.ts decide`
    never fails: any error is FULL, with the error as the reason.
  - A pull request that changes `scripts/`, `.github/` or `docs/` (this machinery included) is FULL by the allowlist.
  - **A retarget re-runs the selection.** `pull_request` also fires on `edited`, and every job runs for it only when the base changed
    (`github.event.changes.base`); a title or body edit skips every job, cancels nothing and has a run-id group of its own. A base change
    shares the PR's concurrency group with cancel-in-progress, so it supersedes the old base's run and the new base's rules apply (a
    retarget to `main` is FULL). `scripts/test/ci-sets.ts` holds the event list and the condition.
  - `FY_CI_QUICK_DRY_RUN=1 ./scripts/ci/quick.sh` decides and prints what a run would do (unit files, parts, proofs) without testing.
- **The guarantee proof reads the JUnit reports.** After its last part, Quick runs
  `bun scripts/gen/check.ts guarantees --strict --tier unit --results coverage/unit --results coverage/scripts`, and the
  Integration job ends with `bun scripts/validate/guarantees.ts --strict --tier int --results coverage/int`: every kept
  Appendix D row needs a test named with its id that PASSED in its own tier's report (a quarantine rerun that passed
  counts), and any default-mode finding keeps the job red. `--tier` is why a row tested in one tier alone is never
  "missing" from the other tier's report. Strict mode (`--strict`, which also checks the rows of still-pending
  packages) is required: `quick.sh` and `integration.sh` both pass it, and `check.ts guarantees --strict` passes it to
  `guarantee-owner` too.
- **Strict guarantee report.** It is the last STEP of the `Integration Tests` judge (it was a job of its own, `Strict Guarantees`, which paid a runner start,
  a checkout and a Nix install of ~48 s after the judge). The judge needs the two quick PARTS (`quick-shards`) and the integration shards, not Quick Checks: the unit and scripts reports are the parts' own uploads (`coverage-quick-a`, `coverage-quick-b`), the same files Quick Checks merges, and Quick Checks ends after the last integration shard now (run 51367196416: the judge started 36 s after the shards, waiting for it). It runs on the full set's
  events only, and the step runs after a red test job too (`if: !cancelled()`). The report download (one step, `coverage-quick-*` merged into `coverage/`) carries `if: !cancelled()` too (a step with no `if:` is skipped once the ledger failed, and the count would list every unit-proved row as missing); the parts upload with `if: always()`, so a red part still leaves its reports and a part that never uploaded leaves its groups missing, which the count names, never fewer rows quietly. The step is blocking while the one switch `FY_STRICT_GUARANTEES_BLOCKING` is `true` (`continue-on-error: ${{ env.FY_STRICT_GUARANTEES_BLOCKING != 'true' }}`, as the old job had): a red count turns the judge red, so `gh run rerun --failed` runs it again and heals a dropped download, and merge-18, redjobs and the train report see the job. The nightly guard reads `int-after.yaml`'s own `Integration Tests` job, which has no count. The step's OUTCOME is also the judge's job output
  `strict`, and `full-status.sh` accepts only the literal word `success` of that output (a second lock) —
  empty, `skipped`, `cancelled`, `failure`, or a judge that never reached the step is red, with a sentence of its own. It uses the `coverage-unit`, `coverage-scripts` and the merged `coverage-int` reports and runs
  `bun scripts/ci/strict-guarantees.ts` over all three at once, with `--strict` and no `--tier`: a passing
  id-named test in either tier proves a row, a skipped or failed one does not. The job summary shows the miss count and
  the ids by owner. It counts EVERY finding of `guarantees --strict` and `guarantee-owner --strict` (none filtered): a
  kept row whose id tests all sit outside its owner's suite, and an enforcer symbol in the row that resolves to nothing
  in the owner or a contract it consumes, count too, so a count of 0 is exactly what the flip needs. A row with several
  findings is one row in the count, and a multi-id title (`P23 P53 …`) proves each of its ids. The one switch is
  `FY_STRICT_GUARANTEES_BLOCKING` in the workflow `env` of `ci.yaml`, and both the step and `full-status.sh` read it:
  it is `'true'` now, so a miss fails the step and the `Full CI` verdict judges the output like every other result; at `'false'`
  the step would only report, and the verdict would accept it whatever it ended as (a failed setup step or the timeout
  included). The flip was ONE change that took the count to 0, per `docs/rebuild/merge-bar.md` line 1, and did three
  things together: set the switch to `'true'`, added `--strict` to the per-tier `guarantees` checks (`quick.sh`,
  `integration.sh`), and added `--strict` to `guarantee-owner` (which `check.ts guarantees` in `quick.sh` runs with it).
- **Parallel read-only hooks.** Quick discovers hooks from the generated pre-commit
  configuration and runs four at a time on PRs (two on main), each with its own output, duration and
  temporary pre-commit cache. Their scripts do not write checkout files; the hook
  installation proof writes only to its own temporary repositories. Treefmt is the
  writing hook and stays isolated in the format snapshot. Locally hook concurrency
  is one, so `task ci:quick` still bounds heavy work to two parts.
  Knip's two hooks and route-agreement run serially in the `Full Gates` job (`full-gates.sh`),
  not in Quick and not in `compile`; the complete Quick + Full hook union, with every hook's
  stages checked against a known set, is validated. Because `quick.sh` exports
  `FY_CI_QUICK_GATES=1`, a local `task ci:quick` does **not** run Knip or route agreement;
  run `task lint` for those.
- **Incremental typechecking, same checks.** Quick mounts `~/.cache/ferretry-tsc`
  through the same Namespace cache action as `/nix`. `typecheck.sh` keeps one
  `tsbuildinfo` per project there when `FY_TSC_CACHE_DIR` is set (`quick.sh` derives it from
  `${HOME}` in CI, the one spelling that matches the cache path, and empties it first on `main`
  so main always re-seeds from a clean non-incremental proof); TypeScript still
  checks every project, including tests. Quick runs on Namespace on `main` too,
  and only `main` commits this volume, so PRs reuse main's cache without publishing
  their own. A local typecheck is incremental too, per worktree: with `FY_TSC_CACHE_DIR` unset (and no `CI`) it keeps
  its `tsbuildinfo` files in the worktree's own git-ignored `node_modules/.cache/fy-tsc` (set it empty to check from
  scratch). Measured on this workspace: cold 109 s / 516 CPU-s, nothing edited 19 s / 87 CPU-s, one file edited
  65 s / 187 CPU-s.
- **The commit hook's typecheck takes a slot, not a queue.** A cold `tsc` peaks at 10-11 GB and uses every core for
  about a minute, so `typecheck.sh` bounds how many run at once on a machine by a per-user flock; one slot made
  twenty worktrees committing wait twenty typechecks (40-90 minutes). The slot count is now
  `max(1, min(floor(MemAvailable / 14 GB), max(floor(cores / 5), 2), 6, floor((cores - load1) / 8)))`
  (`scripts/local/typecheck-lock.sh`; MemAvailable is what is free when the run asks and the floor of two cores' worth never beats it; one
  typecheck peaks near 12 GB; the last term, the old idle-cores rule, is the DEFAULT so a desktop under load keeps ONE slot, and
  `TYPECHECK_SLOTS=auto`, set for the test servers, leaves it out; `TYPECHECK_SLOTS=n` overrides the count; an unreadable box gets one, never none; measured 2026-12-23 on a 32-core box beside a
  preflight: with the old formula six callers waited up to 741 s, with six slots all finished in about 235 s). The wait is still bounded (`TYPECHECK_LOCK_WAIT`, 600 s), CI never takes a slot.
- **The 5.0 checks re-read only what a commit changed.** The checks whose answer for a file is a pure function of its
  bytes (banned-globals, no-compat, one-format, read-scoped, the client-half scan of contract-consumes, the vocabulary
  scan, and the import records the shared model reads) keep that answer in `node_modules/.cache/fy-check`
  (`scripts/gen/lib/file-cache.ts`), keyed by a hash of the file's bytes, its name, and every source file of
  `scripts/gen` and `scripts/validate` plus `bun.lock` and the Bun version: editing a file, a check or the lockfile
  makes the old answer unreachable. Every whole-graph check still runs over the whole tree each time. The cache is
  off in CI (`CI` set), when there is no `node_modules`, and with `FY_CHECK_CACHE=off`. A typical commit's hook
  went from 47 to about 14 CPU-seconds.
  The Quick summary records the cache action's exact hit/miss output (or unknown),
  so partial/missing cache paths remain visible rather than inferred from speed.
  Main's Quick uses the pull-request 8x16 too. The six unit groups and the scripts tests do
  not fit a 4x8: dispatch run 43825305638 took 8.4 min with three parts at once and the
  real-tree TypeScript guard (`scripts/gen/tests/fleet-link-callers.test.ts`) hit its 180 s
  timeout, where the 8x16 ran the same parts in 3.8 min. Main's Quick runs only when no pull
  request proved the merged tree, so it is the fallback and must be the shape that is green.
  A `workflow_dispatch` input `quick_shape` (8x16 default, or 4x8) measures another shape;
  pull requests and main ignore it.
- **Measure instances, not just step time.** One unit-minute is one vCPU with 2 GB RAM
  for a billed minute, with a one-minute minimum per instance. Namespace instance
  lifetime includes boot/teardown; cache snapshots bill attached GB × instance-hours.
  Use `nsc instance report --start <RFC3339> --out <file>` and sum units × billed
  minutes per instance. GitHub job durations alone exclude that overhead.
- **The pinned toolchain remains required.** The image's Node never runs builds:
  `scripts/validate/pinned-toolchain.sh` holds Node and Bun to `/nix/store`.

## Where the 64 Namespace cores go

The root run (a `train/*` head into `rebuild/5.0-after`, the full set) must finish in **20 minutes or less**, and Namespace gives this
account **64 cores at once**. A job that asks for more than is free queues (8x16 jobs waited 27-34 min on train 16), so the layout is a
budget, written here and held by `scripts/test/ci-sets.ts`:

| At t=0 (every job below starts at once)  | Cores  | Runs for        |
| ---------------------------------------- | ------ | --------------- |
| `Quick Shards (a)`, `(b)`: 2 x 8x16      | 16     | ~8 min          |
| `Integration Shards (a)`–`(d)`: 4 x 8x16 | 32     | ~13 min         |
| `Static Checks (a)`: 1 x 8x16            | 8      | ~4.5 min        |
| `Static Checks (b)`: 1 x 4x8             | 4      | ~3.5 min        |
| `Compile Binaries`: 1 x 2x4              | 2      | ~2 min          |
| **Total at t=0**                         | **62** | of 64 (2 spare) |

When `Compile Binaries` ends (~110 s) its 2 cores are free and the three SIT parts (`SIT (a)`, `SIT (b)`, `SIT (c)`: 2x4 each, 6 cores) ask for them: 60 + 6 = **66 of 64**, so ONE leg waits for cores (the 4 of `Static Checks (b)`, ~210 s, free first) and starts ~100 s late; a leg is ~530 s of tests and ~100 s around them, so the last one still ends near 14 minutes after the root started, and no leg is near its own limit of 15 minutes (two legs were: 14:50 once the pair of train 64 was in, and `SIT (b)` of train 62 was cut at 15:06 with every row green). Before the third leg, 60 + 4 = **64 of 64** from then until Static (a) (~4.5 min: 246 to 267 s measured) and the Quick shards end. There is no spare core in that window: a job that also asks for Namespace cores there waits. Who waits is Namespace's queue order, which this repo has not measured: a foreign cheap run (Quick shards 2 x 8x16, Static 8x16 + 4x8) asking after ~112 s waits behind the halves; one asking inside the first ~110 s can, if the queue is strictly first-asked-first, hold the halves back until the round's Static (a) ends (~250 s: 246 to 267 measured), which costs the round 0 to 40 s of its gain, never more than before the SIT split. Moving Static (b) later does not change this (the window is 64 of 64 either way), so it stays at t=0. The Static split adds 4 cores (it was 58) and no more, because leg (b) is a 4x8: two 8x16 legs would make 66, and the last job to ask would wait ~8 minutes for a Quick shard's cores, which loses all the split gained. A 4x8 (8 GB) did NOT hold leg (b) with the guards in it (first CI run 2026-12-23: 425 s, the guards' whole-tree test timed out at 180 s, one OOM kill, peak 7382 of 8000 MB), so the guards moved to leg (a), still not to an 8x16 for (b); `static-report.sh` prints the seconds of each part and the job's peak memory on every run. Everything else holds **no Namespace core at t=0**: `Counter Gates` (0.6 min) and `Full Gates` (0.8 min) are GitHub-hosted `ubuntu-latest` on
every event; `Performance Tests` (a 4x8) does not start on a pull request while `FY_TRAIN_PERF_BLOCKING` is not `'true'` (`perf-scope` answers
`run=false`), and if the owner flips it the root asks for 66 of 64 (it was 62 of 64 before the Static split), so that flip needs a core back first. The judges (`Quick Checks`, `Integration Tests`: 4x8 each) start
only after the shards they read have freed their cores. **One rule for the cutter: no `full-ci` label on a feature pull request while a root runs**, because
that is the only other consumer of 8x16 cores. Adding a job to the root, or growing a part to a seventh stream, is a change to this table first.

## macOS jobs on a pull request

macOS runs on GitHub only, is free for a public repository, and **only 5 macOS jobs run at once across
the whole account**. Every run used 4 of them (Containment, Sandbox Shell (Safari), Harness Contract
`macos-15`, Smoke `darwin-arm64`), so two overlapping runs queued: the p90 wait was 6 minutes and the
worst 74. The queue, not the work, held pull requests up, and there is no paid pool to buy out of it
(Namespace macOS is ten times a Linux unit's price, ~$600 a month at this pace).

Within a PR’s full set, **Smoke always runs** (unless the owner’s macOS switch skips it); the three realworld proofs run **only when their inputs change**. The Realworld timing tests (`Realworld Tests`) do not run on a pull request at all: they run nightly and on dispatch ([Realworld workflow](#realworld-workflow)).
`main`, a manual dispatch and any doubt run all four, so a path list that missed an input shows up
one merge later. Smoke stays in `ci.yaml` (as the `smoke-darwin` call into the reusable `smoke-darwin.yaml`, [below](#macos-runner-shortage)). The other three, and the job that decides them, are the
realworld tier's: they live in `realworld.yaml`, so a macOS queue never holds up a pull request or a
release, and a failure on `main` files an issue ([Realworld workflow](#realworld-workflow)).

| Job (check name)              | On a pull request, when this changes                                                                                                                                                                                    |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Smoke darwin-arm64`          | every full set: it runs the shipped binary                                                                                                                                                                              |
| `Containment (macOS)`         | the daemon's file viewer, pinner, git, process inventory, pane identity and file-event code; `fy attach`'s tmux reader; the protocol's process incarnation; their integration tests; `scripts/ci/darwin-confinement.sh` |
| `Sandbox Shell (Safari)`      | `packages/pwa/harness/fy-render-safari/`, `packages/pwa/scripts/`, `public/_headers`, the `fy-render` library and journey fixture; `scripts/ci/safari-render-proof.sh`                                                  |
| `Harness Contract (macos-15)` | `packages/fleet/**`, the daemon contract suite and transcript conversion, `VERIFIED_HARNESS_VERSIONS`. The nightly `Harness Contract (latest)` covers upstream drift in between                                         |

All three also run when anything in the **toolchain or the pipeline** changes: `flake.lock`,
`flake.nix`, `nix/**`, `.github/workflows/realworld.yaml`, `.github/actions/**`, `bun.lock`, a manifest,
a bunfig or tsconfig, or `setup.sh`. (`ci.yaml` is not on the list: it no longer defines any of the three.) The Linux leg of `Harness Contract` always runs; only its `macos-15` leg is added
to the matrix.

- **A job, not a `paths` filter** — for the reason `E2E Relevance` gives. `macOS Relevance`
  (`changes` in `realworld.yaml`, `scripts/ci/macos-relevance.sh`) lists the pull request's files through the API
  and writes one output per job. A job it leaves out is **skipped, and a skipped check counts as
  passed**, so no stub check and no branch-protection change is needed (and nothing in branch
  protection names them anyway). It fails open: an unreadable or
  empty file list runs all three.
- **The lists are generous on purpose** and held to the scripts, not to memory:
  `scripts/validate/macos-relevance.sh` (`a-macos-relevance`, and `test.sh`) extracts every test path
  `darwin-confinement.sh` runs, every file the Safari probe and the contract suite import, and the
  `VERIFIED_HARNESS_VERSIONS` file, and fails unless each one selects its job. It also fails if a
  docs-only change selects any job, if `flake.lock` or a workflow does not select all three, or if
  `realworld.yaml` stops gating them, `ci.yaml` starts gating Smoke or defines one of them again, or
  `realworld.yaml`'s `pull_request` `paths:` stop covering an input. Adding a path to a job's script therefore
  fails pre-commit until the list covers it.
- **Why the Harness matrix is data.** A job-level `if:` cannot read `matrix`, so the `macos-15` leg is
  in or out through `fromJSON(needs.changes.outputs.harness_os)`; the check keeps its name,
  `Harness Contract (macos-15)`, when it runs and is absent when it does not.
- **A macOS step's `bash` is 3.2, and the dev shell's environment is not 3.2 syntax.** `scripts/ci/in-devshell.sh`
  sources the `nix print-dev-env` output (stdenv's `setup.sh`: `;&`, `local -n`), which `/bin/bash` cannot parse
  (`syntax error near unexpected token ';'`, run 43797081874, the first macOS step to use it). The script therefore
  `exec`s itself under the bash the environment names (its own `BASH=` line) before sourcing; any new script that
  sources that file must do the same, and `scripts/ci/in-devshell.test.ts` pins the hand-over.

## macOS runner shortage

**GitHub's macOS pool can have no runner to give.** When it does, the job waits about 15 minutes and
GitHub **cancels** it with "job not acquired by Runner": no step ran, so nothing failed and nothing was
proved. On 2026-11-02 that cancelled `Smoke darwin-arm64`, `Harness Contract (macos-15)` and
`Containment (macOS)` on pull request after pull request and turned them red. `timeout-minutes` cannot help (it
bounds a job that has a runner, not the queue), and there is no paid pool to buy out of it, so the policy is
about **how a missing runner is read**, never about spending: every macOS job asks for the free standard
`macos-15`, never a larger, a Namespace or a self-hosted macOS runner.

| Where                       | A macOS job that ran and failed                                                    | A macOS job that never got a runner                                                            |
| --------------------------- | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| **Pull request**            | red for `Smoke darwin-arm64`; the realworld macOS proofs are masked (never gating) | **advisory**: a warning and the job-summary line `macOS runner not available; advisory on PRs` |
| **`main` push**             | red; `Smoke darwin-arm64` holds `Release` back, the realworld proofs file an issue | smoke: re-queued up to 3 times, then red; realworld proofs: one attempt, not reported          |
| **Release tag** (`cd.yaml`) | red; nothing is published                                                          | re-queued up to 3 times, then red, saying the runner was unavailable                           |

The Linux jobs are never softened: `Smoke linux-x64-baseline`, `Smoke linux-arm64`, `Unit`/`Integration`
Tests and SIT (the job `SIT`, three parts) stay required within every full set. The Linux leg of `Harness Contract`
keeps its unmasked result inside the advisory Realworld workflow.

- **Smoke is one reusable workflow, `smoke-darwin.yaml`.** `ci.yaml` (needs `compile`) and `cd.yaml`
  (needs its own `compile`, so a release proves the darwin binary on a Mac before GoReleaser publishes) call it
  with `advisory: ${{ github.event_name == 'pull_request' }}` and `advisory: false`. It has three `macos-15`
  attempts (`timeout-minutes: 25` each), a Linux backoff between them (120 s, then 300 s), and a `Verdict` job
  on Linux: the check that stands for the smoke. Each attempt's first step writes `started=true` to its job
  outputs, and **`started` is the source of truth, never the attempt's `result`**: GitHub shows a job it never
  gave a runner as "cancelled" but hands the workflow `result: abandoned` for it. An attempt that is not a
  success and has no `started` is **"no runner"**; one with `started` that did not succeed is **"ran and
  failed"** (`result: failure`) or **"cut off"** (anything else). Only "no runner" re-queues, and only off a
  pull request.
- **The kernel's darwin-only tests are a step of each attempt, not a macOS job of their own.** Each attempt also
  runs `.github/actions/kernel-darwin` (the pinned toolchain through `install-nix`, `bun install --frozen-lockfile`, then
  `root-rename-ffi`, `root-remove-bracket` and `node-fs-held-folder` — the real `mkdirat` — each one `bun test
--config=bunfig.int.toml <file>` in its own step, so a red step names the file). Those files hold the cases only a Mac
  can prove (the `libSystem.B.dylib` name, `__error`, the darwin constants, the real `fchdir`, and Apple arm64's
  handling of `openat`'s variadic `mode`); no other job runs them. Being part of the attempt, they get the same
  policy: advisory on a pull request, required and re-queued on `main` and a release tag, and the job inventory stays
  `smoke-darwin.yaml` with three attempts (`scripts/validate/macos-policy.sh` holds the action, the three files and
  the one-per-step shape). A test that ran and failed is red, never retried, and
  the steps after it still run (`!cancelled()`, the Safari page too), so one red never hides the others. One step runs the
  shipped program itself (`CLI_BIN`): a ferret asks, the owner answers, and the answer is read back. The step after it is the daemon units of the asks store: on a Mac bun takes the
  system's own SQLite, older than the one it brings on Linux, and a statement the older one cannot read is refused whole. With `vars.MACOS_SMOKE=skip` none of this runs; what
  holds then is the older SQLite of the test tiers ([testing](../testing/index.md)).
- **A smoke that ran and failed is never retried**, on a pull request or off one: the flake rule below
  (fix the root, never retry) still holds. `scripts/ci/macos-smoke-verdict.sh` judges the attempts: any pass is green; any failure that ran is
  red; no attempt having run is `macOS runner not available; advisory on PRs` (green, warning) on a pull request and
  `macOS runner not available after N attempt(s)` (red, with "not a smoke failure" and "re-run the job") elsewhere.
  It writes the same line to the job summary.
- **The realworld macOS proofs** (`Containment (macOS)`, `Sandbox Shell (Safari)`, `Harness Contract
(macos-15)` and the nightly `Harness Contract (latest) (macos-15)`) carry a pull-request-only
  `continue-on-error`, so on a PR neither a lost runner nor a failed proof reddens the workflow; the Linux legs
  are not masked. The mask cannot tell the two apart (GitHub reports a masked failure as a success), so a real
  macOS failure on a PR is visible only in that job's log. That is accepted: these are the realworld tier, which
  never gated a PR or a release ([Release gating](#release-gating)). `macOS Advisory`
  (`scripts/ci/macos-advisory.sh`) writes the summary line when a job was cancelled. On `main` and the nightly
  they run unmasked, **once** (no re-queue), and `report` files an issue when one fails; a job that never got a
  runner there is cancelled and is not reported, and the next push or nightly runs it again.
- **The raw macOS check can still read "cancelled".** A check run GitHub cancelled stays cancelled whatever the
  workflow does. What the policy changes is every verdict built on it: `Smoke darwin-arm64 / Verdict`
  is green on a PR whose macOS smoke never started, and no required Linux check depends on a macOS job. Merge on the
  Linux checks and `Verdict`; read a cancelled raw macOS check as "no runner", not as a failure.
- **Held by `scripts/validate/macos-relevance.sh`** (section 7): `ci.yaml` calls `smoke-darwin.yaml` as advisory
  on pull requests only, with no macOS leg in the Linux `smoke` matrix; `cd.yaml` calls it with
  `advisory: false` and `goreleaser` needs it; the three attempts are `macos-15` with a ceiling and a `started`
  marker; the backoffs re-queue only a never-started attempt and never on a pull request; the realworld and
  nightly `continue-on-error` masks only macOS legs, only on a pull request; no workflow outside the policy
  names a macOS runner; none asks for a paid or self-hosted one; the verdict script decides the canned cases
  above as written (including an `abandoned` attempt and one that failed before its first step); and the
  `vars.MACOS_SMOKE` switch below is wired as written.

### The owner's switch: `vars.MACOS_SMOKE`

When the macOS pool has had no runner for hours, every release is held behind `Smoke darwin-arm64`. The
repository variable **`MACOS_SMOKE`** is the owner's way out, the macOS twin of `vars.CI_RUNNER_POOL`:

- **`MACOS_SMOKE=skip`** makes the `smoke-darwin` job in `ci.yaml` and `cd.yaml` not run at all
  (a job-level `if:`), so nothing waits 15 minutes for a runner. `CI` still succeeds, so `Release` still runs, and
  `GoReleaser Publish` runs when the smoke was **skipped by the switch** as well as when it passed. It never runs
  past a failed `compile` or a smoke that ran and failed.
- **It skips the release `compile` too.** `compile` in `cd.yaml` exists only to feed `smoke-darwin`, so the switch
  skips both and `goreleaser` starts at once instead of waiting 1.5-2.5 minutes for a build nobody uses. The gate
  has two exclusive halves: switch off, `compile` AND the smoke both `success`; switch on, both `skipped`. A mixed
  state (a variable flipped mid-run) publishes nothing.
- **It never skips a pre-release.** A tag with a `-` (`vX.Y.Z-rc.N`) runs `compile` and `smoke-darwin` whatever the
  switch says, and `goreleaser` publishes it only after both pass: a release candidate is never published with its
  darwin binary unproven. (`sign` does not run for it either.)
- **It ships an unproven darwin binary.** Nothing else runs the cross-compiled darwin binary, so while the switch is
  on, a release is published without the darwin binary having started once on a Mac.
- **It is never silent.** `compile` (`ci.yaml`) and `goreleaser` (`cd.yaml`) run
  `scripts/ci/macos-smoke-skipped.sh`, which writes the warning and job-summary line `macOS smoke skipped by
vars.MACOS_SMOKE=skip (owner); darwin binary released unproven`.
- **Unset, or any value but `skip`, is today's behaviour**: advisory on a pull request, required and retried
  elsewhere. GitHub compares strings case-insensitively, so `SKIP` also skips, and it also warns.
- **Turn it off** with `gh variable delete MACOS_SMOKE` as soon as GitHub's macOS pool is back. Turn it on with
  `gh variable set MACOS_SMOKE --body skip`.

## Workflow split

| Workflow                      | Trigger                                                                                                                                                                                                                | Responsibility                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CI                            | PR opened/pushed/reopened; `full-ci` or `ready` labeled; base changed; `main`; dispatch                                                                                                                                | Quick every push (into `rebuild/5.0-after`: only Ready CI, a `train/*` head or `full-ci`, see [Ready CI](#ready-ci-and-no-ci-while-in-progress)); Full on labeled PRs and every non-PR run; exact-head Full CI status                                                                                                                                                                                                                                                                                                                             |
| Speed check (daily)           | `workflow_dispatch` (always measures; takes an optional full `sha`, how a live round is measured), and a push to `rebuild/5.0-after` at most once in 24 h; never more than 10 measurements in 24 h (`perf-daily.yaml`) | every speed and size budget in six parts of ~3-6 min on 4x8 runners; red includes a cancel, a timeout, a missing part or a part that broke before it measured, and a red day opens the `speed-red` issue "Daily speed check red" (closed when green); a skipped push says "measured by run N (started <time>)" and is green; the 11th measurement of a day is refused, green and "NOT MEASURED"                                                                                                                                                   |
| Integration (5.0-after)       | dispatch (the lane lead sends one on the base head each morning; the `schedule` at 3 AM Pacific fires only from `main`), and every push to `rebuild/5.0-after` (`int-after.yaml`)                                      | the full integration set on the rebuild branch, 60 min; red includes a timeout, and a red night opens the `nightly-red` issue "Nightly full CI red" (closed when green). A push or a `gate: true` dispatch runs the set only when no run of this workflow on the branch started its integration part in the last 2 h and is green or still running (otherwise "covered by run N (started <time>)", green only if that run ends green; at most 12 runs a day); a plain dispatch always runs, and `Verdict` and `Guard` fail any other skipped push |
| E2E Slow                      | nightly, dispatch, relevant PRs with `full-ci`                                                                                                                                                                         | slow journeys, existing advisory summary                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Train Bisect                  | dispatch only (the merge-train cutter or a lead)                                                                                                                                                                       | the named failing test files on one commit, 4x8, no ledger, no status (`train-bisect.yaml`, [Targeted re-run](#targeted-re-run))                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Realworld                     | nightly, dispatch (timing tests); `main` and relevant PRs with `full-ci` (macOS and tmux 3.8 proofs only)                                                                                                              | machine budgets (nightly), macOS proofs and pinned harness contract; advisory                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Harness Contract (latest)     | nightly, dispatch                                                                                                                                                                                                      | upstream drift and issue reports                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Smoke darwin-arm64 (reusable) | called by CI and CD                                                                                                                                                                                                    | existing advisory PR / required release policy                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Release                       | successful CI on `main`                                                                                                                                                                                                | version, changelog and release tag                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| CD                            | release tag                                                                                                                                                                                                            | compile, required darwin smoke, publish                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

The fast E2E jobs now live in `ci.yaml`; there is no separate `e2e.yaml`.
Realworld and Slow remain advisory and outside the Full CI verdict. Release still
waits on the entire CI workflow on `main`, where Quick and Full both run — or, when the merged pull
request already proved the identical tree, are replaced by that proof ([Proof reuse on
main](#proof-reuse-on-main)).

## CI jobs

| Job                                    | Check name                             | Work                                                                                                                                                                                                                                                                                              |
| -------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `proof`                                | Proof Reuse                            | every event that runs anything: `proof-reuse.sh` answers `proved=true\|false` (always `false` off `main`); GitHub, no Nix; [Proof reuse on main](#proof-reuse-on-main)                                                                                                                            |
| `quick-shards`                         | Quick Shards (a), (b)                  | `quick.sh --job <a\|b>`: that job's unit groups and scripts parts, three side by side on an 8x16; uploads `coverage-quick-<part>`                                                                                                                                                                 |
| `quick`                                | Quick Checks                           | `quick.sh --judge`: downloads both shards' reports, then the unit ledger and the guarantee/tick proofs; red when a shard was                                                                                                                                                                      |
| `static`                               | Static Checks (a), (b)                 | `quick.sh --static --job <a\|b>`: (a) typecheck, build (the build part runs the Nix install bundle and four Worker dry-runs), whole-tree guards; (b) format, gates; uploads `static-parts-<a\|b>`                                                                                                 |
| `folder`                               | Folder Checks                          | `node-proof-folder.sh`: One Folder, the composition guard and the size/churn check against the pull request body; the train head into `rebuild/5.0-after` only; GitHub, Nix, no Namespace cores; a report, not part of Full CI                                                                    |
| `perf-scope`                           | Perf Scope                             | does this push reach any perf test? GitHub, before the perf runner is requested; a push to `main` answers "all" in seconds with no Nix ([below](#performance-tests-report-only-on-prs-blocking-on-main))                                                                                          |
| `perf`                                 | Performance Tests                      | `test.sh perf`: the speed/size budgets on their own runner; report-only on a PR, blocking on `main`; `needs` `perf-scope` and skips a pull request that reaches no perf test ([below](#performance-tests-report-only-on-prs-blocking-on-main))                                                    |
| `local-proof`                          | Local Proof                            | Ready CI's first job (GitHub, Bun, no Nix): `local-proof-check.ts` finds the `Local-Proof:` trailer for THIS tree; a miss fails with `no local proof for tree <T>: run task ci:prove and push` and Quick, Static and the counters never start ([Ready CI](#ready-ci-and-no-ci-while-in-progress)) |
| `ready-pending`, `ready-drop`, `ready` | Ready CI Pending, Drop Ready, Ready CI | the `Ready CI` status: pending on `ready`, pending again after a push removes `ready`, and the verdict; GitHub, no Nix                                                                                                                                                                            |
| `train-verdict`                        | Recover Train CI                       | a late train label copies the original full run’s verdict, after validating the exact head and cutter identity; GitHub, no second suite                                                                                                                                                           |
| `full-pending`                         | Full CI Pending                        | immediately posts pending `Full CI` on `github.event.pull_request.head.sha`                                                                                                                                                                                                                       |
| `int-shards`                           | Integration Shards (a)–(d)             | `integration.sh shards <part>`: the six groups of that part side by side on an 8x16                                                                                                                                                                                                               |
| `int`                                  | Integration Tests                      | `integration.sh ledger`: merges the four parts and judges their 100% ledger, the guarantees and the parity ticks                                                                                                                                                                                  |
| `full-gates`                           | Full Gates                             | both Knip checks and route agreement, serially (format runs in Quick only)                                                                                                                                                                                                                        |
| `compile`                              | Compile Binaries                       | compile, list and upload the binaries, then check `dist/bin` against its manifest (~110 s); the smokes and `sit` hang on it                                                                                                                                                                       |
| `sit`                                  | SIT (a), (b), (c)                      | `test.sh sit <a\|b\|c>`: download `cli-binaries` (held to the manifest), run one third of the SIT files (`scripts/ci/sit-halves.ts`, dealt by `config/sit-seconds.tsv`); `needs.sit.result` is one answer, only `success` passes `Full CI`                                                        |
| `smoke`                                | Smoke linux-\*                         | both Linux targets                                                                                                                                                                                                                                                                                |
| `smoke-darwin`                         | Smoke darwin-arm64                     | reusable smoke and existing owner skip/advisory policy                                                                                                                                                                                                                                            |
| `pwa-relevance`                        | PWA Relevance                          | does this pull request change anything the PWA browser gate reads (`pwa-relevance.sh`); GitHub, no Nix                                                                                                                                                                                            |
| `pwa-screenshot`                       | PWA Settings Geometry / Full Gallery   | `needs: pwa-relevance`; skipped (and accepted by the verdict) only when it succeeded with `run == false`; existing geometry assertions and evidence                                                                                                                                               |
| `relevance`                            | E2E Relevance                          | decide whether journeys have anything to prove                                                                                                                                                                                                                                                    |
| `journeys`                             | E2E Shard (1..3)                       | existing three fast shards                                                                                                                                                                                                                                                                        |
| `summary`                              | E2E Journeys                           | existing relevance/advisory verdict                                                                                                                                                                                                                                                               |
| `full`                                 | Full CI                                | always judges all needed jobs when this is a full-set event; posts head-SHA status                                                                                                                                                                                                                |

### The daily speed check

**The speed budgets run once a day in a workflow of their own, `perf-daily.yaml` ("Speed check (daily)"), and a red or unfinished day is seen.** Before, they were the `perf` job of `int-after.yaml` and ran red for days unseen: a landing proved by a train skips that workflow's jobs, the dispatched nights were cancelled at their cap, and nobody took a cancel for red. Decided by the lead.

- **When.** A push to `rebuild/5.0-after` measures unless another run of the workflow on that branch started in the last 24 h (`FY_PERF_DAILY_HOURS`) and is still going or has FINISHED measuring (every one of the six parts measured: ended `success`, or `failure` in its "Run the perf tier" step). A red finished run holds the day on purpose; a `workflow_dispatch` always measures (the gate's concurrency group has the event in it, so a push never replaces a dispatch), and is how a fix is proved. A run with a part cancelled, timed out, missing, or broken before it measured (checkout, Nix, the runner: its job failed but not that step) holds nothing. The gate reads the last 100 runs (a day can hold 60 pushes). A gate that cannot ask GitHub measures. A skipped push says `measured by run <id> (started <time>)` and is green. There is no `schedule` line: GitHub fires one only from the default branch, and this file is not on `main`.
- **A live round, by hand (`sha`).** After each round goes live whoever runs the lane starts the workflow by hand with that round's commit: `gh workflow run perf-daily.yaml --ref rebuild/5.0-after -f sha=<the full 40-character sha>`. A start by hand always measures and, being a run that started in the last 24 h, holds the day for the pushes after it. The `sha` input is optional; given, it must be a commit of `rebuild/5.0-after` (the gate asks GitHub to compare `rebuild/5.0-after...<sha>` and wants `behind` or `identical`), else the run is refused with a sentence and ends RED with no issue (an issue is for a day, not for a typo). The speed parts check out exactly that commit and the verdict names it in its green line and in the report ("given by hand"). Without `sha` a start measures the head it was started on.
- **The cap: 10 a day.** The gate counts the runs of this workflow on the branch that started in the last 24 h and are going or have finished measuring (a cancelled, timed out or broken run is not counted), by hand and by push together (`FY_PERF_DAILY_MAX`, 10). The 11th is refused with a sentence and ends GREEN and clearly "NOT MEASURED" (`not_measured` / `refusal=cap` outputs; `verdict` prints it and touches no issue); start it again when an earlier one is more than 24 h old. A GitHub that cannot be asked for the count measures (it stops asking at the cap).
- **Declared limits of a start by hand.** (1) A green run for a commit that is NOT the head of `rebuild/5.0-after` (compare does not say `identical`) closes an open issue only when every commit that issue names ("Commit `<sha>`" in its report and comments) is an ancestor of the measured one (`ahead` or `identical`); else "the issue stays open"; a red one still opens or comments. (2) The speed parts check out the OLD commit, its scripts and `install-nix` included, while the gate and the verdict are the head's: use it for recent rounds; a commit from before the parts existed ends "a part broke" with an issue. (3) Two starts by hand close together wait behind one gate group: GitHub keeps one waiting job per group, the other gate is cancelled and its verdict goes red with an issue ("the gate did not succeed"); start them a minute apart. (4) `watch` reads only the newest run, so a green hand start for an older commit also quiets it.
- **What it runs.** The six `Speed Tests (<part>/6)` jobs the nightly had, unchanged (4x8 runners, two processes, 15 minutes; each part is `scripts/ci/perf-split.ts part <i>/6`; see the next section for why six). `ci.yaml`'s own `perf` job (a pull request, `main`) is untouched.
- **Red is red.** `verdict` (always runs; `issues: write` is on that job alone) is red when the gate did not succeed, when a part failed and when the run did not finish. The headline says which, and says every true one: "a measurement is over its budget" (a part named a file), "a part broke before it measured" (a part failed and named no file, or failed before its perf step) and "the run did not finish" (cancelled, timed out, skipped though the gate said run, a part missing). Red opens or comments on ONE issue "Daily speed check red" (label `speed-red`, assigned to `FY_PERF_DAILY_OWNER`) with each failing file, both attempts' times and its `(fail)`, `Expected` and `Received` lines (`perf-tier.sh` writes them to `summary.md` in the uploaded `perf-results-<part>`; a file that was killed and so not re-run has the ones its first attempt printed before the kill, found between its ▶ and ■ lines, which `perf-run-files.sh` writes to `console.log` as well as the job log), then the parts that failed and named no file, then the parts that did not finish. A green day closes every open issue of that title. Each issue call is tried three times (`FY_PERF_DAILY_RETRY_SECONDS` apart) and a create lists the open issues again first; an issue that could not be written is said in the run summary and the run is still red. **Only a run on `rebuild/5.0-after` touches the issue**: on any other branch the verdict prints what it would have done, unless `FY_PERF_DAILY_ISSUE_TITLE` is set (a probe names its own issue); the exit code is the same. A gate that said no is green and touches no issue. So is a push whose waiting gate a newer push replaced (GitHub keeps one waiting job per group): the newer run decides, and the verdict says `superseded by run <id>`. A gate that did not succeed on a push is judged by the gate's own search first: when another run holds the day it says `measured by run <id>` and touches no issue.
- **A timer outside GitHub.** `git show origin/rebuild/5.0-after:scripts/ci/perf-daily.sh | bash -s watch` reads GitHub only, writes nothing, prints one line per bad state and nothing when all is well: `red <run id> <url> <first failing files | did not finish>` for the newest measured run when it did not end green, and `silent <hours> h` when a push came after the last measuring run's day (its start + 24 h) and no run finished measuring in the last 36 h (where none ever finished: a push in the last 24 h). It stays quiet while a run that started under an hour ago is going. Exit 1 with one stderr line when GitHub cannot be asked. `FY_PERF_DAILY_REPO` and `FY_PERF_DAILY_BRANCH` fix the repository and branch (defaults: `gh repo view`, `rebuild/5.0-after`). Times come from `jq`, so it runs on a Mac too.
- **Not covered.** Nothing runs the `watch` timer yet, so a day that goes wrong without a verdict (the workflow disabled, a run force-cancelled) is seen only by someone who runs it; and a day whose run is cancelled by hand and never repeated stays red until a dispatch or a later push measures.

### Performance Tests: report-only on PRs, blocking on `main`; a PR runs only what it reaches

Lead ruling 2026-11-16. Runner load swings the same perf tests 618-2273 ms on identical code (52 `perf` jobs, one afternoon, suite wall 121-327 s), so a budget cannot gate a pull request, and no budget was raised.

- **On a pull request** the `perf` job still runs and shows its result (`scripts/ci/perf-tier.sh`: a "⚠ perf: N over budget (report-only on PRs)" line, each failed test with its time, a `perf-failed: <files>` line), exits 0, and `full-status.sh` does not count it: Full CI passes whatever the job did. It is not a required check.
- **On a push to `main`** it blocks, with ONE automatic re-run of just the failing files (one process per file). A file that passes the re-run passes (`perf-flaked:` names it); a file that fails twice fails the job, both attempts' times are printed and `perf-failed: <files>` names it. A file that shows up there twice in a row on `main` gets a fixer: the line is the whole signal, there is no bot and no issue.
- **While `FY_TRAIN_PERF_BLOCKING` is not `true` a pull request runs no perf at all** (owner, 2026-12-21, task I39: 229 runs, 2,254 job-minutes, 0 failures, and it gates nothing in 5.0). `perf-scope-gate.sh` answers `run=false`, so the 4x8 is never requested, and `full-status.sh` already accepts a skipped perf on a pull request. `main` pushes still run the whole tier (proof reuse needs it), and flipping the flag to `true` brings the scoped run below back.
- **A pull request runs only the perf files its change reaches, and none when it reaches none** (owner, 2026-12-17: "CI should be cheap!"). The `perf` job was ~10.5 min on a 4x8 on EVERY pull request push (run 50049742118: the step "Run the perf tier" took 621 s) = **~42 unit-minutes a push**, a quarter of a push's bill. Now `perf-scope` (`ubuntu-latest`, free, `scripts/ci/perf-scope.ts`) decides BEFORE the Namespace runner is requested, and `perf` `needs` it and starts unless its `run` output is exactly `false`. A skip bills **0 Namespace minutes** for perf (the scope job is GitHub time); a scoped run bills the job's fixed start (an estimate: 1-2 min) plus only the files it runs. The decision reuses the [changed-plugin scope](#ci-jobs)'s gate, allowlist, manifest rules and plugin graph, and every doubt runs the file. **Perf on `main`, a dispatch, any other base and a pull request with the `full-ci` label runs the whole tier exactly as before and stays blocking there**: `perf-scope-gate.sh` answers `run=true` for them in a second with no Nix, and an empty output (the scope job crashed, timed out or was cancelled) is a whole-tier run too, because `perf-scope` is `continue-on-error`. The rules, in order:
  - Not a scopable pull request, no diff, an empty diff, a path that is not a plain repository path: the whole tier.
  - Every changed path must be one of three kinds, or the whole tier runs (the allowlist is the only list): a **plugin** path (Quick's rules: a `package.json`, a manifest or fragment, a `ports-pending` record is the whole tier); a **platform** path under `packages/` (core, app, cli, std: never a `package.json`); or an **inert** path (`docs/`, a markdown file at the root, `Casks/`, the changelogs, `VERSION`, `LICENSE`, a workflow other than `ci.yaml`). `scripts/`, `nix/`, `config/`, `.github/actions/`, `ci.yaml`, `bunfig*`, `bun.lock` and every root manifest are the whole tier: they ARE the perf job's environment.
  - A perf file runs when (a) it carries an unresolved doubt, below; (b) its own plugin is selected (the changed plugins plus everything that depends on them, over the graph with every test file's imports left out and Quick's hub rule off: a platform package depending on a plugin is not "everything" here, because the platform perf files' reach is read, not assumed); (c) a checked `// scope-deps:` names a selected plugin; or (d) **it imports a changed file**. (d) is read from the perf file itself, file by file, in any package: every import, re-export and literal dynamic import, a package import through that package's `exports`, a relative-prefix template `import(\`./views/${x}.tsx\`)` landing on every file under the prefix. A plugin's own tests and markdown do not select the plugin (they matter only when imported, which (d) sees).
  - **Doubts always run** (but not on an inert-only change, which no perf test reads): an `import()` with no literal specifier and no relative prefix, an import that resolves to no file, a test that reads the source tree by path (`scope-readers.ts`, Quick's rule, helpers included), `// scope-deps: all`, or a declaration naming a platform package.
  - A perf file the scope never saw is not skipped: the scope outputs the files to SKIP (`FY_PERF_SKIP`), and `test.sh perf` runs everything it enumerates that is not named. A name that matches nothing is ignored; nothing here can add a file to a run.
  - The decision is printed in the step summary of `Perf Scope`: `Perf scope: SCOPED - n of m perf test files run ...` with a `run`/`skip` line each and why, `Perf scope: FULL - <reason>`, or `Perf skipped: <why>`.
  - **Measured** over the last 300 non-merge commits of `rebuild/5.0-after` taken one at a time (2026-12-17, the real graph and 113 perf files): 60 (20%) are the whole tier (a manifest, `bun.lock`, `scripts/`, ...), 2 reach no perf test, and 238 run a part: the mean part is 59% of the files (71 commits run 20-40%, 162 run 60-80%), so the mean push runs **~67% of the perf files, ~33% fewer than before: ~14 of the 42 unit-minutes saved a push, 100% of them (~42) for a push that reaches none** (docs, a unit test, a platform file no perf test imports). Counts are by FILE, not by time, and a pull request's diff is larger than a commit's, so read it as an estimate; the per-push numbers are in the `Perf Scope` summary of every run. The floor is 25 perf files that always run (23 flagged readers, mostly the kernel's fake-filesystem test host, a false positive of Quick's reader rule) and the plugin-registry importers: a perf file that imports a plugin's registry reaches every plugin file, honestly. Declaring `// scope-deps: self` in the false-positive readers is the next saving.
  - **Declared gaps** (accepted because perf is report-only on a pull request and `main` runs the whole tier, blocking): a perf test that SPAWNS a process loading code the test never imports, and one that reads a file by a path built from plain strings, reach code the import graph cannot see. Quick's scope has the same two.
  - Tests: `scripts/ci/perf-scope.test.ts` (the decision, the gate script, `test.sh perf`'s skip handling, the file reader on real fixtures and the real workspace) and `scripts/test/ci-sets.ts` (the `perf-scope` job's events, environment and `needs` wiring, and that a failed or empty scope starts `perf`; `perf` still starts on exactly Quick's events and still never reads `proof`).
- **A reused proof never covers perf.** A pull request's perf result is advisory, so it is no evidence about `main`'s: the `perf` job does not `need` `proof` and runs on EVERY push to `main`, even when [proof reuse](#proof-reuse-on-main) skips every other job, and the reused verdict in `full-status.sh` requires `perf` to have `success`ed (a skipped, failed or cancelled perf job fails `main`). A file that also fails to load in a process where another file named its failure is retried with it, not passed by omission. `scripts/test/ci-sets.ts` pins the case: advisory PR perf failure, identical-tree push with proof reuse, perf runs and its failure fails `main`.

**What blocks is owned by the testing standard**: [What blocks, on a train](../testing/index.md) (the bullet "What blocks, on a train (owner, 2026-12-18): p90, never a max"). A perf test fails only when its **p90 is over the budget or one sample reaches 10x the budget**; a p99 over the budget is a `perf-warn:` line, never a failure. This page does not restate that rule; it says where the arithmetic lives and what the perf job does with it.

- **One place computes it**: `@ferretry/std/testing/gaps` (`packages/std/testing/gaps.ts`). Every entry point - `holdProblems` (gaps between 1 ms ticks, from `gapsOfRepeated`), `GapTally.problems` (millions of samples, counted), `callProblems` (calls timed by `timeCalls` / `timeCallsSync`) - applies the same verdict, so a test never computes its own percentile. A test asserts `expect(holdProblems(gaps, budgetMs)).toEqual([])` (or `callProblems`) and keeps its own budget; **the budget does not move**.
- **Samples**: a p90 is real from 11 samples (`sorted[floor(n × 0.9)]` is the max at n ≤ 10), and the reported p99 is real from 101 (below that it is the max, and the `perf-warn:` line says so with its `n=`). A call under about 30 ms runs 101 times, a slower one 11 to 31 (`P90_CALLS`); `gapsOfRepeated` repeats until 101 gaps. The helper blocks below 11 samples and says so.
- **The report**: when a p99 is over its budget the helper prints one line, `perf-warn: <test file>:<line>: p99 X ms over budget Y ms (n=N; p90 Z ms, K calls over)` (the file and line are the assertion's; bun gives a helper no test name). `perf-tier.sh` collects them under `perf-warn: N p99 over budget (reported, not blocking)` in the job summary, so a trend is one grep. The old "at most 2 over budget" is not a blocker; the count rides on that line.
- **What stays as it was:** a ratio / linear-time check (it compares two runs of the same machine), a test that waits on a real timer deadline (a 2 s deadline is not a sample), and a best-of-N test (already a stricter statistic than a max). A slow RUN (the whole process starved) is not fixed by a percentile inside the run; that is what the blocking re-run on `main` is for.
- **Every gap and call is timed on the shared slice clock** (`packages/std/testing/slice-clock.ts`): wall time minus the main thread's run-queue wait (`/proc/<pid>/schedstat`) and minus cgroup CPU-quota throttling (cgroup v2 `cpu.stat`), so `gapsOf`, `timeCalls` and `timeCallsSync` charge a busy or capped runner to the host, not the code; hypervisor steal cannot be attributed to one thread, so it is marked, not subtracted (the testing standard's perf section has the declared gaps). A gap in which throttling or steal advanced is counted as starved, and the helper prints one `perf-note:` line saying so.

- **The 7 files that cost minutes a call (auto train PR 1c): a smaller fixture and a p90 of 11, the budget scaled by the measured ratio** (owner's pick via lizzette, 2026-12-17; the other pick was best-of-3). 101 calls of these was ~37, 33 and ~70 minutes (the two `config-*-boot` files and `adversarial-bound`), 7-10 minutes (`service-hidden`, `repo-walk`) and 6-8 minutes (`stream-speaker`, `voice-chat-speakable`). The rule used per file:
  - **Cheap call (under 30 ms): the same fixture and budget, 101 calls** (`voice-chat-speakable`'s cheap cases, `adversarial-bound`'s refused-before-read text).
  - **Slow call: 11 calls and a p90, on a fixture of HALF the size under HALF the budget** (`config-real-schema-boot`, `config-alias-boot`, `adversarial-bound`'s word shapes, `service-hidden`). The budget is the old one times the **measured** cost ratio (each file's header and the pull request give the numbers: 0.44-0.55 for a half-size text, so linear), never a guessed number.
  - **Half is the smallest fixture that still catches what the file guards.** A quadratic path costing C at the old size costs C/4 at half against half the budget, so it fails from C > 2x the old budget (3 s for the 1500 ms files); at a quarter it would need 4x (6 s) and the shapes the files name (4-16 s, "minutes") would start to pass. A fixture is shrunk no further, and a file that cannot be shrunk keeps its fixture and runs 11 calls (`stream-speaker`: its embed and decode delays ARE the scenario, and halving them would halve 15 ms and 60 ms against the same timer jitter).
  - **`repo-walk`'s disk walk is off the clock: it counts file calls** (the lead's pick, 2026-12-18, after CI read its p90 at 5.4-6.0 s against 4.0 s locally, 1.35-1.58x, because the other perf process shares the runner, so any budget near the cost flaked and shrinking the fixture keeps the ratio). The old bug did not make the walk slower per call, it made MORE calls per folder (the wide project folder was listed, and every ancestor's sign-in markers looked up, again for each child). The test wraps the kernel's roots port, counts every call that touches the disk (all but `root` and `resolve`) and asserts at most 24 per folder + 100 fixed. Measured: exactly 24 per folder + 39 fixed at 50, 100 and 200 folders, and about 85 per folder with the scan's look memory off (`{ remember: true }` -> `{}` fails the test: 16,869 calls against 4,900) or one extra `lstat` per folder (5,039). A count does not grow with the fixture, so 200 folders are enough (one extra call per folder needs more than 61), and the walk runs once. The memory walk keeps its p90 of 11 under 2 s: that clock guards the algorithm.
  - **A series that boots a host shares ONE claimed home** (`bootsCappedCalls`, `homeHolding`): claiming a home (a first boot) costs more than the read being timed, and the host is stopped between calls so each call is a cold read.
  - **What stays as it was:** `adversarial-bound`'s door tests (validate/write, reload/read) already keep the best of up to three CPU samples, a stricter statistic than a max.
  - **Numbers (local, one file at a time, `uptime` load 20-55, wall including ~0.3 s of Bun start):** `config-real-schema-boot` 22.3 -> 93 s (29 boots x 11; one boot 377 ms at the cap, 178 at half, 82 at a quarter), `config-alias-boot` 24.2 -> 119 s (52 shapes x 11), `adversarial-bound` 49.7 -> 87 s (the word-shape tests; the same 11 calls at the full cap took 166 s, ratio half/full median 0.44, max 0.8 on 110 series), `service-hidden` 5.0 -> 34 s (half/full 0.51-0.55 on the four shapes), `repo-walk` 5.2 -> 1.5 s (the disk walk is one walk of 200 folders judged by its file-call count, not 11 timed walks of 500; the 30-38 s of the half-size version is gone), `stream-speaker` 4.4 -> 42 s (not shrunk), `voice-chat-speakable` (realworld tier, not in the perf split) 1.0 -> 16 s. **+~275 s serial across the 7 files, about +140 s on each of the two perf processes**; the same run at load 55-80 took 214 / 267 / 163 / 38 / 14 / 43 / 30 s, so the weights in `config/perf-seconds.tsv` were first the quieter run. They are now the MEAN of the two 1c CI runs (50172581453 and 50178413353; `perf-split.ts refresh --runs 2`), except `repo-walk`, set to 2.0 s for the new test. On those runs' real test seconds the old table split the files 807 / 573 s and 829 / 626 s (process A / B) and the refreshed table 693 / 688 s and 725 / 730 s, so the long process drops by about 100-115 s.

**The two perf processes are split by measured seconds, not by file count.** `scripts/ci/perf-split.ts` takes the files heaviest first and gives each to the process with the least so far; the weights are `config/perf-seconds.tsv` (test seconds per file from a real `perf` job; a file with no row weighs the median row). The one real run measured gave 708 s against 354 s by file count (two long files in the same process). `perf-tier.sh` uses the split only when it assigns every file exactly once, otherwise it splits round-robin and says so (a dropped file would pass by omission). Refresh the table from a run's `perf-results` artifact with `perf-split.ts refresh` (the command is in the file's header); a row that names no file fails `perf-split.test.ts`.
Numbers behind both decisions. Conversions (local, one file at a time, `uptime` load 19-21, wall including ~0.3 s of Bun start, 43 files): **61.5 s before, 161.5 s after (+100 s serial, about +50 s on each of the two processes)**; the biggest movers are `agent-config-alias-bound` (2.9 → 26.0 s, 12 calls of 60-350 ms at 11 samples each), `issue-cap-bound` (5.4 → 12.7), `resolved-view` (2.1 → 10.1), `catalog-review-view` (2.5 → 8.9) and `stream-tail-speak` (0.6 → 6.3); the rest add 0-4 s each.

Split numbers (test seconds per process, from the `perf-results` of real pull-request runs). Before this PR's series: **612 s / 343 s** (708 s / 354 s wall). After the conversions, two real runs: with weights estimated from the earlier run the split ended at **624 / 438** and then **662 / 498**, while a round-robin split of the same per-file seconds was 600 / 462 and 610 / 549, so **one run's seconds, or an estimate, does not beat file count**: the same file swings 2-3× between runs (`net-command-value` 16 s then 55 s, `config-alias-boot` 18 s then 37 s). The table is therefore the **mean of those two runs** (1111 s of test seconds). Judged on each of the two runs' own per-file seconds (in-sample, so the best case): split by the mean **516 / 545** and **594 / 565** against round-robin **600 / 462** and **610 / 549**: the slow process 55 s (9%) and 16 s (3%) shorter. A split cannot beat that run-to-run noise; what it removes is the 612 / 343 case, where the two long files sat together. Refresh the table from several runs (`--runs <n>`) when the perf files change a lot.

**Why the performance tier is six parts, and how a hang names its file** (2026-12-22; the parts now run in the [daily speed check](#the-daily-speed-check)). The nightly's one `Performance Tests` job never finished: four dispatched runs in a row (GitHub runs 50994814190, 51011663717, 51115477000, 51182680302) were cancelled at the 20-minute cap, so the night was red every time and nobody read a speed. **It was not a hang.** Read from the four logs and the `perf-results` artifacts, and timed one file at a time on a test server (146 files, a hard `timeout 300` each, load average ~85): no file ran past its own end except one that is simply too long (`asks-index-fill`, below). The job was too long for its cap:

- **Attempt 1:** 146 files, ~1,470 s of test time (run 51182680302, summed per file from its artifact), on two processes = **11 and 13.7 min** (process 0 ended 22:21, process 1 22:23 in run 51182680302), 7 to 13 min in the other three.
- **The blocking re-run:** 11 to 12 files fail in every run (nine on the server run below), and each is run once more, one process per file, one after the other: ~80 s a file, **12 files = ~16 min**. The cap hit while the fourth to fifth re-run was going, every time. The two longest, `plugin-text-long-task` (240 s a try: **this was the one "never settles" in the set**, fixed here, below) and `asks-index-fill` (600,000 asks seeded into a SQLite file; `SQLITE_FULL` after 57-74 s on the runner's 4 GB tmpfs, ~7 GB of WAL needed, and over 300 s on a big disk) are in that list.
- **Nothing said which file was running.** `perf-run-files.sh` wrote each share's output to a file and `perf-tier.sh` printed it only after the share ended, so a cancelled job's log held the setup and then nothing.

What changed: (1) the nightly job is a matrix of parts (`matrix.parts` = 6, `FY_PERF_PART=<i>/<n>`; `scripts/ci/perf-split.ts part`, the same longest-first split by `config/perf-seconds.tsv`, every file in exactly one part, a part with no file or a bad spelling fails and never runs the whole tier or nothing; `perf-split.test.ts` also fails when the matrix list and `matrix.parts` differ). The weights were refreshed from the four runs (they had no row for 36 of the 146 files, among them the 240 s, the 230 s and the 70 s one, which weighed the median). (2) Every file prints `▶ perf <share> file i/n: <path>` and `■ ... exit <code> in <s> s` to the job log as it runs, a file has a hard wall cap (`FY_PERF_FILE_SECONDS`, 360 in the nightly) beside the 300 s silence rule, and a killed file prints `GROUP TIMEOUT: group <the file>` with its last output at once and fails alone (the share goes on). (3) The re-run phase has a time budget (`FY_PERF_RERUN_SECONDS`, 150 on that day, 360 since 2026-12-24; a file the first attempt killed is not re-run): a file it has no time for is named `NOT re-run (out of time)`, stays failed and is in `perf-failed:`, and a re-run that starts inside it may not outlive it by much. (4) `timeout-minutes` went from 20 to **15** and is only the last backstop. The verdict reads the result of the whole matrix (any red part = red); each part uploads `perf-results-<part>`. The job has since moved from `int-after.yaml` to `perf-daily.yaml` (as `Speed Tests (<part>/6)`), and `nightly-int-verdict.sh` no longer reads it. `ci.yaml`'s `perf` job (pull requests, `main`) is not split: it shares the per-file output and caps, and runs the whole tier as before.

**The one file that waited for something that never happens** was `plugin-text-long-task` (conversation, real Chromium). Each of its two tests waited up to 120 s for `.dh-doc p` to count 2,000 paragraphs, but the chat \*windows\* its rows: about 24 rows (48 paragraphs) are in the page at a time (measured on a server with a 20 s probe: `rows=24 runs=48 docs=24`, scene ready, no page error), so the condition could never be true. It failed after 120 s, twice, and the blocking re-run did it all again: 4 x 120 s = 8 min of a job's life, every night, and a part of its own. The wait is now "every mounted row is a drawn document". Reading that fix back showed the walk behind it never scrolled: the fixture set `scrollTop` on `.fy-chat-log`, a grid that does not scroll (the transcript scrolls in `.fy-transcript`), so the first numbers after the wait fix (`asked=12`/`16`, about one screen) measured a still page. The walk now scrolls the real element with wheel input, and **the test fails when the walk did not move** (the chat at least five screens long, more than half its span travelled, ended at the first message). Measured on a server: travelled 202,103 of 202,103 px, `asked=280`/`420`, `long tasks off=[] on=[]`, the long-task budget unchanged, passes in 41 s. Its weight row went from 240 s to 37 s, which is why six parts were each ~170 s of test time on that day.

What this does **not** do (declared): it does not make the failing files pass. They fail on their own (a 25-row page that comes back empty, a p99 of 55 against 50, a transcript-bundle size check, a p99 over its budget), and the night stays red for them with each named in `perf-failed:`; the three files that seed several GB (`asks-index-fill`, `asks-work`, `board-work`) filled the 4 GB tmpfs of the 4x8 (`SQLITE_FULL`) until 2026-12-24; they now run on the runner's own disk (`config/perf-disk.txt`, read by `perf-run-files.sh`), with the same seeds and budgets: 253, 102 and 137 s there. The re-run budget went from 150 to 360 s with them, because a second run of the longest one needs more than 150 s, and the six jobs took 172 to 283 s from start to end (GitHub run 51496336186). What is provable only after the next dispatch: the part matrix's job names and artifact names on GitHub, `needs.speed.result` over a matrix, and each part's wall on a real 4x8.

**The merge gate is the commit status `Full CI` on the exact PR head SHA.** Quick
posts pending with `full set not run on this commit: add the full-ci label`. Full's
verdict posts success only after Quick and every required Full job passed (`PWA Relevance` included), allowing
only the existing explicit darwin skip, the E2E relevance skip, and a skipped `pwa-screenshot` when
`pwa-relevance` succeeded with `run == false`. A skipped Full job
on an unlabeled PR cannot turn the commit status green. Cancelled or failed jobs
cannot supply proof. Fork tokens cannot post statuses, so they cannot create a green gate.
**Only a `pull_request` run posts the status**: a `main` push or a `workflow_dispatch` (even on a PR branch,
which proves the branch alone and not its merge with `main`) only exits with the verdict, so a late green
dispatch can never replace a red pull-request status on the head.

The merger reads `gh api repos/kirinnee/ferretry/commits/<headSha>/statuses` and
requires the newest context `Full CI` from `github-actions[bot]` to be `success`,
alongside its existing checks. A new push has a new SHA and must earn its own proof.
After a real Full failure, the verdict removes `full-ci` from that same PR head,
so fix pushes run Quick until the PR is relabeled. Cancelled or superseded runs,
and skipped jobs without a real failure, do not remove it. Re-adding `full-ci` on the same head cancels
the old run: a cancelled job alone is ignored when a newer run of the workflow exists for that head SHA
(`actions/runs?head_sha=…`, id above `GITHUB_RUN_ID`; the verdict has `actions: read`), so the label that
was just re-added is never undone. A real `failure` always removes it. Only the Full verdict
has issue-label write permission; it rechecks the current PR head before removal.

Notable details:

- **Coverage is an artifact, and a gate.** `scripts/ci/test.sh` runs the tier with coverage and
  then asserts the ledger: every path is inside the tier's scope (`src/lib/` for unit,
  `src/adapters/` for int), the ledger is non-empty, every line is hit, and no source file is
  missing from it. The `coverage-<mode>` artifact uploads with `if: always()` so a failure is
  still inspectable. Tiers are described in [Testing](../testing/index.md).
- **Both tiers retain their complete group ledgers.** Quick runs all three unit
  groups and Integration runs all six integration groups from `config/test-groups.json`.
  Each group writes `coverage/<tier>/groups/<group>/lcov.info`. The in-job ledger
  refuses a missing group and requires one group's own 100% coverage per source
  file. Neither groups nor processes can borrow covered lines from siblings.
- **The int groups are balanced by measured test time.** `everything-else` used to hold 40 PWA
  browser-walk files (~350 s of per-file test time in one bun process) and was the last job to finish
  in most runs. 17 of them are now dealt out by name prefix in `config/test-groups.json` (`jump-latest-`,
  `chat-polish`, `chat-rerender` to `pwa-render`; `snooze`, `chat-history` and `agenda-` to `pwa-chat`;
  `inbox-` to `pwa-surfaces`; the `agenda-` walks sat in `daemon-runtime` first and, with that group's daemon
  suites in the same process, pushed a 4 GB runner to 91% RAM and were killed). All six groups share the one 8x16 `int`
  job, so a balanced deal is what keeps its wall near the slowest group. This costs the ledger nothing:
  the PWA has no `src/adapters`, and the `cli`, `fleet`, `protocol` and `relay` tests that cover those
  adapters stay in `everything-else` (`processes: 2`, whole packages dealt by file count). Rebalance by
  measuring per-file times from the job logs (bun prints each test's duration); a group name is a label
  for the CI job, not a promise about its contents.
- **The int tier warms Chrome before its clock starts.** The first Chrome a fresh runner starts is
  slow — on one slow VM longer than the agent browser's 20-second launch budget — so
  `scripts/ci/warm-chrome.sh` starts it once, headless, before the tests. A warm-up, not a gate or a
  retry: a Chrome that cannot start there is reported and left for the tests to fail on.
- **A known flake warns instead of blocking.** When every failing test in the unit or int tier is
  listed in `config/test-quarantine.json` (per int group too), `scripts/ci/quarantine.ts` reruns just those files once.
  If they pass, the job is green with a `::warning::` per test and a job-summary line naming its
  issue; the rerun's coverage is merged into the ledger before the 100% gate reads it. Any failure
  not on the list, or any error Bun reports outside a test, stays red. The rules are in
  [Testing](../testing/index.md#flaky-tests-and-the-quarantine).
- **SIT runs against the artifact, not a rebuild, in three parts.** SIT is the job `sit` (matrix `a`, `b`, `c`; `needs.sit.result` is the aggregate of the three, and `full-status.sh`
  takes only the literal word `success`: a missing, empty, skipped or cancelled `sit` is red): each leg downloads `cli-binaries` (held to the manifest by `.github/actions/download-binaries`, the
  same download the smokes do) and runs `scripts/ci/test.sh sit <part>`, so it tests the very bytes that were uploaded and never a rebuild, which is what makes it a black-box test of the
  shipped thing. The parts are dealt by `scripts/ci/sit-halves.ts` (the file keeps its old name; longest file first to the lightest part) on GitHub's own seconds of three green rounds
  (`config/sit-seconds.tsv`); `scripts/ci/sit-halves.test.ts` proves the three parts together are the whole SIT list, share no file (a row counts them), and that the list is what Bun collects with `bunfig.sit.toml`.
  **Two files run in a second process** (`ISOLATED` in `sit-halves.ts`: `relocate/import` and `relocate/two-daemons`, which boot two compiled daemons each): the part's other files run first in one `bun test`, then the isolated ones in a second `swept.sh bun test`, so their children and their RAM-backed test homes (`/fyt` is a tmpfs) are gone when the two daemons start. Run 51437007957 and train 24l had `SIT (b)` killed (exit 137, 4 GB runner) at the start of `import.sit` after 22 files; no runner was added.
  History: SIT was a job of its own, then (2026-12) the last step of `compile` (it was ~1-2 min of tests behind a ~25-35 s download), and grew to ~230 s of one bun process on a 2x4
  after the upload, with `smoke` and `smoke-darwin` waiting behind it; it is a job again, as two halves and (train 64) as three parts: 1,582 s of tests do not fit two legs of 15 minutes. `compile` now ends ~110 s in and the smokes start beside SIT. A whole-tier
  run (`test.sh sit`, a local run) still runs every file in one process. The scripts restore the executable bit the artifact download drops.
- **The Codex SIT runs on the one pinned Codex, and a missing one fails.** The SIT tests of `packages/plugins/codex` launch the release named by
  `CODEX_SIT_BINARY` and used to SKIP (exit 0) where it was unset, so a green SIT said nothing about Codex on the test servers or on GitHub.
  `config/codex-pin.json` pins the release (version, npm platform tarball URL, SHA-256, the one member to unpack);
  `scripts/ci/pin-codex.ts` downloads it once into `~/.cache/ferretry/codex`, checks the hash BEFORE it unpacks a byte, and prints the binary. `test.sh sit`
  installs it when `CI=true` or `CODEX_SIT_REQUIRED=1` and exits 1 when it cannot; the test files skip only when nothing requires the binary
  (`packages/plugins/codex/tests/support/sit-binary.ts`). The test servers' `fy-run` installs and exports it for every run.
- **The preview's publish download is cut at 2 minutes, tried once more, and never believed on its word.** In `pwa-pages-v5.yaml`,
  `publish-build`'s `actions/download-artifact` hung for 6 minutes (run 52211173162) and 80 s (52215608095) where 7 s is normal, and a
  second try took seconds. The same action can also stop part-way and exit 0 (see below), and `preview.sh publish` would then delete the
  public file the half build lacks. So each try has `timeout-minutes: 2` and `continue-on-error: true`, and `preview.sh check` (every file,
  every checksum, against the build's sha and run) judges what came: a step `whole` after the first try; when it is not green the folder is
  emptied and the download is made once more; a last step runs the check again WITHOUT `continue-on-error` and says one sentence when it
  fails. Nothing is changed before "Replace the release's files", so a repeat is safe. `token-jobs.json` holds the new pin of the job and
  `release-guards.sh` expects the two downloads.
- **A download is held to a manifest.** `actions/download-artifact` can stop part-way and still exit
  0 (actions/download-artifact#454): its log ends at `Starting download of artifact` with no digest
  line. That left `Smoke linux-x64-baseline` on `main` with no daemon in `dist/bin` while the other
  two smoke jobs took the same artifact whole. So `compile` writes `dist/bin/SHA256SUMS`
  (`scripts/ci/binaries-manifest.sh write`), and `smoke` takes the binaries only through
  `.github/actions/download-binaries`, which checks every file against it and, if one is short or
  missing, downloads once more into an empty directory with a `::warning::`. A second short download
  fails the step as an incomplete download, never as whatever ran next.
- **A browser gate asserts geometry, and never stores pixels.** `pwa-screenshot` runs the PWA's
  screenshot harness in `--settings-only` mode in light, and the whole gallery in dark, and fails on
  `assertNoSidewaysScroll` — the one layout defect a capture cannot show, because the capture is
  clipped to the viewport it overflows. The PNGs upload with `if: always()` as evidence; nothing
  compares them, and `.gitignore` keeps them out of the tree. The harness asserts its own tally of
  checks and the script requires that closing line, so a refactor that stops the checks running is
  red rather than green. Adding or removing a Settings surface means editing one integer, which is
  the churn this shape chose over re-baselining a directory of images. The dark leg walks the whole
  gallery, so a later section that hangs or fails is red on the PR that broke it rather than on the
  next person who needs its frames — and it owes the same Settings tallies a dark `--settings-only`
  leg would, which is why there is no such leg. The viewports are walked one after the other: walking
  them at once, as three software-rendered Chromes on a 4x8, timed out in 3 of 7 runs under load.
- **The browser gate runs only when something it reads changed.** The three legs are ~19% of the
  Namespace bill (measured 2026-10-29 to 11-06: 63k of 339k unit-minutes) and about a quarter of pull
  requests change nothing they read — a daemon-only, CLI-only or docs-only change. `pwa-relevance`
  (`PWA Relevance`, `scripts/ci/pwa-relevance.sh`) lists the pull request's files through the API
  (a rename counts both its old and new path; a pull request of 3000 files or more, which the files API
  cuts off, always runs) and writes `run=true|false`; `pwa-screenshot` has `needs: pwa-relevance` and
  one single-line `if:` that adds the `full-ci` label conjuncts to `!cancelled() && needs.pwa-relevance.outputs.run != 'false'`
  (the label gate cannot be a second `if:` key), and `pwa-relevance` carries the same label `if:` itself, so an unlabelled
  pull request runs neither. When it is `false` every
  leg is **skipped, and a skipped check counts as passed** — no stub check, no branch-protection change,
  and a job and not `paths-ignore` for the reason `E2E Relevance` gives. **Only a `false` skips the
  gate**: a relevance job that failed, timed out or was skipped leaves the output empty and the gate
  runs, so the job fails open as well as the script. Another job may `need` `pwa-screenshot` only if its
  own `if:` starts with `always()` or `!cancelled()` (the `Full CI` verdict; the validator reads the
  `needs:` as an inline list, a block list or a flow sequence over several lines). The gate's `if:` is a
  conjunction (no top-level `||`) of `!cancelled()`, the relevance conjunct and nothing else but
  **event conjuncts**: expressions over `github.event` / `github.event_name` (a label, an action) built
  from `==`, `!=`, `!`, `&&`, `||`, `contains()` and quoted strings, which is how the `full-ci` label
  narrows when the whole workflow runs the gate. A literal such as `false`, a `needs`, `steps`, `env`, `vars` or
  `secrets` expression, or any other function fails the validator. What it cannot judge is whether an
  event conjunct means what it should: a reviewer owns that. The decision is self-contained: it reads
  nothing but the pull request's file list, so it holds however and whenever the gate is triggered.
  - **What selects the gate**: anything under `packages/pwa/`, `packages/protocol/`, `packages/relay/`
    or `packages/fleet/` (the PWA's workspace closure: it imports all three, and `fleet` and `relay`
    import `protocol`), the toolchain (`flake.nix`, `flake.lock`, `nix/**`, `bun.lock`, any
    `package.json`, `bunfig*.toml`, `tsconfig*`), `.github/**`, `scripts/ci/**` and
    `scripts/local/setup.sh`. The list is generous: a path that is not certainly irrelevant is relevant.
    `main`, the nightly and `workflow_dispatch` always run it, and any doubt (not a pull request, an
    unreadable or empty file list) runs it.
  - **Held to the code, not to memory**: `scripts/validate/pwa-relevance.sh` (`a-pwa-relevance`)
    traces every import of the harness bundle (`harness/screenshot.ts`, `harness/main.tsx`)
    transitively, resolves each workspace package it imports through the manifests, and fails unless
    every file or package outside `packages/pwa/` selects the gate. It also fails if a docs-only or
    daemon-only change selects it, if a change that mixes docs with one input does not, if `main`,
    dispatch or any doubt would skip it, or if `ci.yaml` stops gating exactly `pwa-screenshot` on the
    decision or lets the relevance job grow a nix shell, a Namespace runner or a `needs`. It checks the
    fail-open `if:` and the allow-list of its other conjuncts, a dependant's `needs:` in all three YAML
    shapes (each tested against a fixture workflow), a rename moving an input out, a pull request over
    the files API's cut-off, that no relative import in the traced workspace packages leaves its own
    package, and that no `@ferretry/*` import in them names a package their `package.json` does not
    declare (bun hoisting would resolve it, the manifest-following trace would not).
  - **It adds ~10 s before the gate legs can request runners**: it is `ubuntu-latest` with a sparse
    checkout of `scripts/ci` and two API calls, and `pwa-screenshot` cannot ask for its Namespace runner
    until it has queued and run (more when GitHub is busy). The gate waits on it, so keep it bare.
- **Smoke covers the platforms compile cannot.** `linux-x64-baseline` on `ubuntu-latest`,
  `linux-arm64` on `ubuntu-24.04-arm`; `darwin-arm64` on `macos-15` is the separate `smoke-darwin`
  job, whose runner may not come (see [macOS runner shortage](#macos-runner-shortage)). Smoke is the one job that
  does not enter a nix shell — it only needs the downloaded binary and `jq` — and it derives
  the binary name from the CLI package's `bin` key so the matrix stays rename-proof
  ([Architecture](../architecture/index.md)).

## Realworld workflow

`.github/workflows/realworld.yaml` is the fourth test tier's own workflow
([Testing](../testing/index.md#the-four-tiers-concretely)): what depends on the machine as much as on the
code, run where a failure cannot hold anything up.

| Job                    | Runs                                                           | Runner         | Ceiling |
| ---------------------- | -------------------------------------------------------------- | -------------- | ------- |
| `realworld`            | `nix develop .#ci -c ./scripts/ci/test.sh realworld`           | Namespace 8x16 | 30 min  |
| `changes`              | `./scripts/ci/macos-relevance.sh` (`macOS Relevance`)          | GitHub         | 5 min   |
| `darwin-confinement`   | `./scripts/ci/darwin-confinement.sh` (`Containment (macOS)`)   | GitHub macOS   | 20 min  |
| `safari-sandbox-shell` | `scripts/ci/safari-render-proof.sh` (`Sandbox Shell (Safari)`) | GitHub macOS   | 20 min  |
| `harness-contract`     | the pinned harness contract, Linux and `macos-15`              | GitHub         | 30 min  |
| `report`               | `scripts/ci/realworld-report.sh`                               | GitHub         | 10 min  |

- **Triggers.** The `realworld` job (the timing, memory and rate budgets) runs **only on the nightly
  schedule (09:17 UTC, off the hour, once a day on `main`) and on manual dispatch** — on a pull request
  or a push to `main` it is skipped. It cost ~9.4k Namespace runner-minutes a day when it ran on every
  full pull request and every merge, for a tier that gates nothing (owner's call, 2026-11-06). To measure
  a branch's budgets before the night, run the workflow by hand on that branch (Actions > Realworld >
  Run workflow). The rest of the workflow keeps its triggers: a push to `main` (the same `paths-ignore`
  as `CI`) and a pull request that touches the inputs of the macOS and tmux 3.8 jobs run those proofs
  (`bunfig.realworld.toml`, the workflow, its scripts, the toolchain), on free GitHub runners. A pull
  request that touches none of them starts no run.
- **The `realworld` job gets a Namespace 8x16 on every event that runs it.** Its budgets (an idle daemon's CPU and
  memory, a 200 ms event-loop bound under a saturated disk) are the claims a busy shared runner would
  fail for the wrong reason, so it takes a quiet dedicated VM and the pool's escape hatch
  (`vars.CI_RUNNER_POOL == 'github'`) like every Namespace job. It runs the tier swept, with the
  120-second per-test timeout on the command line, no coverage ledger, no quarantine and no rerun, and uploads
  `realworld-results` (JUnit and the console log). A red test fails the job, nothing else.
- **`report` files the failures.** The nightly's failure is visible as that issue (and as the red scheduled run). On a push or a scheduled run that fails, it reads the JUnit and the
  console log and, for each failing test, opens one issue titled `realworld: <file> > <test>` with the
  `realworld` label (created on first use), the run and job links and the lines before the failure; a
  test already open gets a comment instead. A macOS or harness job that failed files
  `realworld: <job>`. A job that died before any test ran files one issue naming it. It files at most
  25 per run. A pull request run never files: its author reads the job.
- **`Harness Contract (latest)`** (`harness-contract-latest.yaml`) is part of the same tier and is unchanged: a
  daily run of the contract suite against the newest upstream `claude-code` and `codex` that files its
  own issue on drift.
- **Concurrency.** Like `CI`, a pull request's runs are grouped by its number and a newer push cancels
  the older, and every push to `main` shares one group with `cancel-in-progress: false` — exactly the
  shape `ci.yaml` uses: one run running, one waiting, and a newer push replaces the waiting one. A burst
  of merges therefore runs the tier at most twice instead of once per merge (it ran 557 times in nine
  days, each on a 4x8), and a run that has started is never cancelled. Nothing is lost: the tier only
  files issues, and the newer run proves every commit the older one held (the `main` group now holds only the macOS and tmux 3.8 proofs). The nightly and a manual
  dispatch keep a group of their own run id, so neither is ever superseded or supersedes a `main` run.

## Proof reuse on main

`main`'s push run used to re-run the identical full suite the merged pull request had just passed: for the last
ten merges (#1590-#1598, #1673) the merge commit's **tree was byte-identical** to the tree the PR's own run
had tested, and `Release` waited ~6.5 minutes (the E2E shards are the pole) for the second proof of it. The
rule below skips that repeat **only when it can show the first proof**, and **fails closed**: any doubt is
"run everything", exactly as before. A wrong filter here silently skips tests on `main`, so the burden is
on proving, never on ruling out.

**What the PR records.** A `pull_request` verdict that is success appends the tree it tested to the
`Full CI` status description: `quick checks and the full set passed on this commit; tree <40-hex>`
(`scripts/ci/full-status.sh`). That tree is `git rev-parse HEAD^{tree}` of the `full` job's checkout, which
for a pull request is GitHub's merge commit `github.sha` — exactly the tree every job tested, **not** the PR
head's own tree. Failure verdicts also append `; tree <40-hex>` so late train-label recovery can bind
either result to the tested merge; pending descriptions are unchanged. A tree that cannot be read
leaves a verdict without one, which neither `main` nor train recovery will reuse.

**What `main` checks.** The `proof` job (`Proof Reuse`, `ubuntu-latest`, 5 minutes, read-only
`contents`/`statuses`/`pull-requests`/`actions`) runs on every event that runs anything and `scripts/ci/proof-reuse.sh` sets
`proved=true` only when **all** of these hold, printing every check to the log and the job summary:

| Rule | Must hold                                                                                                                                                              |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| a    | the event is a `push` to `refs/heads/main`                                                                                                                             |
| b    | `vars.MACOS_SMOKE` is `skip`: a PR's darwin smoke is advisory but `main`'s is required, so with darwin on the PR proof never covered what `main` requires              |
| c    | T = the tree of this push's `github.sha` is readable                                                                                                                   |
| d    | the commit belongs to **exactly one** pull request with `merged_at` set and `base.ref == main`; H = its head SHA                                                       |
| e    | the newest (greatest id) `Full CI` status on H is `success`, posted by `github-actions[bot]`, and its description names tree T                                         |
| f    | its `target_url` is a run of **this** repository whose `path` is `.github/workflows/ci.yaml`, `event` is `pull_request`, `head_sha` is H and `conclusion` is `success` |

A status is only a claim; rule f reads the run behind it. The decision is
`Proof reuse: YES - tree <T> passed the full set in <run url> (PR #N head <H>)` or
`Proof reuse: NO - <reason>. Every job runs.`

**What a yes skips.** Every expensive job — `quick`, `int`, `full-gates`, `compile`, `smoke`, `smoke-darwin` (**not** `perf`: it always runs on `main`, see [Performance Tests](#performance-tests-report-only-on-prs-blocking-on-main)) — has
`proof` in its `needs` and `!(needs.proof.outputs.decided == 'true' && needs.proof.outputs.proved == 'true')` in its `if` — **reuse only a SEALED yes**. `full-pending` is untouched (already
pull-request only). `proof` itself carries `quick`'s event guard, so an unrelated label or a retitle still runs no job.
**A failed proof job must not skip tests**, so a job that had no status function now starts with
`!cancelled() &&`: a `proof` that died before sealing leaves `decided` empty, the condition is true, and the job runs. Where the
job had an implicit `success()` over another need (`smoke`, `smoke-darwin`) it also keeps
`needs.compile.result == 'success'`, so a failed `compile` still skips it as before.
`scripts/test/ci-sets.ts` compares every job's start condition, with the proof failed or cancelled (even with `proved=true` written), unsealed, empty or `false`,
against the pre-proof graph written out in the test, across events and need results.

**The verdict.** `full` needs `proof` and gets `PROOF_DECIDED`/`PROOF_REUSED`/`PROOF_URL`. With a sealed, reused proof `full-status.sh`
succeeds on a **push** that has a URL (no job failed or was cancelled, and `perf` ran and passed), writing the proof line to the
summary; a pull request or dispatch never reuses a proof, and with no sealed `proved=true` the verdict judges the jobs
exactly as before. `proof` itself is never a gate: its failure changes no verdict.

**Why `decided`, and why `continue-on-error`.** A job's outputs are read whatever its result, so a crash, post-step failure or timeout after `proved=true` was written would still look like a yes. The `proof` job therefore ends with a `seal` step (`if: success()`) that alone writes `decided=true`; an earlier failure or a timeout leaves it empty and every job runs. Separately the job is `continue-on-error: true`, so a failed proof cannot turn the CI workflow red and stop `Release`, which listens to the workflow conclusion ([GitHub: `jobs.<job_id>.continue-on-error`](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#jobsjob_idcontinue-on-error)). That setting makes the job's `needs.proof.result` read `success` even when it failed, which is why consumers read `decided` and never `result`. `ci-sets.ts` pins both: the flag and the last-step seal, and a model of the workflow conclusion. `Release` is unchanged — it
fires on CI `completed` + `success`, which a reused proof produces.

**Known cost.** A reused push does not run `quick`, the job that refreshes the Namespace Nix/tsc cache from
`main`. Those caches change only when inputs do (`flake.lock`, dependencies), and the next push whose tree
was not proved by a PR (a conflict-resolved merge, a direct commit, the darwin switch off) refreshes them.

## Proof reuse on the base branch

`rebuild/5.0-after` lands pull requests as a [merge train](./merge-train.md): one `train/<n>` pull request whose `ci.yaml`
run executes the **whole** set (Quick, Static, integration, compile, SIT, smoke, perf) and posts `Full CI` = success with
`; tree <40-hex>` (the same `full-status.sh` as on `main`: the tree of GitHub's merge commit, exactly what every job tested). One
train is open at a time and the base does not move under it, so the merge commit that lands has **that same tree**, and
`int-after.yaml`'s own run of the integration set (two 8x16 parts of ~35 min) would prove nothing new. The `gate` job's first step,
`scripts/ci/int-after-reuse.sh`, skips it **only when it can show the first proof**, with the same fail-closed table as
[Proof reuse on main](#proof-reuse-on-main): any doubt is "run it", and a wrong filter here silently skips tests on the base, so the burden is on proving.

| Rule | Must hold                                                                                                                                                                                                                                                                                                                              |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| a    | the event is a `push` to `refs/heads/rebuild/5.0-after`                                                                                                                                                                                                                                                                                |
| b    | T = the tree of this push's `github.sha` is readable                                                                                                                                                                                                                                                                                   |
| c    | the commit matches `merge_commit_sha` of **exactly one** pull request merged into the base, from a `train/...` branch **of this repository** (not a fork); H = its head SHA. Its raw commit has **exactly two parents**, with H as the **second parent**. Squash/rebase landings, hand pushes, hotfixes and ordinary pull requests run |
| d    | the newest (greatest id) `Full CI` status on H exists, is `success`, is posted by `github-actions[bot]`, and its description names tree T. `Train CI` is not required: tree-train roots do not post it. Missing, red, pending, untrusted or mismatched Full CI proof is doubt                                                          |
| e    | the `Full CI` `target_url` is a run of **this** repository whose `path` is `.github/workflows/ci.yaml`, `event` is `pull_request`, `head_sha` is H and `conclusion` is `success`                                                                                                                                                       |

A status is only a claim; rule e reads the run behind it. The decision is `Train proof reuse: YES - tree <T> passed the full set in <run url> (train PR #N head <H>)`
or `Train proof reuse: NO - <reason>. The integration gate applies its window as before.`

Rule e also binds the run to the landed PR number, head and base. Nonempty PR associations must match that identity.
When GitHub clears the associations after merge, the gate reads the cited run's unique successful `Full CI` job and
its verdict-step log. It requires one closed verdict group, exactly one `env:` block, and exactly one matching
`PR_NUMBER`, `BASE_REF`, `HEAD_REF`, `HEAD_SHA` and `EVENT_NAME` field. Missing, duplicate or conflicting evidence
falls through to the normal integration gate.

**Declared GAP — log provenance.** Identity on the empty-association path comes from the run's own log, which the
triggering revision controls; same trust as the Full CI verdict itself. A `pull_request` workflow and its verdict
execute from that revision. Train roots are lead-made from reviewed branches, and the same-repository check excludes
fork PRs. This path does not independently attest the workflow revision or event identity.

**What a yes does.**

- `gate` outputs `run=false`, `proved=true` and `proof=<run url>`, and **skips the 2 h window step**. `int-shards` and `int` skip on `run != true`. A proof counts only when a **seal** step ran after the decision (the same `decided` pattern as `proof` in ci.yaml); the decision step is `continue-on-error`, so a crash is "not proved" and the window decides as before. `gate` gets read-only `pull-requests` and `statuses` for this step.
- A proof-skipped run never takes the 2 h slot (its judge job is skipped, which the window reads as `skipped`), so the next push is judged on its own.
- `Verdict` says `proved by train run <url>` and opens or closes no issue. `Guard` **re-reads the cited run** (`nightly-int-verdict.sh guard ... <proof-url>`): it must be a plain run URL of this repository, a `ci.yaml` `pull_request` run, and ended `success`, otherwise the push is red. A covering run, when both are named, wins (the stricter wait applies), and a proof never rescues a failed gate, a `run=true` skip or a failed read.
- `preview` accepts a second arm: the gate's sealed `proved` with `int` skipped, and `verdict` and `guard` success (its `if` opens with `always()` because a skipped `int` would otherwise skip it). It builds `github.sha`, whose tree is the proved one. `scripts/validate/release-guards.sh` pins both arms. The owner's host timer reads this workflow's `success` by head SHA, so it needs no change: a proved run ends `success` like a covered one, and its "attach to an executing push run" branch finds none.

**Numbers.** One reused landing skips ~**560 unit-min** when the window would otherwise run both parts (2 parts × ~35 min × 8 vCPU; the judge is free `ubuntu-latest`; source: this file's "Why the integration set is ten shards in two jobs" and the auto-train design §A1/§A8 for the ~560 figure). A landing already covered by the old window saves **0 integration unit-min**. The window already capped int-after at 12 runs a day (≤ 12 × 560 = 6,720 unit-min/day); with every landing a train, the base moves only on a train landing, so reuse should hit on nearly every one and the set then runs only for hand pushes, hotfixes (the next train's tree differs from its proof when the base moved) and doubt. The hit rate is **not measured yet**: it comes from the first week of trains (each decision is in the job summary).

**What this does not do.** It does not prove a push that is not a train, and it never covers `main` (its own push run and [Proof reuse on main](#proof-reuse-on-main)). The tests are `scripts/test/int-after-reuse.ts` (tree match/mismatch; Full CI missing, red, pending or wrong creator; Train CI absent or unrelated; associated member PRs with another landing SHA; run not green; not a train branch; fork; squash/rebase with matching landing SHA; parent count/order; API error at each call) and the proof cases of `scripts/ci/nightly-int-verdict.test.ts`.

## Targeted re-run

`train-bisect.yaml` runs **only the named test files** of one tier on one commit, on one 4x8 Namespace runner. It is how
the merge-train cutter asks "does this red file also fail on the bare base?" and "on the base plus the first _k_
members?" without running the full set again.

**The decision, with numbers.** A full train run costs ~690 unit-minutes (1 unit-minute = 1 vCPU x 1 minute). Finding a
culprit by re-running the _full_ set on three prefixes would cost 3 x 690 = 2,070. A targeted run is one 4x8 job (4 units
a minute): ~3 minutes of cached Nix setup plus the files, **~15 unit-minutes planned** (the train plan's estimate, not yet
measured on a real dispatch), and a hard ceiling of **20 minutes = 80 unit-minutes** (`timeout-minutes: 20`). A base check
plus up to three prefix steps is therefore at most ~60 unit-minutes planned (320 at the ceiling), under **a tenth of one
full run** (a thirty-fifth of the full-set bisect). Nothing here runs unless a cutter or a lead dispatches it.

| Fact        | Value                                                                                                                                                                                                                                                                                                                                |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Trigger     | `workflow_dispatch` only. Dispatch it **from the base branch**: the workflow file comes from there, the code under test from `ref`.                                                                                                                                                                                                  |
| Inputs      | `ref` (a sha, branch or tag), `files` (one repository-relative path a line), `tier` (`unit` or `int`), `label` (a tag for the caller to find the run by; only shown in the run's name)                                                                                                                                               |
| Prefixes    | A prefix is `base + the first k members` in train order (cumulative, never an independent half). The cutter builds it as a commit, pushes it, and dispatches once per prefix with `ref` = that sha. One workflow and one `ref`: the search is sequential, so a matrix would have nothing to fan out. The base is just another `ref`. |
| Runs        | `scripts/ci/train-bisect.sh`: the tier's own offline environment, per-test budget (int: 120 s), `swept.sh` and `stall-watch.ts`, in **one** `bun test` process, **no `--coverage`**                                                                                                                                                  |
| Not run     | No ledger (a slice has none), no quarantine rerun (a flaky file must read red here; the cutter decides), no scope, no group                                                                                                                                                                                                          |
| Permissions | `contents: read`. It posts **no** `Full CI`, `Train CI`, status or comment, so it can never satisfy a merge rule. `scripts/test/ci-sets.ts` pins this.                                                                                                                                                                               |
| Answer      | Read `result.json` in `train-bisect-result`; workflow success alone is not passing test evidence. The artifact also holds `junit.xml` and `console.log` when available.                                                                                                                                                              |
| Exit status | 0 completed probe (`pass`, `nothing-ran`, `inconclusive`); 1 reproduced testcase failure; 2 infrastructure failure or refused list. No evidence never creates a test red.                                                                                                                                                            |

**The file list is data.** It reaches the job in `FY_BISECT_FILES` and is parsed by `scripts/ci/train-bisect.ts`, never by
a shell. Every line must be a literal `packages/**/tests/unit|integration/**/*.test.ts[x]` path of the chosen tier (no
option, glob, `..`, space or other tier); an empty list is refused because `bun test` with no file runs the whole tier;
more than 200 files is refused. A well formed path the tree does not hold is reported `absent` (a file a pull request
_added_ does not exist on the base, which is the answer a base check wants). A list with nothing present completes with
`nothing-ran`, exit 0. A file whose tests all skipped reads `skipped`, never `pass`; a present file with no reported
testcase reads `unobserved`. Both supply no passing or failing evidence.

**The result contract** (`scripts/ci/train-bisect.ts` exports these types):

```ts
type Result = {
  schemaVersion: 1;
  tier: 'unit' | 'int';
  sha: string;
  outcome: 'pass' | 'fail' | 'nothing-ran' | 'inconclusive' | 'infra';
  processStatus: number;
  files: {
    path: string;
    status: 'pass' | 'fail' | 'skipped' | 'absent' | 'unobserved';
    ran: boolean; // at least one non-skipped testcase observed (including failures)
    tests: number; // all reported cases, including skipped
    failed: number; // reported failing cases
  }[];
};
```

`fail` requires a reported failing testcase. `infra` means a nonzero process exit without a reported failure, or an
exit other than 0/1 (for example a killed process), even if a testcase failed before the kill. Setup failures produce
an infra artifact too. A missing/unreadable artifact, checkout/install failure or job timeout is infrastructure failure;
the caller must never infer a test verdict from the workflow conclusion alone. `nothing-ran` means zero non-skipped
cases were observed (all absent, skipped or unobserved). `inconclusive` means some files passed but other present files
were skipped/unobserved. `pass` requires every present file to supply passing evidence and at least one observed case.
Absent files are kept per file, so absent+pass is `pass` for present files, and absent+fail is `fail`.

**Caller correlation and go-live.** Send a unique optional `label` for each dispatch; it is echoed verbatim in
`run-name: Train bisect <tier> <label> @ <ref>`. Match that label, then read that run's artifact. Before enabling cutter
dispatch, register this workflow on the repository's default branch (`main`): GitHub requires the workflow file there
even when dispatching its definition from `rebuild/5.0-after`. Landing on the rebuild branch alone does not enable it.
Default-branch registration is a separate rollout prerequisite; this change does not edit `main`.

**The int tier** installs the same pinned Codex as the integration job (the real-Codex tests skip without it, and a skipped
file proves nothing about a red one); `ci-sets.ts` holds the two version pins equal.

## Local proof

**`task ci:prove` proves the head commit on the author's machine and records it as a trailer.** It is the first half of
the merge train's "no CI while in progress" rule ([Merge Train](./merge-train.md), which owns why); this section owns
what is built. **Built, not wired:** nothing in `ci.yaml` reads the trailer yet (a later change adds the `local-proof` job
to Ready CI), so a pull request today is gated exactly as before.

| Piece                                                | What it does                                                                                                                                   |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `task ci:prove` (`scripts/ci/local-proof.sh`)        | Refuses a dirty tree. Runs every hook on the files changed since `origin/rebuild/5.0-after`, then the scoped unit set. Then adds the trailer.  |
| `scripts/ci/scope.ts --list`                         | The unit test files CI would run for this base and head, sorted, one per line (FULL lists every unit file). Same allowlist; any doubt is FULL. |
| `scripts/ci/local-proof-check.ts`                    | Pure parse and compare (zod) of the trailer, then the git reads. `check`, `trailer` (builds the value) and `digest` are its commands.          |
| `task pr:ready -- <n>` (`scripts/local/pr-label.sh`) | Checks the head carries a proof of its own tree (printing the fix if not), removes `reviewing`, adds `ready`.                                  |
| `task pr:reviewing -- <n>`                           | Adds `reviewing` and removes `ready`: a PR in a review round is not eligible for a train.                                                      |

The trailer is one line on the head commit:

```text
Local-Proof: v1 tree=<tree> base=<merge-base sha> scope=<sha256 of the selected list> hooks=pass unit=pass:<files>/<tests> by=<session> at=<UTC time>
```

**Two forms, so history is never rewritten.** An unpushed head is amended (`git commit --amend --no-edit --trailer …`, the
tree stays). A head already on the remote branch gets an empty `chore(proof): local proof` commit that carries the trailer.

**The check** reads the trailer from the head, or from the newest commit in `base..head` whose tree equals the head's, and
requires: `tree` equals the head's tree; `base` is an ancestor of the current base; `scope` equals the sha256 of
`scope.ts --list` for this head (an error or a mismatch fails). Every failure prints the same sentence, with the reason on
the next line:

```text
no local proof for tree <T>: run task ci:prove and push
```

`task pr:ready` runs the same check with the scope digest left uncompared (it has no checkout of the head to list in); Ready
CI compares it.

**Accountability and a cost guard, not a security boundary.** An agent can type a trailer by hand. What a false proof hides is
caught by the Ready run (unit, lint, typecheck) or by the train.

## Release gating

**`Release` waits on `CI` and nothing else.** It fires on the `workflow_run` of `CI` on `main`
(see [Release and CD](#release-and-cd)), so a version ships when the unit and integration tiers, the
ledgers, SIT, the build checks and the cross-platform smoke are green. `Realworld` is a different
workflow: `Release` never sees it, so it cannot delay one, and a failure on `main` or in the nightly files
an issue and **never blocks a release**. **Nothing in branch protection names a `Realworld` job**,
and none should: a required check there would make a quiet-machine claim a merge gate again, which is
what the tier exists to avoid. When a realworld issue is a real regression, the fix goes through a
normal pull request.

The contrary rule is the one for the blocking tiers: a flake there is a bug in the test or the
product, fixed at the root, never retried ([Testing](../testing/index.md#the-four-tiers-concretely)).

## E2E tier

The fast tier runs inside `ci.yaml` as part of Full: on `full-ci` PRs, `main` and dispatch. Its check names, evidence, relevance decisions and advisory journey policy are unchanged.

`E2E` (`.github/workflows/ci.yaml`) runs every journey in `tests/e2e/` against the compiled `fy`/`fyd`, the
real built PWA, the runner's Google Chrome and a local rendezvous ([Testing](../testing/index.md)). Each
runner runs `nix develop .#ci -c ./scripts/ci/e2e.sh`, which compiles this host's binaries and hands off to
`scripts/test/run-e2e.sh`. That script resolves the real tmux and the compiled CLI, typechecks the
harness, owns the suite root and cleans it up.

| Job         | Check name         | Runs                                                                                      |
| ----------- | ------------------ | ----------------------------------------------------------------------------------------- |
| `relevance` | `E2E Relevance`    | `scripts/ci/e2e-relevance.sh`: does this pull request have anything for the tier to prove |
| `journeys`  | `E2E Shard (1..3)` | `FY_E2E_TIER=fast FY_E2E_SHARD=i/3 ./scripts/ci/e2e.sh`, one share of the journeys each   |
| `summary`   | **`E2E Journeys`** | `scripts/ci/e2e-summary.sh`: the one status, adding up every shard                        |

`E2E Slow` (`.github/workflows/e2e-slow.yaml`) runs the `[slow]` journeys the same way, one per shard,
into **`E2E Slow Journeys`**.

- **One status, whatever the shard count.** Branch protection and merge tooling wait on `E2E Journeys`.
  The shard jobs are named differently so that nothing waits on them by accident. The summary runs
  unless the run was cancelled. It is green when the run had nothing to prove or every shard job
  finished. It is red when the relevance check or a shard job did not finish: a setup step failed, a
  runner died, or the matrix was cancelled.
- **Docs-only and model-catalog-only pull requests skip the journeys** and still report `E2E Journeys`
  green. The full set runs on labeled pull requests, and the `relevance` job lists the pull request's
  files. When every one is under `docs/`, ends in `.md`, or is under `packages/fleet/models/`, no shard
  starts. It is a job and not a workflow `paths-ignore` because a filtered-out workflow never posts
  its status, so a merge waiting on that status waits forever. The usual fix is a stub workflow that
  reports the same name on the ignored paths. That stub also fires on a mixed pull request, so a green
  stub then sits beside the real check. The decision fails open: if it can't list the files, the
  journeys run.
- **Split by test, balanced by measured time.** `bun test --shard` splits by file, and one file holds
  about five minutes of the tier. `scripts/ci/e2e-shards.ts` lists every journey with Bun's own JUnit
  report: a run whose name pattern matches nothing loads every file in ~0.5 s and runs nothing. It
  then places the longest journeys first, each on the least-loaded shard. Times come from
  `tests/e2e/timings.json`, and a journey with no recorded time counts as 10 s. Each shard gets its
  files plus one anchored `--test-name-pattern`. Every runner computes the same plan from the same
  checkout. The plan, with each journey's expected seconds, is printed at the top of the shard's log.
- **Regenerating the timings.** Every shard writes `junit.xml` into its evidence. Download a green
  run's `e2e-evidence-*` artifacts, plus an `E2E Slow` run's for the slow journeys, and run
  `bun scripts/ci/e2e-shards.ts timings <junit.xml>…`. Times measured in the reports replace the
  recorded ones. Journeys the reports did not run keep their times, and journeys that no longer exist
  are dropped. A local `FY_E2E_JUNIT=<file> task test:e2e` writes a report too, but a laptop's times
  are not a runner's.
- **`[slow]` journeys run in `E2E Slow`.** A journey whose title ends in `[slow]` waits on purpose,
  for a minute or more: a relayed page left idle, a tab frozen past the relay's eviction grace, a
  relay restarted again and again under a live page. `E2E` runs the `fast` tier, which is everything else.
  `E2E Slow` runs the slow tier nightly, on manual dispatch, and on a `full-ci` pull request that touches the
  code those journeys prove: `packages/relay`, the daemon's relay, carrier and socket code, and the
  PWA's connection, transport and relay code (the workflow lists the paths). Those pull requests get
  both workflows, and the slow journeys run in parallel with the rest. It does not run on every push
  to `main`: that was 342 runs in two weeks of three shards on the capped free GitHub pool,
  re-proving what the pull request had already proved, and a change elsewhere that breaks a slow
  journey is caught by the nightly run. Tag a journey `[slow]` only when its length is the point. A
  journey that is slow because it polls or sleeps should wait on a condition instead.
- **A hang costs one journey's ceiling, never a shard.** `scripts/test/run-e2e.sh` owns one per-journey
  ceiling, 150 s, and passes it to Bun as `--timeout`. `scripts/test/e2e-journey-timeouts.ts` runs before
  the journeys and fails the tier when a journey outside `[slow]` raises its own timeout past that
  ceiling, because Bun lets a test's own timeout win. A browser call cannot wait forever either. When
  Bun silently loses the DevTools pipe to Chrome, every call on that browser fails at once with
  `browser has disconnected`. The loss is found from Chrome's own log, an unrequested exit, or a
  probe of Chrome's browser process that gets no reply. The journey retry then runs it again, up to
  twice (`tests/e2e/README.md`). Before this,
  two journeys hung their shards for 600 s and 900 s.
- **No build-once job, measured.** A shard spends about 40 s before its first journey. Of that, about
  20 s is the Nix shell (substituted from cache.nixos.org, nothing built), about 2 s is `bun install`,
  about 3 s is the harness typecheck. Compiling is only the host's target: `e2e.sh` sets
  `COMPILE_TARGETS=linux-x64-baseline` (derived from `uname`, the way `run-e2e.sh` resolves the CLI and
  the journeys name the daemon), where all nine release binaries took 6–15 s; the release path never sets
  it and still compiles every target. A job that compiled
  once and handed the binaries to the shards would save that per shard. It would also add a whole
  job's startup, setup and artifact round trip in front of every shard, which is a net loss of wall
  clock. The PWA bundle cannot be shared either: it is built inside the suite, against the loopback
  relay directory's port, and takes about 5 s.
- **One Chrome per journey, measured.** A headless Chrome launches and closes in about 0.5 s, so
  sharing one browser across a shard would save a few seconds per shard. The cost would be isolation:
  each journey launches with its own flags, user agent and virtual authenticator, and some journeys
  close their own browser mid-journey. Most fixed sleeps that remain in the journeys are observation
  windows for a negative assertion ("the prompt did not come back", "still serving two seconds
  later"). Replacing one with "wait until" would pass at the first instant the condition holds and
  weaken the assertion.
- **Evidence is an artifact.** Each shard uploads `e2e-evidence-<shard>-<attempt>` (`E2E Slow`:
  `e2e-slow-evidence-…`) with `if: always()`. It holds every screen the journeys reached at 390 px and
  1280 px in both colour schemes, the per-step journey log, the relay ledgers, the JUnit report and the
  shard's `result.json`. The summary reads only the small `e2e-result-<shard>-<attempt>` artifacts.
  After "re-run failed jobs", it counts each shard's latest attempt.
- **Advisory, and visibly so.** Each shard's journeys step runs with `continue-on-error: true`, so a
  failing journey leaves the checks green. Failures still land in four places: the shard's job summary,
  a warning annotation, the `E2E Journeys` tally with every failing test listed, and the evidence
  artifact. When the tier becomes required, `continue-on-error` is removed in the same change, and the
  summary fails when any shard's `result.json` reports a non-zero exit.
- **Advisory never means "silently never runs".** `scripts/ci/e2e-summary.sh` fails `E2E Journeys` when
  NO shard left a `result.json` ("E2E harness produced no results: the journeys did not run"): every
  shard job was green, but the harness died before the first journey (a typecheck error in
  `scripts/test/**` once did this to every shard in ~20 s, and the run still went green with a warning
  nobody reads). A result counts only with numeric `passed` and `failed`: a harness that dies before its
  tally writes `null`s, and that set, or a 0-total set with any non-zero exit status, fails the same way. A
  partial set (some shards without a result) and failing journeys stay advisory, as
  above. `a-e2e-harness-typecheck` ([Linting](../linting/index.md)) runs the harness's own `tsc` step in
  Quick so that error is caught before Full, and `scripts/test/ci-sets.ts` pins both the zero-result
  failure, the null/0-total cases and the advisory cases.
- **It is NOT a required check yet.** The tier drives a real browser through Bun, and Bun 1.3 occasionally
  drops a child's pipes. The harness retries those failures, or bounds them and names them, but the real
  flake rate on hosted runners is unmeasured. It becomes a required branch-protection check after **two
  weeks** of runs, measured from the merge of the change that added this section. If the rate is not
  close to zero by then, a flake goes on record as a bug with its run, rather than the check being
  required anyway.
- **A known open bug does not turn it red, and cannot hide.** A journey step that asserts a reported, still-open
  product bug passes `softStep` a `knownWhen` pattern. While that exact failure reproduces, the step is
  logged as `KNOWN` with its bug note. Once it passes, the run fails with "remove the marker". Any other
  failure of that step is an ordinary failure.
- **About three and a half to four and a half minutes per pull request** on `ubuntu-latest`. Four
  shards each run about 2–2.5 minutes of journeys after about 40 s of setup. `E2E Slow` takes about
  five minutes; the idle journey alone runs for about four. Before the split, the tier was one job of
  13–25 minutes, with 12–24 of them spent in the journeys. Each shard has `timeout-minutes: 20`
  (`E2E Slow`: 25), so a wedged browser cannot hold a runner for six hours.

## Job ceilings

Every CI job carries `timeout-minutes`, sized at about two to three times its normal duration. It is a
**ceiling, not a retry**: a job that reaches it is red, and the log says it was cancelled. Without one,
a wedged job holds its runner for GitHub's six-hour default. On 2026-10-29 the daemon integration group
hung inside a test and held its runner for two hours, three runs in a row, before anyone cancelled it.

- The consolidated integration job (`int`) has `timeout-minutes: 20`; its six groups run at once on one
  8x16 runner, so the job takes about as long as its slowest group plus setup and the ledger.
- The e2e shards have `timeout-minutes: 20` (`E2E Slow`: 25); see [E2E tier](#e2e-tier).
- The [realworld workflow](#realworld-workflow) jobs: `realworld` 30, `harness-contract` 30,
  `darwin-confinement` 20, `safari-sandbox-shell` 20, `report` 10, `changes` 5. A machine-dependent test
  that hangs is a red realworld job, never a held runner.
- Every other job, sized at two to three times its p95 over the week to 2026-10-29: `CI` —
  `quick` 20, `pwa-screenshot` 20, `pwa-relevance` 5, `full-gates` 15, `compile` 20, `sit` 15,
  `smoke` 10, `full-pending`, `full`, `local-proof`, `ready-pending`, `ready-drop` and `ready` 5; E2E relevance and summary 5; `Harness Contract (latest)`
  20 and its report 10; `CD` `compile` 15, `goreleaser` 30, `fury` 15 and `sign` 15; the darwin smoke
  (`smoke-darwin.yaml`) attempts 10 each, backoffs 5 and 8, verdict 5; `macOS Advisory` 5; `Deploy PWA to Pages` build 15, sign 10,
  verify 10, deploy 10 (the 5.0 preview's `Deploy 5.0 preview PWA to Pages` adds `project` 10); `Deploy Hosted Relay` jobs 20; `Release` 20.
- A new job states its ceiling when it is added, sized from its first green runs.
  `scripts/validate/job-ceilings.sh` refuses a workflow job without one.

The ceiling is the last net. The unit and integration tiers stop sooner on their own:
`scripts/test/stall-watch.ts` kills a `bun test` run that has printed nothing for
`FY_TEST_STALL_SECONDS` (default 300, over twice the per-test budget), and first prints the last line,
the live processes and every thread, with stacks when `gdb` is on the PATH. It also ends a run whose ONE
file has run for `FY_TEST_FILE_SECONDS` (default 1800) and names that file (`FILE TIMEOUT`). In an integration group
`test.sh` then runs the files of that process that had not started in a fresh one, so a timeout costs one file, not the
rest of its chunk; the group still fails, by the file's name. See [Testing](../testing/index.md).

**The integration job log is live (2026-12-09).** `parallel.sh` prints each shard's log only after the last shard ends,
so about forty jobs cancelled at the 60-minute cap printed nothing after `bun install` (run 48233824032); nothing was
hung, two shards just held more than 60 minutes of tests. `scripts/ci/int-progress.ts` now follows the shard logs and
prints one line per test file as it ends (shard, seconds, pass and fail counts, path), every watchdog line as it
appears, and every `FY_INT_HEARTBEAT_SECONDS` (default 300) the file each shard is in and for how long. A cancelled job
therefore names the file each shard was running, and those lines are the per-file timings to rebalance from.

The integration job also writes `coverage/ci/int/memory.log` (a sample every 15 s: available memory, the cgroup's OOM
kills, the biggest commands), and the nightly verdict reports its low point. Run 47508378700 is why: Chromium renderers
crashed and the whole step was SIGKILLed at 33 min, all six shards at once, so no shard could say why.

## One run per commit

`CI` runs once for each commit under test: a pull request through its `pull_request` run, `main`
through its `push` run (the run `Release` waits on), and anything else through `workflow_dispatch`.
`push` is filtered to `main` on purpose. When it fired for every branch and tag, each PR ran every
job twice — the branch push and the PR — and each release ran them a third time on the tag, whose
tree the `main` run of the release commit had already proved. The duplicates drew on the same
runner pool as the runs that mattered, and macOS runners are the scarcest part of it.

`push` also ignores a commit that changes only `Casks/**`. That is GoReleaser's cask update, pushed
by `CD` after a release has shipped, and no job reads it. It ignores semantic-release's own
`release: X.Y.Z` commit for the same reason: that commit writes only `VERSION`, `Changelog.md`,
`Changelog.old.md` and the version in `packages/cli/package.json` and `packages/daemon/package.json`
(the `@semantic-release/git` assets in `.releaserc.yaml`), over a tree whose parent has a run of its
own, and `Release` has nothing left to release for it. It was a third of all `main` runs — 170 of
513 in two weeks, each billing every Namespace job. A commit that touches any other file runs everything.

## Superseded runs

A new push makes the run for the old SHA worthless, so `CI` cancels it rather than letting it hold a
runner. Its top-level `concurrency` block keys the group on the PR number for `pull_request`
events, with `cancel-in-progress` true for exactly that case.

A push to `main` falls into ONE shared group, `CI-main`, without `cancel-in-progress`: at most one
`main` run is in progress and one waits, and a newer push replaces the waiting one. Until 2026-10-30
each `main` run had a group of its own `run_id`, so every merge queued a full run on GitHub's runners;
a burst of merges left twelve of them queued for over an hour behind pull-request jobs, the integration
ledger gate of each waiting for a runner, and no release went out. Replacing a waiting run loses
nothing: `Release` releases `main`'s head (it checks out the default branch, not the run's SHA, and
semantic-release reads every commit since the last tag), and the newer run proves every commit the
replaced one held. A run in progress is never cancelled, so a steady stream of merges cannot starve
`Release` either. A manual dispatch keeps a group of its own `run_id`.
The deploying workflows (`CD`, `Release`, `PWA Pages`,
`Hosted Relay`) never cancel an in-progress run: they have no group, or a fixed one without
`cancel-in-progress`. A new `pull_request` workflow copies the `CI` block; a deploy never
does.

## Release and CD

```yaml
# release.yaml
on:
  workflow_run:
    workflows: ['CI']
    branches: [main]
    types: [completed]
concurrency:
  group: release
```

`Release` runs only `if: github.event.workflow_run.conclusion == 'success'`, with
`fetch-depth: 0` so semantic-release can read the full history, and calls
`nix develop .#ci -c ./scripts/ci/release.sh`. The single `release` concurrency group means two
merges in quick succession cannot race for the same version.

**`Release` must authenticate with a PAT or GitHub App token, not `GITHUB_TOKEN`.** Tags pushed
with the default token do not trigger further workflows, so a `GITHUB_TOKEN` tag would leave CD
un-fired and no release published. The job passes `secrets.RELEASE_TOKEN`.

`CD` reacts to the tag. Before it publishes anything it compiles the binaries once more and starts the
darwin-arm64 one on a real Mac (`smoke-darwin`, `advisory: false`): a release proves darwin works, a macOS
runner that never comes is re-queued up to 3 times, and only then does the release stop, saying the runner was
unavailable ([macOS runner shortage](#macos-runner-shortage)). `goreleaser` `needs` that job, `compile` (which
the owner's switch skips together with the smoke) and `main-only`, and its `if` requires `main-only` to have
_succeeded_: a refused tag skips `compile` and the smoke exactly as the switch does, so a skipped compile alone
proves nothing about the tag (`scripts/validate/release-guards.sh` holds it). It then checks out with `fetch-depth: 0`, and runs
`nix develop .#releaser -c ./scripts/release/publish.sh` — the `.#releaser` shell is the only
one with `goreleaser` and `go`. GoReleaser owns the GitHub release, archives, checksums, the
installer, and the in-repo Homebrew cask. See
[Semantic Release](../semantic-release/index.md) for what each half owns.

**Two jobs follow `goreleaser` and neither waits for the other.** `sign` signs `checksums.txt`. `fury` pushes the
`.deb`/`.rpm` assets of the tag's GitHub release (`gh release download --pattern '*.deb' --pattern '*.rpm'`) to
Gemfury with `scripts/release/fury.sh`, every package in parallel, failing if any push failed (a 409 stays a
warning). Gemfury indexes an rpm for ~85 s, so pushed inside `goreleaser` and one by one it held the GitHub
release's job open for 193 s and `sign` behind it. `fury` pushes only a stable release that is not held (`needs.goreleaser.outputs.held == 'false'`, from `scripts/release/is-held.sh`; a missing output pushes nothing). `fury` alone holds `FURY_PUSH_TOKEN`
(`scripts/validate/macos-policy.sh` pins both), and a red `fury` is re-run by itself: the release and its
signature are already out.

**The release job's critical path is measured, not guessed** (v4.291.19, 2026-11-16): `CI` 6.5 min, `Release` 2.6 min,
`compile` 81 s, `smoke-darwin` 70 s, `goreleaser` 5.75 min, `sign` 15 s. Each of the changes above removes a wait
that nothing downstream needed; a new step in this chain states what it makes later jobs wait for.

## Rolling preview

A fresh machine installs the CURRENT 5.0 test build with one command, and running it again updates (owner, 2026-12-14: "we dont have to
'Release' i wanna test continuously for now"). It is one GitHub **pre-release** with the fixed, non-semver tag `v5-preview`, replaced each
time the app of a newer green build of `rebuild/5.0-after` goes live. The tag is `v5-preview`, which `cd.yaml`'s `v*.*.*` filter does not match, so no release, cask, Gemfury
push or signature job runs for it. The `build` job's one checkout is cut at 3 minutes and tried once more identically (2026-12-25: it hung for 16 minutes while the same step takes about 10 seconds); a second failure leaves the job red.

**The app and the public build move together** (2026-12-23). A new machine installs this build and then opens ferretry-v5.pages.dev, and that app
refuses a machine of other code. Until then a build was public the minute it was green and its app followed up to an hour later, so a person who
installed in between met "This app needs a reload", again and again. Now a green run only builds; the app's own deploy publishes. What is left is the
about 90 seconds in which the files are replaced after the app went live: an install in them gets the build before, or stops at the checksum and
says to run it again.

| Piece                                | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `int-after.yaml` `preview` job       | runs only when `gate` said run and `int`, `verdict` and `guard` all **succeeded** (an executed, green set with no unvouched skip; a push skipped under a covering run is not one), **or** when `gate` sealed a [train proof](#proof-reuse-on-the-base-branch) with `int` skipped and `verdict` and `guard` succeeded and the ref is `rebuild/5.0-after`; `contents: read`; calls the reusable workflow below with `github.sha`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `rolling-preview.yaml` `build`       | `contents: read`. Compiles the three release targets (Linux x64, Linux arm64, macOS arm64) with `FY_RELEASE_TAG=v5-preview` (the preview app's origin and key, a real build, never the test switch), packs them with GoReleaser's snapshot (`publish.sh --snapshot`), assembles the file set with `preview.sh assemble` and leaves it as the run's artifact `rolling-preview` (7 days). It publishes nothing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `pwa-pages-v5.yaml` `public-build`   | `contents: read`, `actions: read`. Before the deploy, `preview.sh find` names the build of the same code: the pushed commit or its first parent, whichever is on `rebuild/5.0-after` with the same tree, and the artifact made during the green build job of `int-after.yaml`'s own run of it on that branch in this repository (never a pull request's, a fork's or another workflow's of the same name; two are refused). `preview.sh check` then proves every file, and the checked copy stays in this run. It waits for a run still going, up to 30 minutes. **No whole build, no deploy**                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `pwa-pages-v5.yaml` `publish-build`  | **The only writer**: `contents: write` alone, no secret, no environment, pinned in `token-jobs.json`. Only after `Deploy PWA` succeeded, one at a time (`concurrency`, never cancelled), it takes the checked copy by its id and, up to three times, asks the site's signed record that this very app is live (`preview.sh live`) and runs `preview.sh publish`. A late re-run for a replaced app publishes nothing. For a release tag there is no build to find: `preview.sh release` fetches the archives of the public GitHub release, checks them against its checksums and makes the same file set of them, with `release=<tag>` in `preview.txt`; that commit must be on `main`. If it fails the app is live and its build is not public: the run is red, re-run that one job                                                                                                                                                                                                                                                                     |
| `scripts/release/preview.sh publish` | reads GitHub fresh and only then writes: the commit must be on `rebuild/5.0-after` now and descend from the **accepted commit**, the one `accepted-commit: <40-hex sha>` line in the release **body** (any failed read, or an existing release without that line, stops before a write; only a confirmed 404 on the first publish means nothing is accepted; an older commit is skipped, checked again right before the first upload). `preview.txt` is a clobbered asset, so freshness never reads it. Creates the release if missing (`--prerelease --latest=false`; the body carries the field from creation; the tag is created once by that, at the default branch, or kept with `--verify-tag`), **advances the field with `gh release edit` before any asset is replaced**, uploads every file with `--clobber` and `checksums.txt` **last**, deletes assets the new set does not name, then proves `isPrerelease`, that the published `preview.txt` names this commit and that `releases/latest` is not the preview. **The tag is never moved** |

**Why a called workflow and not `workflow_run`.** GitHub fires `workflow_run` and `schedule` only for a workflow file on the DEFAULT branch,
and nothing here is on `main`. A `workflow_call` runs the file at the caller's own commit, so the rebuild branch carries the whole mechanism.
`rolling-preview.yaml` also takes `workflow_dispatch` and a `pull_request` run when the workflow or its scripts change. Neither can write, and
what they build is never published. A round that never reaches the preview app is not public either, on purpose.

**Why the tag never moves.** A tag at a commit of `rebuild/5.0-after` is a ref to a commit that changes workflow files relative to the default
branch, and GitHub requires the `workflows` permission for that ([Create a release](https://docs.github.com/en/rest/releases/releases#create-a-release):
"The GITHUB_TOKEN available to GitHub Actions cannot be authorized for this"). So `v5-preview` is created ONCE, with the release, at the default
branch (`target_commitish`), a commit already on `main` that adds no workflow file change, which needs only `contents: write`; every later build
replaces files and the body, and the commit it was built from is in `preview.txt` and the release body. **Not proven until the first real publish.**
A waiting run in a `concurrency` group is replaced by a newer waiter whatever its age, so order is enforced by the script's own freshness
check (above), not by the queue; an evicted newer candidate is the declared gap, replaced by the next green build.

**The release's files**: `fy_linux_amd64.tar.gz`, `fy_linux_arm64.tar.gz`, `fy_darwin_arm64.tar.gz`, `install.sh`, `preview.txt` (commit, the stamp the
programs carry, version, build time, run) and `checksums.txt` over the archives, `install.sh` and `preview.txt`. **Unsigned**: no `checksums.txt.sig`, no `sign` job, no `DAEMON_RELEASE_SIGNING_KEY`; the
installer says so. Its binaries keep the branch's own version (`5.0.0`) on purpose: a pre-release version would put the build on the updater's preview
channel, which reads the release list and reports "no published release" while there is no `v5.0.0-rc.N`.

**What does not see it.** v4's `/releases/latest` readers never name a pre-release and drop `prerelease: true`; the tag is not `v<semver>`, so the
5.0 readers (`parseGitHubLatestRelease`, `parseGitHubNewestRelease`, `parseGitHubNewestTag` in `packages/plugins/updates/contract/release.ts`) skip it
through `VersionSchema`; the cask, apt/yum channel and nix pin are not written. **Declared gaps:** the macOS archive is cross-compiled and not run by this
workflow (the release's `smoke-darwin` is not called here); and one release page means two installers can race a replacement (the installer stops on the
checksum mismatch and a re-run succeeds).

## Permissions and checkout

- Every job declares least-privilege `permissions:` explicitly — `contents: read` for CI jobs,
  `contents: write` only for `Release` and `CD`.
- Every checkout sets `persist-credentials: false`, so a compromised build step cannot reuse the
  checkout's credentials to push.
- Nix comes from the one local action `.github/actions/install-nix` ([Installing Nix](#installing-nix)),
  and checkout is always its own step before it.

## Installing Nix

Every job that needs Nix calls `uses: ./.github/actions/install-nix` (with `shell: .#releaser` in
`CD`), never an installer action directly. It is the one bespoke setup action (the other local
action, `download-binaries`, is described under the SIT bullet above). It wraps
`AtomiCloud/actions.setup-nix` v4.0.0, **vendored** into `.github/actions/setup-nix` (see below) with
`checkout: 'false'` (the job's own checkout step owns `persist-credentials`) and `github-slug: 'false'`,
and adds what the network demanded, including on `main`, where a red CI skips a release:

- **Namespace or not.** `namespacelabels` is `true` when `runner.environment == 'self-hosted'` (how every
  workflow already tells a Namespace runner from a GitHub-hosted one). On Namespace the setup action mounts
  `/nix` and `~/.cache/nix` from the cache volume **itself**, so a job no longer mounts `/nix` first; Quick
  and Static Checks (a) (the only leg that runs tsc) still mount `~/.cache/ferretry-tsc` (and read that step's `cache-hit`) with their own cache
  step, and Performance Tests mounts nothing. No workflow or composite action uses another Nix installer, so the
  old and new layouts never share a store. Every other
  runner (GitHub-hosted Linux, macOS) gets the plain Determinate installer.
- **The installer's download.** The installer fetches before anything is installed, so a DNS blip fails the
  step with nothing to clean up: the action runs it once more after 60 seconds, with a `::warning::`, and
  never a third time. The second attempt runs as `namespacelabs: 'false'` because the first has already
  created and mounted `/nix` (a second Namespace run would stop at `mkdir /nix`). A warm Namespace job
  downloads no installer at all.
- **A substitute's download.** `NIX_CONFIG` (exported to the job) carries `download-attempts = 10` and
  `connect-timeout = 15` for the Nix client. They do not cover the failure that actually recurred:
  cache.nixos.org breaks a `.nar.zst` mid-file, Nix resumes it from that byte, the CDN answers the range
  with HTTP 416, and Nix stops with `path … is required, but there is no substituter that can build it`.
  Only a fresh download recovers, so the action's last step runs `scripts/ci/nix-realise.sh <shell>`:
  `nix print-dev-env` realises the dev shell without running anything, at most three times, 20 then 40
  seconds apart, each failure a `::warning::`. The job's real step then enters a shell that is already in
  the store, so a retry never reruns a test. `setup-nix` has no retry of its own, so this step stays.
  `durian-shell`'s dev-shell cache is not used: a hit costs 0.19 s against 0.21 s to source the env
  `nix-realise.sh` printed, so the existing `FY_DEVSHELL_ENV` contract of `scripts/ci/in-devshell.sh` is kept.

A real evaluation or build failure fails every attempt identically and reaches the PR about a minute
later than it would have; that is the whole cost. `scripts/validate/action-pins.sh` reads
`.github/actions/` as well as `.github/workflows/`, so the pin inside the action is held to the same rules
as any other.

**Measured (2026-11-16, kirinnee/ferretry PR #1685): not faster.** The step's wall clock, `install-nix` job step
(runs 43811296541, 43812003432, 43815920654 for the PR; 43813618380 to 43815564405 for a controlled old-against-new
harness on the same runner shapes):

| Where                                                                            | Before (cachix + `nix-realise.sh`) | After (`setup-nix` + `nix-realise.sh`) |
| -------------------------------------------------------------------------------- | ---------------------------------- | -------------------------------------- |
| Namespace, warm volume                                                           | 4 to 6 s                           | 5 s (n=2)                              |
| Namespace, volume without the new layout (every PR run until `main` commits one) | 5 to 6 s                           | 15 to 22 s (n=5)                       |
| GitHub-hosted Linux                                                              | 22 to 29 s                         | 22 to 36 s (n=8)                       |
| macOS-15 hosted                                                                  | 87 to 110 s                        | 89 to 149 s (n=4)                      |

Warm, the action itself is faster (Nix bootstrapped from the persisted `/nix` in 0.5 s instead of a 1.6 s install;
`print-dev-env` 1.5 s instead of 2.9 s from the persisted `~/.cache/nix`), but the runner spends about 2.6 s at the
start of the step downloading the seven actions the composite names (`setup-nix` twice, `nix-installer-action@main`,
`nscloud-cache-action`, `checkout`, `create-github-app-token`), which cancels it. The warm path also exists only once a
run that **may commit the volume** has finished: `main` alone commits (`nscloud-cache-allow-commit-from-main`), so on
`rebuild/5.0-after` pull requests every Namespace job takes the installer path over the forked volume (about 11 s to
install plus 3.6 s to realise) until `main` has run this action. durian-shell's dev-shell cache hit (0.19 s) did not
beat sourcing the env `nix-realise.sh` printed (0.21 s), so it is not used.

**Vendored so the pins reach inside it (owner ruling, !A537).** A consumer cannot pin what a third-party composite
action runs: upstream's `setup-nix` calls `DeterminateSystems/nix-installer-action@main` (runs on every job),
`namespacelabs/nscloud-cache-action@v1`, `actions/checkout@v6` and `actions/create-github-app-token@v3` (the last two
are skipped with our inputs but still downloaded) and a remote store-guard hook. So `.github/actions/setup-nix` is a
mechanical copy of upstream commit `6d7c1e0710ce` whose nine `uses:` lines are pinned to full 40-character SHAs with their
tags, the hook pointing at the vendored copy; `install-nix` calls it as `./.github/actions/setup-nix`, and no external
`setup-nix` reference is left. `scripts/validate/action-pins.sh` reads the vendored file like any other, so
`config/action-trust.json` classifies the actions it runs (`DeterminateSystems/nix-installer-action` and
`actions/create-github-app-token` are `non-trusted`, so exact SHAs). `.github/actions/setup-nix/PROVENANCE.md` names the
source, commit, date, the edited lines and the exact re-vendoring steps. Review a re-vendor as a diff against the
upstream commit, not as new code. Cost: a copy to keep current.

**The cache tag stays `ferretry-nix` (measured 2026-11-16: a tag of its own made the perf tier slower).** A volume
written by this action is **not** readable by the old installer: `cachix/install-nix-action` over it stops with
`directory /nix exists, but is not writable by you` (measured, 63 s lost to the retry, then red). The reverse is fine:
this action over a volume the old installer wrote takes the installer path (15 to 22 s, then a warm store). A first
version of this change gave the new layout its own tag, `ferretry-nix-d`. Only `main` commits a volume, so every pull
request job on that tag started from an EMPTY volume (28 to 38 s of downloads in `install-nix`), and its Performance
Tests ran 202, 251, 269 and 219 s (three red on the 1,500 ms bounds) against 125 to 270 s, median about 190 s, for
twenty pull requests on `ferretry-nix`; the same job on `ferretry-nix` with this action took 192 s and passed. The cold
volume is the only difference the sampler found (no background process: `determinate-nixd` used 2 to 11% of one core,
steal was zero), and the tier is also noisy without it (a pull request with no CI change failed the same
`!!omap` and boot bounds at 298 s on `ferretry-nix`), so a tag of its own would put every pull request on a cold volume
until `main` first runs this action. **When `main` first runs this action, give the tag a new name in that same
change** (every `nscloud-cache-tag-` label in `ci.yaml` and `realworld.yaml`, and `nix-store-hygiene.sh`): `main` then
commits the new layout to a tag a branch on the old action does not read.

## Action pins

**Every action is pinned to a full 40-character commit SHA, with its tag as a trailing comment** (owner ruling,
!A537). A tag, even a major one, can be moved; a SHA cannot. No `uses:` under `.github` may name a tag or a branch:
only `./...` (a local action) or `owner/repo@<40 hex> # vN.M.P`.

```yaml
- uses: actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09 # v5.1.0
```

Resolve a tag read-only with `gh api repos/<owner>/<repo>/commits/<tag> -q .sha` (an annotated tag resolves to its
commit) and keep the SAME version: a re-pin is not an upgrade. The repo uses `actions/checkout` v5.1.0,
`actions/upload-artifact` v4.6.2, `actions/download-artifact` v4.3.0 (the `download-binaries` composite action uses
v8.0.2), the vendored `setup-nix` carries its own SHAs (see above).

Actions are still classified in `config/action-trust.json` (`schemaVersion: 1`, each entry `trusted` or
`non-trusted`) so a new action has to be named by someone, but the classification no longer changes the pin style: both
classes need the SHA. Currently trusted: `actions/checkout`, `actions/upload-artifact`,
`actions/download-artifact`, `namespacelabs/nscloud-cache-action`; `non-trusted`:
`DeterminateSystems/nix-installer-action`, `actions/create-github-app-token`, `oven-sh/setup-bun` (Ready CI's free
`local-proof` job; its Bun version is read from `nix/bun.nix`, the one owner, never named a second time).

`scripts/validate/action-pins.sh trusted|non-trusted` enforces this from pre-commit over every `.yml`/`.yaml` under `.github`
and fails on three separate mistakes: an action used but never classified, an action not pinned to a 40-hex SHA with its
tag in a trailing comment (any tag or branch, a major included), and a classified action no longer used anywhere. The last rule keeps the
trust map from rotting into a list of actions nobody remembers.

## Local reproduction

Use the same entry points CI uses. `task ci:quick` runs the complete unit tier,
not only touched packages: the ledger requires every configured group.
`FY_CI_QUICK_PARALLEL` controls concurrency (default two locally, capped at two
outside CI; the workflow sets six). Do not run Integration, real tmux or E2E
on the shared development box; the full CI run proves those tiers.

```bash
task ci:quick                                  # local Quick set, at most two parts at once
nix develop .#ci -c ./scripts/ci/test.sh unit     # the whole unit tier and ledger
nix develop .#ci -c ./scripts/ci/test.sh sit      # SIT (compile first)
nix develop .#ci -c ./scripts/ci/pwa-screenshot-proof.sh   # the Settings geometry gate
./scripts/release/publish.sh --snapshot           # the whole CD lane, offline
```

`publish.sh --snapshot` builds every artifact with publishing disabled — it is the acceptance
test for release changes, and it needs no tokens.

## Adding a lane

1. Write `scripts/ci/<name>.sh` (or reuse a `scripts/release/*` script CI already shares).
2. Add a job whose only `run:` is `nix develop .#<shell> -c ./scripts/ci/<name>.sh`.
3. Declare the narrowest `permissions:` the job needs.
4. Classify any new action in `config/action-trust.json` and pin it accordingly.
5. If the job needs tools the shell lacks, add them through
   `nix/packages.nix` → `nix/env.nix` ([Nix](../nix/index.md)) — never `apt-get` in a workflow.
