# DORA: from your words to your yes

`packages/plugins/dora` adds one closed section to a task's page: how long the task took from the owner's words to the owner's yes, where
that time went, what it cost, who worked on it and how often it came back. It is on by itself; off, a task's page is as before. The wire
shape and its rules are `contract/wish.ts`.

**It measures nothing and stores nothing.** It adds up what others already hold, when the section is opened and
never before (it reads transcripts). Closed again, its line keeps the length and the cost that were read:

| What                                                  | From                                                            |
| ----------------------------------------------------- | --------------------------------------------------------------- |
| the task, what hangs below it, its moves, its holders | Board (`BoardApi.family`, `BoardApi.tasksOf`, `replayLanes`)    |
| what each ferret did, when                            | Usage: Time's own fold (`UsageApi.timeBetween`, `docs/time.md`) |
| tokens and money                                      | Usage: Context's own turns, through the same read               |
| who started whom, the archived ferrets too            | Usage (`UsageApi.helpersUnder`)                                 |
| what the owner was asked, and when they answered      | Asks                                                            |

Without Board it rests: there is no task to say anything about, and Board is switched off in one step. Without Usage only the clock is known: the time a ferret held the task is "not known", and there is no money.

## The rules

- **Work that is over was still work.** The sub-tasks that were dropped or archived count, and so does an archived task that a ferret held at
  the same time (`gone` in both reads; only DORA asks for it).
- **The clock counts once, money counts in full.** At each moment the first true part of `WISH_PARTS` names it: work before a wait, a wait
  somebody can end before one nobody can. The parts add up to the whole. Two ferrets side by side are one hour and twice the money.
- **The start** is when the owner wrote it (`facts.askedAt`), else when the task was made, and the answer says which.
- **The yes** is the owner's own: a move to done by the owner, or their first answer to something that names the task after it was last
  built. A task that is done without one stops at done, and the answer says that no yes is recorded.
- **It came back** each time it left built, proven or done for an earlier stage.
- **What a ferret's writing is called** follows the task's stage at that moment (finding out, planning, building, after it was built); a
  ferret started to review is always reviewing.
- **Which time of a ferret counts.** Its assignee's while it held the task; the owner ferret's only while the task was worked on and had no
  assignee. While the task lies still and the ferret works on another, it is the other's. While it works on both, it is NOT PLACED: said
  apart, never shared out, and its money is not in the sum. A helper belongs to the task it was started on, else to where its lead was.
- **Nothing missing is 0.** A price nobody knows is "not known", a sum with a hole is "at least", a transcript that is gone is "not known".

A wish that ended with a yes, or was dropped, is remembered (the newest 100) once everything about it was read in full, so its ferrets are read once.

`GET /v1/dora/tasks/:taskId` is a person's read (it crosses lineages; a ferret reads its own in Time). It shares Time's gate and read
limits, so it can answer `time_busy`; a read a limit cut says `partial` and the next one goes on, later each time while it
brings nothing new.

## The last weeks

The section leads to a page for the project the task is in (`/dora/<task>`, `GET /v1/dora/tasks/:taskId/weeks`, a person's read): the last
eight weeks, each seven days back from now, with how many tasks were finished, how many have the owner's yes, how long half of them took at
most, how many came back, how long the repairs (kind bug) took, and the three that took longest. Only the tasks
the owner asked for count (public, `docs/board.md`): not a part of another task, not a dropped one.
The archived ones count too; one whose history was deleted (`retention.yaml`) cannot be read and is only said. The start and the end are the ones the task's own section says. Bars on top set the weeks side by side; a press leads to a week's row.
No transcript is read, so there is no money on it: that is on the task's own page. At
most 200 finished tasks are read; the page says so when there were more.

## Declared gaps

- **A lead's time** on a task somebody else holds is not counted, and neither is its time on a task that has not begun.
- **Processor and memory of tools** have no price here.
- **More than 40 ferrets, 200 tasks or the newest 60 moves** are not read; the answer says so.
- **Turns older than the newest 300 of a ferret** are one sum: counted only when all of them were on this task.
