# Insights query language

Insights › Analytics › Query, `fy usage` and `GET /v1/analytics?q=…` all take one small query
language. It is shaped like PromQL: an aggregation over a metric, grouped by labels, filtered by a
selector, over a time range. This page is the contract. Anything that writes or reads a query
implements against it, not against the code.

The code: the grammar is `packages/protocol/src/lib/analytics-query.ts`, the wire shapes are
`packages/protocol/src/lib/analytics.ts`, the fleet merge is
`packages/protocol/src/lib/analytics-merge.ts`, and the daemon's execution is
`packages/daemon/src/lib/analytics/results.ts` over rows that `usage-fold.ts` and `session-record.ts`
derive.

## Who may read whose figures

The index holds every stopped ferret's exact token figures, so who asks decides what the query is over:

- **The owner and a person** (the admin token with no ferret behind it, a device) query the whole fleet.
- **A ferret** queries its own lineage only: itself and its descendants, the same `mayTouch` rule every other per-ferret
  read uses. Naming a ferret outside it with `session=` is refused (403 `forbidden`). An **unscoped** query (no
  `session`, any aggregate or raw list) is **narrowed**, not refused: the rows are filtered to the lineage before the
  query runs, and every index figure the answer carries is **recomputed from those rows** (`scope.indexed`,
  `index.sessions`, `tokenSessions`, `transcriptSources`, and `indexedTranscriptSources`, which is the lineage's
  known-token count), so nothing in the answer says anything about a ferret outside it. The daemon's refresh state is
  about the whole fleet and cannot be told per lineage, so for a ferret it is **omitted**: `pendingTranscriptSources`,
  `sourceErrors`, `refreshing` and `lastTokenRefreshAt` are absent (a reader treats absent as "not reported", never as
  zero). The owner and a person still read them. Two ferrets with the same lineage rows therefore get the identical answer
  whatever happens to anybody else's transcript. Narrowing was chosen over refusing because "my fleet" is an honest question.

The same scope rule covers the neighbouring figures a ferret can reach. `GET /v1/usage/budgets` gives a ferret only
`{ login, paused }` for the budgeted logins its own lineage runs on, because a spent amount, an unpriced count or a threshold
level is a sum over every ferret on the login. `GET /v1/warden/status` lists only the checks whose target is in the
caller's lineage.

The caller is the standing Gate admitted, never a header or a query value. It is enforced at the `GET /v1/usage/insights`
route; the in-process `UsageApi.insights` has no caller and is not a route.

## At a glance

```text
sum(cost_usd) by (model) {harness=claude, model=claude-opus-5-5} [7d]
└┬┘ └──┬───┘ └───┬────┘ └───────────────┬──────────────────────┘ └┬┘
 aggregation  metric  grouping                selector                range
```

| Query                                                | Answers                                          |
| ---------------------------------------------------- | ------------------------------------------------ |
| `sum(cost_usd) by (day) [30d]`                       | equivalent API cost per day, last 30 days        |
| `sum(tokens) by (model, harness)`                    | every token, by model and harness, all time      |
| `avg(duration_active_seconds) by (runtime) [7d]`     | mean active time per session, by runtime         |
| `sum(duration_active_seconds_per_turn) by (project)` | active time per turn, by project                 |
| `count by (machine) [24h]`                           | sessions per machine in the last day             |
| `max(duration_wall_seconds) {status=failed}`         | the longest failed run                           |
| `cost_usd [7d]`                                      | the week's sessions, most expensive first (raw)  |
| `{session=ms8kkfyd}`                                 | one session's row (raw)                          |
| `sum by (week) [2026-09-01..2026-09-30]`             | every measure per week across September (legacy) |

## Grammar

Whitespace may appear between any two tokens. Aggregations and `by` are case-insensitive; metric and
label names are not.

```ebnf
query       = [ head ] [ selector ] [ range ] ;
head        = aggregation [ "(" metric ")" ] [ grouping ]
            | aggregation [ grouping ] "(" metric [ selector ] [ range ] ")" [ grouping ]
            | metric ;
aggregation = "sum" | "avg" | "min" | "max" | "count" ;
grouping    = "by" "(" label { "," label } ")" ;           (* 1 to 4 distinct labels *)
selector    = "{" [ matcher { "," matcher } ] "}" ;
matcher     = label ( "=" | "==" | "=~" ) value ;
value       = bare | '"' json-string-body '"' | "'" single-quoted-body "'" ;
bare        = { letter | digit | "_" | "." | "/" | ":" | "@" | "+" | "*" | "?" | "-" } ;
range       = "[" ( relative | absolute ) "]" ;
relative    = integer unit ;                                (* unit: s m h d w *)
absolute    = bound ".." bound ;
bound       = date | instant ;                              (* 2026-10-01 | 2026-10-01T06:00:00+02:00 *)
```

- **An empty query** is the default, `sum by (day)`. **Every session, raw** is written `{}`.
- **Head forms.** `sum(cost_usd) by (model)` is canonical. The PromQL nesting
  `sum by (model) (cost_usd{…}[7d])` and `sum(cost_usd{…}[7d]) by (model)` are accepted and rewritten
  into the canonical form. The selector and the range may each appear only once, inside the call or
  after it. `by` may appear once.
- **No metric** (`sum by (day)`) is the legacy form. It still parses, keeps its old canonical spelling,
  and means the same thing: every measure in one table.
- **A bare metric** (`cost_usd {…} [7d]`) is a raw query: session rows, ranked by that metric, highest
  first. It cannot take `by`.
