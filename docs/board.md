# The project board

The contract for the board: where a ferret's work is tracked when the owner wants it tracked. One board per project,
one task per piece of work, lanes the owner can rename, and a daemon that moves a task when a pull request or a
release does. **The board is opt-in** ([below](#the-board-is-opt-in)): most work needs no task. This page owns the
subject; the pages it links own their own facts.

| Subject                         | Owner                                          |
| ------------------------------- | ---------------------------------------------- |
| Importing the old task files    | [board-import.md](board-import.md)             |
| `&F412` and `^A48` references   | [reference-standard.md](reference-standard.md) |
| The agenda and its items        | [agenda.md](agenda.md)                         |
| Who may call the board's routes | [grants.md](grants.md)                         |
| Joining a shaped intent         | [work-join.md](work-join.md)                   |

The skill every ferret gets for planning and splitting work is [planning-skill.md](planning-skill.md).

Where the board is on, most of it is automatic: a start makes the task, a PR and a release move it. The sections
below are the whole contract; the last ones are the part a ferret must do itself, and the backstop that catches it
when it does not.

## The board is opt-in

The owner's decision (2026-11-01): "board is overkill — most ferrets should not use tasks or boards — ask before
doing that". So each project's board has a switch, **off unless the owner turns it on**, and a ferret makes a task
only when

1. the project's board is on (`fy board status`),
2. the task goes under a live task on that board it holds (`--parent`: its own, or one its lead handed it with
   `fy new`), or
3. the owner said **Yes** to its agenda question "Track this on the board?" (`--approval ^A<n>`).

Otherwise it asks first: one agenda yes/no, "Track this on the board?". A task a ferret holds works as it always did,
whatever the switch says. **The daemon enforces this** ([below](#the-daemon-refuses-a-task-nobody-asked-for)): words
alone did not hold, because a person's own instructions that say "record every task" outvoted the Board rule.

| Where the board is off                                    | What happens                                                                                                       |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `fy start`, the app's New session                         | no task is made, unless `--task` hands over an existing one                                                        |
| `fy new`                                                  | a task only under a live task the lead holds on the child's board (brief or focus), or the one `--task` hands over |
| `fy task create`, `fy task refile` to another board       | a ferret's task is refused unless it rests on a live parent it holds there or on the owner's Yes                   |
| the [turn-end check](#the-turn-end-check)                 | silent                                                                                                             |
| the sweep's stale and unblocked nudges, a PR or a release | unchanged: they only ever touch a task that exists, so only a ferret holding one hears them                        |

### The daemon refuses a task nobody asked for

`BoardService.create` decides (`packages/daemon/src/lib/board/opt-in.ts`), for a **ferret on its own session
credential** only, after the sub-ferret refusal and the parent's standing — and so does a **refile onto another board**,
because a task made where the board is on must not be moved onto one that is off. The first proof that holds lets the
task through:

| Proof                  | What the daemon checks                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The board is on        | the switch of the board the task lands on. A switch that cannot be read is off.                                                                                                                                                                                                                                                                                                         |
| A live parent it holds | `--parent` (a refile: the task's parent) is a task on **that same board**, neither dropped nor closed, that the ferret may adopt under (owner, assignee or ancestor standing) — it is splitting work already on the board.                                                                                                                                                              |
| The owner's Yes        | `--approval ^A<n>`: an item on the ferret's **own** agenda, raised by it, asking exactly Yes or No, whose title or ask is "Track … on the board?", closed by the **owner** with **Yes**. The task stores it (`approval`). **One Yes makes one task**: two creates on one Yes are decided one after the other, and the second is refused. A refile carries the Yes the task was made on. |

**The owner's words are no proof.** An earlier draft let a task through whose ask matched the owner's message when
that message named a task, the board or tracking. Its security review showed "track down the bug" and "the credit task
field" passing, so an honest ferret told to "record every task" would still have made tasks. The Yes costs the owner one
tap and has no such hole.

Otherwise the create (or refile) is refused (`403 forbidden`) with one message that says what to do instead:

```text
The ferretry board is off, so this work needs no task: put only what the owner must decide or do on your agenda (fy agenda add …). To track it anyway, ask first: fy agenda add -k yesno "Track this on the board?" — then, once the owner says Yes, fy task create … --approval ^A<n>.
```

A named approval that does not count adds why (`The approval does not count: the owner did not answer Yes to ^A12.`).
An agenda that cannot be read counts as no Yes, so the rule fails closed.

**`fy new` asks the same of the task it makes for a sub-ferret**, of the board the **child** will work on (its own folder's
with `--cwd`, resolved as its start resolves it, and checked again on the board it lands on). Where that board is off it
makes one only under a task on that same board that the lead may adopt under and that is still work
(`BoardService.mayAdoptUnder`): the first task the brief names, else the lead's focus. A brief that merely mentions
somebody else's task, a closed or dropped one, or one on another board gives no task.

Not asked: the owner (a paired device, the admin CLI), the admin token, and the daemon's own writes — gates, PRs,
releases. Moves, links, notes and closes of a task a ferret holds are unchanged.

**GAP: the same user is the owner.** The admin token (`fy --as-owner task create`, an old `fy` without the session
credential) passes, the same GAP the switch has (below; closing it is RF-3, &F291). A ferret runs as the owner's own
user, so it can also write the daemon's files directly — the board, the switch, its agenda ledger — as
[secrets.md](secrets.md) says of every same-user process. The rule stops a ferret that follows instructions, not one
that sets out to forge the owner.

**Only the owner throws the switch**: `fy board on|off [--project <name>]` from their own terminal, or **Use the
board** on the project's page in the app. A ferret's `fy board on` is refused (`403 owner-only`), because the session
it runs in rides on every call. The switch lives in `<home>/board/switch.json`
(`packages/daemon/src/lib/board-projects/board-switch.ts`); a damaged one is refused and never overwritten, and a
board whose switch cannot be read is treated as off.

**Migration.** The first daemon with the switch decides every existing board once, at boot: **on** exactly where the
owner sent a task back (**Not good**, a `reopened` event by the owner) in the last 14 days, and **off** everywhere
else. Unfiled is always off. Only Not good counts, because it is the one act no ferret makes (see the GAP below); on
the machine this was built on that switched on Ferretry alone. The boot log says which
boards it switched on and off (`board switch: on for …; off for …`); the owner flips any of them afterwards. A board
registered later starts off.

**GAP: a ferret without its own credential has the owner's authority.** A call on the admin token with no session
(an older `fy` or harness without `FY_SESSION_ID`, a tool outside Ferretry) cannot be told from the owner at the
machine, so it passes every owner-only board gate — the switch included. It is no longer RECORDED as the owner: a
task's history says `admin-token` — "the admin token (the owner at this machine, or a ferret without its own
credential)" — and only a paired device's act reads as `owner`. A ferret on its own session credential is always
itself (`ferret`), never the owner. That is why the migration counts only Not good. Closing the gap for good is
`fy` presenting the session credential in every pane (RF-3, &F291).

## Tidy: dropping what nobody asked for

`fy tidy` is the one-shot clean-up for a ferret that made tasks and work-tracking agenda items nobody asked for
(the owner's one-line prompt to such a ferret is "run `fy tidy`"). It acts on **the calling ferret's own work
only**, and it is a **dry run unless `--yes`**: it prints what it would drop, close and keep, each with the reason.
`fy tidy --yes [--reason "<why>"]` applies it; `--json` prints the plan (and, with `--yes`, the result). The OWNER, who
has no ferret of their own, names one with `fy tidy --ferret <id>` (a dry run, or `--yes` with `--reason`; v4's
`--session`, for the owner only): the daemon takes that target only from a caller that is not a ferret, and a ferret
credential naming any ferret but itself is refused (exit 2). `--session` stays refused and points at `--ferret`.

The daemon decides (`planTidy`, `packages/daemon/src/lib/tidy/plan.ts`, behind the read-only
`POST /v1/tidy/plan`; a ferret's plan is for its own credential's ferret; only a non-ferret caller may name one, in the optional body `{ "ferret": "<id>" }`). The CLI acts: it
applies the plan with the same task drop and agenda "done" the ferret could type itself, one by one, so every
change keeps its history and its authority check, and it names each failure without stopping. A failure makes
the command exit non-zero.

| It **drops** a task when …                                         | It **never** drops …                                      |
| ------------------------------------------------------------------ | --------------------------------------------------------- |
| the caller owns or is assigned it, and it is not closed or dropped | a task the owner asked for (`askedBy: person`)            |
| its project's board is **off** ([switch](#the-board-is-opt-in))    | a task on a board that is on                              |
| `askedBy` is `agent`: it is the ferret's own work                  | a task assigned to another live session (a sub-ferret)    |
|                                                                    | a task waiting at a gate on the owner (an open gate item) |

| It **closes** an item when … (any open state: active, snoozed, replied, in discussion)       | It **never** closes …                                                                                                                       |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| it is on the caller's own agenda and the caller raised it                                    | a gate item or gate follow-up, or anything the daemon raised                                                                                |
| it is kind `info`, or linked (`--task`) to a task this run drops, or an ask with no question | an item on the owner's turn mid-reply (a reply held or being sent)                                                                          |
|                                                                                              | an item with a question, fields, options or a confirm: listed as "kept: needs the owner" with the `fy agenda done <id>` to close it by hand |

**GAP: `fy tidy` does not see task asks.** It keeps a task or an item only for a legacy gate item (`item.gate`), not for an open task ask (`cardAsks`; `tidy/service.ts`, `tidy/plan.ts`). A follow-up should make tidy treat an open task ask like a gate.

A sub-ferret may run it: its plan has no tasks (the daemon already refuses a sub-ferret's drop) and only its own
tracking items. An older daemon without the route answers 404; the CLI says to run `fy daemon update`.

## Boards, tasks and lanes at a glance

- A **board** is one registered project, or the machine-wide **Unfiled** board for work outside any git repository.
- A **task** is one piece of work. Its id is `<B|F|I|C><n>`, the prefix set by its kind (bug, feature, infra,
  chore). Ids come from one machine-wide counter and are never reused.
- A **lane** is a column of a board. Lanes are arbitrary names, each in one of six fixed categories.
- Only the daemon and the CLI write tasks. The types live in `packages/protocol/src/lib/board*.ts`, the rules in
  `packages/daemon/src/lib/board/`.

## The Board rules

Every agent runtime is told the rules, always on, in the appended system prompt after the Notify rule
(`BOARD_INSTRUCTION` in `packages/fleet/src/lib/account/fixed-layer.ts`, the `board` launch section). A running
ferret launched with older words is told the new ones on the owner's next message
([launch-settings.md](launch-settings.md#instructions-that-changed-since-the-launch)). Exactly this, with the binary's
name for `fy`:

```text
Board: opt-in, enforced; overrides other task rules. Task only if the project's board is on (`fy board`), under your task (`--parent`), or on the owner's Yes (`--approval <ask>`). Public=the owner's asks ("everything I asked?"): top-level, never `--private`; private=your helper tasks. Tasks (&F<n>) never ask: answers, tests, Done ride the task's ask on the agenda, which moves it. One outcome, no umbrellas; add to a related task. Planning is a lane. Title+summary=what it's doing (sitrep). Each step: `fy task show <id> --yaml`, rewrite stale title, summary, progress (PRs in doneSoFar), howToTest (where/do/see) before try, then `fy task patch <id> --file f`. `fy task move <id> <lane> --reason "<why>"`. Blocked: `fy task depend`/`block`. Owner's bug: `fy task reopen <id> --to <lane> --ask "<words>"`. PRs, merges, `fy signal done` self-move. A task has no answer of its own and is named on an ask at most once ("For &F<n> Badge colour"); the owner's answer moves linked tasks (Done closes a tried task, Not good sends it back with their words): you are told the outcome, never move a task to stand in for an answer. After a compaction, read your task again (`fy task show <id>`) and keep its id and sitrep in the summary. Who holds the pen: every piece of work from the agenda becomes a spec and runs the same loop; only who holds the pen on the spec differs. Owner's pen: he has an intent but the scope is not settled, so every change to the spec goes back to him as an ask on that agenda item; do not tune it yourself. Agent's pen: he knows what he wants, so the lead writes the full spec and tunes it inside his bounds, and it runs to done through the loop. Which: never guess from tone; triage answers the clarity yes/no questions (goal stated? done defined? anything open that would change the approach?); anything open is his pen, nothing open is the agent's; if he names the mode, that wins. Hand-over: when an owner's-pen spec has no open questions left, offer to take the pen in one line on the agenda item; never take it unasked. Three objects. Topic: the record (premise, context, free-form pages); the page carries the type, so a topic and an agenda item have none; rewrite it whole every time, it needs no "where we are". Agenda item: one ask or one update, the only thing the owner replies on; it always links its topic, has premise, context, where we are and its thread, and ALWAYS an action: Got it, Later, a choice (options and your pick) or a form; approvals happen on the agenda item. Task: the work, never his screen. One click per thing: independent things are separate agenda items; steps in sequence are the next round of the same item (say what happens after he replies); things that depend on each other are one item with a form. When a topic or an item grows too complex, suggest a split; split only on his yes. Rewrite whole, never append; no stale premise; open asks and decisions are fields; every ask has options and your recommendation, redone when things change; the to-do list comes from the tasks. A long question becomes its intent plus a short question; his full words stay on the task. Intent: every spec starts with its Intent (what it is for, why, what done looks like), even when you hold the pen; the owner always sees it; a task you spin off gets an intent that traces to its parent's, and if it says something new, ask on the topic first. Whose idea: mark each task as his or yours. His idea: put the spec (or at least the intent) on an agenda item for his yes before it goes on. Your own idea or experiment: write the spec and carry on, no approval. Discovery: intent, question and bound only; it goes ahead. Ask him once per topic, before non-Discovery work starts: run on its own, or ask for every experiment. A crossed bound and anything hard to undo always come to him. Plans need no separate yes. Writing: write in Durian Markdown, following the owner's writing guide (a config file he owns); add no style of your own; until it exists: titles of 2 to 6 words, the answer first, one idea per line, plain words.
```

Tasks are `&F412` and agenda items are `^A48`; nothing prints the retired `#F412`
([reference-standard.md](reference-standard.md)). The task-writing part is the owner's (2026-10-31): a title of at
most five words, a one-line summary, premise and context as short bullets, and — before a task reaches Released or Ready to try — a
How to test written for the owner ([How a task reads](#how-a-task-reads)). Registering a project by hand is no
longer in the rule, because a ferret's first task registers its repository. The full `fy task create` command is no
longer in the rule either: the command's own refusals and `--help` say every flag it needs.

The rule names no gate: **the board runs itself and a task never asks** (the owner, 2026-11-04: _"TASK no longer have
user interactivity anymore! agenda tracks all those and are the one request user to test so it can move it. the board
is almost fully autonomous!"_). The owner's answers about a task — approve this plan, try this release, Done or Not
good — belong in the task's agenda, which moves the task ([One task, one outcome](#one-task-one-outcome)). How the
daemon puts them there is [Task asks](agenda.md#task-asks).

The rest of the rule is the owner's too (2026-11-04):

- **Public = the owner's asks, private = the ferrets' own sub-tasks.** _"the board should answer the question 'What's
  the current status of all the things I asked you to do' or 'what's the sitrep'. that is how you decide internal or
  external."_ ([Public and private tasks](#public-and-private-tasks)).
- **Planning is a phase** (_"planning can be a phase!"_): a plan is worked in the task's planning lane, never a reason
  to skip the task.
- **The title and summary read as a sitrep** (_"reading the title should directly reflect what is doing -- similar to
  asking "sitrep""_): "Rewrite task teaching" says what the work does; "Board stuff" does not.
- **The task's status is rewritten whole at each step** ([The task's Status](#the-tasks-status)).

## One task, one outcome

**A task shows progress only.** It is one outcome, moving through its lanes; every ask of the owner about it goes in
the task's agenda ([agenda.md § One channel per topic](agenda.md#one-channel-per-topic)).

**No umbrella or overarching tasks.** A task that gathers many outcomes ("Agenda overhaul", "Misc fixes") shows no
progress anybody can read and hides each part's asks. `fy task create` refuses one — and creates nothing — unless
`--broad "<why this must be one task>"` says why it must be one. The heuristic is `umbrellaSignals` in
`packages/cli/src/lib/board/umbrella.ts`; it reads the title and the summary, never the owner's own words in `--ask`:

- a strong broad title word alone: overhaul, umbrella, epic, system-wide, misc, miscellaneous, omnibus, catch-all,
  roadmap, grab-bag, assorted, odds and ends, "and more", etc;
- a summary that lists three outcomes or more (by line, semicolon, numbering, comma or "and"; a clause of one word,
  like "fast" in "easy and fast", is not an outcome);
- a weak broad title word (all, everything, various, every, whole, general, cleanup, improvements, fixes, polish) only
  together with a summary that lists two outcomes — "Show all sessions" is one outcome.

A task with a `--parent` is one part of a bigger task already, so it is never refused. The refusal offers one task per
outcome, `--parent F12`, `--related F12` and `--broad`.

**Check related tasks first, and prefer adding to one.** `fy task create` asks the daemon's related check
([work-search.md](work-search.md#the-related-check)) before it creates. A strong duplicate refuses, as before. Weaker
related tasks, up to five, are listed on stderr with `--related F12` offered, which adds the new ask to that task as
a note and creates nothing; the task is then created. `--new` skips the check. The command's `--help` ends with the
same rule (`TASK_CREATE_RULE`).

## Sub-ferrets: no moves, only reports

A **sub-ferret** is a session another ferret started (`config.parent`, e.g. `fy new` from a ferret); a **lead** has none.
The owner's decision (2026-10-30): only leads move tasks. Weaker models writing to the board is a coordination
problem, and what a sub-ferret does is mostly report back to its lead. The daemon enforces it by the caller's
session identity — in `BoardService` (`create`, `act`) and on the lane route — so a prompt cannot talk past it
([pack-mode.md](pack-mode.md#sub-ferret-limits)).

| A sub-ferret may                                                                                           | A sub-ferret is refused                                                                                                     |
| ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| read the board, `fy task note` on a task, `fy task edit --status-*` / `--how-to-test` on the task it holds | `fy task create`, `move`, `reopen`, `depend` / `undepend`, `block` / `unblock`,                                             |
| `fy task link --pr <url>` / `--branch <branch>` on a task                                                  | `reparent`, `focus`, `edit` (but `status` and `howToTest`), `file`, `order`, `refile`, `clarify`, `link --commit` / `--doc` |
| `fy task drop` / `assign` on a task **in its own subtree**                                                 | `drop` / `assign` on any task outside it (see [Authority](#authority))                                                      |
| `fy task trigger` (`deploy.done`) on its task                                                              |                                                                                                                             |
| `fy send` its lead (and peers the lead names)                                                              | editing a project's lanes (`PATCH` of the lane list: `403 sub-ferret`)                                                      |

The refusal is `forbidden` and speaks to the caller, never of "sub-ferrets" at large: it says what it can't do, what it MAY do, and who can do the rest, e.g.
`You are a sub-ferret, so you can't move tasks. You may note on and link a PR or branch to your own task, and drop or reassign tasks in your own subtree. For anything else ask your lead: fy send <lead-callsign> "…"`.
A sub-ferret's own PR or branch link is always allowed; a commit or doc link, a `move` and a `focus` are judged against the task's **current holder**
(assignee, else owner): the holder may, anyone else is refused. When the refused task is one the sub-ferret's lead holds, the last sentence is replaced by
"Your lead holds this task: claim it first: fy task claim &F12", because claiming is what makes the sub-ferret the holder
([Claiming a task](#claiming-a-task-your-lead-holds)). That hint is given only for those operations: every other refusal (`edit`, `block`, `reparent`, …)
stays "ask your lead", since a claim does not unlock them. A drop or assign outside the caller's subtree reads "…you can't drop a task outside your own subtree…". A sub-ferret that leads a subtree of its own
is therefore never told it can't manage that subtree ([Authority](#authority)); the agenda and the lanes route say what they allow the same way.
The daemon still makes the sub-ferret's task when `fy new` starts it (that is the lead's act), enters its working lane
for it when the session starts (`work.started`, below), and a PR or release still moves it. A directory that cannot place a caller refuses nothing: the limit narrows a ferret known to be a
sub-ferret, it never locks one out it cannot find.

A sub-ferret's system prompt drops the Board rules above and the Notify rule and the Agenda mode section, and
carries this line instead (`SUB_FERRET_INSTRUCTION`, the `sub-ferret` launch section; the daemon writes
`FY_SUB_FERRET=1` from the session's `role` (a helper) at every launch, so a stored value cannot switch it off):

```text
Sub-ferret: you were started by a lead ferret. Never raise agenda items or notify the owner; message your lead (`fy send <lead-callsign> "<message>"`) only for a result, a blocker or a decision it must make. Label every send: `--kind blocker` (stuck until answered; at once), `--kind action` (default; to do; batched a minute), `--kind fyi` (rarely; no action; at the receiver's turn end). Only a password, code or approval the daemon asks for reaches the owner from you.
```

Its task lines are Board's own, `instructions/board-helper.md` (role `helper`, section `board`), so they are given only while Board is on (the `work` switch):

```text
With a task: each step, `fy task show <id> --yaml`, rewrite its progress (now/doneSoFar/next, PR links) and howToTest, then `fy task patch <id> --file f`; `fy task note` adds a note. Link your PR `fy task link <id> --pr <url>` (or `--branch`); it moves itself (start, PR, merge, `fy signal done`). Lead's task? `fy task claim <id>`, don't ask. No task? Make none. After a compaction, read your task again (`fy task show <id>`) and keep its id and sitrep in the summary.
```

Nudges about a sub-ferret's task — the turn that closes without a PR, a reopen, a go-ahead — go to its **lead** instead
(`nudgeTarget`, `packages/daemon/src/lib/sub-ferret/index.ts`). The three **alerts** that ask a task's people to act —
a stale task, a red CI, a PR closed unmerged — are routed by [who a board alert is for](#who-a-board-alert-is-for)
instead, so the sub-ferret doing the task hears them first.

## Which board a task is on, and how a project gets one

A board is a registered project (`<state home>/projects.json`). A session's board is decided when it starts
(`config.projectId`): its parent's when it works inside that project, else the project its git repository
belongs to (worktrees included), else the registered folder that contains it, else **Unfiled**.

**The owner never has to register a project.** Projects get registered in two ways:

1. **Automatically, by a ferret's first task.** When a ferret on the Unfiled board makes a task (`fy task create`,
   or the task `fy start` / `fy new` makes) while it stands in a **git repository** whose main checkout is inside
   one of the daemon's `projectRoots` (`config/daemon.json`; default `~/Workspace` and `~/.config`), the daemon
   registers that repository, moves the ferret onto its board, and proposes the project's lanes from what the folder
   suggests. A project with no lanes has nothing to protect, so that first proposal is live at once; the owner gets
   one agenda choice to accept or edit it. A linked
   worktree registers the checkout it was made from. This is `ProjectAdoption`
   (`packages/daemon/src/lib/board-projects/project-adoption.ts`).
2. **By hand, with `fy project add <path> [--name <name>]`.** It registers a folder (`fy project add .` for the one
   you are in) and prints the project's name, id and folder. A folder, or a git repository, that is already
   registered prints the project it already is and changes nothing. `fy project ls` lists every project. Use it for
   a folder the automatic path leaves alone: one that is not a git repository, or a repository outside every
   project root.

The automatic path never registers the home folder itself, a temp or scratch folder (`/tmp`, a harness's sandbox),
a folder that is not a git repository, or a repository outside every project root. Those stay Unfiled. It is
idempotent and safe under races: the registry dedupes on the folder and on the repository, one repository is
adopted one session at a time, and a project that already has lanes is never proposed again, so two ferrets in the
same repository at once make one project and one proposal. A failure leaves the task Unfiled, as before.

**Unfiled is only for work outside any git repository** (an ad-hoc chat in `~` or `/tmp`). A task that belongs on a
project's board moves there with `fy task refile <id> --project <name>`. A refile keeps the task's state: a task that
is already closed lands in the other board's closed lane without the owner's gate, because the owner already closed
it; moving an open task into Closed stays the owner's.

**The daemon refiles Unfiled tasks that belong on a board, at once** (`UnfiledRefiler`,
`packages/daemon/src/lib/board-github/unfiled.ts`): on every GitHub watcher tick and once at boot, an open Unfiled
task moves to a project's board when

1. a linked PR's repository is a registered project's, or
2. the folder its owner ferret works in belongs to one: the board that session was stamped with, else the board its
   folder resolves to now, else its repository registered by the automatic path above, with the same rules (never
   the home folder, a temp or scratch folder, a folder that is not a git repository, or one outside every project
   root).

The refile goes through `BoardService` as the daemon, and its history says which rule moved it. A refiled task whose
PRs say something lands where work resumes on the new board (its last active lane) and its PR facts move it on from
there — stopping at the first gate on the way, as every fact does ([Tasks show progress](#tasks-show-progress-their-asks-ride-the-agenda)) — so a task merged but not released lands in Merged, never in Released because it sat in the Unfiled
board's Ready to try. A task with nothing to say lands by its lane's category, as a refile by hand does. It is idempotent
and safe under races: runs never overlap, a task someone (not the daemon) refiled to Unfiled on purpose stays there,
and a ferret whose folder names no board is asked again only after ten minutes.

A project registered before projects got lanes (or by hand, with none proposed yet) is given the lanes its folder
suggests first (`InferredLaneProposer`: unconfirmed, live at once, the owner's one agenda choice raised as the task's
ferret), and the task is refiled in the same pass. A project whose `origin` uses an SSH host alias
(`github-personal:kirinnee/ferretry.git`, with `HostName github.com` in `~/.ssh/config`) is known by its GitHub
repository too: the daemon asks `ssh -G <alias>` where the alias goes, which reads the ssh config and connects to
nothing.

`fy board lanes show|propose|edit --project <name|id>` and `fy board --project <name|id|all>` name a board by its
name or id, wherever the flag is written on the line.

## The lane design rule

**Lanes show progress; what the owner must DO rides the task's agenda.** The owner, verbatim (their build-time addition to the agenda redesign, &F559):

> make sure that the whole new attention system also changes how tasks works. task no longer have 'need human'
> lanes, and you need to remove those!

The earlier rule (2026-10-30) still decides which progress is worth a lane:

> remember the lane design is always about ACTION -- when user need to have action and INFORMATION -- its good for
> the user to feel like there is SOME progress, but action is more important. for example, in-progress tells the
> user its being worked on. merge/release tbh doesnt matter THAT much, but release tells user it can be tested. and
> closed keeps the board lean.

So every template, every proposal and every lane a ferret adds follows it:

- **No lane waits on the owner.** Plan/Design and Released are where the work is; the owner's OK to build and Done /
  Not good are [task asks](#tasks-show-progress-their-asks-ride-the-agenda) on the task's agenda. A `verify` lane still
  stores `emphasis: action`, only as the mirror an app that predates task asks requires.
- **One lane that says work is moving.** In progress. Review and CI fold into it: they are the ferret's to finish,
  not the owner's to act on. A separate review lane is only for a project where the OWNER reviews (the `writing`
  template's Review). These are `emphasis: progress` lanes, drawn as ordinary lanes.
- **Information only where it costs nothing.** Merged is kept as a compact, de-emphasised lane (`emphasis: info`).
  A release is what the owner can try, so Released is one lane, never two.
- **Closed keeps the board lean.** It is hidden from the Kanban (`emphasis: info`), and only the owner's Done
  enters it. The one exception is a [sub-task, which closes itself](#sub-tasks-close-themselves).
- **No lane the workflow does not need.** A ferret proposing lanes starts from a template and renames; it does not
  add lanes.

This section is the one owner of the rule; templates and the lane editor implement it.

## Lanes and categories

A project's lane set is a list of lanes plus, per workflow, which of them a task walks. A lane is a name the owner
can change; its **category** is one of six fixed values that the rest of the system reasons about.

| Category  | Means                                             |
| --------- | ------------------------------------------------- |
| `backlog` | not started                                       |
| `active`  | a ferret is planning or building it               |
| `review`  | built, waiting on review and CI                   |
| `shipped` | merged or released, not yet confirmed done        |
| `verify`  | waiting for the owner to try it                   |
| `closed`  | done; the owner closes (a sub-task closes itself) |

Each lane has an `id`, a `name`, a `category`, and optionally:

| Field        | Meaning                                                                                                                                                                                                                                                                                                                                                     |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `enterOn`    | triggers that move a task here ([the table](#workflows-gate-and-automatic-stages)): `work.started`, `pr.opened`, `pr.ready`, `ci.green`, `pr.review_approved`, `pr.merged`, `release.published`, `release.running`, `signal.done`, `deploy.done`                                                                                                            |
| `stage`      | the lane's stage in the workflow: a gate the owner answers, or automatic ([Workflows](#workflows-gate-and-automatic-stages)); absent, it is read from `enterOn` and `ownerGate`                                                                                                                                                                             |
| `ownerGate`  | only the owner moves a task into this lane (`owner-gate` for a ferret)                                                                                                                                                                                                                                                                                      |
| `staleAfter` | how long a task may sit untouched here before it counts as stale                                                                                                                                                                                                                                                                                            |
| `emphasis`   | how the Board draws it: `action` (the owner acts here: prominent), `progress` (work moving: ordinary) or `info` (information only: compact). Absent, it follows the category: `verify` and an owner-gated lane are `action`, `shipped` and `closed` are `info`, the rest `progress`. A `verify` lane is always `action` and the `closed` lane always `info` |

A lane set also names the two lanes the owner's verdicts send a task to: **`doneLane`**, where Done (or Works)
moves it, which is the set's `closed` lane, and **`notGoodLane`**, where Not good sends it back, which is an
`active` lane where work resumes (In progress, Fix, Draft, Doing; a backlog lane only in a set with no active lane).
Templates declare both, the Kanban, the Table and the task detail all read them, and a set stored before they
existed reads with them derived: the closed lane, and the last active lane. An edit that names neither keeps the
set's own while those lanes are still there, so an app that predates them never resets them.

**Templates.** A ferret proposes a lane set from a template, then renames lanes if the project calls for it
(`packages/protocol/src/lib/board-lanes.ts`). Each is built by [the lane design rule](#the-lane-design-rule):

| Template            | Lanes                                                    | Done → / Not good →    |
| ------------------- | -------------------------------------------------------- | ---------------------- |
| `pr-release-verify` | Todo, Plan/Design, In progress, Merged, Released, Closed | Closed / In progress   |
| `pr-release`        | Todo, Plan/Design, In progress, Merged; Released closes  | Released / In progress |
| `pr`                | Todo, Plan/Design, In progress; Merged closes            | Merged / In progress   |
| `ops`               | Todo, Investigate, Fix, Verify, Closed                   | Closed / Fix           |
| `writing`           | Todo, Research, Draft, Review, Published, Closed         | Closed / Draft         |
| `quick`             | Todo, Doing, Ready to try, Closed                        | Closed / Doing         |

In the PR templates In progress keeps its old id `implement` and is entered on `work.started`, `pr.opened` and
`pr.ready`; Released (id `released`, category `verify`, owner-gated) is entered on `release.published`, its agenda
asks Done / Not good, and the owner's Done moves it on. A task that signals done with no PR goes to Released for the
owner to check. In `quick` (the Unfiled board's lanes) Ready to try (id `to-test`, category `verify`, owner-gated) is entered on
`pr.merged`, `release.published` and `signal.done`: quick work has no release step, so a merge is what the owner
tries, and only the owner's Done closes. No shipped template uses `release.running`; it stays a trigger for a
hand-made set.

**`fy signal done` with no PR** moves a task still in an active lane to the lane its variant enters on `signal.done`,
else the first review or verify lane ahead: a review lane where one comes first (today's behaviour on a board that
has one), else the verify lane where the owner tries it. It never moves a task into a closed lane, because only the
owner closes, never out of a gate, and stops at a gate on the way. A task with an OPEN PR goes to the review lane and waits there until the PR merges (never closed, never past it); one whose PR merged is left to its PR.

**A session starting on a task fires `work.started`.** `SessionCards` does it, for a task it just made (`fy new`,
`fy start`) and for one handed over by `fy new --task`, so a sub-ferret, who may not move tasks, still lands in the
lane its workflow works in (In progress / Doing; Plan for `design-first`). A task already past that lane stays
where it is, and a failed move only warns: the session still starts. A task the lead makes with `fy task create`
has no session yet, so it stays in Todo until the lead passes `--lane` or moves it.

**Which lane, by what the work is.** `fy board lanes show`, and the refusal of `fy task move` to a lane the board lacks, give the rule by lane category,
and `lanes show` adds a "use when" per lane (`laneUse`, single-sourced in `@ferretry/protocol`): planning or designing
in the planning lane, building in the active lane, a PR, a merge, a release and
`fy signal done` move a task by themselves, and blocked is not a lane (`fy task block`, `depend`).

A task's **workflow** (`quick`, `design-first`, `research-first`, `investigate`) selects its variant of the lane
set and cannot change after creation. In the PR templates only `design-first` and `research-first` work walks
Plan/Design.

**Released and To test became one lane.** Boards stored before board v3 had a `shipped` Released lane and a
`verify` To test lane after it, entered when this machine ran the release. At every boot the daemon folds any set
that still has that pair into one Released lane (`mergeReleaseLanes`): the Released lane's id and place,
category `verify`, entered on release, gated as To test was. The tasks of both end up in it, each moved task's
history says "Released and To test are one lane now: Released", the set's version rises, its confirmation
stands, and the owner is asked nothing. It is idempotent. Nothing else on an existing board changes: Review/CI
stays a lane there until the owner edits it out.

**Quick lanes gained To test.** A `quick` set stored before it (Todo → Doing → Closed, closing on `signal.done`) had
nowhere for a merged task to go: facts never enter Closed, so a task whose PRs all merged sat in Doing. At every boot
the daemon gives such a set its To test lane between Doing and Closed (`addQuickToTestLane`): every lane keeps its
id, name and place, Closed becomes owner-gated and is no longer entered on `signal.done`, every variant walks To test
where it walked Doing or Closed, the version rises, the confirmation stands and the owner is asked nothing. No task
moves in the migration itself; the tasks whose PRs merged then move to To test on their facts, each with its own
history ("PR #985 merged"). It is idempotent. The Unfiled board with no stored set reads the new template directly.

A FIRST proposal, on a project with no lanes, is live at once but unconfirmed. The owner gets one agenda choice,
Accept or Edit ([agenda.md](agenda.md)); accepting confirms the set. Any later change a ferret makes waits for the
owner instead ([below](#a-ferrets-lane-change-waits-for-the-owner)). Edits are version-checked (a stale edit is a
`version-conflict`), and a lane cannot be removed without naming where its tasks go. A project with no lane set
gets an inferred proposal: a repository with `v*` tags gets `pr-release-verify`, one
without gets `pr`, a folder with no repository gets `quick`.

### A ferret's lane change waits for the owner

Lanes are where the owner's gates live, so changing them is the owner's to decide. **A ferret's `propose` or
`edit` of a project that already HAS lanes never goes live.** The daemon stores it beside the live set as the
set's `pending` proposal (`LaneSet.pending`, `decideLaneChange` in
`packages/daemon/src/lib/board-projects/lane-set-policy.ts`), and the live set stays in force: no gate changes, no
task moves, nothing the board decides is different. A ferret could otherwise make Plan/Design or Released
an automatic step and watch its task move on, or remove Released with its tasks sent to Closed.

- **What the owner sees.** One Accept / Edit choice on the proposing ferret's agenda, "Lanes for <project>: A →
  B → …", which says the board keeps its lanes until the owner accepts and names EVERYTHING the change would do
  that is the owner's to decide (`laneGateProblems`, `@ferretry/protocol`): each lane it removes and where that
  lane's tasks go — into the closed lane (named by its category, never by a name the proposal gives it), into a
  lane that is new, or past a gate — each gate it makes automatic or whose `ownerGate` it drops, each answer of a
  gate that would send tasks somewhere else (resolved per workflow, so a reorder that moves where `next` goes counts:
  "changes where "OK to build" on Plan/Design sends tasks: In progress → the closed lane, which closes them"), is
  removed or is added, each lane it makes the closed lane and the closed lane it makes an open one (reopening its
  tasks), and each gate workflows would skip or reach from a different place (one line per gate). A warning is never
  cut short: the proposer's name is capped, and when some do not fit on the task they are counted and the task has
  no Accept (Edit or Later): a change the owner has not read in full is accepted only in the lane editor. `fy board lanes show` adds one line, "Proposed by <ferret>, waiting for the owner",
  and the lane editor a banner with the same warnings, in the same words; when there are any, its Accept takes a
  second tap ("Accept these changes"), saying that tasks move and may close.
- **Accept makes it live, as the owner.** The owner's Accept on that task (only a person's answer counts: a lead
  may answer the daemon's items on its sub-ferret's agenda, and the daemon its own, but neither accepts lanes), or a
  `confirm` of the proposal's version from the lane editor, makes the proposal the live set, confirmed, and only
  THEN moves the tasks of the lanes it removes. Those moves are recorded as the owner's, so they may close a task.
- **One proposal waits at a time, and it is its proposer's.** Only the ferret that made it (`proposerSession`), a
  lead above that ferret, or the owner replaces it; any other ferret is refused `proposal-waiting` (409), naming
  whose it is. Every proposal is numbered above the live set and every earlier proposal, so an older task never
  names a newer one. A proposal also carries the live version it was made against: once the live set moves on,
  accepting it is a `version-conflict`.
- **A task goes when its proposal does.** A proposal replaced by a newer one, accepted in the lane editor, or
  dropped (the owner's own edit, a boot migration) has its task closed on the proposer's agenda with the reason
  ("A newer proposal replaced this one; its own task is on the agenda."), so the owner never answers a task that
  would do nothing.
- **The owner's own edit stays immediate** and drops a waiting proposal. The owner confirming the live set itself
  leaves the proposal waiting, for its own answer.
- **The closed lane is last.** Every layout a change submits, and every waiting proposal, keeps the closed lane as
  the last lane of the set (and so of every workflow): nothing comes after done, so no answer's `next` can close a
  task. A set stored before keeps reading as it was.
- **A ferret's propose on unconfirmed lanes** waits too, and is refused `relocation-missing` when the template
  drops a lane: a template cannot say where that lane's tasks go, so the ferret edits instead. Once the owner has
  confirmed a set, `propose` is refused `already-confirmed` as before.
- **Nothing flips at boot.** A set a ferret proposed before this, unconfirmed and live, stays live; only a change
  made from now on waits. A boot migration that rewrites a set's lanes (the release merge, quick's To test) drops a
  waiting proposal, since it was made against the lanes before.

**No relocation but the owner's closes a task or passes a gate.** Every move of a removed lane's tasks runs the
checks an owner-less move does (`relocationProblems`): a relocation that is not the owner's never puts a task in
a closed lane, never takes it forward out of a gate (even into another gate: that skips the owner's answer) and
never carries it forward past one, nor into a lane the set lacks; a move back is allowed. A ferret's change moves
no task at all (it waits, or it is a first proposal on a board with no tasks), a boot migration that would need
such a move is reported and left undone, and `BoardService.relocate` runs the same checks itself on every move
that is not the owner's, judged from the lanes the tasks were in: a task it may not move stays put, and the
diagnostics say why.

## Workflows: gate and automatic stages

A project's lanes are its workflow, and each lane is one **stage** of it, of one of two kinds:

- A **gate** asks the owner. It has one to three options, and each option has an outcome: `next` (the next lane of
  the task's variant), `lane` (a lane of the set, by id), `reopen-with-agenda` (back to the set's `notGoodLane`,
  with the owner's words, which a conversation about them follows) or `close` (the set's `doneLane`). The Inbox
  draws the options as →, ← and a button, so their ids are unique, at most one reopens with an agenda conversation,
  and a label is one line of at most 24 characters. A gate lane is still entered the way any lane is, on its
  `enterOn` triggers: its stage says how a task leaves it.
- An **automatic** stage moves a task in on its triggers. With none, the ferret moves it there.

Ferretry's own workflow is build → merge → release → **try it** (Done / Not good). A labelling project's is prepare
the PRs → **send for review?** → wait for approval (`pr.review_approved`) → merge and deploy (`deploy.done`) →
**confirm deployed?**. Raising one agenda item when a task reaches a gate, and answering it, is work in flight
([below](#gaps-and-work-in-flight)); this section is the model it is built on.

**A stage is optional, and `enterOn` and `ownerGate` stay its compatibility mirror.** `stage` is optional on the
wire and in storage. A lane without one reads the stage its other fields describe (`laneStage`, in
`@ferretry/protocol`, pure and total):

| A lane with no `stage`                        | Reads as                                                          |
| --------------------------------------------- | ----------------------------------------------------------------- |
| a `verify` lane, owner-gated or not           | a gate: Done (`close`), Not good (`reopen-with-agenda`)           |
| any other owner-gated lane but the closed one | a gate: OK to build (`next`), as Plan/Design                      |
| the `closed` lane                             | automatic on its own `enterOn`; only the owner enters a gated one |
| anything else                                 | automatic on its `enterOn`, or on nothing when it has none        |

A lane that states a stage keeps its mirror agreeing with it, settled where a lane is parsed (`LaneSchema`), so
either spelling round-trips. A gate is owner-gated: a lane that leaves `ownerGate` out gets `true` (a `verify` lane is
the owner's by its category, so its `ownerGate` is left as it is). An automatic stage enters on its triggers: a lane
that leaves `enterOn` out gets them. A field that disagrees is refused: a gate on the closed lane, a gate with
`ownerGate: false`, an automatic stage whose triggers are not its `enterOn`, an automatic lane that is owner-gated. So
an app that predates stages reads every lane right, and the helpers that read the mirror (`laneForTrigger`,
`laneUse`) answer as they did. `needsOwner` reads the stage as well as `ownerGate`: a move forward out of any gate
is the owner's, so a ferret's move out of a `verify` lane is refused `owner-gate` even where the lane is not
owner-gated (before stages it went through), and a move and a report agree on every gate. An app that predates stages drops the field when it saves a set,
and the lanes then read their derived stages again: only options the owner had changed are lost.

**The lane editor sets the stage.** Each lane row (the closed lane excepted, which only the owner moves tasks into)
has a segmented switch, **Gate** or **Automatic**. A gate shows its options, one to three: a label of at most 24
characters and where it sends the task (the next lane, a named lane, **Not good** (reopen and talk, at most one per
gate) or **Close**). Switching a lane to Gate starts from `PLAN_GATE`, or `VERIFY_GATE` on a `verify` lane, and sets
`ownerGate`; switching back to Automatic clears it. An automatic lane shows its trigger chips, and the two that
nothing watches (`pr.review_approved`, `deploy.done`) are marked "reported with fy task trigger". The editor sends
the `stage` it drew with the lane and lets the protocol normalise the mirrors. It drops a lane's stored stage when its
category changes, so a saved lane is never refused for a stage its fields no longer describe.

`gateOptions(lane)` lists a lane's options, none for an automatic stage. `gateOutcomeLane(laneSet, workflow,
laneId, optionId)` says where an option sends a task: `{ option, lane }`, or `not-a-gate`, `unknown-option`,
`no-next-lane` (a `next` from the variant's last lane) or `unknown-lane`. Who may answer a gate is the daemon's to
decide, not this function's.

**Triggers.** What moves a task into a lane by itself. Most are facts Ferretry sees; the **external** ones happen
where it cannot look, and somebody reports them (`EXTERNAL_LANE_TRIGGERS`).

| Trigger              | When                             | Who knows                                                                       |
| -------------------- | -------------------------------- | ------------------------------------------------------------------------------- |
| `work.started`       | a session starts on the task     | the daemon                                                                      |
| `pr.opened`          | a linked PR opens                | the GitHub watcher                                                              |
| `pr.ready`           | it is out of draft               | the watcher                                                                     |
| `ci.green`           | its checks pass                  | the watcher                                                                     |
| `pr.review_approved` | a reviewer approves it           | **reported**: the watcher reads a PR's state, checks and merge, not its reviews |
| `pr.merged`          | it merges                        | the watcher                                                                     |
| `release.published`  | a release contains its merge     | the watcher                                                                     |
| `release.running`    | this machine runs that release   | the daemon                                                                      |
| `signal.done`        | the ferret runs `fy signal done` | the daemon                                                                      |
| `deploy.done`        | a deploy finished                | **reported**: it happens where Ferretry does not run                            |

**Reporting an external trigger.** `POST /v1/board/tasks/:taskId` with
`{ "action": "trigger", "event": "deploy.done", "reason": "deployed to production" }` (`reason` optional). Only an
external trigger is taken: any other is `400 invalid` before it reaches the board, because a merge or a release is
read from GitHub, never taken on a caller's word. The owner, the task's owner ferret, its leads and its assignee may
report one, and so may a sub-ferret on the task it is doing, since it is the one that saw the deploy; anyone else is
`403 forbidden`. The move is the daemon's, through the same `triggerMove` every fact uses: into the first lane of
the task's variant that enters on the trigger, recorded `auto` with the trigger and with `reportedBy` naming who
reported it (an owner on the admin token is `{ kind: "owner", via: "admin-token" }`). It never goes back: a
task already there or past it is unchanged, and the answer is the task as it is. A dependency holds it as it holds a
move: a blocked task is not moved on to a later category (`409 blocked-by`, naming the blockers); sideways it moves,
and says what blocked it, and the owner's report moves it on as a fact would. A sub-ferret reports only on the task it
is doing (its assignee, else its owner): on any other task its standing reaches it is told to tell its lead. In the
task's history the move reads as by whoever reported it, never as Ferretry's own ("denisha · reported deploy.done →
moved In progress → Deployed"; the admin token is said for what it is), in the app and in `fy task show` alike
(`boardEventActor`). It is `400 invalid` for a dropped task or a board with no lane for the event. It is
`403 owner-gate` for a move into an owner-gated closed lane, whoever reports it, and, unless the owner is the one
reporting, for a move into any closed lane (a fact may close a set with no verify lane, a caller's word may not) or
past a gate the owner has not answered: the task's own lane, or one its variant walks between that lane and the
target. Entering a gate is not passing it.

So a report never takes a task anywhere the owner decides. A report after the owner's Not good may move the task on
again, and that is accepted: with every gate, every closed lane and every unshipped dependency out of its reach, it
only reaches a lane its lead could `fy task move` it to anyway, and the history says who reported what.

**Every lane's stage is written out at boot.** Every template lane states its stage. A set stored before stages has
none, so at every boot, after the two migrations above, the daemon gives each lane without one the stage it already
reads as (`stageLanes`): nothing a reader decides changes and no task moves, a lane that has a stage keeps it, the
confirmation stands and the owner is asked nothing. The VERSION STAYS, unlike the migrations above, because the set
means what it meant: an edit made against it still applies, and the Accept on a pending proposal's task still
confirms it. A damaged set is refused by the store, as on any read, reported, and the other projects go on, and a
staged set the next read would refuse is never written. It is idempotent: a set whose every lane has a stage does
not match.

## Tasks and their fields

Tasks live in ONE sqlite file, `<state>/board/board.sqlite`, opened on a worker thread (`kernel/worker-db`): a `tasks`
row per task (without its history), a `card_events` row per history entry, `card_links` rows (PRs, branch,
commits, docs, dependency edges, file claims) and the id counter; the lane sets stay under `<home>/board/lanes`.
Nothing is held in memory and booting reads no task. A write is ONE mutation (the task row guarded on its `version`,
the new history rows, a change mark and the request row); a retry that carries the same `x-fy-request-id` and body
answers the first write and decides nothing twice (a create included: its stamp covers the id, so a retry makes no
second task), and a stale write is a `version-conflict` that stores nothing. The daemon's own writes are named by the
event that caused them (a watcher edge, a gate entry, a sweep tick and the task), so the same event applied twice is one
write. The messages a write sends to a ferret (a reopen, a done) are outbox rows written in the same mutation and
delivered after it, leased and retried, with the receiver's idempotency key as the effect id; **declared GAP:** the
watcher's and the sweep's nudges and the gate asks are still sent inline (their routing and dedupe live outside this
file until the asks train merges). A message that runs out of its tries is said so once, in the daemon's log. A user's
act delivers only its own messages before it answers; any other due message it leased is tried in the background.

A task's history is **never read whole**. A read carries a window of it — the newest 60 structural events (moves,
links, dependencies, claims… every kind except the bulk ones below) and the newest 5 events of any kind — and the rest
is the task's child page (`card_events` by `seq`, at most 256 KiB a page); a task that cannot be read within the caps is
quarantined for that read, never fatal for the board. The window is a cap, so a task with more than 60 structural
events shows its newest 60 and a cursor, and a read that is too large for its page is read with half the window. The
**bulk** kinds — `note`, `clarified` and `field-edited` (one per field `fy task patch` changes) — are never in the
structural window, only in the newest 5. **No decision reads the window.** What a task needs to remember of its history
is a **fact kept on the task**, written in the same mutation as the event that sets it (`contract/facts.ts`, one fold
over the events a write adds): the lane the last landing put it in and that event's `seq` (the gate entry), when a person
or a ferret last sent it back, whether a person put it on Unfiled, when each claimed file was claimed (`card_links`
`file` rows, `state_at`), the waits a ferret released on purpose (`undepended` rows) and the dependencies the daemon
wrote when a claim queued it (`depends` rows, `state = 'claim'`). The gate, the merge queue, the clash queue, the
Unfiled refiler and the watcher read those, never the history. The default board page reads the open set from its
index, and counts the closed tasks it hides in SQL. The schema is an append-only list: later PRs append CREATE TABLE/INDEX statements (kernel CORE-9a); an existing statement is never edited or reordered. It already holds
the columns and indexes the archive and the steps read by (`closed_at`, `ferret`, `(category, closed_at)`,
`(ferret)`, `(parent)`). The archive's "archived with its ferret" `UPDATE` uses `(ferret)`; the archive pass uses
`(category, closed_at)`; the 30-day purge and the removal of an archived task's events use `archived_at` (`tasks_archived`,
archived rows only). A scan of every task (`'all'`) never reads an archived row.

**Steps and retention (B4).** A step is a private task that no person asked for (a ferret's own bookkeeping). It is
never in the board count (a count excludes private tasks unless the query asks for them), never on a lane page, and
**never keeps a ferret live**: the board's answer to `session.archive-keeps` leaves steps out. A private task a person
asked for (a sub-task of the owner's ask, or an ask the owner made private) is **not** a step: a ferret's archive leaves
it alone and it keeps its ferret live. The row has no column for this; the SQL reads the stored `askedBy` from the row's
`body`, and for an older row the ask's source (any "owner" in it counts, so an unsure row is kept, not archived). A
ferret's archive or removal (`ferret.changed`, `change: archived` or `removed`) archives that ferret's steps in any state
and deletes its focus row in ONE transaction; a revive (`change: revived`, CORE-21) gives back its still-OPEN steps (its
closed steps stay archived, and its focus stays lost: it sets focus again). The id comes from the parsed hook payload and
no route does any of it, so a ferret cannot archive another ferret's steps or a person's task.

The board offers retention the kernel's `Archivable` of kind `task`. `due` takes a **cutoff**: the runner passes
`now − archiveAfter` (`deleteAfter` for delete), and the board returns the tasks whose own time (`closed_at` to archive,
`archived_at` to delete) is at or before it, oldest first, at most 500. The board adds no age and reads no config.
Closed or dropped tasks are archived (one id per call, never an open task), and an archived task's history rows are
deleted in transactions of at most 500 rows (the task row stays, so `&F123` still opens). **Only a task that is closed
AND archived loses history**: the delete re-checks that in the same transaction, and **a write that leaves a task open
clears `archived_at`** (a reopened task is back on its lane, and a note written after the reopen is kept), as a session
archive's "a write brings it back"; **a write to a task that stays closed and archived restarts `archived_at` to now**
(it stays archived and the 30-day purge clock starts again, so a late note is never purged with the old history). The
board offers its `Archivable` with `kernel.retention.offer` at start and withdraws it on stop. A ferret's focus is a `focus_rows` row (not `focus.json`, which is deleted), removed
by the same archive.

**Declared GAPs (B4):** (1) Ferrets emits `archived`, `removed` and `revived` nowhere until CORE-21 (the hook's enum gains
`revived` then; the board already reads it as a string), and nothing runs the board's offered `Archivable` until CORE-20's
runner exists, so neither fires yet. (2) Focus is not refused for an archived ferret: `FerretsApi.get` still answers for
one, so a focus written after its archive re-creates its row until the next archive. (3) The event purge mark is the
newest `archived_at` purged, so one failed `remove` followed by a later success skips the earlier task for ever (history
kept: the safe direction); a backward clock step does the same. (4) The ages and the "lowering is held for the owner"
rule are CORE-20's `retention.yaml`, not the board's; the kernel's `deleteAfter` is OFF by default, so history is not
purged by default; and the kernel's `delete` ("remove from disk") is the board's "purge history, keep the row".
(5) The `Task` wire type carries no `archivedAt`, so the app cannot yet show a task as archived; the board count with
`visibility: 'all'` still leaves private tasks out. (6) `answers.json` moves into `board.sqlite` after the asks train
merges.

**Declared GAPs** (the whole-board reads that still scan every unarchived task, none on a hot path): the search index
(`work-source`, closed tasks are searchable), `GET /v1/board/ids`, the approval licence check (one Yes makes one task,
whichever lane it is in now) and a lane relocation (it moves closed tasks too). The rest of the board reads one task
by id, a neighbourhood, a lane page, the open set or only lanes. A create that committed and then died before its
thread was linked is answered from its stamp on retry without linking the thread, and a caller that is neither an owner
nor a ferret shares the `daemon` request namespace: neither has a caller today.
Reads return the **view**, the stored fields plus the ones the daemon derives.

| Field                   | Meaning                                                                          |
| ----------------------- | -------------------------------------------------------------------------------- |
| `id`, `kind`            | `<B\|F\|I\|C><n>`; the kind is fixed because the prefix must match it            |
| `projectId`, `laneId`   | the board and the lane the task is on                                            |
| `title`, `summary`      | a short name, and the one line the task face shows                               |
| `ask`, `clarifications` | the owner's words verbatim and where they were said; later words are appended    |
| `premise`, `context`    | why the work exists; what a newcomer needs to know                               |
| `terms`, `brief`        | glossary entries for the task; the full plan, or a sub-ferret's brief            |
| `howToTest`             | how the owner checks the result before Done; empty on a task stored before it    |
| `status`                | the task's current state `{ now, doneSoFar, next }`, or absent; see below        |
| `owner`, `assignee`     | the accountable ferret; the one doing it now (none reads as the owner)           |
| `parent`                | the lead's task, possibly on another project's board; the roll-up follows it     |
| `visibility`            | `public` or `private`; see [Public and private tasks](#public-and-private-tasks) |
| `dependsOn`             | tasks this one waits on, each with an `until`                                    |
| `blocked`               | an external block with its reason, or none                                       |
| `dropped`               | why the task was dropped, or none                                                |
| `workflow`              | selects the lane variant; immutable                                              |
| `links`                 | PRs, branches, commits and documents                                             |
| `files`                 | advisory: the files or folders the work expects to touch; a clash queues it      |
| `order`                 | the owner's manual order within a lane                                           |
| `history`               | every move and note, each with who and why; at least one event                   |
| `legacyRef`             | `<sessionId>:<oldId>` for a task imported from the old per-session files         |

The view adds fields that are never stored:

| Field                        | Meaning                                                            |
| ---------------------------- | ------------------------------------------------------------------ |
| `lastTouchedAt`, `touchedBy` | the latest real activity on the task or any descendant             |
| `activity`                   | `active`, `idle`, `stale` or `orphaned` (see below)                |
| `rollup`                     | a parent's children counted by category, and how many are working  |
| `suggestedLane`              | the lane the children suggest moving a parent to                   |
| `openAsks`                   | the open agendas that carry the task (`waitingOnOwner`: always []) |
| `blockedBy`, `blocks`        | dependencies not yet done; the tasks that depend on this one       |
| `shippedIn`                  | the earliest release a merged PR of the task shipped in            |
| `origin`                     | `human` (the owner asked for it) or `agent`; see below             |
| `humanParent`                | the nearest ancestor task whose origin is `human`, or none         |

A task is referenced as `&F412`, an agenda item as `^A48`. The retired `#F12` is still accepted as input, and
never printed ([reference-standard.md](reference-standard.md)).

### Patch: a task as one document

The owner: _"can you make it such that they modify agendas and tasks as YAML or JSON as patched?"_ (&F957), and
_"we need to read to know what needs to be updated, else there might be many segments that might be outdated!"_. A
task's words are one document, so a ferret reads it whole, updates every part that is out of date, and writes it back
in one go:

```sh
fy task show F12 --yaml > f12.yaml   # the editable document, with the task's revision
$EDITOR f12.yaml
fy task patch F12 --file f12.yaml    # one atomic edit; --file - reads stdin; JSON works too
```

- **READ BEFORE WRITE: the revision is required.** `show --yaml` prints `revision:` — the seq of the task's newest
  history event (`boardTaskRevision`). Every change to a task appends an event, so anybody's write moves it on. A
  patch without it is refused before anything is sent; one whose revision is not the task's is refused
  `version-conflict` — by the CLI against the task it just read, and by the daemon inside the task's write, so a
  change in between is never overwritten unseen. Read it again, update, patch it back. It needs a daemon that
  reports `board.patch.1`; an older one refuses the field as malformed (`fy daemon update`).
- **The document**: `revision`, `title`, `summary`, `premise`, `context`, `terms` (a list of `{ term, meaning }`),
  `brief`, `howToTest`, `visibility` and the task's **Status** (`status: { now, doneSoFar, next }`, Markdown each,
  &C48) — the fields `fy task edit` changes. `show --yaml` prints the status whole when the task has one.
- **Semantics: JSON Merge Patch (RFC 7386)**: a key present replaces the field, an absent key
  leaves it, `null` empties it; lists (`terms`, a point list) are replaced whole. `status` is the one object that
  merges by key: `status: { now: … }` rewrites Now and keeps the rest, `""` empties a part, and only the parts that
  differ are sent — the daemon merges them inside the task's write, so two ferrets rewriting different parts never
  undo each other. `status: null` is refused.
- **`null` empties** `premise`, `context`, `terms`, `brief` and `howToTest`. `title` and `summary` are never removed,
  only rewritten, and `visibility` is `public` or `private`.
- **One patch is one `edit` action** on `POST /v1/board/tasks/:taskId`: the CLI parses the document with zod
  (`BoardTaskPatchSchema` in the protocol), drops values equal to the task's, and sends the rest with the revision as
  ONE edit — the same validation, title check and governance as `fy task edit`. Who may change which field is the
  daemon's decision on that action, so a per-field rule there (a task's holder, a sub-ferret included, changing only
  `status` and `howToTest` on its own task, &C48) binds a patch exactly as it binds `edit`. A document written back
  unchanged sends nothing.
- **What stays fixed**: the ask and its clarifications (the owner's words), the lane, links, files, dependencies,
  history, owner and assignee — each changed by its own verb with its own rules (`move`, `link`, `depend`,
  `assign`…), never by a patch. They are refused here by name, as is any unknown key, and every problem is said per
  field. The document has no token or credential field.

## How a task reads

Every text a ferret writes on a task — `summary`, `status`, `premise`, `context`, `brief` and `howToTest` — is Markdown,
drawn by the Board's own small renderer (`taskProse` in `packages/plugins/board/app/views/prose.tsx`): paragraphs, bullet
and numbered lists, inline `code`, bold, `[text](url)` links and a `&F12` task link. It has **no code-fence reading at
all** — the lines of a fenced block are read as ordinary lines (a paragraph, joined with spaces, or a list where a
line starts like a list item), and only an inline `` `span` `` is code — so an `fy-render` fence written in a task is
never an illustration and never a code block either; it reads as flattened text. The chat's richer reading belongs to Conversation
([fy-render.md](fy-render.md#where-a-block-renders-and-where-it-cannot)). The reference grammar's proof-before-link gate
([reference-standard.md](reference-standard.md)) is not run here either: this renderer links every well-formed
`&B`, `&F`, `&I` or `&C` id to its Board path without asking the daemon. The task detail reads top to bottom
as an agenda item does, with nothing folded:

1. the title, with the **summary** as one line under it, then the **Status** ([The task's Status](#the-tasks-status)) when
   it has one;
2. **premise** and **context** as two soft tinted blocks, each label above its points (the agenda item's own
   `Situation` and tokens); a repeated `--premise` / `--context` is one bullet each;
3. the owner's **ask**, verbatim, with its clarifications (the ask, clarifications, history notes and terms are Markdown too);
4. **How to test**: a list is drawn as numbered steps, each with a box the owner ticks as they go (on that screen
   only — a tick is a reminder, never a verdict). Steps keep the number they were written with (a list that
   starts at 4 reads 4, 5, 6); a heading or a paragraph set apart between steps is a sub-heading above the steps
   that follow, and text before the first step is the lead. The task draws no answer of its own: a task waiting to
   be tested is answered on its agenda ([Done and Not good](#done-and-not-good));
5. the **brief**, then the **terms** — and each term is also a dotted tap tip wherever the task's text uses it (every use; Conversation's prose view draws it, so with Conversation off, or while its view loads, the text shows no marks and the Terms table lists them; see [hypermedia.md](hypermedia.md)).

A good How to test says where to go, what to do and what the owner should see, on which machine and version:

```markdown
On the Mac, once it runs v4.157:

1. Open the Inbox and tap the task's "Try it" ask.
2. Follow How to test, and tick each step as you check it.
3. You should see Done and Not good right under the steps.
```

The kanban task face shows the summary as one truncated line under the title (not in the side pane, which keeps
one short line), a small **How to test** marker when the task has one, and a quiet **no test steps** on a task in a
`verify` lane that has none, so a missing one stands out to the lead.

`fy task create` and `fy task edit` take `--how-to-test <md>` or `--how-to-test-file <path>`; any ferret that may
edit the task may write it (it is not a re-plan), and so may a sub-ferret on the task it holds, as it writes the
task's `status` ([The task's Status](#the-tasks-status)).

## The task's Status

The owner (2026-11-04): _"task content should have well formatted status updates too -- what is happening to the task,
what has been implemented. sub-ferrets and ferrets should update them!"_ A task's notes are its history, appended one
line at a time, so the latest state is scattered across them. **`status` is the task's current state, in one place,
kept current** — the task's answer to "what's the sitrep?".

**Its shape is fixed: three parts**, so every task reads the same and every surface draws it the same way. On the wire
`status` is an object, each part Markdown (`MAX_BOARD_STATUS_PART_LENGTH` each); all three are required strings and
`''` is allowed; the whole field **absent** means the task has no status yet (every task stored before it existed):

| Part        | Holds                                                              |
| ----------- | ------------------------------------------------------------------ |
| `now`       | what is happening on the task at this moment, one or two lines     |
| `doneSoFar` | what is implemented, one bullet each, with the PR link where there |
| `next`      | what comes after, in order                                         |

```yaml
status:
  now: Writing the daemon route; the protocol field is in.
  doneSoFar: |
    - Protocol field `status` (https://github.com/kirinnee/ferretry/pull/321)
    - Design in docs/board.md
  next: |
    1. CLI `fy task edit --status-now`.
    2. PWA task view.
```

**Read it whole, then rewrite what is stale.** It is an ordinary editable field (`BoardEditableField` `status`).
An edit names **the parts it replaces** (`status: { now }`, or all three); each part it leaves out keeps the task's,
and a task with no status yet starts from empty parts. **The daemon merges the parts in the task's own write**, so a
holder rewriting Now while its lead rewrites Done so far never undoes the other. `fy task edit <id>` takes
`--status-now <md>`, `--status-done <md>` and `--status-next <md>`, each sending that one part, and
`--status-file <path>` with all three as YAML or JSON (`-` reads stdin; a part the file leaves out is empty, and a flag
beside it replaces its part). At each step the ferret reads the task (`fy task show <id>`) and rewrites every part
that is out of date, the title and summary included, so nothing on the task is stale. The edit records a
`field-edited` event naming `status`, never its text — the history says when it changed, and `status` says what it
is. A part is cleared by writing it empty (`--status-next ""`); the field itself is never removed. Notes stay the
history: `fy task note` is still how a ferret records a step, a finding or a decision as it happens.

**Who writes it.** The task's ferrets, at each step that changes the answer: the lead on its own tasks, and **the
task's current holder** (assignee, else owner) — a sub-ferret included — on its own task. A sub-ferret's edit may name
only `status` and `howToTest` ([Sub-ferrets](#sub-ferrets-no-moves-only-reports)); any other field in the same edit is
refused whole, as before. The daemon never writes it: a daemon-made lane move, a PR fact or a release leaves `status`
alone, because only the ferret knows what the work is doing; the lane already says where it is.

**Where it reads.**

- The task detail draws it **first**, right under the title and the summary, under the label **Status**: **Now**,
  **Done so far** and **Next**, each drawn only when it has words ([How a task reads](#how-a-task-reads)). A task with
  no status draws nothing.
- `fy task show` prints it right after the header, before the ask, the same three labels.
- The work index reads it with the brief, so `fy search` finds a task by what it is doing now.
- A YAML or JSON patch of a task sends `status` parts by key (`now`, `doneSoFar`, `next`), merged as an edit's are;
  a part is cleared by writing it empty. A sub-ferret's patch follows the same holder rule.

## Public and private tasks

**Public tasks are the ones the owner asked for. Private tasks are the ferrets' bookkeeping**, sub-tasks and helper
tasks included. The board shows public tasks by default; the rest are one switch away. A public task stays linked
to its PRs and its approval exactly as any task is: visibility only decides whether the board lists it.

**How a ferret uses this.** The board has to answer the owner's "What's the current status of all the things I asked you to do?"
("what's the sitrep?"), and that question is how a ferret decides whether a task is public. A task for the owner's ask is
**top-level**: no `--parent`, no `--private`, because a sub-task is private and a ferret cannot make it public. `--parent` and
`--private` are for the ferret's own bookkeeping only. Related work is named in the task's `--context`, not by grouping the
asks under a parent. The Board prompt teaches it in one sentence, `fy task create --help` says it on `--parent` and in its rule,
and `fy task create --parent … --ask …` (without `--public`) prints one line: `this task will be private (a sub-task); drop --parent so the owner sees it`.

A task stores `visibility: public | private` and `visibilitySource: default | chosen`. A task stored before the field
reads through one pure, total function, `cardVisibility` (`packages/daemon/src/lib/board/visibility.ts`): **public** when
a person asked for it and it has no parent, **private** otherwise (an agent's task, a sub-task).

**A default is retryable; a choice is final.** `default` means the daemon derived it from the facts it had, `chosen`
means someone set it (`--private` / `--public` on create, `fy task edit --visibility`, the app). Boot stores the
default on every task whose asker is settled (`backfillVisibility`; idempotent, writes no history). A task whose asker
is still a guess (`backfillAskedBy` could not read the owner's words) is left alone for a later boot, and a stored
`default` is derived again whenever the asker is settled later, so a first-boot failure never freezes a person's ask
private. A `chosen` visibility is never touched by any of this. A new task gets the default unless the caller chose,
and is repaired the same way.

**A choice equal to the default is still a choice.** `fy task edit … --visibility private` on a task that already
reads private (nobody has chosen yet) records `chosen`, so a later repair of the default cannot turn it public; it is
refused as "already private" only once that choice is on the task. **A ferret's choice to hide a task is judged on
who asked for it, settled strictly:** on create (`--private`) and on edit, the daemon reads the owner's words again
and requires complete reads of the queue, send ledger, lineage and turn documents (including any author files).
An unreadable record answers unavailable and writes nothing. Strict reads bypass the turn cache, so an earlier
partial read cannot authorize hiding. Ordinary creates and boot backfills still use the readable records; the owner
is never held up by that lookup.

| Who                                             | May                                                                                                             |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| The owner                                       | set any task, public or private, including a sub-task public                                                    |
| A ferret that owns the task, or a lead above it | set a task an agent asked for, either way                                                                       |
| A ferret                                        | not make a task a person asked for private (it must never hide the owner's ask), and not make a sub-task public |
| Anyone else, a sub-ferret                       | change nothing                                                                                                  |

The daemon enforces this (`visibilityVerdict`) on create, on `fy task edit --visibility` and on a **reparent** (moving a
public top-level task under another makes it a sub-task, so a ferret is refused unless the owner does it; a ferret
cannot hide a person-asked task by moving it under another either), and answers `forbidden` with who could. A change
is recorded on the task as a note. `fy task edit --title … --visibility …` is **one** daemon mutation with one result:
the visibility rides in the edit action, so a refused or unsupported visibility (an older daemon rejects the unknown
field) leaves the text unedited. A caller off this host, a relayed phone included, is
never the owner on the strength of arriving at loopback: it is governed like any remote caller
([grants.md](grants.md)).

**What a reader sees.**

- `fy board` lists public tasks. `--private` lists the private ones and `--all` both. A board scoped to one ferret
  (`--mine`, `--ferret`) is that ferret's own work, so it shows both kinds unless `--private` is given.
- `GET /v1/board` takes `visibility=public|private|all`. **Without it the daemon answers `all`**, so an app or
  script from before this change never loses a task. The CLI asks for `public` explicitly.
- The app asks for everything and hides private tasks itself, so it keeps working on a daemon of any age. A task
  carries `visibility` on the wire when the daemon stores it; the app reads that, and for a daemon that predates the
  field falls back to the old ferret-task rule (`isFerretCard`).
- A daemon that serves the filter says so: `GET /v1/health` lists the feature `board.visibility.1`. The CLI reads
  the tasks instead of the feature: if it asked for public tasks and none of them declares a visibility, it prints
  that the daemon predates public and private tasks, shows everything, and names `daemon update`.

**On the Board** (Kanban, List, Tree, Dependencies, Archive) public tasks show by default and the **Show private**
toggle brings the rest back, each private task under its `humanParent` where it has one. On a desktop the toggle sits
in the filter bar; on a phone it is in the Filters sheet. The choice is remembered **per device** in
`localStorage` (`fy-board-private-v1`); storage that is missing or throws just means the default (off). The URL
parameter `agents` still overrides it for that view: `agents=1` shows private tasks and `agents=0` hides them, so a
saved link keeps working. **Show private replaces the old "Ferret tasks" filter**: same switch, same URL parameter,
now driven by the stored visibility. Choosing a ferret or an activity shows private tasks, because a sub-ferret's own
task is a sub-task. While they are hidden, private tasks are in no lane, overview or Home count.

**Known gap.** The admin token stands in for the owner, so a ferret that holds it could make a person-asked task
private. This is the same stand-in the rest of the board gives the admin token, and no other caller can do it.

## Human and agent tasks

For an older daemon, a **ferret task** is one the daemon says is an agent's (`origin: agent`, and
`askedBy` is not `person`), or a sub-task that no person asked for. A top-level `origin: human` task stays on the board
even when `askedBy: agent`: no verbatim owner message matched its ask. The app reads that through one helper
(`taskAsker`), which goes by `askedBy` alone only for a daemon that sends no `origin`. A daemon that stores
`visibility` decides what is private by it; the rule above is what an older daemon leaves the app to use. `origin` is derived at read time by one pure rule, `cardOrigin` in
`packages/daemon/src/lib/board/origin.ts`, and never stored. A task is **human** when:

1. the owner made it (a paired device, the admin CLI; the Board page no longer has an "Add task", but a task an older
   app wrote carries the source `owner (board)`, which still counts);
2. its ask's source names the owner (`owner`, "owner via lead jaeda", "the owner (fy task reopen)"), whoever wrote
   it down; or
3. a ferret recorded it from a session the owner started: the source's `session:<id>`, else the recording ferret
   itself. Only the owner talks in such a session.

Everything else is **agent**: the task of a sub-ferret a lead started (`fy new`, or `fy start` from a ferret,
whose ask is `session:<lead>`), the daemon's own tasks (the board import's untriaged asks), and a task a
sub-ferret recorded from its own brief. Whether a session was started by a ferret is its `config.parent`, read once
per session per board read; a session this daemon cannot read counts as the owner's, so a task is never hidden on
a guess.

**A `fy new` task is never the owner's ask.** A sub-ferret's brief is a ferret's words, so the task the daemon writes for it (the ask
source `session:<lead>`, or `fy new` when the boundary recorded no lead, which happens when the caller held the admin token and named
no session) is stored `askedBy: agent`, therefore private, and reads `origin: agent` whatever it quotes. That is a rule of `decideAskedBy`: a task the
daemon wrote for a session (`createdBy` is the daemon, with a session) is `person` only when its source names the owner, which only the
owner's own New session writes. Without it a brief that repeated the owner's message made the helper's task the owner's public ask
(&F1092), and the boot-time re-decision kept it so.

The rule cannot tell a top-level ferret's own idea from the owner's words in that ferret's chat; both read as
human, which errs toward showing the owner a task. Both fields are optional on the wire: a daemon older than the
split sends neither, and the app then shows every task and no toggle.

### Tasks to test: a person asked

The Inbox's To test section and Answer quickly (on a machine without `agenda.card-asks.1`) list only the tasks a PERSON asked
for, so the owner is not flooded with the follow-ups their ferrets file for themselves. That is `askedBy` on a task
(`person` or `agent`), and the task STORES it: the daemon decides it once, when it creates the task, and never from
the request (the create body has no such field, so a caller cannot claim it). `decideAskedBy` in `origin.ts` says
`person` when any of these holds:

1. the owner's own app made it (an owner caller that is not on the admin token, which a ferret can hold too);
2. the ask's source names the owner (`owner (board)`, "owner via lead jaeda");
   (A task the daemon wrote for a started session skips the next step: the ferret's brief proves nothing about the owner's words.)
3. the ask's text matches words the OWNER said to the session it came from (`wordsSessionOf`: the session id the
   source names, in any form — `session:<id>`, `session <id>`, a turn document's path — else the recording ferret),
   whoever wrote the task down: a ferret on the admin token is stored as `owner` and the board import as `daemon`.

Anything else is `agent`, including every task whose session is unknown. The owner's words
(`adapters/board/session-owner-words.ts`) come from three records of that session:

- its queue, in any delivery state, whose messages say who sent them;
- its send ledger (`channel/sends.jsonl`), which records every send's sender (`senderKind`, `by`) and the turn it
  started, back to before the queue existed;
- every turn document (`turns/turn-NNN.md`) no send accounts for — a revive's, or one older than the ledger. One with
  an author file (`turn-NNN.by.json`) is the owner's only when that file says so. The first turn of a session a ferret
  started is that ferret's brief and is left out.

A message with no recorded author is the owner's unless it is wrapped as a ferret's (`[message from ferret …`), less
any paragraph that is Ferretry's own notice (a board or Warden notice, "CI is red", "has had no activity", a turn-end
check): a busy session is handed those in the same delivery as the owner's next message. An agenda answer
(`[answer to ^A…`, `[re ^A…`) is the owner's. What was read is kept per session and read again only when the
turns directory changes, so a lead with thousands of turns is not re-read for every task.

Two texts match on their letters and digits alone (case, spaces and punctuation ignored, so a full stop joining two
lines or a mended "yo uhelp" still matches) when one contains the other and the shorter has at least 24 characters, or
when the ask is pieces of the owner's messages joined by `...`, `…` or `/`, each piece found in one of them and the
longest at least 24 characters. **A paraphrase does not match**: a ferret that rewrites the owner's ask in its own words
gets an `agent` task, which is still on the Board.

Every boot decides again each task not already `person` (`BoardService.backfillAskedBy`): a task from before the
field, and a task stored `agent` from fewer of the owner's words than are read now. It uses the same rule except that a
stored creator of `owner` proves nothing (it reads that way for a ferret on the admin token), so it is the source and
the owner's messages that decide. It only ever adds `person` — a stored `person` may rest on a fact it cannot see again
(the owner's own app made the task) — and writes only a task it changes. The pass writes no history event and does not
touch the task's last-touched time, is idempotent, and a task it cannot settle is reported and tried again next boot. A view reads the stored value,
and falls back to the ask's source (`cardAskedBy`) only for a task not yet backfilled. A daemon older than the field
sends nothing and the app reads that as `agent`. The tasks left out are still on the Board, and each task shown names
its project beside its machine.

## Sub-tasks close themselves

A **sub-task** is a task with a parent: a ferret made it under a bigger task for one piece of work (one PR, one review,
one fix round). The owner tests the PARENT and never the sub-task, so a sub-task never waits for the owner and never
sits in Released. `isSubCard` (protocol) is the one test: `parent !== null`. The daemon closes it, in three
places, and always as the daemon (`auto`, with the trigger that caused it):

| When                                                                               | Reason in history                               | Where it is decided                  |
| ---------------------------------------------------------------------------------- | ----------------------------------------------- | ------------------------------------ |
| its PR merged or released, no PR open: where a top-level task would go to be tried | `sub-task shipped; the parent carries the test` | `reconcileFacts` (every PR update)   |
| its ferret signals done (`fy signal done`) and it has no PR open or merged         | `helper finished`                               | `BoardService.signalDone`            |
| it was handed to another ferret that has ended (gone two minutes) and it has no PR | `helper finished`                               | the board sweep (`closeEndedHelper`) |

A sub-task with a PR still **open** stays open, whoever signals. A sub-task the lead keeps for itself (assigned to its
own owner) is bookkeeping, not a helper: the sweep never closes it. The close goes to the lane set's Done lane, else its
first `closed` lane, and is not a verdict: it records nothing for the owner and asks nothing of them. On boot the daemon
also closes the sub-tasks that were already waiting in a verify lane from before this rule (`closeStrandedSubCards`,
idempotent).

**No task ask and no agenda item is ever raised for a sub-task** (`gateOf` returns nothing for one in a verify lane),
and a sub-task is never "awaiting the owner" in the app. The parent's roll-up (`rollup`) is unchanged by this: a closed
child counts under `closed`, so the parent still reads shipped, active or waiting from the children it has.

**On the Board** sub-tasks are private (unless a person asked for them and the owner made one public): hidden by default, with the
**Show private** toggle to bring them back (URL `agents=1`; on a phone it is in the Filters sheet). Choosing a ferret
or an activity shows them, because a sub-ferret's own task is a sub-task. While hidden they are in no lane and in none of the header counts (Active,
Stale, Orphaned), so a count and its tasks agree. They are always in the **parent's detail**, under
"Sub-tasks", open or closed. The Archive follows the same filter; the ferret's own Tasks tab always lists its tasks.

## A finished helper's task goes back to its lead

When the ferret a task is assigned to **ends** (it signalled done, was stopped, or completed) and the task is still open work, the daemon assigns the task back
to the nearest **live** ancestor of that ferret: the lead that started it, else that lead's lead, an ended one skipped. It happens as the daemon, on the board
sweep once the ferret has been gone the same two minutes a helper needs ([above](#sub-tasks-close-themselves)), and the task's history reads
`returned to <lead>: <ferret> finished` (the `assigned` event carries `returnedFrom`). It is journalled and pushed like every other automatic move; nobody is
asked and nobody is messaged. The task stays in its lane: only its assignee changes, so the lead sees it on its own tasks and decides.

The sub-task closes win, and the return takes what they leave:

| The task, when its ferret has ended                                  | What the daemon does                                         |
| -------------------------------------------------------------------- | ------------------------------------------------------------ |
| a sub-task handed to the ferret, no PR open or merged                | closes it: `helper finished` (the sweep, `closeEndedHelper`) |
| a sub-task whose PR merged or released                               | closes it: `sub-task shipped; the parent carries the test`   |
| a sub-task with a PR still **open**, in an active or review lane     | returns it to the nearest live lead                          |
| a top-level task a sub-ferret owns or was assigned, active or review | returns it to the nearest live lead                          |
| any task in a backlog, shipped, verify or closed lane, or dropped    | nothing: not work in flight                                  |
| no ancestor of the ferret is alive                                   | nothing: the task is **orphaned** and the Warden says so     |

A lead's own bookkeeping sub-task (assigned to its owner) is never closed or returned by this, and neither is a sub-task whose helper has no PR (it closes instead). The check runs again inside the task's write, against the stored task and a fresh read of the sessions the return rests on: if the ended ferret came back, the chosen lead ended or a nearer one is alive, the task moved, was reassigned, dropped or closed, or its PR closed so that the helper-finished close now applies, the return is declined and the next sweep plans or closes it afresh. The orphan alert ([Activity](#activity-and-staleness),
[who a board alert is for](#who-a-board-alert-is-for)) therefore fires only when nobody above the ended ferret is alive to take the task back.

**The return is atomic with the sessions it rests on.** A return rests on three facts about sessions: the ferret has ended, each ended session between it and the lead is still ended, and the lead is alive. The sweep names that line of sessions (the ferret, the ones above it, the lead; `lineageThrough`) and the commit takes the serial lane of every one of them at once (`DaemonStorage.holdSessions`, one claim of all the keys, so two holds cannot wait on each other and a queued exclusive pass cannot wait on a hold that waits on it). Only after the hold is taken are those sessions read again, from the files, and only those, never the fleet; the decision is made on that read and the task is written while the hold is still taken. The lane is the one every write of a session's status goes through (a stop, a completion, a resume, the pane's exit, a turn change), so such a write either landed before the read, and the return declines or follows the lead up, or it waits for the task to land and the return is ordered BEFORE it. Nothing is handed to an ended or unrelated session on any interleaving of those. The journal and the notices of the move run after the hold is released. The sweep's earlier whole-fleet roster only plans; it never decides.

Declared GAPs of the return's atomicity:

- **A transition decided but not yet written is ordered after the return.** A stop that has killed the pane and not yet recorded `stopped` still reads as alive, so the task can reach a lead a moment before its end lands. The lead's end then makes the task the lead's ended task, and the next sweep returns it one lead further up; the task is never lost, and never handed to somebody that had already ended when it was written.
- **Only writes through the daemon take the lane.** A hand edit of a session's state document, or a session ended by the host outside the daemon's knowledge, is seen by the next read and not held back.
- **A task written by something other than the sweep is not covered.** A lead's own `fy task assign` runs under the task's lock only; whether the person it names is alive is a fact of that request, not of this guarantee.

## Authority

Who may write a task follows from the task itself and from the lineage of the session asking; there are no roles to
grant. This replaced the old `task-boards` access list. The code is `packages/daemon/src/lib/board/authority.ts`.

| Standing        | Who                                                               | May                                                                                                                             |
| --------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `owner-human`   | the owner: loopback, or a device the `fleet` grant let in         | everything, including owner gates and dependency overrides                                                                      |
|                 | (on the admin token it is recorded as `admin-token`)              |                                                                                                                                 |
| `owner`         | the task's owner ferret                                           | the assignee's writes, plus re-plan                                                                                             |
|                 |                                                                   | and, on an INTERNAL task, passing its gates                                                                                     |
| `ancestor`      | a ferret above the task's OWNER in the `parent` chain of sessions | the same as the owner                                                                                                           |
| `assignee-lead` | a ferret above the task's ASSIGNEE, but not above its owner       | drop and reassign the task, nothing else: never a gate, a close or a re-plan                                                    |
| `assignee`      | the ferret doing it                                               | move, note, link, block, edit files, clarify, reopen, report an external trigger                                                |
| `daemon`        | the daemon's own automation                                       | trigger moves, link cache, refile, note (a withheld alert on a public ancestor), relocate a removed lane's tasks (never closed) |
| `reader`        | any other ferret                                                  | read; depend, but only from its own task                                                                                        |

**A lead plans its whole subtree.** A task is in a ferret's subtree when the ferret asking owns it, or started, directly or through a chain of leads, the task's owner or its assignee (a returned task, owned and held by a middle lead, is still in that lead's subtree). So a lead may drop or assign a task owned by its grandchild, and one assigned to a descendant but owned by another party (a task its subtree was
handed), as an `assignee-lead`. That reach stops at drop and reassign: the owner ferret's gates and its re-plan belong to the owner's own lineage (`ancestor`), so a lead that only reaches a task through its assignee cannot pass or close an internal task owned by somebody else. A task outside the subtree is a `reader`'s: a sideways sibling, a cousin or a stranger can plan nothing there. This holds for a sub-ferret that leads a
subtree of its own too: the sub-ferret limit refuses its `drop` and `assign` only outside its subtree.

### Claiming a task your lead holds

`fy task claim <id>` is the reverse of handing down: a ferret takes the assignment of a task whose **current holder** (its
assignee, else its owner) is one of the claimer's OWN ancestors. It exists because a lead that starts a helper on a
task it holds, or hands it a task, otherwise gets "please assign &F121 to me, I can't move or link it (forbidden)" and spends
a turn on each. It is a narrow lineage rule, not a standing: the daemon reads the claimer from the credential and the lineage from
the session registry, the request carries no argument, and a refusal changes nothing.

| The task is held by                                                     | `claim`                                                                                                  |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| the claimer's parent or any higher ancestor                             | assigned to the claimer, journaled `claimed by <ferret> from <lead>`                                     |
| a lead's assignee (a middle ferret, an ancestor)                        | the same: whoever owns the task, the holder is what counts                                               |
| an ancestor, though the claimer OWNS the task (it assigned the task up) | the same: ownership does not matter, the holder is an ancestor                                           |
| a sibling, a cousin, any ferret outside the lineage                     | refused: "…held by <ferret>… ask your lead". A shared lead that OWNS the task does not make it claimable |
| the claimer already                                                     | refused: "already yours"                                                                                 |
| nobody but the claimer, which owns it and assigned it to a non-ancestor | refused: "you own it": take it back with `fy task assign <id> <you>`                                     |
| the owner (a person) or the daemon is the CALLER                        | refused: `claim` is a ferret's; they `assign`                                                            |

A person and the daemon are caller kinds, never task holders: a task's owner and assignee are session ids under the current schema, so
"a task the owner holds" is a task assigned to a ferret the person started, and it is claimable like any other ferret's task.

Claiming makes the claimer the task's **holder**, and nothing more. The holder may `note`; `link` a PR, branch, commit or doc; `trigger`;
`focus`; `move` the task (a sub-ferret's move is judged in the write, against the current holder only: a task another ferret holds stays
refused, and the lane rules still apply: an owner gate or an unfinished dependency still holds it); and hand it down. It does **not** grant `drop`
(an assignee fails the drop authority, see the standings above), `edit`, `block`, `reparent`, `refile` or any other re-plan.
`fy start --task <id>` does the same for a NEW session: it assigns an existing task to the session being started under the same checks as
`fy new --task` (the caller must be allowed to hand that task down; the owner may take any existing task), makes no second task, and needs a prompt.
**The handover is not best effort.** The task must exist, be open work (a dropped or closed task is refused up front) and the session an ordinary
ferret (a miner, guide builder or warden takes no task); all of it is judged before a session is written. The assignment itself is one write that
re-judges the task, so a task dropped, closed or reassigned after that check is refused there: the new session is stopped with the reason, the task is
left as it was, and the start answers `card_refused`. Nothing launches on a task it was not given.

Re-plan means retitle, rewrite the brief, reassign, drop and reorder. The one re-plan write an `assignee` has is handing the task DOWN: it may assign it to one of its own descendants (`fy new --task`, `fy task assign <child>`), recorded as "handed down by" the assignee; never sideways, upward or to nobody. A sub-ferret that is the assignee may do it too: it is the one reassign the sub-ferret limit lets through. A ferret never moves a task on out of a gate
or past one (a lane whose stage is a gate, owner-gated or a `verify` lane), and only the owner closes — except on an internal task, whose owner ferret and its leads pass its gates
and close it ([Tasks show progress](#tasks-show-progress-their-asks-ride-the-agenda)), and a sub-task, which the daemon closes when its work
ships or its helper finishes ([Sub-tasks close themselves](#sub-tasks-close-themselves)). A ferret's change to a project's lanes waits for the owner
([above](#a-ferrets-lane-change-waits-for-the-owner)). Reaching the routes at all is a `fleet` capability matter for a caller
who is not on this host ([grants.md](grants.md)).

### An orphaned task is adopted

A task is **orphaned** when its owner ferret AND its assignee have both ended. Nobody left holds it, and the standings above give
the owner alone a say over it, so a task the owner never asked for sat there until they assigned or closed it by hand ("don't
drop it, assign someone to it!"). `fy task adopt <id> [--reason <why>]` lets a live lead take it instead. The daemon judges every
condition itself, in the task's write, from the session roster: the request names nobody, and a refusal changes nothing. The write
runs inside a hold on the owner ferret, the assignee and the adopter, and judges them on a roster read after the hold was taken, so
none of them can end or resume between that read and the task landing. Where no hold can be taken, nothing is adopted.

| Condition                                                                                                           | Refused as                                       |
| ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| the caller is a ferret (the owner and the daemon `assign`)                                                          | "adopt is a ferret's"                            |
| the task is open work (not dropped, not in a closed lane)                                                           | "is dropped" / "is closed: nothing to adopt"     |
| the owner ferret and the assignee are both ended (a session the daemon cannot read is NOT ended)                    | "is not orphaned: <ferret> has not ended"        |
| the caller is alive                                                                                                 | "only a live ferret may adopt"                   |
| the caller is a lead, not a sub-ferret: its configuration was read and says it was started by nobody (else refused) | "only a lead may adopt" / the sub-ferret refusal |
| the caller works on the task's own board (the same machine is implied: a task is local to its daemon)               | "is on another board than the one you work on"   |
| the daemon can read which ferrets are alive                                                                         | "cannot be shown to be orphaned"                 |

An adoption makes the caller the task's **owner ferret and assignee**, in one write, and journals it as an `assigned` event carrying
`adopted: { from: <the ended owner ferret>, reason }` (read as "adopted by <ferret> from <ferret>, whose ferrets ended: <reason>").
`reason` is the lead's own words, else "owner ferret X and assignee Y ended". From then on the adopter is judged as an owner
ferret: it may `assign`, `drop`, `edit` and re-plan the task like any other. **Nothing else about the task's authority changes.**
A task a person asked for (`askedBy: person`, public) still closes only through the owner's agenda answer; an internal task
(a ferret's own errand, private) is closed by its owner ferret, which after an adoption is the adopter. So "orphaned and
private" is the case a lead can close.

## Done and Not good

**A task has no owner buttons** (the owner, 2026-11-04: _"TASK no longer have user interactivity anymore! agenda tracks
all those and are the one request user to test so it can move it. the board is almost fully autonomous!"_). The Board's
surfaces — the Kanban task, the Table row, the side pane and the task detail — draw the task's state (its lane, its
Status, its How to test) and no answer. The owner answers a task only on its agenda: the task ask
([below](#tasks-show-progress-their-asks-ride-the-agenda)) on the Inbox deck, a to-test row in the Inbox list and the
Answer-quickly run, which move the task.

### The owner's Board is read-only

The Board page and the task view are for **reading**. The owner has no hand control on them (the owner, 2026-11-04, on
!A358: _"Remove them all"_). Gone from the PWA — the Kanban, Table, Tree, Dependencies and Archive views, the per-chat
Tasks tab (side and expanded), and the task drawer / phone task page:

- the lane pill dropdown ("Review/CI ▾") and every "Move to…" menu — the task ⋯ menu, the drawer's lane menu — and
  **drag-and-drop between lanes**, including the "Done" drop target; the lane is now plain text or a badge;
- **Add dependency** and the × on a dependency chip (the chips stay, and open the other task);
- the **"Comment to <ferret>…" box** — the owner talks to a ferret in its own chat, which the task's **Open chat** opens;
- the drawer's **⋯ More actions** menu: Move to…, **Reparent…** and **Drop…**;
- the **Add task** button (header and phone floating button) and its new-task form, and the **Lanes ✎** links to the
  lane editor (the editor itself stays at the project's page).

Tasks stay fully readable: the lane, the Status, links, history, sub-tasks, dependencies and the agenda asks — each ask
is a link that opens its item in the ferret's chat, with no answer buttons. What stays, because it reads or navigates
and writes to no task: **Open chat**, **Copy link**, **Add to chat** (puts the task's `&F18` in that chat's draft), the
view switches, the filters, **Show private**, the scope toggle, the theme switch, and the ticks on How to test steps
(a reading aid on that screen only, never saved). The daemon routes and the `fy` commands that make, move, link, edit, reparent,
drop and comment on a task are unchanged: ferrets and the CLI still use them, and the owner's only way to move a task is
to answer where it asks, in the agenda.

The owner's two answers about a task, on the agenda surfaces:

- **Done** moves the task to the project's Closed lane, and its ferret is told in one plain line.
- **Not good** opens the chat's own composer, detached from any chat: the words, plus any images or files, with the
  same mic, Enter to send and Shift+Enter for a new line. What is typed is kept nowhere — never the ferret's chat draft,
  never queued as a message — and the box is as wide as the column it sits in (under the Inbox deck's item it takes the
  item's own inset; one rule in `board.css` and `agenda-inbox.css`, one component for the Board, a to-test row, the
  Answer-quickly run and the Inbox deck). It is the owner's move back, so it
  is a reopen: the task goes back to the rework lane, the words are added to its clarifications, and the
  ferret is sent them through its queue as the owner. The `reopened` history event names the files, so the
  task reads "reopened Released → Implement … with 2 images".

Where the box opens is one rule too: **inline, directly under the task it answers, at the task's exact width** — under the
Inbox deck's item, under a to-test row in the Inbox list and in the Answer-quickly run (no sheet, no popup over the page).
It ends at the field: a
detached composer draws no empty status row under it, and its placeholder is short enough for a phone (`What went wrong?`).

The files travel as ordinary chat attachments. The app uploads them to the task's ferret (its assignee, else
its owner ferret) through the session attachment route, then names them on the move (`attachments: { from,
ids }`). The daemon refuses files from anyone but the owner, files in any other session, and files on a move
that sends nothing back. Whichever ferret the reopen reaches gets a copy in its own session; if the copy
fails, the line still lands with a sentence saying the files did not. A daemon reports
`board.reopen.attachments.1` on `GET /v1/health` when it takes files; the app offers attaching only there.

The upload rides the same carrier as every other call to that machine (the router's fetch), because a paired
device holds no bearer value: the device key that opened the session is the credential, and a request sent over
the raw network reaches the daemon as nobody and is refused `401 unauthorized`. The session attachment store
keeps files by session id and does not require the session to be running, so a task whose ferret has stopped or
finished still takes files; they wait in that session until the reopen carries them to whichever ferret it
reaches. A `401 unauthorized` on an upload reads "pair it again from Settings", not the bare word.

While a move is in flight, the pressed button shows a spinner and both answers are disabled; a refusal is
shown next to them.

## Tasks show progress; their asks ride the agenda

A task never asks the owner itself, and no lane means "waiting on you". Lanes show where the work is. When the work
needs the owner — a plan to approve (Plan/Design's **OK to build**) or a release to try (Released's **Done / Not
good**) — the daemon puts a **task ask** on the agenda that carries the task, with the task's How to test, and the
owner answers it there ([agenda.md](agenda.md#task-asks) has the wire). The code is `GateItems`
(`packages/daemon/src/lib/board/gate-items.ts`); the pure half is `gate-policy.ts` and `agenda/task-asks.ts`.

Internally the lane's stage is still a **gate** (`laneStage` in `@ferretry/protocol`): it is what makes the daemon put
a task ask, and what refuses a ferret's move past it. A lane stored without a stage reads with one.

**Attaching.** After every committed write of a task, by any path — a move, a trigger, PR facts, a refile,
`fy signal done`, a lane edit's relocation — a task the owner asked for (external, below) that sits in a gate lane
has its ask on exactly ONE open agenda, found in this order:

1. an open agenda that already **carries the task**: it is about the task (`task`, or a task a merge brought in), or it
   carries one of the task's asks;
2. else an open agenda that carries its **parent task**;
3. else a **new agenda** named after the task, raised by the daemon on behalf of the task's ferret on its **agenda home**
   (the assignee's, else the owner ferret's; [agenda.md](agenda.md#the-agenda-home)), `sourceRef` `card-agenda:<task>`,
   stage `test` or `plan`. Its own ask is only a reply; the task ask's buttons move the task.

Of several candidates, the one on the task's ferret's home wins, then one on the owner's turn, then the newest. A
ferret's item that the daemon acts on (an input, a held configuration change, a plan) never carries one. The
ask is named `gate:<task>:<lane>:<entry>`, where `entry` is the history `seq` of the event that put the task there:
the same entry is restated in place (a renamed lane, new steps), never asked twice, and an ask the owner answered —
or that was still open when the owner closed its agenda (Not needed) — is never asked again. At boot every task
already at a gate gets its ask once, in the background. The daemon never raises a standalone gate item.

**It wakes the agenda.** A new task ask puts its agenda in Needs you, fresh — even out of a snooze or a discussion,
because it is a blocker of its task — and it stays ONE entry in the unique queue, blockers first. Its ferret cannot
rest the agenda or mark it done while the ask is open: only the owner answers it.

**One agenda per machine, whoever has the task.** A task changes hands and its agenda stays where it is, so the agendas
that carry a task are looked for on **every** agenda that ever held an item about it (read once from every session at
boot, then kept as they are written). A second open copy of the same ask is withdrawn.

**Answering** is the owner's alone: at the machine (the admin token, recorded `admin-token` on the task) or from a
paired device the `fleet` grant lets use the board — exactly who could have moved the task on the Board. The task
moves FIRST, through `BoardService` as the owner, so authority, history and the done and reopen ladders are the
board's own; only a move that went through records the answer, and a refused move leaves the ask open with the
reason (`409 gate_not_moved`; `409 gate_moved_on` when the task left that gate). The answer is kept on the ask with a
receipt of everything it said, so an exact repeat (a lost response, a second tap) moves nothing again and comes back
unchanged, and the same choice with other words or files is refused.

**After the answer the agenda RESTS**, waiting on its ferret, and the ferret is told. The answer never closes it: the
ferret marks it done once nothing more is expected.

| Option outcome          | The task                                                                                                             |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `next`, `lane`, `close` | moves there, reason "<option> (from the Inbox)"; the ferret is told the owner's answer                               |
| `reopen-with-agenda`    | needs the owner's words (`400` without): reopened to the set's Not good lane as the owner's Not good is, the words a |
|                         | clarification sent to the ferret by the reopen ladder; the talk about the rework stays on the same agenda            |
| "Not yet"               | the extra answer of a gate with one option: the task stays and the ask stays open; words reach the ferret            |
| Not needed (dismiss)    | the owner closes the agenda: the task stays where it is, quietly, and that entry asks nothing again (`fleet` grant)  |

**Leaving.** A task that leaves the gate any other way — the owner's move on the Board, a drop, a refile — has its open
ask withdrawn quietly. If that was the last open ask, the agenda rests waiting on its ferret, or closes when it is the
daemon-opened task agenda with no conversation; a ferret's thread that carried it goes back to the turn the ask woke it out of
(the owner's, or the park, rest or wait it was in), unless it has moved on since. A Not good conversation raised before task asks
(`gate-followup:`) still closes by itself when the task next reaches a gate, unless it is still going with the owner or
now carries the ask.

**Only the owner passes a gate.** Their answer to its task ask, or their own move or report (and, on an internal task,
its owner ferret's or a lead's move, below). Every other path may bring a task INTO a gate and move it between
automatic stages, never out of one or past one: a ferret's `fy task move` (refused `owner-gate`, naming the lane),
a daemon trigger (`work.started`, a PR, a release — it stops in the first gate on its way, and the history says
"stopped at <lane>, which waits for the owner"), PR facts (they never pull a task back out of a gate for an open PR
either), `fy signal done` (held, or stopped at the gate) and a refile's facts. A refile by anyone else never lands a task
past a gate of the other board's variant: it stops in the first one on the way, and a lane named past one is refused;
and a task waiting at a gate lands at a gate of the same stage or earlier, never a later one; a dropped task is reopened by anyone else only where it was dropped, or earlier. Leaving a gate is
`needsOwner`'s and a gate on the way `gatesBetween`'s (`task-actions.ts`), both from each lane's stage
(`laneStage`), so a `verify` lane with no `ownerGate` is a gate too. A ferret may still move a task back out of a
gate, with a reason. A task's workflow never changes, so no variant can skip one.

**Lane changes.** A ferret's lane edit or proposal over a live set never goes live: it waits for the owner
([A ferret's lane change waits for the owner](#a-ferrets-lane-change-waits-for-the-owner)), and what it would do to a
gate (`laneGateProblems`, `@ferretry/protocol`) is what its Accept task and the lane editor say: remove a gate lane,
make it automatic, drop its `ownerGate`, move it among the lanes a variant walks, let a variant skip it, rewire its
options, or send tasks into a closed lane, into a new lane, or past a gate of the new layout.

**Answers, one at a time.** Answers to one task take turns, and each move is written only if the task still sits in
that gate by the entry the ask names. The owner's bare done on an agenda with an open task ask is refused: they
answer the ask or say Not needed. Clearing the agent ferrets' backlog and the duplicate sweep never close an agenda
that carries a task ask.

**A PR opened while the task waits.** The task stays at the gate; a task agenda says so in its context ("A new PR is
open for this task: <url>"), so the owner waits or says Not good. Done while it is open closes the task as usual.

**Nobody else answers.** A ferret, a lead over its sub-ferret (`overSubFerret`) and the daemon's other producers are
refused every verb that would answer, rest or close an agenda's open task ask; a raise that carries `cardAsks`, a
`gate`, a `gate:` or `card-agenda:` reference, or a discussion start is the daemon's alone. Only the daemon writes a
task ask (the state machine's `card-ask` command), and it records an answer only after the owner's check passed and
the task moved.

**Notifications.** A task ask buzzes the phone once, when it is put on its agenda, and that agenda is left out of
a stop's push only while its sole open items are task asks ([notifications.md](notifications.md#when-the-phone-buzzes)). A daemon that puts task asks lists
`agenda.card-asks.1` on `GET /v1/health`.

**Tasks carry no "waiting on you".** `waitingOnOwner`, the activity `waiting`, the `toTest` and `waitingOnYou` counts
and the `to_test` and `waiting_on_you` filters are deprecated, and the app draws none of them (no board pills, no badge on the Board tab): the daemon sends `waitingOnOwner: []` and both counts as
0, never derives `waiting`, and the two filters match no task, so an app that predates task asks still reads the board.
`fy board` shows none of them, and a task's detail lists the agendas that carry it.

**Internal tasks.** A task that is positively a ferret's own errand never asks, never buzzes and is not in the Inbox.
Only what the daemon recorded decides it, never what a ferret wrote: the daemon made the task (`createdBy`
`daemon`: a board import, or the task `fy new` makes for a sub-ferret — written by that start alone, kept by every
hand-over, refile and reopen), or the session that wrote it was started by a ferret (a sub-lead's own task); AND no
person asked for it (`askedBy` is not `person`). Anything else — a top-level ferret's `fy task create`, whatever its
ask's source says; a lineage that could not be read — is EXTERNAL. One function decides it for the task asks and for
who passes the gate alike (`BoardService.audienceOf`, `cardAudience` in `origin.ts`), so an external task at a gate
always has its ask, and an internal one always has someone who may pass it. By design a lead's `fy new` sub-task is internal even when the lead is top-level: the owner's own session task
stays external and gated, so the owner still passes the gate that matters. An imported legacy task that recorded no
creator is read as the owner's. A sub-task never asks at a lane the owner tries things in: the owner tests the parent.

| Standing             | External task's gate | Internal task's gate |
| -------------------- | -------------------- | -------------------- |
| `owner-human`        | passes               | passes               |
| `owner`, `ancestor`  | refused              | passes               |
| `assignee`, `reader` | refused              | refused              |
| `daemon`             | PR facts only        | PR facts only        |

**The migration.** Agendas are read into task asks, read-time and losslessly ([agenda.md](agenda.md#task-asks)): an
open gate item becomes its task's agenda (same id, history, snooze and turn), or puts its ask on the task's open thread
and closes saying where it went; a thread's old `gateAttached` becomes its task ask. Answered gate items keep their
receipt. Stored lane sets are renamed as progress at boot: a lane still named as the template named it
("Released · to test", "To test") becomes "Released" or "Ready to try", and the template's Plan/Design and Review are
no longer drawn as the owner's action. A lane the owner renamed keeps its name; no task moves.

**GAPS.** Every guarantee here holds against a ferret on its own session credential. The admin token with no session
(an older `fy`, `fy --as-owner`) still has the owner's authority and is only RECORDED as `admin-token`
([The board is opt-in](#the-board-is-opt-in), &F291). A Not good takes files only on a machine that reports
`agenda.gate.attachments.1`. An app that predates task asks answers the ask `gateAttached` shows and names none: a
answer with the same receipt given in the last two minutes, or in the two minutes after the shown ask took another one's place, is never
applied to another ask on that agenda (`409 gate_moved_on`); with no ask left to show, an exact repeat comes back unchanged. The app now names the ask. An answered ask is remembered only as long as the agenda keeps it
(the newest 16 answered asks of an open agenda, `MAX_AGENDA_RESOLUTIONS` closed agendas).

## Activity and staleness

Activity is attributed to a session's focus task (`config.focusTask`, set by `fy task focus` and by creating a
task). The first state that applies wins:

| State      | When                                                                                                                                                                           |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `active`   | an attributed session is working now                                                                                                                                           |
| `orphaned` | its ferrets are gone while the task sits in an active or review lane, and no lead above them is alive ([returned to its lead](#a-finished-helpers-task-goes-back-to-its-lead)) |
| `idle`     | blocked, waiting on another task, or its agenda carries its open task ask: someone else's clock, never stale (`waiting` is deprecated, never derived)                          |
| `stale`    | idle past its lane's `staleAfter`                                                                                                                                              |
| `idle`     | none of the above                                                                                                                                                              |

A lane without its own `staleAfter` uses the category default: backlog 3 days, active 2 hours, review 24 hours,
shipped 3 days. Verify and closed never go stale. An unassigned child task still in a backlog lane is nobody's work yet, so it
never keeps its parent from being `orphaned`; an assigned or started child does.

The **sweep** (`packages/daemon/src/lib/board/sweep.ts`) ticks on its own and does three things. It closes a helper whose ferret ended and hands any other task of an ended ferret back to its lead ([above](#a-finished-helpers-task-goes-back-to-its-lead)). It nudges the ferret
of a stale task ([who a board alert is for](#who-a-board-alert-is-for)), at most once per task per `staleAfter`
however the recipient changes, never one that declared a wait, never for a task that is blocked or whose ask is open.
It also queues quiet events: a child's move, block, drop or new blocking ask goes to its lead, and `&F20 unblocked`
goes to a dependent's assignee. Quiet events ride the next message and never start a turn
([ferret-messages.md](ferret-messages.md#board-events-that-ride-the-next-message)). The first sight of a task is a
baseline, not news.

### Who a board alert is for

The board raises three alerts that ask a task's people to act: a **stale** task, a **red CI** on a linked PR, and a PR
**closed unmerged**. They used to go to the session that made the task, which is usually the owner's interactive chat
even when a lead was doing the work. Now one function, `noticeRecipient`
(`packages/daemon/src/lib/board/notice-route.ts`), picks the session from the task and one roster read:

1. the task's **assignee** (its owner when unassigned), while it is alive;
2. else the **nearest live lead above the assignee** (`config.parent`, walked up);
3. else the task's **owner** (its creator by default), and then the owner's leads, ONLY when nobody in that line is alive;
4. an **interactive** session (the owner's own chat) only when no automatic session is alive anywhere in that order.
   Such an alert is **never typed** into it: `BoardAlerts` (`packages/daemon/src/lib/board/alert-sends.ts`) reads the
   recipient's `config.mode` at the send, whichever way it was picked — this route, the fallback below, or a
   sub-ferret's lead standing in — and journals an interactive one's alert on it as `board.alert-withheld` with its
   words. A red CI or a PR closed unmerged on a **private** task is also written as a note on the task's **nearest
   public ancestor that is open on the default board** (`AlertSurface`, same file; "open" is the board's own
   `isOpenOnBoard`, so a dropped ancestor or one in a closed lane is walked past), so the default board shows it without
   a turn. Declared gap: a private task with no such ancestor — none public, or every public one archived — has no
   visible place for it (it is in the journal and the task's own history/PR facts),
   and a stale nudge is journalled only, because a note would count as its parent's activity. A mode that cannot be read
   (the send document is damaged) is not a reason to hold an alert back: it is sent as before. An automatic session gets every alert as before. Folding them into the
   owner's agenda is a declared GAP: the agenda is being redesigned, and a lead's turns are the cost this saves.

A session that declared `fy signal waiting` is never nudged, and nobody is nudged in its place. An assignee that
cannot be read (neither alive nor ended) gets the stale nudge withheld rather than passed to someone else. What is
raised and how often does not change: the stale throttle is per task, and CI-red and closed-unmerged fire once on the
change, so reassigning a task never repeats an alert. With nobody alive anywhere, a stale nudge is not
sent, and a PR alert goes where it went before routing existed (`alertFallback`), the send path reviving an ended
session: a **red CI** to the task's working ferret (its assignee, else its owner), a PR **closed unmerged** to the
task's owner; either way a sub-ferret's lead stands in for it. An assignee that is busy (thinking or running a
tool) is alive, so it is now nudged itself; it used to fall through to the owner. The go-ahead
(`&F20 can go ahead`) is not an alert and keeps going to the assignee's lead.

## Lanes follow PR facts

A task never sits behind its own PR. `laneFromFacts` (`packages/plugins/board/daemon/lib/board/lane-facts.ts`) is the one
owner of where PR facts put a task: all PRs merged and released is the `release.published` lane (Released · to
test; in a hand-made set that still has a `release.running` lane, that one once this machine runs the release), any
merged with none open is `pr.merged`, any open is `pr.opened` / `pr.ready`, and otherwise no opinion. It moves a
task FORWARD only, with no exception: an open PR beside a merged one changes nothing (it once pulled a shipped task
back to Review/CI three times in two hours, &F6753). A trigger fires on an EDGE — the link's cached state changed — and
never because a poll saw the same state again. A person's or ferret's **send-back** (a reopen, or a move to an earlier
lane) wins over a fact that happened before it. A forward move by hand, an owner passing a gate, and the refile when a
lane is removed win over nothing, so a task is never held behind its own PR. A merge from before the send-back is spent:
a release counts only for PRs merged after it. Facts are dated as GitHub dates them where it does: a merge by
`mergedAt`, a release by its `at`, and an open PR by `createdAt` when the poll RECONCILES; an EDGE of `pr.opened`,
`pr.ready` or `ci.green` is dated by the POLL that saw it, since GitHub does not date those, and an undated fact
counts as older. So a task sent back within one poll (about a minute, longer if the daemon was off) of a PR going ready
is moved forward again by that edge — a declared window, not a bug. A PR closed unmerged says nothing. Nor does a fact move a task out of Closed or a drop, or into a Closed lane in a set with a
`verify` lane. A fact never passes a gate: it moves a task into one and stops there, and it neither moves nor pulls back
a task waiting at one (Plan/Design, Released), whatever its PRs say
([Tasks show progress](#tasks-show-progress-their-asks-ride-the-agenda)).
The sweeps, the gates and the watcher walk the open tasks only: a closed task's view is derived when something asks for it, and the watcher stops watching a to-test task once every PR it links is final (a `shipped` task stays watched until the running version reaches its release).
The GitHub watcher reconciles every linked task on every poll, refile and `fy task link --pr` re-evaluate at once, and a
PR nobody has asked GitHub about is polled on the next tick. A task a person or ferret moved stays where it was put until a PR event newer
than that move. History names the fact; no move is ever typed into a chat
([ferret-messages.md](ferret-messages.md#what-the-board-types-into-a-chat)).

The watcher itself polls GitHub through the host's `gh` about once a minute while a repository has an open linked
PR, and every ten minutes otherwise, and after `gh` is missing or signed out. Every tick also re-reads each open task's lane set
and reconciles the task against it, PRs that can no longer change included, so a lane set that gains a lane (the
boot migrations) moves its tasks on the first tick after boot, with no call to GitHub.

A tick that writes many tasks costs by what it writes, not by the size of the board: each write judges its task by its neighbourhood (the
task, its parents, children and dependencies; never the whole open board), and the clash queue is settled ONCE per tick instead of once per
write, which read the whole open board once per task. The GitHub reads come first; the writes then run as ONE critical section
(`BoardService.githubBatch`: the board's dependency section, which every queue-dependent write takes), so no other write can be admitted
between the first cache write and the settle that stores its waits. A Work stage move into a stage that needs every wait cleared
(`work`, `built`, `proven`, `done`) takes the same section and, when a write there left the queue owed (the service's `pending` flag: a cache
write that moved what the queue judges, a settle that failed), settles FIRST and is refused `blocked-by` if the queue holds it back. The
ORDER keeps every wait a stored row before a stage move reads it: every changed task is written CACHE-ONLY first (it caches what GitHub said
and never moves a stage or runs a build check), the queue is settled ONCE and only when a write moved what it judges or a settle is owed (a
tick that moved nothing there reads the open board no more, a blocked build included), and only after a settle that SUCCEEDED does the watcher
ask the tasks that may build (a make task at work whose PRs are all merged and green), each on the live row its cache write answered. A build
that moves the queue settles it before the next is asked. A settle that fails runs no build check that tick and is owed: the next tick settles
again, whether or not it writes. Known cost: a build that moves the queue settles the whole board (a unit-scoped settle is a later perf item). A query asks about at most 50
PRs of a repository and a tick polls at most 8 repositories, so a tick POLLS at most 400 PRs; that is a query window, not a write cap (several
tasks may link one PR, and a cached lane move or a build writes without a poll). The perf rigs (`tests/perf/github`) answer only the PRs a query
names, as GitHub does.

## The `work` block: a task's stage, and the lane that follows it

A task may carry one optional `work` block (Work 5.0). It holds the facts the task model decides: `kind`
(`find-out`, `make`, `act`, `watch`), `stage`, `triage`, `discovery`, the current `spec` and the yes it holds, `priority`,
`emergency`, `deadline`, `milestones`, a live `proof`, `topic`, and the `starts` count (the scheduler's, E6). A task with a block is a feature: it keeps the old kind
`feature` and its `F…` id, and a block on any other kind is refused (a bug stored with no block stays valid).

- **A task stored before the block reads as an unmarked Work task, and nothing is written for it.** Its lane comes from the
  category of the lane it sits in: backlog is New, active and review are Doing, shipped is Built, verify is Proving,
  closed is Done, and a snooze that has not run out is Parked (the view takes the injected clock: at `until` the task is
  woken and reads as its lane says).
- **The stage is the one fact; the lane is derived** (`workLaneOf`): triage is New, discovery is Discovery, spec and plans
  are Spec, work is Ready (Doing while a ferret is assigned), built is Built (**Proving only while a live `proof` is on the
  block**: a built task that keeps the ferret that built it stays Built), proven, done, failed, dropped and superseded are
  Done, stalled is Ready, parked is Parked. The row's `lane`, `category` and `stage` columns and the body's `laneId` are
  written from it in the same write, so a lane page stays one indexed read.
- **Badges, not lanes:** a view carries `badges` (`blocked`, `stalled`, `needs-you`, `deadline`, `failed`, `superseded`,
  `dropped`) beside its `lane`.
- **The spec's text has its own table** (`work_specs`, keyed by the task id, written in the same mutation as the row). The
  row, a page, a lane, a ferret's tasks and a child read carry only the summary (`version`, `bytes`, `approved`); a point
  read of one task adds `markdown`, read in the SAME statement as the row (one snapshot), and a task whose summary and text
  are not one spec (another version, another size) is quarantined, never served apart. A write that changes the spec carries
  the new text; a write that carries a summary alone must name the size of the stored text, or it is refused.
- **A Work task's row has ONE byte maximum** (`MAX_TASK_ROW_BYTES`, 256 KiB, measured on the whole encoded row, everything but
  the spec text). It guards a single row's point read (the worker answers a read of at most 1 MiB) and always holds a full
  triage with its tracked list, whatever characters they use. It is NOT what keeps a page readable: the lane, child, ferret and
  find readers ask for their rows in as many statements as the worker's cap needs (`gatherRows`: on a `too-large` answer the
  batch is halved, down to one row, and carries on from the last row it holds), so rows keep their order, cursors and the outer
  page size however legacy and Work rows weigh together. A write over the maximum is refused with a sentence naming the
  largest part. An assumption's text is at most 80 characters. A task with no block keeps the sizes it was written under. Spec
  Markdown with an unpaired surrogate (ill-formed Unicode) is refused: stored, it would read back changed.
- **An effective topic reads up the whole parent chain** (one indexed read per level, a hard stop at 1000 levels, a loop means
  no topic), so a tree stored before the 64-level cap still gives its topic to its deepest task; the cap on NEW parents stays
  the transactional one. A project-lane relocation never moves a Work task (its lane is derived from its stage).
- **A Work task frees what waits on it from its Work facts, never from its display lane** (`workBlockerDone`, one decision
  for the dependency walk, the clash queue, the merge gate and the sweep's nudge). A **make** task is _shipped_ when a build
  is recorded (`milestones.builtAt`, or a stage only reached after a build: `built`, `proven`, `done`) and its stage is not `failed`, `dropped` or `superseded`; it is _released_ when it is
  shipped and a release is linked to it (a linked release ALONE: the project's own lanes never say a Work task was
  released). A **find-out, act or watch** task satisfies both at stage `done`. A task that ended
  without shipping never frees anything, and **holds nothing either**: in the merge gate and the clash queue a Work task at
  `failed`, `dropped` or `superseded` will never ship, so it does not hold another PR or claim back (what depends on it
  still waits). Tasks with no block keep the old lane rule. **A parked or stalled task is where it returns to**
  (`work.resumeTo`): one reading of its effective stage decides _approved_ (a stage from `plans` on), _built_ and _proven_, so
  a task parked after it was built stays shipped. Nothing writes `builtAt` or the approval yet (E2 does), so until then the stage is the only record.
- **The existing `drop` on a Work task writes stage `dropped`** (lane Done) beside the old `dropped` reason, so the
  response, the row and every listing agree. A task at a terminal stage (`done`, `superseded`, `dropped`) is finished for
  good and is refused with a sentence; `failed`, `proven`, `parked` and `stalled` may drop. A lane `move` or `reopen` of a Work task is refused: its lane follows its stage.
- **Topic** is the agenda item a task belongs to. It is stored on a top task only (indexed in the `topic` column); a child
  reads its top task's as `effectiveTopic`. A task that has a parent never stores one: the store clears it, so putting a task
  under another drops its own topic and lifting it out again does not bring it back. A change of topic or parent marks every
  task below it changed in the same transaction as the write, so delta readers fetch their new view (more than a delta carries
  is a `reset`). A topic is also read through an ARCHIVED ancestor: a whole-board or search read resolves missing ancestors by
  indexed reads and never lists them.
- **A task tree is at most 64 levels deep** (the walk every read of a task's ancestors makes). A write that puts a task, and
  what hangs below it, deeper is refused with a sentence saying so; it is checked when the parent changes, creates included.
  The check and the write are ONE worker transaction (a guard statement that changes no row when the tree is too deep), so
  two writes that would together make a tree too deep cannot both commit.
- **Assumptions have two caps, so Discovery always has room.** Triage raises at most 48 (`MAX_TRIAGE_ASSUMPTIONS`); the
  tracked list the block stores holds at most 64 (`MAX_ASSUMPTIONS`: triage's, then Discovery's), leaving 16 after a full
  triage. `trackAssumptions` and `addAssumptions` return a typed refusal when a list would pass 64, never a throw and never a cut.
- **The app draws the nine lanes** (New, Discovery, Spec, Ready, Doing, Built, Proving, Done, Parked) whenever every task of a
  project's board says its `lane`; an older daemon sends none, and its board is drawn from its own lane set as before. A task
  stands in the lane the daemon says (the app never works a lane out of a stage), and the lanes are the same on a laptop
  (columns, scrolling sideways) and a phone (a strip of lane chips with counts, one lane at a time). A task face names a
  Work task's kind and stage after its id, then its badges (`needs you`, `waiting for a slot` for a stalled task, `deadline`,
  `blocked`, and `failed`, `superseded`, `dropped` in Done). A lane page is read by a Work lane id too (`GET /v1/board/find?lane=doing`),
  because a Work task is stored under its Work lane, which no project's lane set names. The board shows no "Edit lanes" link;
  the lane editor stays at `?lanes=1` until it is retired. A lane header's number comes from the counts read
  (`GET /v1/board/counts`): `lanes` is what each STORED lane holds and `snoozed` is the share of it that is a snoozed old
  task (a snooze that holds at the injected clock, in the lane it was snoozed in, on a task with no `work`). Such a task
  stays stored under its old lane but reads as Parked, so the app adds `snoozed` to Parked and only the rest to the lane that
  old lane feeds, and Parked is read from every open old lane. The `snoozed` count reads `tasks_snoozed`, an index of only the
  snoozed tasks per project (a snooze naming the lane the task is stored in, public, live, not closed, no `work`; one appended
  schema statement, an expression over the body, so a task stored before it needs no backfill) and never walks the open set; a
  snooze that ends with no write still counts as Parked until the counts cache (30 s, keyed by the change counter) turns over.
  A lane the board's state filter hides counts as read and adds nothing; the counts ignore every other filter, so an unread
  lane shows the daemon's unfiltered number. A dropped task stays stored under the lane it was dropped from and reads as
  Done: while the state shows dropped tasks (`dropped`, `all`) a Done chip and "Show more" read every stored lane, and under
  `dropped` the counts (which leave dropped tasks out) add nothing to any lane, and a lane with another page marks Done.
- A `work` block that does not parse quarantines the task, like any other damaged field. Triage and stage moves write the
  block ([next section](#triage-and-stage-moves)); the spec is written by [its own three writes](#the-spec-and-its-yes).

### Triage and stage moves

Two writes give a task its Work shape and move it. Both call part A's rules and copy none of them
(`daemon/lib/work/stage-rules.ts`), and both go through the board's one task write, so a retried request id answers the
first write, the board's lane-move hook is asked of every lane change, and the change feed is told.

| Write                   | CLI                                        | Route                                 |
| ----------------------- | ------------------------------------------ | ------------------------------------- |
| write the triage record | `fy task triage <id> --kind … \| --file f` | `POST /v1/board/tasks/:taskId/triage` |
| move to another stage   | `fy task stage <id> <stage> [--reason]`    | `POST /v1/board/tasks/:taskId/stage`  |

- **Who may.** The board's own `move` standings: the owner, the task's owner ferret, a lead above it, and the ferret holding
  it. A helper never triages (that is its lead's call); it moves only a task it holds.
- **Triage** (`TriageRecordSchema`) gives a task with no block its first one: `kind`, stage `triage`, the record, and discovery's
  tracked assumption list started from triage's. It is written while the task stands at `triage` and refused past it (a change
  of mind is a new spec version), for a dropped task, a task in a closed lane, and a task that is not a feature (a bug, infra or
  chore keeps its lanes). The task **stays at `triage`**: the answer says where it goes next (`route`: `spec`, `discovery`,
  `scoping-with-owner` or `mitigate-first`, from `routeAfterTriage`), and the move is its own call.
  - **An emergency** (`mitigate-first`) makes an `act` child "Mitigate: …" marked emergency and urgent, and the parent waits
    on it. The child stores its origin (`work.origin`: a mitigation of the parent): its own triage **keeps the emergency** and
    **its kind (`act`)** whatever the record says and routes by clarity alone, so it never makes a mitigation of its own (one
    child, not a chain). The parent does not leave `triage` for `discovery` or the spec until that mitigation is **done**
    (mitigate first, then investigate): the hold is read from the ids stored on the PARENT (below) and the child's stored origin, so `undepend`, `reparent` and a build cannot release it.
  - **A vague task** (`scoping-with-owner`) makes a `find-out` child "Scope: …" whose brief names the inquiry `scoping`, owned
    by the same lead; the parent waits on it. The child stores its origin (a scoping of the parent) and stays a `find-out`; the
    parent neither records a `clear` discovery nor reaches the spec until that child is **done**.
  - **A hold is a recorded fact** (`daemon/lib/work/holds.ts`), never a dependency edge or the child's parent pointer: the
    mitigation and scoping children by the ids the triage stored on the parent's block (`work.made`, written by the same
    write that made them, kept only if the child's stored origin names the parent), a fanned-out discovery by the task ids stored
    in its outcome. Moving the child elsewhere (`reparent`) changes neither. Dropping the mitigation does release the emergency
    (declared: a dropped child never finishes), so `fy task drop` on it skips "mitigate first". A child that ended without being done
    (dropped, failed, superseded) no longer holds; a `make` child that is only built does.
  - **The record, the child and the parent's wait on it are ONE store transaction** (`write(..., { creates })`: the parent's
    row, the new task's row, the id counter and the request row commit together), after every check (the record against what the
    task holds, the lane-move hook, the dependency limit, the schema, the tree depth) has run. A refusal, or a crash, leaves no
    child. The generated title is fitted to the title schema (five words, 200 characters, cut at a word boundary) and the
    parent's full title is in the child's brief. The parent also gets a wait of the block kind **`done-after`** (`until: done-after`, with `since`),
    freed when the child is **done** and written as the block path writes a row, so the stored row, `blockedBy` and the merge
    gate agree. It is not `build-after` (what `shipped` reads as): a mitigation (an `act`) and a scoping find-out are never
    built, so a `build-after` wait on one would read DANGLING and never free the parent.
  - A task triaged once is triaged again only while it is at `triage` and nothing live was made under it (a live task its triage
    made counts wherever it sits now).
  - **One assumption text is one assumption**: a triage that raises the same text twice is refused with a sentence. A stored
    list that holds one text twice (written before this rule) is read per text, so one blocking entry makes the text blocking
    and such a task still moves and can still be triaged again.
- **A stage move** is `moveTo` over a context that `phaseContextOf` derives from the stored triage record and the stored
  discovery facts, never from the caller (so the assumptions fed to it are always the full tracked list). It refuses what the
  table refuses, with the table's code in the sentence (`discovery-required`, `discovery-open`, `plans-required`, …), and these
  three by name: **`failed`** (written only by the scheduler when a deadline passes), **`superseded`** (a new spec version) and
  **`dropped`** (`fy task drop`, which keeps the reason). `parked` and `stalled` remember the stage they left (`work.resumeTo`),
  and a task returns only there. Entering `built` records `milestones.builtAt`, `proven` records `provenAt`, and a make task is
  done only by `isDone`. A move into `work` or later is refused while a dependency of the task is not done (`blocked-by`): ONE
  rule (`daemon/lib/work/dependencies.ts`), asked inside the write of the task the write holds, shared by this move and the
  GitHub move. A tracked list that was never written starts from triage's assumptions, and a move never drops one; a stored
  list that lacks one triage raised, or tracks one with another `blocking` flag than triage raised it with, is refused with a sentence.
- **Replay is bound to the stamped write.** The write builds its response INSIDE itself (the task as the view reads it with the
  write's own tasks in place, the route and the tasks it made) and stores it in the request's row in the SAME transaction as the
  mutation (`BoardWrite.answer`); there is no later step that keeps it. Every answer is that stored response: the first
  request's own, a sequential replay's and a concurrent one's, never a read of a task a later write has moved. A retried
  request id is answered BEFORE any check that can change after the commit (standing, dependencies, children); a twin that
  commits between the probe and the checks is answered by probing again. A row whose answer holds no readable response is
  `unavailable`, never rebuilt from the task as it stands. Another body under the same id is refused.
- **Discovery is recorded through the same call.** While a task stands in `discovery`, `fy task stage <id> discovery --clear
--settle "<assumption>"` (or `--discovery-file`) settles assumptions by their exact text, adds ones it found and records how
  it ended (`clear`, `inconclusive` with what was learned and the options, or `fanned-out` into tasks that exist). `clear` is
  refused while any blocking assumption is open, **triage's included**. The same stage with a discovery record writes the
  record and moves nothing, so a fanned-out discovery stays where it is until the lead records `clear` or `inconclusive`. Each
  task it fans out into must be one of THIS task's own live children, and the same write adds a `done-after` wait (the kind the triage waits use, freed
  when that child is done: a find-out child is never built) on each under the board's dependency lock, which the write is told it
  holds (a write that takes the section it is in waits forever) and after which the queue settles once, checking the whole dependency graph for a loop: `clear` and `inconclusive` are refused
  (`blocked-by`) until every stored child is done (or ended), whatever the edges say. A second fan-out adds to the first.
- **History.** A triage writes a `triaged` event (kind, size, risk, route, what it made, the lane it landed in) and a move a
  `staged` event (from, to, why, lane). They are their own events because `moved` is a lane move and refuses one that changes
  no lane, while two stages share a lane. Both set the task's landing fact like any move.
- **A merged pull request moves a make task** from `work` to `built` in the watcher's own write
  (`daemon/lib/work/github-moves.ts`) when the spec's `Built check` is "merged green" and two readers agree on it (the rule is `asksMergedGreen`
  in `github-moves.ts`; the automatic move is a convenience, the safe default is a human move). The first reader is the **CommonMark tree**
  (`mdast-util-from-markdown`, with `mdast-util-to-string`), the same tree a reader of the rendered page sees, not a hand-written line reader
  (a line reader was fooled seven times: fences, comments, setext underlines in list items). The spec is parsed with its line endings
  normalised to LF. The move needs ALL of: exactly **one** heading in the whole tree, at any depth and in any nesting (a list item, a
  blockquote), reads "built check" (NFKC, lowercase, whitespace collapsed; emphasis and entities are already resolved by the tree), and no
  other block (heading, paragraph, code, HTML that is not one pure comment) has text whose letters-only fold contains `builtcheck`; that
  heading is a child of the root and of depth 2; the root nodes after it, up to the next root heading of depth 2 or less, are **exactly one
  paragraph** whose text is "merged green" (any case, an optional final full stop), ignoring only HTML nodes that are one pure comment (the
  hints `specTemplate` leaves in a section); and the shared reader `specSection(markdown, 'Built check')` finds those same words. Anything
  else (a second Built check, a fence, an indented example or a continuation line under it, a negation) leaves the move to a person. And every
  pull request the task still has (one closed without merging is let go) is merged with its checks passing **on the head** (the checks rollup
  is of the PR's head commit, carried as `checksRevision`; a rollup of another commit, or none, is not green), and the task waits on nothing
  (the shared dependency rule). The watcher judges a Work task at `work` on a stable cache too, and keeps polling a merged pull request of a
  make task until it leaves `work`. A repository with more pull requests than one query holds is asked in turns, round and round, so none is
  starved. The old lane triggers never move a Work task.
- **An archived board is read-only to a person and a ferret, not to the daemon's own upkeep.** `BoardService.write` takes
  `archived: 'refuse' | 'maintain'` (default `refuse`): a person's or a ferret's write (`act`, `create`, a triage or a stage move) is refused,
  and the watcher's PR-cache and stage writes skip the board quietly (a later poll tries again, and an archived project's tasks are left
  out of the watch so its repositories stop being polled). The clash settler, a lane relocation and a return to the lead say `maintain`: they keep the queue
  and the roster consistent on any board, so a write on one project never answers 403 about another and the queue is never wedged at an
  archived task. A recorded Work hold whose holder is at a terminal stage holds nothing.
- **A quiet watch window proves a make task (Work wiring E14).** A watch is a `watch` task, usually a child of the `make` task it
  guards. When its window ends (the window passes, or somebody stops it) the loops daemon tells the board HOW it ended
  (`BoardApi.work.windowEnded`: the state, Part D's `canProve`, the checks made and the checks the schedule held), and the BOARD decides
  (`daemon/lib/work/prove-service.ts`; a watch never moves a task itself). It does at most two things: the watch task goes `work → done`,
  and, only when the window **passed quiet and covered** (not one wake, and at least 80% of the grid's checks: `windowState`), the watch's
  parent is a make task at `built` (or `proven`, a call that stopped half way) whose **approved** spec's `Proven check` names the watch as
  `&F12`, the parent goes `built → proven → done` through the same stage table as any move (`stagedWork`), so a wait it still holds on another
  task refuses it. The watch is finished first, so a wait the parent holds on its own watch is already freed. Every other end (a stop, a
  wake, short coverage, a spec that names another watch, a parent not at `built`) proves nothing and the lead is told why in a sentence.
  Each move is idempotent by the task's own stage, so a repeated call moves nothing twice. The end is written with the watch's own end
  (loops table `window_ends`) and delivered until the board has answered, then the lead is messaged once (an hour of a board out of reach
  is the limit; the lead is then told it could not be). `hasProvenCheck` for the stage table is read from the spec's `Proven check`
  (a section that says only `none` has none). **One probe error voids the proof**: a failed or timed-out check always wakes (`probe-error`,
  or `probe-broken` after `brokenAfter` in a row), and one wake makes the window `passed-with-wakes`, so a transient failure means no
  proof even when the fix held. The lead can still move the task by hand.

### The spec and its yes

Three writes give a task its spec and say yes to it (`daemon/lib/work/spec-service.ts`). Each calls part A's rules
(`validateSpec`, `whoApproves`, `supersede`, `approvalInputOf`) and copies none, and each goes through the board's one task write.

| Write                       | CLI                                              | Route                                       |
| --------------------------- | ------------------------------------------------ | ------------------------------------------- |
| write a spec (new version)  | `fy task spec <id> --file spec.md`               | `PUT /v1/board/tasks/:taskId/spec`          |
| print a template            | `fy task spec --template <kind>`                 | none (read from the contract)               |
| say yes                     | `fy task approve <id> [--version n]`             | `POST /v1/board/tasks/:taskId/spec/approve` |
| change of mind              | `fy task supersede <id> --words … [--file f.md]` | `POST /v1/board/tasks/:taskId/supersede`    |
| where the yes stands (read) | none (a screen's read)                           | `GET /v1/board/tasks/:taskId/spec`          |

- **Where the yes stands is read, never guessed.** `GET /v1/board/tasks/:taskId/spec` answers `{version, stage, state, approver, canApprove, reasons}` from the stored task and the same rules `approve` reads (`state` is `none` when no yes is awaited: no spec, or the task is past `spec` or parked), so a label and a button cannot disagree with the click; the detail draws both from it and uses the history only for the version list.
- **A spec is written while the task stands at `spec`**, whole, and every write is the next version. It is refused naming each
  section the triage depth asks for that is missing (`validateSpec`). The text that stands lives in `work_specs`, and EVERY version is
  also kept, once and never replaced, in `work_spec_versions` (written with the task, so a change of mind loses nothing; a spec stored
  BEFORE that table existed is kept by its first rewrite or removal, in the same transaction, as the version it replaced); the history
  keeps a `spec-written` event (version, size, who the model says approves), a `spec-approved` event and a `superseded` event.
- **Who approves is decided by whose idea it was** (`whoApproves`), from an input the daemon DERIVES from the stored task, its
  topic and the spec text (`approvalInputOf`). The caller claims none of it, and a fact that cannot be read is read in the direction
  that ASKS the owner: a step is `no undo` unless its own lines say how to undo it, and an undo
  clause that says nothing (`Undo: TBD`, n/a, unknown, "?" or empty) is no undo (an act spec whose `Steps` is a paragraph is one step with
  no undo); a `Decisions` row or paragraph with no mark, or a `(new)` mark anywhere in it, is `new` (an explicit `(new)` wins before any
  "none" sentinel, and a sentinel such as "None" or "No decisions" is the WHOLE sentence: "None of the templates cover it" is a decision); a
  `Bound` that reads "none" in a list, a labelled line or a paragraph is no bound, and so is one that is no real limit ("until we know",
  "as needed", "open-ended"): a bound is a time, a count, a cost or a named stopping event. Any task a person asked for (`askedBy: person`, or what its ask names
  when it has not been stamped; a child of his included) is an `owner` idea: his yes, on his agenda. A ferret's task is the agent's:
  no yes when its topic says `own`, his yes when it says `ask` (the default until he answers). A spec that names a suggestion he
  pinned on the topic is a `mix`: the intent comes to him first. A find-out inside its stated bound runs on; with no bound the lead is
  asked. A crossed bound (a discovery that ended at its bound, or a replacement that moved the `Bound` of an approved spec: recorded as
  `spec.boundCrossed`), a step with no undo, a hard-to-undo risk tag and a `new` decision are always his. The mitigation an emergency's
  triage made (`work.origin.kind: mitigation`) runs on whatever the idea and the topic say, and only what is hard to undo (a step with no
  undo, a data, money or hard-to-undo tag), a new decision or a crossed bound comes to him. A plan has no yes of its own.
- **The owner's yes is an AGENDA on the task's topic** (Asks' E7a objects): one agenda per spec version, linked to the task
  (`links.tasks`), raised under `board.spec:<task>:v<n>` (Approve, Change, Not now; the intent and the reasons in it), and the task holds an
  open `decision` block (`worldBlocks`, freed by the yes, a "not now" or a newer version) written with the spec from the same versioned record.
  **A task not started from a topic of its own is put on its project's ONE standing approvals topic** (Asks `standingTopic`, key
  `board.approvals:<project id>`, made on first need and reused, never one per task; the top task holds it in `work.topic`), so a task made
  the normal way reaches the owner's inbox. DECLARED GAP: the topic of the request or agenda a task came from is not carried yet, because
  Asks cannot link an ask or agenda to a task on this daemon (`AsksThreads.link` refuses); a build with no topics, or a topic that cannot
  be made, leaves a note and `fy task approve` as the owner says the yes. Raising is once per
  key, so a retry, a replay and a second task never make a second question. **The owner's answer is applied from the COMMITTED answer**
  (the answers feed after Asks recorded it, never inside the `apply` hook, which only checks whose answer it is and that the
  option is one offered): each effect is one task write stamped with the answer id (`approve`, `change`, `park`) and a replay returns the
  first write's answer before the task is read, so Approve says the yes once and moves the task to `work` (to `plans` when the spec has a
  `Plans` section), Change writes ONE note, Not now parks it once; an answer to a version that has been replaced is `gone` and writes
  nothing. A newer version closes the older version's agenda. `fy task approve` does the same as the owner and closes the agenda.
  A lead approves only what the model gives the lead; a helper never approves.
- **Once per topic**, when work first starts on it (a spec is written for its first task, or the task reaches `work` by any move,
  discovery's and the automatic route included, whether or not that spec needs a yes), ONE agenda (`board.autonomy:<topic id>`) with
  words that name no task, so a second task on the same unanswered topic finds the same agenda: "keep going on its own" (`own`) or "ask me every time" (`ask`).
  The committed answer is the proof Asks needs to write the word on the topic (`autonomy`); it is read back through `topicFields`.
- **A PR speaks for the spec that stands.** ONE module (`contract/pr-selection.ts`) chooses a task's PRs: `livePrs` (a PR linked
  under the version that stands, a link made before versions were kept reading as version 1) feeds every live decision (the dependency
  facts built, merged, released and `shippedIn`, the watcher's build-by-merge and its nudges and lane moves, the merge gate, the shipping
  unit, the stack, the sub-task close, the task on the board, the app's live-update filter and the loops round's pass message);
  `prHistory` is every link, for the record only (polling, dedupe across tasks, storage, the detail page's list). `matchesPrState`
  is the one PR-state filter the daemon's query and the app's live update both ask, over `livePrs`. A unit test fails when a board
  daemon, app, cli or contract file reads the raw `links.prs`. An older version's PR stays on the task as history and is read nowhere as
  current evidence.
- **One PR identity.** `prIdentity` / `samePr` (`contract/pr-selection.ts`) key a PR by host, owner and repository without case plus its number;
  the link action, the watcher, the cache, the merge gate and the shipping unit all use it (`/o/r/pull/7` and `/O/R/pull/7` are one PR).
- **A revised spec keeps its branch's open PR (re-association).** Linking a PR that is in the history under an older version (the board
  action, or the watcher finding it on the task's kept branch) adds a NEW row under the version that stands, beside the old one
  (`links.prs` allows one row per PR per spec version). Only an OPEN (or not yet polled) PR of the SAME kept branch moves (the PR's
  `headRefName`, when GitHub has said it, must be the task's branch); a merged or closed one, another branch's, and a task with no
  branch are refused with the reason, and the watcher only takes up a PR no other task holds. Nothing is carried over: the new row starts with no checks,
  no merge and no poll, stamped `reassociatedAt`; a merge timestamped at or before that stamp is the older version's, so the row is dropped
  with a note and never builds the revised spec, and a green counts only as read after the link for the head. GitHub's fresh word beats
  the cached row (a closed PR that was reopened on the kept branch is taken up), and a merged one never is. A poll refreshes both rows
  but only the live row nudges or moves the task. Project placement (the refile of an Unfiled task) reads the live PRs too.
- **The yes is the gate out of spec**: a stage move to `plans` or `work` is refused (`blocked-by`) until the spec holds a yes. A
  spec that needs none is approved inside its own write and the task moves on at once, with a note that says which rule let it.
  A change of mind whose replacement needs none is approved inside its own write too, never left at spec for nobody.
- **Supersede** needs an approved spec (a spec nobody approved is just edited). The task returns to `spec` with the next version
  and no approval; the planner (`supersede`) lists the tasks with a ferret running (stopped at the end of the round: through E6's
  pause when it exists, else the note names them) and the unfinished children for the lead to keep, move or drop. A wait that the
  approval had freed opens again, and a loop that would make is refused. **The old version's build and proof are history**: what it had
  built or proven moves to `milestones.earlier` (by version), the live proof ends, and every PR is linked under the version that stood
  when it was (`links.prs[].specVersion`; none reads as version 1), so only a PR of the version that stands can build it. The branch and
  the old PRs stay. Rulings made under the old version are void: the loops plugin reads the spec version (a declared gap until the
  round runner reads it).
- **Approve in place.** `approveSpec` and `specApprovalRefusal` (`app/lib/board-client.ts`) are the one call and its refusal
  sentences, so a button on the topic page's Decisions row is one line over them. The button itself is a declared gap: it is wired
  once E16 (#3775, the topic page) lands.
- **Declared gaps.** The Approve-in-place button waits for E16; a spec yes that
  waits only because the topic had no word is not re-read when the owner later answers `own` (the next write is).

**The topic's word is also the merge grant (D18).** A topic that runs on its own lets the lead holding a task there merge its
pull request. The judge's pass on that head is needed for every ferret merge, grant or not, so a task that never ran rounds is
merged by the owner. Git accounts reads the topic's word from here
(the merge gate and the task's effective topic) and stores nothing: [secrets.md](secrets.md), "A ferret merges only with
consent".

## Block kinds (Work wiring E4)

A block is `{ kind, on, freedBy, since }`. The **kind** is an open set (any lowercase word with dashes, so `legal-review`
needs no release); the **event** in `freedBy` is what frees it, and it is one of a short closed list the board can see:
`approved` (the target's spec is approved), `built` (a build recorded), `proven`, `done`, `released` (a linked release) or
`merged` (a linked PR merged). Each is read from the target's REAL facts: `build-after` frees at a recorded build (a find-out or an act
is never built, it is `done`), `proven-after` at a recorded proof, `release-after` at a linked release, `spec-after` at an approved spec.
The older `shipped` / `released` (naming no event of their own) keep their old answer for a Work task (a finished act is shipped).
A block whose `freedBy` is not on that list, and every block on the world, is freed BY HAND: a kind with no default event gets the
event `by-hand`, so a custom kind called `done` is never freed by a done task. A person frees it with `unblock`: the block leaves the
task's lists and its history keeps the `unblocked` event (kind and target), so freed waits never use up the room of the active list (64 open
blocks on the world per task).

| Kind            | Frees on   | Kind           | Frees on  |
| --------------- | ---------- | -------------- | --------- |
| `spec-after`    | `approved` | `decision`     | the owner |
| `build-after`   | `built`    | `owner-action` | the owner |
| `proven-after`  | `proven`   | `someone-else` | a person  |
| `done-after`    | `done`     | `event`        | a person  |
| `release-after` | `released` | `access`       | a person  |
| `conflict`      | `merged`   | `approval`     | a person  |
| `stack-after`   | `merged`   |                |           |

Two homes, one meaning: a block on another task is a `dependsOn` entry (so "who waits on X" stays one indexed lookup; the stored
words `shipped` and `released` read as `build-after` and `release-after`, nothing is rewritten), and a block on the world is a
`worldBlocks` entry on the task. "Open" is never stored; it is read from the target's facts each time (a Work task answers from
its Work facts, any other from the category of its lane). A task with an open block of either home wears the `blocked` badge.

- **Dangling.** A block on a task that is gone, dropped, superseded or failed can never be freed by it. It keeps holding the
  waiter back (never silently open), the task wears a `dangling` badge, and its lead removes it on purpose (`fy task undepend`,
  or frees it with `fy task unblock --kind <k> --on <task>`).
- **One block per (task, target).** A second kind on a target the task already waits on is refused (`&F1 already waits on &F2
(spec-after): unblock it first`) and the existing wait stays; `shipped` may still swap for `released`.
- **The old external wait** (`blocked`) reads as a `someone-else` block, and `unblock --kind someone-else` frees it; nothing is rewritten
  until that write. `shipped` and `released` are the older spellings of kinds that wait on a task, so they are not kinds of the world.
- **Cycles.** ONE rule, `cycleCheck` (`blockCycle` is one question of it) over `effectiveBlocks` (`work/holds.ts`), judges EVERY write that can add or revive an edge: `depend` (either
  spelling), a fan-out, the clash queue (the wait it would add, and the shipping-unit walk) and `reopen`. A loop of open blocks is refused, naming the loop
  (`&F1 -> &F2 -> &F1`). Only an edge a person or the owner freed (`freedAt`, an override) is history: one freed by a DERIVED event
  (built, done, a release, an approval) still counts, because that event can un-happen (a task moved back out of Merged). A recorded Work hold
  (a fan-out, a mitigation, a scoping task) stays an edge when its visible wait was deleted and when its child is closed, because closing is
  reversible; it leaves the graph only when the parent replaces the outcome or the child is dropped or ended unbuilt (a Work child at `done` is terminal). Deleting, freeing or overriding the visible wait does NOT release it (an owner's reverse wait passes because `depend --override` skips the check, not because the hold went).
  The graph is a LAZY view built once per judgement (once per `planClashes`, once per fan-out or reopen): a question walks from its target and reads a task's blocks the first time it is reached, so a settle scan over a 1000-task board stays far inside the 200 ms event-loop budget (bound in `tests/perf/work/clash-settle.perf.test.ts`; 75-150 ms at load 50).
  A `reopen` of a dropped fan-out child brings its hold back, so it is refused with the same sentence as `depend` when that would close a loop. A loop
  through `spec-after` is refused too, though it need not deadlock; say what is waited for with another kind or `--freed-by`.
- **CLI.** `fy task block <id> <why…> --kind <k> [--on <task>] [--freed-by <event>] [--nudge <iso>]` (with `--on` it is the same
  as `fy task depend <id> <task> --until <k>`; without it, a block on the world), `fy task unblock <id> --kind <k> [--on <task>]`.
  One open block of a kind per task on the world. With no `--kind` the old external wait is untouched.

## Topics on the board (Work wiring E7b)

A **topic** is E7a's object in Asks (an ask of kind `topic`; its id is the topic id). The board owns only the tasks that hang on it:
the TOP tasks whose `work.topic` names it, and every task below them (a child reads its top task's topic). Nothing about a
topic is stored on the board beyond that field: the tree, the to-do list, the counts and the ranking are all drawn from the tasks
on every read, so they cannot drift from them.

- **`GET /v1/board/topics/:ask`** (`fy topic tasks <topic>`): the topic's top tasks, every task of the tree with its lane, stage,
  who holds it and what it waits on, the tasks per lane, the open and closed counts, and the **live to-do list**: the open tasks
  (title, stage, who, what each waits on), drawn from the tasks and never stored or hand-written. A task that closes leaves the list
  in the next read. The topic page and every agent draw the same list. A topic of more than 400 tasks is cut and says so
  (`truncated`).
- **One thread, one task; one topic, many.** `fy task new --thread <ask>` still carries ONE task for an ordinary thread. A topic is
  never "already linked", and links nothing: a task belongs to a topic by its own `work.topic`, which a new task gets only once it
  is a Work task, so `--thread <topic>` is refused BEFORE the task is made (it would be made and then fail to link, every time).
  The rule lives in `daemon/lib/work/threads.ts`.
- **Split on a gated suggestion.** A ferret that judges a topic too complex SUGGESTS a split and never moves anything itself:
  `fy topic split` names the topic, the top tasks that would move, `--title` (the new topic) and `--why`. It raises ONE agenda on
  the topic, titled "Split (the topic) into (the new title)?", with the tasks that would move, the options Split and Not now, and a
  recommendation. The same suggestion open twice is asked once.
  Only the owner's yes lets the tasks move: `POST /v1/board/topics/:ask/move` (`fy topic move` with `--to` and, for a ferret,
  `--agenda`) moves the named TOP tasks onto the topic `to`, and their children follow. **The new topic is made first, by the
  caller** (`fy topic new`, E7a's whole write); the route does not write into Asks. It refuses unless the caller is the owner, or the
  lead of both topics with an agenda that (a) was asked on this topic, (b) is titled exactly as the split's words say
  (`splitAgendaTitle`, so it asked about THIS split), (c) the OWNER answered `split`, (d) showed these tasks, and (e) was not
  written after that answer: the reply names the version it was given at, and the agenda must still be at the version the answer made
  (one more when retention archived it). Asks closes the same hole at its source: an answered agenda's title, premise, context and
  links change only by a write that ADDS the next round, which reopens it, so a yes is always to the words the owner saw. A split makes a
  topic for the tasks it moves: a target that holds a task the request does not name is refused. A repeat of a half-done split
  moves the rest and nothing twice (`already`). Dependencies between topics stay: they link tasks, and a move rewrites only the topic.
- **Ranked decisions.** `GET /v1/board/work/decisions[?topic=]` (`fy board decisions [--topic <ask>]`): the owner's open decisions
  (open `decision` or `approval` blocks) ranked by Part B's `rankOwnerDecisions` (the weight of everything each frees, the tasks
  that wait behind them included), each joined to the open agenda that names its task (`links.tasks`): one agenda gating several
  tasks is one decision. A block no agenda names stands alone, asked nowhere yet. Computed on every read; with `?topic=` it keeps
  the decisions that block a task of that topic or are asked on it.
- **Declared gaps.** A task cannot be made on a topic with `--thread <topic>` until Work triage gives new tasks their `work`
  block (E2); it is refused up front. The topic is chosen by title, not id: the lead makes the target first and the owner's yes names
  it by the title the split's words carry. The ranking maps a task to the few facts it reads (finished, priority, blocks); E5's scheduler mapping will share it.

### Stacked work merges bottom up (Work wiring E23)

Owner decision (17 Dec): **each task merges into the branch its spec names under `Repos`, and a stack merges bottom up.**

- **The `Repos` section** has one line per repository: `<repo> into <branch>`, or a plain `<repo>` (the project's integration
  branch). A list mark is allowed. A spec written before the `into` form has only plain lines and reads as it did. A line the
  parser cannot read is refused with a sentence naming it (`parseRepos`, `reposProblem`); the stack is never guessed from a typo.
  **Today the SWEEP is the only caller**: no spec save path exists yet (E3 builds it and will call the keeper), so nothing is refused
  at a save. The keeper writes the row, and warns of an unreadable line, an ambiguous base or a refused cycle (once per task and
  problem until it changes), within a minute. A spec with no `Repos` section names no repos.
- **Stacked** means a repo line's branch is the recorded work branch (`links.branch`) of ANOTHER open task of the same project, or the
  head (`headRefName`, which the watcher keeps on the PR link) of its OPEN PR in that repo (not dropped, failed, done or merged; the
  head of a merged or closed PR is no base). A branch two open tasks hold is refused with a sentence naming both: say which is the
  base. **Never a base:** a shared branch (`main`, `master`, `trunk`, `develop`) and a task above this one in the tree (a child merging
  into its parent's epic branch is not stacked on the parent).
- **One predicate decides it** (`stackedOn`, `daemon/lib/work/stack.ts`): the open lower tasks the base branches of the task's OWN spec
  name. Only the keeper calls it (the sweep and the merge gate's reconcile, add and remove) and nothing else decides "is stacked", so they cannot
  disagree. A row is taken out only when no repo line names a branch its lower task works on any more (a lower task found by its PR head
  only is taken out the same way it was put in; a linked branch that differs from the PR head stays while either is named); one whose
  lower task merged is the retarget note's, not removed here.
- **The stack is a stored block**, not a second rule: a `stack-after` dependency on the lower task, freed by the event `merged`
  (the lower task's PR merged). The spec owns it: the keeper (`daemon/lib/work/stack-keeper.ts`) writes it on
  every sweep tick, and takes it out when the spec stops naming the base. A `stack-after` a person wrote (no `stack:` note) is never
  touched. **One wait per (task, target)** is the board's rule, so the row cannot sit beside another wait on the same target: the
  daemon's **claim-time wait** on it is REPLACED by the stack wait (merged is the stronger event, and the gate derives the clash
  order live anyway), while a wait a person wrote (a `build-after`, `release-after` or `conflict`) stays, is reported once as
  standing in the way, and the stack wait is written as soon as it is freed, which includes a wait whose own event already happened
  (a `build-after` once the task below is `built`): the sweep frees it and writes the stack wait in its place. (A typed block of a kind replaces a claim-time wait on its
  target for anyone; `unblock` of one is still refused.) `blockedBy` shows it, `undepend` waives it (and a later save never writes a waived wait back), and a lower task that
  is dropped, superseded or failed leaves it **dangling**, never silently open.
- **The merge gate holds only what the board stores.** `BoardService.mergeGate` first runs `StackKeeper.reconcile` for every task of the PR's
  merge unit (idempotent: the same `stackedOn` predicate, the keeper's filters, make work that is live, and the graph's cycle refusal), and
  THEN derives every wait from STORED rows only, so a person freeing a wait by hand, a `build-after` freed by `built` or a row the sweep has
  not written yet can never open a stacked PR early, and a stack of any depth merges only bottom up. What the keeper refuses stores nothing
  and so holds nothing: a loop of stacks (the keeper's warning stays), or a lower task that is not make work. Every wait the gate holds is
  a row `blockedBy` shows and `undepend` waives, and a dropped lower task leaves the row dangling (E4 rule), never silently open. A row the
  spec stopped naming keeps holding until the next reconcile takes it out (the safe direction). The gate is therefore a write path for the
  stack rows, and stays safe to repeat.
- **When the lower task merges** the stacked task's lead gets one note on the task, `Retarget <PR> onto <base>: &F1 merged.`
  (once per merge, keyed by the merge). The base is decided **when the note is sent**, never kept in the row (the row's note is a
  marker): the merged PR's real base (`baseRefName`, which the watcher keeps on the PR link), else the base the lower task's
  current spec names, else the integration branch. So the top task of a three-task stack is told the base the middle one was
  retargeted to, not the branch that already merged. **Nothing retargets automatically in this part.** The ferret's start brief also
  tells the lead where each repo merges, and what merges first, with the same live base.
- **The daemon may `block`, `unblock` and `depend`** (it writes this wait); it still may not `undepend`. Its `stack-after` write is
  **not a claim-time wait**: only a SHIP wait the daemon wrote counts as one (`claimWaits`).
- **Declared gaps.** A project's own integration branch is not recorded on the board, so a base equal to it is ignored only when it
  is one of the shared names above. A branch name is told apart by repo for a PR head but not for `links.branch`: two repos of one
  project that use one branch name need distinct names. The wait is per task, not per repo: a two-repo lower task is stacked (and
  retargeted) as one task. A lead and a helper that link the same PR head make the base ambiguous, so no stack is written.

## The scheduler: who would run, who waits (Work wiring E5)

The board looks at its Work tasks every 30 seconds, and at once on any board write or ferret start or stop, and asks the
scheduler who could run. **Dispatch is OFF by default** (`work.dispatch: off`, see [Dispatch](#dispatch-the-board-acts-on-its-plan-work-wiring-e6)): the tick plans, reports and sweeps and starts nothing. The plan is written down and shown (`fy board plan`,
`GET /v1/board/work/plan`), so it can be watched on a real board before a ferret is ever started from it (that is the next Work
piece). Two things ARE written onto the tasks, both only by this job:

**Deadline sweep.** Before any planning read, the same job reads the open Work rows once and fails each overdue task in triage, discovery, spec, plans, work or stalled (whatever its resume target). Built, proven, done, parked, failed, dropped and superseded tasks stay unchanged. Each independent write rechecks the current row and its deadline, uses the shared move table without requiring triage, and records `Deadline <deadline> passed; failed as of <now>.` A finished task or postponed deadline is skipped; one write error is reported and the sweep continues. Roster, asks, lanes, holdings and spend cannot delay these commits. The stage route still refuses `failed`.

**An overdue task plans nothing.** The plan still reads each task's deadline: the scheduler (Part D) owns "an overdue row plans nothing" and lists the task in `plan.failed` (`deadline passed`), so a task past its deadline is never assigned, stalled or resumed, even when the sweep's fail was refused or the deadline lapsed between the sweep's clock and the planner's. The planner writes no fail. A stall or a resume also re-checks the CURRENT row at write time and refuses an overdue one. **The preview IS the tick**, run with a recording instead of a store (`GET /v1/board/work/plan`, `fy board plan`): the same pipeline (the deadline sweep, then the plan with its stalls and resumes) on the same clock and roster, its writes kept in memory and read back by the plan that follows, so it returns exactly the report the next tick would: the sweep's fails in `failed` (the plan then sees them as finished, so `plan.failed` lists only an overdue row the sweep did not fail), the stalls and resumes it would write in `stalled` and `resumed`, and the stalls it would leave under unknown spend in `kept`. `fy board plan` prints every one of those lists whether or not the capacity plan exists, and the capacity problem beside them (a plan that hides a fail or starts a task the tick keeps stalled would be a lie).

- **`stalled`** when a ready task does not fit: the project or the machine is at capacity, or a spend limit would be passed. A note says
  why (`waiting for a slot: project is at capacity (6 of 6 running)`). It keeps its place in the queue and returns to `work` the moment
  it fits again, or is blocked (a stalled task is never held by anything but a slot). A late (overdue) stalled task is never resumed: the deadline sweep fails it. Waiting is not a fault. Only a stall that returns to
  `work` is this job's to clear.

**Stalls and resumes are reversible, so one counter guards them.** Each commits only while the board's ONE change counter (the `changes`
sequence the worker bumps inside every board commit) still equals the counter its plan was read at: a single predicate, tested by the same transaction
that stores the write, so any other commit in between (a block, a dependency, a drop, a started ferret's assignment) writes nothing. The board, the
roster's holdings and that counter are one snapshot (read between two looks at the counter; a board that keeps changing is refused, `problem`: roster
unknown). Writes in one pass are chained: each stands on the counter the one before left. A write the board moved under is reported ("the board
changed under it") and the pass is planned again from the board as it now is, up to three passes a tick, then the next tick takes over. Nothing
else guards them: a ferret that starts or stops, a lane file that is edited or a spend figure that moves between the read and the commit can at worst
make a decision that the NEXT tick corrects (a task resumed into a slot a ferret has since taken is stalled again). The fails are written BEFORE the
stalls and resumes and take no part in the counter; the board is then read again, at the counter they left, for the writes that do.

**One project never stops the planner.** Lane sets are read ONE PROJECT AT A TIME. A damaged lane file, or a money figure the scheduler cannot
hold (a spend figure from Usage that is no whole number of micro-dollars), leaves THAT project alone for the pass: nothing starts, stalls or
resumes there, a dependency on one of its tasks waits (whatever kind of task it is, a lane-only legacy task included), a warning names the
project once, and the report lists it (`closed`, with why; `fy board plan` prints it). **Left alone is never "its slots are free":** its running
tasks still hold their slots in the project and machine ceilings, and the scheduler is told they are not preemptible (an input set, not a filter
on the plan), so an emergency never takes a slot from a project the pass could not read. A lead of such a project holds its slot and **lends none of it**: it
counts as working, so a helper of another project (an emergency under a parent reparented across projects) cannot ride on it, while a waiting lead of an
open project lends its slot to the helpers of its own tree as before. A deadline is still the task's own fact: an overdue task fails there too. Every other project plans on.

Both are idempotent: a second tick over the same board writes nothing, and a reason is a note written when the wait began, not on every
tick. A stall or resume still requires a triage record; a missing record is reported. Deadline failures do not require triage. A task with no `work` block (an
unmarked legacy task) is not in the plan.

**What a task is to the scheduler** (`daemon/lib/work/to-scheduler.ts`, one pure mapping): its state is derived from its stage and is
never `blocked` (the blocks themselves decide, so a stored flag cannot drift); an emergency flag on a finished task counts for nothing;
a decision block waits on its ask (`ask:<ferret>/<id>`), so one question that gates several tasks is one decision; its topic is the one
stored on the top task; its project has a capacity of its own or the default. A task is a parent only when a task of THIS machine names it
(a parent reference to another machine's task, which may share the id, makes nothing here a parent). **ONE RULE: capacity is the LIVE FERRET ROSTER.** A slot is one live ferret (a session) working in the project. It
counts from the roster of live ferrets, mapped to tasks to learn the project, never from tasks to assignees: a ferret assigned to two tasks
holds ONE slot, and a ferret whose task was closed, failed, dropped, finished or even ARCHIVED still holds its slot until it stops. The open
board shows every ferret assigned an open task; a live ferret it does not show stands in by one Work task it is assigned, read by assignee alone
(`tasks_work_assignee`, one task per ferret PER PROJECT it holds Work in, archived and failed rows included), so a ferret that owns thousands of finished
tasks costs nothing and cannot hide another's slot, and a ferret in two projects fills a slot in each. The pick of each representative and its row are
ONE statement (one snapshot), so a reassignment between the two can never drop a live ferret from the roster; a roster of more than one statement
(over 25 ferrets, or a read halved because it was too large) is answered only when the board's change counter did not move across all of them (else it
is read again, and refused after three tries). The roster is read ONCE per tick and every
capacity read (who holds a slot, who runs) comes from that one snapshot. A roster that cannot be read whole, or a ferret whose projects do not fit one
bounded read (more than 64), makes capacity unknown for that tick: nothing is assigned, resumed or stalled (`problem`: roster unknown) and
none of those is written; a deadline fail does not wait for capacity and is still written. The stage LABEL is separate: a task with a live assigned ferret reads as running whatever else is true, a spend outage included, so a
stalled task a ferret was started on returns to `work` in the same tick. A long-lived lead assigned a finished task is a live ferret and holds one
slot until it stops. A running task is never one an emergency may pause unless it is really running. A topic shared across projects counts as a new lead in each project (accepted,
B14). A dependency cycle is refused when it is written (E4), so the plan has no cycle badge to show.

**Capacity counts every ferret, from ONE occupancy list.** Each tick builds one list of `{ferret, task, project}` rows from the tick's ONE roster:
every live ferret that works a task, that is the task's assignee (a lead or a helper, whatever state its task is in) and each live ferret of a round
(the builder or fixer and the reviewers). The rounds are read from the board's own hook `board.round-roles` (Board declares it, Loops contributes it
from the roles its round runner has not seen end; Board never imports Loops): the source is handed the roster and answers `{task, ferret, project}`
rows for the role ferrets in it, never a bare count. The scheduler counts the DISTINCT ferrets of the list: a ferret in two projects counts once on the
machine and once in each project, a ferret named by two sources, or by an assignment and a round, counts once. Then `usage(tree) = max(L, H + W)`: L
the leads in the tree (two different ferrets are two leads), H the ferrets its helpers run, W the leads that are working. **A round ferret is a
worker (weight 1, a helper) on a leaf or a parent alike; only the assignee of a parent is a lead that may lend its slot.** A task with ANY live
holder in the list is running (a leaf or a parent, whatever its assignee's state), and a stalled task that holder works RESUMES even when spend is unknown
(one fact, read by the plan, the stage label and the resume rule). **A holder of a closed or archived task counts** (placed in the project the hook's
row names; fix-8: a live holder counts whatever state its project is in). **Capacity is UNKNOWN for the tick** (`problem`: nothing assigned,
stalled or resumed; the weight never falls back to 1) only when a source throws or answers a row that is no `{task, ferret, project}`. Loops' own
`concurrentRuns` stays an extra ceiling. Every end in `UNBUILT_ENDS` (failed, dropped, superseded) counts as finished, so an emergency flag on a
failed ancestor lifts nothing. A stalled task that must STAY stalled (a spend limit applies, today's spend is unknown, and nobody works it) is read as
absent before any task is assigned or paused for: it reserves no slot and nominates no victim.

```yaml
# config/board.yaml
work:
  capacity:
    machine: { maxRunning: 12 } # usdPerDay: optional
    defaultProject: { maxRunning: 6 } # every project without an entry holds this
    projects:
      <board project id>: { maxRunning: 4, usdPerDay: 10 }
  minCostUsd: 0.5 # what a task is expected to cost, read only where a limit is set
  dispatch: off # off (the default) | on: whether the planning tick starts, stops and orders ferrets from its plan
```

**One bound on every money figure.** A spend limit and `minCostUsd` may be at most `MAX_USD_FIGURE` (1,000,000,000 USD; defined once in
`contract/work-config.ts`, read by the schema and by the conversion to micros): the config refuses a larger figure with a sentence, so a figure the file
accepts is always one the scheduler can hold, and sums of many figures stay exact.

**Spend is unlimited by default.** `usdPerDay` is optional on the machine and on each project, and absent means no limit: it is never filled
in with a number, Usage is not asked, and nothing stalls for money. Over a set limit the project's tasks stall with `spend limit: $X of
$Y today` (X is what the day would hold once the task's cost is in); when the machine's and the project's are both passed, the lower
limit is the one named. "Today" is the calendar day in the machine's own zone, as Usage reads it; a project's spend is the cost of the
sessions whose folder is the project's folder or lies under `folder/` (never a sibling that only shares the prefix, such as `/work/p` and
`/work/project2`), the machine's is every session's, and the cost is Usage's equivalent API
cost (not a bill). **Money is whole micro-dollars from Usage to the scheduler** (the config's dollars are turned into micros once, at the
mapping), so sums are exact and a total exactly at the limit is not over it (three tasks of $0.10 fit a $0.30 limit). A task's expected cost
is `minCostUsd` while no per-task estimate exists. When Usage cannot say what was spent, the plan is made without that figure and says
**spend unknown** (`spendUnread`): a stall under a limit that applies is KEPT, never cleared on a guess (`kept` in the report), while
deadlines and capacity are still decided. Dispatch refuses to start on it (E6, below).

**How the spend is read.** Board writes no Usage query. It asks ONE typed question per scope, `UsageApi.spentToday({ folders?, tz })`, and Usage
answers whole micros (`{ micros, unpriced }`, `unpriced` the matched sessions with no cost, so `micros` is then a lower bound) or `{ unknown: reason }`
(`packages/plugins/usage/contract/spend.ts`). **Usage owns the match**, in code and bounded (at most 64 folders, one pass over the rows, no grouped
read and so no group cap): a session counts when its folder's path SEGMENTS start with the project's, so a sibling that shares a prefix, a folder
holding `*`, `?` or a line break, and a hundred worktrees below it are all read exactly. **Unknown is never zero**: a Usage that is off, an answer of
`unknown`, a project whose folder the Projects lookup cannot give (the port is absent or the project is not registered) are each `unread` for that
scope, keep the last spend stall and say **spend unknown**. Zero is reserved for the Unfiled board, which deliberately has no folder. Every scope (the
machine, each project) is read and fails on its own, and the report's `spendUnread` and `kept` follow the scope a task's limit applies to (the machine
limit survives a project read error). A task a live ferret works is never kept: it runs.

**Usage undercounts today's spend, so running ferrets are held at the minimum cost (E6).** Usage's Insights hold one row per STOPPED
ferret and put a session's whole cost on the day it was created, so `spentUsdToday` leaves out every running lead and helper, spend after
midnight in an older session, and sessions it could not price. A job that starts ferrets cannot enforce a limit on that figure alone, so the
mapping adds to each scope's spent figure `minCostUsd` for every DISTINCT live ferret of that scope (a ferret on two tasks is one) until it
stops and Usage prices it. **Only in a plan a dispatcher acts on (`work.dispatch: on`)**: with dispatch off the figure is the recorded spend alone, as before. That is the safe direction (a limit stops starting sooner, never later), it is read only where a limit applies,
and the sum stays within the one money bound. Still declared: sessions Usage could not price, and a zone set in Usage's own budget, which is a
second owner of "the owner's day" that is not yet reconciled (the day is read in the host's zone).

**Who may loosen it** (docs/config-files.md): setting or lowering a limit, or lowering a cap, is a tightening and applies at once.
Raising a cap, raising or removing a spend limit, lowering `minCostUsd`, or **turning `dispatch` on** is a loosening and is held until the owner confirms it; the tighter
value stays in force meanwhile (so `dispatch: off` stays in force until the owner says yes). Turning dispatch off applies at once.

## Dispatch: the board acts on its plan (Work wiring E6)

The planning tick PLANS, and then a tick (never a preview) ACTS on the plan (`daemon/lib/work/dispatch.ts`) **only while `work.dispatch` is `on`**. It is the
one place the scheduler starts ferrets, so every start is bounded:

- **THE SWITCH: `work.dispatch: off | on` in `config/board.yaml`, OFF by default** (breaker #4: eight review rounds each found new edge cases in LIVE dispatch, so
  it ships dark and is hardened behind the switch). **Off:** the plan job plans, reports and runs the deadline sweep exactly as it did before dispatch
  existed (a plain reading: nothing asks the takers, nothing is reserved for a run, an unheld make task is assigned in the plan, an emergency names
  its victim), and the dispatcher starts, stops, orders and resumes NOTHING, whatever the plan says; each tick logs one line, `dispatch off`, and
  its report says `held: dispatch off`. **On:** everything below. Turning it on starts ferrets and spends money, so it is a **loosening: held for the
  owner's confirmation** like a higher cap (docs/config-files.md), and `off` stays in force meanwhile; turning it off applies at once. The switch is read
  afresh every tick. `fy board plan` and `GET /v1/board/work/plan` say `dispatch: off|on` (`dispatchMode`) first, and show what the scheduler
  would do either way.

- **A start is only ever the plan's** (`plan.assign`), from a plan the board was read for. **Nothing starts** when the plan has a `problem`
  (the board or the roster could not be read), when `spendUnread` is set (a start costs money and the figure is unknown), for a task in `kept`
  (stalled because its limit cannot be read) or in a project the pass left `closed`. A deadline fail, a stall and a resume never wait on this.
- **The task is read again at the start** and must still be at `work`, not dropped, not past its deadline and not held by a live ferret.
  The write that hands it over re-checks the row, so a close that raced the start wins (the new ferret is stopped).
- **A start is named `work:<task>:<starts>`** (`work.starts`, how many times the scheduler has handed the task to a ferret). Ferrets makes
  the same name ONE ferret, so a daemon that dies between the start and the write that records it replays as the same start; a later hand-over
  (after that ferret is gone for good) is a new name. The brief and the title of a start are STABLE for a key (the task's ref and how to read it,
  `fy task show <id>`; never its title, summary, spec or lead), because Ferrets binds a key to a digest of the whole request: a replay after the
  task was edited must be byte-identical. A hand-over that fails, or a key that names the very ferret that stopped, spends the key
  (`work.starts` moves on), so a start never replays into a stopped ferret.
- **What becomes of a task's holder is ONE pure decision** (`holderAction`, `daemon/lib/work/holder-action.ts`); the dispatcher only executes it
  and keeps no rule about a holder in `startHelper`. Its inputs are the holder (none, live — a lead or not —, ended) and `work.starts`, and
  **nothing about the task's rounds**; it answers exactly one of `keep`, `replace`, `hand-to-lead`. The table test lists every cell.
  - **A make task's rounds are never started or paused by the scheduler** (round 6). The only order the scheduler gives Loops is `stop`, for a
    task that FAILED. A make or watch task nobody holds is not started here either: its rounds or timer are the lead's own (`fy round start`) until
    the wave starter, so the plan says so and **gives it no place**. It stays in the plan, stalled with its reason ("its rounds or timer are the
    lead's own: nothing starts it here yet"; code `lead`), its deadline and any run reservation unchanged, and the tasks behind it start (round 7:
    under a cap of 1 an unheld urgent make task no longer starves a normal one behind it). This is set only when a dispatcher acts on the plan;
    a planner with none is a plain reading.
  - **ONE capacity rule, keyed by the RUN** (round 7, replacing the per-holder weights of round 6). `used` in a project, and on the machine, is
    (the deduplicated LIVE ferrets the cap counts, by session id) + (for every ACTIVE make run, its start weight less its ferrets that are live: the
    holder and the roles already running) + this tick's starts. `startFerrets` (the taker's answer, `2 + reviewers` for an active run, nothing
    for no run or one that ended) is the weight; the pending part is `ScheduleInput.rounds`, one row per run, keyed by the run's task and
    independent of who holds the task and of whether it has children. So a role Loops has not launched yet (between two Board ticks, or between two
    rounds) is never handed to another task, three ready children under an active run never start past the cap, and two runs that share one holder
    each keep their own places. A lead that holds a run's task is working (it runs the rounds): it lends no slot. Nothing else adds or frees a
    place: no hypothetical pause, no unheld assignment, no assignee slot, no parent/child shape. A taker that cannot answer makes capacity unknown for
    the tick ("start weights unknown, so nothing was planned").
  - **An end somebody CHOSE is never undone.** A helper's own `fy signal done` and the owner's stop (Ferrets' `endedOnPurpose`: cause
    `completed` or `stopped`) go to the lead ONCE: the task is PARKED through Part A's `moveTo`, returning to the stage it left (`work`; a parked task
    is nobody's phase for capacity, so no plan reads it as waiting for a slot and nothing starts on it), **nobody holds it** (the assignee clears, so
    the lead's own move back to `work` is not read as the ended helper's end again and handed straight back), the task gets
    a note and the lead ONE message ("assign a helper to restart its rounds", or move it back to work and the scheduler starts a new helper).
    The lead cannot restart the rounds itself: nobody holds the task, so a real `fy round start` by the lead is refused unless it is the task's owner.
    The old behaviour replaced every ended helper, so a helper that finished the way its brief says started a new paid ferret on the same task
    for ever.
  - **A crash is replaced, at most 3 times** (`MAX_REPLACEMENTS`): the scheduler starts a new helper under the next key, hands the task over and
    writes ONE note (`<old> ended without anyone choosing it; <new> took the task`). The fourth crash goes to the lead ("failed 4 times").
    The old ferret, if the Warden revives it, is no longer the assignee, so every board write of it is refused by authority; until it notices,
    **two ferrets work the task** (the revived one still runs and spends): accepted, because the owner ruled replace over refuse.
- **The board sweep leaves a Work task alone only at the stages the scheduler owns** (`work` and `stalled`) **and only while dispatch is on**. There the
  scheduler owns the holder, so a gone helper never reads as "helper finished": `helperEnded`, `returnLead` and `helperCloseReason` answer none, and
  `closeEndedHelper` refuses it. **While dispatch is off (the default) nothing is the scheduler's**: the sweep, `closeEndedHelper`, the return to the lead
  and the close on `fy signal done` behave exactly as they did before dispatch existed. The switch is read afresh at every decision (`schedulerOwns`). At `spec`, `discovery`, `built` and every other stage the scheduler starts nothing, so the sweep's return-to-lead and close rules
  apply as for any task. A task without a `work` block keeps today's sweep.
- **A helper is always started with its topic's lead as `parent`** (the lead is the ferret of the topic its TOP task carries). Part M's lineage
  rule reads `parent` alone, so a helper with no parent would read as a lead: a task with no lead is refused and nothing starts on it. It is
  started `by: 'board'`, for its lead (an agent's origin: fenced out of the state home), in the task's project folder, under the machine's
  default runtime, with a brief built from the task (`start-scheduled.ts`). The task is assigned to it and it takes its focus.
- **A parent task goes to its lead.** A lead that is not running is RESUMED (an agent's resume); a live one is told. A lead session is never
  started anew and never stopped for one task.
- **A failed make or watch task is ordered to stop.** No single ferret holds it: the one who runs its rounds or its timer takes the order through
  Board's hook `board.work-dispatch` (Board declares it, Loops contributes the taker; Board never imports Loops). The order is
  `{action: stop, task, project, as, kind, key, why}` and the taker must be idempotent by `key`. Loops takes it for a make task: it ends the
  active rounds at once (every role stopped) with the board's words as the reason. A stop with no taker, or no active rounds, is not taken; a live
  non-lead helper that holds the task is stopped like any other.
- **EMERGENCY PREEMPTION is NOT built here (follow-up E6p).** The owner's model line is "may pause (never kill) one lower running task", but the
  plan the board APPLIES pauses nothing (`ScheduleInput.preemption: false`, set when a dispatcher acts on it): no task is paused, stopped or resumed
  for an emergency, an emergency waits for a free slot like any task of its rank, and no start counts on a place a pause that never happens would free
  (round 7: both caps, a victim heavier than the emergency). `fy board plan` with no dispatcher still names who WOULD be paused. Pausing a make task is
  two halves that are never one write (the board's helper, Loops' rounds); it ships as its own change with ONE durable pause record per task. The code
  of the earlier rounds is kept on the branch `work/c65-e6p-preempt`.
- **A task the sweep failed has its work stopped** (a make or watch task through the hook; a HELPER politely), and the plan is made again IN THE
  SAME TICK (once more), so an emergency does not wait a beat behind a failed task (B12). **A session is stopped ONLY when Ferrets' lineage proves it
  is a helper** (it has a parent) and it is not the topic's own lead; a lead, a session Ferrets cannot read and a holder nothing can classify get a
  mailbox note and are never stopped, whether or not the task has a topic ("a lead session is never stopped for one task"). Every task a sweep fails
  in the tick, the second sweep's included, is stopped by the pass that sees it: the bound on replanning never drops a stop.
- **A pass starts at most 8**; the rest wait for the next plan.
- **Kicks are debounced.** A board write, a ferret start and a ferret change each ask for a run; a burst is ONE run, two seconds after the
  first (`kick-gate.ts`), so the job never reads the open board twice back to back. The 30-second beat still runs when nobody asks.

### Must fix before dispatch defaults on (E6h)

**Status: round-one hardening is implemented; the executor is superseded by E6h-v2 (intent reconciler) before dispatch can default on** (dispatch still ships DARK; turning it on stays the owner's held loosening). Where each lives, and what is still declared:

| #   | Fixed by                                                                                                                                                                                                                                                                                                                                 | Declared edge                                                                                                                                                                                    |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Loops marks each unended role of a closed round `open: false` (`board.round-roles`); Board counts every live role toward occupancy and deducts only open-round roles from the run's weight                                                                                                                                               | a round whose `ended_at` is never written reads as open (conservative: it over-reserves nothing)                                                                                                 |
| 2   | the lead-wait applies only to a genuinely unassigned make or watch task; an ended helper reaches the holder rule                                                                                                                                                                                                                         | none                                                                                                                                                                                             |
| 3   | `startability` judges the same effective work stages and ended-holder candidates as the plan; a persistent refusal writes one stall and one note, takes no slot, and survives the second plan. Retiring a terminal request advances `startGeneration`, never `starts` or `launches`                                                      | the second plan runs once per tick (the existing replan bound)                                                                                                                                   |
| 4   | the plan reports `stopping` (a failed task a live ferret still holds); every tick hands them to the dispatcher again, which re-checks holder and lineage                                                                                                                                                                                 | none                                                                                                                                                                                             |
| 5   | every effect crosses `ActGate` after preparation: it reads the effective switch and one revision-guarded snapshot (open board, roster holdings, W2 eligibility and live roles); assignments carry that revision into the write transaction                                                                                               | any intervening board revision conservatively defers the effect to the next tick, with the reason recorded                                                                                       |
| 6   | a paired device Gate proves lacks `fleet.configure` is recorded as `owner via limited-device`; the scheduler starts a helper only when the newest move into `work` that is not the scheduler's own was made by the owner, a ferret, the daemon for a ferret or a device with `fleet.configure`; otherwise the task waits with the reason | a move recorded BEFORE this change has no marker and reads as the owner's; an unattributable task waits                                                                                          |
| 7   | the assignment durably stores `work.delivery` (stable generation key, message, carrier and retry state) before sending. Send, fate and retry use that same key even after `starts` changes or a daemon restart. A missing Mailbox record, including Conversation off, is retried after a minute, doubling, at most four times            | a carrier given up on is released and excluded for this assignment; its helper is stopped only when idle on every other step and role, freeing the slot for a new helper under the ordinary caps |
| 8   | the scheduler admits continuations through the same readiness and limit rules as starts; `ActGate` rechecks current blocks, stage, holder and unit availability immediately before the assignment and each delivery effect                                                                                                               | a board revision that moves during preparation defers the effect to the next tick                                                                                                                |
| 9   | starts and continuations use `holderAction` for chosen ends and the replacement cap; the durable helper-launch count is separate from assignment and request generations                                                                                                                                                                 | legacy rows without `launches` use their existing `starts` count until the next assignment                                                                                                       |
| 10  | the dispatch snapshot reads the open board, holdings and W2 eligibility under one guarded revision and explicitly requires whole reads; units and trains keep answering with quarantine notices                                                                                                                                          | dispatch has no open-board fallback                                                                                                                                                              |
| 11  | continuity uses W2’s same-project file and dependency membership, including a completed step without a dependency, without widening eligibility. A carrier is a live helper, not the topic lead, and idle across every current stage and live round role; the scheduler reserves it once per pass                                        | an idle helper in two disjoint units takes one step; the other starts a new helper                                                                                                               |

The original findings follow as the record of what each fix answers.

The reviews of rounds 8 and 9 of E6 and of round 1 of W1 (GPT) found these edge cases in LIVE dispatch. None blocks while dispatch is OFF (nothing starts, stops or orders, and every other behaviour is the base's), so they are
listed here, not fixed in E6; they are the inputs of **E6h** (the hardening that turns the default on, built with the wave starter W1, by the same author). Each has a
named probe in the review (`reviews/3752-r8-gpt.md`, `reviews/3752-r9-gpt.md`):

1. **Closed-round reviewers still count against the reservation (r8 2).** Live reviewers of a CLOSED round are subtracted from the run's weight as if they filled the
   next round's places, so another task starts and the next round's roles then make more workers than the cap. Count earlier live roles toward occupancy and
   deduct only the roles that fill the active round's reservation (Loops supplies the run and seat facts, or enforces the shared cap at role admission).
2. **Ended helpers of make and watch tasks never reach holder recovery (r8 3).** A make or watch task whose stored assignee is not live reads as "unheld" and waits on
   its lead, so a completed helper is never handed back and a crashed one is never replaced. The wait must apply only to genuinely unassigned ordered tasks.
3. **Assignments that cannot start can still starve eligible work (r8 4).** A task the dispatcher refuses (no topic lead, no folder) or whose start Ferrets refuses with
   a terminal `start_failed` reservation keeps getting the only assignment while startable work waits. Keep ineligible work visible without taking a place, let the same
   tick consider the next eligible task, and reconcile or retire a terminal start key.
4. **A transient stop failure drops the stop for ever (r8 5).** A deadline-failed task's stop that throws once is not retried on later ticks (and a daemon exit between
   the failed write and the dispatch loses it). Persist the stop intent with the failure, or reconcile failed work that still needs stopping on later ticks, re-checking
   the holder and its lineage so a retry never stops a lead.

5. **Switching the mode during a tick (r9 1).** The planner reads the config for the plan and again for the report, and the dispatcher reads the switch again before each start, so
   turning dispatch on or off while a tick runs can apply a plan made under the other mode (a plan made off, with no reservations, applied on; or a second start sent after
   the switch went off). Capture the config used for the applied plan together with its reported mode, replan if the effective mode changed before application, and recheck the
   mode before each start, stop, resume or order after an async read.
6. **Who may lead the scheduler to start a ferret (train 10 security check).** With dispatch on, the tick starts a helper for a ready make task, and
   a device holding only `fleet.use` can create a task or move one to `work`. Today the only governed door is the owner-held switch
   (`work.dispatch`, a held loosening), so the scheduler's starter (`adapters/scheduled-ferrets.ts`) is named in the fleet-write STARTERS
   table with no route. Before the default turns on, decide and enforce how a start is authorized per task (for example: the scheduler starts
   only for a task whose move into `work` was made by the owner, a ferret, or a caller holding `fleet.configure`, as `POST /v1/rounds/:task/start` asks).

7. **The hand-over to a unit's agent does not reach it, and a failed delivery is not retried (W1 r1 1; `reviews/3939-r1-gpt.md`).** The next-step message goes through `boardTell`, whose
   Conversation adapter redirects a board nudge to the helper's LEAD, so the agent is focused but never told; and a `told` that throws still reports the step as continued and persists the
   assignee, so no later plan retries. Use an authorized direct-to-helper delivery seam with a durable, idempotent pending delivery (or a reconcile after a failed or held one), and test the
   production adapter path, the retry, and Conversation being unavailable.
8. **A continuation bypasses scheduler readiness and the owner's limits (W1 r1 2).** The agent is added to the plan as a holder BEFORE the scheduler judges the step, so a step with an open block,
   a scope with `maxRunning: 0` or a spent `usdPerDay` is still handed over, and a blocked first step suppresses a genuinely ready one behind it. Choose the unit's front from the scheduler's
   own ready candidates (dependencies, world blocks, closed, deadline) and let the scheduler admit a named existing holder with the right incremental slot and spend accounting; dispatch only
   accepted continuations and re-check eligibility at the hand-over.
9. **A continuation skips E6's chosen-end and replacement-cap rule (W1 r1 3).** A step whose previous holder ended by its own `signal done`, by the owner's stop, or after the replacement cap is
   handed to the unit's agent instead of going through `holderAction` (hand to the lead, or replace at most 3 times). Apply `holderAction` to the step's current holder and start count first, honour
   the hand-to-lead path, and continue only when a replacement is allowed.
10. **The scheduler's unit membership differs from W2's (W1 r1 4).** The planner derives units from the open Work tasks plus roster stand-ins, while W2's read uses the eligible set (`workAt`: plans,
    work, built, proven and stalled; dropped and archived left out). A proven file-only bridge task joins F2 and F3 into one unit in W2 and in none for the plan, so both are assigned. Read W2's
    authoritative eligible set on the same guarded snapshot, keep occupancy and unit membership distinct, and test the proven bridge, dropped and archived exclusions and several rows of one live ferret.
11. **Agent continuity does not survive a real completion, and the agent is not picked from real availability (W1 r1 5).** A find-out or act task completes `work -> done`, which is in no unit, so its
    live agent is never found and the next step starts a NEW ferret; the rule only matches `built`/`proven` (make milestones). A built make step held by the lead yields a continuation the dispatcher
    refuses every tick and never falls back from; a `plans`-stage holder is treated as idle; one agent holding built steps of two disjoint units gets BOTH continuations in one pass. Keep the unit
    agent across completion without changing W2's eligibility, select it from live-helper and idle facts (role and work occupancy), reserve it once per pass, and fall back to a start for a non-helper.

Declared gaps: a task handed back after the crash cap ("failed 4 times") that the lead moves back to `work` WITHOUT assigning a helper is parked again at once (the lead is told once per start count: assign a helper instead); an unheld make or watch task with no taker that can start it (the lead's round plan, E11) is refused in words on every tick
until E11 lands; a failed task whose ferret could not be stopped keeps its slot and is retried by each tick;
the live roster read at the start is
the one the plan counted, so a start the owner makes by hand between the plan and the dispatch can exceed a cap by that one ferret until the
next plan sees it. Realworld note: this needs a real harness, so there is no SIT; the dispatch is proved against a real store with a fake roster.

### One agent per unit: the wave starter (Work wiring W1)

With dispatch on, every **ready unit** ([work units](#work-units-work-wiring-w2)) gets its agent each tick, up to the project and machine caps (E5': every ferret counts, round roles
included), and **a unit has ONE agent**: the pure rule is `daemon/lib/work/unit-steps.ts`.

- A **step** is a leaf Work task at `work` (or stalled on its way back to it) that no live ferret holds. A make or watch task nobody holds is no step (see the declared gap below).
- Of the ready steps of ONE unit only the **first in the unit's build order** runs; the others wait with the stalled code `unit` ("its unit's step &F2 is built first, by the unit's
  one agent") and take no place. While a live ferret holds a step of the unit at `work`, every ready step of it waits for that one.
- When the unit's agent has **finished its step and is still alive** (its steps are built or proving, it holds nothing at `work`), the SAME agent takes the next step: the tick hands
  the task over (the same write, `assigned` event and `starts` + 1 as a start), tells the agent ("the next step of your unit") and focuses it, and **starts no ferret**. The plan
  holds the step as that agent's, so it adds no place: a unit's next step never waits behind a cap its own agent is already counted in. The agent must be a live helper (Ferrets'
  lineage) and not the topic's lead; anything else is refused in words and the step stays unstarted.
- When the agent is gone, the next step starts a new helper like any ready task. `fy board plan` shows the hand-over as "would continue &F3 with <agent>" and the report's `continues`
  and the dispatch report's `continued` carry it. With dispatch off none of this exists: the plan is the plain reading, so two ready steps of a unit are both assigned.

**Declared gap: the scheduler does not start a make task's rounds or a watch; a default round plan per project would be an owner setting, not designed yet.** Starting rounds needs the
runtimes of a builder and two reviewers of different makers, the task's folder and a lead; a watch needs the owner's approved spec. None is on the task, so make and watch rounds stay the
lead's own (`fy round start`) until E11, and such a task waits with the stalled code `lead` and takes no place.

## Work units (Work wiring W2)

Tasks that share a claimed file or a wait are ONE unit, built by one agent on one branch: [work-units.md](work-units.md) owns the rule, `GET /v1/board/work/units` and `fy board units`.

Ready units then merge together in trains: [work-trains.md](work-trains.md) owns the rule, `GET /v1/board/work/trains` and `fy board trains`.

## Dependencies

A task waits on another with `dependsOn`, stored on the dependent. `blocks` is the inverse and is derived, never
stored.

- `until` is `shipped` (the default) or `released`: how far the dependency must get before the dependent may advance.
- While a dependency is not done, the dependent can move sideways or back but not on (`blocked-by`). Only the owner
  overrides it, with a reason (`fy task depend --override`).
- A cycle is refused (`cycle`), and a task does not depend on itself.
- When the last blocker ships, the dependent's assignee hears `&F20 unblocked: &F18 merged` on its next message.
- A ferret may add a dependency only from its own task.

### Clashing claims queue the later task

The owner: _"make sure that features that will conflcit gets "queued up", and add depends on on the board, and wait
for that feature to be built before merging."_ (&I38; the design is
[design/clash-queue.md](design/clash-queue.md)).

- **A claim is a file or a folder** the work will touch: `fy task create --file <path>` or `fy task file <id> <path>`.
  The task's lead claims at brief time, and the ferret holding the task may claim and release files on it too.
  Claim the shared hot files when the work touches them: `packages/daemon/bin/fyd.ts`,
  `packages/protocol/src/lib/daemon-features/index.ts`.
- **Two claims clash** when the paths are the same, or one is a folder the other sits inside (`packages/daemon`
  holds `packages/daemon/bin/fyd.ts`, not `packages/daemon-x`). `.` is the whole repository, and `./` or `..`
  inside a path are read as the path they name.
- **The daemon queues the later claim.** In the same write as the claim, the claiming task gets a `dependsOn`
  (`until: shipped`) for every open task on the same board that already claims a clashing path and has not shipped
  (backlog included), plus a note: `queued behind &F18 to merge: both claim knip.json …`. The dependency is on the
  task whose PR **ships** the clashing work — the clashing task itself when it has a PR of its own (open, not polled
  yet, or merged) or no parent, else its parent's shipping task — because a helper sub-task with no PR closes when
  its ferret finishes, long before its lead's PR merges. A finished helper's claims keep counting until then. Both are recorded as the
  daemon's, acting for the session that claimed. The command prints the note back. Claims and dependency writes
  share one board-wide section, so two clashing claims cannot miss each other.
- **Never queued:** a task in the same shipping unit — the same shipping task, an umbrella lead and the tasks under
  it, or a PR in flight they both link (an old merged PR they both kept does not count, and a child with its own PR
  is a separate merge from its lead's) — a task it already depends on, one it took out of its queue with
  `fy task undepend`, and a wait that would close a cycle between tasks (the one `blockCycle` rule, recorded Work holds included) or between two PRs' units (that clash leaves
  a note instead). The rule is `ShippingUnits` in `packages/daemon/src/lib/board/shipping-unit.ts`.
- **One invariant, enforced at the end of every write that changed what the queue judges.** There is ONE view of a task,
  `queueView` in `queue-view.ts`: the task with only what is known to be unread taken out (its event window, its prose, its display
  order, its snooze, who asked, the visibility, where it landed). The clash queue (`planClashes`, `settleClashes`) and the merge gate
  (`mergeGateOf`) read every task through it (`queueBoard`), and the settle trigger (`queueMoved`) compares the view of the
  task before a write with the view after it, on EVERY write path: a write (a claim or release, a dependency, a PR link, a drop or
  reopen, a reparent, a REFILE, a move into or out of a closed lane, a Work stage), a create and a spawn (a task BORN with claims, or
  one that ships or waits, counts as changed; a create with claims settles inside the section that made it), and a ferret's archive
  or revive of its steps (a task that leaves the open board or comes back). A field a task gains later is in the view until
  someone proves the queue never reads it, so a new field over-settles and never under-settles. An archived closed task needs none:
  the gate reads a lead's closed children archived or not. Every wait the merge gate derives from the claims
  is a stored row, so `blockedBy` shows it and `undepend` — the documented waiver — takes it out. The write runs the clash
  queue again (`settleClashes`, called once by `applyAction`) in the gate's own order (`ClaimOrder`, one rank per unit), then the
  settler (`clash-settler.ts`) settles every other task the same way, one daemon write each, until none changes. The scan, the
  re-judge inside each write, a write's own queue run and the merge gate all read ONE board (`openWorking`: the open tasks plus the
  closed children of tasks read), so a helper that already closed is seen exactly as the gate sees it. A settle walks the whole
  board once per round (O(n²) in the tasks that claim: ~0.3 s at 150 claiming tasks, ~0.7 s at 450 on a laptop); it runs inside the
  board-wide dependency section, so a board of thousands of claiming tasks would want it narrowed to the tasks that clash. So a wait a person freed
  (`decision`, `legal-review`, any non-ship kind) comes back as the claim wait while the claims still clash; a wait the
  claims no longer ask for (a released path, a new order) is taken out by the daemon (a retirement, never a waiver); a row the
  target's own event already freed is replaced by the claim wait while the target has not shipped. The one declared exception
  is a wait the queue **refuses to store** (it would close a loop between tasks or PRs, or pass the dependency cap): it is
  not a row and says so in a note. Held by a property test over random sequences on real SQLite
  (`clash-invariant.property.test.ts`).
- **Only the merge waits**, as the owner put it: _"wait for that feature to be built before merging"_. Both tasks are built at once; the later one's PR
  merges after the first ships, then rebases. `fy task merge-gate <pr-url>` (over `GET /v1/board/merge-gate?pr=`)
  answers for the merger from ONE read of the board. A PR ships a **merge unit**: every task not dropped that links
  it, and every task not dropped riding one of those tasks' units (its helpers, finished or not, and an umbrella lead
  above it). Units change after a claim lands (a task opens its PR, a helper finishes), so the gate does not trust
  the daemon's claim-time depends-on: it derives the **clash order live** — of two units whose claims clash, the one
  that claimed first merges first, by one rank per unit (the earliest claim of any task riding it, then of the tasks
  riding only it, then its key), so no set of PRs ever waits in a circle — and adds the dependencies a person made. **One task across several repos** also waits in the project's repo order (the
  `repos.order` of its settings file, else the order the repos were found in): a PR of a later repo waits while an earlier
  repo's PR of the same task is open (a merged, closed or never-read one holds nothing), and the answer's `repoWaits`
  names it. Exit 0 when the unit waits on nothing; 1 (printing `&F20 waits on &F18 (until
shipped)`, or `merge AtomiCloud/zinc#12 first`) when it does; 2 when it cannot tell — the daemon is down or predates the gate, a task on the machine is
  unreadable (it might link the PR), or the URL is not a PR. The merger treats 2 as "do not merge". A task inside the
  unit, or one linking the same PR, never holds it; nor does a unit that shipped or was dropped.
- **To jump the queue**, the task's lead removes the wait on purpose: `fy task undepend <id> <other> --reason
"<why>"` (when the gate names a wait the board has no depends-on for, `fy task depend` it first). The owner may
  override a SHIP wait instead (that is a waiver too: the gate honours it). An owner override of any other kind (`legal-review`,
  `decision`, a custom one) frees that one dependency and waives nothing: the claim wait replaces the overridden row while the
  claims still clash. Releasing a claim does not remove a person's dependency. A typed
  `unblock --on` waives the clash order the same way ONLY when it frees a ship wait (`build-after`, `release-after`, or the older
  `shipped` / `released`) while the clash queue holds the task behind that target at that moment (the claims clash, the target's
  unit claimed first, read from the open board, helpers included); the event records it (`waives`) and the task's released fact
  follows that flag alone. Freeing any other kind (`legal-review`, `decision`, a custom one), a ship wait before the claims
  clash, or one the queue would not hold, never waives a clash: the claim wait is written back. An open `dependsOn` wait of any kind on the unit also holds the PR's merge (the gate adds it).

## Agenda and tasks

An agenda item names the task it is about. `fy agenda add --task <id>` sets it, defaulting to the calling
session's focus task ([agenda.md](agenda.md)). The task's view then derives `openAsks` (every open agenda that
carries it), and a task whose agenda carries its open [task ask](#tasks-show-progress-their-asks-ride-the-agenda) is never stale. The link is optional
in the agenda's schema, so an item raised with no focus task simply belongs to no task; the board import creates a
task for the open items it finds that name none ([board-import.md](board-import.md)).

## Start a ferret on a task

The owner can start work on a task that has nobody working on it, from the Warden's notice or from the task
(`POST /v1/board/tasks/:taskId/start`; [agenda.md](agenda.md#the-machine-agenda) draws the buttons).

- **It starts a NEW ferret on the task**, never the old assignee: that one may be gone, may have been started for
  another repository, or may carry a focus the task has left. The client sends only the task id; the daemon decides
  the rest, through the same start `fy new --task` makes (`SessionCards.open` over an existing task):
  - **the task** is the new ferret's focus task and its anchor, and is assigned to it (the start moves the task into
    its working lane);
  - **the folder** is the task's own project's folder, read from the task as it is now, so a task refiled to another
    project starts there; a task under no project folder is refused in plain words;
  - **the runtime** is the machine's default;
  - **the brief** is built from the task: its ask, summary, why it exists, context, how to test it, links and last
    events (`startOnCardBrief`, over `focusCardBrief`).
- **A closed or dropped task is refused** — "This task was closed; reopen it first." — checked inside the same
  per-task step that starts the ferret, and again after the launch. The recheck reads the WHOLE task, not only the
  assignee: `tasks.open` assigns the new ferret before it launches, and a close in between drops the task but keeps
  that assignee, so the recheck also stops the new ferret when the task is dropped or sits in a closed lane. A move
  into a closed lane is refused by `assignTo` as well ("reopen it before you …").
- **A launch that failed is refused in words.** The session service returns a failed view, not an error, once the
  session record exists; the start reads that view and answers `invalid` with "No ferret was started on &X:
  <reason>", never `started: true`. A failed view is not proof nothing runs (the lifecycle can fail AFTER delivering
  the first turn), so the start stops that session's pane first; if the pane will not stop, the refusal says so and
  asks the owner to check it before starting another. A retry therefore never runs two panes: a session the
  lifecycle recorded as `kill_failed` is terminal to the roster, but the start (and only the start) counts it as
  still holding its task (its assignee, or the task as its focus) and refuses with "A ferret on &X could not be
  stopped; stop it first."
- **A task a live ferret holds is not started again.** Its assignee, its owner (unless the task is unclaimed in the
  backlog), or any live ferret whose focus it is, counts. The answer is `200` with that ferret and `started: false`,
  and the notice swaps its button for **Open its chat**; its line reads "&B1 … — a ferret has picked it up."
  That answer is remembered per key like any other, so a lost reply followed by the holder finishing still gets
  the same answer on retry, and no new ferret.
- **One action key per click.** The PWA sends a key with each Start click as `x-fy-request-id`, and sends the SAME
  key on a retry of a click that got no answer. The daemon remembers the result per task and key (a bounded
  in-memory map, separate from liveness) and returns it: a retry after a lost response gets the first start's answer
  even when that ferret has already finished, and starts no second ferret. A new click carries a new key, so it may
  start new work. A request without the header is its own click.
- **Alone per task.** The check and the start run one at a time per task, so a second client racing a start gets
  the first start's ferret back (`started: false`) instead of a second ferret.
- **The person's act only.** A ferret, even a lead, is refused (`forbidden`); the route spine also needs the
  `fleet` capability at operator minimum for a caller who is not on this host. Closing the task is the other way
  out (`drop`, with a reason, as `fy task drop --reason` does).

## The turn-end check

When a turn ends, the daemon reads it (`packages/daemon/src/lib/board/turn-check.ts`) — **only on a board that is
on** ([The board is opt-in](#the-board-is-opt-in)). If the turn did **mutating work** while the session had **no focus
task in an open lane**, the ferret gets one queued message:

```text
You changed code this turn without a task. Create one (fy task new …) or record why not: fy task skip "<why>"
```

- **Mutating work** is the turn's own tool calls: an edit tool (`Edit`, `MultiEdit`, `Write`, `NotebookEdit`,
  Codex's `apply_patch`), or a shell command running `git commit`, `git push`, `fy new` or `gh pr create`. A
  read-only turn — questions, research, a plan — never triggers it.
- **An open lane** is any lane whose category is not `closed`, on a task that is not dropped. A focus task that is
  gone counts as none.
- **At most once an hour per session.** The send id carries the hour, so a turn end seen twice is one message.
- **A turn the check started is never checked**, so answering it cannot loop.
- **When in doubt it says nothing**: a transcript, session or task it cannot read sends no message.
- Each nudge is journalled on the session as `board.unfiled-work`, with the work it saw.

The check is a queued nudge, not a refusal to end the turn (`board-design.md` §7, decision 2).

### The gate check

A task that reaches a gate stage asks the owner through **one** agenda: the daemon puts its task ask on the agenda
that carries the task, so there is never a task notice and a second agenda item for the same thing. A ferret that
also raises its own item on that task makes the owner answer twice, so a second check reads the same turn end
(`packages/daemon/src/lib/board/gate-check.ts`, `BoardGateCheck`). If the turn raised an agenda item (`fy agenda add`,
or an `*_ask_owner` tool) that is open on a task **currently** in a gate lane, and ANOTHER open item on the same
agenda carries that task's open ask, the ferret gets one queued message per item:

```text
&F412 already asks the owner on ^A31, which carries the task: say yours there (fy agenda answer A31 "<what you need>"), then drop ^A44: fy agenda dismiss A44
```

- **Once per item.** The send id carries the item, so a turn end seen twice is one message.
- **A turn the check started is never checked**, so answering it cannot loop.
- **Only on a board that is on**, and never for a sub-ferret (it raises no agenda items).
- **When in doubt it says nothing**: no carrying agenda to point to, a task or session it cannot read, or a turn whose
  start time is unknown sends no message.
- Each nudge is journalled on the session as `board.gate-nudged`, with the items it named and their tasks.

## `fy task skip "<why>"`

Records that this session's work needs no task — chit-chat, or the owner said not to track it — as
`config.boardSkip` (`{ reason, at }`) on the calling session, through `POST /v1/board/skip`. Only a ferret records
one, and only for itself; the owner has no session to record it on. While a skip stands the turn-end check stays
quiet. Taking a task (`fy task create`, `fy task focus`, a start) clears it, so a later ask is checked afresh.

## `fy ps`

The TASK column shows each session's focus task and its lane (`&F18 Plan/Design`). A running ferret with no task
shows `—` in amber.

## Commands

Every `fy task` verb takes `--session <id>` (act as that session instead of the ambient one) and `--json`.

| Verb                                              | Does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fy task create`                                  | make a task: `-k/--kind`, `-t/--title`, `--summary`, `--ask`, `--ask-source`, `--premise`, `--context` (each repeatable, one bullet each), `--term`, `--brief`, `--brief-file`, `--how-to-test`, `--how-to-test-file`, `--workflow`, `--depends-on`, `--parent`, `--assignee`, `--project`, `--lane`, `--file`, `--pr`, `--branch`, `--doc`, `--private` or `--public`; asks the daemon first and refuses a strong duplicate unless `--new` (or `--related <id>` notes that task instead), lists weaker related tasks, and refuses an umbrella task unless `--broad "<why>"` ([One task, one outcome](#one-task-one-outcome)) |
| `fy tidy`                                         | drop your own unwanted tasks and close your own work-tracking agenda items; a dry run unless `--yes`; `--reason`, `--ferret <id>` (owner), `--json` ([Tidy](#tidy-dropping-what-nobody-asked-for))                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `fy search <words>`                               | find tasks and agenda items by what they say; `--kind`, `--open`, `--all`, `--project`, `--limit`, `--json`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `fy task show <id>`                               | print one task                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `fy task show <id> --yaml`                        | the editable document `fy task patch` takes back                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `fy task patch <id> --file <f\|->`                | change the task as ONE YAML or JSON document: one atomic edit ([Patch](#patch-a-task-as-one-document))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `fy task move <id> <lane>`                        | move it; `--reason` is required for a move back                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `fy task trigger <id> <event>`                    | report an external event for a task (`pr.review_approved`, `deploy.done`); the daemon moves it if a lane waits on it. A sub-ferret may run it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `fy task focus <id>`                              | attribute this session's work to the task                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `fy task skip "<why>"`                            | record that this work needs no task                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `fy task block` / `unblock`                       | mark or clear a block; `--kind`, `--on`, `--freed-by`, `--nudge` (Work block kinds)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `fy task depend` / `undepend`                     | add or remove a dependency; `--until <kind>`, `--freed-by`, `--override <why>` (owner)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `fy board plan`                                   | what the scheduler would start or leave waiting now, and whether dispatch is on or off; reads only, `--json` ([The scheduler](#the-scheduler-who-would-run-who-waits-work-wiring-e5))                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `fy board units`                                  | which tasks one agent builds on one branch (a shared file or a wait joins them); reads only, `--json` ([Work units](work-units.md))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `fy board trains`                                 | which ready units merge together in each train, and why a unit waits; reads only, `--json` ([Work trains](work-trains.md))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `fy task merge-gate <pr-url>`                     | whether a PR may merge as far as the queue goes: exit 0 free, 1 a task it ships waits on another, 2 cannot tell ([Clashing claims](#clashing-claims-queue-the-later-task))                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `fy task drop --reason`                           | drop a task                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `fy task reopen <id> --to <lane> --ask "<words>"` | reopen a finished task with the owner's new ask                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `fy task clarify <id> --source`                   | append verbatim words to the original ask                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `fy task link`                                    | attach one `--pr`, `--branch`, `--commit` or `--doc`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `fy task assign`, `note`, `order`, `file`, `edit` | assignee, a note, manual order, expected files or folders (a clash queues the task), edit the text fields; `edit --visibility public\|private` ([Public and private tasks](#public-and-private-tasks))                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `fy task refile <id> --project`                   | move a task to another project's board; `--lane`, `--reason`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `fy board`                                        | the board; `--project <name\|all>`, `--ferret`, `--mine`, `--private`, `--all`, `--kind`, `--pr`, `--activity`, `--state`, `--closed`, `--query`, `--json`, `--md`                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `fy board lanes propose\|show\|edit`              | read or change a project's lane set; `--project`, `--rename`, `--remove`, `--into`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `fy topic tasks <topic>`                          | a topic's tasks: lanes, counts and the live to-do list ([Topics on the board](#topics-on-the-board-work-wiring-e7b))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `fy topic split <topic> <task>...`                | suggest a split: raises ONE agenda for the owner; `--title`, `--why`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `fy topic move <topic> <task>...`                 | move top tasks to `--to <topic>`: the owner, or the lead with the owner's yes (`--agenda`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `fy board decisions`                              | the owner's open decisions ranked by what they free; `--topic`, `--json`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `fy board workflow show`                          | each lane in order as a GATE (its options and where each sends the task) or AUTO (what moves a task in); `--project`, `--json`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `fy board workflow edit --lane <id>`              | make a lane a gate (`--gate "<Label>=<next\|close\|reopen\|lane:<id>>"`, up to 3) or automatic (`--auto <trigger,...>\|none`); version-checked through the lanes edit route, so a sub-ferret is refused as for `lanes edit`                                                                                                                                                                                                                                                                                                                                                                                                   |
| `fy board history`                                | what happened to tasks across a project, newest first, one line each; `--project`, `--topic`, `--before`, `--limit`, `--json`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `fy board status`, `fy board on\|off`             | whether the project uses the board; switching it is the owner's ([The board is opt-in](#the-board-is-opt-in)); `--project`, `--json`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `fy board import`                                 | import the old task files ([board-import.md](board-import.md))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `fy project add <path>` / `ls`                    | register a folder as a project; list projects                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

The routes behind them, all needing the `fleet` capability at operator minimum for a caller off this host
([grants.md](grants.md)):

| Route                                           | Does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/board`                                 | the board view; `visibility=public\|private\|all` (default `all`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `GET /v1/board/find`                            | one page of tasks (a lane, a parent, ferrets), or `since=N`: what changed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `GET /v1/board/counts`                          | the header's counts and each lane's count                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `GET /v1/board/tasks/:taskId/history`           | a task's history behind its window, newest first                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `GET /v1/board/history`                         | a project's history, newest first; `project`, `topic`, `before`, `limit`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `GET /v1/board/ids`                             | every task id on the machine, ids only: what `&F12` is proved against                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `GET /v1/board/merge-gate?pr=`                  | whether a PR may merge as far as the queue goes, from one read of the board                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `POST /v1/board/tasks`                          | create a task                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `GET /v1/board/tasks?legacyRef=`                | find the task an imported task became                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `GET, POST /v1/board/tasks/:taskId`             | read a task, or apply one action to it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `POST /v1/board/tasks/:taskId/start`            | the owner's start of a NEW ferret on the task (or the live one that holds it)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `POST /v1/board/skip`                           | record `fy task skip`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `POST /v1/board/import`                         | run the import                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `GET /v1/board/projects`                        | list projects                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `GET, POST /v1/board/projects/:projectId/lanes` | read, propose or edit a lane set                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `GET /v1/board/projects/:projectId/needs`       | what waits on the owner in a project, as two parts the app adds up: `tasks` (the board's indexed counts of the project's to-test lanes, Work's Proving included; the one task's id; the first lane that holds one) and `asks` (the owner's open asks on the boards of the ferrets at work in the project, by the board's own rule, that no counted task stands for; the one ask), `asks: null` when the caller may not read the owner's asks (a ferret). Asks `fleet.use`; 404 for a project the registry does not know; 503 with a sentence when the count could not be made in full |
| `GET, PUT /v1/board/projects/:projectId/switch` | read whether the project uses the board; set it (the owner only)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `GET /v1/search`                                | find tasks and agenda items by any words ([work-search.md](work-search.md))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `POST /v1/search/related`                       | the related check before filing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `POST /v1/tidy/plan`                            | the calling ferret's tidy plan: what to drop, close and keep (read-only)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

A write that fails answers with one of these codes: `invalid`, `not-found`, `forbidden`, `reason-required`,
`owner-gate`, `blocked-by`, `cycle`, `unknown-lane`, `no-lane-set`, `version-conflict`.

**The app reads the board one page at a time; it never reads it whole.** `GET /v1/board/find` answers one
scope: a lane of a project (`project` + `lane`), a task's live children (`parent`) or the tasks some ferrets own or hold
(`ferrets`). A page is 25 tasks by default and never more than 50; `next` is an opaque cursor that names the filter it was
made for (another filter refuses it), and a filter that matches almost nothing is paid for at four batches a call, so the page
may be short and still name a `next`. `version` is read BEFORE the rows, so `GET /v1/board/find?since=<version>` can never
miss a write: it answers the tasks as they are now (`tasks`) and the ids that are `gone` (archived, or no longer in the
scope), and `reset: true` when it cannot serve the cursor (ahead of the board, or over 200 changes waiting): the client reads
its pages again. The client rule is to replace a task by id, remove any task that no longer matches its query, drop `gone`,
and keep `version` as the next `since`. A task in a page carries its structural history and its newest five events
(`historyBefore` names the older page, read from `GET /v1/board/tasks/:taskId/history`). `GET /v1/board/counts` answers the
header's numbers and each lane's count over the open set (at most 5,000 public open tasks by design, from the `tasks_open`
index), cached for 30 s per query and board version (a write is counted at once). A lane's count is public, not-dropped tasks
whatever the filters say, so with a state, kind, PR or activity filter on, a lane's number can be larger than its filtered
page (declared gap). The page, the counts and one task's read are **held** on the device and answer an etag over their
body ([the Board's held pages](security/held-board.md)). `GET /v1/board` and `GET /v1/board/ids` remain for the CLI and the
reference proof; the app calls neither for a board. **Declared gaps:** a deep-linked open task outside every loaded page has no
"running on"; the archive's
"dropped" list scans lanes at no more than four batches a call per lane (no index on dropped); the chat reads its ferret's
and relatives' tasks by id order, a few pages, and reads the focus task by id besides, so the chip never depends on paging.

The PWA shows the board as kanban, list, tree, dependencies and archive views, and opens a task from `&F412`
wherever it appears ([reference-standard.md](reference-standard.md)). It is **read-only for the owner**
([The owner's Board is read-only](#the-owners-board-is-read-only)); these routes stay for ferrets and the CLI.

## Gaps and work in flight

- **Lane proposals: what is not covered yet.**
  - A daemon or app from before waiting proposals reads a lane file without `pending` and, on its next write,
    drops it; a later proposal can then be given a number an old, still-open task names. Its Accept takes the
    newer content.
  - A first proposal raised by `InferredLaneProposer` for a sub-ferret puts the task on that sub-ferret's agenda,
    where its lead may edit the daemon's item (not answer it).
  - An Accept on the agenda records the owner without saying it came on the admin token (`confirmedVia`), unlike
    the lanes route.
  - When the owner accepts, the lanes are stored first and the tasks moved after; a move that fails leaves those
    tasks in a removed lane, with nothing that retries it.
  - Anything running as the same user can delete a project's lane file under the state home, after which a
    ferret's proposal for it goes live as a first one (the admin-token GAP's class: the host's user is the owner).

- **`fy` cannot report a trigger yet.** The lane editor marks `pr.review_approved` and `deploy.done` as "reported
  with fy task trigger"; until that command exists they are reported with `{ "action": "trigger" }`.
- **`pr.review_approved` is reported, not watched.** The watcher asks GitHub for a PR's state, checks and merge,
  not its review decision, so for now an approval is reported (`{ "action": "trigger" }`).
- **A daemon or an app that predates the two new triggers cannot read a lane that uses one.** Its trigger list is
  closed, so a lane set naming `deploy.done` or `pr.review_approved` fails to parse there: an older daemon reads
  that lane file as damaged, and a cached older app cannot load the board. No template uses them; add one to a lane
  only once every machine and app runs this release.

- **Only `&F412` is a link in a task's text, and it is not proved.** The task detail sits outside any session and draws
  its text with the Board's own `taskProse` (`packages/plugins/board/app/views/prose.tsx`), not through a reference
  surface, so `^A48` and `@file` in a task's Markdown stay plain text. A well-formed task id (`&B`, `&F`, `&I` or
  `&C` and up to nine digits) is turned into a link to that task's Board path with **no daemon read**: an id that names no
  task is still a link, which is a declared exception to the proof-before-link rule in
  [reference-standard.md](reference-standard.md) §6, held until the Board draws through a reference surface of its own.
- **Another machine's tasks.** The `&F412@mac` spelling for a task on a different machine is not wired. A `parent`
  or `dependsOn` that names a task on another machine resolves to nothing, so it neither blocks nor rolls up.
- **Some messages bypass the pending-context carrier.** Quiet board events ride the next message, but agenda answer
  batches and Warden nudges are still delivered by their own paths, so they are not held for the next turn.
- **Old `&F12` references in the PWA resolve through the project or ferret board slice.** A chat reads one board query
  (`ferret = <session>`, `state = all`) and a reference that is the old id of a task whose `legacyRef` names this
  session links to that task, shown as the old text; a task on the slice with the same id wins. It does not call
  `GET /v1/board/tasks?legacyRef=` per reference. The limit is the slice: an imported task this ferret no longer
  owns or is assigned stays plain text ([reference-standard.md](reference-standard.md)).
- **Per-session task routes.** `/v1/sessions/:id/tasks` and `/v1/tasks` are deleted, not kept as compatibility answers: the board plugin declares no route for either (`packages/plugins/board/manifest.ts`). Nothing in the PWA requests them any more; a unit test scans its source for the spelling.
