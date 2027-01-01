# The project board

The contract for the board: where a ferret's work is tracked. One board per project,
one task per piece of work, lanes the owner can rename, and a daemon that moves a task when a pull request or a
release does. **A project's board is on unless you turn it off** ([below](#a-projects-board-is-on-unless-you-turn-it-off)). This page owns the
subject; the pages it links own their own facts.

| Subject                         | Owner                                          |
| ------------------------------- | ---------------------------------------------- |
| `&F412` and `^A48` references   | [reference-standard.md](reference-standard.md) |
| The agenda and its items        | [agenda.md](agenda.md)                         |
| Who may call the board's routes | [grants.md](grants.md)                         |
| Joining a shaped intent         | [work-join.md](work-join.md)                   |

The skill every ferret gets for planning and splitting work is [planning-skill.md](planning-skill.md).

Where the board is on, most of it is automatic: a start makes the task, a PR and a release move it. The sections
below are the whole contract; the last ones are the part a ferret must do itself, and the backstop that catches it
when it does not.

## A project's board is on unless you turn it off

The owner's decision (27 Dec 2026): "can you turn on board by default?". Before it (1 Nov 2026) every board was off until
the owner turned it on. So:

| The board of …                     | Nobody touched its switch | The owner turned it on or off |
| ---------------------------------- | ------------------------- | ----------------------------- |
| a project                          | **on**                    | what the owner chose          |
| Unfiled (work outside any project) | off                       | what the owner chose          |
| a switch that cannot be read       | counts as off             | counts as off                 |

