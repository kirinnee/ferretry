# A computer's first page

`/d/<daemon>` answers three questions, in this order: **what needs me, what is running, do I have enough left**; then today, and
one quiet line. The page owns the places and their order ([`packages/app/src/home/`](../packages/app/src/home/home-page.tsx));
a plugin owns its facts and puts them in a place. Nobody else decides what stands first.

## The places

| Slot            | Holds                                                                                     |
| --------------- | ----------------------------------------------------------------------------------------- |
| `home.needs`    | One line per thing that needs the person: what, why in plain words, one button            |
| `home.ferrets`  | Who works, needs the person, rests and stopped, and the few that moved last               |
| `home.left`     | Every login and what is left on it (`LoginUsage`)                                         |
| `home.today`    | Money today beside the last seven days, and this computer in three facts                  |
| `home.foot`     | Quiet facts: connection, checks, version. Loud only when something is wrong               |
| `daemon.status` | Anything else a plugin wants to say here, and first-run setup, which holds the whole page |

A plugin that is off leaves its place empty and the page closes over it.

## Rules for a line in "Needs you"

- It names the thing, says why in plain words, and its button settles it or goes to where it is settled.
- It says how many lines it drew with `useNeeds(id, answer)`: `undefined` while reading, a number, or `{ failed: 'sign-ins' }`.
  The page then says one true thing. It never says "Nothing needs you" before every plugin has answered, or when one could not.
- One thing is said once on the page. A login that is signed out is Logins' line, not also Warden's.
- Many of one kind are cut to a few lines and one that opens the rest.

## Widths

The page measures itself (a container query), never the window, so a drawer, a side pane or a half-open fold changes the layout:
one column under 480 px, two cards side by side under the rest from 480, two columns from 620, three from 1240. It stops growing at
1480 px and stands in the middle of a wider window.

## Data

The page reads nothing itself. A place uses reads the app already makes and live events where there are some; two places of one
plugin share one read, and no place adds a polling timer or a daemon route. A computer that has not answered for six seconds is said
once, at the top, with what was drawn before still below it.
