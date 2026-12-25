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

| Check                                                                                                                                                       | A driven ferret  |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| Move off a login at its limit or signed out; known dialogs with one safe answer; a safe command question; start a dead ferret again                         | runs             |
| Ferretry's own message typed and not sent; messages stuck in Ferretry's queue                                                                               | runs (this page) |
| No sign of life in the middle of a turn: SEEN and TOLD to the owner, nothing typed, pressed, started or stopped (see below)                                 | later            |
| Going on at a limit's reset or after a sign-in; "Trust this folder?"; "Press Enter to continue"; dead monitors, waits, wreckage; circles and a cut internet | later            |
| Idle, "are you done?", coaching, an overdue report, an unanswered question as "nobody looks", leftover browsers                                             | never            |

## What every key in a driven ferret must pass

1. **The screen proof** (`ferretScreenState`) reads `idle` right before the key. A side terminal, the app's Console or a
   `tmux attach` on its own pane, a browser page, an Accounts hold, or typing in the pane = nothing is pressed and **nothing
   is said**. One exception, for **answering a safe command question only**: a side terminal is another pane, shown or not,
   and is no hold there (`sideTerminalsHold: false`); the count must still be read, and the own pane, typing, Accounts, a page and
   any unreadable fact hold as before. A stop, a move, Escape, a restart or a nudge keep the side terminal as a hold. After a key a look saw, the screen reads as a person's for 60 seconds (`PERSON_KEY_QUIET_MS`, one constant).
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

## Declared gaps

- **The very first command of a conversation is never answered by the Warden, in any ferret** (driven or autonomous). Conversation
  trusts a call as the one a prompt waits on only when an EARLIER model message stands before it in the transcript
  (`pending-tool-use.ts`, on purpose): a call that is the first model message reads as "from the pane", which the rules
  refuse. A real-daemon SIT (`driven-ferret-safe-command.sit.test.ts`) shows both modes get ONE Yes with an earlier message, and
  neither without. A question left for this or any other reason journals `fleet.warden_command_left` with the reason.
- **Going on at a limit's reset or after a sign-in is NOT built** (both rows are `later`; the Warden types nothing there). The
  owner said yes, and security's read of 24 Dec showed what it needs first: proof that the ferret's NEWEST TURN failed on the
  limit or on the ended login, because a turn that ended normally also ends on the agent's own message (a question to the owner
  would read as a yes to "go on"). Conversation's transcript port carries no turn boundary and no error, and Ferrets' own
  reading of them (`transcriptUsageLimit`, `transcriptLoginEnded`) is not exposed to the Warden, so the proof does not exist
  yet. The first try (commits `09f59b384f` and `64724390e5`) is reverted in this branch; `quietSinceCut` proved only that
  nobody wrote since, which is not a cut.
  **Seen on a real Claude (2.1.353, a made-up login at its 5-hour limit, 25 Dec walk on `d5d4f96650`):** at the reset Claude
  itself wrote "Usage limit reset · Continuing automatically" and finished its turn alone, with nothing typed by Ferretry. So
  a go-on at the reset must first look whether Claude already did it (a new turn since the reset); its use is an older
  Claude, a restarted ferret or Codex. The sign-in half is built first when it comes; the reset half only once a case is
  shown where Claude does not go on.
- **No sign of life (`no-sign-of-life`, `later`: BUILT and HELD BACK until it is shown not to speak for a real Claude at rest after a restart) is SEEN and TOLD, and nothing else.** The liveness monitor keeps judging a ferret the owner
  drives in the middle of a turn (never one at its prompt, on a question, or on a wait it declared) with the machine's frozen time
  (15 minutes unless the ferret's settings say another), but it never nudges it: no message, no Escape, no restart, no stop. The
  verdict is a frozen mark, and `driven-sightings.ts` turns it into one owner notice that says since when nothing of its own
  moved; the notice leaves by itself the moment the ferret moves. **The ferret's own work is the clock, never the owner's
  typing:** for such a ferret the transcript counts only through its newest MODEL line (a message or tool call it wrote), so a
  person who writes every few minutes to a first turn that never answers does not keep it "alive" (seen in a real daemon run,
  where no word ever came in four hours). A rising token or elapsed counter, a program of its own and the model's lines are life, as
  for any ferret. A message into a hanging turn would be held behind it and help nobody, so it is not sent: only the line.
- **No line in the ferret's own chat yet.** Every key is in Activity; the chat line is its own piece, for everything the Warden
  types, driven or not.
- **No per-ferret switch yet** ("I drive this one alone"); it needs a contract and comes with that piece.
- The 60 seconds are measured from the last look that saw a key; a daemon restart forgets it, and the runner's own
  few-second typing reading is all there is until the next look.
- A screen proof that fails between the look and the key leaves the episode refused (its notice tells the person), not retried.
