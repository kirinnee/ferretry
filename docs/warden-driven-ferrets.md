# The Warden and the ferrets you drive

A **driven** ferret is one a person works in (`mode: interactive`, or a record with no mode). Since 24 Dec 2026 the Warden
looks after it too: **every check runs for a driven ferret except the idle family**. This page owns the rule; the code is
`packages/plugins/warden/daemon/lib/interactive-gate.ts` and `driven-keys.ts`.

The owner's words (24 Dec 2026, 4:06 PM Pacific): "login moves, prompts stuck automated messages should STILL be handled by the
warden! the only checks that dont go through is `idle` … the user can idle, and its supposed to be long-running". This replaces the
decision of 16 Dec ("only a fixed list of screens").

## One table

`CHECKS` in `interactive-gate.ts` is the whole rule: one row per check, `runs` / `never` / `later`, with the owner's words and the
date. Every place that used to read `mode === 'interactive'` asks `drivenMayRun(id, mode)`. A `later` row is a yes that is not
built yet, so it runs for nobody driven: the table never says yes where the code says no.

| Check                                                                                                                               | A driven ferret  |
| ----------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| Move off a login at its limit or signed out; known dialogs with one safe answer; a safe command question; start a dead ferret again | runs             |
| Ferretry's own message typed and not sent; messages stuck in Ferretry's queue                                                       | runs (this page) |
| Going on at a limit's reset; going on after a sign-in (below)                                                                       | runs             |
| "Trust this folder?"; "Press Enter to continue"; dead monitors, waits, wreckage; no sign of life; circles and a cut internet        | later            |
| Idle, "are you done?", coaching, an overdue report, an unanswered question as "nobody looks", leftover browsers                     | never            |

## What every key in a driven ferret must pass

1. **The screen proof** (`ferretScreenState`) reads `idle` right before the key. A side terminal, the app's Console or a
   `tmux attach` on its own pane, a browser page, an Accounts hold, or typing in the pane = nothing is pressed and **nothing
   is said**. After a key a look saw, the screen reads as a person's for 60 seconds (`PERSON_KEY_QUIET_MS`, one constant).
   A screen that cannot be read = nothing pressed, **said once** per episode (`fleet.warden_driven_unreadable`).
2. **One key per message, written before the key** (`warden:driven-keys` in the Warden's state file). The token is claimed
   first and settled after, so a daemon that dies between them, a screen that flaps, or the second check (own text, then the
   queue) never presses that message twice.
3. **The box holds exactly Ferretry's own text and the send is still owed** — the send path's verified Enter
   (`resubmitStuck`). Another person's text, our text plus one letter, an answered or cleared message: refused, nothing
   pressed. Text the harness took back after an answer is never a driven ferret's case.
4. **One Activity line per key, with the reason** (`fleet.warden_driven_key` and a Warden action).

A stuck queue of a driven ferret is re-checked the same way and is never handed to an investigation. The tracker's look and the
deliverer's look (`deliveryLook`) are behind the same screen proof.

**A key the send path refused was not pressed** (the ferret was mid-turn, or other words were in the box), so it is not "the one
key": the token is dropped and the message is tried again, **three times at most**, then given up and said once. A key that
was pressed, may have been pressed (a throw, "holding") or was rejected stays for ever: never a second Enter.

**Words of the person's own in the box, with a Warden message waiting behind them:** nothing is pressed, no notice nags about a
stuck queue while they type. After **30 minutes** of the box never reading idle there is **one** calm Activity line for that
message, at most. It cannot tell a person who is still sitting there from a forgotten half-written line, and says only that
nothing was pressed.

The tokens of a ferret that is no longer in the fleet are dropped with it.

## Going on at a limit's reset

A driven ferret whose login hit its limit and that has nowhere to move is told to go on, **once per limit**, only when all of this holds:

- the limit has reset **and a minute has passed**: Claude may go on by itself, and a turn that runs or began since the reset means it did (nothing is typed);
- the transcript still **ends where the limit cut it** (the newest event is the agent's or the harness's), so nobody wrote since; an unreadable transcript types nothing;
- the owner lets the Warden resume alone (`mayActAlone.resume`), and nothing of the owner's is open on it;
- the screen proof reads `idle` (above), and the send path refuses to type into a box that holds other text;
- the marker for that limit is written **before** the message, so a daemon that dies in between never types it twice.

Its Activity line is the resume action, with the reason.

## Going on after a sign-in

A driven ferret left on a login that ended (nowhere to move it) is told to go on **once**, when that login is signed in again, only
when a **turn was running when the login ended** (recorded as `cut` on the parked end; an older record, or one where it is not
known, types nothing and is forgotten), and under every other condition above: nobody wrote since, nothing of the owner's open,
the screen reads idle, and the end is closed in the ledger **before** the message. It is a guess, not a measured fact, that a
ferret cut by its login still reads as mid-turn at the sweep that finds it.

## Declared gaps

- **No line in the ferret's own chat yet.** Every key is in Activity; the chat line is its own piece, for everything the Warden
  types, driven or not.
- **No per-ferret switch yet** ("I drive this one alone"); it needs a contract and comes with that piece.
- The 60 seconds are measured from the last look that saw a key; a daemon restart forgets it, and the runner's own
  few-second typing reading is all there is until the next look.
- A screen proof that fails between the look and the key leaves the episode refused (its notice tells the person), not retried.
