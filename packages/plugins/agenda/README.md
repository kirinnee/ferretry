# Agenda

What waits on you: the ferrets' asks, listed in three groups, and the answer buttons that settle them.

## The screen reads asks through Find

The app half reads asks through **one seam**, `app/lib/ask-find.ts`. Nothing else in the half knows a route, a query string
or a page shape. The daemon serves three pass-through reads of Asks v2 (`daemon/lib/ask-reads.ts`):

| Route                             | v2 call | Used by                         |
| --------------------------------- | ------- | ------------------------------- |
| `GET /v1/agenda/asks`             | `find`  | the Agenda, the badge, the line |
| `GET /v1/agenda/asks/:ask`        | `show`  | one ask's page                  |
| `GET /v1/agenda/asks/:ask/:child` | `child` | the ferret's tabs on that page  |

- **Three groups** (`app/lib/group-asks.ts`): _Needs you_ (waiting on the owner), _Waiting on a ferret_ (resting on its
  ferret, or snoozed) and _For your information_ (notices). The first screen is **one request** (`AGENDA_QUERY`: open asks,
  urgent first, one page of 25); later pages are read on demand or by a bounded idle walk.
- **Held first** (`app/lib/ask-store.ts`). The list route is `keep: true`: each page is held in the device's sealed store,
  asked for again with its etag and answered `304` when nothing moved. A new page paints the held page at once (`peekHeld`),
  read only, never counted and never making "Nothing needs you" true, until the machine's own read replaces it.
- **Ferret names** are read after the first paint (`app/lib/ferret-names.ts`), never needed for it.
- **A2's seam**: summary rows and `since=` deltas plug in at `readAskPage` and nowhere else.

## Answering

`app/lib/ask-answer.ts` turns an ask into its answer buttons; the bodies are the daemon's existing answer routes
(`POST /v1/ferrets/:ferretId/agenda`, `POST /v1/machine/agenda`). The **answer outbox** (`app/features/outbox/`) mints one
request id per answer, resends with the same id, and the daemon replays; it is wiped on the person's own unpair only,
**never** on a refusal, which a relay can forge. A plugin's own ask is drawn by its **raiser** (`app/features/agenda/ask-renderers.tsx`),
never by a key prefix, and is handed its `raiseKey`.

## One open ask

An open ask is a smaller view of its ferret's conversation ([docs/agenda.md](../../../docs/agenda.md#an-open-ask)): `ask-page.tsx`
places its parts, `app/lib/ask-view.ts` decides their words, `ask-need.tsx` draws what the owner is to do with the options below
it, and Conversation's panel in the `agenda.conversation` slot is the ferret's own composer at the foot. The ask's messages and
versions (the other two child reads) are not drawn yet.
