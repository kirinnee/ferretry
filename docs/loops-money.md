# Money in a make task’s rounds

The task’s run counts its builders, fixers, reviewers, verifiers, design reviewers, quick fixes and every helper below them. It excludes the lead that started the run. Subscription sessions count at the same transcript list prices as other sessions: these figures measure the work’s value, not the subscription bill.

The limits are money per run, money per task per day, money per project per day, money across all loops on this machine per day, and runs per day. A new generation does not reset the day. The day uses Usage’s login-budget time zone, including daylight-saving changes. A session that crosses midnight counts its whole membership cost on both days.

The spec can name one amount:

```markdown
## Limits

- money: $25
```

No amount means the project’s setting. A malformed, duplicate or zero amount refuses the run. A lead’s approval, or a topic that runs on its own, can only tighten the setting. Raising the run and task-day amounts requires the owner’s fresh passkey on a paired device, bound to this task, spec version and exact amount. Project and machine day limits remain above it. A changed spec needs a new approval. The alternative “Approve with $3” uses the setting without a money lift; cancelling the passkey approves nothing. Raise the usual amount in Settings to avoid repeating this extra confirmation for ordinary work.

Every Ferretry start and resume of a member asks the same money door. Membership is written by Ferretry and inherited from both the caller and its parent. Naming another parent, omitting it, forking or moving to another login does not remove it. Starts outside a run never ask Loops. Loops being off, broken or slow refuses a start inside a run.

Membership has its own `loop-run.json`, format 1. This feature leaves `ferret.json` and its format unchanged. A missing file or a good `ended` stamp means outside; an existing unreadable stamp refuses the start and names the paired-device way out. The kernel writes the whole stamp with mode 0600 and a rename. The stamp is on disk before launch, and normal clearing writes `ended`. Loops repairs a missing or falsely ended stamp from an active member row at boot and every 15 seconds. A same-user deletion can escape the check until that repair; changing daemon files is outside this control.

The stamp names its origin home. On another home, an explicit Loops answer that the run is not local lets the copied or moved ferret continue and logs the fact once. An unknown run on the same home remains refused, as does an absent or unanswered Loops provider.

Before a start, the used amount plus a reserve for each live ferret and the new one must be below every limit. The reserve is the model’s measured 95th-percentile minute, capped at one tenth of the tightest amount. A model without its own measurement uses the highest measured reserve, with the same cap. Admissions are serialized, and a saved start that has not yet been priced holds its place. A refused or abandoned start releases its own reservation.

The live check runs every 15 seconds. Usage normally looks for new transcript data after 10 seconds. The reserve allows for a 60-second gap, including a request in flight. The stop uses the real amount, without subtracting the reserve. Work can pass its limit while a request or stop is in flight; the reserve is an allowance for this delay, not a guaranteed ceiling.

A read-only sample of 20 finished Opus 5.6 transcripts contained 334 distinct requests. Each request was counted once, even when its usage appeared on several answer parts. Across 334 request-anchored rolling 60-second windows, the median was **$0.337245**, the 95th percentile **$1.109472**, and the highest measured so far **$2.768421**. The uncapped reserve is rounded up to **$1.11**. The highest observed minute suggests about **$2.77 for each live ferret** could arrive late, or about **$8.31 with three live ferrets**. It is an observation, not an upper bound. Whole-lifetime cost divided by active duration was rejected as a speed measure because resumes can reset that duration.

Unknown spend is never zero. Missing transcripts, incomplete reads, unpriced models and unreachable Usage prevent new starts. After five minutes observed while Ferretry is running, the run stops. Time switched off is not added. A known lower bound already at a limit stops immediately.

A money stop records its decision before stopping every live member, including helpers and members of closed rounds. It uses the ordinary saved-work stop: the folder, branch and uncommitted files stay. The decision survives a restart. A day limit stops every affected run and creates one Inbox item for that scope, listing the tasks and folders. Midnight does not restart them. More rounds keeps the day’s spend.

A normal pass, completion or stop ends membership without stopping additional ferrets for bookkeeping. Its final figure is the first whole Usage read begun after the end, including work in those last seconds. If it cannot be read within five minutes, the last known amount is frozen as a labelled lower bound and the membership is cleared anyway. Later hand use does not grow the old run’s sum. A later run takes a new starting snapshot, while the earlier membership and its day spend remain stored. An owner’s proved “take out of the run” takes effect immediately and needs no stop.

Paired-device clients read `GET /v1/rounds/<task>/money`, then send its exact `generation`, `version` and `amountUsd` to `POST /v1/rounds/<task>/money/allow`, or to `/money/detach` with the `ferret` id. Allowing money checks available capacity again and releases the hold; it starts nothing. Choose More rounds separately. A lift above the setting, and every detach, claims a fresh passkey proof. The machine admin token and ferret sessions cannot perform these acts. These routes are available now; dedicated money-recovery buttons are not included.

A stray damaged stamp with no member row has a separate paired-device repair: read `GET /v1/ferrets/<id>/loop-run/repair`, then POST its exact `revision` to that path. A fresh detach proof binds the ferret and that revision. A changed file or a known member row refuses the repair. It writes only `ended`, with an audit line. The confirmed repair uses remove then whole write; a crash between them leaves the owner-confirmed outside state. A known member uses its task’s version-and-amount route instead.

These limits govern starts and resumes through Ferretry. They cannot stop a program a ferret starts directly, such as `claude -p`, or prevent another program running as the same user from changing Ferretry’s files. An anonymous admin-token request with no daemon-held connection to a run is outside it; Ferretry does not guess from a folder. The independent login budgets in `usage.yaml` are a second check and are unchanged by this feature.
