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
