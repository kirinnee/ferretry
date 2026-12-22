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
  A Codex command that returns while still running and is polled later is ONE call from its first call to the poll that
  ended it.
- **Cost** is Context's own figure: the same fold, so both pages show the same number to the micro. Each request's price is
  split in four (cached, rebuilt, fresh, output) with the same rate rows; the rounding rest goes to the largest part, so
  they add up exactly. `rebuilt` is the cache write of a request that missed because the wait outlived the cache
  (Context's `ttl-gap`).
- **Kinds of command** (`test`, `typecheck`, `lint`, `build`, `install`, `git`, `ci`, `sleep`, `ferret`) are worked out by
  Conversation's reader from the **masked** command, looking at the real verb behind `cd`, `nice`, `env`, `direnv exec`,
  `timeout`, `bash -c` and in a chain (the longest wait wins: ci, ferret, test, build, typecheck, lint, install, git,
  sleep). Quoted text, heredocs and substitutions are data. Only the word leaves the reader. The reader also says `read`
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
  command beside and counts once, at the first report; the chat never shows it and Context's numbers ignore it.
- A background command whose end report did not reach the transcript, or a poll of one Claude's `TaskOutput` answers, is
  `endKnown: false`; a subagent's end report is not matched to anything.
- Before a file moved (a conversation replaced), only the current file is read.
- A fork's carried conversation is left out, as Context leaves it out; the timeline starts at the ferret's own first event.

## Limits and who may read

The same row as Context's (operator, any, `fleet.use`, no-store) and the same reach: a ferret reads itself and its
helpers, never its lead or a sibling. Two answers at once on the daemon at most (`429 time_busy`, a sentence says so),
one read per ferret, 256 MB and 20 seconds per answer, then it answers with what it has (`status: partial`) and reads on at
the next request. The fold has its own cache of at most 16 ferrets and 32 MB, held in memory only; Context's cache is
never given spans.
