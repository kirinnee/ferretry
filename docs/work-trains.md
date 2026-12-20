# Work trains

A **train** is the set of ready [work units](work-units.md) that merge together in ONE run of CI. Units that share no file and
wait on nothing in the same train ride together, so one red run stops one unit and not the whole batch.

Trains are **derived on every read and never stored**. The board ([board.md](board.md)) owns the tasks and the waits; this page
owns the composing rule and what `fy board trains` shows.

The wire shape is `packages/plugins/board/contract/work-trains.ts` (`WorkTrainsReportSchema`). The rule is
`packages/plugins/board/daemon/lib/work/trains.ts`: pure, no I/O, no clock.

## Who rides

Only **ready units** ride. A task is **ready to merge** when it is being made (stage `work`) and has an open pull request, none of its
open ones a draft, every open one with passing checks. A task already `built` or `proven` has **merged**: nothing of it is left to
ride, so it is no task of a train, and a unit made only of such tasks is not in the answer at all.

A unit with a task that is not ready is **held**, with the reason:

| Held because | Meaning                                                                                                |
| ------------ | ------------------------------------------------------------------------------------------------------ |
| `building`   | a task of the unit is not ready to merge yet (no open PR, a draft, checks pending or red, not in work) |
| `open-wait`  | a task of the unit waits on a task that is in no riding unit and has not finished: no train ships that |
| `behind`     | the unit waits for a unit that is itself held                                                          |
| `cycle`      | waits go in a circle (inside one unit or between units): no order exists                               |

A task in **no unit** (not shaped, parked, finished) is in no train: this is the owner's rule (!A952), because a unit exists only
for a shaped task. A wait the daemon wrote when a file claim queued a task, and a wait on a task of another machine, are no
wait of a train. A wait that is already satisfied (a `build-after` on a built task) or waived holds nothing: the train reads the board's
live status of each wait, as the scheduler does.

## Where a unit goes

Units are placed in **dependency order** (ties by unit id), each on the **earliest train** that takes it:

| Rule        | A unit may NOT ride a train when                                                                                                                                          |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **waits**   | it waits for a unit that rides that train or a later one: a wait always rides a LATER train than what it waits for                                                        |
| **stacked** | it is stacked on a unit (a `stack-after` wait, E23: its spec merges into the other's branch) that rides a LATER train. It may ride WITH its base, after it in merge order |
| **clash**   | a unit of the same project already on the train claims an overlapping file (the clash queue's own `claimsClash`). Two projects never clash                                |
| **full**    | the train already carries as many tasks as the cap allows                                                                                                                 |

A unit is never split, so one with more tasks than the cap rides a train alone. The cap is 12 tasks (`DEFAULT_TRAIN_CAP`).
Every unit that is not on the first train says, for each train before its own, which rule stopped it. The same board always gives
the same answer.

## Reading them

- `GET /v1/board/work/trains` returns `{ at, cap, trains, held }`. It is a **read**: the same grants as the units read, `no-store`,
  and it writes nothing.
- `fy board trains` prints each train, its units in merge order and why each did not ride an earlier train, then the held units;
  `--json` prints the answer.

## Declared gaps

- **The cap is fixed** at `DEFAULT_TRAIN_CAP`; it is not configurable yet and the read takes no cap.
- **Hub and lock files are not exempt.** Train leads regenerate lock files once per train by hand; a unit that claims one still clashes.
- **Trains mix projects.** The order is one list; each unit names its `project`, and only units of one project can clash.
- **Nothing starts or merges a train.** This is the plan; a lead cuts the train and the merge gate still decides each PR.
- **`stack-after`** is spelled in `trains-read.ts` until E23 merges and the constant can be imported.
