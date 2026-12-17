# Start and stop causes

Every start, stop and revive of a ferret writes its **cause** to disk **before** it acts, so a crash part way still
says who asked and why. Warden piece 39 (slice 1). The design is the Warden site's `lifecycle` page (bands "causes",
"revive").

## The record

`state/ferrets/<ferret>/causes.jsonl`, append-only, one line each, `0600`, private to Ferrets. A line is
`{ at, act, actor, reason, bootId }`:

- `act`: `start` (a ferret's first launch), `stop`, or `revive` (the relaunch of a stopped ferret).
- `actor`: `owner` (a person or a device of theirs), `ferret` (a lead acting through its token, or a ferret ending
  itself with `signal done`; carries its id), `warden`, `plugin` (carries its id), `daemon` (the daemon's own recovery),
  `reboot` (reserved: the next slice writes it).
- `bootId`: the machine's boot id (Linux `/proc/sys/kernel/random/boot_id`, macOS `kern.bootsessionuuid`), read once by
  `adapters/causes/host-boot-id.ts`. A host that cannot say records `unknown`, never a guess.

The actor is **decided from the admitted credential**, never from a request value: a route stop is the owner's unless
Gate's standing is a ferret or the Warden; a plugin's stop through `FerretsApi` is that plugin's (or the Warden's), so a
plugin can never write one as the owner.

## Your stop sticks

A stop the **owner** made holds until the owner starts the ferret again. While it holds, a resume by a lead, the Warden,
the auto-resume, a restart or a revive-on-send is refused with `you stopped this ferret at <time>, so nothing else
starts it again: only you can start it again`, and nothing is written or launched. Records by anyone else never move
it. It is checked in `FerretsService.resumeHeld` (every relaunch), `launchHeld` and `heldLaunchRefusal` (the
lifecycle's launch). A history that cannot be read refuses too (fail closed).

A **start or revive** whose cause cannot be written is refused ("no cause" is an unwanted start). A **stop** always
happens: if its cause cannot be written the journal says `session.cause_unrecorded`.

## Where the owner looks

`fy status <ferret>` prints the latest five causes (`GET /v1/ferrets/:ferretId/causes`, a read like the ferret's own
summary). The cause lines are deliberately **not** journal events: the journal's sequence numbers are other owners'.

## Not yet (slice 2)

The no-cause alert (an unwanted start held, an unwanted stop treated as a crash), the reboot revive by boot id, the
cut-off command record and linger on Linux. A stop made through another plugin on the owner's behalf (the Board's stop
button) is recorded as that plugin's and so does not stick.
