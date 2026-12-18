---
id: ci-cd-merge-train
title: Merge Train
---

# Merge Train

Work lands on `rebuild/5.0-after` in **trains**: a timer merges up to 15 reviewed PRs into one `train/<n>`, runs the
full CI set on it **once**, and a lead merges it when green. In-progress pushes get no paid CI; a reviewed PR gets one
cheap run. Owner decision 2026-12-18 (A730; picks delegated on A778); `main` keeps [CI/CD Workflows](./index.md).

---

## Status

| Part                                                              | State                                                                 |
| ----------------------------------------------------------------- | --------------------------------------------------------------------- |
| Perf blocks on p90 + a 10× stall ceiling; p99 reported only       | in the shared helper (https://github.com/kirinnee/ferretry/pull/3635) |
| Flaky tests listed in `config/test-quarantine.json`               | not started (PR 2)                                                    |
| Local proof (`task ci:prove`, `Local-Proof:` trailer)             | not started (PR 3)                                                    |
| Ready CI and no CI while in progress (`ci.yaml`)                  | not started (PR 4)                                                    |
| `task pr:ready` / `pr:reviewing`, `train.ts status --pr`          | not started (PR 3 / PR 6)                                             |
| Ruleset: a green train is the only way onto the base              | decided: on at the cutter's go-live                                   |
| Targeted re-run of failing files (bisect step)                    | not started (PR 5)                                                    |
| The cutter (`scripts/train/`, `config/train.yaml`, systemd timer) | not started (PR 6)                                                    |
| int-after reuses a green train's proof                            | not started (PR 7)                                                    |

Until a row says built, the rule it describes is the target, and [CI/CD Workflows](./index.md) describes what runs.

## Why trains

Measured on 2026-12-17: a full CI run costs ~690 vCPU-minutes and its longest job ~32 min, yet six full runs took a median
**~4.4 h from creation to verdict** (runner and dependency scheduling), and a pull request cost (modelled) **~1,770
vCPU-minutes (~$2.66) to land**, ~800 of it CI on pushes nobody had asked to prove. A model built on 14 days of real
merges puts that demand at **88%** of the 64-vCPU Namespace cap; with trains of up to 15 and eject at once (below)
it gives **~362 vCPU-minutes (~$0.54) per PR, −80%**, **18%** of the cap, and a clean PR merged in **3.0 h p50 /
5.6 h p90** against a modelled 4.8 / 6.3 today. Sources, guesses and limits: [Merge Train Evidence](./merge-train-evidence.md).

A green train also proves something per-PR runs never did: **the pull requests together**, on the exact tree that
lands, because only one train is open at a time and the base does not move under it.

GitHub's own merge queue was rejected: it needs an organisation-owned repository (this one is user-owned) and
builds once per pull request.

## The life of a pull request

1. **In progress.** Pushes start **no Namespace job**. Before asking for review the author runs `task ci:prove`
   (hooks + the scoped unit set, as CI would scope it); it adds a `Local-Proof:` trailer for that tree.
2. **Review.** The review-loop manager adds `reviewing` while a round runs. On READY it removes `reviewing` and
   adds `ready`.
3. **Ready CI.** The `ready` label starts one cheap run: a free `local-proof` check (git only, on GitHub's runner),
   then scoped Quick, Static and the counters. It posts the commit status **`Ready CI`**. A push after `ready`
   removes the label and sets `Ready CI` pending ("pushed after ready: re-review, then re-add ready").
4. **Eligible.** `ready` + `Ready CI` success on the current head + base `rebuild/5.0-after` (a stacked PR is retargeted
   there first, see [When it cuts](#when-it-cuts)).
5. **In a train.** The cutter comments once: "in train 12: <url>".
6. **Landed.** The lead merges the train; GitHub marks every member merged, because its head is now in the base.
   Its board task moves on the merge as before.

The local proof is **accountability and a cost guard, not a security boundary**: an agent can type a trailer by
hand. What a false proof hides is caught by the Ready run or the train.

## Agents use it without knowing

The train must not depend on any agent remembering it. Three layers make it the path of least resistance:

1. **Nothing new to learn.** An author pushes and opens a PR exactly as before. Only two commands are new, and
   each is run by the one role that needs it:
   - `task ci:prove` — the author, before asking for review. Ready CI refuses a head without it, and its failure
     line is the command to run: `no local proof for tree <T>: run task ci:prove and push`.
   - `task pr:ready <n>` — the review-loop manager, on READY. It checks the head carries a local proof (printing the
     fix if not), removes `reviewing` and adds `ready`. `task pr:reviewing <n>` marks a round in progress.
2. **Every refusal names the next step.** The cutter's comments end in one command (`rebase onto
rebuild/5.0-after and push`, `fix #3601's files <list>, then task ci:prove`). `train.ts status --pr <n>` answers
   "where is my PR" in one line: `waiting: 2 of 4 ready, next cut by 4:10 PM`.
3. **The only door.** A [ruleset](#the-only-door-a-ruleset) makes a green train the only way onto the base, so an
   agent that runs `gh pr merge` on its own PR is refused by GitHub, whatever it was told.

When the cutter goes live — not before, or agents would stop merging with no train to land them — the agent guide (`CLAUDE.md` / `AGENTS.md`) gains one rule — "on `rebuild/5.0-after`, never merge;
run `task ci:prove` before review; the train lands it" — so an agent hears it before it tries.

### The only door: a ruleset

A repository ruleset on `rebuild/5.0-after`, with an **empty bypass list**:

| Rule                                                     | Effect                                                                         |
| -------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Require a pull request                                   | no direct push to the base, from a ferret, a lead or the cutter                |
| Require status check `Train CI` (source: GitHub Actions) | only a green train head merges: no other head can carry `Train CI`             |
| Block force pushes and deletion                          | the base's history is append-only                                              |
| (no linear-history rule)                                 | the train lands as a merge commit, so members keep their heads and show merged |

A member PR is still marked merged when its train lands: the ruleset governs the update of the base (the train
PR's merge), not which commits arrive with it. Since 2026-12-15, 97 of 98 landings were already PRs and no workflow
pushes to the base, so the rule blocks nothing in use. **It goes on at the cutter's go-live** (decided 2026-12-18, owner-delegated), then prove it with three
throwaway PRs — a green Ready member and a member with a green manual `full-ci` run are both refused by
`gh pr merge`, a green train merges — and turn it off only for an emergency the express train
cannot carry.

## What runs when

| Event (base `rebuild/5.0-after`)                         | Runs                                                                                                                   | Status posted                                 |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| push, no `ready`                                         | nothing                                                                                                                | none                                          |
| push while `ready` is on                                 | free job: drop `ready`                                                                                                 | `Ready CI` pending                            |
| `ready` added                                            | Ready CI: local-proof, scoped Quick, Static, counters                                                                  | `Ready CI`                                    |
| `train/<n>` opened or pushed (labels `train`, `full-ci`) | the full set; perf report-only until the perf switch is true (set after a green bare-base perf run under the p90 rule) | `Full CI` with `; tree <hex>`, and `Train CI` |
| `full-ci` added by hand                                  | the full set (manual override, kept): a signal, never a way in                                                         | `Full CI` only, never `Train CI`              |
| other labels (`reviewing`, `train-ejected`, …)           | nothing                                                                                                                | none                                          |
| push to `rebuild/5.0-after` (a train merge)              | int-after, **skipped** when the tree equals a green train's                                                            | int-after                                     |

**The perf switch** is the one `ci.yaml` env `FY_TRAIN_PERF_BLOCKING`; there is no second knob in `config/train.yaml`
(the cutter reads only `Train CI`, which ignores perf while the switch is false).

**`Train CI` is the merge gate on this base.** The verdict posts it beside `Full CI` only on a train head: head ref
`train/<n>`, label `train`, and a last commit that is the cutter's `chore(train): manifest`. A member with a manual
`full-ci` run gets `Full CI` but never `Train CI`, so the ruleset still refuses it. (GAP: only the cutter should create
`train/*` branches, and nothing but this naming rule stops a person from pushing one by hand.)

## The cutter

A user systemd timer on the owner's machine (`fy-train.timer`, every 10 minutes, one tick at a time under a lock),
modelled on `fy5-autopreview`. Code in `scripts/train/`: pure `lib/` (select, order, manifest, attribution, bisect
plan, state machine), injected `adapters/` (git, gh, fy, clock, namespace), and `train.ts` as the composition root
([Three-Layer Architecture](../three-layer-architecture/index.md)). It runs from its own worktree, which fast-forwards
only after a green train, so a broken cutter change cannot run before it is proved.

**GitHub is the truth.** The train PR body and an empty `chore(train): manifest` commit (trailers `Train:`, `Base:`,
one `Pr: #<n> <sha>` each) hold the members; `~/.local/share/fy-train/state.json` is a cache rebuilt every tick.

### When it cuts

| Window (`America/Los_Angeles`) | Cut when                                                                    |
| ------------------------------ | --------------------------------------------------------------------------- |
| Day, 08:00–23:00               | ≥ 4 eligible, or the oldest eligible waited 2 h                             |
|                                | but hold up to 30 min, once, while ≥ 2 open PRs carry `reviewing`           |
| Night                          | at 03:00, everything eligible, at most 15                                   |
|                                | after a train lands, the next is cut at once while eligible PRs remain      |
| Any time                       | `train-now` label: cut now; `hotfix` label: express train (see the runbook) |

Never two trains at once. It **waits** while a Namespace job has been queued more than 3 minutes (the paid
runners are full) or a `hold` file exists. Machine load does not stop a cut (tests run remotely); the fixers a red
train needs wait for load as every builder does.

**Stacked PRs are retargeted first.** Before retargeting a PR whose base is another PR's branch, the cutter writes
`Depends-On: #<parent>` into its body, so the edge survives on GitHub through aborts, ejections and later ticks;
then it retargets it to `rebuild/5.0-after` (one call), so its head reaches its own base when the train lands and
GitHub marks it merged. The base change reruns Ready CI against the new base, and the PR is eligible only once that
run is green. It never travels without its parent: it waits until the parent is merged or in the same train, and
leaves any train its parent is ejected from.

**Order.** Stacked PRs and `After: #n` / `Depends-On: #n` lines come after what they depend on, then oldest `ready`
first. A PR whose dependency is neither merged nor in the train waits. A PR that does not merge cleanly is left
out with a comment and keeps `ready`.

### States

```mermaid
stateDiagram-v2
  [*] --> waiting
  waiting --> testing: cut
  testing --> green: Train CI success
  testing --> red: Train CI failure
  red --> testing: infra failure, rerun once
  red --> baseRed: same files red on the bare base
  baseRed --> waiting: base fixed
  red --> testing: culprit found, ejected, re-cut without it
  green --> landed: a lead merges
  landed --> waiting
  testing --> aborted: hotfix or manual abort
  aborted --> waiting
```

## A red train

1. **Infra?** A job cancelled, timed out or lost its runner with no failing test: re-run failed jobs once.
   A **test** red has already had its one rerun inside the tier when it is listed in
   `config/test-quarantine.json` ([Testing](../testing/index.md#flaky-tests-and-the-quarantine)), so the cutter
   adds no second retry layer.
2. **Base red?** The failing files run on the bare base (targeted run, ~15 vCPU-min). Red there: nobody is
   blamed, the train waits, the leads are told.
3. **Attribute by scope.** Each failing file maps to its package; each member to the packages its change reaches
   (the same closure Ready CI used). Exactly one member reaches it: that is the suspect.
4. **Otherwise bisect by cumulative prefixes**: targeted runs of only the failing files on the base plus the first
   k members in train order (never a half on its own: two halves can each pass and fail together), `ceil(log2 N)`
   steps. It finds one boundary; an interaction between two members shows up as the later one.
5. **Eject at once** (`onRed.mode: eject-first`). As soon as step 3 or 4 names it, the train is **rebuilt from the
   base without it** and the rest rerun — never reverted, because a revert leaves the PR's head in the base and
   GitHub would mark it merged. It loses `ready`, gains `train-ejected`, and gets a comment with the files, the runs
   and the one command to run. Its dependants leave with it. A clash between two members ejects the later one.
6. **The fix rides the next train.** The ejected PR's own lane fixes **its own branch**, re-runs `task ci:prove`,
   and a lead runs `task pr:ready`; it rejoins the queue like any READY PR, oldest first. Only the cutter ever
   pushes `train/<n>`.

**Why eject at once, not hold the train for a fix** (decided 2026-12-18 by delorise, delegated by the owner on
!A778): with one train at a time, a held train makes every member wait for the slowest fix. In the simulation,
ejecting at once cuts the worst p90 from ~18 h to ~7 h for ~$1.33 a day, at ~5.5 ejections a day instead of ~1.8
([evidence](./merge-train-evidence.md#what-the-policy-choices-cost)). `onRed.mode: fix-hold` still exists (one fix
round, `onRed.fixWaitMinutes`, clash fixes handed to the cutter as `train.ts fix <sha>` with a `Train-Fix-For:`
trailer) for when week-one numbers say otherwise.

## Landing

Green = `Train CI` success on the train's current head, with every member head unchanged since the cut. A lead runs
`bun scripts/train/train.ts land`, which merges with a **merge commit** and `--match-head-commit`, so a train that
moved since green is refused. `git log --first-parent` on the base shows one commit per train. Script merge is off
(`land.auto: false`) until the owner turns it on.

GitHub marks each member merged because its original head is now reachable from the base (an
[indirect merge](https://docs.github.com/en/pull-requests/reference/pull-request-merges#indirect-merges)). GitHub does
not promise when, nor which `mergeCommit` it records, so on the next tick the cutter **checks every member reads
MERGED**; one that does not within 15 minutes gets a comment and a lead alarm. Only then is `train/<n>` deleted.

## `config/train.yaml`

One file, in the repository, parsed with zod; an unknown key fails the tick. There is no host override: a change is
a reviewed pull request ([Fact Ownership](../fact-ownership/index.md)).

| Key                              | Default               | Meaning                                                  |
| -------------------------------- | --------------------- | -------------------------------------------------------- |
| `base`                           | `rebuild/5.0-after`   | the branch trains land on                                |
| `timeZone`                       | `America/Los_Angeles` | every time below is local to it (IANA, DST-safe)         |
| `day.from` / `day.to`            | `08:00` / `23:00`     | the day window                                           |
| `day.minReady`                   | 4                     | cut at this many eligible                                |
| `day.maxWaitMinutes`             | 120                   | or when the oldest eligible waited this long             |
| `day.reviewHold.minReviewing`    | 2                     | hold while this many PRs carry `reviewing`               |
| `day.reviewHold.maxMinutes`      | 30                    | at most this long, once per cut                          |
| `night.cutAt`                    | `03:00`               | the night cut                                            |
| `night.followOn`                 | true                  | cut the next train as soon as one lands                  |
| `maxSize`                        | 15                    | members per train                                        |
| `onRed.infraReruns`              | 1                     | re-runs of failed jobs for an infra failure              |
| `onRed.mode`                     | `eject-first`         | `eject-first`, or `fix-hold` (see step 6)                |
| `onRed.fixRounds`                | 1                     | `fix-hold`: fix rounds before eject                      |
| `onRed.fixWaitMinutes`           | 120                   | `fix-hold`: time for that fix                            |
| `busy.namespaceQueuedMinutes`    | 3                     | a job queued longer than this means the runners are full |
| `notify.leads`                   | `[lizzette, joslynn]` | `fy send` to the first that accepts                      |
| `board.task`                     | the Merge Train task  | the task whose status line the cutter writes             |
| `land.auto`                      | false                 | the cutter merges a green train itself                   |
| `alarms.staleReadyMinutes`       | 180                   | an eligible PR waited this long with no train open       |
| `alarms.trainRunningMinutes`     | 180                   | a train has been open this long                          |
| `alarms.namespaceBusyMinutes`    | 120                   | the cutter has waited for runners this long              |
| `alarms.checksNotStartedMinutes` | 15                    | a train PR has no run started this long after a push     |
| `alarms.greenUnmergedMinutes`    | 60                    | a green train has waited for a lead this long            |
| `github.account`                 | `kirinnee`            | the only `gh` account the cutter will act as             |

## What people see

- **The owner:** one board task, **Merge Train**, whose status line the cutter rewrites on every change, in PT:
  `train 12: 6 PRs, testing, ETA 4:40 PM`, `train 12: red, ejected #3601, rerunning 5 PRs`,
  `no train; 2 ready, next cut 3:00 AM`. The train PR is linked to it. ETA = cut time + the median of the last ten
  green trains (40 min until there are three). Progress never goes on the agenda.
- **Leads:** `fy send` — `blocker` on red (the suspect, its files, the run), `action` on green (the merge command).
- **Authors:** one comment on their PR when it joins, is blamed, or is ejected.

**Alarms** go to the leads as `blocker`, **one per breach** (repeated only if it is still breached a full threshold
later). Waiting and stuck are separate clocks: a stale eligible PR, a run that never started, a train open too long,
a fix deadline passed (`fix-hold`), a green train nobody merged, runners full too long, a member not marked merged, and three
failed ticks in a row (systemd `OnFailure=`). **Only owner action reaches the owner** (one agenda item): `gh` logged
out or the wrong account active, or every lead unreachable.

## Runbook

All verbs take `--dry-run`, which prints the plan and writes nothing.

| Need            | Do                                                                                                                                                                       |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Install         | `task train:install` (copies the units to `~/.config/systemd/user/`, enables the timer), then `train.ts tick --dry-run`                                                  |
| See it          | `bun scripts/train/train.ts status`; `systemctl --user list-timers fy-train.timer`; `~/.local/share/fy-train/logs/`                                                      |
| Pause           | `touch ~/.local/share/fy-train/hold` (ignored after 4 h, so a forgotten hold cannot freeze landing)                                                                      |
| Cut now         | add `train-now` to any eligible PR, or `train.ts cut`                                                                                                                    |
| Abort a train   | `train.ts abort` — closes the train PR, members keep `ready`                                                                                                             |
| Hotfix          | add `hotfix` (with `ready`): the open train is aborted (its comment names the CI minutes thrown away), an express train of the hotfix alone runs, the old members follow |
| Eject by hand   | `train.ts eject <pr>`                                                                                                                                                    |
| Land            | `train.ts land` (a lead)                                                                                                                                                 |
| `gh` logged out | owner: `gh auth login` as `kirinnee` on this machine (`gh auth switch -u kirinnee` if another account is active); the next tick resumes                                  |
| Measure         | `train.ts report --days 7`: per train its members, full and targeted runs, reruns, ejections, vCPU-minutes per landed PR, READY→merged p50/p95                           |
| Cutter broken   | `train.ts cut` by hand works the same; land as above                                                                                                                     |

**Which GitHub login.** The cutter uses this machine's own `gh` login, the one every ferret already pushes and
opens pull requests with (owner decision 2026-12-18) — no separate token. A push or PR made from the host starts
workflows as any person's would; only a push made with an Actions run's own `GITHUB_TOKEN` is held back. Each tick
reads `viewer.login` in its one GraphQL query and **refuses to act** unless it is `github.account`: a logged-out
`gh` or another active account (`gh auth switch`) is a loud failure, never a write as someone else.

**That login is not a merge barrier.** It can do anything the owner can, so what stops a stray merge is the
[ruleset](#the-only-door-a-ruleset) on the base, not the cutter's good manners.

## API budget

The owner's 5,000 REST requests and 5,000 GraphQL points an hour are per user, so every ferret and every token
of that account shares them ([REST limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api),
[GraphQL limits](https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api)). A tick
spends one paged GraphQL query plus, while a train runs, one or two REST reads (conditional, so an unchanged
answer is a `304` that costs nothing); the runner check runs only before a cut. Writes go one at a time, at least
1 s apart, honouring `Retry-After`. Target: **≤ 60 requests an hour**, about 1% of the budget.

## Declared gaps

- **Intermediate trees are never tested.** A later bisect that stops inside a train goes `--first-parent` first.
- **A culprit hidden by another member** (one breaks X, a later one fixes X) lands green; reverting the second alone
  later breaks X. Revert a member with `git revert -m 1` of its merge inside the train.
- **A single PR's integration, compile and perf alone** are no longer proved; the train proves them together.
- **Local proof can be forged** (see above).
