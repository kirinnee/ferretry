# Automatic moves between allowed logins

The Warden moves a ferret to another login when its own login hit a limit or ended
(`autoMove` in `warden.yaml`). **It moves the ferret by itself between logins that are allowed for automatic moves, and every login is,
until the owner takes it out.** With a login that was taken out it is a proposal: one approval, "Move X to Y?", and the move is made when
the owner approves it. (Owner decision of 29 Dec 2026; before it a login had to be marked first.)

## The mark

`allowAutoMove` in the login's own file, `config/logins/<id>.yaml`:

```yaml
harness: claude-code
allowAutoMove: false # this login is kept out; omitted or true: allowed, the default
```

- **Allowed unless it says no.** Only an explicit `false` keeps a login out. A login whose file never named the key is allowed, also one made before
  this was the default, and a new login is as every other.
- **Taking a login out applies at once**, for anyone, and asks nobody.
- **Letting one in again is the owner's, and so is a yes in words.** `false` → `true`, the key taken out of the file, or `true` written where nothing was said (a new
  file too) **loosens** what the Warden may do on its own, so it is judged like every loosening ([config-files.md](config-files.md), rule 2): the owner's own edit
  takes effect at once; an edit by a ferret, a job, a member or a hand edit on the disk is **held** until the owner confirms it, and the version before it
  stays in effect meanwhile. Deleting the whole file is held as every removal is, so nobody lets a login in by making its file anew.
- **A login nobody answered for waits one hour.** One quiet notice, once on a computer, names the logins nobody ever set, says from when ferrets move, and the way to the
  switch (`daemon/lib/notices/moves-allowed.ts` in Logins). Automatic moves to and from those logins begin **one hour after that notice stands**; until then the Warden asks. A
  notice that could not be written lets nothing move and is tried again every five minutes. A login with a written `true` moves at once. Until this was the default,
  switching a login off took the key out of its file, so a login that was switched off then is allowed now and stands among the named ones.
- **With the Agenda switched off no page shows that notice**, so it does not stand and no hour begins: the Warden goes on asking about those logins, and only the ones with a
  written `true` move by themselves. Once the Agenda is on, the notice comes with the next look and its hour runs from then. Switched off after the notice stood, the hour goes on.
- **A computer set up fresh has no hour:** the first look of the Logins plugin found no login, and that was PROVED (the files were read, none stood in the folder, a broken or held
  one counted, and none was ever in effect). In doubt the hour runs.
- The notice stands once two logins are there that a ferret could really go between: the same tool, the same maker and the same address. It names every login nobody ever set, those
  that have no other one to swap with yet in a list of their own: the hour is one for the whole computer, and nothing is said again when a second one comes.
