# Where one ferret's time went

`GET /v1/ferrets/:ferretId/time?from=&to=` answers where ONE ferret's time and token cost went, as a timeline.
The wire contract is `packages/plugins/usage/contract/time.ts` (its comments are the spec). It is read from the
conversation file each time, so it works for old Claude Code and Codex ferrets too and **stores nothing**.

## What is measured

- **Every millisecond once.** `main` is one unbroken run from the ferret's first event to its last (to now only
  while the ferret is running, which Ferrets says). Each millisecond is in exactly one span, so `totals` always add up
  to `wallMs`. The rules, in order:
  1. a foreground call running (of several at once, the one that started first until it ends, then the next);
  2. else a model request in flight, from what started it (a message, a tool result) to the last record of its reply;
  3. else a gap between turns, named by what **ended** it: a background command's end is that command's kind, another
     ferret's message is `ferret`, a person's is `idle`; an open question or approval call is `you`;
  4. else `none`: nothing recorded.
- **Beside.** A command Claude Code left running in the background runs beside the ferret and is never added to a total
  again. Its end is the later "task finished" note, matched by an opaque handle; with no note it says `endKnown: false`.
  A Codex command that returns while still running goes BESIDE too: one row from its first call to the poll that ended
  it, and each poll takes the kind of the command it waits for, so a long build shows as a build, not as a string of polls.
