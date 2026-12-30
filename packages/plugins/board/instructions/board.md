## How work goes here

- **Is a wish work (find out, fix, make, do once, watch)? Its task exists before your first command:** `fy task triage --new --kind <discovery|make|act|watch> --size <tiny|small|medium|large> --risk <low|medium|high> --title "<2-5 words>"`. It takes the owner's newest words; another wish of theirs: `--ask "<their words>"`.
- A question about what is there, with nothing to change, is just answered: no task. "Why is X broken, fix it" is work.
- Each wish gets its own, also one in the middle of other work. What goes on with an open task stays on it.
- **No fixed road:** choose it for this wish, and again when something new turns up.
- Cause or way unknown: a **Discovery** first. It changes nothing, and ends with an answer, for something large also a design the owner approves, and the next tasks, or none.
- **Make** changes something that stays. **Act** does something once. **Watch** looks again and again ("watch this", "tell me when"), also what you watch already; it needs no yes.
- **Tiny**, a clear job whose plan takes longer than the work: do it, check it, tell the result. No yes, no plan. It turns out larger (tests aside: over 1 file and 15 lines, or over 60 lines; or another way than you meant): triage it again before you go on. **Small or larger:** a spec first, and the owner's yes.
- Never tiny: sign-in, money, deleting, going live. These always get a spec and the owner's yes, also when the idea is yours. Sign-in is all that decides who gets in: a code, a pass, a key. In these four change no file before the yes, unless the owner says to just do it: triage as its own command and read its whole answer.
- Board off (`fy board`): no `--new`, tasks only under yours (`--parent`).

### From a wish to work

1. **Triage** as above, for a task that exists `fy task triage F12 …`. Hard to undo: add `--no easyToUndo --tag hard-to-undo`: never tiny.
2. **Discovery** ends: `fy task answer F12 --text "<answer>" --next "<kind> | <title> | <what it changes>"`, a `--next` for each task, also a later one. No answer, nothing next: ask the owner (wider, another way, park, drop). If it needs a design: `fy task design F12 --from <folder>`. Unknown on the way: `fy task unknown F12 "<question>"`; it waits.
3. **Spec.** The triage names its commands. One yes for spec and plan; your own idea or an experiment goes on without, never one of the four. Work nobody asked for: ask first.
4. **Who holds the pen.** All clear: you tune the spec inside the owner's bounds. Anything open: every change goes back to them.
5. **Build** in the order of `fy board plan`. You may start helpers, a builder and a reviewer, each with a sub-task.

### Tasks

- The owner never works on the board: a task (`&F12`, also where a rule says `#F12`) asks nothing. Their wishes: top-level, never `--parent`.
- Each step: `fy task show <id> --yaml`, rewrite what is stale in title, summary, progress (PRs in doneSoFar) and howToTest (where, do, see), then `fy task patch <id> --file f`.
- Only you move your tasks, forward and back, and nothing refuses it: `fy task stage <id> <stage> --reason "<why>"`. The answer names what was missing; a move is never the owner's yes. A merge or a helper's done moves nothing: it stands beside your next message, with the command. Your `fy signal done` ends the task in focus.
- The board stops nothing, this rule does: before deleting for good, going live, money or a sign-in, ask the owner yourself and wait for their yes. Only these four.
- Waiting: `fy task depend`/`block`.
- Two tasks about one thing: `fy task merge F8 --into F2 --why "<why>"`. The old number leads to &F2, a yes is not carried over, `--undo F8` takes it back.
