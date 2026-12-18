---
id: ci-cd-merge-train
title: Merge Train
---

# Merge Train

Work lands on `rebuild/5.0-after` in **trains**: a timer on the owner's machine merges up to ten reviewed pull
requests into one `train/<n>` branch, runs the full CI set on it **once**, and a lead merges the train when it is
green. A pull request in progress gets no paid CI at all; a reviewed one gets one cheap run. Owner decision
2026-12-18 (A730). `main` is not on a train and keeps the rules in [CI/CD Workflows](./index.md).

---

## Status

| Part                                                              | State                   |
| ----------------------------------------------------------------- | ----------------------- |
| Perf asserts on p90/p99 with a loose ceiling, never a max         | in review (PR 1a/1b/1c) |
| Flaky tests listed in `config/test-quarantine.json`               | not started (PR 2)      |
| Local proof (`task ci:prove`, `Local-Proof:` trailer)             | not started (PR 3)      |
| Ready CI and no CI while in progress (`ci.yaml`)                  | not started (PR 4)      |
| Targeted re-run of failing files (bisect step)                    | not started (PR 5)      |
| The cutter (`scripts/train/`, `config/train.yaml`, systemd timer) | not started (PR 6)      |
| int-after reuses a green train's proof                            | not started (PR 7)      |

Until a row says built, the rule it describes is the target, and [CI/CD Workflows](./index.md) describes what runs.

## Why trains

Measured on 2026-12-17 (`autotrain` design, run 50005123977): the full set costs ~690 vCPU-minutes and ~36 minutes;
a pull request cost **~1,770 vCPU-minutes to land**, ~800 of it CI on pushes nobody had asked to prove. With trains
of 5 / 10 the model gives **~390 / ~295 per PR (−78% / −83%)**; the floor is the Ready run (~135).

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
4. **Eligible.** `ready` + `Ready CI` success on the current head + base `rebuild/5.0-after`.
5. **In a train.** The cutter comments once: "in train 12: <url>".
6. **Landed.** The lead merges the train; GitHub marks every member merged, because its head is now in the base.
   Its board card moves on the merge as before.

The local proof is **accountability and a cost guard, not a security boundary**: an agent can type a trailer by
hand. What a false proof hides is caught by the Ready run or the train.

## What runs when

| Event (base `rebuild/5.0-after`)                         | Runs                                                             | Status posted                 |
| -------------------------------------------------------- | ---------------------------------------------------------------- | ----------------------------- |
| push, no `ready`                                         | nothing                                                          | none                          |
| push while `ready` is on                                 | free job: drop `ready`                                           | `Ready CI` pending            |
| `ready` added                                            | Ready CI: local-proof, scoped Quick, Static, counters            | `Ready CI`                    |
| `train/<n>` opened or pushed (labels `train`, `full-ci`) | the full set, perf **blocking** with one re-run of failing files | `Full CI` with `; tree <hex>` |
| `full-ci` added by hand                                  | the full set (manual override, kept)                             | `Full CI`                     |
| other labels (`reviewing`, `train-ejected`, …)           | nothing                                                          | none                          |
| push to `rebuild/5.0-after` (a train merge)              | int-after, **skipped** when the tree equals a green train's      | int-after                     |

`Full CI` now means one thing on this base: the full set passed on this **train** head merged with the base.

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
| Night                          | at 03:00, everything eligible, at most 10                                   |
|                                | after a train lands, the next is cut at once while eligible PRs remain      |
| Any time                       | `train-now` label: cut now; `hotfix` label: express train (see the runbook) |

Never two trains at once. It **waits** while a Namespace job has been queued more than 3 minutes (the paid
runners are full) or a `hold` file exists. Machine load does not stop a cut (tests run remotely); the fixers a red
train needs wait for load as every builder does.

**Order.** Stacked PRs and `After: #n` / `Depends-On: #n` lines come after what they depend on, then oldest `ready`
first. A PR whose dependency is neither merged nor in the train waits. A PR that does not merge cleanly is left
out with a comment and keeps `ready`.

### States

```mermaid
stateDiagram-v2
  [*] --> waiting
  waiting --> testing: cut
  testing --> green: Full CI success
  testing --> red: Full CI failure
  red --> testing: infra failure, rerun once
  red --> baseRed: same files red on the bare base
  baseRed --> waiting: base fixed
  red --> fixing: culprit found
  fixing --> testing: fix pushed, re-cut
  fixing --> testing: no fix or red again, eject and re-cut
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
4. **Otherwise bisect by halves** with targeted runs of only the failing files, `ceil(log2 N)` steps.
5. **One fix round.** The suspect's own lane fixes **its own branch**, re-runs `task ci:prove`, and a lead re-adds
   `ready`; the cutter re-cuts. Only a clash between two members may be fixed on the train, as a commit handed to
   the cutter (`train.ts fix <sha>`, trailer `Train-Fix-For: #a #b`) — only the cutter pushes `train/<n>`.
6. **Eject.** Still red, or no fix within 2 h: the train is **rebuilt from the base without it** — never reverted,
   because a revert leaves the PR's head in the base and GitHub would mark it merged. It loses `ready`, gains
   `train-ejected`, and gets a comment with the files and runs. Its dependants leave with it.

## Landing

Green = `Full CI` success on the train's current head, with every member head unchanged since the cut. A lead runs
`bun scripts/train/train.ts land`, which merges with a **merge commit** and `--match-head-commit`, so a train that
moved since green is refused. `git log --first-parent` on the base shows one commit per train. The cutter deletes
`train/<n>` afterwards. Script merge is off (`land.auto: false`) until the owner turns it on.

