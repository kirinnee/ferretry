# Start and stop causes

Every start, stop and revive of a ferret writes its **cause** to disk **before** it acts, so a crash part way still
says who asked and why. Warden piece 39 (slice 1). The design is the Warden site's `lifecycle` page (bands "causes",
"revive").

## The record

`state/ferrets/<ferret>/causes.jsonl`, one line each, `0600`, private to Ferrets, appended and fsynced. It is for `fy status`
and history, never for a decision, so it is **bounded**: an append that takes it past 256 KiB cuts it back to its latest
100 lines. A line is
`{ at, act, actor, reason, bootId }`:

- `act`: `start` (a ferret's first launch), `stop`, or `revive` (the relaunch of a stopped ferret).
- `actor`: `owner` (a person or a device of theirs), `ferret` (a lead acting through its token, or a ferret ending
  itself with `signal done`; carries its id), `warden`, `plugin` (carries its id), `daemon` (the daemon's own recovery),
  `reboot` (reserved: the next slice writes it).
- `bootId`: the machine's boot id (Linux `/proc/sys/kernel/random/boot_id`, macOS `kern.bootsessionuuid`), read once by
  `adapters/causes/host-boot-id.ts`. A host that cannot say records `unknown`, never a guess.

The actor is **decided from the admitted credential**, never from a request value: a route stop is the owner's unless
Gate's standing is a ferret or the Warden, and an agent with no ferret behind it (an admin token acting as one) is the
daemon's, never the owner's. Through `FerretsApi` the actor is decided by the port from **which plugin is calling**, not
from the `origin` it states: a stop is that plugin's (or the Warden's), and so is a resume, except the Mailbox's resume
of a person's own send, which is the owner's. A plugin therefore cannot write one as the owner by stating a person (the
Relocate recovery states one and is recorded as `relocate`).

## Your stop sticks

A stop the **owner** made holds until the owner starts the ferret again. The hold is its own small document,
`state/ferrets/<ferret>/owner-stop.json` (the owner's stop line), written **before** the stop's line and before anything
is stopped, read whole, and removed only after the owner's own start or revive is on disk. No number of other lines can
push it out of sight, and a stop by anyone else of an already stopped ferret writes nothing. While it holds, a resume by a lead, the Warden,
the auto-resume, a restart or a revive-on-send is refused with `you stopped this ferret at <time>, so nothing else
starts it again: only you can start it again`, and nothing is written or launched. Records by anyone else never move
it. It is checked in `FerretsService.resumeHeld` (every relaunch), `launchHeld` and `heldLaunchRefusal` (the
lifecycle's launch). A history that cannot be read refuses too (fail closed).

**A message never starts a stopped ferret, whoever stopped it** (Warden piece 10, "Stop stays stopped"). The Mailbox itself
refuses: only a person's own send that finds the ferret already stopped is the owner's own revive. A message that **waited
in the Mailbox's queue** (the ferret was busy) and reaches a ferret that has stopped meanwhile is not the owner's act of
the moment, so it is refused too, and so is every message of a ferret, the Warden, a daemon notice, Agenda, loops or a
monitor wake. Nothing is deleted silently: a refused message stays in the queue as `failed` with a reason that begins `the ferret is stopped and
a message never revives it, so nothing was typed` (the remedy follows it), and a ferret that sent it is told once **per message**
(`send-stopped:<ferret>:<send id>`, a daemon notice that never starts a stopped sender either). The ferret is told the
remedy too: `fy resume <id> "<message>"` starts its own helper again with the message (a lead's own helpers only, and
never while an owner stop holds), otherwise ask the owner. The owner's explicit start (`fy resume`, the app) is untouched.
The delivery side is [message-delivery.md](message-delivery.md#a-stop-stays-stopped).

A **start or revive** whose cause cannot be written is refused ("no cause" is an unwanted start). A **stop** always
happens: if its cause cannot be written the journal says `session.cause_unrecorded`.

## Where the owner looks

`fy status <ferret>` prints the latest five causes (`GET /v1/ferrets/:ferretId/causes`, a read like the ferret's own
summary). The cause lines are deliberately **not** journal events: the journal's sequence numbers are other owners'.

## What is built, and what is not

**The no-cause alert is built.** A ferret that died with a clean cause record that ends in a start or revive, and never in a
stop, is a death nobody asked for: the Warden treats it as a crash, revives it **once** (a repeat of the same self-crash is
not revived again), and tells its lead — the lead's message says "No stop was recorded for it, so nobody asked for this" (an
unwanted **start** with no cause is held, above). A record the Warden cannot read at all (damaged or missing where it should be
there) is held, never guessed at (`reboot.ts`: "it has no cause record, so whether somebody stopped it cannot be told").
The reboot revive by boot id and the cut-off command record are built too (Warden's `reboot.ts`, `boot-revive.ts`,
`cut-command.ts`).

**A stop for a login's spend cap says so.** Usage stops a ferret at its login's hard spend limit as the `usage` plugin, with the
reason `login spend limit: "<login>" is past its hard limit of $B this day|week on this machine` (no amount spent) — not "stopped by
client". It is a recorded stop, not a crash, so the Warden does not revive it ([budgets.md](budgets.md)).

**Linger on Linux** is offered by the one-line installer (one question, at a terminal). **Not built:** `fy setup` does not turn it on
(it may ask for a password): the doctor's `linger` row warns while it is off and names the one command
(`loginctl enable-linger $USER`), read from `/var/lib/systemd/linger/<user>` with nothing launched (a missing marker on a running systemd means off; the sentence says systemd _normally_ stops the service at logout, since logind can be set to keep it). A stop made through another plugin on the owner's behalf (the Board's stop
button) is recorded as that plugin's and so does not stick.
