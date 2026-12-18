# The merge train's cutter

Code for the rule in [docs/standards/ci-cd/merge-train.md](../../docs/standards/ci-cd/merge-train.md) (the doctrine owns the
_why_ and the numbers; this folder owns the _how_). Every knob is in [config/train.yaml](../../config/train.yaml).

| Layer            | Folder       | What lives there                                                                                                                                                   |
| ---------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Pure             | `lib/`       | config reader, time in the IANA zone, select + cut policy, order (stacks, `After:`), manifest, comments, attribution, prefix bisect, state machine, alarms, report |
| Seams            | `ports.ts`   | `GitPort`, `GhPort`, `FyPort`, `NamespacePort`, `StatePort`, `ClockPort`                                                                                           |
| Orchestration    | `service.ts` | `Cutter`: one tick = one read of GitHub, then decisions from `lib/`, then writes through the ports                                                                 |
| Adapters         | `adapters/`  | `gh` (GraphQL paged ≤ 100, conditional REST, paced writes), `git`, `fy`, `namespace`, `state`, `scope`, `clock`                                                    |
| Composition root | `train.ts`   | verbs, `--dry-run` (`dry-run.ts` swaps every write for a `would:` line), the `flock`                                                                               |
| Units            | `systemd/`   | `fy-train.service` + `.timer` (10 min) and `fy-train-alarm.service` (`OnFailure=`); `install.sh` fills in the paths                                                |
| Tests            | `*.test.ts`  | the real cutter against `tests/world.ts`, an in-memory GitHub/git/fy                                                                                               |

Run it: `bun scripts/train/train.ts status`, `… status --pr <n>`, `… tick --dry-run`, `… report --days 7`.

## Decisions worth knowing

- **No zod.** `scripts/` is not a workspace package, so `zod` does not resolve from it; `lib/schema.ts` keeps zod's rules
  (every key required, unknown key refused, errors name their path) in 100 lines.
- **Scope attribution may name several suspects** (one per failing file that exactly one member reaches); anything
  ambiguous goes to the prefix bisect, which names one boundary per run and relies on the rebuilt train to find the next.
- **A platform package is reached by every member** (its tests always run), so a failure there bisects unless the train has
  one member. A wrong "exactly one" would eject an innocent PR; a wrong "ambiguous" only costs a few targeted runs.
- **`onRed.bisect: prefixes`** is the only value: the spec's yaml said `halves`, the doctrine page (the source of truth)
  says cumulative prefixes, so the key names what is built.
- **A probe is read from `result.json`, never from the run's conclusion** (`lib/probe.ts`). Per named file the workflow says
  `pass | fail | skipped | absent`: a file a member ADDED is `absent` on the base and on earlier prefixes (green, the base is
  not red even though the run exited 3); an all-skipped or unmentioned file is `unobserved`; a run that was cancelled,
  timed out, left no result, or answers for another commit is `infra`. Only a reproduced `fail` is red. `infra` and
  `unobserved` run the same probe again, at most `onRed.probeAttempts` (3) times in all; then the train is
  `inconclusive`, nobody is blamed, a lead is told and decides (`eject <pr>` or `abort`).
- **A dispatch is bound to its own run.** Each carries a label (`train-<n>-p<k>-<tier>-a<attempt>`) that the workflow echoes
  in its run name; the run is the id the dispatch answers with (`return_run_details`) or the run whose name carries that
  label, never "the newest run". A label already on a run is that dispatch, so a tick that died after posting does not post
  twice.
- **The state file is a cache.** Delete it and the next tick rebuilds the open train from its PR and manifest commit; what
  is lost is only the in-flight bisect/fix bookkeeping, which restarts.
