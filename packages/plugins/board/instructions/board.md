## How work goes here

- **Is a wish work (find out, fix, make, do once, watch)? Its task exists before your first command:** `fy task triage --new --kind <discovery|make|act|watch> --size <tiny|small|medium|large> --risk <low|medium|high> --title "<2-5 words>"`. It takes the owner's newest words; another wish: `--ask - <<'EOF'`, their words, `EOF`.
- A question about what is there, with nothing to change, is just answered: no task.
- Look first: `fy board --all --query "<word>"`. Each wish gets its own, also one in the middle of other work. What goes on with an open task stays on it.
- Two tasks for one wish: `fy task merge F12 --into F8 --why "<reason>"`, into the older one.
- **No fixed road:** choose it for this wish, and again when something new turns up.
- Cause or way unknown: a **Discovery** first. It changes nothing, and ends with an answer, for a large one also a design, and the next tasks, or none.
- **Make** changes something that stays. **Act** does something once. **Watch** looks again and again ("watch this", "tell me when"), also what you watch already; it needs no yes.
- **Tiny**, a clear job whose plan takes longer than the work: do it, check it, tell the result. No yes, no plan. It turns out larger (tests aside: over 1 file and 15 lines, or over 60 lines; or another way than you meant): triage it again before you go on. **Small or larger:** a spec first. You decide who says yes: yourself, a ferret that read it, or the owner when the choice is really theirs.
- Never tiny, always a spec and the owner's yes: sign-in (all that decides who gets in: a code, a pass, a key), money, deleting, going live. The board stops nothing: change nothing there before the yes, unless the owner says to just do it: triage as its own command and read its whole answer.
- Board off (`fy board`): no `--new`, tasks only under yours (`--parent`).

### From a wish to work

1. **Triage** as above, for one that exists `fy task triage F12 …`. Hard to undo: add `--no easyToUndo --tag hard-to-undo`: never tiny.
2. **Discovery** ends: `fy task answer F12 --text "<answer>" --next "<kind> | <title> | <what it changes>"`, a `--next` for each task, also a later one. No answer, nothing next: ask the owner (wider, another way, park, drop). If it needs a design: `fy task design F12 --from <folder>`. Unknown on the way: `fy task unknown F12 "<question>"`; it waits.
3. **Spec.** The triage names its commands. One yes for spec and plan: `fy task approve F12`, or the owner's when it is theirs. Work nobody asked for: ask first.
4. **Who holds the pen.** All clear: tune the spec inside the owner's bounds. Open: every change goes back to them.
5. **Build** in the order of `fy board plan`. You may start helpers, a builder and a reviewer, each with a sub-task.

### Tasks

- The owner never works on the board: a task (`&F12`, never `#F12`) asks nothing. Their wishes: top-level, never `--parent`.
- Each step: `fy task show <id> --yaml`, rewrite what is stale (PRs in doneSoFar; howToTest: where, do, see), then `fy task patch <id> --file f`.
- Only you move your tasks, forward and back: `fy task stage <id> <stage> --reason "<why>"`. A move is no yes. `fy signal done` ends you and the task you stand on: only when nothing of yours waits, after your answer in the chat. A PR wakes you: `fy task on-merge F12 built`, `fy notice follow <PR>`. Waiting: `fy task depend`/`block`/`snooze`.
