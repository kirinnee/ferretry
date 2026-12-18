---
id: ci-cd-merge-train-evidence
title: Merge Train Evidence
---

# Merge Train Evidence

Why the [Merge Train](./merge-train.md) has the shape and the numbers it has: what eleven other merge queues do, and a
simulation of our own policy replayed on 14 days of real merges. Read this before changing a knob in
`config/train.yaml`; replace a guess here with a week-one measurement when one exists.

---

## What other merge queues taught us

Surveyed 2026-12-17: GitLab merge trains, Bors-NG, Rust bors and rollups, Zuul, Mergify, Kodiak, Graphite, Aviator,
GitHub Merge Queue, Uber SubmitQueue, Shopify, Chromium CQ.

| Borrowed                                                   | From                                                                                                                                             |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| one batch tested once, split on red                        | [Bors-NG](https://github.com/bors-ng/bors-ng#how-it-works), [Mergify batches](https://docs.mergify.com/merge-queue/batches/failures/)            |
| split by cumulative prefixes, not independent halves       | [Mergify](https://docs.mergify.com/merge-queue/batches/failures/)                                                                                |
| retry once with the same patch, then compare the bare base | [Chromium CQ](https://chromium.googlesource.com/chromium/src/+/HEAD/docs/infra/cq.md)                                                            |
| rebuild without the culprit at once; never revert          | [Rust rollups](https://forge.rust-lang.org/release/rollups.html#failed-rollups), [GitLab](https://docs.gitlab.com/ci/pipelines/merge_trains/)    |
| a priority label as its own batch                          | [Aviator](https://docs.aviator.co/mergequeue/concepts/batching), [Kodiak](https://kodiakhq.com/docs/config-reference)                            |
| separate clocks for waiting and stuck                      | [Mergify](https://docs.mergify.com/merge-queue/failed-checks/), [Aviator](https://docs.aviator.co/mergequeue/reference/complete-reference-guide) |

**Not borrowed:**

- **Speculative parallel prefix builds** (GitLab, Zuul, GitHub Merge Queue) buy wait time with one build per member,
  the cost this design exists to cut.
- **A cap that halves after a red** (Zuul's window: start 20, ÷2 on failure, +1 on success). Simulated below, it
  costs more and waits longer at our failure rate.
- **No published batch size fits us.** Mergify's heuristic is 5–10 under a 2% failure rate and 2–3 over 5%; Rust
  suggests ~10-member rollups; Shopify's 8 is a deploy batch, not a CI batch. Ours is set by the simulation below.

## The balance simulation

A Monte Carlo replay of the cutter's policy (2026-12-18). **Inputs measured:** 643 PRs merged into
`rebuild/5.0-after` from Dec 3 to Dec 17, i.e. **45.9 a day**, 39% at night, peak day 139 (merge time stands in for
READY time); six full CI runs. **Inputs guessed:** a member breaks the train 12% of the time; 7% of runs hit an infra
fault; a fix takes a median 45 min; an ejected PR is back in a median 2 h. 3,456 settings × 200 replays, plus a
queue model of the 64-vCPU Namespace cap.

### The runner queue is today's real wait

The six full runs took **264.9 min p50 / 362.5 min p90** from creation to verdict, but their longest job only
**32.4 / 35.6 min**: the rest is runner and dependency scheduling (not separated into pure queue time). From the
measured arrival rate and the cost inputs, the **model** puts today's demand at ~3,400 vCPU-min an hour against a
cap of 3,840 (**88% busy**) and, with no CI on in-progress pushes, at **18%**, with a queue p90 of minutes.

### What the policy choices cost

Model outputs from observed inputs. READY → merged, hours, p50 / p90, a ferret lead merging at any hour (median
10 min), at 12% / 7%:

| Policy                                 | vCPU-min / PR ($) | Day           | Night         | Ejections / day |
| -------------------------------------- | ----------------- | ------------- | ------------- | --------------- |
| Cap 10, hold the train ≤ 2 h for a fix | 355 ($0.53)       | 11.9 / 28.1   | 11.8 / 22.5   | 1.9             |
| Cap 10, **eject at once**              | 371 ($0.56)       | 3.6 / 10.6    | 5.1 / 9.2     | 5.6             |
| Cap 15, hold the train ≤ 2 h           | 342 ($0.51)       | 6.3 / 18.2    | 7.3 / 14.3    | 1.8             |
| Cap 15, hold ≤ 30 min                  | 349 ($0.52)       | 4.3 / 10.5    | 5.2 / 9.3     | 4.5             |
| **Cap 15, eject at once**              | **362 ($0.54)**   | **2.9 / 6.9** | **3.9 / 6.7** | 5.5             |

The same, split by whether a PR broke a train (all hours), against today. "Today" replays the six measured run walls
per attempt with the same fix and lead model; it is a model too, not an observed split.

| Policy                    | vCPU-min / PR ($) | Clean PR      | PR that broke a train |
| ------------------------- | ----------------- | ------------- | --------------------- |
| Today (per-PR full run)   | ~1,770 ($2.66)    | 4.8 / 6.3     | 11.2 / 17.9           |
| Cap 10, eject at once     | 371 ($0.56)       | 3.8 / 9.0     | 8.9 / 13.9            |
| **Cap 15, eject at once** | **362 ($0.54)**   | **3.0 / 5.6** | **7.8 / 11.1**        |

- **Holding a red train for a fix is the bottleneck.** One train at a time, and every member waits for the slowest
  fix. At cap 15, ejecting at once instead of holding ≤ 2 h cuts the slower day p90 from 18.2 h to 6.9 h for
  20 vCPU-min more per PR (~$1.33 a day).
- **Eject-first ejects more**: ~5.5 PRs a day instead of ~1.8, so the repair lanes carry more work.
- **Script merge adds little** once a ferret lead answers at any hour: p90 6.9 → 6.7 h.
- **A halving cap loses**: 447 vCPU-min/PR and p90 above 150 h (with a lead asleep at night).
- **Most sensitive inputs**: the arrival rate and its bursts, the full-run wall, and the culprit rate (at 20% the
  cap-15 eject-first p90 rises to ~9–10 h).

### What week one must measure

Each guess above, replaced from `train.ts report --days 7`: members per train, culprits per member (not train red
rate), fix success and deadline expiries, ejections and re-entry time, infra-rerun recoveries, the real full-run
wall once the queue drains, and READY → merged p50/p90 for clean and ejected PRs.

## Limits

Merge time is a proxy for READY time; 14 days and six runs are a narrow sample; culprits are modelled as
independent; dependency waits, hotfix aborts and long base-red pauses are not modelled. The numbers are a model of
the policy, not a promise of service.
