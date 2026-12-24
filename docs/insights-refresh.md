# Insights keeps itself fresh

The Insights overview reads again while it is looked at, so the numbers follow the day without a reload. This page owns the
rhythm, what the page does with an answer, and the measurement that chose the rhythm.

## The rule

- **Only while looked at.** A page that is hidden asks for nothing (no timer is armed). A page that opens hidden reads nothing until
  it is first seen, and reads again at once when it comes back after a gap longer than the rhythm.
- **Only when the period includes today.** The overview's periods (7, 14 and 30 days) all end today, so today the check is always
  true; it is kept because a past period must never be re-read.
- **Every 60 seconds** (`OVERVIEW_REFRESH_MS`, `app/features/analytics/overview-refresh.ts`). The rhythm counts from the end of the
  last complete read, never from the start, so a slow read cannot pile up behind itself.
- **Old numbers stay until the new ones are all there.** A refresh asks every machine; only when all have answered does the whole
  new read replace the old, in one step. Nothing is cleared first, so there is no flash and no jump of the scroll position.
- **A failed read keeps the old numbers** and the page says since when they are old ("Not updated since 11:42 AM: the last read
  failed, so these are the numbers from then."). A later good read clears the words. Otherwise the page says "Updated 11:42 AM".
- **A refresh never opens or closes a section**, and never un-hides one: the folding memory is a separate thing, kept per device.
- **One read at a time.** A read still out when the page is hidden is kept; hiding clears only the timer. While hidden it starts no
  further request (a month is read day by day) and what it brings is dropped; coming back waits for that read, then reads again
  from the start. Two reads never run beside each other.
- **Commands** (the section "What each kind of command cost") reads again with the page, quietly: its rows stay while the new read
  is out, one that fails keeps its rows and says "Not updated since…", and the midnight move of the days is the same refresh, not a
  new period (a period the reader chooses clears to "Reading").
- **The Measure switch** (Cost, Tokens, Turns, Active time) sits above the sections, never inside "Over time": it decides what
  every split shows too.
- **Query page.** "Keep it fresh" is a switch, off at the start. On, the answer on screen is asked again on the same rhythm,
  quietly, never over a run the reader started; a failed read keeps the answer and says since when.

## Events (usage.figures-changed)

The daemon says "something a usage page shows moved" with one empty event (`usage.figures-changed`, no ferret id, at most one per
2.5 s for the whole machine, and only while some usage page read in the last 90 s). **On the Insights overview it moves only the
"Running now" line**: the event reads `GET /v1/usage/cost` and nothing else. **The whole read stays on its 60 s timer and hears no
event**, never sooner (one whole read is about 32 requests and 583 KB, and `usage.insights-changed` also comes from passes that
wrote nothing). Events only ever make a page faster: where a ferret on the page runs, the timer keeps today's rhythm, feed or not.
The "Running now" line is read at once on an event, once more when that read found nothing new (3 s after it; for this line, with its 5 s gap, 5 s after it) (the daemon re-reads a
ferret's file at most every 2.5 s, so the first read can bring the old number: `confirmUnchanged`), and never more than once in 5 s
(`minGapMs`): at most about 12 reads a minute, about 36 KB each with 60 running ferrets, so about +0.43 MB a minute (HARD CEILING 0.5 MB, a test) on top of the whole
read (583 KB), only while the page is open and a ferret moves (measured: `live-events.test.ts`). A read counts as "nothing new" when the
answer is the same apart from `computedAt` (`app/features/live/same-answer.ts`).
The loop, its spacing and the rules a page cannot forget (hidden, failed, partial) are `app/features/live/paced-loop.ts`.

## What an open page costs over the relay

Looked up on 2026-12-23 4:13 PM PST (2026-12-24 00:13 UTC), not from memory:
[Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) says the Free plan has
100,000 Durable Object requests a day (reset 00:00 UTC), that a WebSocket message INCOMING to the object counts one request per 20
messages ("100 WebSocket incoming messages would be charged as 5 requests"), and that outgoing messages are free;
[Workers limits](https://developers.cloudflare.com/workers/platform/limits/) says 100,000 Worker requests a day (a WebSocket upgrade
is one).

A relayed read is one `req` record from the browser and the daemon's `res` in parts (4 KiB until the session has a delivery
measurement, up to about 48 KiB after, relay-protocol §7), all INCOMING to the object. Worst case, parts of 4 KiB:

| Page open 24 hours                | one running-line read | running line, 12 reads a minute | whole read, once a minute                             |
| --------------------------------- | --------------------- | ------------------------------- | ----------------------------------------------------- |
| 60 running ferrets (36 KB answer) | 1 + 9 = 10 messages   | 120 messages a minute           | 32 requests, 583 KB: 32 + 146 = 178 messages a minute |
| 5 running ferrets (about 3 KB)    | 1 + 1 = 2 messages    | 24 messages a minute            | the same                                              |

60 ferrets, worst case: (120 + 178) x 1,440 = 429,000 messages a day = about 21,500 billed requests, 21 % of the Free plan's 100,000, from ONE
page left open for 24 hours; the running line is 173,000 of those messages (about 8,600 requests). With 5 ferrets the running line adds
35,000 messages (1,700 requests). These are computed from the documents, not measured over a real relay, and they leave out the
event feed, the other usage pages and every other panel of the same device, which share the same object. So one page does not
reach the limit; five such pages at once (devices or tabs on a 60-ferret machine) would.

The page does not know its carrier: the plugin client (`PluginClient`) has `call`, `conditional`, `heldStore`, `keeps`, `subscribe`
and `feed`, and nothing about how the device reaches the daemon. A "read every 15 s over the relay" rule would need a new field on that
client; it is not built.

## Running now

Every read of the overview asks for the running ferrets too (`running=true`, see [insights-query.md](insights-query.md#running-ferrets)),
so they are IN the numbers: the running part of each bar of "Over time" is drawn striped, "Still running" stands in the legend and
in the readout of the bar (under Cost it tells apart a running ferret whose model has no price, "1 no price": its tokens are counted and it has no price now, from one not read yet, "1 not counted yet"), and nothing is told by colour alone (the lower-bound cap is dots, never stripes). The line on top is then
ONE sentence with one total: "6 ferrets running, 3 not counted yet. At least ~$6.80 so far." It never says a ferret is "in the numbers below": the boxes below are read about once a minute and the line every few seconds, so while ferrets work the two differ by a minute of spending; with nothing to say of gaps the line adds "The numbers below follow within a minute." when it fits (short on purpose: see "No jumping" below),
where "running", "not counted yet" (the ferrets read in part and the ones not read yet) and "just ended" are the daemon's `running`
counts of its first answer (they ignore the question, so one machine's counts are taken once, never added across the page's many
reads) and **"in the numbers" is counted from the rows on the page**: the running ferrets of the period shown that have a figure.
A running ferret that started before the period (14 days, 7 days) is in no bar, so the sentence says "1 started before this period,
so it is not in these numbers" instead of counting it. A busy day lists only its newest 100 rows, so a ferret that started early on a busy
day and still runs would be missing for another reason: the page therefore reads `{state="running"}` once more per machine and joins it
to the rows by id (one request beside the 30 to 60 of a poll). The reason "started before this period" is counted only from those joined
rows whose day really lies outside the period; whatever is left over (a ferret that ended between two requests, a list that was cut
off or failed) is said without a reason: "1 more is not in these numbers". A second line says how many just ended and are not in the index yet. A
machine whose Insights answered but whose cost route did not is not called silent: "its cost so far is not known". A machine that does not know the question (400 `unknown_parameter`, taken
once and remembered by `withRunningFallback`; **it is asked the old way until the page is reloaded or the time zone changes**) is asked the old way, and the sentence names it: its ferrets join when they end. With no
machine counting them, the old line stands: "Running now: 5 ferrets, ~$12.40 so far. They join the numbers below when they end."
The cost reads
`GET /v1/usage/cost` of each machine on the same rhythm (`app/features/analytics/running-now.ts`, `running-now-api.ts`). A ferret
counts as running while its state is not `stopped`. A figure that is not known is said, never shown as 0: a cut list says "at least",
a ferret with no cost yet says "cost not known yet", a machine that did not answer is named, and when none answered the line
says "not known". The Query page has "Include running ferrets", off at the start ("Ended ferrets only."); on, the question carries
`running=true`, and the line under it says the running ferrets are in the answer only when the answer has them: from a daemon that
cannot count them it says "This machine cannot count running ferrets yet: ended ferrets only." (several machines: each is named), and under an answer with a filter the not-counted line says its counts are over all running ferrets, not only those
the filter names. A running ferret's rows are made when the question is asked, so each read is a little larger. **Measured** (2026-12-23,
`tests/realworld/insights-running-poll-cost.test.ts`: one whole 30-day poll through the page's own `readMachineWindow` over the real
route, 61 requests with the running list (60 without), 60 running ferrets read into the cache and 3,000 ended rows all in the index, seven polls of each kind alternating,
test-3, Intel, with other work running beside it): **with `running=true` on every request the median poll took 652 ms, without 539 ms,
so running ferrets add about 113 ms per poll** (the worst poll with: 724 ms, without: 611 ms), the extra `{state="running"}` request
included — **about 113 ms of daemon and page work per minute** at the page's present 60 s rhythm. That is inside the 200 ms limit set for this change, so every request still makes its own
running rows; one read shared by all the requests of a poll is not needed. **What the test cannot say:** the longest single stall of the
daemon alone. The daemon and the page's reading run in one process there and never give the loop a turn, so the "longest hold" it prints is
the whole poll (652 ms), which is an upper bound for a poll that on a real machine crosses a network between its requests; and a machine
other than a loaded Intel test server, or a fleet other than 60 + 3,000 invented rows, may measure otherwise.

## The measurement

`packages/plugins/usage/tests/perf/app/insights-refresh-read.test.ts` builds 500 invented sessions spread over 30 days and reads
the whole window with the page's own reader (`readMachineWindow`) against the daemon's own query code (`queryAnalyticsRecords`, with
its real page of 100 rows), counting every JSON byte of every answer. The rule: over 300 KB for one whole read, or over 300 ms,
means 60 s instead of 30 s. The test asserts that the shipped rhythm agrees with the measurement.

Measured on a test server (the daemon's code in-process; a relay adds its own latency, which is not in the figures):

| Period  | Requests | All answers | Largest answer | Time (server) |
| ------- | -------: | ----------: | -------------: | ------------: |
| 7 days  |        8 |      176 KB |          82 KB |      34–40 ms |
| 14 days |       15 |      273 KB |          82 KB |      59–83 ms |
| 30 days |       32 |      583 KB |          82 KB |    118–127 ms |

The 30-day window is over the 300 KB line (a month of 500 sessions cannot come in one answer: the daemon returns at most 100
rows, so the page reads day by day), so the page reads every **60 s**. Time is under 300 ms everywhere on the server; on a phone over
a relay the 32 requests will take longer, which is a second reason for the longer rhythm.

What is a guess: the sessions are invented (every row carries a 60-character label and path, which is about what a real row
holds); a real machine's rows may be larger or smaller. The 300 KB and 300 ms lines are the brief's, not measured from users.

## Known limits

- With several machines, one that is down fails every refresh: the page keeps the old numbers of all of them and says since when,
  and does not replace the machines that did answer until all have. Today the Insights screen passes one machine only, so nobody
  meets this; replacing per machine is the fix when it does.
- "Sessions" over a section of Top sessions counts session trees (a lead with its sub-ferrets), not the sessions of the figure
  strip: the line says "with their sub-ferrets".
