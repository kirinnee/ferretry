# Loops: the breaker and the step back after round 3

A make task's rounds (`fy round start`) end in one of three ways each time the judge reads a round: the work **passes**, the loop goes on with **another fix round**, or it **stops**. This page owns the two rules that decide the last two when the work is not yet ready. The rules are pure code in `packages/plugins/loops/contract/round/` (`breaker.ts`, `step-back.ts`); the runner (`daemon/lib/rounds/runner.ts`) only applies them.

A task decided to go **without a loop** (`fy task loop`, [board.md](board.md) "Loop or no loop") is not put on rounds at all: `fy round start` refuses it, whoever asks, and names the command that turns the decision round. Rounds that already run are not ended by it: the answer to "no loop" then says so and names `fy round stop`.

## The breaker

The loop stops asking for rounds and asks the **owner** when it is not converging. It trips on the first of: `same-needs-open` (the same open issues through 3 rounds), `repeat-need` (one issue came back twice), `round-cap` (6 rounds by default), `missed-rounds` (2 rounds in which a role never came back), `budget-used` and `deadline-passed`. A trip moves the task to `stalled` (`failed` for the deadline) and tells the lead, and (for a stalled task only) the owner-items reconcile raises one agenda item with three choices: More rounds, New spec, Drop it. Split is stored but never offered. A deadline trip, or a stop the Board refused, raises no item: the lead is told and decides. A pass wins over a trip, except for the deadline.

## Step back after round 3

The breaker asks "is the loop converging?" and stops. This rule asks "is the **approach** the problem?" and goes on.

> When a review loop reaches its 3rd CHANGES verdict with findings in DIFFERENT code paths than the round before, the judge does not start another fix round: it starts a design review (one fresh reviewer reads the whole change + all round findings and answers: patch or redesign, with the one invariant to enforce), and the owner sees that decision on the task. (The owner's rule, 2026-12-20.)

**The rule** (`evaluateStepBack`). Its input is two **open-needs snapshots**: what the judge saw OPEN when it gave each earlier CHANGES verdict (stored with the move, in `round_judged`), and what is open now. It is not read from the breaker's history of newly reported findings, so an issue that stays open for several rounds is in every snapshot. It fires when all of these hold:

1. the round just judged is the 3rd (or a later) CHANGES verdict;
2. none of the issues open now was already open in the snapshot before it. A repeated issue is the breaker's `repeat-need`, and it means the same path is still open, **whatever else the round brought** (a round that reuses one id and also raises new needs in new files does not fire);
3. at least one need open now names a file the snapshot before did not. A need with no file is no evidence either way;
4. it has not fired in this run. It fires **at most once** per run, and a design review that was started but never answered still counts as the one (a missed review does not let a second one start).

**Precedence.** The breaker is read first and wins: a trip asks the owner as always, and the judge's verdict is `stop`. A pass also wins: finished work is never stepped back from. Only when the work is not ready, the breaker is silent and the rule fires is the verdict `step-back` instead of `another-round`.

**What happens.**

1. The round moves to `designing`. The runner starts **one fresh design-reviewer** (a round role beside the builder, fixer, reviewer and verifier; it counts toward the run's weight like any role). Its brief carries the whole change (for a task with a pull request: the PR's base, which the reviewer reads with `gh pr view`; otherwise the commit the first worker started from) and **every** round's findings and rulings, quoted as data. The whole prompt is bounded: what does not fit is named and read with `fy round show`. The PR is the run's own only when its repository, its branch AND the head the run checked all agree with what the watcher last read; a same-named branch of a fork, a PR at another commit or one the watcher has not read is not it, and the reviewer then reads the recorded change base, never "the first link". The pass notice to the lead says which it is when there is no PR to name: the task has no live pull request, or has `n` and none can be tied to the run.
2. It answers once with `fy round design <task> --decision patch|redesign --invariant "<the one invariant to enforce>" --why "<why>"`. Only that ferret may, only while the round is `designing`, and the first answer is final. An answer that does not parse, no answer, a reviewer that runs past its time, or a seat the runtime refuses to start three times is a **missed round**: the breaker's `missed-rounds` rule handles it. A wait for capacity is not a refusal and counts for nothing.

**One deadline, one head.** The review is started FOR the head and visit that were judged, and its deadline is stored when the seat is launched: an answer is taken only on or before it, an expiry and a miss read the same row, and a miss is guarded in its own write, so an on-time answer that landed first still advances the round and writes the note. A push after the trigger voids the review: its seat is stopped, its row (and any decision about the old head) is dropped, the new head is checkpointed and the rule is read again. 3. The answer is stored in the run's ledger (`round_designs`, one row per run generation), the round closes and the next one opens in one transaction, and the task gets one history note. 4. The next fixer's brief starts with the decision: `patch: keep the approach, enforce <invariant>` or `redesign: rebuild around <invariant>`. Every later reviewer is handed the invariant as a check.

**What the owner sees.** On the task, in the Loops rounds panel, one row: `Stepped back after round 3: <decision>, invariant: <invariant>` (with the reviewer's reason under it), and the same sentence as a note in the task's history. **No Inbox question**: the owner is told, not asked. The breaker still asks when it trips.

**Declared gaps.** The files a need names are the reviewers' words, so a reviewer that names no file never starts a step back. The rule reads needs, not diffs: it does not know whether two files are one design. The design reviewer runs on the first reviewer runtime of the run; there is no separate setting for it.