- **`by` needs an aggregation.** `sum(cost_usd)` with no `by` is valid and gives one fleet-wide row.
- **Matchers.** `label=value` matches exactly, unless the value contains `*` (any run) or `?` (one
  character), which makes it a glob. `label==value` is always exact, even with `*` or `?` in it.
  `label=~glob` is always a glob. Every matcher must hold (AND). A null label never matches. `tree` takes
  one exact session id and keeps that ferret and everything below it (see [Packs](#packs-tree)).
- **Values.** A bare value is trimmed. A double-quoted value is a JSON string (`\n`, `\u0000` and
  surrogate pairs decode exactly). A single-quoted value supports `\n`, `\t` and `\<char>`.
- **Bounds.** A query is at most 2,048 characters, both as typed and once written canonically.
  Escaping can lengthen a value, so a query whose canonical form would pass the bound is refused. This
  is what guarantees every accepted query's canonical form parses back.

### One canonical spelling

`canonical` (in `parsed`, in the response's `query`, and from `formatAnalyticsQuery(parts)`) is the
only spelling written back: lower-case aggregation, `agg(metric)`, `by (a, b)`, `{a=b, c=d}` with a
value quoted only when it needs to be, and the range last. Two spellings of one query get the same
canonical form, and the canonical form parses to the same query (property-tested). Editors that change
a query (metric picker, range chips, group chips) call `formatAnalyticsQuery` instead of writing text.
It re-parses its own output, so it cannot emit a query the grammar refuses.

A relative range is written in the largest unit of `d`, `h`, `m`, `s` that divides it exactly. Weeks
are read but never written: `[4w]` becomes `[28d]`, and `[14d]` stays `[14d]` rather than turning into
`[2w]` under a chip. An absolute range keeps the form each bound was written in: a bound written as a date
stays a date (the last day inclusive), and a bound written as an instant stays an ISO instant in UTC, even
on a UTC midnight. `parsed.range.dates` (`{ from, to }`, booleans) records which bounds were dates; a range
without it (an older producer) is read and written as instants.

## Metrics

A metric is what a query is about. Each one maps to one field of the aggregate result
(`ANALYTICS_METRIC_MEASURES`). `analyticsMetricValue(result, metric)` and
`analyticsRawMetricValue(row, metric)` return it in the metric's unit. Every response still carries
every measure, so a table can show them all while a chart plots the chosen one.

| Metric                             | Unit    | Exact definition (per session, then aggregated)                                                          |
| ---------------------------------- | ------- | -------------------------------------------------------------------------------------------------------- |
| `tokens`                           | tokens  | gross input + output, summed over every request in the transcript (one per Claude `message.id`)          |
| `tokens_input`                     | tokens  | gross input: uncached + cache read + cache write (Claude); the prompt total (Codex)                      |
| `tokens_output`                    | tokens  | output, reasoning included                                                                               |
| `tokens_cache_read`                | tokens  | input served from cache, a subset of `tokens_input`                                                      |
| `tokens_cache_write`               | tokens  | input written to cache, a subset of `tokens_input`                                                       |
| `tokens_reasoning`                 | tokens  | the part of output a harness names as reasoning (Codex); null where it names none (Claude)               |
| `cost_usd`                         | USD     | equivalent API cost at the rate in force the day the session ran (stored at ingest), **not** a bill      |
| `cost_now_usd`                     | USD     | the same tokens at the catalog's rate as of the moment of the read ("at today's prices"), **not** a bill |
| `turns`                            | turns   | owner prompts in the transcript (see [Turns](#turns)); the daemon's send counter when none was readable  |
| `sessions`                         | count   | the group's session count; `sum(sessions)` = `count`                                                     |
| `duration_active_seconds`          | seconds | active time, [defined below](#duration)                                                                  |
| `duration_wall_seconds`            | seconds | wall time: session finish − session start                                                                |
| `duration_active_seconds_per_turn` | seconds | Σ active time ÷ Σ turns over the group: a **ratio of sums**                                              |

Token, cost and duration figures are **evidence or null**. A session whose transcript could not be
found, read whole or accounted for has null token columns and a recorded refusal. It is never counted
as zero (see the analytics mount's contract in `packages/daemon/src/lib/runtime/mounts/analytics.ts`).
For why costs read "Unpriced" and where prices come from, see
[the model catalog's Prices section](model-catalog.md).

### A group some sessions could not state

A measure's `value` is non-null only when **every** session in the group stated a figure. When some did
not, `value` is null and the measure carries what is still true:

- `known` of `total` sessions stated a figure, and
- `knownSum` (a `sum` only) is the total of the sessions that did — a **lower bound**, never an estimate.

A client prints it as "≥ $412.50" with the unpriced count beside it; it must not print "Unpriced" for a group
that has a `knownSum`, and a roll-up adds `knownSum` into the total, which stays a lower bound while any
group is incomplete. A group where nothing was stated has no `knownSum` and reads "Unpriced". A ratio of
sums has no lower bound.

An aggregate row also carries `costGaps`: the sessions that have no cost, counted by reason
(`transcript_unresolved`, `transcript_unreadable`, `transcript_damaged`, `transcript_incomplete`,
`no_usage_evidence`, `ambiguous_token_accounting`, or a pricing reason such as `missing_pricing_model`,
`unknown_pricing_model`, `pricing_outside_validity_window`, `incomplete_token_counts`). A raw row carries its own
`costGap`. The reasons are evidence gaps (no transcript, no model name), not missing prices: the catalog
prices every model the fleet runs. `unknown` means no reason survived.

A model with no list price that its maker said why (a catalog's `noPrice`: "Runs on your own computer") has the gap
`no_list_price|<model>|<the sentence>`, so the screen says the reason beside "No list price" and the count per reason
keeps two such models apart.

### A cost that is only a floor

A session is priced once, whole, from its totals, at the price in force the day it began. Two things those totals cannot
see make the figure too low, so a **finished** session carries `costFloor` and says "at least":
`long_prompt` (the model has a long-prompt price, and the prompts of the whole session add up to more than its size:
one request may have gone over it, where the whole request costs more) and `price_changed` (a price of the model
came into force while the session ran; the LOWEST price in force during the session stands, so the figure is never
above what it could have cost). The cost is still a number and is in the sum; an aggregate row counts such sessions by
reason in `costFloors`, and a client prints the group's cost as "≥ $1.22" with the count beside it. A running session
is priced request by request and never carries one.

### Two costs: at the time and at today's prices

`cost_usd` is the stored cost: each session priced when it was ingested, with the rate whose validity window
contains the session's day. `cost_now_usd` re-prices the **same tokens** at read time with the catalog rate
in force today, so a price change is visible against what history cost. Both are equivalent API cost, never
spend. They coincide while a model has one rate valid since the beginning (the catalog's default); they
diverge as soon as dated rates exist. `cost_now_usd` is null for a session with no tokens or no current rate,
never a guess.

### Short model names

`model` and `pricing_model` group by the canonical catalog identity, so a session that says `opus` and one that
says `claude-opus-5-5` are one row. The tier aliases `opus`, `sonnet` and `haiku` belong to the Anthropic
catalog's pinned model for that tier; another catalog's model that happens to be called `opus` does not create
a second identity.

### The ratio metric

`duration_active_seconds_per_turn` is Σ active ÷ Σ turns over the group's sessions. It is never the
mean of per-session ratios, which would weigh a one-turn session the same as a hundred-turn one.

- **Aggregations.** Only `sum` and `avg` take it, and they give the same number:
  avg(a) ÷ avg(b) = sum(a) ÷ sum(b) whenever both are known for every session. `min`, `max` and `count`
  refuse it (`ANALYTICS_RATIO_METRICS`).
- **Partial knowledge.** The ratio is known only when both the active-time and the turns measure are
  known for **every** session in the group (each measure's `known === total`) and the turn sum is not
  zero. Otherwise it is null. One session with unreadable timestamps therefore makes its group's ratio
  unknown. Dropping that session would quietly change what the number is about.
- **Raw rows.** A session's own active time ÷ its own turns, or null.

## Labels

Labels group and filter. A label whose value is null groups as its own row (sorted last) and never
matches a matcher.

| Label            | Value                                                                                                                                                                                                                                                            |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `runtime`        | the session's runtime (its configured `agent`); alias of `agent`                                                                                                                                                                                                 |
| `model`          | the selected model, normalised to its catalog identity                                                                                                                                                                                                           |
| `pricing_model`  | the model the transcript was priced against (may differ from `model`)                                                                                                                                                                                            |
| `harness`        | `claude` or `codex`                                                                                                                                                                                                                                              |
| `machine`        | the answering daemon's name: the one pairing gave it, which is what the app shows                                                                                                                                                                                |
| `project`        | the session's working directory; alias of `repo` (and of `cwd`)                                                                                                                                                                                                  |
| `session`        | the session id; alias of `id`                                                                                                                                                                                                                                    |
| `day`            | creation day, `YYYY-MM-DD`; UTC unless the request names a `tz` (see Time zone)                                                                                                                                                                                  |
| `week`           | the Monday starting the creation week, `YYYY-MM-DD`; UTC unless the request names a `tz`                                                                                                                                                                         |
| `status`         | terminal status: `completed`, `failed`, `stalled`, `stopped`; `running` on a running ferret's row                                                                                                                                                                |
| `mode`, `label`  | the session's mode and its label                                                                                                                                                                                                                                 |
| `parent`, `tree` | the parent session id; the root session id of the session's pack (`tree` is exact-only; see [Packs](#packs-tree))                                                                                                                                                |
| `context_window` | the context window, in tokens                                                                                                                                                                                                                                    |
| `state`          | `running` for a ferret still going, `ended` for every other row. A running ferret is in an answer only when the question asks for it (see [Running ferrets](#running-ferrets))                                                                                   |
| `token_data`     | `known` when the session has a proven token total, else `unknown`                                                                                                                                                                                                |
| `purpose`        | what the ferret was started for (`fy new --purpose`): `comms`, `review`, `planning`, `implementation`, `other`. A ferret that named none has no purpose: it matches no matcher and groups as `null` (the app says Unlabelled), never a guess from its transcript |

`machine` is stamped when the query runs, not stored. The index belongs to one daemon, and a renamed
machine's history follows the new name. A daemon that names no machine answers `machine: null`. The
app may still show its own local label for a connection.

## Packs (`tree`)

A lead and every helper under it, at any depth, is a **pack**. Two questions are asked of it, so `tree` answers them in two ways:

- **The value of `tree`** (what `by (tree)` groups by, and what a raw row shows) is the **root** of the pack: the highest ancestor the answer can read, or the ferret itself when it stands alone.
- **The matcher `{tree=<id>}`** keeps the ferret `<id>` **and everything below it**, archived helpers too. For a lead that is the whole pack. For a ferret in the middle of a pack it is its own subtree, never the whole pack and never its siblings.

So `sum(cost_usd) by (tree) {tree=<middle>}` gives ONE line, named after the pack's root, holding only the middle ferret and what is below it.

Where it comes from: nothing is stored. The answer walks `parent` over the index's rows (which keep it for good, so a pack stays whole after its helpers leave the live list 72 hours after their end) and the registry's live list, to at most 200 steps. A cycle or a runaway chain never throws: the ferret stands for itself. A parent that is in no row and not on the live list (a lead whose row was never written, or that is archived) still ENDS the chain: it is the root, so ten helpers stay one pack and `{tree=<that lead>}` finds them. An id that is not in any row still finds itself with `{tree=<its id>}`. The registry's list failing does not fail the answer: the rows alone are used then. **Known gap:** a ferret missing in the MIDDLE of a chain (in no row and not listed) cuts the walk there, so the VALUE of `tree` below it is that missing ferret, not the lead above it; the MATCHER `{tree=<lead>}` still keeps it, because it also asks the lineage index (`mayTouch`), which is an in-memory lookup.

A **ferret** that asks reads only its own pack below itself: its `tree` is the highest ancestor it may read, never above itself, so no root it may not read can appear: a parent it may not read is never taken as the end of a chain. The total of an answer does not depend on `tree`: grouping by it only regroups the same sessions.

## Running ferrets

The index holds ended sessions only, and a running ferret's totals are never frozen as final. A question that adds
`&running=true` (`GET /v1/usage/insights`; absent means off, any other value is 400, so an old reader, a saved query and the
port see exactly the numbers they always did) gets the index's rows **plus one row per running ferret**, made when the question
is asked from the figures Context already keeps in memory for it (`SessionSpendReader.peek`). They are never written to the
index and never cached. The same query language filters and groups them; the `state` label tells `running` from `ended`.

- **Running or ended, never both, never neither.** The registry's own state decides, per ferret. Running with a stale index row
  (a revive the next pass has not dropped yet): the index row is dropped and the running row stands. Ended and in the index: the
  index row, whatever the cache holds. Ended and **not** in the index yet (the index follows an end by about 30 s): one row,
  `state: ended`, its figures **unknown** (what the cache read while it ran can lack the end of its transcript and must not
  stand as the final total) until the index has it. A stop starts a pass owed within about 30 seconds (`ferrets.changed`), so
  that is how long it stays unknown, not the 15 minute backstop. Not in the registry's list (archived): the index row.
- **A running row carries what the cache can state.** Tokens (total, cache read, cache write, uncached input, output), turns and
  the cost, priced at the list price in force at each call's time (the way Context prices it), and `cost_now_usd` is stated as the same number,
  which is wrong only if a price changed during the run; reasoning and the 5-minute and
  1-hour cache-write split are null. Wall time is the time so far; active time and time to first output are null. A call with no
  price makes the cost null with the gap `unknown_pricing_model`, as for an ended session.
- **Not read yet is said, never 0.** The answer carries `running`: `running` (ferrets running now, within the caller's reach),
  `counted` (read to the end: figures are in the rows), `partlyRead` (a row with its figures unknown: a floor is not a total)
  and `notCounted` (no row: not read yet, or unreadable), plus `ending` (ended, not indexed yet). A reader says "2 running
  ferrets not counted yet" from `notCounted`. `scope.indexed` is then the rows the query ran over.
- **A running row and a finished row count a Claude session the same way.** Both are built from Context's fold, one usage per request,
  with the cache-write split priced. Builds before 2026-12-28 added every usage LINE of a finished Claude session (see below); their rows
  are read again and say so until they are.
- **A poll reads no transcript.** The figures are those of the last read by Context, Packs or the cost route; asking Insights
  queues nothing. A running ferret nothing has read yet is `notCounted`.
- **Same reach.** A ferret caller sees its own lineage only, in the rows and in every count of `running`.
- **A fleet merge adds the counts** of the machines that sent them.
- **The commands view does not take part.** `/insights/commands` counts ended ferrets only: a running ferret's command costs are
  not in the cached figures this uses.

## Aggregations

`sum`, `avg`, `min` and `max` fold each measure over the group's sessions. A group's measure has
`known` (sessions that stated the figure) and `total` (sessions in the group), and its `value` is
stated **only when every session stated one** (`known === total`). A partial sum would read as a
smaller total. `count` gives the session count (`sessions`) and no measure values. Each group also
carries `rates` (stall, failure, completion, as percentages of its sessions). Groups are sorted label by
label, nulls last.

A query with no aggregation is **raw**: up to 100 session rows, newest first, or ranked by the metric
for a bare-metric query (unknown last, then newest, then id, then machine), with `truncated` when more
matched.

## Ranges

A range keeps the sessions whose **creation instant** falls inside it. A session with no creation
instant is in no range.

- **Relative** `[24h]`, `[7d]`, `[4w]`: the window ending at the instant the daemon answers, which is
  the ingestion clock's reading when the query ran. At most 3,660 days.
- **Absolute** `[2026-10-01..2026-10-20]`: half-open, `from` inclusive and `to` exclusive, so adjacent
  ranges never count a session twice. A date is a UTC day, and a date as the end includes that whole
  day. Instants need a timezone. Both ends fall in 1970..9999, and the end is after the start. A range of two
  dates, or of two instants, is checked when the query is read. One date and one instant
  (`[2026-10-15..2026-10-14T20:00:00Z]`) are ordered only once the request's zone is applied (empty in UTC,
  four hours in Singapore), so the daemon checks it then.

A request that names a `tz` reads a **date** bound on that zone's clock (see Time zone). A UTC midnight
written as an instant (`2026-10-15T00:00:00Z`) is one instant on the wire but not a date: the grammar keeps
the two apart through `parsed.range.dates`, and only a date moves with the zone.

The response echoes `parsed.range` and states the resolved instants in `scope.window`, so a chart can
draw a relative range's axis without guessing the daemon's clock.

## Time zone

A session is stored as an instant, so which day it belongs to is a question about a reader's clock. The
request answers it: `GET /v1/analytics?q=…&tz=Asia/Singapore`.

- `tz` is an **IANA zone name** (`Asia/Singapore`, `America/New_York`, `UTC`): `UTC`, or any `Area/Place`
  name the runtime can build a formatter for whose resolved zone is a region too (or `UTC`, for `Etc/UTC`).
  The runtime's own list (`Intl.supportedValuesOf('timeZone')`) is NOT consulted, because engines spell one
  zone differently (Node lists `Asia/Calcutta`, Bun `Asia/Kolkata`) and both must be honoured, so the zone a
  device sends always is. An abbreviation (`SGT`), a legacy fixed-offset name (`EST`, `PST`: fixed all year,
  no daylight saving, resolved without an `Area/`), an offset (`+08:00`, `GMT+8`), a padded name or an
  unknown name is refused with `400 invalid_time_zone`, never read as UTC. Two `tz` parameters are refused with
  `400 repeated_parameter`. A daemon older than this contract refuses the
  parameter itself (`unknown_parameter`).
- With `tz`, the `day` and `week` labels, in a grouping, a matcher and the `day`/`week` fields of raw rows, are
  the session's creation instant on that zone's calendar (a week still starts on Monday). A session with no
  creation instant keeps the day it was stored with.
- With `tz`, an absolute range's **date** bounds open and close at that zone's midnight, so
  `[2026-10-01..2026-10-20]` is the days the reader sees. A bound written as an instant (a UTC midnight
  included) is exactly what it names. `scope.window` states the resolved instants. A window that ends before it
  starts once the zone is applied (possible only with one date bound and one instant bound) is refused with
  `400 invalid_query` ("a range must end after it starts"); one that starts and ends together is **empty**
  and matches no session. That is a day the zone skipped (`Pacific/Apia` 2011-12-30), never a UTC day
  substituted for it. A day that
  daylight saving makes 23 or 25 hours long is that long; a day whose midnight does not exist starts at its
  first clock reading, and one whose midnight repeats (`Asia/Gaza` 2020-10-24) starts at the first.
- Relative ranges (`[7d]`) are durations, so the zone does not move them.
- Without `tz` the answer is UTC's, as before. The zone is a property of the **reader**: the app keeps it on
  the device (`fy-insights-time-zone-v1`, default: the device's own zone) and sends it with every request.
  Nothing stores a zone on a session.

## Duration

Both durations come from finished sessions only.

### Turns

A **turn** starts at an **owner prompt**. It runs to its **last work record** before whatever ends it:
the next prompt, input the harness wrote into the user channel, the harness's own turn-complete record
(Codex `task_complete` or `turn_aborted`, Claude `stop_reason: end_turn`), or the end of the
transcript.

**Work** is an assistant message, reasoning, a tool call or tool result, a usage record or an error.
Nothing else moves a turn's end: not a settings record (`turn_context`), not a turn-started marker
(`task_started`), not developer or system context, and not an assistant record Claude Code wrote
itself (`model: "<synthetic>"`: the "No response requested." it answers a notification with, an API
error, a usage-limit notice). A turn that ends on a tool result stays open, and a synthetic record can
arrive hours later, just before the next prompt. Codex writes `task_started` and `turn_context`
just before each new prompt, sometimes hours after the last turn ended, so letting them extend the turn
would count that idle time as active.

An owner prompt is a user-channel message the owner sent (`isOwnerMessage`). The following are **not**
prompts:

- a tool result (Claude's `tool_result` block, Codex's `function_call_output`). It is a different
  event kind altogether, and it is work.
- a record the harness wrote into the user channel itself. For Claude that is `isMeta`,
  `isCompactSummary`, `isVisibleInTranscriptOnly` or a non-human `origin`: background-task
  notifications, subagent messages, the "This session is being continued…" compaction summary.
- the context Codex injects as user messages: `# AGENTS.md instructions` / `<INSTRUCTIONS>` (current
  builds, two blocks of one message, so the whole message is injected), `<user_instructions>` and
  `<environment_context>`.
- a built-in slash command that runs locally (`/model`, `/clear`, `/exit`): its `<command-name>`
  record is followed by `<local-command-stdout>` or `<local-command-stderr>`, and both are input. A
  prompt-type command or skill (`/review …`) is followed by its `isMeta` expansion instead, and it **is**
  a prompt: it starts a counted turn like typed text.
- an interrupt (`[Request interrupted by user…]`).

These are **input**. Input closes the open turn and opens an **uncounted segment**: the work it provokes,
such as the model replying to a task notification or continuing after a compaction, is active time, but
it is not a turn. One prompt record split into several content blocks (text, an image, more text) is
one prompt. Claude records are
`user` lines with text, and Codex records are `response_item` messages with role `user`. Both parsers
normalise to the same events, so one definition holds for both.

`turns` counts the transcript's prompts. The daemon's send counter (`state.turn`) answers only when no
transcript could be read, because it never sees a prompt typed straight into the harness, and the
per-turn metric must divide by the turns the active time was measured over.

### Active time

**Active time** = Σ over turns and uncounted segments of (last work − start), from the transcript
records' own `timestamp` fields.

- A segment starts no earlier than the previous one ended: start = max(prompt, previous end). Records
  written slightly out of order (a queued prompt stamped before the last record of the turn it
  interrupts) never count the same time twice, and no segment is negative.
- The wait between one turn's last work and the next prompt or input is not counted. That is a person
  reading, thinking or away, or a session idle until a notification.
- Active time never exceeds wall time: the session row clamps it to `durationMs`.

Active time is **null** (unknown, never zero) when the transcript is unresolved, unreadable, damaged
(any byte never parsed) or read mid-record, when any prompt has no readable timestamp, or when the
transcript shows no prompt at all. Every session starts from one, so a transcript with none uses a
grammar the fold does not recognise. In those cases `turns` falls back to the send counter. Input with
no readable timestamp opens nothing: its segment is skipped.

### Wall time

**Wall time** (`duration_wall_seconds`, stored as `durationMs`) = session finish − session start.
Start is the recorded `startedAt`, falling back to creation. Finish is the durable `finishedAt`.

## Across machines

The app sends a query to every connected daemon and merges the answers with
`mergeAnalyticsResponses(responses)`. It is exact for `sum`, `count`, `min` and `max`, and for `avg`
up to floating-point rounding (property-tested against one answer over every machine's sessions,
commutative, associative):

- aggregate rows merge only when **every grouping label matches**. `known` and `total` add. `sum`
  adds, `min` and `max` take the extreme, and `avg` is weighted by `known`. A null part makes the
  merged value null, the same "partial = unknown" rule as one daemon. A measure with `total: 0` on a
  row that has sessions is an older daemon's defaulted `activeDurationMs`. It merges as unknown for
  those sessions (`{ value: null, known: 0, total: sessions }`), so the fleet figure turns unknown
  instead of silently describing only the machines that sent it;
- rates are weighted by sessions; `scope` counts add; `scope.window` spans the earliest `from` to the
  latest `to`; the index account adds, `schemaVersion` is the **oldest** in the fleet, and `refreshing`
  is true if any machine is (a machine that omits `pendingTranscriptSources`, `sourceErrors` or `refreshing` leaves the merged
  figure absent: an unknown part is never a low sum);
- a ratio metric is read **after** the merge, from the merged numerator and denominator, and is null
  unless both cover the same sessions (equal `total`);
- raw answers concatenate under the one shared ordering (`compareAnalyticsRawSessions`), cut to the
  largest limit, with `truncated` if any part was or the concatenation exceeds it;
- an empty list, mixed kinds, or answers aggregated, grouped or measured differently are refused
  (`AnalyticsMergeError`).

A daemon older than this contract omits `activeDurationMs` and `machine`. The schemas default them
(`{ value: null, known: 0, total: 0 }` and `null`), so its answer still parses, and it merges as
sessions whose active time is unknown.

## What each kind of command cost

`GET /v1/usage/insights/commands?from=2026-12-01&to=2026-12-07&tz=America/Los_Angeles` answers
`CommandInsights` (`contract/command-cost.ts`): the runs, time and the dollars the OUTPUT of each kind of command cost
(tests, builds, git, file reads, MCP tools…) over every ended session that **started** on those days. It is the Context
page's `commands` figure added up over a period; the contract's comments own what each number means.

- **Same sessions, same days.** The rows are the ones the overview counts and a day is read on the zone's clock by the
  overview's own range code (`wholeDaysWindow`, `startedWithin`), so a day never means two things on one page. `tz` is
  optional (UTC). A missing or malformed day, a reversed range, an unknown zone or parameter, or more than 366 days is 400.
- **Same reach.** The row has the overview's reach and `noStore`: a ferret sees its own lineage only, in the figure and in
  `sessions`.
- **Read once, kept beside the index.** Two tables of the analytics file (`analytics_command_sessions`, one row per session;
  `analytics_command_groups`, one per session and group) hold counts, milliseconds, micro-dollars and the contract's fixed
  words, never a command, path or tool name. They were added **without moving the index version**, so no session was read
  again for them. A session's answer goes with its row (forgotten, rebuilt) and is dropped when the session ends again.
- **Filled by the Context reader's code, through a fold store of its own.** The `usage-command-costs` job (worker lane; a pass
  looks for work every five minutes, and while sessions are still due the next one follows 20 s later: one such wait at a time)
  reads a session through `FoldReads`, the reader Context uses, with the same limits and the same events and launch history, but
  over a store of its own (three folds). It never touches Context's shared cache, so a walk of old sessions cannot push out a page
  somebody is looking at, and a fold is dropped once its session was read to the end. A session that ended in the last day is read
  first, eight a pass; sessions that started in the last 30 days are filled in newest first, eight a pass, only when nothing fresh
  is due and ingestion is idle. A pass stops starting reads once it has held a second, and gives way while a Context or Time page
  is being read. The price list is read once per pass; when it cannot be, the pass reads nothing and marks nothing.
- **A limit is never an answer.** A read the reader stopped at a limit (bytes, or time that ran out, also before the first page) is
  not stored: the next pass continues it. A session that moves nothing five passes in a row is remembered as not counted and left
  alone for six hours; one that keeps moving through 200 bites is stored as the floor of what was read, saying so. A read that cannot
  go on (one record too large, the memory share) is stored as a floor that says so; a transcript that cannot be read is remembered as
  not counted and left alone for six hours. A cost the contract does not accept is stored as not counted, and one row the table
  refuses holds back none of the others.
- **A long Claude session is counted to its end.** The reader keeps the exact record of only the newest requests (64 KiB, about 115) so that a repeated line of a request replaces the first one instead of adding to it; older records are forgotten, and
  what they counted (calls, tokens, cost, the window cells, the context curve and its peak) stays. Measured on 158 real
  conversations (67,811 requests, 50,967 repeated lines), a request's lines are always next to each other: not one other request
  came between two lines of the same request, and input, cache and model never changed on a repeat. **Declared gap:** a repeated
  line of a request that was already forgotten would count as a new request, so twice; it never happened in that measurement, and
  nothing marks the fold when it does. A repeat that changes the context after records were forgotten corrects the money and
  leaves the context curve as it was. An unreadable request that is forgotten still makes the session a floor.
- **Two things read a session again.** The counting rules have a version (`COMMAND_COST_RULES_VERSION`, kept beside the rules),
  stored with each session: an answer made under an older version is not served (it is `notCounted`) and the session is read again,
  newest first, whatever its age. And a session that had an unpriced request is read again when the price list changes.
- **`notCounted` is never silent.** It is the sessions of the period without a stored answer: older than 30 days when this
  was added, not read yet, or unreadable.
- **Dollars keep the price they were read at.** An edit to the rate catalog re-prices the overview's rows at the next ingestion
  pass but re-reads only sessions that had an unpriced request, so for the others a share of the input is of what the Context page
  showed when it was read.

## Rows counted the old way

A finished ferret's row is built from **Context's fold**: the same reader, and so the same number, as the budget, the Context page and the live cost.
Its input is the uncached input only, its cache reads and writes are stated apart, its dollars are priced request by request (with the
cache lifetime of every write) and its **turns are the prompts**, never the model requests.

Builds before 2026-12-28 counted a session from a per-request reader that added every line of a Claude request (about 1.8 times too
many tokens and dollars), gave the cache writes no split (so no price) and stopped at 8 MiB (Claude) or 16 MiB (Codex). Their rows are
**not dropped, emptied or converted**. A row's signature starts with `r2:` when it was built by the rules above; a row without that
stamp (a bare hash, or `carried-from-4:`) is **counted the old way** and is read again, archived ferrets included and through the
read-only door (an archived ferret stays archived), newest first, a bounded number a pass.

- `index.notCountedAgain`: how many stored rows are still counted the old way (whole fleet, so absent in an answer narrowed to a ferret's lineage).
- `results[].countedOldWay: true` (raw rows): this row's figures are the old ones. Absent on a row counted by the current rules.
- `scope.countedOldWay`: how many of the **matched** sessions (the asked period and filters, not the whole index) are such rows. Every
  total in the answer includes them at their old value, so a reader says so next to the total and never presents it as right. Zero
  when none; absent from a daemon that does not report it. Summed across machines when every machine reports it.
- A ferret that ended while the recount runs is counted **before** the old rows: rows never stored come first, the newest ended first.
- A read to its end whose figures are a floor (a second conversation, a half-written last line, a cache write with no split by lifetime,
  a tool that reports no prompts) still makes a row: its tokens and the dollars that ARE known are stored as they are ("at least $45", not
  nothing; a row with no price at all stays unknown), and its prompt count is left to the ferret's own send counter. The row is stamped
  `r2f:` instead of `r2:` (the same free-text signature: no column, no table, no version moves; a build before it reads `r2f:` as a
  signature it does not know and reads the session again).
  A floor whose **tokens are all there** and only the price of some is in doubt (a cache write with no split by lifetime) is stamped `r2f:w:`.
- `results[].atLeast: true` (raw rows): this row's figures are a floor. Absent on an exact row.
- `results[].lacksTokens: true` (raw rows), beside `atLeast`: some of the tokens may be missing too (a record that could not be read, an earlier
  conversation, more spent after the row was made), so nobody can say what the session cost at most. A floor stamped before this field has it.
- `results[].unpricedModel` (raw rows): the model of the session that has no price. Beside `atLeast` the dollars leave its part out and the
  page says so with its name; a session none of whose models has a price has no cost at all, never "at least $0". It is kept in the
  row's stored pricing decision, which was empty for such a row, so no column moved.
- `scope.oldWayKept`: how many of `scope.countedOldWay` were read again and could not be counted (their conversation is gone or cannot
  be read now, or a model of theirs has no price any more). They keep the older count, so they do not wait any more. Zero when none; absent from an older daemon.
- `scope.atLeast`: how many of the **matched** sessions are such rows. In a group they are counted in `costFloors` as
  `counted_at_least`, beside the price's own reasons, so a client prints one "≥" and one sentence for both (`costFloorReason`). Zero when none; absent from a daemon older than the field. Summed across machines when every machine reports it.
- **The Board's day limit** reads `spentToday`: a floor whose tokens are all there counts at the most it can be (every token at the dearest price its model
  had, `highest-cost.ts`), and a session nobody can bound (`lacksTokens`, a model with no price, an older count) is named as one with no known price
  (docs/board.md, "A cost nobody knows").
- **Open:** other readers of a finished row (the quota spend and the pack medians) take a floor row's dollars as
  exact; they are better than nothing but do not say "at least" yet.
- **After a price is written** (`PATCH /v1/usage/pricing`, an applied sync, the port) a pass runs 5 seconds later; edits that come together
  share it, and a refused or unchanged edit starts none. A price that changes in a model file or in the list Logins gives is seen by the
  next pass, at most 15 minutes later. A row that keeps its older count because a price is missing is not read again while the price
  list is the same, and is due at the first pass after it changed, archived ones too (48 a pass, a pass a minute).
- **Open:** an archived ferret whose cost is known is not priced again after a price edit (the old price stays; one that had no price is, see "A price that comes"). A ferret that was resumed
  after its row was kept says "at least" from the daemon's memory only, so after a restart an archived one shows the kept figure alone.
- **On the page.** While sessions wait to be counted again (`countedOldWay` less `oldWayKept`), Insights says in one quiet line how many sessions are not counted again yet
  and puts "~" before the sums that hold them (an old number may be too high, so "≥" would be untrue); Home's week says "still being
  counted"; `fy usage` prints the same line. The line and the "~" are gone once the last one is counted. Where some can never be
  counted again, the same line then says how many keep an older count, and the "~" stays while the period holds them.
- **Questions that come together share one read.** A page over a full month asks once per day, all at once. The finished rows are made
  once and handed to every question of the next 5 seconds; a write of the index, a kept row, a new price list or a new reason throws
  them away at once. A caller with a narrowed view gets a list of its own, cut from the shared rows, which nobody changes.
- **A price that leaves the list.** A stored cost is never replaced by less than it says because a price is missing. A row keeps the
  dollars it was counted at (one counted the old way stays whole, tokens and dollars) when a model of it has no price any more, or when the two
  price lists state different prices for it (`results[].keepsOldPrice`, `scope.keepsOldPrice`); a price that is corrected replaces it.
  Where the missing price ALONE keeps an older count, the row names that model (`results[].keptForPrice`): its conversation was read whole, so a
  price for the model has it counted again, and the mark goes with that pass. A row kept because its conversation cannot be read, or whose
  tokens may be missing, never carries it. It lives in the daemon's memory, so after a restart it is there again after the first pass.
- **A price that comes.** A row with a model that had no price is counted again once the list has one that was in force when the session
  began or ended, an ARCHIVED ferret's too. Such a ferret is looked at once for each new list, its conversation is read only when the list
  really has the price, and it stays archived. **GAP:** an archived ferret whose cost IS known keeps it when a price is changed later;
  only the ferrets still in the live list are priced anew.
- A re-read that is **refused** (the transcript is gone, or cannot be read to its end) never replaces the old row: it stays as it was,
  marked, never deleted and never 0. Only a read that succeeds replaces it. A row of 0 tokens and no dollars has nothing to keep (a session
  of error answers only, such as a login that failed): the refused read takes its place, so it says "no usage" and carries no mark.
- Nothing is stored beside the signature, so no table, column or schema version moved. **Going back one build** is safe for the file
  and for every row whose transcript still exists: the older build does not know `r2:`, reads the row again and writes it its own way. A row
  never counted again keeps its old stamp and its figures there, and so does an archived ferret's. A row
  whose transcript was removed since stays too: the build before keeps a row it cannot read. One case loses dollars there: a listed ferret
  whose model has left the price list is read again by that build and stored without a price. Take a copy of `analytics.sqlite` before going back.

## Declared gaps

- **A wait inside a turn counts as active.** A permission prompt or an `AskUserQuestion` answered
  hours later comes back as a tool result, which is work. So the whole wait between the question and
  the answer is active time, up to the session's wall time.
- **One Claude API response is counted once, by `message.id`.** Claude Code writes a line per content
  block, each repeating the response's usage, and the fold keeps the last line for each id. A
  transcript that reused one id across two responses would under-count.
- **A Codex token count is counted once, by its running total.** Codex sometimes writes `token_count`
  again with the same `total_token_usage` and the previous request's figures still attached. A record
  whose running total did not move is skipped. A rollout with no running total is summed as written.
- **Two machines with one host name are one `machine` value.** The Query page keeps each daemon's own
  `machine` value, because that is what a `{machine=…}` matcher is compared with on that machine. So
  two paired machines whose daemons report the same host name merge into one row of `by (machine)` on
  the Query page, and a `{machine=…}` filter selects both. The Overview's "By machine" split groups by
  pairing and names machines as the sessions bar does, so it keeps them apart. Session links on both
  pages go to the machine each row came from.

- **Only finished sessions are indexed.** A session is ingested at a durable terminal state, so a
  running session is in no stored row, and is in an answer only when `running=true` asks for it (see
  [Running ferrets](#running-ferrets)). A revived session leaves the index until it ends again; an answer that asked for
  running ferrets shows it as running meanwhile. A running ferret's figures are as of the last read, and one nothing has read is
  said to be not counted, never zero.
- **Ranges filter on creation**, not on when the tokens were spent. A session that ran across midnight
  counts wholly on the day it was created.
- **Active time trusts the transcript's clock.** Records written with a skewed clock skew the turn. A
  harness that stamps nothing yields null.
- **A relative range uses each daemon's own clock.** Merged windows can differ by the machines' clock
  skew; `scope.window` shows the span.
- **No arithmetic between metrics** beyond the one declared ratio, and no `topk`. A bare-metric raw
  query ranks sessions, and grouping plus sorting happen in the app.
- **`project` is the working directory**, not a repository identity. Two checkouts of one repository
  are two projects.
- **A `}` inside an unquoted value** now ends the selector, because a range may follow it. Quote such
  a value. The canonical form always does.
