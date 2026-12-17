# Topics and agendas

Asks holds two objects. A **topic** is the long-running record. An **agenda** is one ask or one update. The Work model is
[ferretry-work.pages.dev](https://ferretry-work.pages.dev/model/#objects).

Both are rows of the asks store (kind `topic` and `agenda`), so `^A12` and the `AskRef` a task keeps as `work.topic` still hold.
Neither can be raised: `RaiseInputSchema` refuses the two kinds, and each has its own whole-document write.

## Topic

- A title, a **premise**, a **context** and free-form **tabs** `{id, title, type, body}`. The tab's `type` is free text (status, summary,
  history, explainer…). The topic has no type and no action. All prose is Durian Markdown.
- Written WHOLE: `PUT /v1/topics/:id` with `{etag, topic}`. There is no append route. The same document is a no-op; a stale etag is a 409.
- A topic's lead is the ferret that raised it. A one-off request that belongs to no work gets its own small topic (there is no standing one).
- Pruned: archived 7 days after its last agenda closes, only if no task or watch still runs on it (watches: see the gaps). It rides the kernel's retention runner
  as part of kind `ask` (`retention.yaml` `kinds.ask.archiveAfter`, 7 d by default). `archive` asks Board (`topic.activity:board`: open
  tasks whose top task names the topic) at that moment (active watches join with the watch store, E12); a board that cannot answer keeps
  the topic. An archived topic is read and searched like any other; writing it again brings it back.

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

## Existing items

No row is rewritten. For the owner, `GET /v1/topics/:id` reads an old item as a topic (its words, its tabs under type `tab`) and
`GET /v1/agendas/:id` reads an old ask as an agenda that is its own topic, with the action its kind implies (a choice without a
recommendation reads with its first option recommended, and says so). The old per-ferret board (`fy agenda …`) holds neither object.

## Routes and verbs

`POST|GET /v1/topics`, `GET|PUT /v1/topics/:id`, `POST|GET /v1/agendas`, `GET|PUT /v1/agendas/:id`, `POST /v1/agendas/:id/answer`.
`fy topic new|show|put|ls` and `fy topic agenda new|show|put|ls|answer` (a file, YAML or JSON; `show --yaml` prints the file `put` takes back).

## Declared gaps

- No UI (E16, E21), no search (E22), no writing prompt (E19).
- The watch count is not asked yet: the `loops` key of `topic.activity` joins with the watch store (E12), and no watch can exist before it.
- The CLI sends one request id per call and does not reconcile an unanswered write.
- A topic's tasks are counted by the top task's `topic` column; a closed top task with open children does not keep the topic.