This holds in a home from before and in a new one, **where the Board plugin runs**: `work: on` in `config/plugins.yaml`. A new home
is given that line by its first start ("All three on", 26 Dec 2026); a home from before without the line has no Board at all, and that is
not changed ([config-files.md](config-files.md#a-new-homes-pluginsyaml)).

**Work from before is not told off.** The first start that knows this default writes its moment to `<home>/state/board/default-on.json`,
once. On a board that is on only by default, the [turn-end check](#the-turn-end-check) and the check for work built before its plan speak
only of a ferret started since then, or of a task made since then. So an update sends no wave of messages to the ferrets that already run,
and a restart makes them no tasks. A board the owner switched on speaks to everybody, as before. A file that cannot be read or written
counts as "since this start". An archived project's board takes no task: a start there makes none, and nobody is told to make one.

A writer or a reviewer that a round starts gets no task of its own: it works on the round's task.

A ferret makes a task when one of these holds

1. the project's board is on (`fy board status`),
2. the task goes under a live task on that board it holds (`--parent`: its own, or one its lead handed it with
   `fy new`), or
3. the owner said **Yes** to its agenda question "Track this on the board?" (`--approval ^A<n>`).

Otherwise (the board is off) it asks first: one agenda yes/no, "Track this on the board?". A task a ferret holds works as it always did,
whatever the switch says. **The daemon enforces this** ([below](#the-daemon-refuses-a-task-nobody-asked-for)): words
alone did not hold, because a person's own instructions that say "record every task" outvoted the Board rule.

| Where the board is off                           | What happens                                                                                                       |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| `fy start`, the app's New session                | no task is made, unless `--task` hands over an existing one                                                        |
| `fy new`                                         | a task only under a live task the lead holds on the child's board (brief or focus), or the one `--task` hands over |
| `fy task new`, `fy task refile` to another board | a ferret's task is refused unless it rests on a live parent it holds there or on the owner's Yes                   |
| the [turn-end check](#the-turn-end-check)        | silent                                                                                                             |
| what the sweep says, a PR or a release           | unchanged: they only ever touch a task that exists, so only a ferret holding one hears them                        |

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
The ferretry board is off, so this work needs no task: put only what the owner must decide or do on your agenda (fy agenda add …). To track it anyway, ask first; once the owner says Yes: fy task new … --approval <item>. The question, as one command: …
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

**GAP: the same user is the owner.** The admin token (`fy --as-owner task new`, an old `fy` without the session
credential) passes, the same GAP the switch has (below; closing it is RF-3, &F291). A ferret runs as the owner's own
user, so it can also write the daemon's files directly — the board, the switch, its agenda ledger — as
[secrets.md](secrets.md) says of every same-user process. The rule stops a ferret that follows instructions, not one
that sets out to forge the owner.

**Only the owner throws the switch**: `fy board on|off [--project <name>]` from their own terminal, or **Use the
board** on the project's page in the app. A ferret's `fy board on` is refused (`403 owner-only`), because the session
it runs in rides on every call. The switch lives in `<home>/board/switch.json`
(`packages/daemon/src/lib/board-projects/board-switch.ts`); a damaged one is refused and never overwritten, and a
board whose switch cannot be read is treated as off.

**A project's board starts on; Unfiled starts off** until the owner turns it on.

**GAP: a ferret without its own credential has the owner's authority.** A call on the admin token with no session
(an older `fy` or harness without `FY_SESSION_ID`, a tool outside Ferretry) cannot be told from the owner at the
machine, so it passes every owner-only board gate — the switch included. It is no longer RECORDED as the owner: a
task's history says `admin-token` — "the admin token (the owner at this machine, or a ferret without its own
credential)" — and only a paired device's act reads as `owner`. A ferret on its own session credential is always
itself (`ferret`), never the owner. Closing the gap for good is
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

| It **drops** a task when …                                                                | It **never** drops …                                   |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| the caller owns or is assigned it, and it is not closed or dropped                        | a task the owner asked for (`askedBy: person`)         |
| its project's board is **off** ([switch](#a-projects-board-is-on-unless-you-turn-it-off)) | a task on a board that is on                           |
| `askedBy` is `agent`: it is the ferret's own work                                         | a task assigned to another live session (a sub-ferret) |

| It **closes** an item when … (any open state: active, snoozed, replied, in discussion)       | It **never** closes …                                                                                                                       |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| it is on the caller's own agenda and the caller raised it                                    | anything the daemon raised                                                                                                                  |
| it is kind `info`, or linked (`--task`) to a task this run drops, or an ask with no question | an item on the owner's turn mid-reply (a reply held or being sent)                                                                          |
|                                                                                              | an item with a question, fields, options or a confirm: listed as "kept: needs the owner" with the `fy agenda done <id>` to close it by hand |

**GAP: `fy tidy` does not see task asks.** It keeps a task or an item only for a legacy gate item (`item.gate`), not for an open task ask (`cardAsks`; `tidy/service.ts`, `tidy/plan.ts`). A follow-up should make tidy treat an open task ask like a gate.

A sub-ferret may run it: its plan has no tasks (the daemon already refuses a sub-ferret's drop) and only its own
tracking items. An older daemon without the route answers 404; the CLI says to run `fy update`.

## Boards, tasks and lanes at a glance

- A **board** is one registered project, or the machine-wide **Unfiled** board for work outside any git repository.
- A **task** is one piece of work. Its id is `<B|F|I|C><n>`, the prefix set by its kind (bug, feature, infra,
  chore). Ids come from one machine-wide counter and are never reused.
- A **lane** is a column of a board: nine fixed lanes (Triage, Discovery, Spec, Ready, Doing, Built, Proving, Done, Parked), each derived from the task's stage and each in one of five categories.
- Only the daemon and the CLI write tasks. The types live in `packages/protocol/src/lib/board*.ts`, the rules in
  `packages/daemon/src/lib/board/`.

## The Board rules

Every ferret is told how work goes at its start, from the Board's own files in `packages/plugins/board/instructions/`; they are the one place of the words:

- `board.md`, a lead: triage first, what is unknown is a Discovery, then Make, Act or Watch; never tiny; the commands of each step.
- `board-helper.md`, a helper: its lead did the triage, it stays inside its part and tells its lead what is unknown.
- `tasks-agenda.md`, `tasks-chat.md`, `tasks-topics.md`: a few lines for two plugins together. With the Board off a ferret reads the short `work.md` of Asks.

How they are put together, and how long they may be, is [Texts stack](launch-settings.md#where-a-plugins-instruction-words-come-from). A running
ferret launched with older words is told the new ones on the owner's next message
([launch-settings.md](launch-settings.md#instructions-that-changed-since-the-launch)).

Tasks are `&F412` and agenda items are `^A48`; nothing reads or prints `#F412`
([reference-standard.md](reference-standard.md)). The task-writing part is the owner's (2026-10-31): a title of at
most five words, a one-line summary, premise and context as short bullets, and — before a task reaches Released or Ready to try — a
How to test written for the owner ([How a task reads](#how-a-task-reads)). Registering a project by hand is no
longer in the rule, because a ferret's first task registers its repository. The full `fy task new` command is no
longer in the rule either: the command's own refusals and `--help` say every flag it needs.

The rule names no gate: **the board runs itself and a task never asks** (the owner, 2026-11-04: _"TASK no longer have
user interactivity anymore! agenda tracks all those and are the one request user to test so it can move it. the board
is almost fully autonomous!"_). The owner's answers about a task — approve this plan, try this release, Done or Not
good — belong in the task's agenda, which moves the task ([One task, one outcome](#one-task-one-outcome)). Whether a plan needs the owner at all is
its lead's to say, but for the four ([Who says yes to a plan](#who-says-yes-to-a-plan)). How the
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
progress anybody can read and hides each part's asks. `fy task new` refuses one — and creates nothing — unless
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

**Check related tasks first, and prefer adding to one.** `fy task new` asks the daemon's related check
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
| read the board, `fy task note` on a task, `fy task edit --status-*` / `--how-to-test` on the task it holds | `fy task new`, `depend` / `undepend`, `block` / `unblock`,                                                                  |
| `fy task link --pr <url>` / `--branch <branch>` on a task                                                  | `reparent`, `focus`, `edit` (but `status` and `howToTest`), `file`, `order`, `refile`, `clarify`, `link --commit` / `--doc` |
| `fy task drop` / `assign` on a task **in its own subtree**                                                 | `drop` / `assign` on any task outside it (see [Authority](#authority))                                                      |
| `fy send` its lead (and peers the lead names)                                                              |                                                                                                                             |

The refusal is `forbidden` and speaks to the caller, never of "sub-ferrets" at large: it says what it can't do, what it MAY do, and who can do the rest, e.g.
`You are a sub-ferret, so you can't move tasks. You may note on and link a PR or branch to your own task, and drop or reassign tasks in your own subtree. For anything else ask your lead: fy send <lead-callsign> "…"`.
A sub-ferret's own PR or branch link is always allowed; a commit or doc link, a `move` and a `focus` are judged against the task's **current holder**
(assignee, else owner): the holder may, anyone else is refused. When the refused task is one the sub-ferret's lead holds, the last sentence is replaced by
"Your lead holds this task: claim it first: fy task claim F12", because claiming is what makes the sub-ferret the holder
([Claiming a task](#claiming-a-task-your-lead-holds)). That hint is given only for those operations: every other refusal (`edit`, `block`, `reparent`, …)
stays "ask your lead", since a claim does not unlock them. A drop or assign outside the caller's subtree reads "…you can't drop a task outside your own subtree…". A sub-ferret that leads a subtree of its own
is therefore never told it can't manage that subtree ([Authority](#authority)); the agenda says what it allows the same way.
The daemon still makes the sub-ferret's task when `fy new` starts it (that is the lead's act), and its lead moves it. A directory that cannot place a caller refuses nothing: the limit narrows a ferret known to be a
sub-ferret, it never locks one out it cannot find.

A sub-ferret's system prompt drops the Board rules above and the Notify rule and the Agenda mode section, and
carries this line instead (`SUB_FERRET_INSTRUCTION`, the `sub-ferret` launch section; the daemon writes
`FY_SUB_FERRET=1` from the session's `role` (a helper) at every launch, so a stored value cannot switch it off):

```text
Sub-ferret: you were started by a lead ferret. Never raise agenda items or notify the owner; message your lead (`fy send <lead-callsign> "<message>"`) only for a result, a blocker or a decision it must make. End with `fy signal done "<result>"` when everything you were asked is done and your own helpers have ended: `fy wait` prints it to your lead. You may also `fy send <name>` a sibling (another sub-ferret of your lead) to coordinate; never stop or read one. Label every send: `--kind blocker` (stuck until answered; at once), `--kind action` (default; to do; batched a minute), `--kind fyi` (rarely; no action; at the receiver's turn end). Only a password, code or approval the daemon asks for reaches the owner from you.
```

Its task lines are Board's own, `instructions/board-helper.md` (role `helper`, section `board`), so they are given only while Board is on (the `work` switch).

Nudges about a sub-ferret's task — the turn that closes without a PR, a reopen, a go-ahead — go to its **lead** instead
(`nudgeTarget`, `packages/daemon/src/lib/sub-ferret/index.ts`).

## Which board a task is on, and how a project gets one

A board is a registered project (`<state home>/projects.json`). A session's board is decided when it starts
(`config.projectId`): its parent's when it works inside that project, else the project its git repository
belongs to (worktrees included), else the registered folder that contains it, else **Unfiled**.

**The owner never has to register a project.** Projects get registered in two ways:

1. **Automatically, by a ferret's first task.** When a ferret on the Unfiled board makes a task (`fy task new`,
   or the task `fy start` / `fy new` makes) while it stands in a **git repository** whose main checkout is inside
   one of the daemon's `projectRoots` (`config/daemon.json`; default `~/Workspace` and `~/.config`), the daemon
   registers that repository and moves the ferret onto its board. A linked
   worktree registers the checkout it was made from. This is `ProjectAdoption`
   (`packages/daemon/src/lib/board-projects/project-adoption.ts`).
2. **By hand, with `fy project add <path> [--name <name>]`.** It registers a folder (`fy project add .` for the one
   you are in) and prints the project's name, id and folder. A folder, or a git repository, that is already
   registered prints the project it already is and changes nothing. `fy project list` lists every project. Use it for
   a folder the automatic path leaves alone: one that is not a git repository, or a repository outside every
   project root.

The automatic path never registers the home folder itself, a temp or scratch folder (`/tmp`, a harness's sandbox),
a folder that is not a git repository, or a repository outside every project root. Those stay Unfiled. It is
idempotent and safe under races: the registry dedupes on the folder and on the repository, one repository is
adopted one session at a time, so two ferrets in the same repository at once make one project. A failure leaves the task Unfiled, as before.

**Unfiled is only for work outside any git repository** (an ad-hoc chat in `~` or `/tmp`). A task that belongs on a
project's board moves there with `fy task refile <id> --project <name>`. A refile keeps the task's state: a task that
is already done stays done on the other board.

**The daemon refiles Unfiled tasks that belong on a board, at once** (`UnfiledRefiler`,
`packages/daemon/src/lib/board-github/unfiled.ts`): on every GitHub watcher tick and once at boot, an open Unfiled
task moves to a project's board when

1. a linked PR's repository is a registered project's, or
2. the folder its owner ferret works in belongs to one: the board that session was stamped with, else the board its
   folder resolves to now, else its repository registered by the automatic path above, with the same rules (never
   the home folder, a temp or scratch folder, a folder that is not a git repository, or one outside every project
   root).

The refile goes through `BoardService` as the daemon, and its history says which rule moved it. A refiled task keeps its stage, so it lands in the same lane on the new board. It is idempotent
and safe under races: runs never overlap, a task someone (not the daemon) refiled to Unfiled on purpose stays there,
and a ferret whose folder names no board is asked again only after ten minutes.

A project whose `origin` uses an SSH host alias
(`github-personal:kirinnee/ferretry.git`, with `HostName github.com` in `~/.ssh/config`) is known by its GitHub
repository too: the daemon asks `ssh -G <alias>` where the alias goes, which reads the ssh config and connects to
nothing.

`fy board --project <name|id|all>` names a board by its
name or id, wherever the flag is written on the line.

## Lanes

A board has nine **lanes**, fixed: Triage, Discovery, Spec, Ready, Doing, Built, Proving, Done and Parked. A task's **stage**
(`work.stage`) is the one fact; its lane is derived from the stage and stored beside it, so a lane page is one indexed
read ([The `work` block](#the-work-block-a-tasks-stage-and-the-lane-that-follows-it)). Nothing edits a lane on its own.
Every task is born in Triage (stage `triage`), whatever its kind: triage's sizing decides the path ([A task nobody triaged](#a-task-nobody-triaged)
is the one that skips the spec step).

| Category  | Means                                    | Lanes                  |
| --------- | ---------------------------------------- | ---------------------- |
| `backlog` | not started, or waiting for a slot       | Triage, Ready, Parked  |
| `active`  | a ferret is finding out, speccing, doing | Discovery, Spec, Doing |
| `shipped` | built, merged or released                | Built                  |
| `verify`  | being proved                             | Proving                |
| `closed`  | finished                                 | Done                   |

### A task nobody triaged

**Everything goes through triage** (the owner, 27 Dec 2026). A task nobody triaged stays in Triage, and a helper's claim of it is refused with ONE sentence
that sends it to its lead. Nothing else ever is: its lead hands it over (`fy new --task`) or claims it, a ferret starts, a task is made, a pull request and a merge are recorded, a turn ends (`daemon/lib/work/triage-first.ts`).

- **A part is triaged with its lead's task.** A helper's task, and a sub-task a ferret made, under a TRIAGED task goes to work at the start on it, with the smallest
  true record and the origin `part`. While that task is not at work itself (it waits for its yes, or is a Discovery) the part is a Discovery too: it reads and
  changes nothing. Under a task nobody triaged a helper gets no task at all, silently. A helper never triages.
- **Never a part:** the owner's own ask, anything under their untriaged ask, and a task that came out of a Discovery, wherever it stands, with what is under it.
- **Nothing under a task begins by itself.** When its triage or its move to work lets go of a task a ferret holds under it, the lead that gave the command reads the way on in its answer (`May begin now, under it: fy task stage F13 work`); after a press of the owner's the lead reads it with its next message.
- **A triaged tiny sub-task** waits in Triage until the task above it is at work. One that is done, or failed after it had begun, is
  passed by, and the next one above counts. Under one that was **dropped or replaced** nothing begins: drop the piece too, or put it under another task.
- **A wish that was put off** (parked or stalled before it began) goes back to Triage with its triage, in the same write.
- **Its topic comes with the triage**: `fy task triage F12 … --topic T12` puts a top task that stands on no topic on one of the ferret's own open topics, judged as
  `fy task new --thread` is, never from one topic to another. What the owner said on that topic BEFORE is no word for this task ("just do it", a "Build it"): from
  before, only an item that names the task counts (`putOnTopicAt`). The same holds for a task that `fy topic move` puts on another topic.
- **A wish for a topic that is there already** (`daemon/lib/work/named-topic.ts`, `daemon/lib/work/named-topics-service.ts`): `--topic` takes a topic the ferret did not raise only when **the owner's own message names it**: by its number or by its whole title, with the word "topic" or a # beside it. The daemon reads
  that from the stored messages (`ConversationLedger.ownerFor`), never from the task's own text: the message the task was made from, one that names the task, and their answers on an item about it; and only when one of these names exactly ONE open topic of the task's project. In doubt it is a no, with its reason and the way on: triage without `--topic`, and ask in the item. What cannot be read just now is
  said as that ("run the same command again in a moment"), never as "no such topic". From then on the topic's word counts for the task as for any other there; a "Build it" or "just do it" on an item there counts only when the
  item names the task; its helpers start under the ferret that has the task, not under the topic's lead. It is no way round `fy topic move`: a task that has a topic, or stands under another task, keeps its place. The mark stands on the `topic-at` row (`topicNamed`); a move ends it, and from then on the word of the topic it was moved to counts. GAPs: a message with two wishes in it names the topic
  for both; a task that landed on the wrong topic cannot be taken off again (a move joins only a topic that holds no other task), so it is dropped and made anew; and a program from before this rule that changes a link of the task drops the mark and the moment.
- **What was at work before this rule goes on**, with the `quick` mark or with no record, also back from parked or stalled.

Whose ask it is is read on **the task and every task above it** (the stored `askedBy: person`): a child made under his ask is the agent's by its own record, and
his ask can be put under an agent's task. While a task stands in Triage with no triage:

- a ferret that **hands it on** (`fy new --task`) or **claims** it is refused before anything is written or launched, with one sentence that names the command
  (`fy task triage <id> --kind … --size … --risk …`; a helper reads "ask your lead to triage it"). A plain `fy new` goes through, and its lead reads what is left to do for the ask. The dependency is judged first, then this hold, so a start
  of his ask that waits on another task is still refused `blocked-by`;
- the owner's own **Start** (or a New session on it) goes on, and the task **stays in Triage**: the ferret is TOLD to triage it first
  (a message to the ferret on a New session and on `fy start --task`; the first turn of the app's Start).

**It is never silent afterwards.** ONE function (`heldInNew`) answers "is this task itself still in Triage (stage `triage`), why, and
who does what"; the first turn of a start, a start, a claim, a merge notice and a done notice all read it, and a task in discovery,
spec or plans, at work or past it is never told. Never triaged: "triage it" with the command. Triaged but not at work: "it needs its
spec and a yes". A merge on such a task tells the ferret that holds it, an interactive session too (typed, not only logged). A
`fy signal done` on it tells the ferret that said it, or its lead, in words for who reads them: the ferret itself reads "triage it with the
command, then say done again (`fy signal done`)"; a lead reading about its helper reads "triage it, then `fy task stage <id> built` and
`done`" (a helper's task under the owner's ask takes the quick path, so no round judges it; for the owner's own ask the words say: tiny, built then done; otherwise its plan, a yes, and its rounds) (with its PR still open: wait for the merge, then `built` and `done`: a stage move does not look at PRs)
and is told NOT to run `signal done` (it would end the lead and finish the task it has in focus). The done is not kept, so the
second act is the one that finishes it. When his ask is triaged, tiny or not, the tasks a helper holds under it start (they stayed in
Triage while it was untriaged); one that cannot start (it waits on another task, a file clash is enough) stays in Triage, its holder is told why
and that it is started with `fy new --task <id> …` once what it waits for is finished (nothing retries by itself; the owner's Start on the task's page starts it too, as a ferret's start does), and
`heldInNew` answers for it, so its merge and its done are not silent.

After the triage the Board decides by what the record says. **Tiny, low risk, all clear, no risk tag, no emergency, no discovery, no
blocking assumption**, whoever asked, and nothing above it that waits for a yes: the Board itself marks it `quick` and moves it to work in the same write, held by the ferret
that triaged it (reason "triaged tiny, low risk and clear: no spec step"); this keeps "direct and no-code work goes fast". A
quick task of any kind finishes by its lead's done (a `make` task through built). A tiny ask that waits on another task is not moved: it
takes the spec. Anything else takes the normal spec and his yes. Its intent stands on the topic as the task's own
**title**, stage and lane (the topic's to-do list), as for every task; the why and the done-when are not stored there.
A Watch of any size is never ended by a done: only by its window, its lead's `fy task stage`, or the owner. A **Discovery** of any size goes to work the same way, for it
changes nothing ([The end of a Discovery](#the-end-of-a-discovery)). A task already at work before this rule keeps its mark and goes on to built and done as before.

**A job's result reaches the owner by an item of a ferret; the Board raises none** (`daemon/lib/work/job-result.ts`, `job-result-service.ts`). The ferret decides what is tiny, does it, checks it and tells the owner with one plain item. When no item tells it, the Board asks the ferret for it, then the ferret above it, and at last leaves the result on the task ([The program raises nothing by itself](#the-program-raises-nothing-by-itself)).
What stands on the task then: "It is finished.", or "Finished without a loop.", or "One other ferret reviewed it." (read from the review mark), and "Nova says: …" in the ferret's own words (what it said with its done, else its last line in the chat, else the reason of its move; none = no such line). The Board has not seen what the ferret says it checked, so it never says so itself. The same holds for a bigger task that was decided to need no loop: the port `withoutLoop` says so, and nothing answers it yet.
The Board looks when the task is built or done, whichever is first, once its ferret has been quiet for half a minute since its turn ended (the agenda reminder may still send it to raise its own item; a new turn starts the wait again; or the ferret stopped, or five minutes went by, or thirty minutes after the finish whatever the ferret is doing). An item of the ferret that names the task, or that it raised
during this work, is the result, and so is one of a ferret above it that names the task. A helper's task and one a ferret
began for itself have none: their lead tells the owner. What the owner answered on an item the Board raised before this rule reaches the ferret, else the one above, else it stands on the task whole.
**Whether the change is committed comes from git, never from the ferret** (`daemon/lib/work/not-committed.ts`). When the result is told, the Board asks git once: files were written in the folder since the task began and nothing was committed = "The change lies in the folder, not committed.", with **Commit it** and **Leave it**. A ferret that ended by itself is started again for "Commit it"; when the Board may not start it (the owner or the Warden stopped it, a limit), the press is refused with the reason and the item stays, and when a start fails after the press, the ferret above is told, else it stands on the task.
The line goes first on the ferret's own item (its words stay; a Got it becomes the choice; one he had put away with Got it comes back once), or into the words to the ferret when it told nothing. An item that offers a commit already is left alone, and a question of its own gets the line but keeps its presses. The Board never commits: the press reaches the ferret. It says nothing when git cannot tell,
when a commit was made too (a file beside it may be anybody's), for a find-out, and more than an hour after the finish. Declared gaps: an edit somebody else made in the same folder during the task counts as the task's; a change that only deletes files, or that lies in a worktree inside the folder, is not seen; a part left out of a commit is not told.
A Got it from before the work began (the ferret built first and was sent back for its plan) is the result too, when git shows a change from before and none since, and the ferret holds no other open task. In doubt the ferret is asked.
Declared gap: a ferret that announces a start with a Got it item on the task has told the owner, as the Board reads it.

### The program raises nothing by itself

An agenda item is a ferret's. The Board opens none, and all it has to say goes through one door (`daemon/board-door.ts`), where every kind has a row that says which way it goes:

| What there is to say                                                                     | Its way                                                                                                                                                                 |
| ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `day-limit`: the owner's limit for one day cannot be checked                             | the one item the Board raises: it is about the owner's money, and no ferret may answer it                                                                               |
| `spec`, `design`: a plan or a design waits for the owner's yes                           | a stored question, no item: seen on an item of the ferret that leads the task and on the task's page, never by itself, whoever leads the task, also with the Agenda off |
| `result`, `said`: a job is finished and nobody told it; what the owner answered on one   | the road                                                                                                                                                                |
| `built-first`: files were changed with no plan or no second look, and the ferret stopped | the road, and nobody is started for it                                                                                                                                  |
| `lead-line`: what the owner decided about a plan reached nobody                          | the road, past that ferret: it may not be started by the answer, so the answer waits for it                                                                             |
| `not-shown`: a plan or a design waits and no item shows it                               | the road                                                                                                                                                                |
| `pull-notices`: pull requests that wait for a merge, or that no ferret took              | the road                                                                                                                                                                |
| `loop-result`: the result of a round waits, and its lead has ended                       | the road                                                                                                                                                                |
| `loop-stuck`: a loop has not moved for a long time                                       | the road, and nobody is started for it                                                                                                                                  |

The two kinds of Loops come over the Board's port (`BoardApi.say`, `daemon/others-words.ts`): Loops names all that is true at each look, and what it names no more ends, also on the
task. A loop that waits because this computer has no room for it is on its task at once, for no ferret can change that; a full disk is one item, for only the owner frees it.

A kind without a row has no way at all, and nothing else of the Board is handed the means to raise something (`BoardAsks`).

What goes **the road** (`daemon/lib/work/one-road.ts`) takes each step once:

1. **The ferret whose task it is.** It is told once, and started for it when it ended by itself. A ferret that another one started never hears the Board: its lead is told for it. One a person or the Warden stopped, one stopped by a limit, and one that is gone are passed over. For a mere line (above) one that ended is passed over too.
2. **Every ferret above it, one after the other**, nearest first, when the one before could not be told, or has done nothing ten minutes after it could read the message. The ten minutes begin when the turn it was in ends; a turn of more than an hour is waited for no longer. Each is told once, by the same rule as the first; one that cannot be told is passed over at once, and it never goes back down.
3. **The task itself**, when nobody is left above. The words stand whole at the top of the task's page under "For you to read". A project that is archived takes no lines: what is to be said waits until it is one again, and the log says so once.

The road is over as soon as an item tells the owner, or what it is about is over. An item tells the result of a task when its links name the task, it is of the ferret of the task or of one above it, the owner can read it there (it is open, or it was a Got it), and it was written late enough: one of its own ferret since that work began, one of a ferret above since the first pull request was linked in that work, or since the task was finished where none was. Written is made or rewritten, whichever came last. A result that stands on the task already leaves it with such an item. GAP: a question its own ferret asked half way, which is still open at the end, counts as the telling. A task that is only mentioned in the words, or an item of any other ferret, does not count. Words that are only to be read are through once a ferret has them. Every step is a line in the task's story (`told Nova: …`), written before the message goes out, so a restart or a second look tells nobody twice and starts nobody twice. Several things for one ferret go in one message with a line each. While not all ferrets are read (just after a start) nobody is judged to be gone.

**What waits to be read** is the block kind `unread-result`: one per task, however much is behind it: where two different things wait it says "There is more than one thing to read.", and every text stands whole. The task then says that it needs the owner and stands under **Waits for you**, also when it is finished. It rings nothing and has no number on the agenda. It is no wait for anything else: the task is not opened again, nothing that depends on it is held, no topic is kept open, no ferret is kept or woken.

- It ends when the owner has **read** it: the end of the words stood on the screen with the app in front, on a device that may act on the board. A device that may only look leaves it there. A ferret may neither set nor free it, nor drop or join away a task that has it.
- It ends by itself when the task is dropped, joined by the owner or at work again, or, where it is a result nobody told and nothing else, when an item tells the owner after all. A plan that was not shown and a pull request that waited end there too as soon as that is no longer true. The line about a plan or a design ends in the very act that answers it: a yes, a change, a "not now" or a newer version, wherever it is said and whoever says it. What was read stays on the open page until the reader goes; that line goes from it as soon as the plan or the design waits no longer. GAP: a design whose yes is its lead's to give leaves no sign on the task, so there the line stays until the reader goes.
- A finished task with it is on the first page of its lane however old it is, and is not archived; one that was archived comes back.
- Where the words are too far up in the story, or could not be written, the line alone counts as all there is to read.

**What the Board raised before this rule** (`daemon/adapters/old-items.ts`): an open item about a result, about work built first or about words that reached nobody is put on its task, whole, and then closed by the Board as replaced, once. One that only says that a plan is not shown or that a pull request waits is closed without that: the road says it again. Each goes by itself, so one that cannot go holds back no other. An item the owner wrote on or is answering stays, and so does one no task can hold (its task is gone, dropped, or on an archived project), one that cannot be read, one put on Later until its time is over, a pull request with neither a task nor a ferret that hears it, and so does every question for a yes, about money, and about how a topic runs: a yes to it counts as ever.

Declared gaps: a ferret stopped by a limit is passed over at once, so it may come back within the hour beside the one above that was asked meanwhile. A build from before this kind shows such a task as blocked. A job that finished while the program was off for more than an hour, with nobody told by then, is not looked at.

**The owner has the result of a tiny task** (`daemon/lib/work/tiny-done.ts`, `tiny-done-service.ts`). Its ferret tells the result on an item and often says no more. When the ferret has been quiet for half a minute, the
result stands on its item, nothing about the owner's own tiny `make` task is still open for the owner, and git shows the work (after **Commit it**: the commit), its lead reads one line beside its next message: "The owner has the result of &F1 (next: fy task stage F1 done)." The task stays where it is
([Only a lead moves a task](#only-a-lead-moves-a-task)). A change that is not committed is asked about first; after "Leave it" the line comes too. An item that names no task counts only while the ferret has no other open task. In doubt nothing is said, and nothing of small and larger tasks, of every other kind, or
of a task something still runs on (a watch), also when its plugin cannot say. `fy task stage F1 done` on a tiny task at work does both steps.

**Never tiny** (`daemon/lib/work/never-tiny.ts`, the words in `never-small.ts`). The owner, 25 Dec 2026: "Yes, only these four". A `make` or `act` task whose title, or whose ask in
the owner's own words, or whose words beside the owner's "Build it", asks for something at **the sign-in**, with **money**, for **deleting** something kept or for **going live** always gets a plan and the owner's yes; everything else stays tiny
when its ferret says tiny, and in doubt a wish is none of the four. A ferret that triages one as tiny or low risk is refused with the words found and the command to run (at least `--size small --risk medium`),
so the plan comes to the owner as ONE item, which says "This is about money, so I show you the plan first." The owner's own words win: "just do it" (`fy task
stage <id> work --reason 'the owner said: "…"'`, for a `make` and an `act` task), and the owner sizes their own tasks freely; the plan of one of the four still comes to the owner. A wish is read for the DEED ("delete the old accounts", "charge the guests"), not for single
words: "the session list is too narrow", "the login page has two titles" and up to three words in quotes stay tiny; so does an amount in a text that is only shown ("a line of text for an order: “2 x Apple, 0.90 dollars”"). Free are only a few known sentences about a text on a page, with nothing beside them but the work itself; any other amount asks, also a short label that is what people pay ("change the label to “12 euros”"). Only English sentences are known: in another language an amount asks. Not in the list, so as small as the ferret says: who may see or do what, making a page public to
everybody, and how data is stored. GAPs: a deed the list does not know passes ("Make it live.", "Empty the diary."): of 33 plain wishes about the four it stops all, of 41 that another reader wrote to find holes 24. A `make` and an `act` task about one of the four get the plan and the
owner's yes whoever had the idea, also on a topic left to run on its own; of what stops the harm of an emergency only deleting and money, and not a part of a task about the SAME one of the four once the whole has the owner's yes (nobody is asked twice for one thing). A brief one ferret wrote for another is not read, only its title; a task nobody triaged (a helper's, a quick start) is not held against it;
and what a tiny task then really changes is only asked about, once ("One question, once, before a tiny task counts as done"). **The words beside a "Build it" brake in doubt** (`besideWarning`): the press is the yes to a plan only when it is sure which one, but its words count for every task they may be about. Left out is
only what is clearly about another: the item names that one and not this, it was the yes to its plan, or he pressed before this task was made and the ferret made another in between. They are read at the triage, and once
more when a task called tiny earlier goes to work. When they cannot be read, a tiny task waits and the ferret is told to try again. GAP: words pressed when a tiny task is at work already (one that was parked meanwhile gets its plan first).
GAP: only a ferret's newest 1,000 items are looked at (by when they were raised): his words on an older one do not hold its tiny task.

For a TINY task everything it says of itself is read, whoever wrote it: title, ask, brief, the line "what it changes", its answer, and the title and ask of
the tasks above it and of the wish it came out of.

**Not covered:** a second task under a tiny one does not stop it; a ferret that changes the work, is asked about it once, and says that it is still the same.

**A tiny task that grows** (`daemon/lib/work/outgrown.ts`). Tiny is said before a file is changed. When it turns out larger, its ferret runs `fy task triage` again and says so (a larger size, a higher risk, a risk tag, or loop yes): the task
goes from work back to **triage** in that one write, on its way to a plan, and what was changed stays in the folder. It is never a way to something smaller, or to the same: "tiny" once more is refused in words. A task whose plan has
the owner's yes, a part and a Discovery are not on this way; they keep the rule they had. A done that was kept for the
tiny task (an open pull request held it) is dropped. Parts that helpers have of it stay as they are, and so do its links: a pull request that is open already is
named first on the owner's plan item ("Work on it has begun already and is not merged: …"), for any plan. Something **unknown** in a tiny task at work does not make it a Discovery (it changed something already): the one sentence names `--size small`, and the unknown goes into its plan. GAP: once it went back, it is
triaged larger a second time only while no helper has a part of it.

**One question, once, about a tiny task that grew** (`daemon/lib/work/outgrown.ts` holds the numbers, `outgrown-service.ts` asks, `daemon/outgrown-wiring.ts` joins it to the board). The Board counts what git shows was changed since its work began, committed or not, without
tests, lock files and made files. Its lead is asked "Is it still the change you triaged?" when that is **more than 1 file and more than 15 lines**, or **more than 60 lines**, or when a file's name speaks of the sign-in, money, going live or how data is stored, or a whole file was deleted, whatever the size. For the sign-in, money, deleting and
going live the question is sharper ("Does it change who gets in?"); stored data gets the ordinary one, for it is not one of the owner's four. It is one line beside the lead's next message, with the numbers in the task's story; it wakes nobody and **holds nothing back**: its answer is
`fy task note` ("still the change I triaged") or a larger triage, and a done or a stage move goes through with or without one. It is asked half a minute after a turn that made the change large, never for old tasks at a start of the daemon. The owner is asked nothing, and a task the owner sized is left alone. The
numbers are a first guess from about ten real runs in one small shop: the right tiny ones changed 1 file and 2 to 6 lines, one that had grown 2 files and 21 lines.

GAPs: it goes by file names, so it is a net with holes: a file about the sign-in need not say so, a file that says so may hold only a title, and a deleted file counts by its lines (one renamed and not yet committed looks deleted too), but nothing here sees that a program **deletes** something kept. In a folder several ferrets share, the edits of all count. A change nobody
can count (no git, no folder, git too slow) asks nothing.

The quick path, of a part and of a tiny task:

1. When a ferret **starts** work on a part (`fy new`, `fy start --card`) or **claims** it, the Board writes the smallest true triage
   record (`size: tiny`, clear, low risk, no discovery, marked `quick`, reason "part of &F1, triaged there") and moves it to **work**
   (Doing). There is **no spec step**: the move from triage to work is allowed for a task that carries the `quick` mark and for
   no other. **A dependency holds it like any stage move**: the quick path uses the same admission as an explicit move (the stage
   rules, handed what the task still waits on, read inside the write after the clash queue is settled). A start or a claim of a task
   with an open blocking dependency (`build-after` and the rest) is refused `blocked-by` with the same reason, and the task stays
   where it is, unassigned. **Every path that hands a task to a ferret asks the one admission** (`admitQuickStart`, inside its own
   write): `fy start --task`, `fy new --task` and a claim, so a handover of a blocked task assigns nothing and anchors nothing.
2. A merged PR wakes its lead, and moves only what that lead said before ([A merge wakes the lead](#a-merge-wakes-the-lead)).
3. **A helper's `fy signal done`** is its word on the task (a note) and one line for its lead: "kit says &F2 is done (next: fy task stage F2 done)". The task stays where it is.
4. **A lead's `fy signal done`** ends the task it has in focus, a planned one too, through built when it has not been built yet (`daemon/lib/work/lead-done.ts`). What it lacked stands in the story in one line ("moved without
   a yes to its plan"), and it is never a yes. Two things keep the task open, and the done is kept then (`work.doneSignalledAt`, a typed field):
   - **an open pull request** (neither merged nor closed, so one that was just linked and GitHub has not answered for yet counts). The end of the last one ends the task, whatever its checks said; where that one was closed without a merge, the done of a planned task is over instead, for its ferret is told to reopen or replace it. **Watch-off trade-off:** when the Board's GitHub watch is OFF (`github.watch: false`), nothing will ever resolve a PR that
     was just linked and never polled, so such a PR holds no done. A PR already polled `open` still holds it.
   - **an open dependency**, so no downstream wait is freed early. It is looked at again whenever either changes: a PR merges or closes (the watcher's write), or a
     write leaves a task of which a dependency event has happened (a spec approved, a build, a proof, a merge, a done, a release, a drop) or
     removes the dependency (`RecordedDones`, asked by `BoardService.afterWrite`; a finish is itself such a write, so a chain of them follows).

   A question about its plan or its design that is open before the owner now keeps the task open too: a done is no answer to it. A task that is parked stays there, and a Watch is ended by its own command alone.
   Such a done is not kept, and never silent: the story and one line beside the lead's next message say why, and what moves the task ("&F2 is still open after your done: it is parked (next: fy task stage F2 done)").
   A done a helper left on a task before this rule still ends it when both holds clear.

The done reaches the Board through Ferrets' `ferret.done` hook (observe), which Ferrets tells once per launch, when `signal done` newly retires the ferret (a repeat delivery is a replay and tells nobody; a new launch can finish again); with the Board off nothing hears it.

### Only a lead moves a task

The board is the ferret's tool. **Who moves a task is who leads it**: the ferret that owns it, a lead above that one or above who holds it, or a ferret nobody started that holds it (`leadsTask`, `daemon/lib/board/authority.ts`). The owner may always.

- **A helper moves nothing.** Its `fy task stage` is refused with one sentence: "only who leads &F2 moves it, so tell your lead: fy send …". It still claims a task, notes on it, links its pull request or branch, and says done.
- **No event moves a task.** Not the first changed file, not a merge, not the end of a plan with nothing left to prove, not a tiny task whose result the owner has, not a helper's done. Each is **one line for its lead** (`daemon/lib/lead-news/`,
  `daemon/lead-news-wiring.ts`), laid beside the NEXT message the lead gets anyway, several in one: "Since your last turn: kit says &F13 is done (next: fy task stage F13 done)." It sends nothing, so it wakes nobody. A merge alone does more: [it wakes the lead](#a-merge-wakes-the-lead).
- **Who hears it** is asked when that message goes in: the ferret that owns the task; where that one ended for good (it said done, or there is no record of it), ITS lead, and so on up. Every ferret's message asks this, so who started whom is read first, and how a ferret ended only for the ones between the owner and the ferret that asks. A lead that said done and is written to again reads what happened since. A line that could only be given too late for this message stays for the next.
- **Once.** A line is given once, at most 8 in one message (the rest waits for the next one), and a line whose task moved meanwhile is dropped: the lead was faster. They are kept in `state/board/lead-news.json` (a damaged file reads as no line and is never written over), and what happened stands in the task's own story too, so a lost line loses nothing but the reminder.
- **What the Board still does by itself**: it ends a task whose lead had already said done, once the pull request or the wait that kept it open is over; the scheduler moves tasks into and out of the wait for a slot; the rounds, watches and proofs a lead started write their own result.
- **It starts no ferret on a task with no yes** (`daemon/lib/work/start-authority.ts`). A yes is the owner's approval of the plan, their own "no plan", a tiny task, or the harm of an emergency that is stopped first and is not hard to undo (`yesThatCounts`, so a yes to a deed serves once). A Discovery and a Watch change nothing and need none; a task nobody triaged has none. A part has no yes of its own: it stands on the one of the task it is a part of, and one that was put away or joined has none left. A task a lead moved on without one waits, and its lead reads why in one such line, never on an item.
- **`fy new` under a wish nobody triaged**, and `fy new --task` on the wish itself, go through; one such line tells the lead what is left to do for it. So does a hand-over of a part that waits for another task: it stays in Triage, and the line says which move comes after the wait. A commit, a push and a pull request of that ferret still wait for the triage ([Every wish gets its task](#every-wish-gets-its-task)).

### A merge wakes the lead

Nobody waits for a pull request for ever. After every look at GitHub (about once a minute while one is open) the Board says what is **true** of each pull request now, and to whom it matters (`daemon/lib/pulls/`). It is a level, never an event: a word that was lost, doubled or late, a stop in the
middle or an outage changes nothing, for the next look comes to the same answer. What is no longer true is over by itself.

- **What is told to the lead of a task**: it is **merged** (what merged, where the task stands, the next command), **closed** without a merge, its checks are **red**, a review asks for **changes**, it **conflicts** with its base, it is **green** and nobody goes on for 10 minutes, its checks have not ended for 60 minutes, or it never got a
  check for 15 minutes where others of its repository have them. Where no other has any, one without checks counts like a green one, and the line says that it has none. The three times are `notices.greenAfter`, `hangsAfter` and `noChecksAfter` in `config/board.yaml`, in minutes. A new head begins every time anew, and the same state that was over and is back is told again. Only the changes a review asks for do not hang on the head: they are one thing until another review asks.
- **One of several closed** is news for the lead (the others are still open): one take ends it. Linking another one ends a close too.
- **A task that waits itself** (parked, stalled) hears nothing of its open ones until it goes on, but of a green one its lead has taken or waits with, for somebody has to merge that. Its merge and its close are told, and what the owner reads already goes on standing. A task that failed (its deadline passed) is over: nobody looks at its pull requests any more.
- **A merge only the owner may make**: once the lead has taken a green one and it is still not merged 10 minutes later (`notices.greenAfter`), the lead is asked no more. (One it waits with on purpose, by `fy notice wait`, stays the lead's.) What only the owner can end goes on as below.
- **Its own move ends a merge's notice**, and so does the owner's. One made after the merge and before the Board has seen it counts when it goes to built or further: any other says nothing of the merge. A move the machine makes by itself does not: its lead has not heard of it.
- **Said before: `fy task on-merge <id> <stage>`** (`daemon/lib/work/on-merge.ts`). Once the last open pull request of the task is merged, the Board moves it there as the lead's own move, by the same call as `fy task stage`, with what it goes without in the story; it is never a yes of the owner's. It counts **from where the task stands** when it is
  said (or `--from`): one that stands elsewhere by then is not moved, and the lead reads why. `--pr <url>` waits for that one alone. A close moves nothing, and the word stays for the next one. Only who leads the task says it and takes it back (`--off`); a task that got another lead is moved in the name of that one. There is one word at a time, the
  later one. To **done** it is the same as a done that is kept (point 4 above), so there are never two answers to one merge. It stands on the task among its links (`links.onMerge`), where an older build reads past it; one that writes the task drops it.
- **`fy notice follow <pull request> [--on merged,closed,checks,review,comment]`**: a ferret hears of one that hangs on no task, for itself (at most 20; the default is the first three; with no address it lists them). A helper is refused: what it follows would be told to its lead. Following ends with the pull request once its end was taken, by `fy notice unfollow`, and with the ferret.
- **The words of a review or a comment are never passed on**: who wrote, how many, and the address. They are other people's words, and no order to a ferret.
- **A task that is over has nobody to tell.** A lead that moves a task to done by hand while a pull request of it is open reads so in the answer, with the command that follows it. (`fy signal done` keeps the task open until the merge, point 4 above.)
- **What was true before this machine began to look** (`began` in `state/board/pulls.json`) wakes nobody and is listed only, so an update tells nothing of old tasks. Where GitHub was never asked before (the watch was off), its own dates say what is old: an end more than an hour before that moment, and an open one to which nothing happened for a day. What turned red or was merged since the last look before it is told.
- **When GitHub does not answer** nothing is over and nothing is new. It is asked again after half a minute, then after twice as long each time, at most ten minutes. A merge that is known is told meanwhile all the same.
- **With the GitHub watch off** (`github.watch: false`) nothing of this happens, and `on-merge` and `follow` are refused with that reason.

### A pull request waits for nobody

What is TRUE of a pull request and needs somebody is a **notice** with a number. It is kept in `state/board/pull-notices.json` (`daemon/lib/notices/`) and stands until it is no longer true. Nothing hangs on having seen the moment
it became true: every look at GitHub hands over the whole truth again (`PullNotices.reconcile`, `daemon/lib/pulls/types.ts`), so an event that was lost, doubled or late, a stop of the daemon and an outage of GitHub all come to the same answer.

- **Once.** What a look finds again is the same notice. One that is no longer true is over; if the same comes back, it is a new notice with a new number, and is told again.
- **Who hears it**: the ferret that owns the task; where that one ended for good, its lead, and so on up; for a pull request somebody follows, that ferret. An interactive lead is woken like any other, by a message from Ferretry's Board, never as the
  owner. A ferret that ended by itself is started again for it, one that somebody stopped is not.
- **One message for everything.** A new notice waits a minute for others of the same ferret.
- **Told is not taken.** `fy notice take 41` says "I have it" (of a task: [A ferret has it](#a-ferret-has-it)); doing it (moving the task, pushing, merging) ends the notice by itself. A take lasts an hour: what is still true then is open and told again. On the same state and the same head the next ones last 2, 4, 8 and then 24 hours, and from the fourth on the task says to the owner that it is still so; a new push begins at an hour. `fy notice wait 41 --until 2h --why "…"` waits on purpose,
  at most 24 hours. News (`once`) ends with one take. `fy notice ls` shows what waits for the caller and for the ferrets below it, and who has it now (told, told twice, its lead, the owner); a person sees everything.
- **Who may take**: the ferret it waits for or was told to, those above it, and a person. Any other gets "no notice of yours".
- **Not taken in time goes one step further** (`daemon/lib/notices/way-up.ts`). The time is `notices.takeWithin` in `config/board.yaml` (10 minutes), counted from the delivery, for a ferret at work from the end of its turn, and never longer than two hours.
  The steps: the same ferret once more; its lead, who reads which ferret did not take it; at the very end a line on the task, for the owner to read. A second message that would wake nobody is left out: a ferret that never got the first one, that is stopped, or whose account is
  spent or signed out goes straight to its lead, and where nobody is left above, to the owner. News nobody reads ends there without the owner.
- **The Warden says the step** (`packages/plugins/warden/daemon/lib/pull-notices.ts`): each minute it asks the Board whose time is over (`BoardApi.pullNotices`), looks at that ferret without asking a model, and the Board sends. What is left for the owner is a
  row of its one item "Stuck work". Its title names the pull request and the ferret that was told last (of several, the oldest), so nobody answers it without knowing for what. **A Warden that is off, or did not ask for three minutes, stops nothing**: the Board takes the same steps by itself, and what is left stands on the pull request's task under "For you to read" ([The program raises nothing by itself](#the-program-raises-nothing-by-itself)) until it is taken or no longer true.
- **What only the owner can end** (a merge nobody else may make) wakes no ferret and has no clock. Its ferret is told once, when it runs, that the owner's merge is what is missing; else the ferret above it is; else it stands on the task under "For you to read" until it is merged or closed (`daemon/lib/notices/left-words.ts`). A merge that an open item of that ferret names already (its address, or "PR #12" where it is about the task or names the repository) is not said again: the owner reads one thing once.
  One that names no task has no page to stand on: its ferret hears it once. GAP: with no such ferret left, or one that is stopped, it is a line in the log. The owner reads other words than the ferret (`ownerLine`): the pull request as a link and the task by its title, no id and no command.
- **At most six messages an hour** go to one ferret, all its notices in each. What is held back is open, its time has not begun, and it goes with the next free place.
- **What was true before this machine began to look** is listed and told to nobody, so an update wakes no ferret about old tasks.
- **Written first, then said.** The telling is in the file, with the id of its message, before the message goes out. A stop in between is repaired by the next beat (every 20 seconds): the same id is one message, and one that nobody has a record of is sent again. The messages go out beside each other: a ferret that has to be started for its own holds up nobody else.
- **A damaged file** is never written over: the notices are then held in memory alone, with new numbers from 100,000 on, and are told as before.

### A done while the task waits for a slot

In a full project the planner puts a task nobody works on into "waiting for a slot" (`stalled`, on its way back to `work`), and it may do that in the seconds
between a ferret's end and its done. A done of the ferret that holds the task counts there as at work (`daemon/lib/work/slot-wait.ts`): the same write ends the
wait, and then every rule of a done applies, the ones that hold it back too. The same goes for a done that was recorded while a pull request or another task held it.
A task without any of that goes on waiting, and one the owner holds is not touched.

### A done the Board missed

The signal is answered first and the Board hears it a moment later, from memory only. A daemon that stops in between, or a write that fails, would leave the
task at work for good (`daemon/lib/board/missed-done.ts`).

- **A write that failed** because the Board could not be reached is tried again after 1, 5 and 30 seconds; a refusal is an answer and is not. Each try asks
  again whether the done is still missing, so one that landed is not written twice. After the last one the log says it, and the next start makes it up.
- **At a start** the Board looks once for ferrets that ended on their own word (`finishedAt`, or the end cause `completed`) and whose task has no done of theirs
  since. Such a done goes the way a live one goes, with the words the ferret left. The planner and the sweep wait for this look, at most a minute, so no task
  is given to another ferret whose done was only missed.
- **A done that was only noted**, because the task waited for a slot and the Board did not hear a done there yet, is made up the same way: as long as the task
  still waits and nobody touched it. Its note is not written twice.
- **It starts no ferret.** What there is to say stands in the chat or on the task; an ended ferret reads it at its next turn.
- **In doubt the task stays as it is**: assigned or dropped since, by anybody and by the daemon too; moved since by a person or a ferret; held by another ferret;
  its story cannot be read back to the finish. "Since" goes by the order of the story where the
  clock cannot be trusted. A done that wrote nothing on purpose (a plain answer, an archived board) is left alone at every start, quietly; a conversation that
  cannot be read yet is looked at again after 1, 5 and 15 minutes.
- **How far back**: 24 hours before the Board's last sweep (`sweptAt`), so a computer that was off for days loses nothing and old tasks stay quiet. With no such
  sign it is 24 hours before now.
- **Not covered**: a daemon that ends before the ferret's terminal is stopped. Ferrets itself does not know then that the ferret said done.

A task someone triaged (`fy task triage`) keeps its spec: it needs the spec, the owner's or lead's yes, and its own Built check.
The `quick` mark can only be written by the Board's own start; a triage a ferret or a person writes never carries it.

### Every wish gets its task

**Triage always, for every message** (the owner, 28 Dec 2026). The road is the ferret's to choose (find out first, make, do once, watch), and it chooses again when
something new turns up; that there IS a triaged task before the work is not. Three things hold it, and all three are there from the first start, with nothing to set:

1. **The words**: `instructions/board.md` opens with them, and with the one command.
2. **A reminder** beside every message of the owner's (`WorkRule.note`, `daemon/lib/ask-first/rule.ts`). It is added to what the agent reads, never to what the
   owner typed, so History shows the message as it was. None beside a yes, a thank you, a slash command, a press on the agenda or another ferret's
   message; words typed on an agenda item count like a message in the chat.
3. **A lock** (`WorkRule.handOver`): `git commit`, `git push`, `gh pr create` of a ferret with no triaged task are refused with one line that
   holds the command (a plain `fy new` goes through and says it); after it the same command goes at once, and nobody is asked. A task that is triaged and waits for its yes, a Discovery, and a task that
   ended after the owner's last wish let it go ("commit it and push", a yes and a plain question are no new wish). Reading, writing files and every other command are never held.

- **One command makes and triages**: `fy task triage --new --kind … --size … --risk … --title "…"` (`POST /v1/board/triage`, `daemon/lib/ask-first/new-task.ts`). The ask is the
  owner's newest message that asks for something; `--ask "<words>"` (or `--ask -`: the words are read from standard input) names another one, and is refused when the words (three at least, or a whole message) stand in no message of the owner's.
  A task that waits untriaged with the same words is triaged, so the command run twice makes one. A ferret nobody wrote to makes a task whose ask is its own.
- **An open task that looks like the same thing is named once, before anything is made** (`daemon/lib/ask-first/alike-tasks.ts`): at most three, the ferret's own first, each with its
  title, the first line of its ask and the one way on: `fy task clarify F8 …` on its own task, `fy send <ferret>` for another ferret's. The same command with `--another "<why>"`
  makes the task, and the reason is a note in its story. The candidates are the ferret's open tasks and the best 50 of the project's open ones in the board's search index, and the judge is the one a new item is
  told by ([agenda.md](agenda.md#near-items-are-refused)). Parts of a task are not compared. When the index cannot answer in its time, only the ferret's own tasks are compared.
- **A start by the owner makes no task any more**: the first message may be a question. A helper's task is still made at its start.
- **Whom it holds**: a ferret the owner started, where the board is on and its Work switch is on. A helper, a ferret of a loop and one of a schedule work on what they
  were given, and are never held. A person is never held: a terminal, an editor and git itself know nothing of it.
- **How it is asked**: a hook of Ferrets, `ferret.work-rule` (`packages/core/ferrets/contract/hooks/ferret-work-rule.hook.ts`), that any harness can ask: Claude Code and
  Codex through their own hooks (`POST /v1/ferrets/hook-ask`, one word in, one sentence out), every ACP harness through the runner (`FerretsApi.workRule` and `mayHandOver`).
  **No answer is no lock**: a daemon that is away, late (1.5 s) or cannot read the board lets the command through.
- **An ACP harness** (Ferretry Free and Strict, Kiro, OpenCode, Copilot, Antigravity, dsh) has no hook to ask with, so the runner asks for it (`packages/plugins/acp/daemon/runner.ts`).
  The reminder goes as a second block of the prompt, marked for the agent alone (`annotations.audience`); the chat, a held prompt and the run file keep the owner's
  words only. The lock stands where the agent asks leave for a command, before anybody else answers, whether the launch allows by itself or not: the agent gets its own
  "reject once" with our sentence in `_meta["ferretry.dev"].rule`. Free and Strict tell it to their model. Any other hears only a no, so one that ends its turn with
  the rule still unmet gets the sentence once as a prompt that says it is Ferretry's. The command is read by `handsOver` (`packages/core/ferrets/contract/hands-over.ts`),
  held to one table of commands with the shell of the two hooks. **The holes:** an agent that never asks leave (Copilot in its `skip` mode is
  started with `--yolo`) has the reminder and no lock, and one of these harnesses that runs in a terminal, not over ACP, has the words alone.
- **It is a guard rail, not a fence.** A script that commits, `sh -c`, an alias and git through another program go through. A message typed straight into the
  pane of a harness is not in the send ledger: the reminder then goes by the last message that is.

### A plain question makes no task

Until 28 Dec 2026 the daemon made a task for the owner's first message to a ferret (its ask has the source `owner (first message)`); such tasks are still on boards. When the turn **only read** and gave an
answer, that task goes out of sight at the turn's end: on no board, in no list, in no count, and nobody is reminded of it (`daemon/lib/board/held-ready.ts`).

- **Everything since the task was made is judged**, not the last turn alone: a message in the middle of a turn begins no new one. When what can be read (400
  events) does not reach back to it, it counts as work. A conversation that **cannot be read** says nothing: the task is in sight, nothing is written in its story, and
  the next turn judges it all.
- **Only read** is a closed list (`reading-turn.ts`): the read and search tools, the web, plain commands (`ls cat head tail grep rg find wc pwd stat echo cd`, `sed -n '1,80p'`,
  `git status|log|diff|show|ls-files`, `fy … show|ls|all|search`), and the ferret's own item (`fy agenda add|put|…` with its file under `/tmp`, or its
  text on the command: `--file - <<'E'`). Several commands in one text count when EVERY one is on the list. The file may have a name (`f=/tmp/item.yaml`, then `$f`) or stand in the
  folder the text moved to first (`cd /tmp/pad && …`). Any other redirect or variable, an end mark without quotes, a job left running, any other program, or a doubt, is work.
- **It comes back** at the first write of it (a triage, a pull request), at a turn that did something, and when a turn or the ferret ended with no answer. Once
  anything was done with it, it never goes out of sight again. Tasks from before, and tasks somebody made, never do.
- At its triage what the owner wrote since is **added** to its ask, never put in its place, and an older "just do it" is no word for the later work.
- It is stored as a `private` task with the default source, which no other top-level task of the owner's is: there is no field for it.

### The end of a Discovery

Only the kind `find-out` has a discovery, and everybody reads it as **Discovery** (`kindWord`; `--kind discovery` is taken). A make, act or watch with something
unknown that blocks it is refused at its triage with the command that makes it a Discovery (`daemon/lib/work/triage-given.ts`; an emergency goes first).

- `fy task answer F12 --text "…" --next "make | <title> | <what it changes>"` (`POST /v1/board/tasks/:taskId/answer`): the answer (`work.answer`), the end and ALL next
  tasks in one write (`answer-service.ts`). The same command again makes nothing twice: a title that is there stays as it is.
- **A next task** is born in Triage beside the Discovery, never under it, and is triaged by itself. Project, topic, owner, visibility, the ask and whose ask it is come from the
  Discovery's own record. Its origin names the Discovery, the line "what it changes" and the wish's risk; a triage that says less is refused until `--less-risk "<why>"`.
- **It ends only from work.** What it ends without is said in its story and to its ferret, and holds nothing back: the yes to its design, or to the change its pull request makes.
  A design that still waits is asked about all the same: the page and the lists say "Done, its design still waits for your yes", and the owner's answer counts and reaches the ferret.
  So does any done task with something open for the owner on an item that names it ("let me look first", or a step they must do): "Done, something on it waits for you". A result that only wants a Got it is nothing open: the task is plain "Done". On one that is done a better text takes the place of the old one, which stays in the story; after a person's yes the first text stands and the new one is beside it (`answer.later`).
- A plain `fy signal done "<words>"` of the ferret that leads it, or `fy task stage F12 done --reason`, ends it too: the words are the answer.
- **It never looks done while work goes on:** `TaskView.goesOn` counts its next tasks that are open (done, dropped, failed and replaced ones are not).
- `fy task unknown F12 "<question>"` (`POST …/unknown`): something unknown on the way. A Discovery under F12, triaged and at work, and F12 waits for it (`work.asks`, at most 8).
  Its answer may show that a tiny F12 is one of the four: then it goes back to its spec in the same moment, and its ferret is told.

**Retired in 5.0** (owner rule 2026-12-20: no backward compatibility): there is no lane set to propose, edit or confirm,
no lane template, no `enterOn` trigger, no gate lane or `ownerGate`, no workflow, no lane proposal ask and no lane editor;
a stage move or an approval does what they did. A board file holds only whether the project uses the board
(`state/board/boards/<project>.json`). Old tasks are not read by an old layout: a machine that holds any wipes its board
state.

## Tasks and their fields

Tasks live in ONE sqlite file, `<state>/board/board.sqlite`, opened on a worker thread (`kernel/worker-db`): a `tasks`
row per task (without its history), a `card_events` row per history entry, `card_links` rows (PRs, branch,
commits, docs, dependency edges, file claims) and the id counter; `state/board/boards/<project>.json` holds only whether the project uses the board.
Nothing is held in memory and booting reads no task. A write is ONE mutation (the task row guarded on its `version`,
the new history rows, a change mark and the request row); a retry that carries the same `x-fy-request-id` and body
answers the first write and decides nothing twice (a create included: its stamp covers the id, so a retry makes no
second task), and a stale write is a `version-conflict` that stores nothing. The daemon's own writes are named by the
event that caused them (a watcher edge, a sweep tick and the task), so the same event applied twice is one
write. There is no outbox: the nudges of the watcher and the sweep are sent inline, and a write sends no done or reopen message (a task is finished by its stage).

A task's history is **never read whole**. A read carries a window of it — the newest 60 structural events (moves,
links, dependencies, claims… every kind except the bulk ones below) and the newest 5 events of any kind — and the rest
is the task's child page (`card_events` by `seq`, at most 256 KiB a page); a task that cannot be read within the caps is
quarantined for that read, never fatal for the board. The window is a cap, so a task with more than 60 structural
events shows its newest 60 and a cursor, and a read that is too large for its page is read with half the window. The
**bulk** kinds — `note`, `clarified` and `field-edited` (one per field `fy task patch` changes) — are never in the
structural window, only in the newest 5. **No decision reads the window.** What a task needs to remember of its history
is a **fact kept on the task**, written in the same mutation as the event that sets it (`contract/facts.ts`, one fold
over the events a write adds): whether a person put it on Unfiled, when each claimed file was claimed (`card_links`
`file` rows, `state_at`), the waits a ferret released on purpose (`undepended` rows) and the dependencies the daemon
wrote when a claim queued it (`depends` rows, `state = 'claim'`). The merge gate, the clash queue, the
Unfiled refiler and the watcher read those, never the history. The default board page reads the open set from its
index, and counts the closed tasks it hides in SQL. The schema is a list of CREATE statements (kernel CORE-9a), and 5.0 keeps no migrations: the list may change between releases, a file built from an older list is refused as damaged (`StoreDamagedError`, the file is left untouched) and the board store is wiped (delete `state/board/board.sqlite`). It holds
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
clears `archived_at`** (a task that is open again is back on its lane, and a note written after is kept), as a session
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
| `projectId`, `laneId`   | the board and the Work lane the task is on (derived from its stage)              |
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

A task is referenced as `&F412`, an agenda item as `^A48`. `#F12` and `!A48` are
plain words ([reference-standard.md](reference-standard.md)).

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
  reports `board.patch.1`; an older one refuses the field as malformed (`fy update`).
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

Every text a ferret writes on a task — `summary`, `status`, `premise`, `context`, `brief` and `howToTest` — is Durian Markdown,
drawn by the one Work prose view (`taskProse` in `packages/plugins/board/app/views/prose.tsx`) with every part a chat draws
([hypermedia.md](hypermedia.md)). A reference is a link only where the board proved it ([reference-standard.md](reference-standard.md)).

**Where it opens.** A press on a task (a row of the Tasks panel, a `&F12` in a chat, a topic, the Board) opens it as a tab of its own beside the
chat. On a phone, or with no chat on screen, it is its own page (`/d/<daemon>/task/<id>`) with Back, and Back brings the Board at the place it was.
It never lies over another page.

**The top is short and always there** (`app/views/detail/task-page.tsx`): the title with the **summary** as one line under it, the stage, who works on
it and its open pull request; a question that waits for the owner's answer; then the **premise**, the **context** and the owner's **ask** (verbatim, with its
clarifications) as small boxes. A repeated `--premise` / `--context` is one bullet each. A box shows two lines where it is wide and three where it is narrow, the rest behind "More"; one that was never
written is not there.

**Under it, one tab for each thing the task has** (`app/lib/task-tabs.ts`), in this order:

| Tab        | What stands in it                                                                                                                                                                                                        |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Task       | its **Status** ([The task's Status](#the-tasks-status)), **How to test** until there is a result, the **brief**, the review rounds and watch (Loops), the **terms**                                                      |
| Design     | only when its Discovery put one out: what was found, then its pages (it opens on the first of them), one version at a time, with the button for the yes to exactly that version. It takes the place of the Discovery tab |
| Spec       | the spec whole, the button for its yes, what changed since this device last read it, its versions                                                                                                                        |
| Plans      | the parts the spec splits the work into (its `## Plans`), and the tasks made from them                                                                                                                                   |
| Discovery  | how it ended, what was learned, what is settled and what is open                                                                                                                                                         |
| Result     | what the ferret finished with (its `fy signal done`), what was done, **How to test**                                                                                                                                     |
| Triage     | what triage decided, and the assumptions                                                                                                                                                                                 |
| Related    | the parent, the sub-tasks, dependencies, pull requests and links, questions already answered                                                                                                                             |
| History    | everything that happened to it, newest first                                                                                                                                                                             |
| All fields | the rest: number, project, type, priority, dates, files                                                                                                                                                                  |

It opens on the tab that matters at its stage: Discovery (its Design when it has one), Spec, Plans at work (for work in one piece Task, or Spec while nothing is written in Task), Result once built. A task that moves on
while it is read never changes the tab under the reader.

Design, Spec, Plans, Discovery and Result are drawn by one view (`detail/work-document.tsx`), and an agenda item can show the same
([agenda.md](agenda.md)). They are made from what the task already holds: nothing is stored twice.

**A document of several pages** (a design) shows one page at a time, with Previous and Next. The text comes first: the list of pages is a
column only where the text keeps 640 px next to it (a view of 880 px, or of 1160 px while comments stand beside the page). In a narrower view, a phone, half a screen or
the column beside a chat, a menu button beside the page's name opens the list as a panel from the left. The view's own width decides, never the screen's. The search above the
list looks through every page and opens the place it found. A link from one page to another ([reference-standard.md](reference-standard.md)) opens it at
its heading. On the task's own page the open page stands in the address (`?tab=design&page=rain`), so a link, a reload and Back keep it.

**What is new for the reader.** A page counts as read when its end stood on the screen for a second; the computer keeps that, so the phone knows what was
read at the desk. The list marks a page that was read with another text **changed**, and one the version before did not have **new**; no page of a first
version is new. A changed page has a line beside each part that changed, and "What changed since" under it shows before and after. Before the first page
is read nothing is marked. On a phone how much was read, the next page and Approve stay in sight at the foot while the page is read.

**How to test**: a list is drawn as numbered steps, each with a box the owner ticks as they go (on that screen only — a tick is a reminder, never a
verdict). Steps keep the number they were written with (a list that starts at 4 reads 4, 5, 6); a heading or a paragraph set apart between steps is a
sub-heading above the steps that follow, and text before the first step is the lead. A **term** is also a dotted tap tip wherever the task's text uses it
(every use; Conversation's prose view draws it, so with Conversation off, or while its view loads, the text shows no marks and the Terms table lists
them; see [hypermedia.md](hypermedia.md)).

A good How to test says where to go, what to do and what the owner should see, on which machine and version:

```markdown
On the Mac, once it runs v4.157:

1. Open the Inbox and tap the task's "Try it" ask.
2. Follow How to test, and tick each step as you check it.
3. You should see the spec's yes right under the steps.
```

The kanban task face shows the summary as one truncated line under the title (not in the side pane, which keeps
one short line), a small **How to test** marker when the task has one, and a quiet **no test steps** on a task in a
`verify` lane that has none, so a missing one stands out to the lead.

`fy task new` and `fy task edit` take `--how-to-test <md>` or `--how-to-test-file <path>`; any ferret that may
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
asks under a parent. The Board prompt teaches it in one sentence, `fy task new --help` says it on `--parent` and in its rule,
and `fy task new --parent … --ask …` (without `--public`) prints one line: `this task will be private (a sub-task); drop --parent so the owner sees it`.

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

**A task's own page** says what it is (Discovery, Make, Act or Watch) beside its number. On top stands the ask it is from ("From your ask" when a person
asked).

**Three ways to read the Board**, remembered per device: **Board** (lanes), **List** (groups by lane, a few facts a line) and **Table**. Tree, Dependencies
and Archive are visits under More views. The Tasks tab beside a ferret has the same three over this ferret's tasks, remembered apart from the page, a List until
one is chosen; its Table has the same lines in the same order and no choices of its own.

**The Table** (`app/lib/task-table.ts`; the owner, 28 Dec 2026: "<task name> <status> THATS ALL", and later that all the
tasks an ask converts into "should all be of its own line"). One line for each task that goes on: its name, its type and its status. There is no line for the
ask and no record of it; each next task of a Discovery is a line of its own.

- **What stands there:** the open tasks. "Needs you" comes first, then Doing, Discovery, Spec, Ready, Triage, Proving, Built, Parked, the newest touched first. A
  Discovery that ended has left; the status Done shows it, with where the work goes on. A Discovery that is looked at says Doing.
- **"Needs you":** the daemon's own mark, and nothing else: an open question on the task, or something only the owner can do, waits for them. A task whose proof runs by itself (a watch, a stage run) says Proving.
- **The same line elsewhere:** the folded Tasks of an item asks the renderer `reference:&` for `as: 'row'` and gets this line (`app/views/task-line.tsx`). Type and
  status come from one rule, `taskSaid`. "Open beside" can name a tab of the task: `show-task` with `F12/spec`, or `?tab=spec` on the task's own page.
- **Asked by me** (how it opens): tasks a person asked for (`askedBy: person`, else `origin: human`) that are no step under another one, private ones too. Whatever
  needs the owner stands there as well, a ferret's own step included. **All** adds the ferrets' own. It changes what is shown and no right.
- Whose, type and status are kept per device (`fy-board-table-v1`); a line says how many that need the owner a type or a status leaves out, and a press shows them. They narrow what was read: 50 tasks of a lane at a time, "Show more tasks" reads on, and until
  all are read a question on a task that is not read yet is not on top.

**On the Board** (Board, List, Table, Tree, Dependencies, Archive) public tasks show by default and the **Show private**
toggle brings the rest back, each private task under its `humanParent` where it has one. Both on a desktop and on a phone the toggle
is inside the opened Filters (a panel under the toolbar line, a sheet on a phone), first among the fields; while Show private
is switched on the number on the closed Filters button counts it (one more), so tasks that stand on the board are never
unexplained (a chosen ferret or activity is counted as its own filter). "No public tasks in this view" and its "Show private tasks" button stay where the board would be. The choice is remembered **per device** in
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
| `assignee-lead` | a ferret above the task's ASSIGNEE, but not above its owner       | drop and reassign the task, and say where it really stands (`fy task stage`), nothing else: never a gate, a close or a re-plan  |
| `assignee`      | the ferret doing it                                               | note, link, block, edit files, clarify                                                                                          |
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
| any ferret, and the claimer LEADS the task (could assign it to itself)  | assigned to the claimer: a lead takes its task back from the helper that holds it                        |
| the owner (a person) or the daemon is the CALLER                        | refused: `claim` is a ferret's; they `assign`                                                            |

A person and the daemon are caller kinds, never task holders: a task's owner and assignee are session ids under the current schema, so
"a task the owner holds" is a task assigned to a ferret the person started, and it is claimable like any other ferret's task.

Claiming makes the claimer the task's **holder**, and nothing more. The holder may `note`; `link` a PR, branch, commit or doc; `trigger`;
`focus`; `move` the task (a sub-ferret's move is judged in the write, against the current holder only: a task another ferret holds stays
refused, and the lane rules still apply: an owner gate or an unfinished dependency still holds it); and hand it down. It does **not** grant `drop`
(an assignee fails the drop authority, see the standings above), `edit`, `block`, `reparent`, `refile` or any other re-plan.
`fy start --task <id>` does the same for a NEW session: it assigns an existing task to the session being started under the same checks as
`fy new --task` (the caller must be allowed to hand that task down; the owner may take any existing task that no live ferret has and that waits for no yes of theirs), makes no second task, and needs a prompt.
**The handover is not best effort.** The task must exist, be open work (a dropped or closed task is refused up front) and the session an ordinary
ferret (a miner, guide builder or warden takes no task); all of it is judged before a session is written. The assignment itself is one write that
re-judges the task, so a task dropped, closed or reassigned after that check is refused there: the new session is stopped with the reason, the task is
left as it was, and the start answers `card_refused`. Nothing launches on a task it was not given.

Re-plan means retitle, rewrite the brief, reassign, drop and reorder. The one re-plan write an `assignee` has is handing the task DOWN: it may assign it to one of its own descendants (`fy new --task`, `fy task assign <child>`), recorded as "handed down by" the assignee; never sideways, upward or to nobody. A sub-ferret that is the assignee may do it too: it is the one reassign the sub-ferret limit lets through. A ferret never moves a task past an approval: the spec's yes is the owner's (or the lead's, by the spec's own rule), and a proof is the loop's. A task nobody triaged is finished by its helper (see [A task nobody triaged](#a-task-nobody-triaged)). Reaching the routes at all is a `fleet` capability matter for a caller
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
A task a person asked for (`askedBy: person`, public) is still finished only by its own stages and the owner's yes at its spec, never by its adopter's say-so; an internal task
(a ferret's own errand, private) is dropped by its owner ferret, which after an adoption is the adopter. So "orphaned and
private" is the case a lead can drop.

## Tasks show progress; their asks ride the agenda

A task never asks the owner itself, and no lane means "waiting on you". Lanes show where the work is. When the work needs
the owner (a spec's yes) the daemon puts the **ask** on the agenda that carries the task, and the owner answers it there
([agenda.md](agenda.md#task-asks) has the wire; [The spec and its yes](#the-spec-and-its-yes) says what a yes does). Only
the owner answers it: a ferret is refused every verb that would answer, rest or close an agenda's open ask for a task.
There is no gate lane, no `gate:<task>:<lane>:<entry>` ask and no Done / Not good answer.

**Tasks carry no "waiting on you".** `waitingOnOwner`, the activity `waiting`, the `toTest` and `waitingOnYou` counts
and the `to_test` and `waiting_on_you` filters are not drawn: the daemon sends `waitingOnOwner: []` and both counts as 0.

## The Board speaks as the Board, and never starts a stopped ferret

Every message the Board sends a ferret (an alert, a reminder, a notice that a start was refused, the hand-over of a unit's next step) is sent as the caller `board`: the daemon's own words, chipped "Ferretry · Board", never the owner's. The caller is accepted only from the board plugin (the port refuses any other consumer naming it) and, like Agenda's and the loops runner's, it **never starts a stopped ferret**, also when it waited in the queue and the ferret stopped since.

What becomes of a message to a ferret that is **stopped**:

| What it is                                                                                                                             | What happens                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| -------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Words that hand work over (a lead's hand-over, a go-ahead, "this task is still in Triage" to the ferret whose `done` ended its launch) | A ferret that **ended by itself** is started again WITHOUT words, in the Board's name, and the words follow as the Board's. A ferret **the owner or the Warden stopped**, or that **Loops (a round) or Usage (a money limit) stopped** (a limit that a message could lift would be no limit; the owner may overrule it, the Board may not), (or whose cause record is damaged or cannot be read) is never started: the words become **one note on the task**. If the start worked but the words are refused, one note under the same key, and no second start. |
| A mere word (a refused start, the failed-task note)                                                                                    | One note on the task. Nothing is started.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| A turn check (about no single task)                                                                                                    | Dropped, and said in the log. The next look makes a new one.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

**One start per set of words:** words that already reached the ferret once (a start, then the words) and find it ended again, with the task's stage unchanged, are one note on the task and never a second start (done, woken, done, woken would be a circle); the key of the words, which names the task and what it waits for, is what remembers it.

**The words about work nobody else has looked at** follow the same table. Handing work over: a `done` the review gate leaves at work, "have it reviewed", what the owner wrote instead of pressing, "a review can run now",
"more was committed since he was asked". A mere word: "accepted", "leave it", and what a ferret reads at the end of its own turn. A `done` about which the owner is asked instead starts nobody: it waits for him.

Two alerts for one ended ferret at the same moment start it once; the second is an ordinary send. A message that is already queued when its ferret stops is refused by the queue and starts nobody; nobody is told yet (on the list).

## Activity and staleness

Activity is attributed to a session's focus task (`config.focusTask`, set by `fy task focus` and by creating a
task). The first state that applies wins:

| State      | When                                                                                                  |
| ---------- | ----------------------------------------------------------------------------------------------------- |
| `active`   | an attributed session is working now                                                                  |
| `idle`     | it stands for a reason: [why a task stands](#why-a-task-stands)                                       |
| `orphaned` | its ferrets are gone while the task sits in an active or review lane, and no lead above them is alive |
| `stale`    | idle past its lane's `staleAfter`                                                                     |
| `idle`     | none of the above                                                                                     |

A lane without its own `staleAfter` uses the category default: backlog 3 days, active 2 hours, review 24 hours,
shipped 3 days. Verify and closed never go stale. An unassigned child task still in a backlog lane is nobody's work yet, so it
never keeps its parent from being `orphaned`; an assigned or started child does.
A task whose triage put it in Spec, with no word of its plan written and no ferret on it, is nobody's work yet either: it rests
as long as one in Triage, is never `orphaned`, and the owner's start gives it a ferret though its
lead is alive ([Start a ferret on a task](#start-a-ferret-on-a-task)). It stands in Spec all the same.

**The Board moves no task by itself and reminds nobody by the clock.** How long a task stood still is shown (`stale`), and the Board does nothing about it (the Warden tells the ferret whose task it is, or the nearest lead above the one that has it, then the ones above, and that ferret itself only where nobody leads it; never while the task [stands for a reason](#why-a-task-stands)). **Two exceptions, both of a setting the owner makes:** where they set a limit (how many
ferrets run at once, or what a day may cost), a task at work waits for a free slot and goes on by itself when there is one; and with `dispatch: on` (off by default) a make or watch task at work that nobody holds is written `stalled`, which starts nothing.

### Why a task stands

Before anybody is told that nothing happens on a task, one question is asked, in one place (`packages/plugins/board/daemon/lib/board/why-stands.ts`): is
somebody on it, or does it wait for something? The first reason that is true is the answer. A task with a reason is never `stale` and never `orphaned`, so
the Warden's stuck work and its "nobody working on it" stay silent too, and its row and page say the reason in one plain line.

| It stands because                                       | The line                                                         | Until                                                                                                                                                      |
| ------------------------------------------------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| a ferret said that it has it                            | `Nova has it`                                                    | that word is over (below)                                                                                                                                  |
| its project has no free place                           | `Waits for a free place in its project`                          | there is one: it goes on by itself. One whose start was refused waits for no place, until somebody moves it                                                |
| its ferret stands in the line of starts                 | `Waits for the computer, 2 ahead of it`                          | that ferret starts; its usual time begins then                                                                                                             |
| the Board tries again to start one                      | `Waits for the computer, and starts by itself`                   | there is room. When it has not tried for an hour, it is no reason                                                                                          |
| another task has to be finished first                   | `Waits for another task`                                         | that one is finished. A wait that can never end is no such reason                                                                                          |
| the checks of its pull request run                      | `Waits for the tests at GitHub`                                  | they end, or nobody has looked at them for an hour                                                                                                         |
| a question about it is open                             | `Waits for an answer`                                            | it is answered                                                                                                                                             |
| it says it waits for the owner, and no question is open | `Waits for an answer`                                            | a day after the last touch of the task; then its lead hears that nobody was asked. With no ferret left to ask one, it is no reason                         |
| it was put off                                          | `Put off until a date`                                           | the date has come                                                                                                                                          |
| it waits for something else                             | `Waits for something outside the board`                          | that is freed, and a day at most after the last touch of the task, and only while a ferret of it lives. One that was put off as well waits until that date |
| its ferret said that it waits, or works for long        | `Its ferret waits until Mar 4, 4:00 PM PST`, or for whom or what | that hour, and a day at most after the last touch of the task, also when the word is said again                                                            |
| its lead was told                                       | `Its lead was told`                                              | something changes on the task, that lead ends, or it had its ten minutes (below)                                                                           |
| its ferret is at work on something else                 | `Its ferret works on something else first`                       | that ferret rests, and at most a day after the last touch, or after the word to its lead                                                                   |

Only a task that may rest for less than a day waits its turn behind another one of its ferret. When that ferret comes to rest, the task's usual time begins
with that rest, still within the day.
The Warden forgets a task that waits for something: when that is over it counts anew.
What a lead was told is the Warden's: it names it to the Board before each look, and the Board keeps it in memory alone.

### A ferret has it

`fy notice take F12` says "I have it" of a task; several tasks and the numbers of notices may stand in one line. It is a note in the task's
story, `I have it`, by that ferret: no new kind of event, so an older build reads it. Whoever may write a note on the task may say it; a person gives the task to a ferret instead.
While the word holds, nobody is told that nothing happens on the task (`daemon/lib/board/have-it.ts`). It holds for two hours after the last sign of work of that ferret, whatever it works on,
and it always has an end:

| What happens                                        | What becomes of the word                                                                       |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| the ferret ends, whoever ended it                   | over, unless it is back within a minute                                                        |
| its lead is told that it hangs or rests             | over, until it says it anew                                                                    |
| it moves to another login                           | stays; when the move fails the ferret has ended                                                |
| the task goes to another ferret or lead             | over; the new one says it anew. A copy of a ferret does not have it                            |
| the task moves a stage, is parked, blocked or ended | over                                                                                           |
| the ferret waits on purpose                         | holds until the hour it named                                                                  |
| it rests                                            | over after two hours                                                                           |
| a day in which nothing happened on the task         | over, whatever the ferret did, and however many ferrets said it in turn: the day is the task's |
| Ferretry starts again                               | stays, with the same end                                                                       |
| the computer sleeps                                 | that time does not count                                                                       |

The word is no touch of the task, and its end is no message. The task goes its usual way: when it stands still, the next lead above the ferret that had it hears it once. After a
day the lead that was told of it last may say it anew, and then a new day begins. Said again by any other ferret it changes nothing: the lead that was told keeps its ten minutes, and
then the next one above hears it. When several ferrets said it, it holds while one of them still has it.

**From lead to lead.** Whoever is told that a task stands has ten minutes of its own time to say that it has it, to give it to a ferret or to drop it. They never end in the middle
of a turn, begin anew at the end of its first turn after the message, and two hours are the most (`leadTime` in `packages/plugins/warden/daemon/lib/lead.ts`, the one rule for every such message).
Then the next lead above hears it, each of them once; with none left it is a line of the one item before the owner.
Time in which nobody looked does not count for them: of a task nobody works on by the sweep's own looks, of a task that stands by the looks for stuck work.
A lead that was told that a ferret rests or hangs has heard of every task of that ferret (`ferret-letters.ts` there): it gets no second message about them, and when their time comes the lead above it
is the next. Something that happens on a task, or a ferret that says it has it, begins anew.
What a lead sends a ferret that hangs gives it ten minutes more for the hang alone: of a stuck task of that ferret the next lead may hear once meanwhile.
Once the word that a ferret hangs has gone all the way to the owner it is forgotten, so a lead may hear of a task of that ferret after that.

The **sweep** (`packages/plugins/board/daemon/lib/board/sweep.ts`) reads the open board on its own tick and says two things, each once: that a task can go
ahead (below), and that a helper has ended (below). The first sight of a task is a
baseline, not news.

### A helper has ended

A task that was handed to another ferret, is still being worked and whose ferret has been gone for two minutes **stays with it**. Its lead reads one line with its
next message: `<helper> has ended and still has &F12 (next: fy task claim F12)`, and takes it or hands it on. A helper that said done has told its lead with
that done, so nothing is said twice. The line is said once for each ferret that ends on the task (`nudged` in `state/board/sweep.json`), and again when it ran in between.
While dispatch is on, the dispatcher looks after the holder of a task at work, and nothing is said. A task with no live lead above it is `orphaned`.

### When the last blocker is over

The lead of the task (the ferret that owns it; for a helper's own task, that helper's lead) is told **once**: `&F20 can go ahead: &F18 merged (next: fy task stage F20 work).`
A lead that rests is woken for it, and one that ended by itself is started again ([a stopped ferret](#the-board-speaks-as-the-board-and-never-starts-a-stopped-ferret)). The
work begins by the lead's word. A blocker that left without being finished (a wait taken off, a drop) is no news.
It is said at the write that ends the last wait, not at the next tick; the tick finds what was missed. A task that also waits on something that is no
task (it is snoozed, someone else) is told once that is over too.

### A time its lead named has come

`fy task snooze <id> [why] --until <iso>` puts a task aside until a time; snoozed again, the new time stands in the place of the old. When the time has
come its lead is told **once**, and woken if it rests: `&F20 was snoozed until now: the shop opens (next: fy task unblock F20 --kind snoozed).` The date of
`fy task block --nudge <iso>` is told the same way while the wait is still open: `&F20 still waits on &F18. You asked to hear of it now.` Both are found by the
board's tick, within a minute. The board moves nothing: the lead goes on. From that time the snooze holds nothing: a task still untouched then goes stale like
any other, and the Warden tells its lead. A time that came while the computer was off is said when it is on again.

## PR facts move stages

A task never sits behind its own PR. The GitHub watcher records the PR facts on the task (opened, ready, CI, merged,
released), dated as GitHub dates them, and the stage rules move a task forward from them
([Triage and stage moves](#triage-and-stage-moves)). A fact moves a task FORWARD only, and nothing moves a task out of
Done or a drop. History names the fact; no move is ever typed into a chat
([ferret-messages.md](ferret-messages.md#what-the-board-types-into-a-chat)).

The watcher polls GitHub through the host's `gh` about once a minute while a repository has an open linked PR, and every ten
minutes otherwise. A repository that gave no answer, and `gh` that is missing or signed out, are asked again after half a minute, then after twice as long each time, at most ten minutes.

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
`emergency`, `deadline`, `milestones`, a live `proof`, `topic`, the `launches` count and the one latest `intent` (the scheduler's, E6 and E6h-v2). A task with a block is a feature: it keeps the old kind
`feature` and its `F…` id, and a block on any other kind is refused (a bug stored with no block stays valid).

- **A task stored before the block reads as an unmarked Work task, and nothing is written for it.** Its lane comes from the
  category of the lane it sits in: backlog is Triage, active and review are Doing, shipped is Built, verify is Proving,
  closed is Done, and a snooze that has not run out is Parked (the view takes the injected clock: at `until` the task is
  woken and reads as its lane says).
- **The stage is the one fact; the lane is derived** (`workLaneOf`): triage is Triage (its stored id is `new`), discovery is Discovery, spec and plans
  are Spec, work is Ready (Doing while a ferret is assigned), built is Built (**Proving only while a live `proof` is on the
  block**: a built task that keeps the ferret that built it stays Built), proven, done, failed, dropped and superseded are
  Done, stalled is Ready, parked is Parked. The row's `lane`, `category` and `stage` columns and the body's `laneId` are
  written from it in the same write, so a lane page stays one indexed read.
- **A task whose rounds run stands under Doing.** Loops tells the Board WHICH tasks have a round run (`roundsRunning`, the whole set,
  every 15 seconds and at boot; a read that fails says nothing, so an empty set never puts everything back). A task at `work`
  with a run reads as Doing with or without an assignee: its stored lane, the lane pages, the counts and the view change in the
  same write, and the run counts as a holder, so it is never orphaned or stale while it runs. The set is kept in memory
  (`round-runs.ts`), a copy of Loops' own truth rebuilt within one tick of a boot; with Loops off it is empty and a task reads as
  today, never as Doing by guess. A lane change a hold on the move refuses is left for the next tick.
- **Badges, not lanes:** a view carries `badges` (`blocked`, `stalled`, `needs-you`, `deadline`, `not-reviewed`,
  `failed`, `superseded`, `dropped`) beside its `lane`. `not-reviewed` ("Built, not reviewed") is worn by no
  task any more: a task knows no loop, so the lack of a passed round says nothing about it. The word stays in the contract for pages of an older build.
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
  good and is refused with a sentence; `failed`, `proven`, `parked` and `stalled` may drop. A task's lane follows its stage and nothing edits it.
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
- **The app draws the nine lanes** (Triage, Discovery, Spec, Ready, Doing, Built, Proving, Done, Parked). A task stands in the lane
  the daemon says (the app never works a lane out of a stage), and the lanes are the same on a laptop (columns, scrolling
  sideways) and a phone (a strip of lane chips with counts, one lane at a time). A task face names a Work task's kind and
  stage after its id, then its badges (`needs you`, `waiting for a slot` for a stalled task, `deadline`, `blocked`, and
  `failed`, `superseded`, `dropped` in Done). A lane page is read by a Work lane id (`GET /v1/board/find?lane=doing`). A lane
  header's number comes from the counts read (`GET /v1/board/counts`): `lanes` is what each lane holds, public and not
  dropped. A lane the board's state filter hides counts as read and adds nothing; the counts ignore every other filter, so an
  unread lane shows the daemon's unfiltered number.
- A `work` block that does not parse quarantines the task, like any other damaged field. Triage and stage moves write the
  block ([next section](#triage-and-stage-moves)); the spec is written by [its own three writes](#the-spec-and-its-yes).

### Triage and stage moves

Two writes give a task its Work shape and move it. Both call part A's rules and copy none of them
(`daemon/lib/work/stage-rules.ts`), and both go through the board's one task write, so a retried request id answers the
first write, the board's lane-move hook is asked of every lane change, and the change feed is told.

| Write                     | CLI                                        | Route                                  |
| ------------------------- | ------------------------------------------ | -------------------------------------- |
| write the triage record   | `fy task triage <id> --kind … \| --file f` | `POST /v1/board/tasks/:taskId/triage`  |
| make a task and triage it | `fy task triage --new --kind … [--ask …]`  | `POST /v1/board/triage`                |
| end a Discovery           | `fy task answer <id> --text … [--next …]`  | `POST /v1/board/tasks/:taskId/answer`  |
| ask something unknown     | `fy task unknown <id> "<question>"`        | `POST /v1/board/tasks/:taskId/unknown` |
| move to another stage     | `fy task stage <id> <stage> [--reason]`    | `POST /v1/board/tasks/:taskId/stage`   |

- **Who may.** The board's own `move` standings: the owner, the task's owner ferret, a lead above it, and the ferret holding
  it. A helper never triages (that is its lead's call); it moves only a task it holds.
- **The board is wrong: say so.** A ferret puts a task where it really stands, forward or back, with one command and a reason (below).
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
  - **A vague wish** IS a Discovery; no child is made for it any more. A scoping child from before stays a `find-out` and holds its parent until it is **done**.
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
  - For a `make` task that needs a plan the answer of `fy task triage` says FIRST "Change no file yet. The plan comes first; …" and, where a tiny task would go straight to work (the owner's own top task, low risk, nothing said that the command would drop), the command that triages it
    again as tiny when it is only minutes of work (`planFirst`, `cli/lib/work-commands.ts`): a fast ferret that read only "next: spec" built at once.
  - `--title "<2 to 5 words>"` names the task with its triage (the owner reads "Approve the spec: <title>"). The daemon takes it only while the title is still
    the one it cut from the wish (`isBornTitle`), inside the triage's own write; a title somebody set stays and the answer says so in one line. No `--title` changes nothing.
  - A task triaged once is triaged again only while it is at `triage` and nothing live was made under it (a live task its triage
    made counts wherever it sits now), or from `work` when it was tiny and grew ("A tiny task that grows"; the answer says `grew`).
  - **One assumption text is one assumption**: a triage that raises the same text twice is refused with a sentence. A stored
    list that holds one text twice (written before this rule) is read per text, so one blocking entry makes the text blocking
    and such a task still moves and can still be triaged again.
- **A stage move** is `moveTo` over a context that `phaseContextOf` derives from the stored triage record and the stored
  discovery facts, never from the caller (so the assumptions fed to it are always the full tracked list). It refuses what the
  table refuses, with the table's code in the sentence (`discovery-required`, `discovery-open`, `plans-required`, …), and these
  three by name: **`failed`** (written only by the scheduler when a deadline passes), **`superseded`** (a new spec version) and
  **`dropped`** (`fy task drop`, which keeps the reason). `parked` and `stalled` remember the stage they left (`work.resumeTo`),
  and a task returns only there (a ferret says another stage by the correction below). Entering `built` records `milestones.builtAt`, `proven` records `provenAt`, and a make task is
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
- **The board is wrong: say so** (the owner, 2026-12-26: "boards should be EASILY changed by ferrets"). `fy task stage <id> <stage> --reason "…"` by a FERRET
  puts the task at any stage, forward or back (`daemon/lib/work/stage-correction.ts`). The strict table above stays for the Board's own moves, the owner's and the rounds'. Who may:
  who leads the task ([Only a lead moves a task](#only-a-lead-moves-a-task)).
  - **What is only written down.** A step left out, an open wait, an open question of its discovery, an open scoping or mitigation: the task moves, its story says "still open: …", and so does the
    answer. Such a move starts nobody, and the wait itself stays: every start still asks it. The ordinary next step needs no reason; any other move without one says so. The stage it has already is no error.
  - **A jump goes the whole road.** `done` from `spec` is work, built, done: one move a stage, each with every check of its own. Refused half way, the task stands at the last true stage and the
    refusal says which.
  - **A lead is held back by nothing.** A missing triage, reason, yes to the plan or the design, look by somebody else, proof,
    an open part, a running loop or a stop of the rounds refuses nothing, also where one of them cannot be read just now. The answer and the story name what is missing in one line: "moved without the owner’s
    yes to its plan, and without a look by anybody else". **It is never a yes:** `spec.approved` is written by the owner's press alone, a task that waits until another one is approved goes on waiting, and words of
    the owner that a ferret quotes count only where the Board found them (its own mark on the task, `facts.leaveAt`; for tasks from before, its line in the story, `leaveNote`). What stays a no: a task the owner dropped, one a newer task replaced, a stage the task cannot
    have, and a task it does not lead. The real acts keep their own guard where they happen. The Board asks nobody "nobody else has looked" any more; what stood open of it closes by itself, unanswered.
  - **A yes that counts** (`daemon/lib/work/his-yes.ts`, the one question every road asks): an approved plan; the owner's "no plan", read from the Board's own mark that it found the sentence; a tiny task; a mitigation that is
    not hard to undo; a find-out that goes to `done`; a task a ferret made that nobody triaged, which begins as tiny. **For a deed** (an `act`, or a task about sign-in, money, deleting or going live)
    **each of them serves once**: after it was built or done, going back means back to `spec`, the yes comes off, and the owner is asked anew. An older press or older words do not count a second time.
  - **After a step back from built or done** (`daemon/lib/work/step-back.ts`) only what is younger counts: a review, a merge, a yes to a deed. `parked` and `stalled` count as the stage they left.
    On the board the task says "Moved back by <name>: why" until the task is built again, and each open task that waits on it hears it in its story.
  - **The question about its plan goes with it.** Back before `spec` it is taken back (while the owner is just answering, nothing moves); at `spec` again it is asked again, never about a version
    the owner did not say yes to. An approved plan is not rewritten on the side: that is `fy task supersede`.
    A task that is **dropped**, by whomever, takes its open question back too, about its plan and about its design (`daemon/adapters/dropped-asks.ts`): the item says that the task was dropped, and why. What a
    stop left open is taken back once after the next start.
  - **Bring back** (`{ action: 'bring-back', reason? }` on `POST /v1/board/tasks/:taskId`, the button on a dropped task's page, `fy task bring-back <id> [--reason]`, `daemon/lib/work/bring-back.ts`) is **the owner's, and a ferret's
    only for a drop of a ferret**: the ferret that dropped the task, or a lead above that one (one lineage), may; **what the owner dropped, only the owner brings back**, and the refusal says so. Who dropped it is
    **kept for good beside the drop** (one row of `card_links` under `dropped-by:F8`, written in the same mutation as the drop and counted only while the task still wears that drop), because the story of a
    task is a window: after some notes the drop is gone from it. A drop nobody wrote down (an older one, or the daemon's own) is brought back by a ferret that leads the task, or the owner; a stranger is refused,
    naming who may. The story names who brought it back, and the ferret that holds the task reads it from that name. It works for every dropped task. The task stands again **where its story says it was**, with its ferret, its plan, its yes and
    its links; at work it is at work again, so whatever starts ferrets for the Board may go on with it. A stop that has no open question any more comes back parked, because nobody would ever send it on. When that
    part of the story is not kept any more it is at its plan, or in Triage when it has none. The question about its plan or its design is asked anew, and its ferret reads that it is back (a stopped one is not
    started). Refused while a wait added meanwhile would close a loop, naming it. The deadline it had still counts. Asks being down never undoes it: the log says that the question was not asked.
  - **A new triage after that makes a task bigger, never smaller**, once it had a plan or was at work: not its size, risk, tags or kind, and it does not become an emergency. Smaller is the owner's to say.
  - **A tiny task parked at work** goes on; when the owner wrote about one of the four since its triage, the answer says that it goes without a plan.
  - Declared gaps: a story longer than the board reads (60 moves) counts an old yes to a deed as used; words about one of the four that arrive while a tiny task is simply at work stop nothing yet; the
    no-review and four-topics questions are still not raised while a wait is open.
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
- **What happened to a task is told, and moves nothing** ([Only a lead moves a task](#only-a-lead-moves-a-task)). Each look asks the task again, so the same event twice, or late after a restart, is told once. Its triage alone also places it:
  - **Triage to Spec** (`work/triage-first.ts`): a triage whose route needs a plan leaves the task at its spec. Until a word of the plan is written it may be
    triaged again, and a move there by hand is taken and writes nothing. A tiny task that takes no plan and waits for another one stays in Triage. It stays in Triage while a design has to be agreed first. A task that stood at its spec with no plan before this version is held there when
    a pull request of it merges, like one in Triage.
  - **Ready, and work on it has begun** (`work/work-begins.ts`): a task with its yes and nobody on it, whose ferret, with this task in focus,
    changed a file in its own folder or made a commit that went through, after the task last moved or changed hands: "&F12 has your first change and nobody is on it (next: fy task claim F12)". Seen at the end of a turn, and once a
    minute during a long one. Reading says nothing, nor does a file another ferret changed in the same folder.
  - **Doing, and merged** (`work/github-moves.ts`): "&F12 merged (next: fy task stage F12 built)". "Merged" means into the branch
    the task is for: the one its plan names under `Repos`, else the repository's default branch; into another pull request's branch does not count. Red checks at the merge are named in the line, and where the
    plan names a check of its own the line says to do that first. Only a merge that is new is told, never one from before the program started.
  - **Built, and nothing left to prove** (`work/work-ends.ts`): on the Board's clock, where every pull request is merged into that branch, the plan names no `Proven check`, and
    its rounds passed or none were asked for: "&F12 is built and merged, and its plan asks for no proof (next: fy task stage F12 done)". Nothing is said with nothing merged, with checks that were red at the merge, for the four (sign-in,
    money, deleting, going live), while something it waits on is open, while an open question on the agenda names it (the same read as "Needs you";
    also one put on Later or written back on; a notice that asks nothing holds nothing, and a read that fails holds), where a person put it there, and after a step back from Done. The look closes and answers no item, and asks GitHub nothing. Only the pull requests of the plan that stands count: one of an older plan that is still open holds nothing, so a forgotten one is seen only under Links on the task.
- **Whether a plan is built by its merge** (`asksMergedGreen` in `daemon/lib/work/github-moves.ts`) decides whether a review by rounds is asked for and whether the merge line names a check to do first. Two readers must agree on it. The first reader is the **CommonMark tree**
  (`mdast-util-from-markdown`, with `mdast-util-to-string`), the same tree a reader of the rendered page sees, not a hand-written line reader
  (a line reader was fooled seven times: fences, comments, setext underlines in list items). The spec is parsed with its line endings
  normalised to LF. It needs ALL of: exactly **one** heading in the whole tree, at any depth and in any nesting (a list item, a
  blockquote), reads "built check" (NFKC, lowercase, whitespace collapsed; emphasis and entities are already resolved by the tree), and no
  other block (heading, paragraph, code, HTML that is not one pure comment) has text whose letters-only fold contains `builtcheck`; that
  heading is a child of the root and of depth 2; the root nodes after it, up to the next root heading of depth 2 or less, are **exactly one
  paragraph** whose text is "merged green" (any case, an optional final full stop), ignoring only HTML nodes that are one pure comment (the
  hints `specTemplate` leaves in a section); and the shared reader `specSection(markdown, 'Built check')` finds those same words. Anything
  else (a second Built check, a fence, an indented example or a continuation line under it, a negation) is a check of its own. The watcher keeps polling a merged pull request of a
  make task until it leaves `work`. A repository with more pull requests than one query holds is asked in turns, round and round, so none is
  starved.
- **An archived board is read-only to a person and a ferret, not to the daemon's own upkeep.** `BoardService.write` takes
  `archived: 'refuse' | 'maintain'` (default `refuse`): a person's or a ferret's write (`act`, `create`, a triage or a stage move) is refused,
  and the watcher's PR-cache and stage writes skip the board quietly (a later poll tries again, and an archived project's tasks are left
  out of the watch so its repositories stop being polled). The clash settler, a lane relocation and a return to the lead say `maintain`: they keep the queue
  and the roster consistent on any board, so a write on one project never answers 403 about another and the queue is never wedged at an
  archived task. A recorded Work hold whose holder is at a terminal stage holds nothing.
- **A watch tells one thing once, once a day while it goes on, and once an hour while it comes and goes.** The wake names the way to say "I cured it, tell me again": `fy watch heard F12`
  (`POST /v1/watches/:task/heard`), for the lead it wakes or the owner. It forgets what was told and nothing else: no check is made, and the command, the approval and
  the end of the watch stay. The next check that finds something is heard at once. A finding that was told and comes back after a good check, or after another finding, is told again only when an hour has passed since it was told, with how many times it came back; one that was never told goes out at once. The same thing is the same finding (the limit that was passed, the exit code), whatever else the probe prints (the time a test run took); only a watch for what CHANGED
  compares the whole answer. A check that cannot say (the answer has no number, or is cut before the phrase) is one such thing too, and its message says to start the watch again with a rule that fits. Where the decision API or the model says "wake", it is one message an hour at most, with how often it said so since. No count of messages stops a watch, and none floods its lead: while a message waits to be typed or the lead still works in the turn it came in,
  what the next checks find is kept and goes out as ONE message when that turn is over (after an hour at the latest), with how many earlier checks found something and what else they found (three by name, the rest counted).
- **A watch its ferret starts for itself begins at once.** It is the same approval, bound to the same digest, given by the start itself, with nothing of ours asked beside it: a watch is a command of that ferret, and its own runtime asks for it or not as for any command it types (`fy watch start`). It starts, or it is refused in ONE sentence: the starter wakes itself or a ferret below it; the task is the starter's own or one of a ferret below it, and a lead (a ferret no other started) may also use any task of its project; a person did not stop the watch of this task (a person's stop or No bars a ferret whatever came before it, kept by the write itself, and only a person starts it again); a look through the person's GitHub account is one the person's setting allows, on a repository of the lead's project (another one can never be read and is refused in a sentence that says so; one that could not be read right now starts). A helper that is refused is told to ask its lead. A second start on a task that is already watched takes the place of that watch (its Log and what it owed go in the same write, its probe is killed) and says so in one line; a ferret replaces the watch it started, the one that wakes it, or one that wakes a ferret below it, and a person replaces any. A new watch that would have to wait for a yes never takes the place of one that runs: it is refused in one sentence and the running one stays. The watch runs with the folder and rights of the ferret that started it, until its task ends, `--until` or a stop; no count of watches, no length of time, no word of `gh` in the command (the check runs with a closed GitHub login). A watch that began alone is looked at again before every check: its ferret must be alive and its folder the same; one whose folder moved, or whose ferret now runs inside walls, is ended once and its ferret is told FIRST, under a send id fixed for that start, the whole command to start it anew (every flag of the spec, each value in single quotes; the stop is written only after the line was taken, else it is tried again at the next pass). **A ferret whose runtime has walls** (Codex on Auto, or a launch nobody can read; the walls of the one that STARTED the watch count as those of the one it wakes, for the starter typed the command) keeps the question of before for a COMMAND: the watch is stored waiting and the owner is asked, until a later piece asks it once in true words at the start. An older watch that waits is left alone: nothing starts it, nobody is told, its question stands and his Yes or No decides; a ferret that starts the same task anew replaces it, and the old row and its question go in the same write (the same replacement every second start on a watched task makes). **A look** (`daemon/lib/watch/look.ts` in Loops) starts in every mode, also where nobody can say how the ferret was launched, because the daemon reads and nothing runs: a file of the ferret's own folder whose name, and the name the disk gives it, hold no secret by the shared rule (`isSecretPath`; looked at again at each check, so a link moved since leads nowhere), or a page on `https` with a public name, no port, no credentials, nothing after the path and a path of at most 120 letters. The page is read by `kernel.publicWeb`: every hop's name is resolved once, all its addresses must be public, and a name that leads into a private network is a failed check. It follows up to three redirects and says the last answer, where the look of a ferret that runs anything unasked follows none, so a page can read as changed when its ferret's mode changes. Four such reads run on the machine at once, the Registry's included; one that finds no room is no check and is tried again. Such a ferret opens at most 5 NEW addresses in 24 hours this way, counted by address and not by the watches that stand; an address it had in that time is free, the next new one asks. Everything else that only looks (`.env`, `http:`, this machine, an address with a query) asks only where the ferret has walls. A command of a ferret whose launch is not known asks and names the way out: start it again after the ferret was restarted. The last line of `fy watch start` and `fy watch show` says WATCHING until when, or NOT WATCHING YET, and a watch that waits is called running nowhere; the command `fy task triage` prints names an end and the ferret itself, so it starts as it stands. Before EVERY check the ferret's mode and folder are read again: a ferret that was made stricter (a look goes on), or moved, takes the yes back and the owner is asked once; a ferret that was stopped or ended ends the watch and is never woken by it. The owner hears it without being asked: one quiet notice on the task (what it looks at, how often, until when) with Stop on it. A watch started this way never proves its task by being quiet; only a watch a person said yes to does. A watch that waits already starts by itself only when its ferret runs any command unasked and its question was not refused; its open question then closes. One that is only a look waits on for the owner's yes: what is open with the owner is answered by the owner, and only a new start begins for being a look. Loops (which start ferrets) do not change.
- **A watch asks for its yes on the agenda.** A watch that waits raises one item to the owner: first which
  task and what for, in its ferret's own words and marked as such, then the whole command (or file) with its folder, or the address, how often, when it speaks and until when (the
  rest under "More about this watch"), then Approve and Not needed (which stops that watch). Approve is bound to the digest that was shown: when another
  command takes its place while the item is open, Approve goes, and the new one is drawn only after a press asks for it. The item closes by itself when the watch is
  approved by the typed line (`fy watch approve`), is stopped or ends. Only a person's own device with the right to it approves (`mayApprove`).
  A watch is never silenced by a count: every finding that is not the same thing again is sent, and the Log keeps the newest 500 checks. The word that a watch is over always comes.
- **What a watch's window proves (Work wiring E14).** A watch is a `watch` task, usually a child of the `make` task it
  guards. When its window ends (the window passes, or somebody stops it) the loops daemon tells the board HOW it ended
  (`BoardApi.work.windowEnded`: the state, Part D's `canProve`, the checks made and the checks the schedule held), and the board **answers what that
  proves and moves no task** (`daemon/lib/work/prove-service.ts`). It proves the watch's parent only when the window **passed quiet and covered**
  (not one wake, and at least 80% of the grid's checks: `windowState`) and the parent is a make task at `built` (or `proven`) whose **approved**
  spec's `Proven check` names the watch as `&F12`. Every other end (a stop, a wake, short coverage, a spec that names another watch, a parent not at
  `built`) proves nothing, and the answer says why. The answer ends with the commands that are left for the lead: the watch first, then its parent
  ("It proves &F9 (next: fy task stage F12 done, then fy task stage F9 proven, then fy task stage F9 done).").
  The end is written with the watch's own end (loops table `window_ends`) and delivered until the board has answered, then the lead is messaged once
  (an hour of a board out of reach is the limit; the lead is then told it could not be). `hasProvenCheck` for the stage table is read from the spec's
  `Proven check` (a section that says only `none` has none). **One probe error voids the proof**: a failed or timed-out check always wakes
  (`probe-error`, or `probe-broken` after `brokenAfter` in a row), and one wake makes the window `passed-with-wakes`.
- **The end of a loop moves no task (Work wiring, the round outcome).** A run that passed is told to the board through `BoardApi.work.roundPassed(task,
{sha, specVersion})`; the board keeps that somebody else looked at the work (`state/board/reviews.json`), and refuses a pass for a spec version the task
  no longer holds, or for a plan nobody said yes to, in a sentence (`daemon/lib/work/round-outcome-service.ts`). The lead then hears it once, with
  `fy task stage F12 built` as its next step. A run that stopped is told to the lead alone, with every reason: the task stays where it is, nobody is asked,
  and the lead decides (more rounds, a new plan, or drop it). Both are a note on the task as well. A task an earlier build stopped (`stalled` with
  `work.ownerHold`) is left alone until its lead moves it like any other, which takes the hold off: no free slot begins it. Its lead hears once that nobody is asked any more, and
  then its old question closes; with no lead there it stays. The route `/hold` and the port's `roundTripped` still stand, answer that nothing is held, and change nothing.
  A run the Board's own Built ends from outside (a lead's move, the watcher) is `completed` in Loops, never `passed`: only the judge's recorded pass is
  proof for a merge (`judgePassed`).
- **The four, with nobody to look** (`daemon/lib/work/unseen.ts`). A task about sign-in, money, deleting or going live (its wish says so, or, for this look alone, its triage says risk medium or high AND the approved plan's own Risk part does: `fourAtTheEnd`; there the deleting is known in other words too, "thrown away for good") that no passed loop has looked at, with Loops on or off: when its lead moves it to built or done, the answer and the story say that it went without a look by anybody else, and nobody is asked. The Board tells its lead nothing of "nothing left to prove" there. The owner's own "no loop" and "just do it" stand, and so does a merge. A helper's part of such a task is not judged beside the task itself. An item "Nobody else has looked at this yet." of before closes by itself, unanswered.
- **Who else takes part in a task** (hook `board.course`, `contract/course.ts`). The Board knows no plugin by name here. A plugin may say three things: `workers` (its live ferrets, for capacity), `open` (tasks something still runs on, so nobody is told yet that a tiny one is over) and `holds` (what still runs, in its own words with the one next step). Nothing of it holds a lead or the owner back: the answer to a lead's move and the story say that the task went without the end of it, also when a source cannot answer. No source holds nothing, and a plugin that is on but failed to start counts as no source: then nothing of it runs, and nothing of it holds. Loops holds only a task whose run is active.
- **A task knows no loop (owner, 25 Dec 2026: "make sure tasks are just tasks, without loops").** The triage asks nothing about one, with Loops on or off; no plan item, send-back line or
  result item names a loop, a round or another ferret's check, and the lack of one holds nothing. A ferret may start helpers and reviewers by itself; that is its own way of working. Whoever wants a loop starts it with
  `fy round start`, and what a running one means for its task it says itself, through `board.course`. Sign-in, money, deleting and going live keep their plan and the owner's yes.
  **A tiny, clear `make` task the owner asked for needs no yes** ("if it thinks its tiny, it IS tiny"): when it has a plan all the same (a loop wants its three lines), the Board takes that plan at once, unless the owner asked to change an earlier version, or what they wrote beside their press cannot be read: then they are asked. A ferret's own idea goes by its topic's word whatever its size: it asks the owner unless the topic says `own`, also with topics off. For one of the four, and for a part of such a task, it asks as ever.
  An older build kept an answer per task in `state/board/loops.json` (`contract/loops-file.ts`). Nothing writes that file any more; it stays as it is, so nothing of it is lost. One thing is read of it: the owner's own "no loop". That task is not asked about again at its end, and a ferret cannot start rounds on it.
  While Loops is on, a make plan is put in order when it is written (goals numbered, commands as run lines: form alone), so a loop somebody starts later reads the plan the owner said yes to; a plan it could not read is taken as it was written.
  A lead reads `instructions/board.md`, which speaks of tasks alone; `loops.md` (the plugin `rounds`') is given only while Loops is on
  ([Texts stack](launch-settings.md#where-a-plugins-instruction-words-come-from)). No ferret merges a pull request while Loops is off (nothing passes its commit); the refusal says to ask the owner.
  **Loops start off, watches are on: two plugins, two lines.** Loops are the plugin `rounds` (`startsOff` in its manifest), off until the owner's own line says `rounds: on`
  (`fy plugin on rounds`, or Settings, Plugins, Loops); that line waits for the owner's yes like any other, and no other line turns them on. The plugin `loops` holds the rows
  of both and is "Watches" on screen: on by itself, because a watch starts no ferret, and one its ferret may not run by itself waits for the owner's yes. A line `loops: on` from before speaks of
  watches alone; `loops: off` ends both. While `rounds` is off the loops half is never built (`RoundsHalfPort`): no route, verb, hook or job of it.
  Rounds that were running then stand still, with every row kept, and go on when it is switched on.
  Nobody waits in silence for that: after the start each task at work that a loop had taken (its history says when one took it and when it ended) says so once in its history, and its holder is told to go on without
  (`lib/work/loop-stands.ts`); switched on again, both are told that too.
- **A ferret finishes its own task (`daemon/lib/work/review-gate.ts`).** `fy task stage <id> built --reason "<what you checked>"` moves a `make` task at work to built, whatever its size and with no pass of a
  round. Nothing refuses that move to a lead (above), and a helper's goes to its lead. The line after the owner's yes to a
  plan names that command (`daemon/lib/work/finish-line.ts`); a tiny task and a plan built by its merge keep their own way.
  A pass is still kept in `state/board/reviews.json` (`{task: {specVersion, sha, at}}`, `contract/reviews-file.ts`, written by `roundPassed`) and still told; the lack of one, or a file
  that cannot be read, holds nothing. The older rule (a round had to pass first) and its items "Built, not reviewed" stand in the code, are reached by nothing, and go with the next piece.
- **What the one item shows (`daemon/lib/work/no-review-service.ts`)** is read from git's own log of the folder (`daemon/adapters/change-read.ts`): the commits made there since the task (or its ferret) began, not
  those a pull brought; with commits linked to the task only those count. **Accept it** names the newest commit the owner was asked about: if the commits changed since the question, the press is refused and the ferret is
  told to ask again, so a yes never covers work the owner was not shown. An item that could not be raised is said to the ferret as that, never as "the owner has it". Declared gaps: git cannot tell who made a commit in a
  folder several share, so the item says "in its folder since the task began"; a commit made in another worktree and never merged or linked is not seen.

### A design: what a Discovery can end with

A Discovery **can** end with a design, never must. It is written when the owner asks for one, or when the lead judges that the matter needs it.
Nothing demands it: no size, no rule and no check. Without one a Discovery ends as it always did, whatever the size of the task, with no Design
tab and no extra yes.

A **design** says how something shall be and why, on up to 100 pages in groups, with pictures (`contract/work/design.ts`). **A picture stands on
a line of its own**, with an empty line before and after it: `fy` and the route refuse a design with one the page would leave as words, or that no page
shows (`contract/work/design-pictures.ts`), because nobody may say yes to a picture they cannot see. So is a file that is cut off or damaged
(`contract/work/picture-file.ts`): a browser calls it loaded and draws an empty box. **GAP:** a file whose parts are all whole but whose picture data is wrong is
drawn as noise or as nothing. A **spec** is one precise page. The design
comes first, the spec is written from it and names the pages it stands on (`&C12/rain`).

| Act                         | CLI                                                           | Route                                                  |
| --------------------------- | ------------------------------------------------------------- | ------------------------------------------------------ |
| hand over a new version     | `fy task design C12 --from watering/` (`--draft` asks nobody) | `PUT /v1/board/tasks/:taskId/design`                   |
| look a folder over          | `fy task design --check watering/`                            | none                                                   |
| read it, or get it as files | `fy task design C12`, `--get new-folder/`, `--version n`      | `GET /v1/board/tasks/:taskId/design`                   |
| say yes                     | the owner, in the app                                         | `POST /v1/board/tasks/:taskId/design/approve`          |
| take it back                | `fy task design C12 --withdraw "why"`                         | `POST /v1/board/tasks/:taskId/design/withdraw`         |
| one page or picture         | none                                                          | `GET`, `PUT /v1/board/tasks/:taskId/design/parts/:sha` |
| the owner read a page       | none, the app                                                 | `POST /v1/board/tasks/:taskId/design/read`             |
| the owner's comments        | `fy task comments C12`, `--answer 3 "what you did"`           | `GET`, `POST /v1/board/tasks/:taskId/design/comments…` |
| which parts to send         | none                                                          | `POST /v1/board/tasks/:taskId/design/missing`          |

The folder holds one `<name>.md` for each page (its first line is `# Its title`), `pages.yaml` (order and groups, may be left out) and `pictures/`:

```yaml
pages:
  - overview
  - group: Water
    pages: [rain, tank]
```

- **Where it can be handed over.** While a task stands in Discovery, or a find-out stands at work. Later only as the next version of an approved design.
- **Who says yes.** The lead, by the rules of a spec ([Who says yes to a plan](#who-says-yes-to-a-plan)), with `fy task approve F12 --design`; the pages of a `make` and an `act` task are read for the four one after the other. A yes of the owner's that comes after the lead's moves nothing, and what they wrote with it is told.
  A topic that goes on by itself is not asked. A find-out's bound and a tiny plan let a spec run on, not a design.
- **The yes names its version.** A version is written once and never changed. A new version closes the item of the one before, and a yes to an older one is refused.
- **Approve** ends the Discovery `clear` and moves the task to its spec; a find-out is done, and the design is its result. The yes is written first: when the move is refused (a blocking
  question was opened meanwhile) the yes stays and the task waits.
- **A yes with a word** (a spec's too, and a spec's "Not now"): the yes is to the version as it was shown, and the words change nothing in it. They stand whole on the task as a clarification of the owner's, and its ferret reads yes and words in one message, which says that a wish beyond that version needs a new one and a new yes. A refused or late yes writes neither.
- **Change it** leaves the task in Discovery, and its ferret gets the words. The next version always comes back to the owner, whatever the topic says; so does every version after a "Not now".
- **A design that waits, or was sent back, holds its task**: no ferret moves it past Discovery (a find-out: to done), by no jump either. The owner's own hand does.
- **Taking it back** frees the Discovery. Where the yes was the owner's it does not free it from them: the spec then always asks them, and its item says that the design was taken back and why. A find-out is not done without them.
- **A later version of an approved design** is a proposal: the approved one counts until the yes, the task keeps its stage and nobody stops. A spec written before it that names a page which changed
  since (`&C12/rain`) is said to stand on an older design, on its page and in `fy task show`. That holds nothing up.
- **Comments.** The owner writes on marked words of a page, or on a whole page. All of it goes to the task's ferret together, with one press or with Approve or Change it, as one
  message. The ferret reads them with `fy task comments C12` and answers each: `fy task comments C12 --answer 3 "twice a day in summer now"`. Only the owner settles one; their
  Approve settles those that were answered, and a page that is gone takes its own with it. A comment is no agenda item: it is what the ferret has to do. One comment holds up to
  100 messages or 256 KB, a design up to 500 comments or 4 MB (`DESIGN_COMMENT_LIMITS`): past that a write is refused with a sentence, and everything there is still read.
  Two open windows do not know of each other's drafts: a write or a drop names the unsent words its window shows, and where others stand nothing is changed and both are shown.
- **Where it is kept.** `state/board/designs.sqlite` and one file for each page and picture under `state/board/designs/`, named by its sha-256 (`contract/designs-db.ts`). Not in
  `board.sqlite`: an older Ferretry refuses a database with a table it does not know. Stepping back to one leaves the designs where they are, unseen. A page or a picture is given
  only to a reader of a task whose version names it, always as JSON.
- **What is kept.** A version whose yes is the lead's is stored with no approver, which every build reads; who said yes stands in the task's story.
- **GAP.** On a step back to an older Ferretry a task whose design waits is not held by it, and shows an open block "the owner's yes to design version n" until it is freed by hand.

### Who says yes to a plan

**The ferret that leads the task decides who says yes**, to a spec and to a design (`whoApproves`, `contract/work/approval.ts`; `daemon/lib/work/spec-service.ts`). It has three ways:

1. it says yes itself: `fy task approve F12` (`--design` for a design);
2. another ferret reads the plan first, then it says yes: `--note "<who read it, and why it is right>"` puts that into the task's story;
3. it shows the plan to the owner on an item of its own, where Approve, Change it and Not now stand. The first answer counts, whoever gives it.

That holds whoever had the idea, also with a new decision, a crossed bound, a step with no way back, or the tags `data` and `hard-to-undo`: the answer of the command names what is
worth a second look. The task's story says who said yes. **A helper never does**, to its own work least of all: it tells its lead that the plan is ready.

**The yes stays the owner's**, and the lead's is refused with the reason:

- **One of the four**: sign-in, money, deleting, going live. Read (`plan-four.ts`, `never-tiny.ts`) in the title, the owner's ask, their words beside "Build it", the plan's own words and its Risk part, and the
  tags `money` and `prod`. A sentence that says outright that something is left alone is free; in doubt it is one of the four. Of what stops the harm of an emergency only its plan is read, and only for
  money and deleting: turning a sign-in or a release off or back needs no yes of theirs. Free is a part of a task about the SAME one of the four once the whole has the owner's yes. Nobody but the owner says yes to a part before that.
- **The owner said "Ask me first"** on the task's topic. Only that stored word on an open topic counts, never a missing one. A task joined into another brings it along.
- **The owner answered a version of this plan with Change or Not now.** Every version after it is theirs, also when the task is small.

When one of these cannot be read just now, the lead's yes is refused with "run the same command again in a moment", and the owner is not asked for that.

**Nobody's yes is needed**, as before, for a ferret's own idea on a topic set to "Keep going", a tiny and clear wish, a find-out with a strict `Bound`, and a mitigation that can be taken back.

**After the owner's yes** the next version is the lead's again, and the story says `changed after the owner’s yes to version n`; one that brings in one of the four is theirs.

**Both at once.** Before a lead's yes is written its open question is taken back, so nobody presses on a plan that is being built. While the owner is just answering, the lead's yes is refused: their answer
comes first. When the owner's press arrives a moment AFTER the lead's yes, and it is not a yes, it still wins (`AskSourceV2.late`): the lead's yes counts no more, the task stands at its plan again, and the press lands on the
question asked anew, so the ferret hears it like any other. Work that has ended stays as it is, and the words reach the ferret and the task.

**Plans that were open when this rule came**: none is approved and none is closed. Its ferret hears once that it may decide.

GAPs: the same plan on a NEW task, or after a join, does not know that the owner said no to it before; one of the four in words the lists do not know passes, as it does for a tiny task.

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
- **The owner's word on a plan is told to the task's lead, once.** When Approve, Change or Not now is RECORDED (the answers feed, after
  Asks recorded it; never the hook before it) or `fy task approve` is typed at the machine, the task's owner ferret gets one line through
  Asks' own `tell` (the Board is one of the plugins whose Asks view has it): "The owner approved the spec of &F12 (version 2): go on with
  it." / "…wants changes to …: <the owner's words, whole>. Write a new version." / "The owner said not now to the spec of &F12 (version 2): do not go on with it until the
  owner asks for it, and put it aside (fy task stage F12 parked)." (with `work.dispatch` on, an approval says "the board starts it").
  With Loops on, the yes to a make task names the next step instead of "go on with it": start its rounds, with the command as Loops shows it, and build nothing yourself (`lib/work/rounds-by-hand.ts`).
  A quick task keeps "go on with it", and so does a task that another ferret holds, since only the holder may start its rounds. The send id is made from the answer's id (a typed approval: task,
  version and verb), so a replay, a retry or a restart is the same line; it is sent BEFORE the feed moves past the answer, a line that could not
  be written for now keeps the answer owed, and Asks' outbox carries it until the ferret takes it (after ten
  failed tries, about half an hour, it is given up, as for every answer). A lead that cannot be named, or an Asks that cannot tell, is never
  silent: the line is written as a note on the task. An answer refused as stale tells nobody.
- **The owner's yes to a task nobody leads is its start** (`daemon/yes-starts.ts`). With no ferret as its lead, or one whose record is gone, the line would reach
  nobody. The yes to its spec (or to the design its spec is written from) then makes the same start as the button on the task's page, and the
  ferret that has the task hears the line. It is written on the task before the start, once per decision, so the same yes again starts no second one, also after a restart and when that ferret has ended. The task's page and the item on the agenda say it before the yes ("Your yes starts a ferret, with …").
  Only the owner's own yes does this: never one a ferret or a topic's "decide on your own" gave, never with `work.dispatch` on, and never for a task that still waits on another one (once that
  is done, its page has the button). A start that is refused leaves the yes standing, writes the reason on the task, and the button is there.
- **A yes and a change start the stopped ferret again, once; "not now" starts nobody** (`lib/work/line-rule.ts`, `lead-stop.ts`). A line through `tell` speaks as the owner, and that starts a stopped
  ferret and lifts any stop. So the board looks first whether it runs, and who stopped it:

  | The owner's answer                                    | It runs | It ended by itself, or the owner stopped it | Stopped by the Warden (a limit), or nobody can tell by whom     |
  | ----------------------------------------------------- | ------- | ------------------------------------------- | --------------------------------------------------------------- |
  | yes, and the ferret goes on; changes; design comments | told    | told, and that starts it                    | the words wait, a note on the task, and it stands there to read |
  | yes, with nothing left for that ferret to do          | told    | a note on the task                          | a note on the task                                              |
  | yes to a spec whose task still waits on another one   | told    | kept until the task is free, then as a yes  | kept until the task is free, then as a yes                      |
  | not now                                               | told    | kept, and read when it runs next            | kept, and read when it runs next                                |

  When the lead does not run and ANOTHER live ferret has the task (the one its page names), that one gets the words, and nobody is started or asked about: one yes is one start at most.
  Judged at the press, so one that ended since the page was read has nothing any more. While nobody can tell who has it, the words wait.

  A stop after the answer is the newer word, whether the answer is a second old or a yes that waited hours for another task: the owner's stop is compared by its own time, a terminal
  closed by hand by the time its ferret ended. Then nobody is started: the words wait on and the task has it for the owner to read.

  "Nothing left to do": the board itself starts the approved work, or the design was the result of a job that only finds out. The words that wait
  (`state/board/held-lines.json`, `lib/work/lead-lines.ts`) go out once, as soon as the ferret runs again by whatever way; a newer plan, a newer answer or a task that is over
  drops them, and a kept "not now" is dropped once the task goes on. While the ferrets are not all read yet (right after a start, or with a damaged record) nobody is called gone: the words wait, and
  then start a ferret the owner had stopped, as an answer given now does. What stands on the task starts nothing: it shows the way by the ferret's own page. Once the owner read it, it does not come back
  for the same stop; another answer of theirs puts it there again. If the file itself is damaged it stays as it is and nothing is kept: the
  answer still counts, the note and the task say that it could not be kept, and the owner writes the ferret a line. Before the press the task's page says "Your yes starts Mara again.", and
  the item says it over its buttons and over its message box, by the same rule (`wakes` in `GET /v1/board/tasks/:taskId/start`). GAP: a wait for a ferret that cannot be read is not on the task, however long it lasts;
  and a change, or an answer to a design, keeps no time while it waits, so a ferret the owner stops while nobody can read whether it runs, or while it cannot be put on the task, is started all the same;
  and a yes to a spec that waits is compared by the time it was written on the task, about a second after the answer and later when the answer is tried again: a stop between the two does not count, and
  the yes starts the ferret all the same;
  and where the owner stopped a ferret as well that the Warden had stopped, the owner's stop is the one that counts, so a yes starts it.

- **A spec is written while the task stands at `spec`**, whole, and every write is the next version. It is refused naming each
  section the triage depth asks for that is missing (`validateSpec`). The text that stands lives in `work_specs`, and EVERY version is
  also kept, once and never replaced, in `work_spec_versions` (written with the task, so a change of mind loses nothing; a spec stored
  BEFORE that table existed is kept by its first rewrite or removal, in the same transaction, as the version it replaced); the history
  keeps a `spec-written` event (version, size, who the model says approves), a `spec-approved` event and a `superseded` event.
- **Who approves** is said in [Who says yes to a plan](#who-says-yes-to-a-plan). It is judged from an input the daemon DERIVES from the stored task, its
  topic and the spec text (`approvalInputOf`); the caller claims none of it. What is to be weighed before the yes is read strictly: an act is **reversible only in the strict `Steps` form** and nothing else is read: numbered steps, each
  followed by its own `Undo: <instruction>` line (a real instruction: not empty, not `none`, `n/a`, `N.A.`, `not applicable`, `TBD`, `?` or nothing but punctuation) and optionally one
  `Check:` line, one `Undo:` line per step. The form follows MARKDOWN BLOCKS: the steps are a real top-level ordered list (a step
  written as an indented code block, four or more spaces outside a list, is no step), the `## Steps` heading appears once (a second
  `## Steps`, or a step and its `Undo:` held apart by another heading, is not strict), and an `Undo:` line after a blank line stays
  indented under its own step. Any other shape is NOT reversible (`step-without-undo`): a fenced or
  prose step, a bullet instead of a number, a step without its `Undo:` line, an undo written on the step's own line, two `Undo:` lines,
  an indented code block, a second `## Steps` section, an unlabelled line, a comment beside words, a line that says it cannot be undone, a missing or empty section. No word is ever read
  as an undo: "rollback", "revert" or "restore" in a check says nothing, and only the labelled line counts. There is ONE reader:
  the section scanner classifies every line (fence, comment, words), the validator fills `Steps` from it and the approval input
  reads the same lines, so a fenced step cannot fill the section for one and vanish for the other. The act spec template shows the
  form with one example (`1. Publish the announcement.` / `Check: the page shows it.` / `Undo: delete it.`), and the lead reads which form is missing. A `Decisions` row or paragraph with no mark, or a `(new)` mark anywhere in it, is `new` (an explicit `(new)` wins before any
  "none" sentinel, and a sentinel such as "None" or "No decisions" is the WHOLE sentence: "None of the templates cover it" is a decision); a
  find-out's `Bound` is bounded ONLY in a strict form, and nothing else is read: the section is nothing but labelled lines, `Time: <number>
<minutes|hours>` (required, above zero) and optionally `Money: <amount>` (`5 USD`, `$5`) or `Money: none`, at most one line per label,
  blank lines allowed (`Time: 20 minutes` then `Money: none` on the next line). The label and the unit may be in any case, with spaces
  around the colon; a bullet, bold, `=`, a code block (a fence on ANY line, one opened after a comment included), a comment beside words on the same line, prose ("as long as needed", "no limit", "at most 5 minutes, then ..."), a second
  `Time` line or a missing `Time` is NOT bounded. No word around a number is ever read, and there is ONE reader: the section scanner classifies every line (fence, comment, words) and the approval input, `SpecService.write` and `SpecService.supersede` all use that one result. The find-out spec template shows the form with one
  example. A crossed bound is a discovery that ended at its bound, or a replacement that changed the cap an approved spec stated, or took it away: a valid `Time:` cap that became another cap, or no cap at all (a fence, prose, a second `Time` line, no section); a spec that stated no cap has none to cross (recorded as
  `spec.boundCrossed`). A plan has no yes of its own.
- **The question for the yes is SEEN on an item of the ferret that leads the task, and nowhere else** (a spec and a design alike; `adapters/asks.ts` `seenOnItemOf`). It is raised with
  `onItemOnly` and, in `alsoOn`, the leads above that ferret, nearest first ([agenda.md](agenda.md), "An item holds the yes to what it shows"). The record, its version and the one press of the owner's are
  what they were: the ferret decides only WHERE it stands. A task that no ferret leads has nobody to show it, and with the Agenda off no ferret has an item: there its question stands on the task's page, and rings nothing. One raised before this rule stands alone, in sight, until an item holds it or it is answered.
  **Where no item shows it** (`lib/work/not-shown.ts`, on the Board's clock of one minute): the answer of the command that wrote the plan or the design says so, with the commands that put it up. A minute after the turn of its ferret ended, or ten minutes after the question went out of sight while it works on, or at once when it has stopped, the question goes [the road](#the-program-raises-nothing-by-itself): that ferret hears it once more, then the one above it, and at last the task itself says it, with the whole plan and Approve on its page.
  The owner is sent no notice, and nothing rings. A ferret that ended by itself is started for it once, unless the question went out of sight more than an hour ago: an update starts nobody for the plans of last week, they stand on their tasks. With the Agenda off no ferret has an item to show it on, so it stands on the task at once.
  What the task says goes by itself when an item shows the question or it is answered. **Every time it goes out of sight counts anew**: its item closed or lost the link; or the owner answered that item, which then sleeps until the ferret
  writes it again (the word then says that); or the task was handed on. At an adoption and on every look Asks is told who leads the task now (`leadsNow`), so the question leaves the old lead's item and stands on one of the new lead's. A question of before this rule goes the same way: onto the item of its ferret that names the task, and until then it stands alone, in sight.
  A question whose yes is the LEAD'S to give gets the first word alone: that ferret hears once that it decides, and the owner is told nothing. Only where neither it nor a ferret above it can hear (it was stopped, it ended), the task says in one line that a plan waits and no ferret runs that could say yes. As soon as one of them can hear, it is told, once, and the line goes; also when the owner has read that line before.
- **The plan of a task that is put aside is asked about no more** (`adapters/dropped-asks.ts`): a yes to it moved nothing. On the Board's clock its question is taken back with one sentence, and asked again when the task stands at its plan
  again, whoever put it there. The owner's own "Not now" stays his answer to that version. Before each such close the task is read once more, so one that went back to its plan in that moment keeps its question.
- **The question for the yes is an AGENDA** (Asks' E7a objects), on the task's topic when it lies on one: one agenda per spec version, linked to the task
  (`links.tasks`), raised under `board.spec:<task>:v<n>` (Approve, Change, Not now; the intent and the reasons in it). Where the yes is the owner's the task also holds an
  open `decision` block (`worldBlocks`, freed by the yes, a "not now" or a newer version) written with the spec from the same versioned record.
  For a **make** task the item (and the Approve button on the task page) also names the real
  stops of rounds: the loops contract's round cap and missed-round limit, and says nothing about money (a loop's only limit is its login's). No deadline is named: nothing can give a task one yet.
  **A task made for an agenda of a topic** (`fy task new --thread <agenda>`) carries that agenda's topic: Asks' own
  read-only `readAgenda` names it, the task stores it (`topic`), and triage puts the top task's first Work block on it (`work.topic`),
  so the question stands there. DECLARED GAP: Asks keeps no link from an ask to a task, so one agenda
  may carry more than one task (`AsksThreads.link` writes nothing). A task on no topic is asked about on none, as with topics off. Raising is once per
  key, so a retry, a replay and a second task never make a second question. **The owner's answer is applied from the COMMITTED answer**
  (the answers feed after Asks recorded it, never inside the `apply` hook, which only checks whose answer it is and that the
  option is one offered): each effect is one task write stamped with the answer id (`approve`, `change`, `park`) and a replay returns the
  first write's answer before the task is read, so Approve says the yes once and moves the task to `work` (to `plans` when the spec has a
  `Plans` section), Change writes ONE note, and so does Not now, which ends the question and moves nothing; an answer to a version that has been replaced is `gone` and writes
  nothing. A newer version closes the older version's agenda. `fy task approve` does the same as the owner and closes the agenda.
- **The template's remarks are not the plan.** What a template says to its writer under a heading (`<!-- … -->`) is taken out when a plan is
  handed in, before the version is made (`withoutTemplateRemarks`): only a line that is the template's own, letter for letter. Every other
  remark stays, and the reader sees it, because what is approved is shown whole.
- **What the item says.** A task a session starts
  with is born titled by the ferret's own title (`--name`), else the brief's own words, else "New work" (never the ferret's callsign), and
  its plan is asked as "Approve the spec: <title>" (while the title is still "New work", the first words of the plan's goal).
  The item shows the plan of exactly the version the yes is for: its first screen says the goals under "Done when" (five, then how many more), which decisions are new in the words of the plan (three, then how many more; a row that says `owner:` or `rule:` at its FRONT is only counted, and it still asks: only a mark at the end counts for who says yes),
  and what is hard to undo; the tab Plan holds every word of it (over more than one tab when it is long).
  **What is approved is shown whole**: every text with a yes beside it (that tab, the plan on the task's page and in an item, a design's page) goes through ONE function
  (`letterForLetter`, `contract/work/plan-letters.ts`; on the board's side `ApprovedProse`). It still reads as a page (headings, lists, tables, bold, slanted words), everything else stands by
  its letters, and a code block is always plain code. Links and pictures stay live only where the view names them as its own, with two exceptions that hide nothing:
  a link to the outside web is a link with its whole address in brackets behind it (one whose words name an address themselves stays letters, for they could name another), and the box of a
  task (`- [x]`) is a box. Ferretry's own questions, requests and the merge box ask for neither: there both stand by their letters.
  The page is then looked at where it stands (`ShownWhole`, `packages/app/src/prose/shown-whole.tsx`): Approve takes a press once every sign of the text stands
  there in its order and every link shows its address. If the page shows less, the text is taken apart at its empty lines (`app/views/whole-text.tsx`) and each
  piece is looked at alone: only the piece that shows less stands as plain code, the others stay a page, and Approve waits for all of them.
  **A page of a design also draws, and so do a spec and the plans** (`contract/work/page-parts.ts`, `app/views/detail/page-body.tsx`): every part of Durian Markdown that stands as a
  closed block at the edge of the page (or as tabs and rows that open, from their first line to their last), by the reader that draws every text, and a picture on a line of its own, with its words
  and its path always under it. A design's page draws only a picture of this very version, as an `<img>`, and one that cannot be drawn holds the yes by its name. In a spec and the plans it is a file of the
  ferret's (`media:bed.png`, `@shots/bed.png`), read as in every other text; the yes is for the words, so a file that changed or is gone holds nothing, and its place says why it is not shown. The source of a drawing stands behind one small sign in its corner (on hover; always on a screen one touches), also while the version waits: no yes waits for a source.
  **A sentence with a formula or a small part in it** (`$x^2$`, `:spark[3,5]`, `:kbd[Enter]`, `:mouse[…]`) is drawn too, with the same sign for its source: one piece from empty line to empty line, a table or a list
  as a whole. Which dollar signs make a formula is one rule for every reader (`packages/std/src/formula-signs.ts`), but one that may hold words nobody sees (`\phantom`, `\color`, a bare `%`; `mayHideWords` in `contract/work/plan-letters.ts`) stays letters here. Its other words are looked at as everywhere, and the yes waits for them. `::toc` on a line of its own is the
  list of the page's headings (words only, no links). **What is for one reader only** (`:::human`, `:::llm`) is never folded away: it stands there whole, in a box that says for whom it is.
  GAP: a list of sources (`references`) is drawn only with the text that cites it, so in a text that waits it stays letters.
  A sign nobody sees stands by its number in the drawing and in its source. Over the folded text of an SVG file that holds more than shapes one line says, while the version waits, that the picture may hold words it does not show; it opens the text, and no yes waits for it. The text of one that cannot be drawn stands open. Approve waits for the text and for the pictures of the page on the screen. A text counts as read when its end stayed in sight for a second with nothing around it
  still on its way: a diagram that is being made says so (`packages/app/src/prose/still-coming.ts`), because it pushes that end down when it comes; after it came, or when the end moved, the second begins anew. Everything
  else stays text.
  The committed answer is the proof Asks needs to write the word on the topic (`autonomy`); it is read back through `topicFields`.
- **A PR speaks for the spec that stands.** ONE module (`contract/pr-selection.ts`) chooses a task's PRs: `livePrs` (a PR linked
  under the version that stands, a link made before versions were kept reading as version 1) feeds every live decision (the dependency
  facts built, merged, released and `shippedIn`, the watcher's merge line and its nudges, the merge gate, the shipping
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
- **One call for the yes.** `approveSpec` and `specApprovalRefusal` (`app/lib/board-client.ts`) are the one call and its refusal
  sentences. A row of a topic's Decisions names the version and leads to the plan ("Read the plan"): Approve stands only where the text does.
- **Declared gaps.** A spec yes that
  waits only because the topic had no word is not re-read when the owner later answers `own` (the next write is).

**The topic's word is also the merge word (D18).** A topic the owner set to "Ask me first" keeps the merge of its pull requests for
him; every other topic leaves it to the lead, who also merges where no task or topic is involved. The judge's pass on the head is no condition of a ferret's merge, grant or not: the rounds are a tool the lead may use, never a gate.
Git accounts reads the topic's word from here
(the merge gate and the task's effective topic) and stores nothing: [secrets.md](secrets.md), "A ferret merges only with
consent".

### What other plugins add to a plan

Any plugin can add lines to a plan, a text to the start of the ferret and a sentence after a verb: [places.md](places.md).

### How a plan fits the open work

A make plan that is not quick and not tiny has a section `## Fits with the open work` (owner's wish, 19 Dec: "figure out ALL the
work and how to fit into this work graph"). One line each, four forms and no others: `joins &F12: why`, `replaces &F9: why`,
`waits for &F7: why`, `nothing fits: why` ("nothing fits" is a valid answer; it must be written). The form is
`contract/work/fits.ts`, the one reader and writer; a plan written before this stays valid and nothing is asked again.

- **The list.** The ferret that writes the plan is handed every open task of the project, one line each (id, state, whose, goal, files,
  waits), the alike ones first (the words of the title, the summary and the owner's own ask, a rare word counting more, and the files two
  tasks both claim), the owner's own tasks before a ferret's. It is in the answer of `fy task triage` for a make task and is
  `fy task spec <id> --open-work [all]`. It stops at 40 lines or 6,000 bytes and says how many it left out and the command that lists them
  (`contract/work/open-work.ts`).
- **One answer.** A plan is refused once, with every fault and lines to copy, when the section is missing, ill formed, or names a task
  that does not exist, is finished, is in another project, is the task itself, or (`replaces`) is being built, or when a `waits for` would
  close a loop. On a project with no other open task the Board writes `nothing fits: no other open task (written by Ferretry)` itself.
- **`waits for`** is the Board's own dependency (`shipped`, its cycle rule included), written in the SAME write as the plan, so a plan
  that needs no yes never reaches work before its wait exists.
- **`joins` and `replaces` happen only with a yes to the plan**, the owner's or its lead's; a lead's yes does it only to tasks that ferret leads as well, and else says whom to ask. The approval item says so before the button under "Your yes also:"
  (three rows, then "and N more"). A plan that needs no yes at all may not join or replace.
  `joins &F12`: the new task becomes a part of &F12 (its child); &F12's plan and rounds are as they were; if &F12 is being built the part
  waits for it from the instant of the yes. `replaces &F9`: &F9 is dropped with the reason and what waited on it waits on the new task.
  A task being built is never replaced: a yes stops no ferret (write `waits for`).
- **Look again at the yes.** Between the writing and the yes a task may have finished, left the project or started: each line is read again
  against the task as it is now, what no longer fits is not done and is told (one line on the task, and to its lead), the rest holds. Every
  write is the Board's own task action with a request id made from the owner's answer, so a replay writes nothing twice.
- **Declared gaps.** The ferret of the task a plan joins gets a note on that task; a real line to it waits for the one place the Board tells
  ferrets (florinda's 4801). The words are not weighed by a model: the walk with a real model says whether they are enough, and a plan that
  needs two lists is the next piece. `fy board join` ([work-join.md](work-join.md)) is the read-only preview of the same question.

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

| Kind            | Frees on   | Kind            | Frees on  |
| --------------- | ---------- | --------------- | --------- |
| `spec-after`    | `approved` | `decision`      | the owner |
| `build-after`   | `built`    | `owner-action`  | the owner |
| `proven-after`  | `proven`   | `someone-else`  | a person  |
| `done-after`    | `done`     | `event`         | a person  |
| `release-after` | `released` | `access`        | a person  |
| `conflict`      | `merged`   | `approval`      | a person  |
| `stack-after`   | `merged`   | `unread-result` | the owner |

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
- **CLI.** `fy task snooze <id> [why…] --until <iso>`: a `snoozed` block whose `nudgeAt` is that time ([when it has come](#a-time-its-lead-named-has-come)).
  `fy task block <id> <why…> --kind <k> [--on <task>] [--freed-by <event>] [--nudge <iso>]` (with `--on` it is the same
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
else guards them: a ferret that starts or stops, a spend figure that moves between the read and the commit can at worst
make a decision that the NEXT tick corrects (a task resumed into a slot a ferret has since taken is stalled again). The fails are written BEFORE the
stalls and resumes and take no part in the counter; the board is then read again, at the counter they left, for the writes that do.

**One project never stops the planner.** Projects are read ONE AT A TIME. A damaged board file, or a money figure the scheduler cannot
hold (a spend figure from Usage that is no whole number of micro-dollars), leaves THAT project alone for the pass: nothing starts, stalls or
resumes there, a dependency on one of its tasks waits, a warning names the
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
(the builder or fixer and the reviewers). They are read from the board's own hook `board.course` (Board declares it, Loops contributes it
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
answers whole micros (`{ micros, unpriced }`, `unpriced` the matched sessions nobody can price, named in `noPrice`, so `micros` is then a lower bound;
`highestMicros` and `uncertain` when some costs are known only as "at least", see "A cost nobody knows") or `{ unknown: reason }`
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
and the sum stays within the one money bound. Still declared: a zone set in Usage's own budget, which is a
second owner of "the owner's day" that is not yet reconciled (the day is read in the host's zone).

**A cost nobody knows.** A limit is only kept when today's cost is known, and there are two ways it is not.

- **Known only as "at least", and every token is there** (a cache write with no split by lifetime, a very long prompt, a price that changed while the
  ferret ran): the ferret counts as **the most it can be**: its tokens at the dearest price its model had that day (`highest-cost.ts` in Usage). So a limit
  can be reached earlier than the cost shown in Insights says, and the reason on the task says so. Nobody is asked.
- **No known price** (a model with no price, several models in one uncertain ferret, or requests that may be missing: a use that could not be read, an earlier
  conversation, a count by the older rules): its tokens at the dearest price would not be the most either, so nobody can say how much, so the limit
  **cannot be checked**. The Board then starts nothing more **by itself** under that limit: a waiting task stalls with `1 ferret has no known price, so the
spend limit cannot be checked today` (code `no-price`), and `fy board plan` says it too. Nothing without
  figures is taken as free, also not a ferret nobody seems to have written to: it cannot be told from one whose conversation could not be read.

The owner is asked **once a day**, on the agenda, when a task waits only for that and the price has been missing for five minutes (a ferret that has just
ended is often still being counted). The item names at most ten ferrets and their models, says how many more there are, and says where to set a price when prices are all that is missing (also for an older count kept only because its price has left the list; never for a ferret that tells no tokens or whose use could not be read). **"Go on for today"** starts the work again until midnight in the
machine's zone, also when another ferret has no price later that day; the known costs still count, and a limit they reach is reached. "Wait until tomorrow", or
putting the item away, starts nothing more that day and asks no second time. **The answer is kept in the item** (raise key `board.day-limit:<day>:n<k>`), so a
restart neither forgets it nor asks again; an agenda that cannot be read is a no. The Board takes an open question back when every price is known again or its day
is over, and only then may it ask a second time the same day. **What the owner starts in person always starts**: that Start never comes past the plan. No limit set, or
`work.dispatch: off`: nobody is asked and no task waits for it. The rule is `daemon/lib/work/day-limit.ts`.

Declared: after a step back to a build from before this rule an open item of this kind stays open and its answer is refused; an app tab still open from before
the update cannot read the plan until it is loaded again; a row that was "at least" before this rule says nothing about its tokens, so it counts as no known price on the day of the update; and a ferret resumed after it was counted, whose conversation is then gone, is known to lack requests
only until the daemon restarts (docs/insights-query.md). A round that already runs starts its reviewers and fixers whatever the limit says, as it does when the limit is passed.

**Who may loosen it** (docs/config-files.md): setting or lowering a limit, or lowering a cap, is a tightening and applies at once.
Raising a cap, raising or removing a spend limit, lowering `minCostUsd`, or **turning `dispatch` on** is a loosening and is held until the owner confirms it; the tighter
value stays in force meanwhile (so `dispatch: off` stays in force until the owner says yes). Turning dispatch off applies at once.

## Dispatch: the board acts on its plan (Work wiring E6)

The planning tick PLANS, and a tick (never a preview) ACTS on its plan **only while `work.dispatch` is `on`**. It acts through ONE mechanism, the
**intent reconciler** (E6h-v2, `daemon/lib/work/reconciler.ts` and the pure `daemon/lib/work/intent.ts`), and the invariant it keeps is one sentence:

> Every dispatcher effect executes one durable per-task intent committed in the planner's revision-guarded write (revision + config digest); one pure
> `nextStep(intent, fresh facts)` drives retry, undo and give-up; and no scheduler-launched ferret lives unless an intent or an assignee names it.

- **THE SWITCH: `work.dispatch: off | on` in `config/board.yaml`, OFF by default.** It ships dark and is hardened behind the switch. **Off:** the plan job plans,
  reports and runs the deadline sweep exactly as before dispatch existed (a plain reading), and the reconciler launches, sends, resumes and orders NOTHING.
  The only two things that run while it is off are an intent's **undo** (a launch the board no longer wants) and the **orphan sweep**: both only ever stop
  a ferret the scheduler itself launched. **On:** everything below. Turning it on starts ferrets and spends money, so it is a **loosening: held for the
  owner's confirmation** like a higher cap (docs/config-files.md), and `off` stays in force meanwhile; turning it off applies at once. The switch is read
  afresh at every decision. `fy board plan` and `GET /v1/board/work/plan` say `dispatch: off|on` first and show what the scheduler would do either way,
  including each intent a tick would commit (`would commit the start of &F3`).
- **The intent is the only source of an effect** (`work.intent` on the Work block; one latest intent per task, OPEN while it has no `outcome`):
  `{id, kind: start|continue|lead|stop, key, ferret?, config, attempt, nextAt?, outcome?}`. The planner commits it in the SAME reversible, revision-guarded
  chain as its stalls and resumes (at most 8 a pass; none while a spend figure it needs could not be read, none for a project the pass left alone), and
  stores nothing a person reads. The deadline sweep commits a failed task's `stop` intent in **the write that sets `failed`**. `config` is a digest of the
  Work config the decision read; an intent whose digest moved, or whose task no longer wants it, is **undone** (a live launch is stopped, nothing else is
  needed). A closed intent is never reopened: the next intent has the next id, so a key is never reused.
- **Keys.** A start is `work:<task>:<id>` (Ferrets' request id under the board plugin's principal: the same key is ONE ferret, so a crash between the
  launch and the commit replays as the same ferret); a unit's next step is `work-next:<task>:<id>`, a lead's `work-lead:…`, a stop's `work-stop:…`. Only the
  start key spells `work:`, **and a request id is a namespace per plugin principal (`by: 'board'` is the board's alone)**, so a ferret a person or a lead
  started (`fy new`, a helper) can never carry it. The brief and title of a start are STABLE for a key (never the task's title, spec or lead), because
  Ferrets binds a key to a digest of the whole request.
- **`nextStep(intent, facts)` is pure and total**, with one step per (kind × fact) cell, and its table test lists every cell: `wait`, `launch`, `commit`,
  `send`, `retry`, `resume`, `stopFerret`, `order`, `notify`, `undo`, `cancel`, `refuse`, `giveUp`, `close`. The reconciler reads the fresh facts every tick
  (the task row, the roster, Ferrets' `reservationOf(key)`, the Mailbox ledger, the taker), runs at most 4 steps an intent a tick, and holds no rule of its
  own. **A fact that cannot be read is `unknown`, and unknown is a WAIT** (a reservation it cannot read, Conversation off, an unreadable ledger): it is never
  read as "none", so nothing is launched, re-sent, given up on or stopped on a guess. Launches, resumes, stops and orders are paced (30 s doubling to 10 min,
  at most 5 attempts, then `gave-up` / `refused`); a send's own attempts belong to the Mailbox's ledger alone. **A start refused because the computer is full**
  (its disk, its memory, its load) is no attempt: it is made again every minute for as long as it takes. The task's story and its lead hear once that it waits,
  and the lead once more when a ferret is on it.
- **Every effect re-checks what it stands on.** The facts a step was chosen from are read across several awaits, so right before each effect (after its last await) the
  reconciler re-reads the task (the same open intent, still at work, no block, not past its deadline; a failed one for a stop), the carrier (live and holding nothing
  else) and then, with no await left, the switch and the work config. A start, send, retry, resume, stop or order never runs under a switch that went off, a cap that
  moved or a task a person changed in the meantime.
- **The commit is one write**: it assigns the task, adds one to `work.launches` (a start or a lead taking it) and closes the intent `done`, from the row as it is read THERE:
  the task must still be at work, open, not past its deadline and held as it was (or already by the very ferret being given it, so a helper that claimed its own task
  before the commit landed is committed, never undone). A row a person moved meanwhile writes nothing and the next look undoes or cancels the intent. A continue intent assigns only once the
  Mailbox says `delivered`, **and a delivered hand-over is committed whatever the work config did since** (the agent already has it); a queued or unreadable one settles before any
  replacement is queued, so one hand-over is never queued twice under two keys.
- **A REFUSAL IS A FACT.** A start the board cannot make (no topic lead, no project folder here, no start authority, a runtime that refused) closes the intent
  `refused{code, why, after}` ONCE, before anything is launched. The planner reads it as a wait that **takes no place**: the task stays in the plan, stalled
  with its reason, and the tasks behind it start. It stands until the fact it names changes (a lead appears, a folder is registered, authority is granted),
  a person moves the task (`after` is the history seq of the reconciler's own note), or the work config moves; a runtime's own refusal stands until one of the
  last two. A task stalled on its way back to `work` is read the same way, so a stall never flaps back into a start (N ticks, ONE write).
- **ONE occupancy list** (`daemon/lib/work/occupancy.ts`): the assignees (a built, proven or done step whose agent is idle is marked `idle`), the live round roles
  and the OPEN intents (a start intent holds a place by its key before the ferret exists; a continue or lead intent holds its ferret). The plan's capacity
  count, the resume rule, a task's state and the unit steps all read this one list.
- **The ORPHAN SWEEP** is the backstop for "no scheduler-launched ferret lives unless an intent or an assignee names it": it lists the board's own `work:` start
  reservations (`reservationsWith`) AND the helpers it recorded itself in the commit that assigned them (`work.helpers`, kept while the ferret lives, so a reservation Ferrets has swept
  after 7 days loses nobody), and politely stops a live one that no open intent names (its start key, or the carrier or holder it concerns) and no task holds, at most 8 a pass,
  with ownership read again right before each stop. A launch is recorded in `work.helpers` in the step that made it (before the commit), as a `{key, ferret}` pair, so a crash between the launch and the commit still names the ferret beyond the 7 days; an open start protects only the ferret of ITS OWN key, never an older helper of the same task. A start whose reservation Ferrets has swept (it deletes by age while the helper lives on) recovers the launch from that record while its ferret is live, so a replay never launches a second ferret and the record of a live ferret is never dropped: only the sweep forgets one, once it has ended. An effect reads the task LAST, after every other read it makes: a start is admitted only while the task is still held by the ferret it was driven from, a hand-over only while the task has no block. A stop of a failed task's holder compares the holder again right before it, and a hand-over and a release of its carrier make ONE observation first: the task and every page of what the carrier holds are read at one stable board revision, with its live round roles read inside that window before and after (a board that keeps changing is no answer: nothing is sent or stopped and the intent stays open), then the task must still carry the same open intent (and not be given to the carrier), then the switch is read, and the effect is the next thing done. An undo reads the intent and the task again right before the stop: a helper that holds the task is never undone. It only ever sees keys and ferrets the scheduler launched, so it can stop nothing a person started. It runs whether dispatch is
  on or off.
- **What becomes of a task's holder is ONE pure decision** (`holderAction`, `daemon/lib/work/holder-action.ts`), for a start AND for a unit's next step: keep,
  replace, or hand to the lead. Its inputs are the holder (none, live — a lead or not —, ended) and `work.launches` (how many helpers the scheduler launched
  for the task); it never reads the task's rounds.
  - **A make task's rounds are never started or paused by the scheduler.** The only order the scheduler gives Loops is `stop`, for a task that FAILED. A make or
    watch task nobody holds is not started here: its rounds or timer are the lead's own (`fy round start`) until the wave starter, so the plan says so and gives it
    no place (stalled, code `lead`), and the tasks behind it start.
  - **ONE capacity rule, keyed by the RUN.** `used` in a project, and on the machine, is the deduplicated LIVE ferrets the cap counts + (for every ACTIVE make run, its
    start weight less its ferrets that are live) + the open start intents that have no ferret yet. `startFerrets` (the taker's answer, `2 + reviewers` for an
    active run) is the weight. A taker that cannot answer makes capacity unknown for the tick ("start weights unknown, so nothing was planned").
  - **An end somebody CHOSE is never undone.** A helper's own `fy signal done` and the owner's stop go to the lead ONCE: the planner PARKS the task in its own
    chain (returning to the stage it left, nobody holding it) with a note saying why; the lead moves it back to `work` or assigns a helper itself.
  - **A crash is replaced, at most 3 times** (`MAX_REPLACEMENTS`): a new start intent, the next key. The fourth crash is handed to the lead ("failed 4 times").
- **The board sweep leaves a Work task alone only at the stages the scheduler owns** (`work` and `stalled`) **and only while dispatch is on**; while it is off
  nothing is the scheduler's and the sweep, `closeEndedHelper`, the return to the lead and the close on `fy signal done` are the Board's (a helper's done is a line for its lead).
- **A helper is always started with its topic's lead as `parent`** (the lead of the topic its TOP task carries), `by: 'board'`, in the task's project folder, under
  the machine's default runtime, with a brief built from the task (`start-scheduled.ts`). The task is assigned to it and it takes its focus. A task with no lead
  or no folder is refused (a fact, above), never started.
- **A parent task goes to its lead.** A lead that is not running is RESUMED (an agent's resume, **write-ahead paced**: the try is counted and the next one delayed BEFORE the resume is made, so a crash after it and a lead that ends again is one resume, never two within the backoff; Ferrets' resume takes no request id)
  under a lead intent; a live one takes the task and is told once, best effort, after the commit. A lead that keeps CRASHING is handed back to like a helper (`holderAction`, the
  replacement cap). A lead session is never started anew and never stopped for one task. A lead resume and a unit hand-over are guarded by the same start authority as a start.
- **A failed task's stop is an intent too.** A deadline-failed task that a helper holds, or a make or watch task, carries a `stop` intent from the sweep's own write,
  so a stop that throws once is retried by every later tick until it ends (the helper stop and the order of the rounds are independent: each is tried every tick, and one failing never suppresses the other), a daemon exit between the fail and the stop loses nothing, and no derivation from "what is
  still held" is needed. A task that fails while it holds an OPEN start, continue or lead intent has it SUPERSEDED by the stop in the same write (the next id), so the stop is never
  lost behind the intent it replaced; the old key's ferret is then named by nothing and the orphan sweep stops it. The reconciler stops the helper politely (only when Ferrets' lineage proves it is a helper and
  not the topic's lead; a lead, or a holder it cannot classify, is told once and never stopped) and orders the task's rounds stopped through Board's hook `board.work-dispatch`
  (Board declares it, Loops contributes the taker, which stops the active run it finds and is idempotent by `key`, and Loops ends the active rounds with the board's words). The
  order is made whatever holds the task: a lead-held failed make task has its rounds ordered stopped first and its lead told once the order is clear. **A ferret nobody launched is
  never stopped, except as the holder of a failed task or a unit carrier that was given up on and released** (the holder rule above is Ferrets' lineage: a helper the lead started by hand
  that holds an overdue task is stopped; the lead and a person's session never are). The plan is made again IN THE SAME TICK once, so an emergency
  does not wait a beat behind a failed task.
- **EMERGENCY PREEMPTION is NOT built here (follow-up E6p).** The plan the board APPLIES pauses nothing (`ScheduleInput.preemption: false`): an emergency waits for a free slot.
- **Kicks are debounced.** A board write, a ferret start and a ferret change each ask for a run; a burst is ONE run, two seconds after the first (`kick-gate.ts`).

### Where each of the old hardening items lives now (E6h → E6h-v2)

The first executor (`dispatch.ts`, `ActGate`, `starts`/`startGeneration`/`work.delivery`, the planner's `stopping`/`delivering`/`cannotStart` derivations) was replaced
by the reconciler above, which keeps every rule it fixed and has no gate: an effect is made from an intent that is already committed, so there is no snapshot to defer on.

| #   | What was found                                                                           | Where it is answered now                                                                                                                                                                                            |
| --- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | closed-round reviewers counted against the reservation                                   | Loops marks each unended role of a closed round `open: false` (`board.course`); the occupancy list counts every live role, deducting only open-round roles                                                          |
| 2   | ended helpers of make and watch tasks never reached holder recovery                      | the lead-wait applies only to a genuinely unassigned make or watch task; an ended helper reaches `holderAction`                                                                                                     |
| 3   | assignments that cannot start starve eligible work                                       | a refusal is a fact (a closed intent's outcome), read by the planner as a wait that takes no place                                                                                                                  |
| 4   | a transient stop failure drops the stop                                                  | the sweep commits a `stop` intent in the write that fails the task; every tick retries it, paced, until it ends                                                                                                     |
| 5   | switching the mode during a tick                                                         | the reconciler reads the switch afresh before every step and each taker; only undo and the orphan sweep run while it is off                                                                                         |
| 6   | who may lead the scheduler to start a ferret                                             | a start needs start authority (`start-authority.ts`: the newest move into `work` that is not the scheduler's own was made by the owner, a ferret, or a `fleet.configure` caller); otherwise it is refused as a fact |
| 7   | the hand-over to a unit's agent does not reach it, and is not retried                    | a `continue` intent sends under its key and reads the **Mailbox ledger** (the only delivery-attempt store); `unknown` waits; exhausted gives up and releases the carrier                                            |
| 8   | a continuation bypasses readiness and the owner's limits                                 | the plan admits a continuation through the same readiness and limit rules as a start, and the planner commits it only on a readable spend figure                                                                    |
| 9   | a continuation skips the chosen-end and replacement-cap rule                             | the planner applies `holderAction` to a unit's next step before it commits a `continue`                                                                                                                             |
| 10  | the scheduler's unit membership differs from W2's                                        | units come from W2's complete eligible snapshot (`workAt` with `requireWhole`); units and trains keep answering with quarantine notices                                                                             |
| 11  | agent continuity across a real completion; one agent holding two units                   | continuity uses W2's membership; a carrier is a live helper, not the lead, idle across every stage and role, reserved once per pass                                                                                 |
| 12  | a unit's members were tried in the wrong order, and a blocked one suppressed a ready one | units are ranked by their best member and the members are tried in W2's build order; a blocked member does not suppress a ready one                                                                                 |

**Declared gaps** (E6h-v2):

- A task that fails while dispatch is OFF gets no stop intent (nothing is the scheduler's then); a ferret it holds is left to its lead.
- A start whose reservation ended `start_failed` (its launch never ran) is refused (`start-refused`, a fact that stands until the task is moved or the config changes): nothing is assigned and no replacement is spent. Five transient launch failures park the task the same way.
- The hand-over retry policy (4 attempts, doubling from a minute) lives in the Board's hand-over adapter, which writes the Mailbox's ledger; the Mailbox is the only store of the attempts.
- A real Loops replay across the taker's two steps (the runner stops its roles, then the durable end) is not exercised by the model: its taker is a fake that stops the active run it finds.
- Switching dispatch from on to off undoes the open starts (`stop now`) and cancels continues and leads; open stops wait for it to come back on.
- The old "tell the lead" message of a hand-back is dropped: the task is parked with a note the lead reads on the board.
- An unreachable carrier (the Mailbox gave up) is released only when it is idle on every other step and role.
- The orphan sweep also stops a scheduler-launched helper whose assignee a person changed: nothing names it any more (by design).
- A task handed back after the crash cap that the lead moves back to `work` WITHOUT assigning a helper is parked again at once.
- The live roster read at the start is the one the plan counted, so a start the owner makes by hand between the plan and the dispatch can exceed a cap by that one ferret until the next plan sees it.

**Proof.** `tests/unit/work/intent.test.ts` is the table of `nextStep`; `tests/unit/work/intent-model.test.ts` is a fault-injection MODEL test of the invariant (random
ticks, commits, refusals, sender failures, switch flips, a crash at every call, a person reassigning a helper's task, the lead's session ending), asserting after every
tick that no effect ran without its committed intent, that at quiescence every live `work:` ferret is named and nothing is left open, that a start never takes a slot the project does not
have (the caps come from the config), that a ferret nobody launched is never stopped (switch on or off) except as the holder of a failed task or a released carrier, that a failed make
task's rounds are ordered stopped whatever held it, and that no start or send ran twice for one intent unless a fault hid the first answer. Its fakes stop asynchronously, stop the run a taker
finds, fail every store read and change the world (the switch, a cap, a person taking a task) between a read and the effect that stands on it, over two projects. Dispatch is proved against a real store with a fake roster; there
is no SIT because it needs a real harness.

### One agent per unit: the wave starter (Work wiring W1)

With dispatch on, every **ready unit** ([work units](#work-units-work-wiring-w2)) gets its agent each tick, up to the project and machine caps (E5': every ferret counts, round roles
included), and **a unit has ONE agent**: the pure rule is `daemon/lib/work/unit-steps.ts`.

- A **step** is a leaf Work task at `work` (or stalled on its way back to it) that no live ferret holds. A make or watch task nobody holds is no step (see the declared gap below).
- Of the ready steps of ONE unit only the **first in the unit's build order** runs; the others wait with the stalled code `unit` ("its unit's step &F2 is built first, by the unit's
  one agent") and take no place. While a live ferret holds a step of the unit at `work`, every ready step of it waits for that one.
- When the unit's agent has **finished its step and is still alive** (its steps are built or proving, it holds nothing at `work`), the SAME agent takes the next step: the planner commits a `continue` intent, the reconciler
  sends "the next step of your unit" straight to the agent under the intent's key (the Mailbox ledger records it) and, once it is delivered, hands the task over (one write, the `assigned` event) and focuses it, and **starts no ferret**. The plan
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

- **A claim is a file or a folder** the work will touch: `fy task new --file <path>` or `fy task file <id> <path>`.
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
shipped)`, or `merge AcmeHarbor/zinc#12 first`) when it does; 2 when it cannot tell — the daemon is down or predates the gate, a task on the machine is
  unreadable (it might link the PR), or the URL is not a PR. The merger treats 2 as "do not merge". A task inside the
  unit, or one linking the same PR, never holds it; nor does a unit that shipped or was dropped.
  **A ferret's governed `gh pr merge` reads this same gate** (Pulls' one merge-order reader, `readMergeHold`), and it **holds no merge back**: what should have merged first (`waits`: a stack, a dependency, a clash; and `repoWaits`) is one line beside the merge's own answer, "For you to know: on the board &F2 waits on &F1 (stack-after)." The answer is typed (`free` | `held` | `unknown`, `PullsApi.mergeOrder`): a gate that cannot be read is `unknown`, and the line says that it is not known. Whether ferrets may merge at all is the owner's setting, and it is checked as the last thing before the merge is sent ([secrets.md](secrets.md)). The line names at most ten waits in total. The owner's Merge bar reads the same waits and may go on anyway.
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

An agenda item names the task it is about: `links: {tasks: [F12]}` in its file ([agenda.md](agenda.md)). The task's view then derives `openAsks` (every open agenda that
carries it), and a task whose agenda carries its open [task ask](#tasks-show-progress-their-asks-ride-the-agenda) is never stale. The link is optional
in the agenda's schema, so an item that names none simply belongs to no task.

## Start a ferret on a task

The owner can start work on a task that has nobody working on it, from the task's page (`POST /v1/board/tasks/:taskId/start`).
The page reads `GET /v1/board/tasks/:taskId/start` first, which answers by the rule the start itself decides with: **held** ("Mara
has it", with the way to that chat), **free** ("Nobody is on it", with **Start a ferret** and the runtime it takes), **yes** (its
spec or design waits for the owner, whose yes comes first), **waits** (why a start would be refused) or **over**. It is read
for the one task that is open, never for a row of a list. On a machine with no default runtime, and under a refusal as **Choose
another**, the page opens New ferret with the task in it: the ferret started there gets the task. That start, and
`fy start --task` typed by the owner, go by the same rule: a task a live ferret has is refused before anything is launched
("Mara has &F12 …"), so is one whose plan waits for the owner's yes, and both are judged again when the task is assigned.
To give the task to another ferret, stop the one that has it first. A press on Start that got no answer may have started one,
so the page then offers only **Try again**, which is the same press.

An agenda item of a ferret that no longer runs says over its message box who has the task the item is about ("Mara has this task now.",
with the way to that chat), when that is another ferret: what is sent from the box starts the item's own ferret again, beside Mara.
It is read by the same route, only for an item about one task, and says nothing while that ferret runs or nobody else has the task.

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
- **A task nobody has begun is held by nobody.** While it stands at Triage, or at its spec with no word of a plan, and
  no live ferret is assigned to it (one that never launched, or ended before the plan, does not count), the start
  always starts one: a ferret that has it in focus only looked at it last (every write puts a task into the writer's
  focus, a triage and a note too). The focus itself stays. The new ferret's brief says who triaged the task, and its
  lead, when it is alive, is told once who has it now. So is the living lead of a task that waits in Ready and was handed to nobody.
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

## Built before the task is at work

The review gate locks `built`. A lead that writes the code by itself and then only says so never comes to that door, and its task stands
in Triage for good. So the end of a LEAD's turn is read first by this rule (`daemon/lib/work/built-first.ts`, `built-first-service.ts`).

- **When.** The turn changed files of the project, and the open `make` task the ferret works on and holds itself is either not at work
  yet with no plan written (`before`), or at work with its plan approved and **no round ever started** (`work`). A plan that was sent and
  waits for its yes is no case: the owner has it. A quick task needs no rounds and is none either.
- **What it reads: one message with numbered steps and the commands filled in.** `before`: keep what you wrote, do not build on, write
  the plan (`fy task stage … spec`, `fy task spec --template make`, `fy task spec … --file`), wait for the yes. `work`: the
  `fy round start` line with the folder, its own runtime as builder and the first other one that can launch now as reviewer (or one from `fy recommend`: quota is not known here). Where no review can run
  (`WhyNoRounds`, rounds switched off) the words say so instead; at work that is said once.
- **At most two messages for one task and one case, and never an item.** A lead that runs decides after that. When its ferret has stopped, the ferret above it hears "Nova built something that nobody reviewed." once, else it stands on the task for the owner
  to read ([The program raises nothing by itself](#the-program-raises-nothing-by-itself)). Nothing is taken back or deleted, and a press on an item of before this rule counts as ever.
- **The count is the task's history**: every message leaves a line there first, so it survives a restart, and a turn that began before
  the last line was judged already.
- **What counts as a changed file.** A file an edit tool or a patch of the turn named, inside the ferret's folder (never `/tmp`, never
  the plan's own file, never an edit that failed). For a shell command that writes (`cat > file`, `sed -i`), git is asked once what
  changed since the turn began, and a file counts when the command names it. GAP: a script that writes files it does not name on its
  command line is not seen.
- **The owner says: no plan** (`owner-go.ts`). His own "just do it, no plan" in the chat is his yes to begin. The ferret records it with
  his exact words in the reason of the move: `fy task stage <id> work --reason 'the owner said: "just do it, no plan"'`. The Board takes
  it only when the quote says so (no plan, without a plan, just do it) and stands in a message the OWNER wrote to this ferret since the task was made, or
  in the one it was made from. A ferret's message, a notice of Ferretry's and an answer Asks delivered (its title and questions are the ferret's words)
  never count. HIS WHOLE SENTENCE is judged, not the piece the ferret quoted: his own rule "nothing starts without a plan" holds the same words. A question,
  and any not, never, nothing, no, first, before, ask, need, approve, wait, write or plan beside the words, make it no leave. "No plan", "without a
  plan" and "skip the plan" count only when the sentence says nothing else ("ok, no plan for this one") or says "just do it" too, and "just do it" only
  when its own part of the sentence says nothing else ("the button is broken, just fix it", never "they just do it"). It is no leave either when another
  sentence of the message that asks for the plan. In doubt it is refused: that costs a plan he did not need. His sentence stands in the task's history, so he sees
  what was taken for his leave. GAP: "just fix it" about another thing, written to the same ferret after the task was made, counts for it too.
  It replaces the plan, not the look of somebody else: the move to built then says that nobody else looked. His answers on the agenda count too (`adapters/owner-answers.ts`),
  read from what Asks stored and never from a message about it: a text he typed, a form field he filled, and the LABEL of the option he pressed (its
  id is the ferret's word). The words have to stand there themselves, so a bare "Yes" is no "no plan"; an item that names another task or lies on
  another topic opens nothing here, nor does one on no topic that does not name this task, and a lead's answer for its helper is not his. A plan that still waited for his yes stops asking once the work
  begins. GAP: what he typed straight into the ferret's own terminal is in no ledger, so it is not found; and only the 200 newest items of the
  ferret and of the task are looked at.
- **His press is the yes** (`his-press.ts`). A ferret answers his question with one item that shows what it would build; he presses "Build it".
  When its plan is written, that press is his yes to it: no second item, the task goes to work, and its history says "the owner's yes to this
  plan: "Build it" on ^A2", with the text of the option as he pressed it. The press is read from what Asks stored, and counts only when ALL of this holds, else he is asked as ever:
  - The whole label says BUILD: "Build it", "Yes, build it". Not "Build it later", and not "Go ahead", which may answer "May I delete the old
    branch?". Typed instead of pressed, on an item with that option, "go ahead" counts too; a bare "Yes" never.
  - The item was raised by this ferret after the task was made, is not withdrawn, and names no other task. When it names none (or was rewritten
    since), no other `make` task of this ferret was going since it was raised, ended ones too, and it lies on the task's own topic, or on one no other task lies on.
  - It is the only such press, it was not used for another plan, and he wrote nothing AFTER it, on the item, on another item of this ferret, or in the chat. (A further line on an item only
    stops things here: which work it may open is read from the item itself, never from the chat's record.)
  - **Words beside the press are part of the order** (owner, 2026-12-26: "it should include the forms answer + the composer answer. the ferret will
    decide what to do"), not a condition that needs a second yes. They get the same look as the option, and a closer one: money, stored data, deleting,
    taking away, going live or sign-in in them, and he is asked as ever. They must stand whole in the plan (`missingFrom`), the one text every builder
    reads, whoever asked him: a plan without them is refused with a sentence that quotes them, also one that needs nobody's yes. The task's history says them too. Words ALONE are no yes,
    but for the few above, and a plan's own Approve still takes no words.
  - It showed him the work: at least one sentence in the text of that option, and two with the item's body while nobody rewrote it since. The
    line that says how to answer ("What I need from you") does not count. And no other question came on the item after it, waiting or not.
  - The triage says tiny or small, low risk with no tag, and nothing open that blocks; it is the plan's first version; and nothing but "it was
    his wish" makes the plan his to approve, judged as if it held no new decision (one would hide the softer reasons, such as his pinned suggestion).
  - Neither what he pressed nor the plan's Goal, Done when, Decisions or files speak of sign-in, money, stored data, going live or no way back,
    whatever risk the ferret wrote down, and no part of the plan speaks of money: a price may stand only under Approach (the words are one list, `never-small.ts`; it judges a PLAN here, never whether a task is tiny).
  - A new decision in the plan (marked `(new)`, or not marked at all) says it in words, and speaks of nothing kept, overwritten or paid for, no
    code of others and nothing sent out. Then **it is told, not asked**: the history and the item he pressed say "Decided on the way: Only - and \_
    are allowed.", and he can write "change it" there. Without a press a new decision asks him, as ever.

  The other order (the plan first, then an item of the ferret's own) asks once too: the yes stands on that item as soon as it names the task ([agenda.md](agenda.md), "An item holds the yes to what it shows"),
  and `fy task spec` answers just that. Only when the task's history says that the question could not be raised does the ferret ask itself: the Board does not try again by itself (GAP). A "Build it" pressed on such an item while the plan waits is not read as its yes, on purpose: the end of the plan was perhaps not on the screen. An item that shows the plan loses that question instead, and of any other `fy task spec` tells the ferret ([agenda.md](agenda.md), "One press for one plan").
  GAP: that an item was used for another plan is read from the newest line of that task's history, so a later line there hides it; the rules
  above cover the ordinary ways. GAP: what he writes on the topic after the press, and not on the item or in the chat, is not seen.
  GAP: no program can see whether the plan goes further than the item showed, or takes something away from it. The ferret is told to ask him on the item about what the
  wish did not ask for, and never to mark it `(new)`. GAP: the ferret
  puts the plan on the answered item itself (`fy task spec` answers with the commands): the Board has no way to rewrite an item in Asks.

- **Whoever opened the turn.** A turn that changed files counts after a message of Ferretry's too: the Board's own line about a new task
  (`it is triaged before a helper starts on it`) opens most of them. A turn OUR message opened counts without an edit, also when the harness
  wrapped it as a paste or was only handed a file to read. There is no loop: two messages at most, then one item.
- **Never** for a helper or a round role, a board that is off, a ferret with a skip.
  Whether a round was started comes from the round runner (`RoundRolesSource.started`); when nobody can say, nothing is said.

## The turn-end check

When a turn ends, the daemon reads it (`packages/daemon/src/lib/board/turn-check.ts`) — **only on a board that is
on** ([which](#a-projects-board-is-on-unless-you-turn-it-off)), and never of a ferret from before a board was on by default. If the turn did **mutating work** while the session had **no focus
task in an open lane**, the ferret gets one queued message:

```text
You changed code this turn without a task. Create one (fy task new …) or record why not: fy task skip "<why>"
```

- **Mutating work** is the turn's own tool calls: an edit tool (`Edit`, `MultiEdit`, `Write`, `NotebookEdit`,
  Codex's `apply_patch`), or a shell command running `git commit`, `git push`, `fy new` or `gh pr create`. A
  read-only turn — questions, research, a plan — never triggers it.
- **Never a helper's or a round role's turn**: it has a lead, and a message about it would reach that lead, about work it did not do.
- **An open lane** is any lane whose category is not `closed`, on a task that is not dropped. A focus task that is
  gone counts as none.
- **The work of a task that just ended is work of a task**: nothing is said when the focus task was set to done in this very turn, or when the turn
  only commits, pushes or opens the pull request of what a finished one made. A new edit after its end is work without a task.
- **At most once an hour per session.** The send id carries the hour, so a turn end seen twice is one message.
- **A turn the check started is never checked**, so answering it cannot loop.
- **When in doubt it says nothing**: a transcript, session or task it cannot read sends no message.
- Each nudge is journalled on the session as `board.unfiled-work`, with the work it saw.

The check is a queued nudge, not a refusal to end the turn (`board-design.md` §7, decision 2).

## `fy task skip "<why>"`

Records that this session's work needs no task — chit-chat, or the owner said not to track it — as
`config.boardSkip` (`{ reason, at }`) on the calling session, through `POST /v1/board/skip`. Only a ferret records
one, and only for itself; the owner has no session to record it on. While a skip stands the turn-end check stays
quiet. Taking a task (`fy task new`, `fy task focus`, a start) clears it, so a later ask is checked afresh.

## `fy ps`

The TASK column shows each session's focus task and its lane (`&F18 Plan/Design`). A running ferret with no task
shows `—` in amber.

## Joining tasks

Two tasks about one thing become one: `fy task merge F8 --into F2 --why "<reason>"` (`POST /v1/board/tasks/:taskId/merge`, `daemon/lib/board/merge/`). The words on every surface are "joined into".

- **The old task ends as a dropped one** ("joined into &F2: why") and stays whole under its number: its history, files, spec, design and comments. **Its number leads to the end of the way**, also when `&F2` was joined on into
  `&F5`: the page opens the task that goes on, with a line and a way to read the old one itself; `fy task show F8` does the same, `--itself` reads the old one. A note, a link, a clarification and a focus given to the
  old number go to the task that goes on. Any other act is refused and names it, a stage, a
  plan, a triage and a design by their own routes too, and so is a new part or a new wait that names the old number.
- **The other task shows one entry for each** (title, brief, the owner's words and where they were said, who joined it and why). These words are not a clarification of that task. Its open pull requests, commits and documents are there
  once; one that merged or closed before is only told, so it can never end the other task. A branch comes along where the other task has none; else the GitHub watch looks at it for the task that goes on. A pull request
  that merges later wakes the lead of that one task, and moves it as was said for that one before ([A merge wakes the lead](#a-merge-wakes-the-lead)); what was said for the merge of the old one stays there, and the answer says so.
- **The parts go under the other task, and what waited on the old one waits on the other.** A wait that would close a circle, or make a task wait on itself, goes away. A wait the owner let go is not carried over. What the old
  task itself waited on and the files it claimed stay behind. Everything left behind is named in the answer, always.
- **A yes is never carried over**: not to a plan, a design or a merge. An open question about the old plan is taken back, as with any drop. When the owner's word on the old task was not "go on by yourself", plans of the
  other task (and of its parts) come to the owner while the join stands.
- **Nobody is stopped.** A ferret that works on the old task hears one line at its next turn and may note, link and focus on the other one; its "done"
  is a note there and ends nothing. One that runs again later hears the line then, once.
- **Who may:** the owner any, from a device that only reads and chats too, as with a move or a drop (it starts no ferret by it); a lead its own tasks and those of ferrets below it, on one project (Unfiled is none), never a helper. A task the owner dropped or closed is the owner's. The task of a lead that ended for good may be joined by any lead
  of the project, once no ferret above it lives; an end is read from the record, and one that cannot be read is no end.
- **Undo** (`fy task merge --undo F8`, the button on the entry, "Bring back" on the old task) is there for 30 days. The old task stands where it stood, with its plan and its yes; a question that waited is asked again once. Only
  what is still as the join left it goes back; what somebody changed since stays, and so does everything that came to the other task after the join. Whoever
  stood on the old task stands on it again, unless it took another one since. After `F8` into `F2` and `F2` into `F5` the second is undone first. A join the owner made is the owner's to take back.
- **One write or none** (`adapters/store/task-write-together.ts`): every task, its history and links, the record and the request row are one mutation, each row guarded on its version. A press of the owner's in the same moment waits
  for it and is judged on what stands then.
- **The record** (`adapters/store/merge-records.ts`) is one row of `card_links` under a key that is no task's (`joined:F8`). It is no table of its own, because an older build refuses a file with a table it does not know. That build
  shows an ordinary dropped task. A record counts only while its task has the very drop it was made with, so a task that is brought back in any other way ends the join by that.
- Declared gap: an agenda item that was put off until a task is done does not follow a join.

## Commands

Every `fy task` verb takes `--session <id>` (act as that session instead of the ambient one) and `--json`.

| Verb                                              | Does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fy task new`                                     | make a task: `-k/--kind`, `-t/--title`, `--summary`, `--ask`, `--ask-source`, `--premise`, `--context` (each repeatable, one bullet each), `--term`, `--brief`, `--brief-file`, `--how-to-test`, `--how-to-test-file`, `--workflow`, `--depends-on`, `--parent`, `--assignee`, `--project`, `--lane`, `--file`, `--pr`, `--branch`, `--doc`, `--private` or `--public`; asks the daemon first and refuses a strong duplicate unless `--new` (or `--related <id>` notes that task instead), lists weaker related tasks, and refuses an umbrella task unless `--broad "<why>"` ([One task, one outcome](#one-task-one-outcome)) |
| `fy tidy`                                         | drop your own unwanted tasks and close your own work-tracking agenda items; a dry run unless `--yes`; `--reason`, `--ferret <id>` (owner), `--json` ([Tidy](#tidy-dropping-what-nobody-asked-for))                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `fy search <words>`                               | find tasks and agenda items by what they say; `--kind`, `--open`, `--all`, `--project`, `--limit`, `--json`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `fy task show <id>`                               | print one task                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `fy task show <id> --yaml`                        | the editable document `fy task patch` takes back                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `fy task show <id> --itself`                      | a task that was joined into another one: this one, not the one its number leads to                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `fy task patch <id> --file <f\|->`                | change the task as ONE YAML or JSON document: one atomic edit ([Patch](#patch-a-task-as-one-document))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `fy task focus <id>`                              | attribute this session's work to the task                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `fy task skip "<why>"`                            | record that this work needs no task                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `fy task block` / `unblock`                       | mark or clear a block; `--kind`, `--on`, `--freed-by`, `--nudge` (Work block kinds)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `fy task snooze <id> --until <iso>`               | put a task aside until a time: its lead is told when it has come                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `fy task depend` / `undepend`                     | add or remove a dependency; `--until <kind>`, `--freed-by`, `--override <why>` (owner)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `fy task on-merge <id> <stage>`                   | say before where the task goes once its pull requests are merged; `--from`, `--pr <url>`, `--off` ([A merge wakes the lead](#a-merge-wakes-the-lead))                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `fy notice ls` / `take` / `wait`                  | what waits for you; "I have it" (an hour); "I wait on purpose" with `--until 2h --why "…"`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `fy notice follow` / `unfollow`                   | hear of a pull request, also of one on no task; `--on merged,closed,checks,review,comment`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `fy board plan`                                   | what the scheduler would start or leave waiting now, and whether dispatch is on or off; reads only, `--json` ([The scheduler](#the-scheduler-who-would-run-who-waits-work-wiring-e5))                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `fy board units`                                  | which tasks one agent builds on one branch (a shared file or a wait joins them); reads only, `--json` ([Work units](work-units.md))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `fy board trains`                                 | which ready units merge together in each train, and why a unit waits; reads only, `--json` ([Work trains](work-trains.md))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `fy task merge-gate <pr-url>`                     | whether a PR may merge as far as the queue goes: exit 0 free, 1 a task it ships waits on another, 2 cannot tell ([Clashing claims](#clashing-claims-queue-the-later-task))                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `fy task bring-back [--reason]`                   | bring a dropped task back where it was (who dropped it, a lead of the task or the owner; one the owner dropped: the owner alone)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `fy task drop --reason`                           | drop a task                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `fy task merge <id>... --into <id> --why`         | join tasks about one thing into one; `--undo <id>` takes a join back for 30 days ([Joining tasks](#joining-tasks))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `fy task clarify <id> --source`                   | append verbatim words to the original ask                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `fy task link`                                    | attach one `--pr`, `--branch`, `--commit` or `--doc`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `fy task assign`, `note`, `order`, `file`, `edit` | assignee, a note, manual order, expected files or folders (a clash queues the task), edit the text fields; `edit --visibility public\|private` ([Public and private tasks](#public-and-private-tasks))                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `fy task refile <id> --project`                   | move a task to another project's board; `--lane`, `--reason`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `fy board`                                        | the board; `--project <name\|all>`, `--ferret`, `--mine`, `--private`, `--all`, `--kind`, `--pr`, `--activity`, `--state`, `--closed`, `--query`, `--json`, `--md`                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `fy topic tasks <topic>`                          | a topic's tasks: lanes, counts and the live to-do list ([Topics on the board](#topics-on-the-board-work-wiring-e7b))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `fy topic split <topic> <task>...`                | suggest a split: raises ONE agenda for the owner; `--title`, `--why`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `fy topic move <topic> <task>...`                 | move top tasks to `--to <topic>`: the owner, or the lead with the owner's yes (`--agenda`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `fy board decisions`                              | the owner's open decisions ranked by what they free; `--topic`, `--json`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `fy board history`                                | what happened to tasks across a project, newest first, one line each; `--project`, `--topic`, `--before`, `--limit`, `--json`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `fy board status`, `fy board on\|off`             | whether the project uses the board; switching it is the owner's ([which boards are on](#a-projects-board-is-on-unless-you-turn-it-off)); `--project`, `--json`                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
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
| `POST /v1/board/tasks/:taskId/merge`            | join tasks into this one: `{ from: [ids], why }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `POST /v1/board/tasks/:taskId/merge/undo`       | take the join of this task back: `{ why? }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `POST /v1/board/skip`                           | record `fy task skip`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `POST /v1/board/import`                         | run the import                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `GET /v1/board/projects`                        | list projects                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `GET /v1/board/projects/:projectId/needs`       | what waits on the owner in a project, as two parts the app adds up: `tasks` (the board's indexed counts of the project's to-test lanes, Work's Proving included; the one task's id; the first lane that holds one) and `asks` (the owner's open asks on the boards of the ferrets at work in the project, by the board's own rule, that no counted task stands for; the one ask), `asks: null` when the caller may not read the owner's asks (a ferret). Asks `fleet.use`; 404 for a project the registry does not know; 503 with a sentence when the count could not be made in full |
| `GET, PUT /v1/board/projects/:projectId/switch` | read whether the project uses the board; set it (the owner only)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `GET /v1/search`                                | find tasks and agenda items by any words ([work-search.md](work-search.md))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `POST /v1/search/related`                       | the related check before filing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `POST /v1/tidy/plan`                            | the calling ferret's tidy plan: what to drop, close and keep (read-only)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

A write that fails answers with one of these codes: `invalid`, `not-found`, `forbidden`, `reason-required`,
`blocked-by`, `cycle`, `version-conflict`.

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

- **Old board data does not read.** A board whose state was written before lane sets were retired (task rows with no `work` block, lane
  files under `<home>/board/lanes`, lane-proposal and `gate:` asks, the `answered` map of `state/board/answers.json`) is not mapped
  on read: wipe the board state of that machine.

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

## Work mode, per ferret

One switch for each ferret (`GET|PATCH /v1/ferrets/:ferretId/work-mode`, `fy task mode on|off --ferret <id>`, a row beside Agenda in the ferret's Options). Off, the ferret's own `fy task new` is refused with the way out and its turn-end check does not nudge it to make tasks; the tasks it holds stay, its pull request still moves its task, and a built-without-review task is still sent back. It holds from the ferret's next message, with no restart (the same note Agenda leaves). A helper follows its lead, up to the ferret with no parent. The switch is stored in `state/board/modes.json`, written only when somebody presses it; none pressed means on. Known gap: a ferret that restarts or compacts is not told again that Work is off; the refusal itself says so.
