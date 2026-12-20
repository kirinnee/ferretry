# Work trains

A **train** is the set of **pull requests** that merge together in ONE run of CI: PRs the merge gate would pass, that claim no
file in common, up to a size cap. One red run then stops one PR and not the whole batch.

Trains are **derived on every read from ONE snapshot of the open board and never stored**. The read is only an **orderer and
batcher over the board's own verdicts**: it decides nothing the board already decides. The board ([board.md](board.md)) owns the
tasks, the waits and the merge rules; this page owns the batching rule and what `fy board trains` shows.

The wire shape is `packages/plugins/board/contract/work-trains.ts` (`WorkTrainsReportSchema`). The batching rule is
`packages/plugins/board/daemon/lib/work/trains.ts` (no I/O, no clock, asks a board it is handed); the read that builds that board
from one snapshot is `daemon/lib/work/trains-read.ts`.

## Where each verdict comes from

| The train needs        | It asks the board's own function                                                                                                                                                                                                                                                                                                               |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| which tasks count      | the **Work eligibility rule** (`isEligible`, over the effective stage). An unshaped task neither rides nor holds a train; the gate still sees it, so a wait it holds on a PR stays a wait                                                                                                                                                      |
| what a PR waits for    | **the merge gate for that PR** (`mergeGateOf`: its merge unit, the clash order, a person's waits, the stack rows, and the project's repo order read live), asked per PR by the gate's own identity: repository and number                                                                                                                      |
| what a stack waits for | **the keeper's own reconcile** (`StackKeeper.reconcile`: hydration, add / remove / replace and its refusals), run on the snapshot until nothing changes (a row one task removes can let another task's refused row be written), in any task order, and with a write port that applies the board's own action rule to a COPY and writes nothing |
| what a merge frees     | **the board's transitions** on the copy: `applyPrUpdate` for the merge and `githubMoved` for the build a green merge makes when the spec asks for it. A `built` wait is freed only when the rules build the task; a release, a proof or a decision is never freed by a merge                                                                   |
| whether a PR is ready  | **the head-bound checks evidence** (`mergedGreen`), read from **ONE freshest state per PR**: the board's own link rule (`cachedElsewhere`) takes the freshest observation across every readable task and URL spelling, shaped or not. Observations of one moment that disagree hold the PR                                                     |
| unreadable board state | the gate's own refusal: while the board holds a task the daemon cannot read, **the read refuses** (`unreadable` names them) and offers no train                                                                                                                                                                                                |

A PR is named by the gate's identity, `owner/name#12` (the repository in lower case and the number), whatever spelling of its URL a
task linked. The cap, the de-duplication and the output all use it.

A train lists the tasks that ship in each PR: the gate's merge unit, its **shaped** members (a PR-free helper and an umbrella lead
included; unshaped tasks are left out, though their claims still count against a train), each once. Readiness stays per actual PR.

W2's work units ([work-units.md](work-units.md)) stay the PLANNING grouping (one agent, one branch). The train read uses them
for one thing: a unit that carries more pull requests than the cap is held whole (`oversize`), to be split. The grouping uses the
same stage set W2's own read asks the store for (a closed `proven` bridge task included), while the gate's verdicts keep the gate's
open snapshot.

## Who rides

A PR is offered when a shaped task that ships in it links it open. It is **held**, with a reason, when:

| Held because | Meaning                                                                                                                                      |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `building`   | a shaped task that ships in it is not being made, or its PR is a draft, red, or green on no named head                                       |
| `waits`      | the gate's own answer after every train was planned: waits that no merge of a train frees (a release, a proof, a decision, a task not built) |
| `oversize`   | its work unit carries more pull requests than the cap: kept whole and held; split it                                                         |

## Where a PR goes

The PRs are taken in task order (ties by key), one train at a time. The first PR the gate passes **on the board as it would be after
the merges already planned on this train** joins; then the board is asked again. So a PR rides **after** a prerequisite on the same
train only when merging the prerequisite frees its wait, and a wait no merge frees holds it. A PR may not join a train when:

| Rule      | A PR may NOT ride a train when                                                                                                                |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| **gate**  | the merge gate still holds it (a wait of its unit, an earlier repo's PR of one of its tasks still open)                                       |
| **clash** | a PR already on the train claims an overlapping file (the clash queue's own `claimsClash`), each claim compared with the project that owns it |
| **full**  | the train already carries as many pull requests as the cap allows                                                                             |

The cap counts **pull requests** (12, `DEFAULT_TRAIN_CAP`). Every PR not on the first train says, for each train before its own, what
stopped it. The same board always gives the same answer.

## Reading them

- `GET /v1/board/work/trains` returns `{ at, cap, unreadable, trains, held }`. It is a **read**: the same grants as the units read,
  `no-store`, and it writes nothing (the copy the rules run on is thrown away, and no `stack-after` row is ever written).
- `fy board trains` prints each train, its PRs in merge order and why each did not ride an earlier train, then the held PRs; or the
  refusal; `--json` prints the answer.

## Declared gaps

- **The cap is fixed** at `DEFAULT_TRAIN_CAP`; it is not configurable yet and the read takes no cap.
- **Hub and lock files are not exempt.** Train leads regenerate lock files once per train by hand; a PR that claims one still clashes.
- **Trains mix projects.** The order is one list; each PR names its `project`, and only claims of one project clash.
- **A project without lanes** has no lane moves to plan: its planned merge only marks the link merged.
- **Nothing starts or merges a train.** This is the plan; a lead cuts the train and the merge gate still decides each PR. Splitting a
  work unit that is over the cap is W2b's.