- **The same line says what becomes of the background jobs in the way of a move**, one of two things and never both. Where `warden.yaml` says nothing of them they are
  stopped, which is new to an owner who never set it: the line says after how many minutes, that the ferret is told how to start them again, and the way to the box. **Jobs are
  stopped only from one hour after that stands**; until then they hold a move as before (`stopsJobsFrom` in the Warden, `jobsFrom` in Logins' answer). A written `true` needs no line and no
  hour, and a computer set up fresh has none either. With the Agenda off it does not stand, so no job is stopped until it does.
- **It says when background jobs still hold a move**, where `warden.yaml` itself holds `forceStopBackground: false` and moving is on, and names
  the box that changes it. The app of version 4 wrote the whole section when one key of it was changed, so that "no" can stand there with nobody having chosen it;
  it is never turned for the owner. Every login answered for, or the line said before: either comes once alone. Logins asks the Warden what the
  file says (`jobsUnderMoves` in its port); an answer that cannot be had says nothing, and the next look asks again.
- It is a plain key: edits change only that key and keep comments. In the app it is the **Allow automatic moves**
  switch on the login's page (the Sign-ins tab), which goes through the same reviewed change as every other edit of a login
  (`login.auto-move`), with the passkey step-up a login edit already asks off the machine. `fy config` writes it the same
  way as any other key.

## What the Warden does

For a ferret on login **A** that it would move to login **B** (same harness and provider as before, ready, enough
headroom, not the login that ran out — none of those rules changed):

| A allowed      | B allowed | Result                                                                            |
| -------------- | --------- | --------------------------------------------------------------------------------- |
| yes            | yes       | the Warden moves it **by itself**, through the same checks an approved move makes |
| any other pair |           | a proposal to the owner, exactly as before                                        |

**The two must also go to the same place.** A login may name an address of its own, a company's gateway: `address`, a `…BASE_URL` among the
variables of its tool, or the address of its Codex provider (`addressOf`, read by the notice and by the Warden alike). One nobody can tell is no "same place". Between a login with an address and
one without it, or with another one, the Warden asks although both are allowed: a conversation of one never goes to the other unasked. A `true`
written out on BOTH is the owner's yes to that too.

**A question of the hour goes by itself.** One that was asked only because the hour after the notice ran says so: "Automatic moves begin …. Without an answer the Warden
decides by itself from then on." When the hour is over the question is taken back first and read again, and only when nobody answered it does the ferret go on to the ordinary judgement. A
No, also one given in that very moment, stays a No.

**A question for want of a number goes by itself too.** When nothing was known of the room of the other login, the question says so. As soon as a login can take
the ferret by itself, it is taken back the same way and the ferret goes on. While something else holds the ferret (a page that waits for the owner, the moves of the
hour) the question stands, because its Approve still moves it. A question asked for any other reason is never taken back like this.

**A login nobody has used for hours** can still take a ferret (`auto-move-rested.ts`). The short token of a Claude login ends some hours after its last use, and
Ferretry renews none: the usage read of such a login (status "Refresh due") is refused, so there is only its last number. Claude renews the sign-in by itself when a
ferret starts there. So a move takes, in this order:

1. a login with a fresh number;
2. a rested login whose last number showed room. A window that has reset since counts as empty;
3. only for a ferret that is cut (at its limit, or on a login that ended): a rested login of which no number was ever read.

The last number can be too low, because the same account may be used on another computer. The first answer there brings the true one. A ferret that finds the login
full goes on by the same rule, inside `maxMovesPerHour`, and never back to a login that is known to be full. When the maker refuses to renew the sign-in, the login
is marked as ended, the owner is asked to sign in to it, and the ferret goes on to the next login. With none left it waits there with its whole conversation and goes back
to its first login once that one has reset. The terminal's own sign-in is no such target.

**GAP (declared).** That a renewal was refused is known from the login's file alone, which Claude empties then. A Claude that left its old tokens in the file would
leave the login at "Refresh due". So one ferret tries a rested login first, and the others follow when it is renewed. Is it not after five minutes, nobody else is sent
there for an hour; that first ferret stays there until somebody moves it. A restart of the daemon forgets the hour.

**Fail closed.** The Warden reads the answer from Logins' row for each login, and Logins publishes a yes only while that login's
file is **in effect**. So these all read as not allowed, and the move is proposed: a file that does not check (the kernel keeps
its last good version in effect, and that version's answer is never trusted), a login let in again but still **held** for the owner, a
login Logins did not list, and a ferret whose own login is not a runtime on this machine. The list is never answered from a
cache across a change of the mark.

A move by itself still stops for everything an approved move stops for: something of the owner's open on the ferret, a
background job the Warden may not or could not stop (it waits `waitMinutes`, 5, for such jobs to end by themselves and moves at once if they do; then it
stops them, moves the ferret and tells it how to start them again; a move you approved waits a fixed 60 minutes from your click instead and stops none; a Claude
that stands at its own question about the limit counts as resting when its transcript ends on that limit, and under any other question nothing is stopped), the hourly cap (`maxMovesPerHour`), a login that cannot take it now. Then the ferret
stays where it is, the reason is recorded under Recent actions, and **no proposal is raised** for it (the owner already said
the Warden may move it; what is in the way is not a question for them).

A turn that runs is **not now**, and no failure: a message to a ferret on a full login is tried there first, so a look can meet it at work. Nothing is written or
told, and the next look tries again. The wait for its jobs goes on over a short turn: under another limit (another reset, or one
nobody knows), or after more than three minutes of work, it begins anew. After ten minutes of it the refusal is told like any other, so a ferret that hangs in a turn
is not kept silent. A move you approved is always told.

**The owner's off wins, right up to the move.** Both logins are read again immediately before the move, after the facts and
jobs reads and after any jobs were stopped: a login taken out meanwhile turns the move into a proposal.

**The owner's No (or a not-yet answer) wins too.** A ferret the owner was already asked about (the approval is open, or was
rejected) keeps being proposed to and is never moved by itself, even once both logins are allowed. When a ferret is moved by
itself for another reason, any approval still open on it is closed.

An investigation's verdict that names a login (`MOVE`) is not a trigger and stays a proposal.

## Who hears when a move does not happen

When a ferret is only proposed a move, the owner says No, a move is refused, or nothing can take the ferret, its **lead** is told
once, with the real reason and the commands it can run (`fy ferret move <id> -a <runtime>`, `fy resume <id>`, `fy stop <id>`).
Reports are recorded in a durable outbox; a bounded drain runs after remedies. Delivery is a passive inbox receipt,
read with the lead's next independently requested turn; it never starts one. An owner's No is read from the committed
Asks answer feed, supersedes the proposal report, and excludes the rejected move from the advice. An unreachable lead gets a quiet owner fallback unless an
existing item for that incident is verified; a lead finishing hands unresolved incidents to the next lead once.
The rule, the dedupe and the other causes are in
[the Warden port brief](rebuild/ports/warden.md#telling-the-lead-owner-decision-17-dec-2026).

## Where it is recorded

Recent actions says, for each move: _"Moved it from claude-a-wrapper to claude-b-wrapper because … Logins claude-a and
claude-b are both allowed for automatic moves."_ The ferret's journal event `warden.auto_moved` and the daemon's log line
`fleet.warden_auto_moved` carry `fromLogin`, `toLogin` and `bothAllowed: true`.

## A login kept in the terminal's own folder (`store: host`)

A Claude login that lives in the person's own terminal folder is **marked ended** by the login health job, and then the
notice and the Warden's `login_ended` move treat it like any other source. The mark is made with care, because a false one
would move every ferret off a good login:

- **Read only.** Ferretry looks at the facts of the file and nothing else: no refresh, no network, no write, no copy, no lock
  on the terminal's file. Renewal, sign-out and delete stay owned-store only (a renew-now on it is refused as `not_owned`).
- **Only the file's own proof.** The mark is made only when the file says the login ended, or its access token is past its end
  with no refresh token to renew it. A file that is missing (macOS keeps it in the keychain), half written, unreadable, holds no
  OAuth sign-in, or is rejected but still refreshable marks nothing and clears nothing.
- **Two looks.** The same proof must stand at two looks at least a minute apart: a sign-in in the terminal writes the file
  anew, and one look can fall into the middle of it. A look that is unsure starts the run again.
- **It goes away by itself.** The first look that finds a good file clears the mark; the notice and the open move question
  close with it. The notice says to sign in again in the terminal (`claude`), because Ferretry holds no sign-in button for it.
- **Nothing new is stored.** A login that was never marked has no entry in the health state, and a marked one uses the
  entry shape every login already uses.
- **A move still needs the same rules**: both logins allowed, or the owner's yes. The terminal's own sign-in is still never
  offered as a target.

**GAP (declared).** An ended **Codex** login kept in the terminal's folder is not seen: Ferretry never refreshes it, so the only
signal of its end (a refused refresh of its own) never exists. It always reads as ready.

**GAP (declared).** **On macOS the mark is never made.** The real Claude sign-in lives in the keychain, and an old
`.credentials.json` (an earlier version, a copied home) can still lie beside it, dead for ever: two looks would agree on it and
mark a good login ended, and it would never clear. So the look reads nothing there (`kernel.selfCounters.platform` is `darwin`),
and a mark that stands from before (a home carried over) is cleared at the next pass. The same old file still shows
"Needs sign-in" on such a Mac in the Settings row; that is the same cure in the same place, later.