## `config/train.yaml`

One file, in the repository, parsed with zod; an unknown key fails the tick. There is no host override: a change is
a reviewed pull request ([Fact Ownership](../fact-ownership/index.md)).

| Key                           | Default               | Meaning                                                  |
| ----------------------------- | --------------------- | -------------------------------------------------------- |
| `base`                        | `rebuild/5.0-after`   | the branch trains land on                                |
| `timeZone`                    | `America/Los_Angeles` | every time below is local to it (IANA, DST-safe)         |
| `day.from` / `day.to`         | `08:00` / `23:00`     | the day window                                           |
| `day.minReady`                | 4                     | cut at this many eligible                                |
| `day.maxWaitMinutes`          | 120                   | or when the oldest eligible waited this long             |
| `day.reviewHold.minReviewing` | 2                     | hold while this many PRs carry `reviewing`               |
| `day.reviewHold.maxMinutes`   | 30                    | at most this long, once per cut                          |
| `night.cutAt`                 | `03:00`               | the night cut                                            |
| `night.followOn`              | true                  | cut the next train as soon as one lands                  |
| `maxSize`                     | 10                    | members per train                                        |
| `onRed.infraReruns`           | 1                     | re-runs of failed jobs for an infra failure              |
| `onRed.fixRounds`             | 1                     | fix rounds before eject                                  |
| `onRed.fixWaitMinutes`        | 120                   | time for that fix                                        |
| `busy.namespaceQueuedMinutes` | 3                     | a job queued longer than this means the runners are full |
| `pollMinutes`                 | 5                     | read a running train's run at most this often            |
| `notify.leads`                | `[lizzette, joslynn]` | `fy send` to the first that accepts                      |
| `board.card`                  | the Merge Train card  | the card whose status line the cutter writes             |
| `land.auto`                   | false                 | the cutter merges a green train itself                   |
| `alarms.staleReadyMinutes`    | 180                   | an eligible PR waited this long with no train open       |
| `alarms.trainRunningMinutes`  | 180                   | a train has been open this long                          |
| `alarms.namespaceBusyMinutes` | 120                   | the cutter has waited for runners this long              |
| `alarms.tokenExpiryDays`      | 14                    | warn this long before the token expires                  |

## What people see

- **The owner:** one board card, **Merge Train**, whose status line the cutter rewrites on every change, in PT:
  `train 12: 6 PRs, testing, ETA 4:40 PM`, `train 12: red, waiting for fix #3601 until 6:10 PM`,
  `no train; 2 ready, next cut 3:00 AM`. The train PR is linked to it. ETA = cut time + the median of the last ten
  green trains (40 min until there are three). Progress never goes on the agenda.
- **Leads:** `fy send` — `blocker` on red (the suspect, its files, the run), `action` on green (the merge command).
- **Authors:** one comment on their PR when it joins, is blamed, or is ejected.

**Alarms** go to the leads as `blocker`: a stale eligible PR, a train open too long, runners full too long, three
failed ticks in a row (systemd `OnFailure=`). **Only owner action reaches the owner** (one agenda item): the token
expiring or refused, or every lead unreachable.

## Runbook

All verbs take `--dry-run`, which prints the plan and writes nothing.

| Need             | Do                                                                                                                                                                 |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Install          | `task train:install` (copies the units to `~/.config/systemd/user/`, enables the timer), then `train.ts tick --dry-run`                                            |
| See it           | `bun scripts/train/train.ts status`; `systemctl --user list-timers fy-train.timer`; `~/.local/share/fy-train/logs/`                                                |
| Pause            | `touch ~/.local/share/fy-train/hold` (ignored after 4 h, so a forgotten hold cannot freeze landing)                                                                |
| Cut now          | add `train-now` to any eligible PR, or `train.ts cut`                                                                                                              |
| Abort a train    | `train.ts abort` — closes the train PR, members keep `ready`                                                                                                       |
| Hotfix           | add `hotfix` (with `ready`): the open train is aborted, an express train of the hotfix alone runs, the old members follow                                          |
| Eject by hand    | `train.ts eject <pr>`                                                                                                                                              |
| Land             | `train.ts land` (a lead)                                                                                                                                           |
| Rotate the token | owner: new fine-grained PAT (one repo; contents, pull requests, issues: write; actions, statuses: read), then `fy secret set FY_TRAIN_GH`, then delete the old one |
| Cutter broken    | `train.ts cut` by hand works the same; land as above                                                                                                               |

**The token is not a merge barrier.** It acts as the owner's GitHub account, as the leads do, and the base has no
branch protection, so `contents: write` could push to the base. What keeps the cutter from merging is its code
(`land.auto: false`), the token's one-repository scope, and the secret store, which gives it only to the cutter's
process ([Secrets](../../secrets.md)).

## API budget

The owner's 5,000 REST calls an hour are shared with every ferret. A tick spends one GraphQL query; a running
train's run is read at most every 5 minutes; the runner check only before a cut. Target: **≤ 60 calls an hour**.

## Declared gaps

- **Intermediate trees are never tested.** A later bisect that stops inside a train goes `--first-parent` first.
- **A culprit hidden by another member** (one breaks X, a later one fixes X) lands green; reverting the second alone
  later breaks X. Revert a member with `git revert -m 1` of its merge inside the train.
- **A single PR's integration, compile and perf alone** are no longer proved; the train proves them together.
- **Local proof can be forged** (see above).
