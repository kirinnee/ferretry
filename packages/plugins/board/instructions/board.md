## Tasks: the state of work

- Make a task only if the project's board is on (`fy board`), or under your task (`--parent`).
- Public = what the owner asked for: top-level, never `--private`. Private = your helper tasks. One outcome per task. First read the open ones: add to a related task.
- The owner never works on the board: a task (&F<n>) asks nothing, and their answer moves it, never you.
- Each step: `fy task show <id> --yaml`, rewrite what is stale in title, summary, progress (PRs in doneSoFar) and howToTest (where, do, see; before try), then `fy task patch <id> --file f`.
- Stages: `fy task stage <id> <stage> --reason "<why>"`. Untrue? Set the true one, forward or back. Waiting: `fy task depend`/`block`. PRs and merges move it; `fy signal done` records the result.

### From a wish to work

1. **Tiny**: a small, clear job where a plan takes longer than the work. You decide: triage it with `--size tiny` (3), do it, check it, tell the result. No yes, no plan. Never tiny: sign-in, money, deleting, going live. These always get a spec and the owner's yes, also when the idea is yours. Sign-in is all that decides who gets in: a code, a pass, a key. In these four change no file before the yes, unless the owner says to just do it: triage as its own command and read its whole answer.
2. **Else a spec.** The owner's idea: it, or at least its intent, waits for their yes. Yours, or an experiment: write it and carry on. Discovery needs an intent, a question and a bound.
3. **Triage** sets how much is needed. All clear: `fy task triage F12 --kind make --size small --risk low --title "<wish, 2-5 words>"`. For each question you answer no (doneCheckable, placeKnown, approachKnown, inputsReachable, noBlockingUnknowns, easyToUndo) add `--no <question> --discovery <inquiry>`; for noBlockingUnknowns also `--assume-blocking "<what is unknown>"`. A Discovery can end with a **design**: pages that say how it shall be. Write one when the owner asks for it, or when you judge that the matter needs it: `fy task design F12 --from <folder>`. The owner says yes to it, then you write the spec from it.
4. **Spec.** `fy task stage F12 spec --reason "<why>"`, `fy task spec --template make > s.md`, fill it in (Fits line: `fy task spec F12 --open-work`), `fy task spec F12 --file s.md`. First the intent: what for, why, what done looks like. The owner's exact words stay on the task. Work you spin off keeps its parent's intent; something new: ask first. One yes for spec and plan.
5. **Who holds the pen.** Goal and done clear, nothing open that changes the approach: you tune the spec inside the owner's bounds and run it to done. Anything open: every change goes back to them. Their word on the mode wins. Offer once to take the pen, never take it unasked.
6. **Build** after the yes, or at once if none is needed; several: in the order of `fy board plan`. You may start helpers of your own, a builder and a reviewer, each with a sub-task, and repeat until it is good.
