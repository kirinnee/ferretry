# Loops: how a loop builds a task

A task can be built by a **loop**. Each round builds the whole piece again from the base, many reviews become one, and a program, not a model, says pass or fail.

**It is a plugin that starts off.** `Loops` needs tasks; tasks know nothing of it. A home without a line for it in `plugins.yaml` has no loop and no watch, and `fy plugin on loops` turns both on. Nothing asks for a loop: a ferret starts one with `fy round start`, or there is none.

**There is one kind.** The loop before this one patched its last try; it is gone. A run it left behind stays readable (`fy round status` says it is an older kind). One that was still running when this version started is ended as stopped at the first look: its ferrets are stopped, its lead is told once, and nothing is started in its place. While the plugin is off nobody looks, so such a run is ended only when Loops is turned on.

**No loop starts without a plan.** A start without one is refused, and the sentence names the steps: back to `spec` (`fy task stage F12 spec --reason "…"`: the Board takes a plan only there), the template (`--template tiny`: goal, done when, one command; `--template make` for every other task), then `fy task spec F12 --file …`. Every plan waits for its yes, except the few the Board takes by itself.

**A tiny task needs no plan on the Board.** "Tiny" means somebody JUDGED it tiny: the Board's own test (size tiny, risk low, no risk tag, no emergency, no discovery, no blocking assumption) holds AND a `triaged` event stands in its history. The mark alone does not count, because the Board also writes size tiny and risk low on a task nobody judged when a ferret simply starts or claims it. The history a loop reads is a window of the newest events, so a task whose `triaged` has left it is not tiny here: the lead gets the ordinary refusal, which names the next step (triage it, or write a plan). Its lead gives three lines at the start, in a file (never text on the command line): what is wanted, done when, the one check. `fy round start F12 … --plan <file>`; without the file the start is refused and the refusal prints the three lines to copy and the same command with `--plan <file>` added. Nobody is asked: no yes, no agenda item. Loops keeps the lines itself in one small file per task (`state/loops/plans/<task>.json`: the text, who gave it and when), and reads them back through the same door as every plan, `board.facts(task)`, so nothing behind that door changes. Its digest starts with `short:` and names no version of the Board's; a pass of it is therefore not moved by the loop, and the lead is told that a tiny task moves by itself when it is finished. Three rules keep it narrow: a plan on the Board always wins (and `--plan` beside one is refused); a task that stops being tiny gets nothing and its run stops with the sentence of a task that has no plan; a second start while the run goes on changes nothing, plan included. A start that gives a new plan after the run has ended writes it before the new run row. A damaged file stops only its own task's loop. The empty form is no plan: a text that still holds a place in angle brackets is refused, with the line that is not filled in. A second start with other lines answers that the loop goes on with its first lines and the new ones were not taken. "A tiny task moves by itself when you finish it" is said only of a task with the Board's mark `quick`; for one the owner let begin with "just do it" the lead is told that its ferret moves it with `fy task stage`. Beside the form the refusal adds the line `- check: <name on GitHub>` for a ferret that shall merge it; without it the owner merges.

## What one round does

1. **Build.** A fresh builder gets the plan, the owner's words, the design page and the ONE review of the last round. It builds every goal in the loop's own folder and does not push.
2. **Checks.** The program takes everything in the folder as ONE commit on the base and runs the plan's checks on it. Red: the same builder is sent back with the output (`sentBack` times), then the round fails with no review.
3. **Reviews.** All reviewers start at once: `makers` reviewers of different makers for each of `areas` focus areas. They send findings and one verdict (`fy round finding`, `fy round verdict`) and say of each old need of their areas whether it is gone.
4. **Weighing.** If anything was found or an old need is unsettled, one dampener places every finding as a **need**, a **small note** or **merged** into another (`fy round weigh`). Four rules hold it: every finding placed once; a need stands on proof; a proved fault about a goal, security or data is never lowered; a merge points at a need or a note. A refused weighing lists every problem at once.
5. **Quick fix.** Needs marked mechanical are made right by the named tools (format, import order), and the checks run again.
6. **Judge.** Pass when no need is open, every check is green on exactly this commit, every goal is shown and every review came back. Otherwise the next round starts, with the ONE review (two pages at most) written by the program from the weighing.
7. **After the 3rd failed round** (`thinkAfter`) two questions are asked, in this order. The **checkpointer** reads goals, reviews and what the run used (as information, never a limit; it reads no code): `go-on`, `cannot-be-reached` or `not-worth-it` (`fy round checkpoint`). The last two stop the run and ask the owner, with its words. On `go-on` the **redesign check** says `keep` or gives ONE new design page of 8000 characters at most (`fy round redesign --keep | --new <file>`); other goals mean a new plan, which is the owner's to approve.

