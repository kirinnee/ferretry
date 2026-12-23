# A computer's first page

`/d/<daemon>` answers three questions, in this order: **what needs me, what is running, do I have enough left**; then today, and
one quiet line. The page owns the places and their order ([`packages/app/src/home/`](../packages/app/src/home/home-page.tsx));
a plugin owns its facts and puts them in a place. Nobody else decides what stands first.

## The places

| Slot            | Holds                                                                                     |
| --------------- | ----------------------------------------------------------------------------------------- |
| `home.needs`    | One line per thing that needs the person: what, why in plain words, one button            |
| `home.ferrets`  | Who works, needs the person, rests and stopped, and the few that moved last               |
| `home.left`     | Every login and ONE number: what is left in the window that runs out first (`LoginUsage`) |
| `home.today`    | Money today beside the last seven days, and this computer in three facts                  |
| `home.foot`     | Quiet facts: connection, checks, version. Loud only when something is wrong               |
| `daemon.status` | Anything else a plugin wants to say here, and first-run setup, which holds the whole page |

A plugin that is off leaves its place empty and the page closes over it.

## Rules for a line in "Needs you"

- It names the thing, says why in plain words, and its button settles it or goes to where it is settled.
- It says how many lines it drew with `useNeeds(id, answer)`: `undefined` while reading, a number, or `{ failed: 'sign-ins' }`.
  The page then says one true thing. It never says "Nothing needs you" before every plugin has answered, or when one could not.
  `id` is `<plugin>.<panel>`. The page knows which panels it placed (`needs-expected.ts`): one that is not drawn yet is "checking",
  one that broke is "could not check". Every panel in `home.needs` must say its number, or the page goes on checking.
- One thing is said once on the page. A login that is signed out is Logins' line, not also Warden's.
- Many of one kind are cut to a few lines and one that opens the rest.
- At most six lines stand (`NEEDS_VISIBLE`), the loudest first to stay (blocked work, then questions, then the rest) in the page's own
  order; "Show 4 more" opens the others in place. A new device is never folded away (`keep`).

## Widths

The page measures itself (a container query), never the window, so a drawer, a side pane or a half-open fold changes the layout:
one column under 480 px, two cards side by side under the rest from 480, two columns from 620, three from 1240: needs you, ferrets,
and the rest (with nothing waiting: ferrets, what is left, today). It stops growing at 1480 px and stands in the middle of a wider
window.

## Data

The page reads nothing itself. A place uses reads the app already makes and live events where there are some; two places of one
plugin share one read, and no place adds a polling timer or a daemon route. A computer that has not answered for six seconds is said
once, at the top, with what was drawn before still below it.

## What a working ferret says it does

A working ferret in "Ferrets now" says its last step, not just "Working". Core Ferrets asks the app hook `ferrets.doing`; Conversation
answers it from the newest page of `GET /v1/ferrets/:id/conversation-rows` (`max=10`, about 11 KB measured on rows with long text
and tool inputs): the ferret's own last sentence in this turn, or the kind of work its newest tool is ("Running commands"). Never a raw
command, a machine path, thinking text, a system row or the person's own message. Conversation off: state and folder, as before.
Reads: only the working rows on screen that do not wait on the person, at most four on opening, again only when the row changes or an
event names the ferret, never a timer, at least 20 s between two reads of one ferret, and the old line stays while the next is read
or if it fails.

## Questions with Agenda off

With Agenda off Asks draws ONE line in "Needs you": "N questions wait for you", from the Device Sync object `agenda:summary` (counts of
the owner's open asks by kind; no request, no timer, no names). Only the kinds a question is raised under count
(`OWNER_QUESTION_KINDS`: choice, yesno, reply, form, review). `task`, `permission`, `input`, `notice`, `topic` and `agenda` are shared
with the request cards (codes, passwords, sign-in approvals, held changes), so they are never counted, and nothing is said twice.
No object yet is "reading"; no Device Sync, or a refused object, is `{ failed: 'questions' }`, never an all-clear. "Ask you" in
Ferrets now cannot know which ferrets wait, so with Agenda off it shows a dash, unless a ferret is parked on a person.

## Requests on opening

The page must open in fewer than 38 requests. Panels of one plugin share reads: one `GET /v1/ferrets` per client (the list and the
card), one read per request kind (the Requests modal and the Asks panel), and the Agenda panel adds no read of the asks list it shares with the nav.
