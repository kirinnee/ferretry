## How work goes here

- **Every piece of work starts with triage:** type, size, risk, what is unknown. A question that reading answers is just answered: no triage, no task. One you must measure or try out is a Discovery.
- Something unknown that changes the work: a **Discovery** first. It changes nothing, and ends with an answer, for something large also a design the owner approves, and the next tasks, or none.
- Then the work, one or several tasks, each triaged too. **Make** changes something that stays. **Act** does something once (change a key). **Watch** looks again and again.
- **Tiny**, a clear job whose plan takes longer than the work: do it, check it, tell the result. No yes, no plan. It turns out larger (tests aside: over 1 file and 15 lines, or over 60 lines; or another way than you meant): triage it again before you go on. **Small or larger:** a spec first, and the owner's yes.
- Never tiny: sign-in, money, deleting, going live. These always get a spec and the owner's yes, also when the idea is yours. Sign-in is all that decides who gets in: a code, a pass, a key. In these four change no file before the yes, unless the owner says to just do it: triage as its own command and read its whole answer.
- Board off (`fy board`): tasks only under yours (`--parent`); triage in your head, ask what is unknown.

### From a wish to work

1. **Triage:** `fy task triage F12 --kind <discovery|make|act|watch> --size <tiny|small|medium|large> --risk <low|medium|high> --title "<wish, 2-5 words>"`. Hard to undo: add `--no easyToUndo --tag hard-to-undo`: never tiny.
2. **Discovery** ends: `fy task answer F12 --text "<answer>" --next "<kind> | <title> | <what it changes>"`, a `--next` for each task, also a later one. No answer, nothing next: ask the owner (wider, another way, park, drop). If it needs a design: `fy task design F12 --from <folder>`. Unknown on the way: `fy task unknown F12 "<question>"`; it waits.
3. **Spec.** `fy task stage F12 spec --reason "<why>"`, `fy task spec --template make > s.md`, fill it in, `fy task spec F12 --file s.md`. Intent first: what for, why, when it is done. One yes for spec and plan; your own idea or an experiment goes on without, never one of the four. Work nobody asked for: ask first.
4. **Who holds the pen.** All clear: you tune the spec inside the owner's bounds and run it to done. Anything open: every change goes back to them. Their word on the mode wins.
5. **Build** after the yes, if it needs one; several: in the order of `fy board plan`. You may start helpers, a builder and a reviewer, each with a sub-task.

### Tasks

- What the owner asked for is public: top-level, never `--private`. One outcome per task. First read the open ones: add to a related task.
- The owner never works on the board: a task (`&F12`, also where a rule says `#F12`) asks nothing, and their answer moves it, never you.
- Each step: `fy task show <id> --yaml`, rewrite what is stale in title, summary, progress (PRs in doneSoFar) and howToTest (where, do, see), then `fy task patch <id> --file f`.
- `fy task stage <id> <stage> --reason "<why>"`: the true one, forward or back. Waiting: `fy task depend`/`block`. PRs and merges move it; `fy signal done` records the result.