## Who sits where

| Seat           | May answer                               | Does                                     |
| -------------- | ---------------------------------------- | ---------------------------------------- |
| builder        | none (it finishes with `fy signal done`) | builds the whole piece                   |
| reviewer       | `fy round finding`, `fy round verdict`   | finds faults, with proof                 |
| dampener       | `fy round weigh`                         | places every finding                     |
| checkpointer   | `fy round checkpoint`                    | can the goals be reached, is it worth it |
| redesign check | `fy round redesign`                      | is the approach wrong                    |

Only the ferret in that seat of the OPEN round may answer. The first answer counts; the same words again are the same answer; other words, or a round that is over, are refused.

## Settings

The block `build:` in `loops.yaml` (the machine) and in `loop-projects/<id>.yaml` (a project's replaces a key). Keys: `rounds` (6), `makers` and `areas` (`auto`, or a number), `thinkAfter` (3), `sentBack` (2), `minutes` with `builder` 90, `reviewer` 45, `other` 15, `quickFix` (a list of commands). There is no money key: the limits are on the runtimes. Two keys of before, `engine` and `loop`, are still read, so an old file stays valid, and mean nothing. Waiting for room or a login uses up no minutes. The contract is `contract/rebuild/settings.ts`; [config-files.md](config-files.md) owns the files.

## What a stop says

The run stops at once, whatever the checks think, when the rounds are used up (`rounds`), two rounds were unfinished (a seat never came back), the deadline passed, or the owner pressed Stop. A checkpointer stop says its own words and which of the two answers it was. `fy round status` and the task page print these words, not the stored code.

A stop that needs an answer moves the task to `stalled`, tells the lead, and gives the owner ONE item with three choices: More rounds, New spec, Drop it. A passed deadline moves it to `failed`, and a stop the Board refused moves nothing: then there is no item, and the lead, who is told so, decides. What is told is stored with the decision and sent until it lands; once a newer run of the task exists, an older one tells nothing any more.

## What stays in the repository

The program pushes nothing. Each try is saved under `refs/ferretry/loops/<task>/g<generation>/try-<n>` (`n` is the round it was built in), and the passing commit also stands on the local branch `loop/<task>`, never moved backwards; when that branch has already gone on past the commit it is left and the commit is found under `refs/ferretry/loops/<task>/g<generation>/commit/<sha>`. The loop's folder is removed at the end, but only after what stands in it is saved under `…/try-end` (a run stopped while its builder works loses nothing); if that save fails, or the folder is not one of the project's own worktrees, the folder stays and the lead is told. The refs stay.

A git repository a builder starts or clones inside the folder comes in as its files, under the project's own ignore rules, as if it had no git; its history is not kept, and the commit says so. A sub-module the project declares stays a link. Work inside a sub-module (a changed or new file, a commit nobody else has) cannot be kept, so the loop stops after ten minutes with a sentence that names it, and the folder stays. A build that leaves new files in a sub-module that are not ignored there stops the loop in the same way.

The lead's message after a pass names the commit and how to take it, and to push once, after the last plan. What the tables have no word for is kept in one small file per task, `state/loops/rebuild/<task>.json` (the book), outside the repository.

A pass is not yet a yes to a merge. GitHub first sees the commit when the lead pushes it, so a ferret may merge a passed commit only when, at that moment, every check that the plan names or the target branch requires has passed on it there, and nothing has failed. There must be at least one such check: silence is not green, because right after a push GitHub reports nothing. In a project where nobody names one, or where the checks cannot be read, the owner merges on GitHub.
