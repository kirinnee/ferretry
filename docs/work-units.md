# Work units

A **work unit** is the set of tasks ONE agent builds on ONE branch, in order. Two tasks that touch the same file, or that wait on
one another, are one piece of work: built in parallel branches they would clash, so they are built one after the other by the same
agent, each task a step with its own commit. Tasks that share neither are separate units and can run side by side.

Units are **derived on every read from the live tasks and never stored**, so they cannot drift from the board. The board
([board.md](board.md)) owns the tasks; this page owns the grouping rule and what `fy board units` shows.

The wire shape is `packages/plugins/board/contract/work-units.ts` (`WorkUnitsReportSchema`). The rule is
`packages/plugins/board/daemon/lib/work/units.ts`: pure, no I/O, no clock.

## What puts two tasks in one unit

| Fact              | Joins when                                                                                                                                       |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| a **shared file** | their claimed files touch: the same path, or one is a folder the other sits in (the clash queue's own `claimsClash`, so the two cannot disagree) |
| a **wait**        | one task's `dependsOn` names the other (open or already freed: a freed wait still names a stack of one chain)                                    |

The rule runs **per project**: two tasks are only ever compared when they are in the same project.

The groups are the connected sets of those two facts (union-find), so a chain joins through a middle task: `F1` and `F3` share
nothing, but both touch `F2`, so all three are one unit.

**Stored waits are edges, the clash queue's included.** When a file claim queues a task behind another, the daemon stores a wait
(`dependsOn`, `until: shipped`). That wait says which task goes FIRST (the queue goes by who claimed first, not by task number) and
it can name a task the files never would: the task whose PR ships a helper's claim. So the files join the tasks and the stored waits
give the unit its order and its shipping task: a wait through a shipping parent puts the parent, the helper and the claimer in one unit,
parent first. **Grouping reads every stored wait; the build order reads only the OPEN ones**, by the board's LIVE dependency status
(`dependencyStatus`, as the scheduler reads it). A wait whose event already happened (a `spec-after` on an approved spec, a `build-after`
on a built task, a `proven-after` on a proven one), one the owner overrode and an old row that was freed still say the two tasks belong
together, but they do not order them, so a ready task is never sent behind an unrelated pending wait and none of them can close a false loop. The order is a heap over the ready tasks, so a
unit of thousands of tasks is ordered in n log n. Only a wait on a task of another machine, a task that is not eligible, or a task of another project is no edge.

## Which tasks are in a unit

ONE rule, judged on the task's **effective stage**: `plans`, `work`, `built` or `proven` (shaped, ready or running, or still
shipping). A **stalled** task counts as the stage it resumes to (`resumeTo`), so a spec that stalled for want of a slot is still
an unshaped spec, and an old stalled row with no `resumeTo` is not eligible. A task still in triage, discovery or spec, a parked
task and every finished one (`done`, `dropped`, `superseded`, `failed`) is in **no unit** and joins nothing. This is the
owner's rule (!A952): shaping an intent is the triage, and only a shaped intent joins the work graph. A wait on a task that is not
eligible joins nothing.

The read asks the store for exactly these stages (`workAt`: the eligible ones plus `stalled`, dropped and archived tasks left out),
the same way for every task. A `proven` task is stored in the closed lane, which an open-board read leaves out, so it is never found
"because something waits on it": a file-only proven task and a referenced one give the same unit.

**Claims are indexed, not compared pair by pair.** Each claim is normalised once and added to its project's tree by path segment;
equal claims are joined there, and every claim is joined with the owner of each folder above it (the repository root included).
That is the clash queue's meaning (`claimsClash`: the same path, or one a folder of the other), found in steps that grow with the
claims and their depth rather than with the pairs: a board of 64 tasks with 32 files each answers in a few milliseconds.

## What a unit says

| Field     | Meaning                                                                                                                                                                                                                                                                      |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `project` | the project of its tasks. **A unit never spans two projects**: a branch is one repository's, so the same relative file name in two projects is two files, and a wait across projects joins nothing (the clash queue compares claims within a project only, and so does this) |
| `id`      | `unit-<id>` of the member with the lowest number. It holds while that task stays in the unit.                                                                                                                                                                                |
| `tasks`   | build order: every task after the tasks it waits for, ties by task number                                                                                                                                                                                                    |
| `files`   | every claimed file once, normalised (`./a/../b` reads `b`; the repository root reads `.`), in path order                                                                                                                                                                     |
| `links`   | what joined the unit, ONE link per union (a spanning tree, not every pair that clashes): a `file` link names the deeper of the two claims that met; a `wait` link names the waiter and the task it waits for                                                                 |
| `cycle`   | tasks on or behind a loop of waits: they can never be placed in order. They are still listed in `tasks`, last, and named here                                                                                                                                                |

Units are listed in the order of their first task. The same board always gives the same answer.

## Reading them

- `GET /v1/board/work/units` returns `{ at, units }`. It is a **read**: the same grants as `GET /v1/board/work/plan` (`operator`
  minimum, the `fleet` capability off this host), `no-store`, and it writes nothing.
- `fy board units` prints each unit, its tasks in build order and why they are one; `--json` prints the answer.

## Declared gaps

- **A lead cannot split or join units by hand yet** (`fy task unit split|join`): that is the follow-up **W2b**. Units are derived, and the derived grouping is the shipped behaviour.
- **The plan job does not read units yet.** Starting one agent per unit belongs to the dispatch piece; this page covers the
  grouping and the read.
- **Trains and the join of a shaped intent** (W3, W4) build on this contract and have their own sections once they land.
