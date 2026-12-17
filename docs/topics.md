# Topics and agendas

Asks holds two objects. A **topic** is the long-running record. An **agenda** is one ask or one update. The Work model is
[ferretry-work.pages.dev](https://ferretry-work.pages.dev/model/#objects).

Both are rows of the asks store (kind `topic` and `agenda`), so `^A12` and the `AskRef` a task keeps as `work.topic` still hold.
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

- While the round is answering, **a different reply, a `later`, a withdrawal and an owner dismissal are refused** (409, naming the pending
  answer), and so is a whole write of the agenda. The SAME reply under a fresh request id is that answer's own retry: it is applied under
  the pending answer's id, giver and words, and is one application.
- A round already answered refuses any other reply (409 `closed`, naming the recorded answer); the same reply is a no-op. A close of an
  answered agenda stays a no-op: nothing is withdrawn and the recorded answer is untouched.
- A reply that outlives its deadline (503 `source_timeout`) leaves the round answering: if the raiser lands it later, the reply is
  recorded on THAT round (under the request's own id, so its retry is the one answer); if it refuses or fails, the mark is released.
- **A restart settles it first.** Before ANY other act on the agenda (a reply, a close, a whole write), a round that is still answering
  with no raiser holding it in this process is settled with the raiser, by that same answer id (a raiser's `apply` is safe to repeat):
  applied, so the answer is recorded; refused or failed, so the round is open again; no answer within the deadline, so it stays answering
  (503, and then 409 for any other reply). A raiser that is not registered yet leaves it answering (409).

## Topic

- A title, a **premise**, a **context** and free-form **tabs** `{id, title, type, body}`. The tab's `type` is free text (status, summary,
  history, explainer…). The topic has no type and no action. All prose is Durian Markdown.
- Written WHOLE: `PUT /v1/topics/:id` with `{etag, topic}`. There is no append route. The same document is a no-op; a stale etag is a 409.
- A topic's lead is the ferret that raised it.
- **Open agendas first.** A topic read lists every open agenda (newest first, up to 50), then the latest 20 closed ones; `moreClosed`
  says when the closed ones go on, and `GET /v1/agendas?topic=…&state=closed&before=<id>&limit=<n>` pages them (`fy topic agenda ls`).

## Agenda

- Names its **topic**; has a **premise**, **context** and **whereWeAre** (Durian Markdown), **links** (tasks `F12`, artifacts: spec, plan, result)
  and a thread of **rounds** `{action, after}`. The current action is the last round's, so it is stored once.
- The **action** is always present: `got-it`, `later` (today's snooze), `choice` `{options[{id,label,detail}], recommended, why}` or `form` `{fields}`.
  A choice without options and a recommendation is refused.
- Written WHOLE (`PUT /v1/agendas/:id`). Earlier rounds are history and cannot change. While the last round waits it is rewritten in
  place; once it is answered the writer adds ONE round and the agenda waits for the owner again. A write carries no replies: the owner's
  reply is frozen into its round when the thread moves on.
- Answered by `POST /v1/agendas/:id/answer` with the etag read and a reply that fits the round's action. The answer itself is the asks
  service's own exactly-once path (the raiser's `apply`, the answers feed, delivery to the ferret). A `later` reply is the snooze.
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

## Size

What is stored must be readable again: the worker refuses an answer larger than 1 MiB for a point read and 256 KiB for a page. A topic
or an agenda may therefore weigh at most **768 KiB once stored** (`MAX_OBJECT_BYTES`: three quarters of the point cap, measured on
the JSON the store would read back, so quotes and control characters count at their escaped size) and a write over it is refused
before it is committed, with the number. A list of agendas reads summary columns and the type of the current action (a column of
its own, `ask_objects.action`) and never a document.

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
  un-archives the topic at once. Any attach after it wakes it too: a new agenda or a round (same transaction), and a task or watch
  through `AsksApiV2.touchTopic(topic)`. **One rule, not a list of transitions:** Board calls it for the topic a task was on BEFORE and
  the one it is on AFTER, for every task write that changes its stage, lane, parent, topic, dropped state or proof (a reopen, a move of
  a closed root with an open child, a closed task holding an active watch), and when a watch starts. A touch wakes a topic only when it
  is archived AND something runs on it (a task that just closed leaves it archived).
- **An archived topic comes back when work arrives**: a new agenda on it, a round written after a reply, or the topic written again, in the
  same transaction (the topic's version moves, so a reader's etag is refused). It is then open again and its age restarts.
  An archived topic is read and searched like any other. Nothing is deleted.

## Existing items

No row is rewritten. A topic operation on an existing item works under its existing id:

- `GET /v1/topics/:id` reads an old item as a topic (its words, its tabs under type `tab`); its own pending ask is the first of its
  agendas, then the agendas written on it. `GET /v1/agendas?topic=…` lists the same.
- `POST /v1/agendas` may name an old item as the topic of a new agenda (same writers as a topic: the owner, its raiser or its ferret).
- `PUT /v1/topics/:id` writes the topic WHOLE onto the old item through the item's own patch (its etag, its refusals): the premise and
  context are its words and the tab titles its tab names; its options, fields and recommendation stay as they are. A tab `id` and `type`
  have no place in an old item and are not kept.
- `GET /v1/agendas/:id` reads an old ask as an agenda that is its own topic, with the action its kind implies (a choice without a
  recommendation reads with its first option recommended, and says so). It is answered on its OLD path only: `POST /v1/agendas/:id/answer`
  is for agendas of the new kind and answers 404 for an old ask.
- Only the owner reads old items through these routes (an old ask carries what a ferret's board may show, and these routes have no board).
- An old item is not pruned by the topics' job; the asks' own retention archives it as before. The old per-ferret board (`fy agenda …`)
  holds neither object.

## One-off requests

A GitHub code, a sign-in, a full disk each get their OWN small topic and one agenda, pruned like any other (there is no standing machine
topic): `AsksApiV2.oneOff({key, title, premise, context, after, urgency})` makes both once per `key` and answers the same two ids on a
repeat, even after a crash between the two writes. The agenda carries the raise key `oneoff:<hash of key>` (`oneOffKey`: the first 128 bits of the key's SHA-256), and its request
ids are made from the same hash, so a key with a slash, or one as long as a raise key may be, fits every limit; the producer finds it with
`find({key: oneOffKey(key)})` and closes it when the request ends; the topic is then pruned. The request itself stays with its owner: a **Vault input**
is still typed on its own form and its ask is still the input ask; the agenda is only the owner's "a code is needed" on the topic list,
and an answer to it reaches Vault's `apply`, which refuses it with the sentence that sends the owner to the form. Vault wires it (best
effort: a topic that cannot be made never fails the input ask). No disk alert producer exists in this repo yet; it calls the same path.

## Routes and verbs

`POST|GET /v1/topics`, `GET|PUT /v1/topics/:id`, `POST|GET /v1/agendas`, `GET|PUT /v1/agendas/:id`, `POST /v1/agendas/:id/answer`.
`fy topic new|show|put|ls` and `fy topic agenda new|show|put|ls|answer` (a file, YAML or JSON; `show --yaml` prints the file `put` takes back).

## Declared gaps

- No UI (E16, E21), no search (E22), no writing prompt (E19).
- A topic rewritten while an old agenda of it is closed does not restart the topic's retention age (it is keyed to the last agenda close).
- A topic has no lead when the owner wrote it: no ferret can post an agenda on it until a lead is assigned (the Work model's lead is not set by E7a).
- A topic or agenda read assembles the row and the document from two reads; it verifies the version and state are unchanged after the
  document and reads again if not (5 attempts, then 409 `busy`), so a read is never a row of one version with the document of another.
- The CLI sends one request id per call and does not reconcile an unanswered write.
- A topic read lists at most 50 open agendas (the per-ferret cap is 20 open asks, so a topic would need three ferrets to pass it).
- Topic and agenda reads have no per-reader check beyond the route's own (any operator caller reads any new topic or agenda).
