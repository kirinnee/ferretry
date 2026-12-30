# Loops: the breaker, and the step back that is gone

A make task's rounds (`fy round start`) end in one of three ways each time the judge reads a round: the work **passes**, the loop goes on with **another fix round**, or it **stops**. This page owns the rule that decides the last two when the work is not yet ready. The rule is pure code in `packages/plugins/loops/contract/round/breaker.ts`; the runner (`daemon/lib/rounds/runner.ts`) only applies it.

A loop starts when somebody starts one, with `fy round start` ([the rounds instructions](../packages/plugins/rounds/instructions/loops.md)). The triage of a task asks nothing about a loop, and no task is "decided" for or against one. One old word stands: where the owner said "no loop" for a task in their own words (an earlier build kept them in `state/board/loops.json`), `fy round start` refuses a ferret, and only the owner starts one there.

## The breaker

The loop stops asking for rounds when it is not converging. It trips on the first of: `same-needs-open` (the same open issues through 3 rounds), `repeat-need` (one issue came back twice), `round-cap` (6 rounds by default), `missed-rounds` (2 rounds in which a role never came back), `budget-used` and `deadline-passed`. A trip **moves no task and asks nobody**: the lead is told once, with every reason, and decides (more rounds, a new plan, or drop the task). Its words are a note on the task too. The question an earlier build put before the owner is closed. A pass wins over a trip, except for the deadline.

## The step back is gone

Until 2026-12-28 the third CHANGES verdict in different code paths started a design review: one fresh reviewer answered `patch` or `redesign` with `fy round design`. **That step no longer exists** (owner decision 2026-12-28, "break cleanly, no old name kept"):

- The judge's verdicts are `pass`, `another-round` and `stop`; it never steps back, whatever the needs name.
- `fy round design` and its route are gone. A ferret that types it is refused, nothing is sent, exit 2, and the sentence says to write the opinion on the task with `fy task note`.
- A round an earlier build left waiting in `designing` is a **missed round** when the update is in: nobody starts a reviewer for it, a live design reviewer is stopped, and the breaker's `missed-rounds` rule goes on from there, so the owner chooses as for any other stalled loop.
- `--fixer` and `--verifier` of `fy round start` are gone with the step: the builder's runtime repairs what the reviewers find, and the first reviewer's runtime verifies it. A start that still names either is refused by one sentence and nothing is written, over the route too (a tool, the connector or an app open from before the update).

**What stays readable.** The rows an earlier build wrote are never dropped: `round_judged` and `round_designs` stay in `loops.sqlite`, and a run that already holds a decision keeps it: the next fixer's brief still starts with it (`patch: keep the approach, enforce <invariant>` or `redesign: rebuild around <invariant>`), later reviewers are still handed the invariant, and the rounds panel still shows `Stepped back after round 3: <decision>, invariant: <invariant>`. A stored run that holds a fixer or a verifier runtime keeps them.