- **Cost** is Context's own figure: the same fold, so both pages show the same number to the micro. Each request's price is
  split in four (cached, rebuilt, fresh, output) with the same rate rows; the rounding rest goes to the largest part, so
  they add up exactly. `rebuilt` is the cache write of a request that missed because the wait outlived the cache
  (Context's `ttl-gap`).
- **Kinds of command** (`test`, `typecheck`, `lint`, `build`, `install`, `git`, `ci`, `sleep`, `ferret`) are worked out by
  Conversation's reader from the **masked** command, looking at the real verb behind `cd`, `nice`, `env`, `direnv exec`,
  `timeout`, `bash -c` and in a chain (the longest wait wins: ci, ferret, test, build, typecheck, lint, sleep, install,
  git). Quoted text, heredocs and substitutions are data. Only the word leaves the reader. The reader also says `read`
  (a command that only prints a file) for [Context's command cost](command-cost.md); Time has no such kind, so it counts
  those as any other command.

## What is estimated or guessed

- **Who wrote a message** (`person`, `ferret`, `harness`): the harness's own record decides where it has one. A ferret's
  banner is otherwise recognised by its text, which is a **guess**: a person can type one, and the daemon also types a
  short message straight into an idle agent that the harness records as an ordinary prompt.
- **Clocks.** Records can arrive out of order or go back in time (measured on real files). A record's time is the later
  of its own and the latest before it, so time never runs backwards and no span is negative.
- **Long files.** A fold keeps at most 6,000 spans and folds the shortest neighbours of one kind past that; the totals
  stay exact. An answer folds what is narrower than 1/1500 of its window.
- **A window** (`from`, `to`) returns every span, background command and turn that touches it, uncut: the chart clips. Only the
  totals are cut to the window and add up to it (exact unless the fold had to merge spans of different kinds).
- **Calls nobody answered.** A call still open when a person writes, or a turn starts or ends (an interrupt, a crash, a
  resume), ends at the last event before that, its end not known; a Codex command still running then moves beside.
- **A read the limit stopped** ends at the last event it read; time it did not read is counted as no kind, and the answer says so.
- **Turns.** Only the newest 300 turns are kept; when some were cut the answer is `partial` and says so (the totals count all).
- **What was cut.** `cut` lists it when the answer is `partial`: `time` (the end of the timeline was not read), `cost` (Context's read stopped
  or doubts its accounting) and `turns` (the turn list only). It is empty when the answer is `read`.

## The exact sum (`breakdown`)

A folded span lost its tool and command, so the spans on the wire cannot be added up by what the ferret did. The fold therefore keeps
**one exact sum**, written where a stretch is written down (before any folding): the time and the number of stretches per
(kind, waiting, command word, tool, masked target). It is in the Time answer and in every Pack lane as `breakdown`, largest first, **only when asked**: `?breakdown=1` on `GET /v1/ferrets/:ferretId/time` and on `/time/pack`. It is the biggest part of an answer, so the page asks only while a section that draws it (Added up, the Sankey) is open, and an answer without the query has no `breakdown` at all.

- **It adds up.** Its cells add up to the whole timeline (`wallMs`; a lane's length in Pack), exactly, and to `totals` whenever the window
  is the whole timeline. It always covers the whole timeline, whatever the window: a narrower window cannot be summed from folded spans.
- **Bounded.** At most 200 cells over all kinds name a tool or a target (a file NAME a ferret touched, never a path); the rest are poured into ONE `other` cell per
  (kind, waiting), exact in time and count and marked `other`. A request or a gap has no name and is never poured (at most one cell per
  kind and waiting). The fold holds up to 400 named cells between prunes, so a name that is only starting to grow is not lost the moment it appears
  (the cell just written is never poured). **A named cell is "at least this much"** once an `other` cell of its kind exists: what was poured never
  comes back, so a name poured early and used again shows only its time since. The SUM stays exact; only the split between a name and `other` is
  approximate. A name can also go into `other` between two reads (another name overtook the 200th place, the 32nd in a pack), and come back: a page
  keeps a name it has open on screen when that happens.
- **Count** is the number of stretches written: a call that went on across a seam counts once.
- **In a pack** each lane carries at most 32 named cells (the rest in the same one `other` cell per kind and waiting, still adding up), so a
  lane is about 6 KB (50 cells, long names, measured) and a pack of 40 about 240 KB at the very most (285 KB by construction).
- **Size.** A fold's cells measured at about 583 bytes each on the heap with the longest names, counted at 600 in the fold cache's own estimate (245 KB at 407 cells), counted in the fold cache's own estimate; on
  the wire one ferret's own Time answer is about 31 KB at the very most (long names, 218 cells; typical rows are 100 to 150 bytes).
- Only fixed words, numbers and the masked names Time already sends. No command line, no path.

## The flame chart and the Sankey

Both are drawn by the app from what this document already sends; neither adds a route. Only fixed words, numbers and the masked names Time
already sends reach the screen: no command line, no path, no message text.

- **Flame chart** (Timeline section, Duration). **Added up is the first view** and a device remembers its choice (`time-preferences.ts`);
  **In order** is one tap away: it is turn, then kind of work, then command or tool, from the spans on the
  wire. Added up: kind, then command word or tool, then name, from `breakdown`, equal stacks merged, widest first; a Pack adds the ferret on top.
  Added up covers the whole time, not the part zoomed to, and the page says so. A command left running beside the ferret is a list ("not in the
  totals"), not a bar on the axis.
- **Levels** are named once above the chart ("Top to bottom: Turn, Kind of work, Command"; "Left to right" on a phone). A turn is no kind of work, so it is
  a light outline with its number ("28", never half a word); a folded piece takes the colour of its longest kind and a dashed edge. A name is
  drawn once: no file name as a program under Edit or Read (the bar stops at the tool), and nothing is repeated under a parent that says it
  already (`sleep` under Sleep, "Waiting for CI" under Waiting for CI).
- **Filters** are one set for the page (the kinds in `left-out.ts`, plus command words): "Where it went", the headline and the flame chart read it.
  They sit behind one button ("Filter, 2 left out"), closed at first, with one tap to "Show everything". Idle and "nothing recorded" start left
  out, and Longest waits leaves them out too, with one line that says how many waits it did not list. In order, a left-out stretch is CUT OUT of the
  axis, so the time kept gets the whole width; a cut wide enough to matter (at least 1% of the time kept, the largest twelve) leaves a thin mark, the
  marks are listed in words under the chart, and one line says every cut, marked or not ("Left out: 43 h in 312 stretches (12 marked on the chart,
  the other 300 too short to mark)").
- **At least.** A name is exact only when its kind has no `other` cell. Where it has one (`atLeast` on the frame), its bar, its table row and its filter
  figure say "at least", and a command left out says "Short or unnamed stretches may still hold some of it." A kind frame is a sum of everything in it and
  is never "at least".
- **Thin neighbours** (under 3 px, 12 px on a phone) are folded into one frame with a count, never dropped; a search that matches inside one lights
  it. A tap or Enter zooms; **the zoom is held as what was tapped** (a frame's id, or ALL the ids of a group, "N short bars"), with its way
  back made of the frames above it, so a child as wide as its parent is no step back and Escape goes to the nearest step that shows more. In order the
  zoom is also the Time window (the finer read keeps working); its ids are made of a span's true start and its way back from the whole read, so a
  bar tapped in the whole picture is the same bar in the finer one, and a frame the window cut is told "in view", not "total". A group is the bars
  tapped while they all still sit together; when a live read puts another bar between them, or one has gone, the zoom is its parent's, never a blank
  and never bars nobody tapped. A zoom whose frame has gone (its kind ticked off, its name poured into `other`) is no zoom: all of it is shown and
  said. **"All" is always there while the view is a part of the whole** (also on an empty chart, which says "Everything in this part is left out."),
  and Escape always goes one step back. A call's id is made of its turn and its own start, not of its run, so a call in the middle of a run keeps
  its bar and its "in view / total" across a zoom. The arrow keys walk the bars that are drawn
  (a group is one stop). A jump from Calls or Longest waits shows In order for that visit only (the remembered choice is not changed), lights the bar and takes
  the focus once (the page keeps that, so a chart drawn again never takes it); a wait whose command is ticked off says "This one is left out by the
  filter." and goes nowhere.
- **Colours and words.** Neighbours along a level alternate shade; a small key names the colours present; a kind of work that does not fit its bar
  says its short word ("CI", "Sleep", "You"); something under half a second is "under 1 s", never "0 s". Failures are counted in In order only.
- **Sankey** (its own section, closed to start): [ferrets,] kind of work, type of command, program or tool. Widths are time, from
  `breakdown`. Over one ferret there is no ferret column. A flow with no type to say (CI, git, Edit) passes an invisible place in the type column
  and is one unbroken band. At most 8 nodes a column, the rest one "N more" node: a tap picks it, its sentence names what is in it, and its button "Show them in the list" opens the list with them visible (the list is per ferret). Over a Pack the widths add up to
  the time of ferrets side by side, longer than the clock, and the line over the picture says so, with what is left out. The biggest band is at
  least 150 px thick on a desktop (the picture grows up to 640 px before a band shrinks) and labels, not nodes, move apart. Where a kind has an
  "Other names" cell, the types and programs named beside it are "at least" (the same rule as the flame chart); the kind and the ferret stay exact.
  Tap or focus a node or a flow and only the picked share stays lit. On a phone the LIST comes first (an indented tree, one bar a row) and the
  diagram, top to bottom, is one tap away, with the kinds' short words over their bars and one line that says the levels. The layout is our own
  (four fixed columns need none of a general graph layout), so there is no new dependency.
- **Asking.** `breakdown` is requested only while Added up is chosen or a Sankey section is open (`useFoldDrawn`), never while the page is hidden.
  The chart keeps its measured box even when it is empty, so a chart drawn later fills it.

## Gaps, said out loud

- Other harnesses than Claude Code and Codex give no conversation file: no timeline.
- A **permission wait** happens inside a call and sits in the call's time (the harness does not record it).
- A background command's end that Claude queues while busy (an attachment record) is read for the timeline only: it closes the
  command beside and counts once, at the first report; the chat never shows it and Context's numbers ignore it. The bar ends at the time the report itself
  carries, never at the later record it was written beside (a 3 s command is 3 s, not the 596 s of the record after it).
- A background command whose end report did not reach the transcript, or a poll of one Claude's `TaskOutput` answers, is
  `endKnown: false`; a subagent's end report is not matched to anything.
- Before a file moved (a conversation replaced), only the current file is read.
- A fork's carried conversation is left out, as Context leaves it out; the timeline starts at the ferret's own first event.

## Limits and who may read

The same row as Context's (operator, any, `fleet.use`, no-store) and the same reach: a ferret reads itself and its
helpers, never its lead or a sibling. Two answers at once on the daemon at most (`429 time_busy`, a sentence says so),
one read per ferret, 256 MB and 20 seconds per answer, then it answers with what it has (`status: partial`) and reads on at
the next request. The fold has its own cache of at most 64 ferrets and 64 MB (a fold nobody asked for in 15 minutes is dropped when the next is stored), held in memory only; Context's cache (128 MB) is
never given spans.

## The pack

`GET /v1/ferrets/:ferretId/time/pack` answers the same for a lead and everything under it
(`packages/plugins/usage/contract/time-pack.ts`): one lane per ferret on one clock, a lane placed by its own first event against
the pack's earliest, in tree order (a helper right under the ferret that started it, oldest first). It is the same row and
reach as Time: every ferret of the answer passes the caller's `mayTouch`, so a ferret never sees its lead, a sibling or a count
of them.

- **Each lane is that ferret's Time fold**: Pack takes it from Time's own reader, so both answers join one read in flight, share
  the fold cache and the one gate (`time_busy`: Time and Pack together, two answers at once). A lane's `totals` are exact and add up
  to its length; its `spans` are the fold drawn in `min(300, 3000 / lanes)` pieces at most. Folding goes strictly first (waiting is
  never joined with working); what is still over its share is folded as Time folds (the longest kind wins). It never loses a
  failure: a folded span holds a number of `failures`.
- **Up to 40 lanes.** More: the root, then the ones still running, then the longest alive (created to finished, or last known),
  and always the parents of a kept one. `lanesTotal` counts every ferret the caller may read; `cut` says `lanes`.
- **One limit for the whole answer**, Context's: 256 MB and 20 s, three ferrets at once, the root read first. A lane the limit
  did not reach is `unread`, one that was read only to a point is `partial` (`cut: time`); the next request reads on, and the page
  polls by itself. Measured on a real pack of 88 ferrets: up to 256 MB counted, about 410 MB read from the disk. The disk
  reads are not capped by this limit.
- **A pack of ferrets that are running costs nothing to poll once read.** Their folds sit in Time's own cache (64 ferrets, 64 MB,
  a fold nobody asked for in 15 minutes is dropped): with fewer than the pack, every poll would read every transcript from byte 0.
- **Finished lanes are kept.** A ferret that is stopped and was read to its end keeps its folded lane in a small memory cache
  (400 lanes, 8 MB), keyed by what changes when it runs again (created, state moved, finished, the content of the price catalog).
  It is used only while a probe (no bytes folded) finds its file ending where it did, and it is dropped when Context throws its
  fold away; a ferret that was resumed, whose file grew or moved, is read again. A lane whose price was cut by a limit is not kept.
- **A cost** is Context's own figure per ferret: `null` with a sentence when it cannot be known (never drawn as 0), a number
  with a sentence when it is a floor.
- **Handoffs** are only what Ferrets knows: a helper was started by its parent at its creation, and reported back when it said
  `signal done` (`finishedAt`). No message text, and no guess at what was in a message.

## Calls

`GET /v1/ferrets/:ferretId/time/calls` (contract `usage/contract/time-calls.ts`): which single calls and which tools of one
ferret were slow or heavy. The row, the reach (a ferret reads its own lineage only) and the read limits are Time's. **The
caller's reach is checked before the call meter is asked**: the meter's port does not check who asks.

- **A call is a run**, by the ONE rule Command cost and Time both call (`daemon/lib/run-rule.ts`; `command-agree.test.ts` runs the same
  stories through both folds and wants the same runs, failures and times, so they cannot drift apart without a test going red): a command left running is
  ONE run however many handles it holds, from its call to the first report that it ended (its whole run, never only the call that
  started it); asking it for more output is no run; a call that only asks a person is none. A run whose end nobody recorded is
  counted (`endUnknown`) and never timed. A tool's group word is Command cost's.
- **Work only.** A run that only waited (a sleep, watching CI, waiting for a ferret: Time's own waiting kinds) is in no list and no
  table of Calls; those waits are under "This ferret". They are only counted (`waited`), so a ferret that did nothing else reads "Only waiting so far."
- **One pass, bounded, in Time's own fold.** It keeps the 50 slowest runs, the 1,000 longest SHELL runs, and per tool (at most 120)
  a time histogram. The keys are names a transcript chose (a tool called `constructor` is a tool), so the fold uses maps. About 117 bytes a kept record: ~170 KB a ferret at the most; counted in the fold cache's own estimate.
- **The command tree** (`tree` in the answer, the "Command tree" section of Calls): what ran INSIDE the kept shell runs, by kind of work and by program (the
  call meter's closed words, docs/call-meter.md "The command tree"). A kind carries its totals; each stack carries the processor time and memory of the program
  ITSELF, and "itself" (the time with nothing running under it). A program's time with nothing under it is never more than the run's own time (`alone`, built in `daemon/lib/time/calls-tree.ts`), so
  three `tsc` side by side in a 5-minute run say at most 5 minutes (a limit, not exact: three side by side for only the last 2 minutes still say 5); two different programs side by side each keep their minutes. Runs with no tree, no known end or left out
  are counted (`unmeasured`, `noEnd`, `leftOut`), never added to a number. Work done outside the ferret (nix, docker, ssh, aws) is not measured, and the page says so.
- **The command tree over a pack** (`GET /v1/ferrets/:ferretId/time/pack/calls`, contract `usage/contract/time-pack-calls.ts`, the "Command tree" section of the pack page, closed
  and unread until opened): the same tree added up over a lead and everything under it, with the pack's own reach and limits (40 ferrets, one budget, the lead first).
  It is ONE exact sum: each ferret is folded into a sum that is never cut (`foldTree`), the sums are merged (`mergeTrees`, a new sum, in any order) and only then is it cut to
  40 stacks a kind (`finishTree`): a tree that was already cut is never merged. A finished ferret's sum is kept in memory (16 MB, least used out) when it was read to its end,
  it stopped over a minute ago and the meter ANSWERED (with rows, or with none for it: then only the meter is asked again on the next read, and a ferret the meter now has rows
  for is read again); a meter that failed is not an answer and keeps nothing. A daemon with no meter answers at once with the reason and reads no transcript. What the pack's
  limits left out is counted (`ferrets`: read, partial, unread, unreadable, no readings) and said over the tree, never guessed. By program, a program's time alone comes from
  `alone`, which is never cut, so a program whose stack was folded into "other" still has its row with its time (its processor, memory and runs are dashes). No new stored data.
- **Typical (median) time** comes from fixed buckets, each 1.2 times as wide as the one below, answered by the bucket's middle: the
  error is under 10% (9.1% at most), and never above the slowest.
- **CPU and memory** come from the call meter (`docs/call-meter.md`), joined by (ferret, transcript file, byte offset), and mean
  **at least**. They exist only for shell commands, so the heaviest list and a tool's numbers read the 1,000 longest shell runs: the
  top 25 by CPU and the top 25 by memory (not taken from the slowest, so a short heavy build is not lost behind long sleeps); a
  tool's CPU is added up and its peak is the largest over those runs; `runsLeftOut` says how many of its timed runs were not among
  them. A call with no reading says why (`why`); a missing number is `null`, never 0. On a daemon without the meter (macOS) or
  while it fails, `meter.state` is `off` with the sentence and every reading is null; the same when the meter has no readings for a
  ferret that ran shell commands (a worker that is down answers like one with nothing yet). Codex's commands are measured too, its
  `exec` included; `docs/call-meter.md` owns that fact and what the meter follows.
- **Never carried**: a command line, an argument, a path, tokens or dollars (Context's tool table has those). A call is its tool's
  name as Time's spans already carry it, a group word, offsets, a failed flag and the meter's numbers.
- **Gaps**: runs still open are not listed; a fold cut by a limit says `partial`; a call that began before the meter followed the
  ferret has no row; the meter's rows are written every 10 s, so a call that just ended has no number yet.

## From ask to merge (a task's page)

Where the machine runs the `dora` plugin this section is not drawn: DORA's own (`docs/dora.md`) answers the same and more.

A closed section on a task's page (`packages/plugins/rounds/app/features/ask-to-merged/`) answers where the time of ONE task went,
from the day the task was made to the merge of its pull request. **It measures nothing and adds no route**: it reads the task, its
history (at most 10 pages of 50), the assigned ferrets, the newest pull request's CI runs, the review rounds and the questions
about the task, once when it is opened. Each read keeps its own access check; a lane it may not read says "not available to you",
what nobody recorded says "not known" or "none recorded". The lane of a moment is replayed from the events that carry one
(`workLaneOf` is the only rule); the times add up to the task's age.

- **Gap: token cost.** The section shows no cost. The only spend read is Usage's, and Loops reading Usage would close a circle
  (usage → conversation → claude-code → warden → board → loops). It waits until that is cut, after 5.0.
- **Gap: a note-only move.** A task the scheduler parked, stalled or lifted with only a note can show its earlier stage; the Board does not record those as moves yet. The same for a task ended by its deadline.
- **Gap: CI** is the last version of the newest pull request only; earlier runs are not kept.
- **Gap: proving** is not recorded, so the lane is left out. A ferret that held the task is drawn only for the time it held it; the
  task's owner is drawn only if it was assigned; helpers are in each ferret's Pack.
- **Gap: the start** is when the task was made; the ask itself has no time.

## Sections that fold, kinds that are left out

Time, its Calls and Pack views, Context and the Insights overview share one fold part (`packages/app/src/ui/fold.tsx`). The
contract for each page:

- **Every section starts closed** with its title and ONE short line that answers it; the sentence over the page stays. A closed
  section is not drawn and reads nothing for itself alone (a closed Timeline asks for no finer window).
- **Open or closed is remembered per device, per section**, not per ferret. A refresh never opens or closes one. One "Open all /
  Close all" button per page. Tapping a call or a longest wait opens the Timeline first, even when it was hidden. (Context's
  insights open their evidence in place; they do not jump to a turn, so no section opens for them.) A second tab hears a change at
  once, even from a page it is not looking at.
- **A "Show or hide" menu** per page ticks each section ("Show or hide, 2 hidden"), remembered the same way. A page with everything
  hidden says so and offers "Show all"; the keyboard then lands on the Show or hide button.
- **Leave kinds of time out.** "Where it went" is ONE list with a tick in each row. Idle ("until you wrote") and "Nothing recorded"
  are left out at the start, because a ferret that sat idle overnight is 93% idle and every other share would be a sliver. A kind
  left out sits at the end of the same list, dimmed, with its time and no share; ticking it moves the row and the keyboard stays on
  the tick. In Cool the ring has the same ticks under it. Shares, the sentence over the page and the timeline use the SAME set
  (`app/features/time/left-out.ts`, `leftOut: ReadonlySet<TimeKind>`; the flame chart will read it too). A line says what was not
  counted ("Not counted: idle 43 h 13 min, nothing recorded 1 h 10 min.") with "Count them" to put them back. The timeline dims a
  left-out kind and does not rebuild; its closed line says "2 h 5 min counted, 14 stretches" (the stretches the daemon folded are
  counted, not only the pieces drawn). A kind left out is never told as 0: the sentence over the page names only the build kinds that
  are counted, and says nothing of the model when the model is left out. Choosing a row dims the other bars only while its row can be
  seen and undone: leaving the kind out or hiding the list clears it.
- **Colours and form.** No kind of time uses `--accent`. Idle is `--fg-soft` and "Nothing recorded" is `--border-strong`, and both
  are drawn HOLLOW (an outline, never filled; idle solid, nothing recorded dashed) in every theme, so the difference is a form and not only a colour.
  `tests/unit/app/time-kind-colours.test.ts` resolves every kind in every palette and both schemes (the colours of the palette; one
  style is read, because a style changes shapes and type, not the colours of the palette) and fails when two kinds are closer than
  0.04 in OKLab distance, or when a hollow kind is closer than 0.08 to a kind of work (the two hollow kinds, idle and "Nothing recorded",
  may be as close as 0.02 because one outline is solid and the other dashed). Measured over every palette and mode: the nearest hollow-against-work
  pair is 0.082, the nearest pair of work colours is 0.059 and the two hollow kinds are at least 0.028 apart.
- **A failed command** is told at the end of the plain closed line ("…, 1 failed"): it is a normal part of a ferret's day, so it
  does not shout. `summaryTone: 'problem'` of the fold part (the closed line in the problem colour, with a mark) is kept for real
  problems.
- **Screen readers.** No page is a live region: a refresh would read it aloud every minute. Only the state sentences (reading, no
  machine answered, the query is running, a failure) speak.

The refresh and "Running now" of the Insights overview are in [insights-refresh.md](insights-refresh.md).
