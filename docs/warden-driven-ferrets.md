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

| Check                                                                                                                                 | A driven ferret  |
| ------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| Move off a login at its limit or signed out; known dialogs with one safe answer; a safe command question; start a dead ferret again   | runs             |
| Ferretry's own message typed and not sent; messages stuck in Ferretry's queue                                                         | runs (this page) |
| No sign of life in the middle of a turn: SEEN and TOLD to the owner, nothing typed, pressed, started or stopped (see below)           | runs             |
| Going on at a limit's reset: ONE message, a minute after the reset, only if the limit still stops the ferret (see below)              | runs             |
| Going on after a sign-in; "Trust this folder?"; "Press Enter to continue"; dead monitors, waits, wreckage; circles and a cut internet | later            |
| Idle, "are you done?", coaching, an overdue report, an unanswered question as "nobody looks", leftover browsers                       | never            |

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
- **Going on at a limit's reset (`go-on-at-reset`, `runs`).** A ferret the owner drives is a person's own terminal, so the Warden never
  starts it and never presses a key: it sends ONE queued message (`nudgeReceipt`, so what Mailbox said of it comes back) and
  only under all of these: the owner lets the Warden resume alone (`mayActAlone.resume`); the ferret still reads
  `rate_limited` a minute after the true reset (Claude goes on by itself some time after a reset, often within thirty seconds but not always, with its own
  continuation line that clears the limit, so a ferret that did is never touched); nothing holds it (a question, a person
  typing); the internet is not down; and not for this reset before (the auto-move ledger remembers it across a restart). One
  ferret of a login per look, the next one the look after. A ferret stopped by a limit sits at its prompt with no turn running, so
  an ordinary queued message is not held behind anything. **A person who pressed Esc on "Continuing automatically" is not gone on for:** a real Claude
  (2.1.353) writes that into the transcript as a system record ("Automatic continue cancelled · /rate-limit-options to wait again"), and when
  it is the newest word of the transcript nothing is typed for this limit, ever (the reset counts as used). A later "Usage limit reached · set to
  continue automatically" (the person waited again, or the ferret was limited anew) stands after it and the rule is as before; a cancel of an earlier
  limit never counts. Weekly and one-model limits follow the same rule; nothing here ever
  moves a ferret to another model. Codex without a reset time is not ours (no reset, no go-on).
- **Going on after a sign-in is NOT built** (the row is `later`; the Warden types nothing there). The owner said yes, and what
  it needs first is proof that the ferret's NEWEST TURN was cut by the ended login: a turn that ended normally also ends on the
  agent's own message (a question to the owner would read as a yes to "go on"). The login's sign-in is Logins' level over EVERY
  live ferret on it, also one sitting at its prompt; the status is rewritten on the restore; and Ferrets reads the ended-login
  word of a transcript only as a hint. So a cut turn cannot be told from an ended one today, and a Ferrets fact for it is its
  own piece. The first try (commits `09f59b384f` and `64724390e5`) is reverted; `quietSinceCut` proved only that nobody wrote
  since, which is not a cut. After 5.0.
- **No sign of life (`no-sign-of-life`, `runs`) is SEEN and TOLD, and nothing else.** The liveness monitor keeps judging a ferret the owner
  drives in the middle of a turn (never one at its prompt, on a question, or on a wait it declared) with the machine's frozen time
  (15 minutes unless the ferret's settings say another), but it never nudges it: no message, no Escape, no restart, no stop. The
  verdict is a frozen mark, and `driven-sightings.ts` turns it into one owner notice that says since when nothing of its own
  moved; the notice leaves by itself the moment the ferret moves. **The ferret's own work is the clock, never the owner's
  typing:** for such a ferret the transcript counts only through its newest MODEL line (a message or tool call it wrote), so a
  person who writes every few minutes to a first turn that never answers does not keep it "alive" (seen in a real daemon run,
  where no word ever came in four hours). A rising token or elapsed counter, a program of its own and the model's lines are life, as
  for any ferret. A message into a hanging turn would be held behind it and help nobody, so it is not sent: only the line.
  It is told only while the turn is WORKING and its screen was READ: at the prompt (the owner pressed Escape) or on a question the mark
  is dropped, so a notice already told closes at the next look; a look that read no screen (an ACP runner has none, a failed sample is
  `{}`) sets no new mark and keeps an old one, so one hang is one notice. A model line that could not be read is never silence. The
  work clock is the harness's own work line (its clock followed by a dot), the last of those; static text above or below the spinner
  never stands in for it.
- **No line in the ferret's own chat yet.** Every key is in Activity; the chat line is its own piece, for everything the Warden
  types, driven or not.
- **No per-ferret switch yet** ("I drive this one alone"); it needs a contract and comes with that piece.
- The 60 seconds are measured from the last look that saw a key; a daemon restart forgets it, and the runner's own
  few-second typing reading is all there is until the next look.
- A screen proof that fails between the look and the key leaves the episode refused (its notice tells the person), not retried.
