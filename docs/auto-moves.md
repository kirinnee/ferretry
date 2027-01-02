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
- **A login nobody answered for is allowed at once.** There is no notice and no hour: Logins tells the Warden `from: 0` and `jobsFrom: 0`
  (`daemon/lib/notices/moves-allowed.ts`), so a login with no written answer moves like one with a written `true`. The owner is told in plain words where he
  turns it off: on the login's page ("Allow automatic moves"), in Settings › Warden ("Logins ferrets may move between by themselves") and in one plain line on the setup's last page (text only, with a link to the login's page). An older build raised one quiet notice (and two about background jobs) once; every pass closes what is still open under
  `logins.moves-allowed`, `logins.moves-jobs` and `logins.moves-stop-jobs`, and the old memory of it falls away with the next read of the logins.
- **Background jobs in the way of a move follow `warden.yaml`.** Where it says nothing of them they are stopped (the ferret is told how to start them again); where it holds
  `forceStopBackground: false` they still hold a move, and that "no" is never turned for the owner.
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
No, also one given in that very moment, stays a No. A question asked for any other reason is never taken back like this.

**A question that is asked lists the logins it could go to.** Whenever the Warden cannot move a ferret by itself (no fresh number, a login taken
out of automatic moves, another address, or a move that failed) the question lists every login that could take it, the one with the most room first, with
what is left ("no fresh number, last read 25 h ago" where old); a login taken out of automatic moves stands there marked, and the owner may still choose it.
One press moves the ferret there; "Leave it here" is a No. The list is drawn from a number read just now (asked of Logins at most once a minute, never a
login taken out). A question asked for a reason that can pass by itself (a switch, a number) is marked `-soft` in its raise key: it is looked at again
at every sweep and taken back when the ferret can move by itself; the Yes and the No are kept under the episode without the mark. A pick that does not
take is refused where it was pressed; about two seconds later the Warden takes that question back and draws it again for that ferret alone, with the reason in
the first line and that login marked "just failed" (the note is written in the ledger, so a restart keeps it). A login whose program is only slow, or whose ferret was not handed its turn, is not struck off and not called "did not start": the question says where the ferret stands and that a word to it lets it go on. A question asked AT a limit is taken back once that limit is over (its reset has passed, or its ferret has worked for five minutes without reading "at its limit" again; a question for a ferret that is only NEAR its limit stays as it was), and a ferret first seen after its limit has reset is not asked about. With other ferrets standing at the same limit one more press
("<login> and the other N ferrets") records the Yes for the whole limit, so each of them moves by itself under the usual checks and none is asked.
A question asked before this stays the plain yes or no.

**Fail closed.** The Warden reads the answer from Logins' row for each login, and Logins publishes a yes only while that login's
file is **in effect**. So these all read as not allowed, and the move is proposed: a file that does not check (the kernel keeps
its last good version in effect, and that version's answer is never trusted), a login let in again but still **held** for the owner, a
login Logins did not list, and a ferret whose own login is not a runtime on this machine. The list is never answered from a
cache across a change of the mark.

A move by itself still stops for everything an approved move stops for: something of the owner's open on the ferret, a
background job the Warden may not or could not stop (it waits `waitMinutes`, 5, for such jobs to end by themselves and moves at once if they do; then it
stops them, moves the ferret and tells it how to start them again; a move that would be refused whatever runs, because its conversation cannot go to the
other login, say, is asked about first and ends no job; a move you approved waits a fixed 60 minutes from your click instead and stops none; a Claude
that stands at its own question about the limit counts as resting when its transcript ends on that limit, and under any other question nothing is stopped), the hourly cap (`maxMovesPerHour`), a login that cannot take it now. Then the ferret
stays where it is, the reason is recorded under Recent actions, and **no proposal is raised** for it (the owner already said
the Warden may move it; what is in the way is not a question for them).

A turn that runs is **not now**, and no failure: a message to a ferret on a full login is tried there first, so a look can meet it at work. Nothing is written or
told, and the next look tries again. The wait for its jobs goes on over a short turn: under another limit (another reset, or one
nobody knows), or after more than three minutes of work, it begins anew. After ten minutes of it the refusal is told like any other, so a ferret that hangs in a turn
is not kept silent. A move you approved is always told.

A ferret is moved **at rest** before its limit without a word, for its turn is over. The cut can fall into that very moment: a turn that begins on the full login
and is cut between two looks leaves the ferret "at rest" until the next one. So its transcript is read once more when its old pane is gone; does it end on a line
about the limit of this very minute (Codex: on a message nobody answered), the ferret is told that its turn was cut and goes on with it. An older cut, and a turn its
owner stopped, is never gone on with.

A limit on record ends with the first turn that goes through, also one that began and ended between two looks. It does **not** end by its reset alone: a ferret
whose limit has reset with no turn since still reads as at its limit, and by that the Warden finds it and sets it going again.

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
read with the lead's next independently requested turn; it never starts one. A lead the owner chats with gets one ordinary message
instead, and so does any lead whose ferret hangs: that word wakes it, and goes to the next lead above when nothing was done about it in
10 minutes, counted from the end of the first turn it had with that word and never in the middle of one (`packages/plugins/warden/daemon/lib/chat-leads.ts`). That holds for each way a ferret hangs: frozen, stuck in a
command, or in a thought that never ends; the letter says which. One hang is one letter: what the Warden
does to that ferret afterwards sends no second one until the hang is over (`hangs-told.ts`), also over a restart of Ferretry: it is over
when the ferret showed life since, rests, ended or was started again, never because nobody looked. That the Warden stopped it is said once. A lead
that sent its ferret something has its 10 minutes once more, for two hours from the first word at most; a lead told later reads the latest step.
When every lead had its time the owner gets one item, and it buzzes once for that hang; that the Warden stopped it is no alert after a lead. Ferrets
that hang together are one alert: an item that comes within 10 minutes of another one's alert stands there quietly, while that other item is open. An owner's No is read from the committed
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
