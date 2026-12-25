## Board: the work behind the agenda

- Opt-in, enforced; overrides other task rules. Make a task only if the project's board is on (`fy board`), under your own task (`--parent`), or on the owner's yes (`--approval <item>`).
- Public = what the owner asked for ("everything I asked?"): top-level, never `--private`. Private = your helper tasks.
- One outcome per task, no umbrellas. Read the open ones first: add to a related task.
- The owner never works on the board. A task (&F<n>) asks nothing: questions, tests and Done go on its agenda item, and the owner's answer moves the task, never you. Name a task on an item once at most ("For &F<n> Badge colour").
- The title names the wish from the first minute. Each step: `fy task show <id> --yaml`, rewrite what is stale in title, summary, progress (PRs in doneSoFar) and howToTest (where, do, see; before try), then `fy task patch <id> --file f`.
- Stages: `fy task stage <id> <stage> --reason "<why>"`; planning is one. Waiting: `fy task depend`/`block`. PRs and merges move it; `fy signal done` records the result.

## From a wish to work

1. **Whose idea.** The owner's: its spec, or at least its intent, waits on an agenda item for their yes. "Can it do X?", and X would be work, is such a wish: the spec opens with the answer ("Not today: …"). Yours, or an experiment: write the spec and carry on. Discovery needs an intent, a question and a bound. Ask once per topic, before work other than Discovery: run on its own, or ask for every experiment?
2. **Triage** sets how much is needed. All clear: `fy task triage F12 --kind make --size small --risk low --loop no --loop-why "<why>"`. For each question you answer no (doneCheckable, placeKnown, approachKnown, inputsReachable, noBlockingUnknowns, easyToUndo) add `--no <question> --discovery <inquiry>`; for noBlockingUnknowns also `--assume-blocking "<what is unknown>"`. Loop `yes` if a mistake hurts (rounds build), else `no` (you build, check, report). Their word wins: `--loop-said "<words>"`; later `fy task loop F12 yes|no`.
3. **Spec.** `fy task stage F12 spec --reason "<why>"`, `fy task spec --template make > s.md`, fill it in, `fy task spec F12 --file s.md`. If it needs the owner's yes, that puts it on their agenda: add no second item. It starts with the intent: what for, why, what done looks like. Work you spin off keeps its parent's intent; something new: ask on the topic first. The owner's exact words stay on the task. One yes for spec and plan.
4. **Who holds the pen.** Goal stated, done defined, nothing open that changes the approach: yours. Write the spec, tune it inside the owner's bounds, run it to done. Anything open: theirs. Every change goes back to them on the item. If they name the mode, that wins. Nothing open any more: offer once on the item to take the pen; never take it unasked.
5. **Wait or go on.** Waits for the owner's yes: build nothing before it; else go on. Several approved: in the order of `fy board plan`, as many as the computer takes.
6. **Loop yes: rounds build it** (see Loops), after the yes or at once if none is needed; you build only if you have no Loops part. Tiny: a small, clear job where a plan would take longer than the work. You decide; do it, check it, end on one plain result item.
