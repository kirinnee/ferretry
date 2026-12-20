# Work trains

A **train** is the set of ready **merge groups** that merge together in ONE run of CI. Groups that share no file and wait on
nothing in the same train ride together, so one red run stops one group and not the whole batch.

Trains are **derived on every read from ONE snapshot of the open board and never stored**. The board ([board.md](board.md)) owns the
tasks, the waits and the merge rules; this page owns the composing rule and what `fy board trains` shows. **The read re-derives
nothing about merging**: what merges together, what waits for what and what is stacked on what come from the board's own rules.

The wire shape is `packages/plugins/board/contract/work-trains.ts` (`WorkTrainsReportSchema`). The composing rule is
`packages/plugins/board/daemon/lib/work/trains.ts` (pure, no I/O, no clock); the read that gathers the board's answers is
`daemon/lib/work/trains-read.ts`.

## What a group is (and what a work unit is)

A **merge group** is what merges together: the tasks of one merge-gate unit ([the gate](board.md#the-gate-check): every task that
links the PR, and the tasks that ship in it by the shipping-unit rule), joined with any other group that shares a task. So **a pull
request is in exactly one group, and a PR is never on two trains** (13 tasks on one green PR are one group on one train).

A **work unit** ([work-units.md](work-units.md)) is the PLANNING grouping (one agent, one branch). It stays that. The train read
only uses it to say when a unit is too big for one train.

## Where each fact comes from

| The train needs         | It asks                                                                                                                                                                       |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| what merges together    | `mergeGateOf` (the merge gate) and the shipping units                                                                                                                         |
| what a group waits for  | the gate's live waits: `dependencyStatus` with the project's **real lane sets** (a legacy blocker in a closed lane frees its wait), the clash queue's waits, a person's waits |
| what is stacked on what | E23's `stackedOn` / `stackChange` on the same snapshot, with its waiver and refusal rules, **before and after** the keeper writes its `stack-after` row                       |
| whether a task is ready | stage `work` with an open, non-draft PR whose checks pass, for every open PR the task links                                                                                   |

## Who rides

Only **ready groups**. A group with a task that links an open PR and is not ready is **held**, with the reason:

| Held because | Meaning                                                                                                                        |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| `building`   | a task that links an open PR is not ready (a draft, checks pending or red, not in `work`)                                      |
| `open-wait`  | a task waits on a task that merging cannot free (the event is a release, a proof, a decision, `done`) or that rides no train   |
| `behind`     | the group waits for a group that is itself held, or sits behind a circle of waits                                              |
| `cycle`      | the waits go in a circle: only the groups ON the circle name it                                                                |
| `oversize`   | the group, or a work unit holding one of its tasks, carries more pull requests than the cap: **kept whole and held; split it** |

A task built or proven has merged: it is in no group. A task in no work unit (not shaped, parked, finished) is in no train: this is
the owner's rule (!A952).

## Where a group goes

Groups are placed in **dependency order** (ties by group id), each on the **earliest train** that takes it. **A prerequisite goes
ahead of a waiter only when merging it supplies the event that frees the wait** (`built` or `merged`: a `build-after`, a
`conflict`, a `stack-after`). Any other wait is an open wait and holds the group.

| Rule        | A group may NOT ride a train when                                                                                                           |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| **waits**   | it waits for a group that rides that train or a later one: a wait always rides a LATER train than what it waits for                         |
| **stacked** | it is stacked on a group that rides a LATER train. It may ride WITH its base, after it in merge order                                       |
| **clash**   | a group of the same project already on the train claims an overlapping file (the clash queue's own `claimsClash`). Two projects never clash |
| **full**    | the train already carries as many pull requests as the cap allows                                                                           |

The cap counts **pull requests** (12, `DEFAULT_TRAIN_CAP`). Every group that is not on the first train says, for each train before
its own, which rule stopped it. The same board always gives the same answer.

## Reading them

- `GET /v1/board/work/trains` returns `{ at, cap, trains, held }`. It is a **read**: the same grants as the units read, `no-store`,
  and it writes nothing (it reads the stack rule on the snapshot and never writes a `stack-after` row).
- `fy board trains` prints each train, its groups in merge order and why each did not ride an earlier train, then the held groups;
  `--json` prints the answer.

## Declared gaps

- **The cap is fixed** at `DEFAULT_TRAIN_CAP`; it is not configurable yet and the read takes no cap.
- **Hub and lock files are not exempt.** Train leads regenerate lock files once per train by hand; a group that claims one still clashes.
- **Trains mix projects.** The order is one list; each group names its `project`, and only groups of one project can clash.
- **Unreadable tasks are not named.** The gate lists tasks the daemon could not read; the train read does not hold a group for them yet.
- **Nothing starts or merges a train.** This is the plan; a lead cuts the train and the merge gate still decides each PR. Splitting a
  work unit that is over the cap is W2b's.
