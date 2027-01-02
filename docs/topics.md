# Topics and agendas

Asks holds two objects. A **topic** is the long-running record. An **agenda** is one ask or one update. The Work model is
[ferretry-work.pages.dev](https://ferretry-work.pages.dev/model/#objects).

Both are rows of the asks store (kind `topic` and `agenda`), so its number is an ask's: it is written `#T12` (`T12` in a command), kept as `A12`, which is also the `AskRef` a task keeps as `work.topic`.
Neither can be raised: `RaiseInputSchema` refuses the two kinds, and each has its own whole-document write.

## Only their own verbs move them

A topic has no turn and no action, and an agenda is replied to against its current round. So the verbs of the ask API
(`answer`, `close`, `snooze`, `patch`, `say`, the owner actions) are refused on a **topic**, and `answer`, `snooze`, `patch` and
the owner's `resolve` and `snooze` are refused on an **agenda**. What an agenda may still take there is the raiser's or the owner's
clear (`close`, a dismissal), `say` and `unsnooze`. The machine agenda (the v4 list the owner clears from) lists the old kinds of ask only.

A reply and a whole write of the same agenda run in ONE queue per agenda, the one an answer's `apply` already waits in. The reply
is checked against the round inside that queue, on the round the answer then applies to, so a rewrite and a reply can never both take
effect: whichever comes second is refused (a stale etag, or a frozen round), and the raiser's `apply` is never reached by a reply
the round does not take.

**A round takes ONE answer**, whatever the requests that try. The answer id the raiser receives is made from the agenda and the round
(`agendaAnswerId(agenda, round index)`), never from the request, so a raiser that applies an answer by its id applies at most one to a
round, across restarts and fresh request ids. A round is open, **answering**, then answered (or open again, when the raiser refused or
failed). The mark (`ask_objects.answering`, `answering: true` on a read) holds that answer's id, giver, time, request id and words; it is
written in the agenda's queue BEFORE the raiser's `apply` starts and cleared in the same transaction that records the answer.
**The durable mark is the only gate.** It is cleared ONLY by committing that attempt's outcome under the agenda's queue: applied, so the
round is answered with that reply; a definitive refusal by the raiser, so it is open again. No timeout, no in-memory slot and no later act
clears it or reopens the round, and a failed second apply never settles another attempt. An attempt this process is still landing is not
applied again by a queued act: that act is refused 409 and the landing commits first.

- While the round is answering, **every reply (any words, any request id), a `later`, a withdrawal and an owner dismissal are refused**
  (409, naming nothing), and so is a whole write of the agenda. Only the attempt that was written settles or clears the mark (its `attempt` uuid).
  A reply's receipt is keyed by the agenda AND the request id: one request id on two agendas is two requests.
- A round already answered refuses any other reply (409 `closed`, naming the recorded answer); the same reply is a no-op. A close of an
  answered agenda stays a no-op: nothing is withdrawn and the recorded answer is untouched.
- A reply that outlives its deadline (503 `source_timeout`) leaves the round answering: if the raiser lands it later, the reply is
  recorded on THAT round (under the request's own id, so its retry is the one answer); if it refuses or fails, the mark is released.
- **A restart settles it first.** Before ANY other act on the agenda (a reply, a close, a whole write), a round that is still answering
  with no raiser holding it in this process is settled with the raiser, by that same answer id (a raiser's `apply` is safe to repeat):
  applied, so the answer is recorded; refused or failed, so the round is open again; no answer within the deadline, so it stays answering
  (503, and then 409 for any other reply). A raiser that is not registered yet leaves it answering (409).

## Topic

**A topic is no agenda item** (owner, 25 Dec 2026: "topic is not an agenda … it doesn't ask for anything"). It is in no list of items and in no
number: not the chip above the composer, its list, the tab beside the chat, the number on the menu, a ferret's row, the first page, the stop message or
`in: 'me'`. The Agenda's lists leave it out where they are read (`ITEM_KINDS` in `plugins/agenda/app/lib/ask-find.ts`). A new `got-it` a ferret writes
with `need: not-needed` asks nothing, so it is refused in one sentence that names `fy topic new`; what stands already is left as it is.

- A title, a **premise**, a **context** and free-form **tabs** `{id, title, type, body}`. The tab's `type` is free text (status, summary,
  history, explainer…). The topic has no type and no action. All prose is Durian Markdown.
- **The goal** (`goal`): what the topic is for, one line of at most 200 characters, optional; it stands under the title. A read answers it BESIDE `topic` (`{id, etag, goal, topic}`), because an app
  of before parses `topic` strictly; a file and a write hold it inside, under the title. A whole write that leaves it out keeps the stored one (a file from before the field cannot erase it), an empty one (`goal: ""`)
  takes it away. It is stored in the topic's document under a key a build of before writes over, so a topic with a goal still opens there (`TopicProjection.premise`); such a build drops it only when it rewrites the topic.
- Written WHOLE: `PUT /v1/topics/:id` with `{etag, topic}`. There is no append route. The same document is a no-op; a stale etag is a 409.
- A topic's lead is the ferret that raised it.
- **Open agendas first.** A topic read lists every open agenda (newest first, up to 50), then the latest 20 closed ones; `moreClosed`
  says when the closed ones go on, and `GET /v1/agendas?topic=…&state=closed&before=<place>&limit=<n>` pages them (`fy topic items <id> --state closed --before <id>`).
  **The closed list is newest END first** (when each ended, ties by the id NUMBER, A23 before A4: the order the Log shows, from the same rule as the cursor), so `moreClosed` and a page's `next` are a
  PLACE in that order, `<instant>~A12` (when the last row shown ended, then its id), never an id: an agenda closed late (a low id closed last)
  is the newest event and is on the first page, and a cursor does not move when something closes after it was read. Every other list pages by id.
  The raiser of an agenda the owner **answered** may say how it came out with `close` (`approved`, `refused`, `changes-asked`, `not-now`): only
  `closeReason` is written; the state (`answered`), the answer and the time it ended stay, and the first outcome stands.
- **`updatedAt`** is when the topic last changed: the newest of its own write and the last change of any agenda the read lists (a rewrite, a new
  round, the moment it ended), so an empty topic has one and answering or rewriting an agenda moves it (`agenda.at` is the raise time and never moves).
- The open agendas past the first 50 are read with `GET /v1/agendas?topic=…&state=open&before=<lowest id read>&limit=50` (`next` says there is more).

## Agenda

- Names its **topic**; has a **premise**, **context** and **whereWeAre** (Durian Markdown), **links** (tasks `F12`, artifacts: spec, plan, result)
  and a thread of **rounds** `{action, after}`. The current action is the last round's, so it is stored once.
- **With the Topics plugin off an item is on no topic.** It is stored under its OWN id (`topic_id` = the item's id, never empty: an older build
  refuses a rewrite of an empty one), so every read still answers a `topic` and `topic === id` means "none". No topic is made: a file that says
  `newTopic` is taken without it, a Request and a one-off are the item alone. A topic that exists keeps its link when an item names it, and an
  item written on an archived one still opens it. Nothing moves when topics are switched; a request sent again after the switch finds what it made. A new item
  that names no topic while topics are on is taken too and stands on none.
- The **action** is always present: `got-it`, `later` (today's snooze), `choice` `{options[{id,label,detail}], recommended?, why?}` or `form` `{fields}`.
  A choice without options is refused.
- Written WHOLE (`PUT /v1/agendas/:id`). Earlier rounds are history and cannot change. While the last round waits it is rewritten in
  place; once it is answered the writer adds ONE round and the agenda waits for the owner again. A write carries no replies: the owner's
  reply is frozen into its round when the thread moves on.
- Answered by `POST /v1/agendas/:id/answer` with the etag read and a reply that fits the round's action. The answer itself is the asks
  service's own exactly-once path (the raiser's `apply`, the answers feed, delivery to the ferret). A `later` reply is the snooze.
- The same door takes **one more line** of the owner on a ferret's own item: `{more: "<words>"}`, no etag. It is no answer: it is kept with the item and goes to the ferret by the answer's own outbox, so it
  arrives after the answer. The owner only; never an app outside (the MCP server), a topic, a secure entry or an item no ferret raised.
- **Later with no time returns after 14 days** (`LATER_DEFAULT_DAYS`, the owner's ruling of 17 Dec). A `later` reply may omit `until`
  (`--later` with no time on the CLI): the daemon sets `until` = now + 14 days on its own clock, parks the agenda until then and says
  the time in the answer (`{answered: true, until}`). A `later` with a time keeps that time. A retry of the same request is the
  same request: its stored response, `until` included, is what a replay returns, even after the agenda was unsnoozed. The etag is part
  of the request's digest, and a `later` is checked against the version and the round inside the queue: to a closed round it is refused
  (409 `closed`), never reported as parked.
- A **form** reply is `values` by field id: a string, and for a pick-many field a LIST of the options picked, each one an option the
  field offered (a string, a duplicate, an empty list or a stranger is refused). The answer, its receipt (the answers feed),
  the raiser's `apply` input and the history keep a pick-many as the LIST (`["EU","US"]` and `["EU, US"]` are two answers); only a
  display (the words a ferret is told) joins them with `, `. The CLI sends the same list (`--values file.yaml`).
- **Archived does not hide the reply.** An answered agenda is archived by the base retention 7 days after the reply; it still reads its
  round with the reply stamped on it, and `closedAs` says `answered` (a real reply) or `dismissed` (a dismissal or a withdrawal, which
  carries no reply). An archived agenda takes no further round (`closed`): write a new agenda on the topic.

## A Request is an agenda with fields

An agenda that blocks work carries the **request fields** (`place`, `expiresAt`, `default`, `problemKey`, `login`, `cause`, `yes`, `match`, `unlocks`, `undo`) beside its
rounds: they are stored apart from the document (one row of its own table, `ask_requests`, appended after the released `ask_objects`), so a whole write of the agenda never
touches them and an agenda written before them reads with none. `POST /v1/agendas` takes them as `request`; `GET /v1/agendas/:id` reads them back as
`request` (with `pushUntil` = `expiresAt`, `waiting` and, once it expired, `expired`). The lifecycle, who may raise, one-per-problem and the push cap are
[agenda.md#requests](agenda.md#requests).

## Text is lossless

No stored text may hold U+0000 or a lone surrogate (an ill-formed string, which SQLite would store as the replacement character): the
contract refuses either with a sentence (400, naming the field) at the boundary that would store it, in every text of an ask, a topic and
an agenda (title, premise, context, tab title, type and body, options, the nested labels, details and recommendations of a form field,
who raised it, the reply). A body is read as BYTES (`hex(substr(CAST(body AS BLOB), …))` in chunks of at most 523,776 bytes, joined and
decoded once), never by a SQL text function, which stops at a NUL; so an item written before the rule reads back byte for byte on every
path, the CLI's document read (`AskDocumentReadSchema`, which has none of the write rules) included. A whole write of such an item is
refused with the same sentence until the NUL is taken out, and the stored bytes stay as they were.

## Size

What is stored must be readable again: the worker refuses an answer larger than 1 MiB for a point read and 256 KiB for a page. A topic
or an agenda may therefore weigh at most **768 KiB once stored** (`MAX_OBJECT_BYTES`: three quarters of the point cap, measured on
the JSON the store would read back, so quotes and control characters count at their escaped size) and a write over it is refused
before it is committed, with the number. A list of agendas reads summary columns and the type of the current action (a column of
its own, `ask_objects.action`) and never a document.

## A lead ferret tidies its own topics

The owner (29 Dec 2026): "allow them to close topics, delete topics, merge ...". A **lead** ferret may `fy topic close <id> --why`, `fy topic open <id>`
and `fy topic delete <id> --why` (`POST /v1/topics/:id/close|open|delete`) with no Request and no agenda item: the act stands as one line for the
owner (who, what, why, **Undo** for 30 days; `GET /v1/tidy`, drawn under "Closed" on the topics page).

- **Whose.** Its own topics and those of the ferrets below it (`AskLineage.isLeadOf`). A helper is told to ask its lead; another living lead's topic is
  refused with whom to write to; a topic nobody leads, and the project's **standing topic** (raise key `standing:…`), are the owner's. A ferret always says why.
- **A lead that is gone**: any lead of the same project may close, open and join its topics, after the nearest living ferret above it was asked first. Gone is
  one that has **ended for good** (its record comes from the archive) or was **stopped for 72 hours** by its record, counted from its last stop, one a person started
  too (an open topic keeps its ferret out of the archive, so the archive alone would never let go of it). Asleep, restarting, moving or unreadable is living.
  Deleting stays for a lead that ended for good. An open question of a ferret that is gone keeps its topic open: the owner answers it, or the topic is joined into another and
  the question goes along. A refusal never says to write to a stopped ferret. One function decides it for every act: `standing` (`daemon/lib/topics/other-questions.ts`).
- **Who hears of it.** The news that a topic was closed, opened again, joined, taken back or tidied while its ferret was stopped goes to ONE ferret, once, and
  it is held (it starts nobody): the ferret that made the topic when a person's own ferret runs it; else the first interactive ferret above it; else its nearest
  lead that is still there; else nobody, and the topic stands as it is (`whoHears`, `@ferretry/core-ferrets/contract/who-hears`, read through `hearerOf` in
  `daemon/lib/topics/hearer.ts` from the same `ferretFacts` every tidy-up rule reads, which now carry the ferret's mode). The ferret that did it is never told of its own
  act; a hearer that was stopped reads the one "While you were stopped" line. Nothing climbs to the next ferret after a quiet while.
- **What the owner did himself, only the owner takes back.** A ferret does not open what the owner closed or deleted, and does not delete what the owner closed.
- **Close** archives (the word every build reads) and writes the fact `closed` (`by: ferret`); a new item of any ferret opens it again as for any archived topic.
  **Delete** archives and writes `closed` shut like the owner's close (nothing wakes it: not an item, not a task that merely moves), out of every list at once;
  `topic open` or the Undo brings it back. Deleting never deletes an item, a task or an answer. A ferret may not delete a topic the program waits on (a plan, a
  design, a watch) nor one something was joined into while that can still be taken back.
- **Where the fact lives.** ONE key, `tidy` (kind, what, by, byName, why, at, until = at + 30 days, v, into, moved), in the NEWEST `ask_versions` row,
  beside `closed`: no table and no schema statement (a store whose schema a build does not know is refused whole). It counts only while the topic is archived and still
  at the version the act made, so any later write, an Undo included, ends it. The lines with Undo look only at the archived topics of the last 30 days that carry the key.
- **An older build** ignores the key: it shows an ordinary archived topic (a deleted one is listed there again), nothing lost, nothing opened, no crash. Going back
  to an older build loses nothing but the hiding. Bytes of a topic are never removed by this: the ordinary retention archives, it does not delete.

## Pruning

A topic is archived 7 days after its last agenda closes, only if no task or watch still runs on it. It rides the kernel's retention
runner as part of kind `ask` (`retention.yaml` `kinds.ask.archiveAfter`, 7 d by default: that is the age, so changing it moves the
topics' too).

- `archive` is **optimistic with one guarded check**. It asks Loops (`topic.activity:loops`: the tasks whose watch is still active) and
  Board (`topic.activity:board`) at that moment, **by the machine-wide ask id alone**: ask ids are unique on a machine and a task may
  name a topic under another ferret's key, so every topic is asked, whoever wrote it. Board counts the open tasks whose **effective**
  topic it is (the topic is stored on a top task and a child reads its top task's, so an open child of a closed top task still keeps the
  topic) AND the tasks of that tree that carry an active watch, **whatever lane the task is in**. An owner that cannot answer keeps
  the topic.
- The write decides **again inside its own transaction** against what the job SAW: it archives only a topic whose `version` is the one
  listed (a topic written since is left alone), with no open agenda, and whose last activity is not newer than the cutoff. The archive
  of an ordinary ask carries its listed `version` the same way, so an agenda whose thread went on and was answered again after the
  listing is not closed by an old candidate. **Every attempt, the first and each retry the runner makes without listing again, carries
  the listed version**; what the job never listed carries version 0, which nothing has, so a moved item needs a new eligible listing.
- **After** the archive the activity is read **once more**: a task, watch or agenda that attached between the first read and the write
  un-archives the topic at once; an answer that cannot be read (Board or Loops down) leaves it archived. Any attach after it wakes it too: a new agenda or a round (same transaction), and a task or watch
  through `AsksApiV2.touchTopic(topic)`. **One rule, not a list of transitions:** Board calls it for the topic a task was on BEFORE and
  the one it is on AFTER, for every task write that changes its stage, lane, parent, topic, dropped state or proof (a reopen, a move of
  a closed root with an open child, a closed task holding an active watch), and when a watch starts. A touch wakes a topic only when it
  is archived AND something runs on it (a task that just closed leaves it archived). A watch on a topic the owner CLOSED rests: no check, no wake, nothing deleted; it goes on when the topic is opened again. **One rule wakes a topic from what runs on it: only a
  `busy` answer.** An answer that cannot be read (Board or Loops restarting, upgrading or off) leaves the topic archived and marks it
  `verify_pending`; the next reconcile pass re-reads it and reopens it only if work is really there.
- **An interrupted archive is finished by a durable marker, never by an age.** The archive's own transaction writes `verify_pending` on the
  topic (`ask_objects`, an appended schema statement) and the second activity read clears it. Only rows still marked are looked at again
  (once at start, then every 15 minutes on the housekeeping lane under the Pacer, one indexed read when nothing is marked): work found
  reopens the topic with a note, none found clears the mark and the topic stays archived, and an answer that cannot be read leaves it
  archived AND marked and the pass carries on to the next marked row (asked again next time; it never reopens on unknown, and one topic that cannot be read starves none of the others). An idle topic is therefore never reopened by a
  restart, whatever `archiveAfter` is. Running it twice changes nothing.
- **An archived topic comes back when work arrives**: a new agenda on it, a round written after a reply, or the topic written again, in the
  same transaction (the topic's version moves, so a reader's etag is refused). It is then open again and its age restarts. So does a new round of ANOTHER ferret's item on a topic its lead had closed: an open question never stands on a shut topic, and the lead hears it in one quiet line. One the owner closed, or anybody deleted, stays shut: the round is refused, nothing is written, and the sentence says whose act it was and that something really new goes on a new topic.
  An archived topic is read and searched like any other. Nothing is deleted.

## Existing items

No row is rewritten. A topic operation on an existing item works under its existing id:

- `GET /v1/topics/:id` reads an old item as a topic (its words, its tabs under type `tab`); its own pending ask is the first of its
  agendas, then the agendas written on it. `GET /v1/agendas?topic=…` lists the same.
- `POST /v1/agendas` may name an old item as the topic of a new agenda (same writers as a topic: the owner, its raiser or its ferret).
- `PUT /v1/topics/:id` writes the topic WHOLE onto the old item through the item's own patch (its etag, its refusals): the premise and
  context are its words and the tab titles its tab names; its options, fields and recommendation stay as they are. A tab `id` and `type`
  are kept beside it: the id, title and type each tab was written with are recorded in the item's own `ask_objects` row (no topic, no
  action: only that projection) in the SAME transaction as the patch, and the next read gives the accepted document back; a write that
  changes only a tab's id or type is a change (a new etag). A tab the item holds under another name (a plain patch renamed it) reads as the
  old item gives it again: an id made from its name, the type `tab`.
- `GET /v1/agendas/:id` reads an old ask as an agenda that is its own topic, with the action its kind implies (a choice without a
  recommendation reads with its first option recommended, and says so). It is answered on its OLD path only: `POST /v1/agendas/:id/answer`
  is for agendas of the new kind and answers 404 for an old ask.
- Only the owner reads old items through these routes (an old ask carries what a ferret's board may show, and these routes have no board).
- An old item is not pruned by the topics' job; the asks' own retention archives it as before. The old per-ferret board (`fy agenda …`)
  holds neither object.

## One-off requests

A code to type, a sign-in to approve, a login that ended: each is **said once**, by the request itself. No producer makes a topic or an agenda
beside it (the owner, 25 Dec 2026: "make sure requests and agendas are two different things"), and a Request raised with
`AsksApiV2.raiseRequest` that names no topic is on none.

**What an older build made.** Beside each request it made a small agenda (raise key `oneoff:<key>`, `oneOffKey`) and a topic
(`oneoft:<key>`, `oneOffTopicKey`); a held setting and a sign-in ahead of time got a topic with no key.

- `closeTwin(asks, key)` closes that agenda **only while the request itself is open and can be read**, and never writes the request. When the
  agenda is the only one left to say it, or something cannot be read, it stays.
- Vault runs it for each pending request at start, Logins at each pass over an ended login. Accounts needs none: no approval outlives a
  restart, and its sweep closes both. A second start writes nothing.
- The topics are in no list of topics, and the ordinary prune archives them seven days after their last agenda ended.
- **Going back to an older build:** a request whose agenda was closed stays open, but with the Agenda off that build does not show an approval or an
  ended login on its "Waiting on you" page, because there only the agenda said it. It is there again with the newer build. It makes no new agenda for
  a request that already had one.

**Finding and ending a request.** The `key` is the producer's durable key for its thing. `openRequests(asks, prefix, kinds)` lists the requests still
open, whether the request or only its old agenda is left, and `closeRequest(asks, key, close, requestId)` ends both by their keys, each only when
open. A restart reconciles by KEY and never decides from a list: Vault makes what is open match its request records (at the raise, at every end and
at start). Every producer runs the raise, the end and the sweep of a request key in ONE queue per key (`RequestLine`): a sweep asks the producer
whether the key is live when its turn comes and closes it only if it is not, and a raise of a key while a sweep of it is queued cancels that sweep.

Every producer of a one-off request, its key and how it ends:

| Producer                        | Key                                    | Closed by                                                                                  | After a restart                                                                                                                                                    |
| ------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Vault input request             | `vault.input:<request>:<n>`            | every way the request ends (the journal's final write reconciles it, a dismissal included) | the inputs restore, after its replay, makes what is open match the request records: it closes every one no pending request waits on and raises again a missing one |
| Accounts phone approval         | `accounts.phone-approval:<id>`         | `PhoneApprovalAsksAdapter.close` (answered, expired, withdrawn)                            | `accounts.phone-approvals-restore` closes every one no approval holds (none outlives a restart)                                                                    |
| Accounts device code            | `accounts.device-code:<id>`            | `DeviceCodeAsksAdapter.close` (used, expired, refused, its ferret ended)                   | `accounts.device-codes-restore` closes every one still open (none outlives a restart)                                                                              |
| Accounts sign-in plan           | `accounts.task-plan:<id>`              | `TaskPlanAsksAdapter.close` (answered, revoked, expired, session ended)                    | `accounts.task-plans-restore` closes every one no plan holds (plans live in memory)                                                                                |
| Logins "needs signing in again" | `logins.login-ended:<login>:<sign-in>` | the notice pass, when that sign-in is no longer the login's ended one                      | every pass sweeps the open requests by `logins.login-ended:`; a login not read keeps its request                                                                   |

Plain asks, not one-off requests: Accounts rule suggestions, recipe proposals, identity re-link questions and the 2FA seed
stage (standing proposals and decisions of the owner's, each with its own lifecycle), Logins reminders, the Warden's escalations and the
Board's gates.

## The topic page (E16)

`/d/<machine>/topic/<ask id>?tab=` (the Topics plugin's `topic` screen, `packages/plugins/topics/app`) reads `GET /v1/topics/:id` and draws a header (the topic's title, how long since its newest agenda moved, and Board's health line), one row of tabs, and the open one's page.

**The row** (`PageTabs`, the app's; an agenda item draws the same one): Now, then the topic's own pages by their names, then what else the topic holds. Only a tab that HOLDS something is there: Tasks and Watches when the topic has tasks and watches (Board's health line says so, and says yes when they cannot be read), Decisions while an item is open, the Log once an item ended or there is a task. An empty tab that a link opened stays until another is opened. With only Now there is no row. The row is always ONE line: what does not fit is behind More, and the open tab is always in the line. The tabs that others draw:

| Tab       | What it shows                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Who draws it                                                                  |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Now       | the premise, the context and each topic tab, in Durian Markdown                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Topics                                                                        |
| Tasks     | the topic's tree in the nine Work lanes: a child one step in under its parent and naming it, each task with its stage, kind, who holds it and what it waits on                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Board, slot `agenda.topic-tasks` (E7b's `GET /v1/board/topics/:ask`)          |
| Decisions | the open agendas in the board's order (what each answer frees, most first; `GET /v1/board/work/decisions?topic=`), then by urgency and wait; a got-it, a choice option or Later answers in place with the etag just read (`POST /v1/agendas/:id/answer`); the agenda that IS a task's spec approval also shows "Spec version N" and an Approve in place (Board's panel in slot `agenda.decision-action`)                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Agenda in slot `topics.decisions`, and Board in slot `agenda.decision-action` |
| Watches   | the watch tasks of the topic with state, window, what it looks at, quiet count, last check and Stop                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Loops, slot `agenda.topic-watches`                                            |
| Log       | what happened, newest first, in one list: the agendas that ended and what the topic's tasks did (task history: moves, approvals, PR links; Board's one history read `GET /v1/board/history?topic=`); an ended agenda reads how it ended (`approved`, `refused`, `changes asked`, `not now`, `withdrawn`, `replaced`, `expired`, `dismissed`, or `answered`) from the close reason its summary carries (`closeReason`), never a bare "dismissed" for an approved spec nor a bare "answered" for a Change or a Not now on a spec; Earlier pages both, and every time the topic is read again after Earlier was pressed (the first page may not move at all while an agenda below it gets an outcome or is brought back) the WHOLE loaded interval is read again from Asks, so no row is lost, shown twice or out of order; then the recent checks of the topic's watches | Agenda in slot `topics.log`, and Loops in slot `agenda.topic-checks`          |

**One rule for the tabs of others.** Each tab names the plugins that draw it (`topic-tab-places.tsx`): Tasks the Board, Decisions Agenda, Watches the plugin `loops` ("Watches" on screen, on by itself; loops are the plugin `rounds`), the Log Agenda or `loops`. Where the machine says all of them are switched off there is no such tab, and an old link to it opens Now. With all three off a topic is Now and its own pages.

**Beside the chat.** A topic belongs to a ferret, so it is read where that ferret's chat is: the panel `topic` in `ferret.side`
(`app/features/ferret-topics.tsx`), a tab of the side panel on a wide screen and of the row on top on a phone. It shows the topics the
ferret leads or raised: one open topic at once, by the same `TopicPage` (with no Back, and in its narrow form by the room the panel has);
more than one as a list first, the archived ones under it; a row is the topic's mark, its title and one quiet line (`#T12 · started 3 d ago`).
"← Topics" always leads to that list, so it can be found with one topic too.
The topic on show stays on show when the ferret starts another or ends this one.
A topic NAMED in the chat (`#T12`) and pressed there opens in this tab, whoever leads it, and opens the side panel with it (`showTopicHere`, a `show-topic` request: a
browser page a ferret opens is a `show-page`, and each panel answers only its own); where the
chat is not on screen (the Inbox and its search, an item laid over the chat) the press goes to the chat of the topic's OWN ferret with that topic open
beside it (`topicAddress`: `…/ferrets/<id>/chat?topic=A12`, acted on once for each visit), and Back leads to where the reader was. The page of its own (`/topic/A12`)
stays for old links, for a topic no ferret leads, and where Topics is switched off, which it says. Inside an item each topic page has the topic's mark on its tab
and "Open topic" at its end, which goes the same way. The shell puts the tab there itself, right after Chat, on every ferret
while Topics runs (`STANDING_PANEL`): a panel that is not on show asks the machine nothing, so nothing is read, and nobody is told whether
there is a topic, until the tab is pressed. It carries no number. Hidden again, it keeps its place and reads what moved when it is next shown
(`quiet-client.ts`). Closed, it stays closed for that visit; `+` opens it again.

**The list.** `/d/<machine>/topics` (screen `topics`) lists the open topics, newest started first; a row opens the topic. The Agenda has a Topics tab of its own, so the list has a place in the nav and in the command bar only on a machine where the Agenda is off (`nav.insteadOf`: it stands where a layout names the Agenda), and Back on a topic goes to whichever of the two is there.

The topic page owns NO topic route: the tree, to-do list and counts are E7b's `GET /v1/board/topics/:ask` and the ranked decisions are E7b's `GET /v1/board/work/decisions`. Board's two panels (Tasks, health) and Loops' two (Watches, checks) each draw ONE shared read per topic: the Board panels re-read once, a moment after the last board event of a burst; Loops' panels re-read every 30 seconds and on focus. Health (slot `agenda.topic-health`, Board) is a plain reading of the tree: **Off track** when a task failed, **At risk** when an open task is blocked, stalled or waits on the owner, else **On track**, with how many tasks are open; a topic with no task has none. `?tab=` follows Back and Forward on the same mount. The header says how long ago the topic moved from the topic read's own `updatedAt` (an empty topic too). **Decisions reads every open agenda**: when the topic read lists 50 it pages on (`state=open&before=`, at most 40 pages) so snoozed agendas never hide one that waits; the count and the empty line follow that whole, and only a page that could not be read (or the page cap) shows "more are open" and a `+`. Each decision draws the controls of the agenda's CURRENT round: it reads the agenda again whenever the topic moves, a press sends the etag of the read that drew the button, "Sent." belongs to the round it was sent for, and an OLD ask (read as the topic's own agenda, id = the topic id; `POST /v1/agendas/:id/answer` answers 404 for it) shows "Open it" to its own page and no buttons. The ranking is read again on `board.changed`, on focus and when the topic moves (one read for a burst). The Log's loaded pages belong to the topic and machine (another topic drops them) and Earlier follows the topic read's `moreClosed` until paging begins. Board's panels also re-read on every `board.changed` (not only for a task a view watches), on focus and every 30 seconds; a task link opens the page through the shell router. A tree draws a child right after its parent inside a lane. A client with no event stream is read again on focus and every 30 seconds. The agenda rows link here (`/topic/:id`) with E21; until then the Agenda list and ask page still open `agenda/:ferret/:ask`. A machine without Board has no Tasks or Watches tab; an old link to one shows it with one line saying so.

Gaps: a form agenda is answered with the CLI (`--values`), not on the page; a failed task keeps a topic Off track until it is dropped or superseded.

**The Log's order.** The ended agendas and the task history are merged by time (an ended agenda by the time its summary carries, a task event by the event's own time; `mergeLog`, the Places Log's rule): a source with more behind its page holds back what it could outrank, so a page never shows a row out of order. A history page that cannot be read keeps its continuation and the ordering, says so, and Earlier tries it again; a machine without a board, or one that refuses the first read, simply has no task history.

**The way to a plan that waits.** Agenda offers the slot `agenda.decision-action` on each Decisions row (props: the agenda id, the topic, the agenda's linked tasks, a stamp, `claim`, `onDone` and `outcome`). Board's panel there draws "Spec version N of &F12" and **Read the plan** ONLY on the agenda that is the owner's yes to a spec: `GET /v1/board/tasks/:id/spec` names that agenda (`agenda`, the open one raised for the version the task holds), and the panel draws when it is this row's, the state is `waiting-owner` and `canApprove`. The press opens the task, where the whole plan stands and Approve with it: no yes is given on a row that shows none of the text. The row itself never offers the yes to a plan or a design (`planAskOf`), with or without a panel or its answer: until the panel claims `approve` it shows its own way, to the item; every other agenda (a plain Yes/No about the same task, an option that happens to be called `approve`, an agenda of a replaced version) keeps its own actions. A panel that answers in place tells Agenda `onDone` and hands a refusal to the Decisions tab (`outcome`), which keeps it when the row is gone. With Board not installed the slot has no panel. Passkey step-up is the route's, with no second gate.

## What changed

Every whole write stores the words it wrote as one version row, in the same transaction as the write. So **the previous stored version
is already kept**: the second-newest row of `ask_versions` (no second copy, no extra table, no format step). The rule is the plainest one:
the CURRENT document against the PREVIOUS STORED version of the same object. There is no per-device "last read", no read receipt and no
state a device keeps.

- A read of a topic or an agenda carries `previous: {etag, at}` (no body) once the object has been written twice. `GET /v1/topics/:id/previous`
  and `GET /v1/agendas/:id/previous` return that version's body with its `etag`, `at` and `of`: the etag of the version it precedes, so a
  reader that holds a newer document knows the pair moved. Both are governed exactly like the read.
- An archive or an un-archive moves `asks.version` without writing a version row, so the previous version is always the row before the
  NEWEST row, whatever the version numbers say. A rewrite that changes nothing is a no-op (no version, no row) and keeps the older previous
  version. An object written once, and an old item read as a topic or agenda, has none (404).
- Which parts differ is one pure rule, `topicChanges` / `agendaChanges` in `contract/v2/changes.ts` (a part is a title, premise, context, one
  tab, where we are, one round or the links; blocks are cut at blank lines, fences kept whole). Fields and ordered lists are
  compared before they are drawn: a link's title and ref, and a tab's type, read before and after, and a tab that changed place
  says "moved from N to M". The CLI prints it as text
  (`fy topic show <id> --changes`, `fy topic agenda show <id> --changes`); the app draws the same parts as rendered prose, old beside new.
- Bounded by what is already bounded: a version row is the object's own body (at most 768 KiB once stored) and the store keeps the last 20.

## The item page

An agenda may be written as an **item** (`POST|PUT /v1/agendas {item}`, `PUT /v1/agendas/:id/ticks`): the daemon projects it to the plain agenda
and stores a `page` key beside it. The shape, the ticks rules and the going-back proof are in [agenda.md](agenda.md#the-item-page-one-door).

## Routes and verbs

`POST /v1/topics` and `PUT /v1/topics/:id` (with the answer doors of the agenda) are refused to a `fy pair --limited` device: a topic's `own` can let later plans run without a yes, so a device that only reads and chats may not write one ([grants.md](grants.md)).

`POST|GET /v1/topics`, `GET|PUT /v1/topics/:id`, `GET /v1/topics/:id/previous`, `POST|GET /v1/agendas`, `GET|PUT /v1/agendas/:id`, `PUT /v1/agendas/:id/ticks`, `GET /v1/agendas/:id/previous`, `POST /v1/agendas/:id/answer`; Requests: `GET /v1/requests`, `POST /v1/agendas/:id/promote`, `POST /v1/requests/:id/end`.
`fy topic new|show|put|ls|items` and `fy topic agenda new|show|put|answer` (a file, YAML or JSON; `show --yaml` prints the file `put` takes back). The topic verbs (`new|show|put|ls|items|autonomy|pin|unpin`) are the Topics plugin's own (its CLI half, `plugins/topics/cli`): while it is off no help lists them and a typed one says it is off; `fy topic items <id> [--state closed]` lists the items on a topic. The agenda verbs belong to the Agenda plugin (with it off they say so and raise nothing) and go by a second name, `fy agenda doc new|show|put|answer` (the same verbs and routes, their home when `fy topic` is gone; the list by topic is `fy topic items`, Topics'); the sentences a refusal prints name `agenda doc`.
Who owns what: the Topics plugin owns the topic verbs (`plugins/topics/cli`), the screens, the instructions and the switch. The five `/v1/topics…` routes are declared and mounted by Topics, but their handlers stay in core asks (`daemon/lib/routes/topic-routes.ts`) on purpose: they are the doors of the topic store, which stays there with the items it checks and reopens, and a core test that imported the plugin's routes would tie the two together again. With Topics off those five routes answer "off".
Inside a ferret (`FY_SESSION_ID` set) `fy topic ls` prints `Yours:` — each of its own open topics with the items open on it, `id  [action]  title` — then the newest 20 topics that are not its own as `id  title` and `N more that are not yours`; with none of its own it says so and how to make one (`fy topic new --file t.yaml`). At the owner's terminal it prints every open topic, one `id  title` a line. The CLI reads every page of the list and the open items with the routes above; no route, schema or stored shape changed.
A ferret is told how to make and rewrite a topic by the Topics plugin (`packages/plugins/topics/instructions/topics.md`, and `agenda-topics.md` for an item's topic, only while the Agenda runs) and, after a compaction, to read its topics again (`daemon/launch-parts.ts` there). With Topics off it is told neither.
The start text also tells a ferret that the owner reads only the agenda (every answer and question is an item, and an answer stands in the chat too when it was asked there), to split a message into its wishes, and to write a topic's `premise` and `context` as one-line headers: a ferret whose header is over 160 characters is told so under its write ([agenda.md](agenda.md#headers-are-one-short-line)).
`fy request ls` lists the open Requests, soonest expiry first; `fy request end <id> --reason reset|signed-in-elsewhere|resolved|cleared` ends one whose cause ended (the route's rules decide who may).

## Joining topics

Items are joined the same way: [agenda.md](agenda.md#joining-items).

`fy topic merge T9 [T7 …] --into T4 --why "…"` joins topics into one (`POST /v1/topics/:id/merge`, `:id` is the topic they go into); `fy topic merge --undo T9`
takes a join back (`POST /v1/topics/:id/unmerge`). The owner may join any topics. A lead ferret may join the topics it leads and those of ferrets
below it, always says why, and leaves a line in the Agenda's list of what was closed, with Undo. A helper, another lead, a topic nobody leads, a
project's standing topic and a topic the owner closed himself are refused with one sentence that says whom to write to. Two leads' topics are
joined by a ferret above both only when both projects are known and the same; the owner may join across projects.

- **Everything moves whole.** The items of the joined topic change the topic they stand on and nothing else of them is written: their answers, the
  owner's words, links, open Requests and questions of the program stay as they were. Its premise, context and tabs become tabs of the other,
  named with where they come from (`#T9 · …`), copied by value. When they would not fit in one topic (24 tabs, 400,000 characters, the size
  a read can carry) one tab says where they are and no word is cut: the joined topic stays archived and whole under its number.
- **One fact, one commit.** The join, the move and the fact are one transaction. The fact is the kind `joined` of the `tidy` key in the newest
  words row of the joined topic (no table, no column, no schema statement: an older build opens the file and sees an ordinary archived topic).
  It counts only while the topic is archived and still at the version the join made. The target's newest row names the topics joined into it
  (`joinedFrom`, carried to every later version), so a list of the target finds them with one read.
- **The old number leads to the END of the chain.** Reading it says `joinedInto`; an item written on it lands on the end; the Board lists, ranks
  and reads the word of a task's topic through the one function that follows the join (`topicEnd`, `topicsJoinedAll`). Work that runs on a joined
  topic touches the end, never wakes it. Opening, deleting or writing a joined topic is refused to a ferret with where it went; the owner's open IS
  the Undo; a file of an item that still names the old number is written. Ordinary retention only archives: a joined or closed topic is never cleaned
  away, so the old number keeps leading for as long as the fact stands.
- **The word is never widened.** The joined topic goes on by itself only if every topic in it did, by the owner's answer; otherwise it asks. An Undo
  works the word out anew: what the target had before, narrowed by every topic still joined into it. A word the owner gave since the join stays,
  even when it is the same word again. An open question about how a joined topic runs, asked by an older build, ends with the join (one line).
- **Undo, for 30 days.** Items that are still on the target go back; tabs the join added come off unless they were edited since (an edited one
  stays and says so); the topic is open or closed as it was; what came in after the join stays. The owner's own join is the owner's alone to take back.
  Undo goes backwards: a target that was itself joined into another says `undo #T4 into #T2 first`, and a target something was joined into cannot be deleted
  while that can be undone.

## Declared gaps

- The topic page (E16) and the Agenda places with the topic list (E21) are built; search is [work-search.md](work-search.md) (E22, E22b); there is no writing prompt (E19).
- A login deleted from config keeps its open "needs signing in again" request (a login not read keeps its request), so that
  topic is not pruned.
- A walk of `GET /v1/agendas` goes on with the filter it began with: the CLI prints `--before <id>` alone for an unfiltered walk and
  `--state <state> --before <id>` for a filtered one. An old item's own ask is a row of the list only under the state it is in.
- A topic rewritten while an old agenda of it is closed does not restart the topic's retention age (it is keyed to the last agenda close).
- A topic has no lead when the owner wrote it: no ferret can post an agenda on it until a lead is assigned (the Work model's lead is not set by E7a).
- A topic or agenda read is ONE worker transaction: the row, the document and (a topic) the pages of its agendas, so a read is never a row
  of one version with the document of another and an agenda is listed once, in one state.
- A raiser whose `apply` never settles leaves its round answering: every owner act on that round, a close and a dismissal included, is then
  refused 409, and the round is settled with the raiser again after a restart. There is no "forget the pending answer" act yet (E16).
- The CLI sends one request id per call and does not reconcile an unanswered write.
- A topic read lists at most 50 open agendas (the per-ferret cap is 200 open asks).
- Topic and agenda reads have no per-reader check beyond the route's own (any operator caller reads any new topic or agenda).

## Topics mode, per ferret

One switch for each ferret (`GET|PATCH /v1/ferrets/:ferretId/topics-mode`, `fy topic mode on|off --ferret <id>`, a row beside Agenda and Work). Off, the ferret's own `fy topic new` is refused, `newTopic` inside an item is left out quietly (the item stands on none), and **a stored `own` counts as `ask`**: it cannot merge, and a plan it sends is asked to the owner. A switch that cannot be read shuts the right too; for making a topic it counts as on. **Turning it on is the owner's alone**: a ferret may turn its own off, never on, a lead not for its helper. Off is stored (`state/topics/modes.json`) and recorded in the security log; a removed ferret takes its row with it, an archived one keeps it.
