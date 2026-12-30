# Input requests: typing a secret without handing it over

An agent stuck at a password, `sudo`, OTP or 2FA prompt raises an **input request** naming its own
terminal (a browser field comes later). The **daemon**, not the agent, records what is actually
there. The owner sees an agenda item, types the value or taps a [saved login](#saved-logins), and presses Send. The
daemon re-checks the target and types the value **straight into it**, optionally pressing Enter.

The wire contract is `packages/protocol/src/lib/input-request.ts`. This page says what it means and
what it does not promise. It is a **contract**: the daemon, the CLI and the app implement against it.
Which parts are live is the phase table at the end.

## The one rule

**This applies to a `secret` value (a password or passphrase). A `plain` value (a username, an email, a
hostname, `y`) is not secret: the input says so and the ferret may see it. A one-time `code` is the other way round: typed for the ferret, never shown to it.**

**The bridge itself never carries a `secret` value through the agent, a tool call, the journal, `agenda.json`,
the audit log, a push payload or disk.** This extends [secrets](secrets.md) ("use, never read"): no route,
command or API returns a value or a digest of one, and nothing logs a body.

That is a promise about how the **bridge** handles the value.
It is **not** a promise that the value can never be read off the target afterwards: the target is not held from the ferret after the write ([no lock after an
answer](#no-lock-after-an-answer)), and what the target program printed is read back through best-effort masking, which
cannot recognise every form of a value. A page that echoes a password is readable (a declared GAP). See the honest
limits.

| Place                                            | Holds the value?                                                                                      |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| Agent context, tool calls, harness transcript    | Not through the bridge: no agent tool takes or returns it. The terminal's own output: see below.      |
| `agenda.json`, journal, audit log, push, ledgers | **Never.** The schemas have no field for it, and a test walks every schema to keep it that way.       |
| Disk (the bridge's own files)                    | **Never**, unless the owner ticks "Save as": then only the sealed saved-login document.               |
| The app                                          | Only the controlled field until Send. Cleared on send, on unmount and when the page is hidden.        |
| The wire                                         | Only inside the end-to-end sealed carrier, **padded** to a 256-byte bucket (see below).               |
| Daemon RAM while handling                        | From body parse to inject. No reference is kept after the handler returns.                            |
| Daemon RAM, the **redaction window**             | The one retained copy: a per-session map, 10 minutes by default and 60 at most. Never serialized.     |
| A **plain** value                                | Not held. It is not secret: the input says the ferret can see it, and the agent may get it back.      |
| The target                                       | It now lives in the target program, and in whatever that program prints or stores. That is the point. |

`InputDeliverBodySchema` is the only schema with a value, and only as `padded`. It is a request body:
nothing stores or returns it.

## The agenda item

The input form **is** an agenda item of `kind: 'input'`, referenced like any item (`^A7`; no new
sigil, see [the reference standard](reference-standard.md)). Its `input.requestId` points at the
request. The input lives until it is answered, cancelled or expired, and **survives a daemon restart**:
the facts are RAM-only, so after a restart the input reads "re-observing" and the daemon observes the
target again before Send is allowed.

The daemon closes the input the moment its request ends, and an app showing it open closes its view
with it, saying how it ended. The view stays only while a Send from it is on its way or a follow-up
offer ("Always use…", "Don't ask again…") is on screen and not yet carried out; finishing the last one
lets it close. Only a view the owner saw open closes by itself, and only during that opening: leaving
the view, or opening the closed record again from the history, starts afresh, and a hold never outlives
the opening that made it; an input that goes while it holds (the owner picks an older version, which draws
no input) lets the hold go with it. The input says the agent's prompt once, under
the daemon's facts: the context's last line (after `INPUT_PROMPT_MARKER`, "The agent says: ") is
for a restarted daemon and an app that cannot draw the form. Only an input that is drawn (the latest version of an
item still open) takes the prompt out of the context; a closed record and an older version keep it as written.

**Send and the box are in sight together.** In the Requests window, Send and the way out stand in the row of answers at its
foot, which never scrolls, for every input that takes a value: one value, several fields, a code, a sign-in, several secrets, a
paste. Send is there from the start and greyed until every field is filled. Everything a person reads first (who asks, where it
goes, each warning) stands above the box and is never cut to win room; the picture gives way. Enter in a box **is** a press on
that Send and follows every rule of it: while it takes no press yet, nothing is sent, the words above it say so, and what was
typed stays. Its half second counts from when it stands there, greyed too: a value pasted and sent at once goes. If the end of the input was never in sight, "See the request" stands in Send's place once the fields are filled.
What was seen stays seen (a phone's keyboard does not take Send away); a new warning begins anew and keeps what was typed.

The generic agenda answer **refuses** `kind: 'input'` (400 `use_input_form`), so a value can never be
typed into the agent's pane as `[answer to ^A7] hunter2`. The agent adds `kind: 'input'` items only
through the input tool; the generic add refuses it.

### Where the owner answers: the Requests modal

An input is the first **Request** the app shows in the one **Requests modal**, and Asks (not Vault) owns that modal
(`packages/core/asks/app/features/requests/`). The shell mounts it once per paired machine at the frame root
(`shell.background`), so it is there on every page, phone included, and it draws nothing while no Request waits.

- **Vault gives it Requests; it does not host it.** Vault's app half mounts a background view that registers Vault's
  _request kind_ with the shell's request seam (`useRegisterRequestKind`, `@ferretry/app`). A kind reads this machine's
  waiting Requests (`GET /v1/input-requests`, quiet) and says when they changed (an ask changing); each carries its
  `ask` (`A7`), when it was raised, for a code when it runs out (`runsOutAt`), a heading and how to draw itself. Asks never reads inside one, and Vault
  never reads the queue.
- **Order.** One queue, the oldest first and a new Request always at the end, whatever it is about. The open one is never
  replaced or moved by a new one. A code keeps its place too: while it waits behind another request, the window says how long it
  has left ("Also waiting: …, 4 min left") and **Open** beside it opens it at once. A Request past
  `pending` (delivering, delivered, refused, expired, cancelled) stays on screen while it is the one shown, so it can say
  what happened, and is never offered next.
- **One modal at a time, app-wide.** Every open dialog makes the page inert, so two machines' modals would lock each other
  out: a machine with a Request joins one queue and shows when it holds the seat. The dialog stays mounted while it waits and
  after it closes, so the focus goes back to where it was.
- **A tap names a Request.** A Request's push names the machine's home at the ask (`/d/<machine>?ask=A3`; an agenda ask's
  push still names the ferret's chat), so the tap lands on the machine's home, not the chat. `?ask=A3` on a notification's
  routed address (`notificationOpened`), an app opened cold by that address, and `openRequest({ daemon, ask })` all open exactly that Request. `openRequest` is on the shell's public
  API (`@ferretry/app`, beside `useRegisterRequestKind`), so any plugin's app half can call it; the modal consumes the same
  dispatch. **A request is drawn once, never twice:** a page that draws a request itself (the item's page, through `InputCardHost`) holds
  that ask with `useRequestOnScreen` once it has READ the request (not while it loads, is gone or failed) and gives it back
  when it unmounts; the hold is counted (two places can hold one ask). From its first frame the page says the request is COMING
  (`useRequestComing`), for 3 seconds at most, so the modal never stands there for a frame. The modal leaves such an ask out of its
  queue and its seat and takes it back when the page goes, and `openRequest` for it opens no modal: it brings the request into view
  and into its first field. Only an ask id, a machine id and the request's own title pass the seam. **While a page draws a request (held, or coming) the modal opens no OTHER ask by itself**: that ask waits in Needs you with its count, and the modal may open when the page goes. A modal that is already open stays, and what the owner presses for another ask (a tap, `openRequest`, Next) opens it as before. A code is no exception.
  dispatch. The tap stays pending until a kind lists that Request and nothing else is opened meanwhile. A tap the app was
  opened with (cold, or made before the modal mounted) cannot know every kind has registered (Vault registers a moment after
  Asks), so only a 10 s deadline gives it up; a tap made while the app runs is also given up once every registered kind has
  listed since it without the Request, or after 5 s (then the queue order takes over). A machine with no such Request opens nothing; a locked machine says so,
  with the Unlock.
- **Each kind is read on its own.** A kind keeps its own last list, at most one read in flight, and a dirty mark: its change
  event re-reads that kind only (once, when the read in flight finishes), so a finished read is never discarded for a newer
  one. A kind that is slow shows nothing of its own yet and holds no other kind's Requests back; a kind that cannot be read
  right now keeps showing what it last listed; a kind that leaves (even the last) takes its Requests and the seat at once.
- **A Request older than a minute** is observed by its kind the moment it opens (`observe`), and the list is read again.
- **Agendas are unchanged**: an agenda item is still answered on its own page; the modal is only for a Request that needs a
  typed or tapped answer now. `<html data-fy-input-modal="open">` is the one plain signal that the modal is up.

- **Sign-in approvals are Requests too.** Accounts registers a second kind (`accounts.sign-in`, a background view in its
  app half, `features/sign-in-approval/request-kind.tsx`) for the three Requests an owner answers with a yes or a number: an
  approve-on-phone, a ferret's recipe suggestion and a staged 2FA key. It lists this machine's open asks that
  Accounts raised (the Agenda's one machine-wide read, quiet; each raise key names its Request and is read once). A phone
  approval is rank 0 (it expires in seconds), the others rank 1. **Every such Request opens with one line saying which ferret
  wants which account, on which site and profile** (`ferret · account · site · profile`), built from facts the daemon
  told the app (the approval, the account list, the 2FA stage), never from the ask's text; a part nothing names is
  left out, and a machine that wants the owner's unlock for those reads leaves them out and names only the ferret. The
  profile part has no fact to read yet, so none names one today. Rule suggestions stay on their ask page.
  The ask page draws the daemon's words for these three and one **Open to answer** button that calls `openRequest`; an app
  that cannot name the ask or the machine draws it inline as before.
  These Requests use the shell's **background** client, so every read and write is a background call: a step-up refusal after
  the unlock runs out shows as a refusal, never a prompt. The one prompt they raise is the explicit one: **saving a 2FA key
  always takes a passkey** (`add-2fa-key`, the shell's one prompt bound to this machine and the staged key, asked before
  the commit), here as on the ask page and in Settings.
- **Plugin install and update approvals** are standing asks Plugin Host raises, answered in Settings › Plugins. They have no
  Request of their own yet: the yes there needs the plugin hash and the passkey for the lasting act (W0-9), so it
  arrives with that piece.

The dialog is one call site (`requests-host.tsx`); the full-screen variant is a change to that call alone.

## Typed secrets and ordinary rows on one request

A ferret that knows it needs several secrets asks for **all of them in ONE request** (`secret_request`; owner wish, 25 Dec 2026),
never one request each. Up to **12 rows**; each is a **secret row** or an **ordinary row**:

| Row                                      | The ferret says                                                                                                                      | The owner                           | Where the answer goes                                                      |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------- | -------------------------------------------------------------------------- |
| secret row                               | a name (`DEMO_TOKEN`), a scope (`machine`, `project`, `ferret`; none = its project, else the machine) and one line on what it is for | types the value into a password box | the Vault, by one write per row; **never to the ferret**                   |
| an ordinary row (`text`, `yesno`, `one`) | a question (and 2 to 12 options for `one`)                                                                                           | types or picks                      | **the ferret reads it** (the row says so: "The ferret reads this answer.") |

This is the target kind `secrets` of the ordinary input request (the same request record, the same agenda item, the same Requests modal,
the same deliver route): there is no second path for secrets. A request must have at least one secret row, unique row ids and a
name asked once. It is NOT a form of the agenda: a request and an agenda item are two different things, and no secret field
exists in an agenda form ([agenda](agenda.md)).

- **What the request says is true.** The one fixed line is "Goes straight to the Vault. The ferret is not shown it, but can use
  it in commands." A ferret may use a stored secret in a command it writes itself ([secrets](secrets.md)), so "never sees it" is not claimed.
  The kind of a row is read from the request's own rows, never from a word the ferret wrote: a plain row is never drawn like a
  secret row and the other way round. The ferret's one line on a secret is drawn set apart, in quotes, as "the ferret says".
- **Each row is looked at by the daemon.** For every secret row the request shows whether the scoped name already holds a value
  (**New**, or amber **Replaces the one you have** with its own "Replace it" tick, off by default) and where it applies in words
  (machine: amber "Every ferret on this computer can use it"). A narrower name that would hide a wider value he has says so. A new typed
  secret carries no host limit: the row says "It may be used with any site" and points to the limits in Settings.
- **The press is tied to what he saw.** The deliver carries the digest of the facts the request was drawn from (every row's id, name,
  scope and whether it exists). Any difference (a name that gained a value meanwhile) redraws the request with the new facts,
  empty and unticked, and writes **nothing**. A ferret cannot change a raised request; a changed one is a new request.
- **One press, many writes, honest halves.** Each secret row is written alone by the same one-turn check-and-write a secure paste
  uses (`putIf`, with the `exists` he saw): a row that exists is written only if he ticked "Replace it". The filled rows are saved. A press
  leaves the request **open** while a secret row is empty and not saved, so a key fetched from elsewhere can still be typed and saved on its
  own; the request ends only on a press that carries `finish` ("Finish without the other N", tied to what he saw like every press, and it
  may carry filled rows too: they are written first and, if one is refused, the request stays open). A row left empty by that press is
  **not given**; a body without the field (an older app) can never end a request with an empty secret row. Each row's result (`saved`, `replaced`, `not_given` or `refused` with a fixed sentence) is
  kept on the request, in the journal, before the next row is written. A press that leaves a row refused leaves the request **open**: saved rows
  are locked, the ordinary answers stay filled on the screen, and **the ferret is told nothing** until the request is settled whole.
  A second press never writes a saved row again, whatever the body says. A row that can never be saved (the store is full, a limit is
  unreadable) does not keep the ferret waiting for ever: he empties that row and finishes, and it reads **not given**. The page empties every box when it is left (a tab change, a password manager) and says so in one line,
  naming no row and no value; a dismissed request tells the ferret the names that were saved. The ordinary answers live only in the page until the request ends: a reload between two presses empties them, and the owner types them again.
- **Only the owner.** The deliver route refuses a ferret before it reads a body; the results come only from the Vault's record.
  A device needs `secrets.configure`, with ONE passkey unlock for the whole press (one request, one press).
- **No value is kept anywhere.** The values live only in the uncontrolled boxes and the sealed deliver body (padded to a 256-byte
  bucket); they are in no result, journal event, audit line, push text, error, search or log. A refused step-up, an expired request, a
  lost network or a 400 keeps nothing and says only the row id. A row's own refusal says a fixed sentence, never a value.
  No draft of a secret is kept: a reload or a second device shows empty boxes, and a settled request shows only the statuses.
  Ordinary answers are plain by definition: they go to the ferret in the message that settles the request, and are not stored in the request.
- **One row takes one value.** Pasting a whole `.env` text into one row is refused for that row in those words. There is no `.env` reading.
- **After a restart** a request of rows cannot be drawn again (its rows were the ferret's words, kept in the daemon's memory and its
  request record only): it ends as interrupted, and the ferret is told "some rows may already be saved: ask the owner to check Settings".
- **A text row that speaks of a password is not guarded.** The request may note that a text row is NOT secret, from a short list of
  words. It is a help, never a protection: it knows only some words.

Limits are the request's: 12 rows, 3 pending requests for a ferret and 20 raises an hour (today's). A secret row counts as one of the 12.

## The shapes

- **`InputRaiseSchema`**: what the agent says: the target (`%terminal:<key>`, `%browser:<key>` or, for [a request of many secrets](#typed-secrets-and-ordinary-rows-on-one-request), its rows), a
  prompt of at most 280 characters, a `submit` mode, and EITHER one `sensitivity` (one value) OR up to
  four `fields` (see [inputs of several fields](#inputs-of-several-fields)). Nothing the daemon observes
  is accepted from the agent.
- **`InputTargetFactsSchema`**: what the daemon saw: for a terminal, the pane proof, the foreground
  program (pid, pgid, `comm`, argv), `echo` (`off`, `on` or `unknown`), the cursor row, the prompt
  line with its digest, `program` (the reader the kernel PROVED, absent when unverified:
  [who reads the terminal](#who-reads-the-terminal)), `recognisedConsumer` and `trustedProgram`. For a page: the page, its origin and whether it is
  secure, the document (`navigationId`), and per field the frame and its origin, the node, the field's
  attributes, its box and whether it is visible; and `challenge` when the page shows a captcha.
- **`InputRequestSchema`**: the aggregate: ids, target, prompt, `fields` (each with its own sensitivity
  and risk), the strongest sensitivity, expiry, `chain` and `step`, the facts and their digest while
  observed, the state and the outcome.
- **`InputDeliverBodySchema`**: `deliveryId` (a UUID), `observedDigest`, the value(s), `submit`, and
  `save` (`{ entry, label }`, typed values only). A one-field input sends **exactly one of** `padded`
  or `entry` (a saved login's handle). An input of several sends `fields` (`[{ field, padded }]`, each
  value padded on its own) and may add `entry` for the fields it did not type.
  A [secure copy saved onto an account](secure-copy.md#onto-an-account) raises no input request: the owner answers an
  Accounts ask instead (Save or Decline), and no value travels in either direction.
  A paste of a [secure copy](secure-copy.md) sends `sealed: true` and no value: the daemon pastes the copy the
  request names. Into the secret store the request names the secret, its scope ("on this machine", "in project shop", "for this
  ferret only": a machine save says so too, whether the ferret asked for it or it was the default; the approval reads
  **Save secret**, or **Replace secret** when the value is replaced), the host the copy came from and its length, and is amber "replaces the value the
  secret holds now" only when the SCOPED key already holds one. The observed facts carry `scope` and `scopeId`, and a
  change of either since the owner was asked refuses the write as `target_changed`.
  The approval's **name** box and **Machine / Project / This ferret** choice edit where it is saved: the deliver body adds
  `place: { name?, scope? }` beside `sealed` (only those, never an id); a changed place only ADDS (a name that holds a value
  there refuses the save, nothing written) and its action reads **Save secret**. A **Limit** row says what the new secret may be
  sent to: the page the copy came from, "No host limit" for a command copy, or "its host limits stay" when a value is replaced.
- **`InputAgentViewSchema`**: what the agent learns: state, whether Enter was pressed, `source`
  (`typed` or `saved`) and a redacted screen. **Never** the value, its length or a saved login's
  name.
- **`InputRequestSchema.saved`** (the owner's view only): the target's key, the saved logins the input may
  offer and what "Save as" suggests. See [saved logins](#saved-logins).
- **`InputEventSchema`** and **`InputAuditDetailSchema`**: names and flags only. The audit detail
  does not carry the prompt text.

### Sensitivity

| Value     | Meaning                                                                                                                                                               | Checks                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `secret`  | A password or passphrase. The bridge never carries it to the agent, a log or disk; what the target prints afterwards is masked best effort (no lock after an answer). | Never refused for its target: the input flags the risk (green, amber or red) and Send stays available. Hard refusals: a control character or line break in the value, a changed target (409 `target_changed`), and a caller who is not the owner.                                                                                                                                                                                             |
| `plain`   | A username, email, hostname or `y`. **Not secret.**                                                                                                                   | Target binding only. The input says "Not secret: the ferret can see this value." and flags it.                                                                                                                                                                                                                                                                                                                                                |
| `private` | A value that is not one-time but shows on screen as it is typed (rare).                                                                                               | Never refused: the input flags it amber ("This value will show on screen as it is typed, and the ferret can read the terminal as soon as you send it."). Masking applies exactly as for `secret`; nothing is held. Same hard refusals as `secret`.                                                                                                                                                                                            |
| `code`    | A one-time code: 2FA, an e-mail or SMS verification code, a device code. **Typed for the ferret, never shown to it.**                                                 | Never refused: at a **proved reader** the input says "One-time code: the ferret never sees it." and flags it **neutral**; at one that is not proved it flags it **amber** and promises no more than that the code is held out of the ferret's reads. No lock, no quarantine, no page hold; the typed text is **masked from every read exactly like a `secret`** (see [one-time codes](#one-time-codes-code)). Same hard refusals as `secret`. |

`secret`, `private` and `code` values containing a control character or a line break are refused
("this would press keys"). `plain` allows Tab. `inputValueProblem` is that rule.

A `plain` value is typed the same way and is not held in the redaction window, so the agent's next read
shows it as the target shows it. The input says it is visible to the ferret; nothing about it is
hidden. It is not handed back in the agent's result: the agent reads it off the screen like anything else.

### Inputs of several fields

One input can ask for several values for **one surface**: a Google login is "Email" (`plain`, flagged red
beside the field) and "Password" (`secret`) on one input, and the daemon types each into its own element.

- **A page's fields each name their element** (`element`: a snapshot `ref` or a selector, the agent's
  pointer). The daemon resolves every one and observes it: the frame, the node, the attributes, the box.
  Each field gets its own risk flag; the input's header carries the worst.
- **A terminal takes exactly one field.** A terminal shows one prompt at a time, so a value it asks for
  next is a new input with `chain`. A terminal field may carry a `label` ("Passphrase").
- **Every field is covered before anything is typed**: typed, or filled from ONE saved login by its role
  (`plain` → the username, `secret` → the password, `code` or `private` → the 2FA code). Only a saved login that
  holds every field's value is offered.
- **"Save as" keeps a login input as ONE saved login**, in one change under the store-wide lock: the `plain`
  field as the username and the `secret` one as the password (`savedRolesOf`). A one-time code is never
  kept. An input with two usernames or two passwords cannot be kept as one login and does not offer it, and
  every field it keeps must be typed (not filled from a saved login). The kept record is written once per
  field kept.
- **One write**: the target adapter gets the values in field order and types them under one binding
  check, with Enter (submit) after the last. Each value that is not `plain` is masked before it is typed.
- **A login on two pages is two inputs**: the second names the first in `chain` and reads "Step 2 · after
  ^A7" (`request.step`). Submit is per input, so each step chooses its own. `chain` must name one of the
  SAME session's input requests that this daemon holds; another session's input or an unknown one is refused.
- **Only a password input is green.** `autocomplete="current-password"` or `"new-password"` says what a field
  is for, not that it hides what is typed: a text input carrying it stays amber.
- **With a saved login on offer, the input still lists every field** with its flag (the red "not secret" of a
  `plain` field, the daemon's risk of the rest) above the one-tap button, so nothing is sent unseen.
- A page's input does not survive a daemon restart: its elements are the agent's words and are not
  journalled, so the input ends as interrupted and the agent raises it again.

### One-time codes (`code`)

**The code never reaches a ferret** (owner ruling 17 Dec 2026, [the codes design](https://ferretry-secrets.pages.dev/codes/#request)).
`code` is the sensitivity for a 2FA, e-mail or SMS code the OWNER types; `private` stays for a value that echoes but
is not one-time. The ferret asks, the owner types, and the ferret is told only that it was **entered**: a code is
treated like a `secret` for everything the ferret can read, and shown only to the owner as they type it.

- **The promise is made only where the reader is proved.** A terminal `code` runs the program checks first (no proved program: Unverified; not reading a line: relay; not a recognised program or a proved code program: "not one known to ask for secrets"), all amber; a page `code` on a page the ferret steered (`pageSteer`) is amber too. Only a recognised consumer, a proved code program, or an unsteered page earns "never sees it", because an unproved program may write the code where the ferret reads it. The echo checks are skipped: a code may echo.
- **The input** says "One-time code: the ferret never sees it." (where that holds), flags it neutral (not the red of `plain`, not the amber
  of `private`), and shows the value to the OWNER as it is typed (no Show toggle). The box asks for the phone's number pad
  (`inputmode="numeric"`, `autocomplete="one-time-code"`, so a keyboard may offer an SMS code in one tap); a code with
  letters (a device code may hold some) goes in by Paste or a full keyboard.
- **The code box.** An input of exactly one `code` field (no paste, no other field) is drawn as the number pad and
  nothing else: one line on top, **site · account · ferret · time left** (the page's host or `%terminal:key`; the account
  the daemon matched, when it matched one; the ferret; the countdown), then the box, a **Paste code** button, Send and
  Cancel. The facts box and "Goes to" line are not drawn; the daemon's risk lines still are. The page picture is folded
  behind **Show page**, beside Paste code, and is read only when it is opened. **Paste code** reads the clipboard once, puts the text
  (spaces and line breaks removed) into the box's own node and nowhere else; a clipboard the browser will not hand over
  is said in words. The value rules above are unchanged: the box is uncontrolled, and is cleared on Send, on unmount and
  when the page is hidden.
- **Masked like a secret**: the typed text (and the text of a code the daemon made from a saved 2FA seed) is held in the
  redaction window before it is typed (a `code` for the longest window, 60 minutes, because a device code can live that long and the terminal keeps what it echoed), so every text read of that session (terminal reads, page
  text, script results, browser capture) shows `[redacted:input …]` in its place for the window. Nothing is
  locked or quarantined: the ferret reads the screen at once, with the code masked. `maskedFromReads` masks every
  sensitivity but `plain`, so a value whose kind is unsure is masked.
- **No tool, result, event or audit entry carries it**: the answer a ferret waits on says only that the input was
  entered (never the value), as for a `secret`; the schemas have no field for it.
- **The ferret may still type a code it read itself** (from an inbox it has) with `terminal_send`: that
  code never came from Ferretry. A pending input whose every field is a `code` does not keep `terminal_send` off a terminal; a
  script, a key press or a form fill still waits, and an input with any other field still blocks them all. The input
  stays open (the owner can dismiss it), and an owner's Send after the ferret typed is checked against the target like
  any other. **A page is different: its tab is frozen to the ferret** while any input waits on it, a code included
  ([No hold on a page](#no-hold-on-a-page)).
- **A code the DAEMON made** from a saved 2FA seed is typed only into the observed field of that sign-in ([Codes
  Ferretry makes](#codes-ferretry-makes)) and masked the same way.
  **Declared gap:** the mask is an exact-text scrub. A picture of the screen paints over password and `one-time-code` fields,
  but a page that shows the code outside a field, or an agent's own script that re-encodes or probes the value, can still
  get past the scrub.
- **A login password is never offered to a code or code or payment field, whatever the input shows.** A saved login's password is
  not offered, not kept by "Save as", not matched by a standing rule (at the raise or at the last look
  before the write) and not typed at delivery into a page field the page says is a payment field (card number, expiry, security code) or a one-time code. That
  check does not follow the input's masking: a `type=password` box with `autocomplete="one-time-code"` (or a name, id or
  label that says otp, totp, 2fa, mfa or one-time, with no password word beside it) stays masked as asked **and** gets no
  login password. A numeric keypad, a PIN box or the bare word "code" is not that proof.
- **A `code` aimed at a password is a secret.** The daemon handles a code field as `secret` when any of these
  holds (the ferret's words may only ever raise a code, never lower one):
  - the page field is `type=password`, or its name, id or autocomplete says pass, pwd or PIN (any type);
  - the terminal runs sudo, sudoedit, su, doas or passwd, or its prompt line asks for a password (password,
    passphrase, passwd, Passwort, Kennwort, contraseña, mot de passe, credential, secret, "pw:", PIN), whatever else
    the line says;
  - the terminal reads with typing hidden, unless its program asks for 2FA codes (ssh, scp, sftp, mosh, the aws,
    gcloud, az and vault CLIs), proved for EVERY process of the terminal's foreground group (an ssh `LocalCommand` or a pipeline led by ssh is
    not one) from the file it RUNS (`/proc/<pid>/exe`, Linux only: on macOS nothing proves the program, so an
    echo-off code prompt there is always a secret), and only when that file is what a system folder resolves the
    name to (`/usr/bin`, `/bin`, `/usr/sbin`, `/sbin`, `/usr/local/bin`, `/run/current-system/sw/bin`,
    `/nix/var/nix/profiles/default/bin`, `/etc/profiles/per-user/<account>/bin`) and no hop of that entry is owned by
    this account or open to anyone (the secure-copy rule), and no process of another session holds the terminal open.
    A name in `ps` can be rewritten, a shell copied to `~/bin/ssh`, and anyone may add a shell to
    the Nix store, so none of those is proof, and the prompt line the daemon read from the pane asks for a code (verification code,
    one-time, OTP, 2FA, authenticator, "code:") and says none of password, passphrase, PIN, token or secret; a
    shell's `read -s` is never a code;
  - the ferret's own prompt, or the field's label or id, says password, passphrase or PIN.

  Every line and word is matched after NFKC normalisation with combining marks and invisible characters removed
  ("pàss​word" reads "password"); a word mixing ASCII letters with any other letter ("Pаssword", "Pɑssword",
  "ᴘᴀssword", Armenian "Passwօrd") counts as a password word; and a password word spelled with spaces, dots, dashes or
  underscores between its letters ("Pass-word", "P a s s w o r d") is still one.

  Then the field is hidden on the input, masked, blocks the ferret's typing, and is `secret` in the
  journal and audit. The input says "Treated as a secret: this is a password field." This is decided at raise and
  checked again at a redraw, a restart and the write (never undone); a saved login still fills the role the owner
  picked, **except a code the daemon makes**: a code field found going into a password at the write gets no code
  Ferretry made (the Send is refused, nothing typed, and the input asks for a secret from then on).

- **Never saved**: "Save as" keeps no code; the seed is added in Settings.
- **Never probed**: an input with a code is not dummy-probed, as before.

Where `code` is weaker than `private`, and why that is the design:

| `private` does                                 | `code` does                                                                                                                    | Why                                                                                                 |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| Locks nothing (no lock after an answer)        | No lock                                                                                                                        | Nothing is locked after an answer for either.                                                       |
| Masks the typed value for the redaction window | Masks it the same way (owner ruling 17 Dec: the code never reaches a ferret)                                                   | The ferret is told it was entered, never what it was                                                |
| Keeps the ferret's keystrokes off the surface  | A code-only input on a terminal lets `terminal_send` through; scripts and key presses still wait. A page's tab is frozen whole | A ferret may type a code it read into a terminal. A page tab takes no ferret act while a code waits |
| Flagged amber                                  | Flagged neutral                                                                                                                | It is not secret and goes where it was asked for.                                                   |
| Hidden behind Show on the input                | Shown as typed                                                                                                                 | Only the owner sees it, and a one-time code is read off a screen by eye.                            |

What a ferret or a page could abuse (design §11.4):

| Who    | Abuse                                                                                     | Answer                                                                                                                                                                                                                                                                                                                                               |
| ------ | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ferret | relays a live code to an attacker's page (real-time phishing) within its 30 s–10 min life | a code the owner types or the daemon makes is masked from every text read and is typed only where it was asked for; no tool returns it. **Not covered**: a code the ferret reads itself (from an inbox it has), or sees outside the scrub (a screenshot of a page that shows it outside a field, a script that re-encodes it), can be typed anywhere |
| Ferret | with inbox access, resets the password of any account that recovers by e-mail             | not Ferretry's to stop: **inbox access is account-recovery power.** Give a ferret an inbox only when you would give it the accounts behind it                                                                                                                                                                                                        |
| Page   | an e-mail or page tells the ferret "enter this code at evil.example" (prompt injection)   | the agent instruction says to type a code only on the page of the sign-in it is for                                                                                                                                                                                                                                                                  |
| Page   | a look-alike page asks for the code                                                       | the input shows where it goes and flags a missing, covered, insecure or cross-site field amber, as for a password                                                                                                                                                                                                                                    |
| Ferret | raises a `code` input for a password field or prompt                                      | the daemon sees the password field or prompt and handles the field as a `secret` ("Treated as a secret: this is a password field."). A prompt it cannot tell from a code (a shell's echoing `read` with no password wording) stays a `code`, so it is masked from the ferret like any secret (fail closed)                                           |

**Older clients fail closed.** A PWA or `fy` built before `code` existed reads a request through a closed enum and
refuses the whole request (the input shows an error), so it is never drawn or answered as `plain`. A client from
this release on reads an unknown sensitivity as `secret` and an unknown risk level as `amber`
(`ReadInputSensitivitySchema`), so the next addition fails closed without refusing the input. An older daemon refuses a
raise naming `code`, and the agent is told so.

## Who may do what

- **Raise**: only an agent, through `/v1/agent/tools`, on a surface it opened or was handed.
- **Read an input's accounts**: an input's `saved` (offers, Save as, who the page signs in) goes only to a caller with
  `secrets.use`; any other reads the input without it. Typing a saved account needs `secrets.use`, and Save to
  Accounts `secrets.configure` ([grants](grants.md)).
- **Answer or cancel**: the owner only. The route refuses an agent caller (`peer:`, `warden:`) before
  it reads the body, and the service refuses again **before anything else** (`cancel` included: an
  agent's cancel is forbidden and has no side effects) unless the actor is `admin-cli`, `admin-ui` or a
  paired device. A remote device follows the owner's "ask again for each change" setting; there is no
  separate passkey act.
- **Retries never type twice.** Each Send carries a `deliveryId`. The daemon journals
  `surface.input_delivering` (the id and the fact that a write is about to start, never a value)
  **before** it writes, and fails closed if it cannot. A daemon that restarts with a delivery started
  and not finished restores the request as **`cancelled` with the reason `outcome_unknown`**, never pending, never
  "refused" and never "delivered", and never retries it (below, "How a request ends"). A
  second id after delivery is 409 `already_delivered`. The WHOLE attempt (observe, compare, write) runs
  under the session lock, so two Sends with different ids that arrive together queue: the first types,
  the second finds the request delivered and is refused.
- **The write is guarded by tmux itself.** Deliver looks at the target, compares it with the facts the
  owner was shown (`observedDigest`, a keyed HMAC whose key lives only in this daemon process), and
  then sends **one** `tmux if-shell -F` command whose condition tmux evaluates in its own server in the
  immediately before it queues the write (see the honest limits for what that does not prove): the
  pane (by id), the pane's shell pid, tmux's `pane_current_command`, the cursor row and "the pane is
  not dead". The foreground facts shown on the input come from `ps` and are digested; tmux can only be
  asked about its own command name, so that name is what the guard compares. Any mismatch types nothing and answers 409 `target_changed`;
  a refused or failed command is _uncertain_. A foreground program whose name tmux cannot compare
  safely is refused. Three failed checks end the request; a change that is still the same target redraws
  the input instead of counting ([When the target changes](#when-the-target-changes)). **What tmux cannot
  bind** is in the honest limits below.
- **One write, never repeated.** A terminal delivery is **one** hex `send-keys -H` carrying the
  value and, when the owner wants Enter pressed, the `\r` in the same command (on by default for a
  terminal secret, off for a browser). If that command fails or throws, the outcome is _uncertain_: the
  value may or may not have been typed. That is a `cancelled` outcome with the reason `outcome_unknown`. It is never
  retried, whatever `deliveryId` the next Send carries. The Send is answered with the code `arrival_unknown`, and the app then says to the person that it is not
  sure, in a line under the top bar that stays on every page until they close it (the request itself is gone by then; a reload forgets the line).
- **How a request ends, and what a restart finds.** The daemon writes the final outcome to the journal **before** anyone
  is told it: the request still reads `delivering` (to `input_wait`, polled or waited on, and in the journal) until the
  write lands, and only then does the ferret's wait wake as `delivered` (or `refused`, `expired`, `cancelled`). A
  request whose value WAS typed and whose end could not be recorded reads `cancelled` with the reason
  `outcome_unknown` to every waiter, never `delivered`; the owner's own Send still answers that it typed it. The same
  state is what a restart finds for a `delivering` left by a crash: **outcome unknown, the value may have been typed**
  (the ferret is told to read the target before it acts, and the request is never retried). A restart also brings back
  every request that had already ended, with its true final state (who answered, and how, is not kept), so `input_wait`
  after a restart reads what happened instead of `not_found`; they are kept for an hour after the request would have
  expired and then let go.
- **Serialised per session.** Raising a request, an agent's own `terminal.send`/`close` and a delivery
  take one lock per session, so an agent send cannot complete after a request is raised on its pane,
  and two raises on one target cannot both be admitted. Admission reserves the surface and the
  pending-request capacity under that lock. An **owner cancel and an input being dismissed do not take
  that lock**: they check the request's state and make their final-state change synchronously, so a
  delivery already past its last look finishes as delivered and one that has not started finds the
  request closed. A close the daemon itself caused is ignored by the input-closed observer.
- **Limits**: 3 pending requests and 20 raises an hour per session; 30 remote deliveries an hour per
  daemon.

## When the target changes

The input binds to everything the daemon saw, so ANY change refuses the write: a page's field node, its box,
whether something covers it, the document; a terminal's cursor row. Most changes are not a different target.
A 2FA page re-renders its code input as a new node (React replaces it, and the agent's ref goes stale), a
countdown moves the box, a toast covers it for a moment, a reload makes a new document; a terminal redraws the
same password prompt a row lower. Before this rule the request kept the digest it was raised with, so after
one such change every Send failed the same way and the third ended the request as `check_failures`.

Now a Send whose look does not match **looks again** (`InputTargetPort.refind`). A page looks for the same
field: the node the owner approved when it is still there, else the agent's pointer when it names exactly one
element that is still that field (it decides between several look-alikes), else the **one** visible element of the
page's main frame (or an open shadow root) with the same tag and attributes. Every candidate is looked at exactly as
the first look (the node Playwright holds, described by the session that holds it); one that cannot be proved, more
than eight, or a page that changes while it is searched makes the search ambiguous, and then not even the pointer
decides. A field inside a frame is found again only through the pointer. A terminal is looked at again.
What it finds is then compared on its **binding**, the part of the facts that names the target itself
(`lib/input-requests/rebind.ts`):

| Target     | Must be the same                                                                                                                | May change                                          |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| a page     | the page, its origin and https, every field's frame origin, tag, `type`, `name`, `id`, `autocomplete`, `inputmode`, `maxlength` | the node, frame id, box, cover, document, challenge |
| a terminal | the pane, the program (pid, group, name, argv), echo, the prompt line, whether it asks for secrets                              | the cursor row                                      |
| a secret   | its name                                                                                                                        | whether it already holds a value                    |

- **The same target, exactly as shown**: it is typed into (a stale ref that finds the same node, say).
- **A one-time-code box the site redrew is found again by what it is FOR** and typed into **on the same Send**: the
  owner is never asked two, three, four times for one code. It is the rule for an input whose every field is a `code`
  (`sameSignIn` in `rebind.ts`; the scoring is `codeBoxScore` in the Vault contract, shared with Browsers). It drops
  "the same document" and "within 32 px": the box may be a new node, in a new document, anywhere on the page, with other
  attributes. What it keeps is **the same sign-in**: the same tab, the **exact same origin** (a look-alike host, another
  subdomain or another port is another site), https, and a form that sends what is typed to the same origin as when the
  owner was asked; **the same step**: every field is, by what it is for, a code box (never a password or an ordinary
  field), in the page's own frame (the same DevTools frame as shown), visible, uncovered and fully read, with no new
  challenge; and **the site moved the page, or the page did not move** (`InputRequestService.pageMovedBy`, [No hold on a page](#no-hold-on-a-page)):
  a move the ferret made, or that cannot be told from one, is never re-found by itself. Hidden inputs are not counted against the search's candidate cap.
  Browsers finds the box when no look-alike is left, by scoring every visible input of the page's own frame, strongest
  reason first: (1) `autocomplete="one-time-code"`; (2) its role: a label, `name` or `id` that says code, OTP or
  verification (not a post, postal, zip or promo code, however it is spelled: `zipcode`, `zip_code`; and not a bare `token`); (3) its attributes: a numeric `inputmode`, a
  `maxlength` of 4 to 8, the same as shown; (4) the form's action. A box is a candidate only when it ITSELF says it is for a
  code (its purpose, or a code word in its label, `name` or `id`; never a password box, in any case of `type`): sharing an `id`, `name` or
  label with the box shown is only extra weight, so a phone or email field that reuses a redrawn page's id is no candidate. **Two equally good boxes are ambiguous**: the page is shown and nothing is typed. A different host is a
  failed check, counted as before: nothing is typed and the owner is told.
- **Any other page field re-rendered as ONE element that is provably the same field** is typed into **at once**, with no
  second Send: a React-style page swaps its input while the owner reads the input, often with the old text still in
  it. The proof is strict (`replacedAsShown` in `rebind.ts`) and **a wrong recipient is a leak**, so anything it cannot
  prove is the owner's again, never typed and never counted. Every one of these must be the same:
  the binding; the document and the frame; **the DevTools frame the field's document is in and that frame's loader**
  (read from the Page frame tree, not the target id: a field moved into a same-origin sibling frame, or in a frame whose
  document was replaced, is another field); **every fact the browser read about the field** — its attributes, the label
  the page shows it under (`aria-label`, `aria-labelledby` or the `<label>`), **the form that owns it and where that
  form sends what is typed** (the form's id, name and resolved action as origin and path, or the `formaction` of its
  default submit button: a form re-pointed at another action receives the value elsewhere); and nothing the browser
  **could not read** (an unreadable fact is `unread`, which is not the same as an empty one, and is never proved). No
  challenge that was not there, nothing covering a field that was clear, and every field **near** where it was (its box's
  origin and size each within 32 px). The browser sends it only when the field is the ONE visible look-alike (or the
  node the owner approved, which is still there); the write selects what the field holds, so a stale value is replaced,
  not appended to. **The write reads all of it again**: right before the insert the browser reads the node's attributes,
  label, form, frame and loader afresh and types nothing if any differs from what the input was drawn from.
- **Several look-alikes** (the approved node is gone and more than one visible element is the field, more than eight are,
  or the page changed while it was searched) are **never typed into, whatever the agent's pointer names**: the pointer
  only chooses which one the redrawn input shows. The browser answers with that candidate's facts flagged `ambiguous`,
  and the input is redrawn like any other change — nothing is counted. A change in a field's label or form is likewise a
  redraw, classified again from what is seen now (a label that became a payment number makes the field a secret on the
  redrawn input), because they are what a field is proved by, not what names it.
- **The same target, something else changed**: the input is **redrawn** — a new picture taken before anything
  is typed, a new digest, the risk worked out again — the request stays pending, nothing is typed and **nothing
  is counted**. Send answers 409 `target_rebound` and the input says "The page changed. Check the picture and
  send again." (a terminal: "The terminal redrew its prompt."). The owner always approves the target the value
  goes into: a re-bind itself never types. It is audited as `input.rebound`. A page input redrawn onto ANOTHER document
  than the one it was raised on (a reload, or a navigation within the same origin) is flagged amber: "The page
  loaded a new document since you were asked: check the picture, and open the page if you are not sure it is the
  one you meant." The input shows the origin, not the address. A field whose own flag is red (a plain value) keeps
  red; the other fields of the input carry the amber.
- **Anything else** is a failed check, counted as before: another origin or page, an http page, a field in
  another site's frame, a password field that became a text field, a hidden field, no such field, **several
  look-alikes** (none is chosen), another program or prompt, echo turned on.

An input older than the request (the owner's client still holds the digest from before a redraw) is answered
`target_rebound` and not counted: nothing is wrong with the target. Both endings are `check_failures`, told apart
in plain words:

- redrawn more than `INPUT_MAX_REBINDS` (5) times: Send answers 410 `target_unsettled`, and the input closes with
  "The page kept changing, so nothing was typed. Ask the ferret to request again."
- three failed checks (another target): Send answers 409 `target_changed` as each one did, and the input closes
  with "The page is no longer what you approved, so nothing was typed. Look at it before the ferret asks again."
  It never invites a fresh request on a target that turned into another one.

The guarded write is unchanged: `inputType` still writes only to the exact nodes the (redrawn) input showed and
refuses anything different, and a write refused at the last moment redraws the input but is never retried within
that Send.

## The risk is flagged, never a reason to refuse

The owner can always be asked. A rogue program can print `[sudo] password for sam:` itself, so the
input draws what the **daemon** observed (`sudo` is reading it, typing is hidden) large and what the
**agent** wrote small, and carries a **risk flag** with one fixed sentence that says what the risk is
(`request.risk`: a level and a reason; the sentence never contains terminal text):

| Level   | When                                                                                                                                                                                       |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| green   | A `secret`, echo off in line mode, and EVERY process of the foreground group PROVED to run one recognised program (`sudo`, `ssh`, `gpg` and so on), with no stranger holding the terminal. |
| amber   | A proved program in raw or readline mode: it may be relaying keys (`ssh -t`, `docker exec -it`), not asking for a password itself.                                                         |
| amber   | **Unverified**: the program reading the terminal is not proved ([who reads the terminal](#who-reads-the-terminal)), whatever name `ps` shows. The input says "unverified".                 |
| amber   | A `secret` with echo on (the value will show on screen), echo unknown, an unrecognised program or the bare shell.                                                                          |
| amber   | A `private` value (it echoes): "This value will show on screen while the terminal is hidden from the ferret for two minutes."                                                              |
| neutral | A one-time `code` at a proved reader: "One-time code: the ferret never sees it." A page field's amber checks (missing, covered, not https, another site's frame) still come first.         |
| amber   | A page field: the page is not https, the field is in a frame from another site, a `secret` is going into a field that is not a password field, or the field cannot be seen.                |
| green   | A page's `secret` going into a password field on a secure page.                                                                                                                            |
| red     | A `plain` value: "Not secret: the ferret can see this value."                                                                                                                              |

The flag is computed from what the daemon observed, when the request is raised and again when it is
restored. Send is available at every level. The only refusals are a control character or line break in
a `secret`, `private` or `code` value ("this would press keys"), a target that changed since the input was drawn (`target_changed`),
and a caller who is not the owner. A `private` value is always flagged amber, a `code` neutral.

**`sudo` always goes through the app.** The agent instruction makes `terminal_request_input` the only way
to answer a `sudo` password prompt: the agent never types it and never asks for it in chat.

## The relay can see sizes

The relay sees message sizes. The value is length-prefixed and padded to the next 256-byte boundary
(`padInputValue`, read back by `unpadInputValue`), so a short and a long password look the same.

## Redaction

Masking can only hide a value it can recognise: a prefix cut at a row edge, a value wrapped over
rows, an escape payload or a program that echoes it differently all defeat a matcher. So masking is
**the only protection**: nothing is held from the ferret after an answer ([no lock after an answer](#no-lock-after-an-answer), a declared GAP).

### No lock after an answer

**Once the owner has answered, the ferret reads the terminal or the page at once.** Nothing is quarantined, held,
short-locked or probed after a write, for a terminal and for a page, whatever the value's sensitivity (`secret`,
`private`, `plain` or `code`). This is the owner's explicit call (the old lock cost the ferret up to two minutes
of blindness after every password, on every sign-in).

- **`heldFromView` is false for every input.** The raise decides no lock and runs no dummy probe; the write takes
  no hold, so no input's `lock` is ever set, the agent's view carries no `lockSeconds`, and the input shows no
  "Hidden from the ferret" line or timer.
- **Reads are allowed at once**, for the ferret and for the owner's tools and viewer: `terminal.read`,
  `terminal.wait`, the viewer stream, and a page's text, script, console, network and picture reads.
  **There is no quarantine to list, end or "Show anyway"**: the registry, its journal replay and the routes
  `GET|POST .../input-quarantines` are deleted. A `holds.jsonl` an older daemon left is never read.
  Owner decisions: !A607 (2026-11-23, no lock after typing; the value stays out of tool results by masking, not by
  hiding the surface) and 2026-12-17 ("Currently there's a 2-minute screen lock that blocks everything, which makes
  everything very slow. You're gonna remove that").
- **A standing rule fill** that types a password into a page still has that field emptied shortly before a
  deadline (the browser's own cleanup, armed before the write). That cleanup holds nothing from the ferret, and its
  deadline is its own fact, **never shortened or lengthened by what the ferret reads**: five seconds after a submitted
  browser fill, or 120 seconds when `submit=agent` leaves the agent to click Sign in. The clear runs two seconds
  before it, so a submitted password sits in the field for about three seconds (previously about eight or 118),
  and an unsubmitted one for about 118 seconds, unchanged. Neither deadline delays a read.
  A terminal fill has no field to clear and so no deadline.
- **What still applies:**
  - _Value masking_ ([Redaction](#redaction)): the typed text is scrubbed from terminal reads for the redaction
    window. Browser text captures keep an additional exact-value mask for the browser context's life and sensitive field
    rectangles are painted black in screenshots and the shared viewer/recording stream. See
    [browser captures](secrets.md#browser-captures), including the lifetime binary-export refusal after protected input.
  - _The pending-input rules_: while an input waits, the ferret's `terminal_send` / `browser_type` and the like are still
    refused (those values are the owner's to type); a code-only input on a terminal lets typing through, one on a page
    does not ([No hold on a page](#no-hold-on-a-page)).
  - _No restart replay lock_: there is none. A read is never refused at boot or after one, and no hold can stay
    unsettled with a deadline always two minutes away. A restart drops the redaction window with the rest of RAM, which
    is the declared GAP below (masking after a restart).
- **Declared GAP: a page or program that echoes a password is now readable by the ferret.** Masking recognises a
  value as it was typed; a page that shows it back in another form (reformatted, split, in an image), or a program
  that prints it differently, is shown. Before this change the quarantine was the boundary behind the mask; there is
  none now. A literal browser text echo is masked at capture; pixels outside the sensitive fields, such as a
  canvas a page draws, remain a gap. The owner accepted the bounded guarantee to remove the post-answer wait.
- **Declared GAP: masking after a restart.** The redaction window is RAM only, so a daemon restart forgets which values
  were just typed and stops masking them in terminal reads. Before, every terminal was closed from boot until the hold
  journal replayed (and a hold that never settled blocked a terminal for good); that guard is gone with the quarantine.
  A value the owner saved to the vault is still matched by digest, restart or not.
- **Gone:** the old adaptive lock (10 s / 120 s by what the daemon proved), its reasons, the raise-time dummy probe, the
  page hold that followed its document, and the live-lock estimate on a pending input. The wire still has an optional
  `lock` field and `lockSeconds`; they are never set.

The daemon holds each delivered `secret` in RAM, for the window above, and masks it as
`[redacted:input ^A7]` wherever it scrubs text: the operator's screen, transcript and journal reads,
and the agent's `terminal.read` and `terminal.wait`. Redaction fails closed.

- **The same text is scrubbed everywhere.** The ephemeral window and the vault's `SecretRedactor` are
  composed into one redactor (`EphemeralAwareRedactor`), and the operator's list and read routes go
  through it, so an owner read never shows what an agent read hides. The two stores are masked as a
  **union**: both are asked where they match in the original text, overlapping matches are merged and
  each run is replaced once, so a vault secret overlapping a typed value cannot leave a tail behind.
- **`terminal.wait` tests scrubbed text.** Its predicate runs on the redacted screen, so waiting for a prefix of a value masking recognises does not reveal whether the
  screen holds it. Masking is best effort: a value it cannot recognise is not covered by this.
- **What the daemon saw is a projection, made once.** The prompt line, the program name (`comm`) and
  the argv are masked WHOLE first and only then cut to their limits (200, 64 and 200 characters), so a
  clipped echo cannot leave the front of a value. A prompt line that ends with the start of a value, or
  starts with its end (three characters or more), is a value that wrapped over a row: no exact match
  finds half a value, so the line is replaced outright. The input, the agent's view, the journal, the
  audit record and the owner's list all use the projection. The raw facts are digested and handed to
  the write, then dropped: a request that ends keeps no observed facts and no digest.
- **The viewer's stream is scrubbed too.** The live terminal the app draws goes through
  `RedactingTerminalStreamService`: each capture is masked before the stream diffs it, so a delta, a
  full redraw and a re-attach all carry the masked screen. The mask is **structural**: each row is split
  into terminal cells, the redactor says WHERE a known value sits (positions, never the value), and
  exactly those cells are overwritten in place with `*` of the same width (two for a wide character, none
  for a combining mark). Nothing is rewritten, so rows, columns and the cursor keep their shape, colours
  survive, and no marker exists that another value could collide with. A value that wrapped over rows is
  masked in each row it sat in. A redactor that fails closes the stream. Only colour codes (SGR) are
  kept on a row; every other escape (a hyperlink's URL, a title) is dropped, because its payload is
  metadata that can carry a value. Background and reverse video are tracked apart, so a blank that is
  still painted is never trimmed. Cell widths follow the East Asian wide ranges tmux and xterm use.
- **Captures keep their trailing spaces until masked.** The viewer capture and the prompt-line read use
  `capture-pane -N`, so tmux does not trim a value typed with trailing spaces before it is matched;
  the trailing spaces are dropped only after masking. Values of one or two characters count half of
  themselves as a piece, so `ab ` cut at the edge of a row is still found.
- **Digests are keyed.** `observedDigest` and the prompt-line digest are HMACs under a per-process key,
  so a leaked digest cannot be used to test guesses against a low-entropy prompt line.
- **Values are really dropped.** Each purge replaces the stored array with only the unexpired entries.
  A clock-driven sweep purges every session, not only the one that was just read, and a session that
  ends drops its values at once. Neither depends on someone reading the window.
- **An input takes no free text.** Resolving or dismissing an `input` item from a human actor
  ignores any note, and the app empties the composer when such an action is taken (and the next input
  starts with no note), because a note is the one place a value could be pasted into the ledger by
  mistake.

## Pages

A request on a page (`browser_request_input`) goes through the same service, input and deliver as a terminal's.
What is different is how the daemon looks and types, and what it holds back afterwards.

### Looking: the browser decides, the agent only points

- The agent names each field's element (a snapshot `ref` or a selector). The **browser** resolves it and
  reports what is there: the page's origin and whether it is secure (https, or http on this machine), the
  document (the main frame's `loaderId`), and per field the frame it is in and that frame's origin, the node
  (`backendNodeId`, found by a marker the worker sets and removes, never by page script), its tag and
  `type`/`autocomplete`/`name`/`id`/`inputmode`, its box and whether it is visible.
- A field the page lacks refuses the raise. Every look and write runs in the page's own queue
  (`BrowserSubsystem.inputOnPage`), so no act of the agent lands between the check and the write.
- The input's flags come from those facts: http, a field in a frame from another site, a `secret` into a field
  that is not `type=password`, a field that cannot be seen: amber. Only a password input on a secure page
  is green.
- **Where a field is** has one owner, `packages/core/vault/contract/field-place.ts`: the input's headline, its row Into, the
  line over a code, the ask and the warnings all read it. A field in a frame of another site is named by that site first and
  the page around it second; a frame without an address "does not say its site". Beside the site stands how a value travels
  there: https, "on this computer" (http to this machine) or not https. The warning about another site is on every such input,
  as `risk` or in `risks`.
- **A picture of the fields** is taken at raise, before anything is typed, and kept in RAM for the input
  (`GET /v1/ferrets/:ferretId/input-requests/:requestId/shot`, owner only; `request.pictured` says there is one). The
  input draws each field's box on it from the browser's facts, as a low strip with the fields in its middle; a press shows all
  of it, and its room stands while it is read, so nothing under it jumps. It is let go when the request ends.
- **The first automatic fill of a form asks once, on that picture** (`POST /v1/ferrets/:ferretId/input-requests/:requestId/approve-form`, owner only,
  needs the browser permission as the picture does, takes no body): see
  [the first automatic fill of a form](#the-account-switch).
- **An input left open is looked at again** (`POST /v1/ferrets/:ferretId/input-requests/:requestId/observe`, owner only,
  governed like the list): the daemon takes the same look the Send guard takes, and a target that is still the same
  but redrawn replaces the held facts (counted nowhere); a target that is gone or changed is left for the Send to
  refuse. It types nothing and returns the request as the list does, never a value. The app calls it for an input
  raised over a minute ago, then reads the list again.

- **The field's identity is the node Playwright holds.** Playwright resolves the agent's ref or selector in its
  own isolated world and holds the element; the node is the one Playwright's own DevTools session names for that
  handle (`DOM.describeNode` on its remote object), together with that session's TARGET: a backend node id is only
  unique inside one renderer. The session the write uses must be a session of that same target (the frame's own,
  or its nearest ancestor's, or the page's; never the page's for a frame in another target) and must describe the
  same node, or the field is refused.
  Every fact on the input (node, attributes, box) comes from that node; no page script is asked which element it
  is. This reaches past Playwright's public API (pinned with the version the worker ships, and a unit test fails
  when the installed Playwright is another release): a missing part refuses the field, it never guesses.
- **Covered or off screen is a flag, not a refusal.** The node on top at the field's centre (hit-tested by
  DevTools, wherever the page is scrolled to) that is not the field, or a field off screen, marks it `covered`; for a field
  in a frame the frame must be on top there too, in each document around it, and a place that cannot be measured counts as
  covered. The input says "covered or off screen" and flags it amber, and the owner decides.

### Typing: one write into exactly the nodes the input showed

`inputType` re-checks the page against the input's facts first: the same document, the same origin, and every
node still there with the same attributes. Anything different types nothing (`target_changed`). Then, per
value in order: focus the node, confirm the focus landed on it, select what the field holds, and insert the
text (`Input.insertText`, which a page's script sees as ordinary input). Enter goes to the last field when
the owner ticked it. A failure before the first insert typed nothing; one after it is `uncertain` and the
request ends, never retried. The select, the focus proof and the insert run through an isolated world of the field's frame, where the page's
own overrides do not exist, and the insert is the very next call after the proof. What remains is the same
compare-then-write gap the terminal has: the page's own events (the `select` it is sent, a timer) can run in
the moment between the proof and the insert. After each insert the field itself is asked, in the same isolated world, whether it arrived (it
heard the input, or holds something else than before; only that yes or no leaves the page). On a no nothing more is typed, no Enter
is pressed and the answer is `uncertain`; a page that went on or stands behind a dialog can't be asked and counts as typed. The value crosses the worker pipe in that one request and is in no answer,
error or log.

### No hold on a page

A value typed into a page does not hold the page (see [No lock after an answer](#no-lock-after-an-answer)). What
stays on a page:

- **The tab is frozen to the ferret while a request waits on it, a code included.** From the moment the request is
  raised until it ends (delivered, refused, expired or cancelled; never after), every act on that tab that writes is
  refused to every caller but the owner's own input: `browser_type`, `browser_fill_form`, `browser_select`,
  `browser_check`, `browser_upload`, `browser_press`, `browser_click`, `browser_hover`, `browser_drag`, `browser_mouse`,
  `browser_scroll`, `browser_dialog`, `browser_navigate`, `browser_emulate`, `browser_close` and `browser_eval`. The ferret
  is told "an input request is pending … this tab is frozen to you". Reads, waits, pictures and `browser_list` stay
  allowed, and another tab of the same ferret is not frozen. A request that is `delivering` still holds; the freeze is
  lifted when its final state is written, or at its expiry, whichever is first, so it never outlives the request. The owner's tools and the viewer are
  refused too (the owner types in the input, not in the tab). Typing a code into a **terminal** is the one thing a
  code-only input still lets a ferret do ([one-time codes](#one-time-codes-code)).
- **Who moved the page is recorded.** A page input redrawn onto another document than the one it was raised on
  (`When the target changes`) files who moved it, from what the login observer saw of the ferret since the request
  was raised: `site` when the ferret never acted on that tab (or one sharing its storage) or ran a script in the
  session, `ferret` when it did, and `ferret` also when that cannot be asked. Once `ferret`, always. The ferret picks
  when the request is raised, and an act it made just before (a click, a key press, a navigation) can land after it,
  so the look is **not** limited to acts since the raise: every ferret act on the tab counts, because when the
  raised-on document committed is not known (a later piece may narrow this once it is). A re-find may therefore
  trust a `site` redraw only on a tab the ferret never drove, and never a `ferret` move. It is the daemon's own record (`InputRequestService.pageMovedBy`): no route, tool or input shows it to a
  ferret, and it ends with the request.
- **The decision is made inside the page's own queue**, immediately before the act runs, for every caller:
  a request raised while an act waited in the queue stops it there.
- **Errors are reads too.** A page call that fails passes its message through the same redactor as a read (a page that
  throws the password back shows a mask), and fails closed to a fixed sentence when the redactor cannot run.

### Password saving is off in the agent profile

On every lease of the agent profile, before Chrome starts on it, the daemon forces Chrome's own preferences
`credentials_enable_service`, `credentials_enable_autosignin` and `profile.password_manager_enabled` to false
in `Default/Preferences`, keeping every other preference (a profile made before this rule gets it on its next
lease). A profile whose preferences cannot be written is not handed out, so the browser does not start.

### Passkeys are off in the agent browser

Every page of the agent browser (popups included) gets a CDP virtual authenticator (`WebAuthn.addVirtualAuthenticator`,
USB, no resident keys) that claims to verify users but never does, and answers with the user-presence bit unset
(`setResponseOverrideBits({ isBadUP: true })`). Measured against a throwaway headless Chrome 154:

- `PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()` is false, so sites do not offer a passkey.
- Every `navigator.credentials.get` and `create` with `publicKey` (resident key required, preferred or
  discouraged; user verification required, preferred or discouraged; cross-platform; direct attestation;
  conditional mediation) fails with `NotAllowedError` in a few milliseconds, so nothing is registered and the
  site falls back to its password form.
- The one exception: a `create` that insists on a `platform` authenticator waits for one and registers nothing.
  A site asks for that only after `isUserVerifyingPlatformAuthenticatorAvailable()` said yes, which it does not.

The user agent and every fingerprint stay honest; nothing is spoofed. A login that needs the owner's real
passkey or security key is handed over (`browser_ask_owner`), and the agent instruction forbids accepting a
site's "create a passkey" or "add a security key" offer. GAPs: a WebAuthn call from a frame in another process
than the page was not separately proved, and a popup that navigates before its authenticator is added is not
covered.

### Captchas are the owner's

The daemon recognises the common human checks (reCAPTCHA, hCaptcha, Cloudflare Turnstile and interstitials,
and others; `recogniseBrowserChallenge`) from what the browser knows about the page, and puts `challenge` in
the facts. The input says so and the agent's answer tells it to hand the page over with `browser_ask_owner`
("complete the captcha") and wait. Ferretry never solves, skips or disguises itself past one.

## Saved logins

The bridge is also a small **password manager**. A saved login is a **labelled entry**: a label the owner
reads ("GitHub (sam-oss)"), what it is for (`match`), and its fields. The wire is
`packages/protocol/src/lib/login-entries.ts`; the store is the account store
(`packages/daemon/src/lib/secrets/accounts.ts`, [secrets](secrets.md#accounts-and-sign-ins-the-store)), and
`logins.ts` projects it as saved logins for one release.

| Field      | Kind               | Where it rests                                        | Who sees it                                              |
| ---------- | ------------------ | ----------------------------------------------------- | -------------------------------------------------------- |
| `label`    | plain              | the index, `login-entries.json` (`0600`)              | the owner's list and input                               |
| `match`    | plain              | the index                                             | the owner's list and input                               |
| `method`   | plain              | the index                                             | the owner, and the ferret's `account_hint`               |
| `domains`  | plain              | the index                                             | the owner, and the ferret's `account_hint`               |
| `username` | **plain**          | the index                                             | the owner, and the ferret once it is typed (it is plain) |
| `password` | **secret**         | sealed in `login-secrets.json`, under the vault's key | **nobody**: it is typed into a target and masked         |
| `totp`     | **secret**, opt-in | sealed in `login-secrets.json`                        | **nobody**: the daemon makes the code and types it       |

**Use, never read**, exactly as for every other secret ([secrets](secrets.md)). No route, command or API
answers a password, a seed or a code. A listing shows the label, the match, the username and **which** secret
fields exist. The sealed document is not the main vault: `fy secret use` cannot spend a saved login and
`${secret:…}` cannot name one. Saved values are masked wherever the daemon scrubs text, as
`[redacted:login:<ID>:password]`.

**How the input reaches them in 5.0.** The Vault owns the input; Accounts owns the entries. So the Vault declares the
`input.saved` hook (key `saved`, taken by Accounts alone) and Accounts provides it: the listing the offers are drawn
from, the one value a field types (`fill`), "Save as", the input's order, and the facts the daemon saw after a submit.
The Vault looks the provider up **on every call** and parses what it answers against its own strict schemas. **Fail
closed:** with Accounts off or unreadable nothing is offered or saved, the lock reads the facts as unreadable (the long
lock), a value typed by hand still goes in, and a client that sends a saved entry is told "Ferretry could not read the
saved accounts, so nothing was typed". `fill` is the only member that answers a value, and it goes only to the target's
write. No route, command or agent tool can reach the hook: only the Vault's input path asks it.

### How it signs in, and where

Each entry says **how** it signs in (`method`) and **where** the sign-in happens (`domains`), apart from what it
is for (`match`, the site the work is on):

- **`method`**: `password` (the default), or an identity provider — `google`, `github`, `microsoft`, `apple`,
  or `sso` with the provider's name as its button says it ("Okta"). A provider method may name the provider's own
  saved login (`via`): Vercel signs in with Google **via** "Google (sam@…)". The ferret then clicks "Continue
  with Google", and the provider's page is filled from that entry. `via` must name another entry that exists;
  renaming the provider entry moves the link, deleting it drops the link.
- **No passkey method.** The list has none, and an `sso` name that says passkey, WebAuthn, FIDO, U2F or a
  security key is refused (`namesPasskey`): the agent browser has [passkeys off](#passkeys-are-off-in-the-agent-browser),
  so a login that needs one is the owner's hands (`browser_ask_owner`), never a saved login.
- **`domains`**: web hosts, exact (`app.vercel.com`, `accounts.google.com`). A pasted URL is read as its host. A
  **page** input's one-tap choice is an entry whose login domain is the page's host **exactly** — no wildcard, no
  parent domain. A **terminal** input still matches by `match` (`sudo@studio-box`).
- **Older entries** (saved before methods) read as `password`, with their web `match` hosts as their login
  domains, and are not rewritten until edited.
- When a sign-in a page is for goes through a provider, the owner's input says so ("Sign in with Google via
  'Google (sam@…)'", `InputSaved.signIn`), and **no** saved password is offered there but one the daemon matched
  on that page: not the provider's (it is typed only on the provider's own domain), and nothing by hand either. That
  holds when a migration dropped the `via` link and left only the method, so the provider is never one tap away on
  the site that signs in through it. A provider (an account some sign-in goes `via`) is never offered by hand
  anywhere it is not matched.

### The ferret's hint: `account_hint`

`account_hint` and `account_propose` were `login_hint` and `login_propose`; the daemon still accepts the old tool names, read as the new ones through the same checks.

Before a sign-in, a ferret calls **`account_hint`** (a page by name, so the daemon reads the host from where the page
**is**, or a site) and gets **one line per sign-in** for that site, then the provider sign-ins they lead to
(`accountHintsFor`): the **sign-in id** (`si_…`, what `account_propose` names), the account's **handle, label and
plain username**, the place, the method and the provider it goes via, the account's 2FA keys by kind and label, its
[recipe and observed facts](#login-recipes-how-it-signs-in-and-what-the-daemon-saw), and why it would be first on
this session's input ("Only account here", a default) — decided by the same `chosenSignIn` as the input, over every
matched sign-in, so it never says which accounts lack a password. Never a password, a seed, a code, which secret
fields exist, the 2FA parameters, seal names, auto-apply or proposals (`AccountHintSchema` has no field for one).
Every answer ends "passkeys are off". The tool answers the lines as its summary; the structured hint is
`GET /v1/accounts/hint?site=` (`secrets` use). The owner sees the same sign-in hints with
`fy account hint <site>`.

### Login recipes: how it signs in, and what the daemon saw

A saved login can carry a **recipe**: steps for signing in, as Markdown, and the facts the **daemon** recorded while
it typed that login. Both are plain (not secret) and ride with the entry in the index. The wire is
`packages/protocol/src/lib/login-recipes.ts`; the policy is `packages/daemon/src/lib/secrets/login-recipes.ts`; the
facts are `packages/daemon/src/lib/input-requests/login-observer.ts`.

- **The recipe** is steps, never values: "Open app.vercel.com → Continue with Google → [[GOOGLE_SAM]] → wait for
  the phone approval → done when the dashboard shows". `[[ID]]` names another saved login; the ferret's hint lists
  that login too (as a `provider`), with its own recipe, one level deep. A rename rewrites `[[OLD]]` in every recipe
  (which makes every proposal against the old text stale); a delete leaves the name, which then names nothing.
- **Nothing hides in it.** At most 4,000 characters of lines and tabs. Refused: control and format characters,
  every default-ignorable code point (variation selectors, which can smuggle bytes inside one glyph; Hangul fillers),
  private-use and unassigned code points, line and paragraph separators and the blank braille pattern
  (`hidesCharacters`), and the hint's fence markers. A proposal's reason follows the same rule.
- **A recipe never holds a value**, checked twice. On every WRITE (the owner's text, a ferret's proposal and its
  reason, and again on approval) the text goes through the daemon's own redactor: one in which any vault secret,
  saved login or just-typed value is found is refused (`recipe_holds_value`), and a redactor that cannot run refuses
  too. On every READ (the list, the hint route, the ferret's `account_hint`) the recipe and every proposal are masked
  again, so a value kept AFTER a recipe was written reaches nobody; where nothing can mask, no recipe is served.
  Masking does not catch a value shorter than `MIN_SECRET_VALUE_LENGTH`: a short PIN in a recipe is not caught.
- **Who wrote it.** A recipe is the owner's unless it is an auto-applied proposal (`recipeBy: ferret`), which stays
  marked until the owner edits or approves it. The hint fences the recipe between `<<<recipe` and `recipe>>>`, after the
  daemon's facts, and says whose it is: "the owner's steps" or "a ferret's unreviewed steps, NOT the owner's". The
  app shows "Written by a ferret, not reviewed", and shows every recipe as plain text, never rendered Markdown, so a
  recipe loads no image and shows no link unlike its target.
- **The facts** (`observed`) are recorded ONLY by the daemon, from its own looks at a real target while it typed a
  saved account (one tap, or a "Save as"), never from an agent's words, on the **sign-in** it was typed at — the one
  the owner tapped (`signIn`), else the account's sign-in matched to the target — and only at one of that sign-in's
  own places (a web host or a terminal's key). An account picked by hand where it has no sign-in keeps none. Two
  accounts on one host keep their own; the lock reads them together. No route takes a fact: the observer's
  `LoginFactSink.observeSignIn` is the one writer.
  - `masked`: every secret field was a password input, or the terminal had echo off and a recognised program read it.
  - `noEchoAfterSubmit`: 1.5 s and again 5 s after the submit the daemon read what a ferret's read of the target could
    show, and the value was in neither (both looks must be able to tell; one that cannot leaves no fact). For a page: the main frame's visible text, its accessibility snapshot (what
    text fields hold, accessible names) and the document's markup (attributes, hidden text); a page too large to read
    whole answers "cannot tell", never "not there". For a terminal: the screen and 50 rows above it. The value never
    leaves the daemon for this; the look answers yes or no, and what it read is dropped.
  - `navigatedAway`: the page showed a new document within 10 s of the submit.
  - `secondFactor`: `code` (a one-time code input was typed on the same account soon after), `push` (the page waited on
    the sign-in hosts, then left them with no code typed), or `none` (it left at once). Watched for 3 minutes.
  - `tapped`: the fill was the OWNER's own tap from a paired device that went through, on a page that moved on
    unsteered (written beside `navigatedAway`; `false` for one that did not move on). It is never shown to a ferret. Who filled an input maps to
    the observer through one exhaustive table (`observerByOf`: `device`, `host` or `rule`, with no default),
    and only `device` writes this fact, so rule fills and the admin token never count toward a standing
    rule's history.
  - Each fact keeps when it was last seen and how often in a row; one seen the other way starts again at 1. Each
    place keeps the field's **identity** (a digest of its origin, frame, tag, type, name, id and autocomplete; or the
    program for a terminal): when a later delivery finds another identity there, the old facts are dropped.
- **What the ferret could steer is not kept.** The ferret can navigate, click Continue, clear a screen, or close a
  surface and open another under the same name. So the facts from after the submit are dropped when, at any time
  since the request was RAISED, the ferret called any tool that may change a surface of that kind (every tool but the
  read-only ones; `actsOn`), or, for a page, when the session ever ran a page script (a script can arm a page before
  the input). The looks are pinned to the page or terminal that was typed into (by its id): another surface under the
  same name answers "cannot tell". Each after-submit fact is decided at its own moment (the echo once both looks are
  in, the page moving on at the end of its window, the second factor when the page leaves the sign-in hosts), and an
  act after that moment does not undo it. A raise time that cannot be read keeps no after-submit fact. The proposal
  input and the owner's change and approval answers are masked like any read. The facts of the write itself come from
  the input's own observation.
- **The ferret reads both** in `account_hint`, and the agent instruction says to read it before a sign-in.
- **The ferret proposes, the owner decides.** After a sign-in a ferret may call `account_propose` (`signIn`, the
  whole new `recipe`, `why`). It is keyed by the **sign-in**: the older `{ login }` (and `login.propose`) is
  accepted by the same one schema and resolved to that account's **only** sign-in before any check runs; an account
  that signs in at several places is refused ("That account signs in at 2 places; name one as signIn (si*…, si*…)."),
  and one that signs in nowhere too. The audit names the sign-in it resolved to. The proposal waits on that sign-in (three at most;
  a fourth pushes out the oldest and closes its input) and on an agenda item, "Willow proposes a recipe change" with the sentence "Review the sign-in recipe change on github.com. Nothing changes until you approve it." (the place only: agenda text is every ferret's to
  read, so no daemon input names an account's label or username) whose details are FIXED sentences (the place, and where to read the recipe): the changed lines and the ferret's reason are never in the ask, because non-Warden asks pass through ferret reads, and are shown only from the owner-only accounts read below. **The input's generic answer approves nothing.** The item names the proposal (`recipe-proposal`: a sign-in id and a proposal id, kept
  on the item as `askRef` by the daemon's Asks port when it raises the ask; a ferret's own raise cannot carry one), so the Accounts app draws the proposal's own form on it, in the chat's
  agenda and the Inbox: the account and the place, "The ferret says: …" and the WHOLE diff, all read from the owner-only
  `GET /v1/accounts` (masked there, never from the item's text), with **Approve** and **Decline**. The form's Approve sends the
  proposal's **pin** (a SHA-256 the daemon serves beside it, over the sign-in's id, account, place and method, the proposal's id, the
  recipe it was made against and the recipe it proposes) and the daemon refuses an approval whose pin is not the proposal on file
  as the sign-in stands in the very snapshot the approval is applied to (`stale_proposal`, nothing changed), so what is approved is exactly
  what was drawn, at the place it named: moving the sign-in to another place or method after the proposal was drawn refuses the old pin.
  The proposal remembers the full ref of its ask (the board it landed on, a sub-ferret's lands on its lead's, and the id there), and settling it closes that ask alone; a proposal with no stored board closes nothing and is never looked up on the proposer's.
  If the daemon cannot mask the texts it serves none and marks each proposal `unreadable`: the form and Settings say they cannot show the change and offer no Approve (Decline stays), and the daemon refuses to approve it. A proposal made against an older recipe offers Decline only; one
  already answered or pushed out says so. The owner approves or declines there, in Settings › Accounts › the account › the place › Recipe, or with
  `fy account site recipe approve|decline <sign-in> <proposal>` (these two send no pin), through the owner-only
  `POST /v1/accounts/sign-ins/:si/recipe/proposals/:proposalId` (or `/v1/secrets/logins/:id/…`, which finds the
  proposal on whichever of the account's sign-ins holds it; `secrets` configure, a kept `secrets.changed` record).
  An approval is refused (`stale_proposal`) when the recipe changed after the proposal was made, because the owner
  was shown a diff from the older text. Only an owner who turns **auto-apply** on for that ONE sign-in lets a
  proposal apply at once; that is audited (`login-recipe-auto`, with the sign-in) and marked as the ferret's.
  **Every applied change** (an owner edit, an approval, an auto-apply, a clear) bumps that sign-in's
  `recipeVersion`; the same text written again, or clearing no recipe, does not. The counter is kept while there is
  no recipe (nothing shows it then), so a recipe set after a clear never reuses a version: (sign-in, version) names
  one text, ever.
- **A recipe is bound to its exact hosts** (W1-15). Every sign-in keeps `recipeHosts`: the exact origins (scheme, host,
  port; no path, wildcard or parent domain) its recipe's steps may run on, pinned when the sign-in is saved
  (`contract/routes/recipe-hosts.ts`). The machine's own window (W1-14) runs a step only where the page's top-level
  origin AND the document the step acts in are each one of the hosts of the sign-in the step is for (a raise: that
  sign-in's; a press: the cleared chain's), compared as the same string. A redirect to a look-alike, a subdomain not
  listed, another port or scheme, or an origin the browser could not tell stops it with `unexpected host <host>`
  (the sign_in tool says `stopped`, step `run`), before anything is pressed, typed or raised. A moved place never
  widens the hosts. A recipe saved before hosts existed reads them off its place (`placeHosts`, over https); a place
  that is a terminal, or holds a host that is not a plain web host, binds nothing and the summary says
  `recipeNeedsApproval`: its steps stop until hosts are approved. **Adding a host is a loosening**: the owner's own
  write (`recipeHosts` on `PUT`/`POST` of a sign-in) is their approval; a ferret names hosts only on `account_propose`
  (`hosts`), the proposal's pin covers them, the ask shows them, and **auto-apply never applies a proposal that adds a
  host** — it waits for the owner like any other proposal. Declared GAP: no app or `fy` editor sets hosts yet, so a
  recipe that needs approval is bound by approving a ferret's proposal that names them, or over the route.
- **The recipe reads each step (W1-16).** Browsers reads the sign-in page by what each box is FOR and
  answers one `BrowserLoginFacts.step` (`contract/step.ts`, `daemon/challenges/step-reader.ts`; pure): `username`,
  `password`, `login` (both on one page), `code`, `picker`, `consent` or `unknown`. A box is known by its purpose
  (`autocomplete`) first, then its role words (label, `name`, `id`; a code box by the Vault's own `isCodeBox`), never by a
  fixed id; a code split over single-digit boxes is one `code` step. A box it cannot tell, one that reads as two things (a
  phone box is never a username), a sign-up page (a new password), a page that asks for a person (a passkey), a code box next
  to a password box, a consent screen whose asks it could not list, and a page with nothing to read are `unknown`, each with a
  fixed reason and never page text. A picker names the entry for the cleared account only when exactly one entry is it. A
  consent screen's asks are its list items AND the paragraphs beside them (a scope stated in a `<p>` is still asked for), kept
  as normalised lines (a line over 120 characters is kept as its first words plus a digest of its FULL text, so two lines
  that differ only past the cut never match), with the one allow button when exactly one is. **A screen whose list was cut short is
  never compared**: the page reports when it showed more than 20 lines or a line over 2000 characters, and the reader then
  reads `unknown: consent-unread` (a stop and a hand-over). The consent press may land only on the page's own origin or on
  an origin a recipe on that path is bound to, never on one the page's form names alone. **The machine acts on what it reads, and only then**
  (`daemon/lib/recipe-step.ts`, `decideStep`, used by the guide's `next` in `daemon/lib/recovery.ts`): it raises the Vault's
  input request for exactly the boxes the reader proved, only when the reading is confident AND the account holds every field the step
  asks for (a username, a password, a way to make a code); it presses a picker entry only when it is the proved entry for the
  cleared account AND stays on the picker page's own origin; it presses a consent screen's allow button only when no ask is
  outside what the owner approved for that exact origin (`consentExceeds`: nothing approved means the owner decides, a screen
  that asks for MORE stops). Anything else is a stop: the page is handed to the owner and the ferret is told the step and why in
  a fixed sentence (`stop` on the hand-over). After EVERY step the page is read again and, once it shows the site with nothing
  left to do, the run ends there on the identity observer's fresh proof, whatever steps the recipe still lists. Every W1-14
  and W1-15 check stands: the cleared chain, and the exact page and frame origin before any step. **The order seen** (kind
  and exact origin; a consent screen's lines; never a value) is told to Accounts once per stretch of a run
  (`BrowserIdentityGuide.seen`) and filed as a PROPOSAL for the owner on the sign-in whose recipe is bound to that origin
  (`recipeSteps` on the sign-in once approved; `steps` on the proposal): it changes nothing until the owner approves it,
  auto-apply never applies one, and the pin covers it. An order that brings only boxes to type in, with or
  without a length, is not filed: it needs nobody's yes, so only what a consent screen asks makes a proposal. The recorded asks of a consent screen are written only by that approval.
  The proposal (in the app and on the recipe tab) says so in one line, "Approving records these steps: …", with every consent line a
  screen may ask for, so a widened scope is never approved unseen.
- **Page text never writes a recipe.** The daemon never reads a recipe off a page, and nothing a page says becomes a
  fact. A recipe changes only by the owner's edit, the owner's approval, or the owner's per-login auto-apply.
- **GAPs and limits.**
  - **Scopes in `div` / `span` are not read (W1-16 GAP).** The reader lists a consent screen's `li` and `p` text only; a scope drawn in
    a bare `div` or `span` is not in the list, so a screen that asks for more there than the owner saw is not caught by the
    comparison. Declared, not solved: the allow press still needs the cleared chain, an exact origin and a recorded approval.
  - With auto-apply on, a prompt-injected ferret's proposal applies unseen and reaches every later ferret that signs
    in there (or names the login with `[[ID]]`). It is marked and fenced as unreviewed ferret text, audited, and holds
    no value, which is why auto-apply is off by default and per login.
  - The facts are never stronger than the shared admin token: a ferret that calls the person routes without naming
    itself, or drives tmux or the browser from its own shell, is not seen acting. Terminal facts are weaker still: a
    program the ferret placed (a fake `sudo` on its PATH) has the same name, so a terminal's OBSERVED facts are
    information for the ferret and the owner, and never shorten the post-typing lock (only the input's own
    echo-off and recognised-program facts do).
  - The echo look reads the main frame; a value echoed only inside another frame, or transformed on its way to the
    screen, is not recognised. `push` is inferred from timing and hosts, and an owner who types the code by hand on a
    taken-over page is not seen, so it reads as `push`.
  - Any recipe or fact written makes the index unreadable to an older daemon (strict schema): it reads as damaged
    and fails closed.

### The first time: "Save as"

The owner types the value on the input and ticks **Save to Accounts**. An account IS a username and a password, so the
input shows, in this order:

- **Username**, pre-filled only with [who the page is signing in](#who-is-signing-in) (what the ferret typed or chose
  there), and editable. Never another account's username. An input that types a username itself keeps that one instead.
- **Save as a new account** or **Update `<account>`** — an explicit choice, drawn only when the daemon offers an
  account to update (`InputSaved.update`); otherwise one plain line, "Saves as a new account". It **always starts on
  new**: who the page signs in is the ferret's word and may be stale, so writing over a saved password is only ever the
  owner's own pick of Update. The Update choice says "(same username)" only when the page said who it signs in and
  that is the account's own username. Picked, it says plainly "Replaces the saved password of …" and keeps the
  account's own username (read-only). Into an account with no username saved, the owner's Username is kept on it, and
  the input says so before Send: "… has no username saved. This sets its username to b@… and replaces its password."
- **Name** (new only), from the provider and the username: "Google · a@gmail.com" (`suggestedNewAccount`; a fixed
  provider list — Google, Microsoft, an Okta tenant — else the host, `github.com · sam-oss`).
- **More › Name in the terminal** (new only): the account's handle, the name `fy account` uses (`GOOGLE_A`), derived
  from the Name until edited and never one an account already has (`_2`, `_3`…). It is not an environment
  variable; the input never calls it a label or a handle.

The daemon sends `InputSaved.update` — the account the input's primary is chosen as (`chosenSignIn` without the
ferret's hint; two or more and nothing chooses one: none), and **never** when the page is signing in someone that
account is not (another username, or none saved: the owner adds the username in Settings › Accounts first) — and
`newAccount` (the name and terminal name above). The typed username never chooses the account to update. `suggest`
stays for an older app: `update`, else `newAccount`.

The deliver's `save` is enforced twice, before anything is typed and again under the store lock
(`LoginDirectory.saveFields`, which is handed the page's typed username too):

- **No `mode`** (an older app) saves only a NEW account; an `entry` that is an account is refused, nothing typed. A
  `username` is accepted only with a `mode`.
- **`new`** never lands on a terminal name an account has.
- **`update`** only into the account the input offers to update, decided again at Send; never one that is not there,
  never another person (the owner's box or the page naming another username, or the page naming anyone when the
  account has none).
- Each is refused with nothing typed, or, when another input saved first in between, "typed, but not saved" with
  nothing overwritten.
- **Saving needs `secrets.configure`** from a governed device, as every other write to the accounts does; typing a
  saved account needs `secrets.use` ([who may do what](#who-may-do-what)).

- **The save is checked before anything is typed.** A one-time code is never saved (add the 2FA seed in
  Settings instead), and a password shorter than `LOGIN_PASSWORD_MIN_LENGTH` (8, a masking limit, not a
  strength rule) cannot be kept. Either refuses the Send with nothing typed and says to send it unsaved. The app says
  it first, in amber ("Not saved: a saved password is at least 8 characters…"), and its button reads **Send without
  saving**, so a short password is never dropped from the save silently.
- **The value is kept only once it is typed.** A `secret` is saved as the password, a `plain` value as the
  username. Saving to an existing entry keeps its label and adds this target to what it matches (and, for a page, to the login domains it keeps).
- **A failure to keep it never undoes the delivery.** The answer says so in a fixed sentence
  (`saved: { ok: false }`); the owner can save it from Settings.
- **It is recorded as a change to the secret store**: a KEPT `secrets.changed` record (`login-save`) with
  the handle and the field, exactly as `fy secret set` is audited. Never the value.
- **One change at a time, for the whole store.** Every saved login shares the same two files, and a change
  reads both, seals and writes both back whole. Every change — an input's "Save as", a Settings edit, a rename,
  a delete, `fy account` (alias `fy secret entry`) — runs its read, merge and write in one store-wide queue (`LoginStoreLock`), so
  two that overlap both land and every acknowledged secret stays masked. A per-entry or per-session lock would
  not be enough: the files are shared.
- **All or nothing, across a crash.** A change never overwrites a sealed value the index points at. New
  secret values are sealed under **fresh, versioned names** and added beside the old ones; then the index —
  written to a temporary file, synced and renamed into place — is published pointing at them. That rename is
  the one commit point: before it, the entry is entirely the old one (old username, old password, the old
  ciphertext still sealed and still masked); after it, entirely the new one. Ciphertext nothing points at any
  more is swept after the commit and again at boot (`LoginDirectory.sweepUnreferenced`), and stays masked until
  then. The sweep runs only once the booting daemon holds the state home's lock (never while the daemon is
  being assembled, nor for `--check` or `--print-config`), so a second invocation can never sweep a live
  daemon's staged ciphertext. A boot with no committed index sweeps nothing, and neither does one whose index
  names a value the sealed document does not hold: the store is reported as damaged and every value is kept,
  and masked.
- **A username and a password from one input are kept together** (`LoginDirectory.saveFields`, one change), so a
  login input never leaves an entry with half of what was typed. The one-field input saves the one field it has.

### Who is signing in

A ferret types the email itself on a two-step sign-in (it fills every non-secret field), so the password input would
not know whose password it asks for. The daemon keeps who a page is signing in (`TypedIdentities`, memory only), per
**page** — the daemon's own page id, the same one the input target checks an input's facts against — and the host of
the field's document, from the ferret's own acts as the browser saw them:

- a `browser.type` into an **identifier field**: an `input` of type email, or text with `autocomplete` username or
  email; only a text box whose autocomplete says nothing falls back to a name or id like `identifier`, `login`,
  `username`, `email`, `loginfmt`, and never one that names a token, key, code or the like (`identifierFieldHost`;
  never a password field);
- a `browser.fill_form` that put text in exactly ONE such field (and no password field);
- a click on an element that shows exactly one email: an account chooser's tile (`clickedIdentityOf`).

**A missing record is the safe state**, so the record is CLEARED by anything that may change who the page signs in
without the daemon reading who. The browser runtime clears it itself (`BrowserSignInWatch`), whoever acted, so no path
goes around it:

- every act through `POST /v1/ferrets/:ferretId/browser` but a read, a picture or a resize. Who posts it is not known: the
  owner's address bar, Back, Forward and Reload, or a ferret's `fy browser type|click|navigate`;
- a press, a key or text in the **live view** (an account tile the owner clicks in the "pick the account" hand-off),
  for every page of the session. A mouse move, a wheel or a release is not;
- on the agent tools' queue, BEFORE the act: a navigation, typing or filling, a key press that types (Enter, Tab and
  arrows keep it), raw mouse, a drag, a click at a bare point, a dialog answered, and a page script (every page of the
  session);
- after ANY act that failed partway: a fill that typed the email and then broke, an Enter that timed out after the page
  moved.

Only the agent tools put a record back, from what a finished act of the ferret's was seen to do (above). Any act by a
person through the agent tools clears it too, and so does a password delivered into the page (the sign-in moved on). It is also
forgotten when the page is seen on another host, after 15 minutes, and when the session ends. An input raised on the same
page and host reads it **at raise**, through the redactor like the ferret's prompt (a value the redactor would change
is dropped), as `InputSaved.typedUsername`.

It is the **ferret's word (or the page's), never proof**, and it may only take things away:

- **It removes a one-tap, never makes one.** When the account that would be the one-tap (only, default or hint) has
  another username, or none saved, there is **no one-tap**; `differentFrom` names it and the input says "This looks like
  a different account. The page is signing in b@…, not …". The account stays pickable by hand; nothing is ever
  promoted or moved to another account, and a username matching a by-hand or second account chooses nothing.
- **It removes an Update**: the account it is not is never offered or accepted for one (above).
- **It pre-fills the Username under Save as**, which the owner reads ("What the ferret typed on the page. Check it is
  right.") and can change, and names a new account.
- **When it is unknown**, the one-tap says whose password it types: the account's username, or "no username saved".
- **The app's title** names the input's account only from the secrets-gated accounts listing (`GET /v1/accounts`,
  `secrets.use`), and says the typed name as what it is: "… needs a password, signing in b@… as typed on the page". A
  device without `secrets.use` sees the place-only title, and gets no `saved` at all from the input routes (it names
  accounts and people). The **agenda** text (title, ask, prompt) names no account or person, ever (secrev-1261 L4).

Honest limits: an input restored after a daemon restart has no typed username (it was in memory), so its one-tap is
decided as before. A navigation the page makes by itself on the same host (no ferret act) does not clear the record;
the delivered password, the next ferret act and the 15 minutes do. A typed username does not stop a
standing-rule fill; those are already pinned to the sign-in the owner approved.

### The next time: one tap

When a ferret raises a request, the daemon works out the target's **key** from what **it** observed:
`program@host` for a terminal (the foreground program and this machine's short name, or the destination
for `ssh`, `scp` and `sftp`), or the web host for a page. A **sign-in** whose place has that key **exactly**
(`signInMatches`: a site's login domains, a terminal's `tool@host`) is **matched**, and its account is offered with
the sign-in's id (`offer.signIn`). The input's primary action, **"Use saved <label>"**, is the one sign-in
`chosenSignIn` picks among the matched ones (`offer.primary`, with `offer.why`: `ferret`, `project`, `folder`,
`site` or `only`); see [Accounts and sign-ins](#accounts-and-sign-ins-data-model). Two or more matched and nothing
chose one: no offer is the primary. Offers come primary first, then the other matched ones by label, then the
accounts that may be picked by hand.

- **The tap is the permission.** Nothing is typed until the owner taps. Every rule of a delivery applies
  unchanged: owner only (twice), the `deliveryId`, the target re-observed and compared, the tmux guard, one
  hex write, the risk flag. The value is opened **inside the daemon**, after every check that
  can refuse without typing, and goes only into that write.
- **A saved value never passes through the app.** The input sends the entry's handle (and the offer's `signIn`);
  the daemon resolves it. **The input's rules are the daemon's, not only the app's list**: at Send it draws the offers
  again (`savedForFields`, over the fields the owner did not type) and refuses (`bad_request`), before anything is
  opened or typed, an account that is not offered there now (a provider on a page that signs in through it, a 2FA
  code from an account that does not sign in here), and a `signIn` that is not that offer's matched sign-in: one of
  another account (the same answer whether it is another account's or none), one of this account at another place,
  or any with an account picked by hand. The value always comes from the account; the sign-in says where the facts
  of the write go.
- **Which field it fills** follows the request: the password for a `secret`, the 2FA code for a `code`
  (or `private`) request, the username for a `plain` one. An entry that does not hold that field is not offered.
- **A mismatch is never the primary.** A look-alike program, another host or another site is not matched. An
  account that holds the field stays **selectable by hand** ("Use another account…"), because the owner may know
  better — except a one-time code (a code belongs to the sign-in it is for), any account on a page whose sign-in
  goes through a provider, and a provider account anywhere it is not matched ([above](#how-it-signs-in-and-where)).
  A hand pick keeps no facts.
- **An account saved for ANOTHER site is a second step** (`elsewhere`, place keys only: `office.okta.com`,
  `sudo@studio-box`; EMPTY for an account that signs in nowhere). "Choose another account" lists first ONLY the accounts
  that sign in at THIS site; an account whose sign-ins are all elsewhere, or that has none, is behind "Use an account
  from another site…", each saying "signs in at …" or "not linked to a site", after the others and never the primary or
  a one-tap, even as the only account on the input. A sign-in that is only FOR this site (its `match`) is not elsewhere.
  The place keys are names, so they leave the daemon only inside `saved`, which a caller without `secrets.use` never
  gets. An older daemon sends no `elsewhere`: its input keeps the one list. "Only account here" is said only when the
  one-tap truly is the only account that signs in here: an input whose `primary` says `only` beside another matched
  account draws no one-tap and no such line, and asks "Pick one" instead.
- **The ferret may hint** (`secretHint` / `secret_hint`, a handle or a `si_…`): a hint naming a matched sign-in
  makes it the primary ("Ferret chose this", `why: ferret`); one naming anything else is only tagged "the ferret
  suggested this", never promoted, and the agent's answer is the same whether the account exists. Nothing a hint or
  a default does types anything: the owner's tap is the permission.
- **The agent learns `source: saved`** from the delivery and nothing else: not the handle, not the label, not the
  value. What it may know beforehand is the [hint](#the-ferrets-hint-account_hint): metadata, never a value.

### Codes Ferretry makes

A code input is titled by the owner's 2FA key and offers **"Use code from Ferretry"** once per key whose seed this
machine holds. The tap is the permission, as for a password; what follows is where the daemon may type the code.

- **The title** is `factorAskWords` over the keys of the account the daemon matched, by the place and each code key's
  kind ("One-time code for github.com, by SMS", "One-time code for github.com, by SMS or authenticator app"), cut to
  60 characters: never a key's label, digits or address, which are the owner's words and often the username. The account is the
  one `chosenSignIn` picks among the sign-ins matched here, whatever fields they hold, so the title is the same
  whether a seed is held. A raise's `factor` names one of that account's keys; one of any other account, or no key
  at all, is ignored and the title is as if none was named. Two matched accounts and nothing to choose: "Needs a
  code". The ferret's words are never in the title (only the owner's labels and plain facts).
- **The buttons** are `offer.codes` on the MATCHED offer that fills the code: each key with a seed, by id and label,
  one that worked first, then one never tried, then one that did not (`checked`), newest first. The app shows
  `LOGIN_ONE_FACTOR_WARNING` under every one: "Password and code both come from this machine: together they are
  one factor."
- **Where it may go** (`codeTargetProblem`), decided from what the daemon saw, at the input and again at the write:
  a page on https, a field the browser reported visible and uncovered, in the page's own frame; a terminal's one
  prompt, whose `tool@host` key (a proved program in line mode) the sign-in matched. Matching is exact, so a
  look-alike origin, a subdomain, another port, another program or another ssh host offers nothing. Anything else
  and the input **offers no code at all** (the owner types it), and a deliver for one is refused.
- **The deliver** names the account (`entry`), its sign-in and the key (`factor`, absent: the first button). The
  daemon refuses it with `bad_request` and nothing opened or typed when: the key is not one of that offer's
  buttons (another account's, one with no seed, no key at all), the account is not offered there (**never a hand
  pick**: "Use another account…" never makes a code), the input has no code field, the target may not take one (the
  list above), or the code field now looks like a password (R0b's upgrade wins).
- **Never returned.** The code is made inside the vault (`fill(account, 'totp', now, { factor })`) and handed only to
  the write. `input.delivered` records `source: saved`, the account and the key's id (`factor`); no result, wait,
  journal event, agenda item, push or log line has a field that could hold the code.
- **Checked by use.** After ANY submitted code (one Ferretry made, or one the owner typed into an input that is all
  codes), the observer looks on its own (`LoginObserver.codeTyped`): a page that loads a new document within 10 s, or a
  terminal whose cursor line at 10 s is not the same prompt again, went through; a page that stayed, or the same prompt
  again, did not. For a code Ferretry made it is kept on the key (`verified`, "working" / "didn't work"); it orders the
  buttons and grants nothing. Nothing is kept when the daemon cannot tell, or when the ferret acted on that kind of
  surface after the write (or ever ran a page script).
- **A code the site rejects is never sent again (W1-18).** The old request stays `delivered`: it never types a second
  time, and a repeat of its `deliveryId` answers the first outcome. The value is NOT unmasked: whatever was masked from
  the ferret's reads stays masked for its normal window, because the page or the terminal may still show the code and a
  "rejected" verdict is only a guess (an accepted code on a page that loads no new document reads as rejected). The owner
  is asked for ONE fresh code on a NEW request (a new id, a new input) that starts "The last code was not accepted: send
  a new one.", with the same title. The ferret is told the new input's id in a message of its own (a send id apart from
  the one told when the old input ended, so neither is dropped as a repeat). Only for an input that is all codes, while
  nothing else waits on that target and the target is still there; otherwise the ferret is told to read the target and
  raise again. **The third rejection for one PLACE inside ten minutes asks for nothing.** The place is what the daemon
  saw (a page's host, a terminal's `program@host`; a terminal with no proved program counts as
  `unproved-terminal@<this machine>`, never the name the ferret gave it), and codes Ferretry made and codes the owner
  typed count together. The owner is handed the page on the agenda ("Ferretry stopped asking for codes for <place> after
  3 rejected codes in 10 minutes. Take the page to finish signing in."), the ferret is told to raise no more, and a new
  code request for that place is refused with that sentence (no input is raised) until the ten minutes since its first
  counted rejection have passed. The count holds times only, in memory (a daemon restart clears it). Not yet: the stop's
  picture for the owner (W1-17), and reading an error message on the page (only "the page stayed" is seen). **Declared
  limit:** a single-page sign-in that accepts a code without loading a new document within 10 s reads as "not
  accepted": it raises one spurious fresh input and counts toward the stop. **While a place is stopped, EVERY raise at it
  is refused** with the stop sentence, whatever sensitivity the ferret names (a code box it calls a `secret`, or a `code`
  whose prompt says "password", is the same place), and the refusal comes straight after the look at the target: no
  projection, no picture, no input raised. A raise at a different place still works. **Declared limit:** the place is the exact
  host (a page) or `program@argv-host` (a terminal), so `www.example.com` and `example.com`, or `ssh alias` and
  `ssh user@ip`, count and stop separately for the same account.
- **Use it now.** A seed saved with a passkey from an open code input (the stage's `request`, from a paired device)
  types the new key's first code into that input at once, through the same deliver and every check above, as that
  device, against the input as it was when the seed was staged (an input redrawn since types nothing, as a tap on it
  would not); `TwoFactorSeedSaved.typed` says whether it was typed. A save staged from the machine or a ferret's token
  (`fy account factor add --totp`, confirmed on an agenda item that says nothing about typing) never types anything.

**In the app.** A code input's title is the daemon's `factorAskWords` text, not the ferret's. Each key with a seed
is its own "Use code from Ferretry · <label>" button, with the one-factor line under them; a tap sends the entry, its
sign-in and the key; the same buttons draw for an account under "Choose another account". The title and the panel
follow the input's FIELDS (a field the daemon upgraded to a secret gets neither, whatever the input says it is). An input
whose page matches an account's sign-in offers **"Set up automatic codes"** (collapsed), also for an account with no
key yet, which gets no offer: the app matches the input's `saved.match` against the account's sign-ins the way the
daemon checks a stage. The panel has a masked field
for the seed or `otpauth://` link (`autocomplete="new-password"` and the password-manager ignore attributes, so a
browser never offers to save it), what the app read from it, the `LOGIN_TOTP_WARNING` tick, a second tick when
the keys disagree with a code already shown, and a passkey bound to the staged key (`add-2fa-key`, the stage id is
the step-up subject; the prompt names the account from the daemon's own list: "save automatic codes to GitHub ·
sam-oss"). Both ticks start off and Save stays disabled until they are ticked; the second tick is taken back whenever
the key or the account changes. The seed is staged once, the field is emptied the moment it is sent (and when the page is
hidden or the panel closes), and the commit carries no body. A dismissed passkey drops the stage and saves nothing.
The panel needs a daemon that reports `accounts.2fa-keys.1` and `accounts.signins.1`; Settings › Accounts › an account › 2FA keys mounts this same panel (the stage and the passkey are asked here and nowhere else, see [the Accounts screen](secrets.md#the-accounts-screen)), with no input to answer (`request` is left off the stage).

### 2FA seeds (opt-in, per entry)

An entry may keep a TOTP seed (RFC 6238; SHA-1, 6 digits and 30 seconds unless the setup page says otherwise).
The daemon makes the current code when the owner taps Use on a `code` (or `private`) request and types it into the
observed field; the seed never leaves the use boundary, and **no tool, result or route returns** the code it made. Its
text is masked from text reads for the redaction window (a code the owner typed is not); the ferret may still see it
on screen. It is **off by default**, and adding one requires an
explicit confirmation of this sentence (`LOGIN_TOTP_WARNING`), shown in the app and the CLI:

> Keeping the password and the 2FA key in the same place means one compromise of this machine's vault
> defeats both factors.

That sentence is about **keeping** the key. A code ticked on a standing rule says
`AUTOMATED_CODE_WARNING` instead, the same sentence on both: "Ferretry types the password and the 2FA code, so a ferret
it fills for has both factors."

### Managing them

Settings › Accounts (the former "Saved logins") and `fy account` (`fy secret entry …` is a hidden alias for one release) list entries (never values).
`fy account ls|add|edit|rename|rm|merge|apart|look-alike|hint` work on the account; `site ls|add|edit|rm` on its sign-ins (the
place by `--domain`/`--for`, or `--tool`/`--host`/`--dest`; the method by `--method`, `--via`, `--sso-name`) with
`site recipe show|set|clear|approve|decline`; `default set|rm` pick the account for a site, project or folder; and
`factor ls|add|rm` the 2FA keys (`add --totp` stages a seed and waits for the passkey in the app; `--authenticator`,
`--sms`, `--email`, `--push`, `--security-key` hold no value). Values are typed into a masked field or read from the TTY with
echo off; never a flag. **Every write is a person route**: a ferret's call is answered `403 owner_only`, `fy` says so and tries
no other credential. A daemon without the `/v1/accounts*` routes answers `404 unknown_route` and `fy` says to run `fy update`.
`fy account factor add --totp` makes the same owner-only read (`GET /v1/accounts`) before it shows the warning or asks for the key, so a refused caller never gets a seed prompt, and the typed key is dropped as soon as the stage request is answered, not held through the passkey wait.
At the machine, `fy input answer <^A7> --account <ACCOUNT>` answers a waiting input with an account (only its name is
sent, and the daemon types it), and
`--save-as <ACCOUNT> [--label <text>]` keeps the value you type as an account. When the daemon matched an account to
the input, `fy input answer` says so: "an account matches: GITHUB (GitHub) (answer with --account GITHUB)".

### A sign-in is one request: what holds the values

One sign-in on a page is ONE request that changes what it asks (username, password, code); the ferret waits on one id.
The Vault holds what the owner types for it in `SignInHolder` (`daemon/lib/sign-in-run/holder.ts`), in memory, and nowhere else:

- **Bound at birth** to one ferret, one page id and that page's lifetime, and every value is bound to the exact address it
  was taken for (the one the request showed when the owner pressed Send). `use` types a value only when the caller names this page, this
  lifetime and that same address, as the same string: another subdomain, another port or `http` for `https` is `elsewhere`,
  nothing is typed and every value not typed yet is let go. `keep` hands each value to the save WITH its address, and a
  username only if it was typed. It is on no disk, in no journal, event or audit line, and no list shows it.
- **No getter.** A value leaves only through a callback the holder itself runs: `use` (to type it into a field the Vault
  checked, ONCE; it is marked used BEFORE the write, so a second `use` answers "nothing here") or `keep` (to the daemon's own
  save, ONCE, then everything is gone). A used username or password may still be saved but is never typed again; a code is
  gone the moment it is used. What a callback throws is not passed on, because it may carry the text; a `use` whose write threw lets the value go like a refused one, for it may stand half typed anywhere. The holder prints as
  `[held values]` through `JSON.stringify`, `util.inspect` and template text.
- **Masked first.** `take` masks a password and a code in every read (`EphemeralValues.hold`, the longest window) before
  anything is typed, so a read that races the write already hides it. The mask outlives the holder: the page may still show
  a typed password after the sign-in ended. **A username is not masked**, as no plain value is: the mask works in every
  session and a short username would blank out the middle of ordinary words in every ferret for an hour.
- **Gone** at `refused` (the site did not take it: not typed again, not saved), `drop` (the end, a failure, Stop, a
  restart) and **15 minutes after the first value** (`SIGN_IN_HOLD_SECONDS`), checked by the injected clock at every call and
  by the injected timer. A code from an app waits **30 seconds** (`SIGN_IN_APP_CODE_SECONDS`) for its page; an older one
  answers only `too_old` and that one field is asked again.

### A sign-in is one request: the run

`VaultSignInRun` (`daemon/lib/sign-in-run/run.ts`) is the Vault's half of `SignInRun`, and `SignInRuns`
(`daemon/lib/sign-in-run/runs.ts`) is the input service's side of it: opening, the owner's press, the tab and how the request
ends. Browsers decides which step a page is at and whether it moved on; the run decides whether a value fits.

- **Opening** (`VaultApi.openSignIn`) refuses with a sentence, and raises nothing, when saved sign-ins are off, the ferret has a
  run that has not ended, a page script ever ran on the site or runs now, a saved account signs in at this address (a store that
  cannot be read counts as one), the page is not on the shared profile, or the first step's boxes are not ones the Vault would
  type into (`fitOf`). Browsers then raises today's request. A run that has ended, with only its Save question open, does not
  count as the ferret's open sign-in. It counts as one of the ferret's pending requests and one of its raises in the hour.
- **Look first.** Every `step` starts with the daemon's own look at the page (`InputTargetPort.observe`, never the step that
  was handed in earlier). A page that is not the run's page, lifetime and address answers `moved`, types nothing and keeps the
  values. A box in a frame of ANOTHER address **stops** the sign-in with a fixed sentence and lets go of every value not typed.
  What the Vault will not type into (a captcha on the page, a box it cannot see or tell, a password aimed at a code or a payment
  box) answers `by_hand`: nothing is typed, nothing held stays, and the sign-in goes on with the owner doing that step on the
  tab. A box that is only covered (a banner, below the edge of the screen) is typed into.
- **A page script on ANY address.** The sign-in goes over several addresses, so the script lookup is made for the address of the
  step at the start of every step and again right before the write (inside the holder's one spend); a script there stops it.
- **One write.** The values of a step go into ONE `type` with submit, handed over by `SignInHolder.spendAll` and typed only at
  the address each value was taken for (the one the request showed when the owner pressed Send). A write the target refused before the
  first key (`target_changed`, `target_gone`, `guard_refused`) answers `moved` and the values are held and unused again;
  `uncertain` counts as typed. A write that has begun is finished and written down first, and is answered `typed`, whatever
  was called meanwhile; the later call waits for it.
- **A code with a box for each character** (`code_1` to `code_n`) is one box in the request, one character into each box, in one
  write. A code of another length is refused with "The site asks for n digits." and nothing is taken.
- **A step seen again is the site beginning again.** A step (address and kind) that was typed earlier in this run and comes
  again, not only as the very last one, means the site said no: everything typed from that step on is refused and let go (also
  for saving), the request and the way are cut back to it and its row says so, and it counts as one refusal. Three refusals stop the
  sign-in. A later call of the run (a step, a person step, `yours`, the end) takes the place of a waiting one, which answers
  `moved`; that is never a refusal.
- **A step the owner did by hand** (`person`) lets go of every value not typed yet: nothing held is typed any more without asking anew.
- **The tab** is frozen (reads open, writes refused) from the first question and **closed** to every act but the owner's from the first
  typed value, and open in the same moment as every end. At the start of every `step` and `person` it is closed again if a
  value was ever typed, else frozen again; only `yours` and an end open it. `yours` gives it back only once the page reports
  that no typed secret stands in it (the typed nodes are emptied or gone), wakes the ferret's wait and makes its view read that it
  must look or press, for as long as the tab is open to it.
- **Taking a step back and a write that broke off.** `withdraw()` takes back a waiting `step`: it settles once that call has its
  answer (`typed` if its write had begun, else `moved`), so a page that moved while a slow site was still typing never turns a
  sign-in that worked into one that did not. A write that threw may have left a value half typed in the page: for the TAB it counts
  as typed (closed, and cleared before the tab goes back), not for the way and not for the Save. `yours` also lets go of what is
  held and not yet typed, as a person step does.
- **A stop empties the boxes first.** At `stopped`, `unclear` and every end the Vault makes itself, the values are let go first and the
  page is asked, once, to empty the nodes this run typed into (the same clear `yours` tries), for 2 seconds at most; the tab then opens
  whatever it answered, and the ferret's waiting call is answered after it. `worked` clears nothing: the page has moved on.
- **A stop while the way is kept.** An end that comes after `end('worked')` and before the Save question settles the request as the
  Vault's own end, and the question never opens.
- **Where it is kept.** A sign-in's record is written to `input-sign-in-requests/`, a folder of its own beside
  `input-requests/` and `input-set-requests/`: a release that does not know the `sign-in` target reads only the older two, and a
  file it cannot read in either fails the whole Vault closed. Nothing of a sign-in is in either of them, nor in the journal's
  event or the audit detail (a free-form name there), so a step back leaves every other request in place and only this folder unread.
- **The end.** `worked` with a typed password opens the Save question (the ferret already reads `delivered` and is told nothing
  of the question); anything else ends the request. `unclear` offers no Save and keeps no way. The way kept is the steps that were
  typed plus the person steps, as names only. The run's own stop settles `over` like the other Vault ends.

### A sign-in is one request: a known way

The way Accounts kept for a start (`input.saved`, the `way` members) lets the next sign-in there ask for everything at once.
`daemon/lib/sign-in-run/known-way.ts` decides; `VaultSignInRun` applies it, and nothing in it holds or returns a value.

- **When it asks at once.** At the first step the run reads the way of its start. It asks at once only when the page's step IS the
  way's first step (the same origin string and the same kind), the way is a valid one for this start, and `askedAtOnce(way.steps)`
  answers (two boxes or more, no box twice). Anything else is exactly the step by step of before. A code is a box of the first question only
  when the owner said it comes from an app; an email or SMS code is asked at its own page, and so is a code nobody said anything of.
  Nothing after a step the owner does by hand (a phone or person step) is asked at once either: a way of username, code from the app, person,
  password asks the first two boxes, and the password at its own page.
- **The request.** `mode: 'all'`; the steps of the way stand as `now` and `next` (then `done`), each with its own address; the fields are
  the asked boxes, with the role as their id. One press takes every value, each for the address of ITS OWN step (never the page the
  owner pressed Send on); a code from an app starts its 30 seconds then. A press that does not carry every box takes none.
- **Typed only at its own step.** Each later step the drive hands in goes through today's checks in today's order (look, script,
  fit); only then is the held value typed, and only when this step is the next one of the way, or one further on (a step that never
  came is skipped, the site asked for less). What is held for a step that never came is let go at the end, whatever the owner
  decides about saving.
- **Anything else leaves the way.** Another address (a subdomain, a port, `http` for `https`), another kind, a step the way does
  not have or has earlier, a captcha or a box the Vault will not type into, the tab handed back to the ferret: nothing is typed, every
  value not typed yet is let go, the request says `changed` and goes to `mode: 'steps'`, and it is asked step by step from there. A person's step
  the way HAS lets go of what is held too (nothing is typed after a person's step) but does not say `changed`. A box in a frame from
  elsewhere and a page script stop the sign-in, as before.
- **A step again** is the site's no, as before: what belongs to it is let go and asked as typed boxes with `problem: 'refused'`, never typed
  twice, and what was held for the steps after it is let go as well.
- **An old app code.** A code from an app that waited more than 30 seconds at its page is asked again, alone, with `problem: 'too_old'`.
  A split code (one box for each character) of another length than its boxes cannot be known before its page: it is let go there and
  asked again at that step, with no problem word.
- **The end.** The way that was SEEN is kept, as before, so a second account with other steps replaces it and the next time is step by
  step from where it differs. The Save question shows no step ahead.
- **"Save for next time, if the sign-in works"** (`keepIfWorked: true` on the deliver). Taken only on the one press that answers every box of the
  known way at once, and it carries every box (and no `entry`); on any other deliver, and on any request that is not a sign-in, it is
  refused (`bad_request`) and nothing is taken. The ROUTE needs the same right as the Save answer (`secrets.configure`: refused before,
  the fresh proof spent after, exactly as for `save`), so without it nothing at all is taken. The mark stays: only the first press sets it, and
  a later press (an email code, on any device) neither sets nor loses it; the save is written down in the name of whoever ticked.
  At the end `worked`, if the way was never left, the site refused nothing, no ferret pressed a button and the sign-in landed where it began,
  the account is kept by the same save as the Save answer's, once, and the request ends with no question. In every other case the question
  opens as before, and it opens when no username was typed and ANY saved account signs in at that address, and when the list of accounts
  cannot be read. The mark only ever makes a NEW account: the list is read again right before the save, and the save is of the mode `new`
  alone, so an account there now is never changed. It never saves at `unclear`, `stopped`, the time, a stop or a restart. When the save the
  owner ticked does not work the values are gone and nothing can be asked again, so the request stays open only to be read: phase `save`,
  the same offer with `failed: true` and `askCodeFrom: false`, kept in memory like the Save question. The Save answer `save` finds no question
  there; `not_now`, the time or a stop closes it. The ferret already reads `delivered`.

### A sign-in is one request: a saved account, one press

`sign_in` may name ONE saved sign-in of the machine for the page (`ask.signIn`, its id and never a value). `daemon/lib/sign-in-run/runs.ts`
checks it against the account list itself: a password sign-in on a page, not through another account, that signs in where the run
begins, whose account holds a password. If not, the run does not open (a fixed sentence) and nothing is raised. With no `ask.signIn` a site
a saved account signs in to opens no run, as before.

- **The offer.** The request carries `saved` (the account's handle, label, username and whether it makes codes) at every question, never a
  value. A caller without `secrets.use` reads none of it, nor the username of the Save question: it sees plain boxes and may type. A
  ferret reads the state and one sentence only, before the end and after it.
- **The press** is a deliver with `entry` alone and no field, no mark. It covers EXACTLY the steps the request shows then that are not done
  (address and kind), each once, in this run. Nothing is read at the press: at each covered step, after every check of a typed step and right
  before the one write, the Vault reads the value from the account for THAT address, holds it masked and uses it once. Never earlier,
  never between steps. The step's address must be one the sign-in signs in at; any other is asked as typed boxes.
- **A step the press did not cover** (another address, another kind, one more) asks again, with the account offered, and is never typed by itself.
  A code the account cannot make is a box at its step.
- **Refused or gone.** A saved value the site refused is never offered again in this run: that step is asked as typed boxes with
  `problem: 'refused'`, and a password the owner types that works opens today's question (it updates the account). The account is read again
  at each step: removed, no longer signing in there, or a read that fails (its text goes nowhere) stops the reading, lets go of what that
  read took, and asks typed boxes with `problem: 'saved_unusable'`.
- **No kept way: a way GUESSED.** An account Ferretry has never signed in with has no kept way, and one press per page would be more than one
  press. When no kept way makes a plan, the account is the one `sign_in` chose and it is usable at the page's own address, the run asks ONCE for
  the steps a site usually has, all at that address: a username page is followed by its password (and by the code from the app when the
  account makes one); a login page only by that code, and only if the account makes one (else it is one press already); any other first step
  guesses nothing. The guess goes through the same plan as a kept way, so the press covers exactly the rows shown and each value is read
  right before its write, at that address alone: a password page at another address is asked anew. A site that does not follow a guess
  has not changed, so the request says no `changed`; a code page that never came ends the sign-in `worked` as ever. A guess is never kept:
  the kept way holds only what was typed. Typing instead of pressing asks the same boxes with one Send. Where the account cannot be used
  here, or there is none, it is step by step as before.
- **The end.** A sign-in done with the saved account alone asks nothing. It reports `signedIn` as a save does, and the audit names the
  account and the ferret as a saved delivery does. The owner may still type instead of pressing, which is today's run.

### A sign-in is one request: the Save question

`POST /v1/ferrets/:ferretId/input-requests/:requestId/save`, beside `deliver`, owner only, body `SignInSaveBodySchema`
(`choice: save | not_now`, an optional account name, an optional `codeFrom`), answer `SignInSaveResultSchema`. `save` needs
`secrets.configure` (the passkey step-up from a remote device) like a deliver's `save`; `not_now` needs no more than seeing the request.

- **What is kept.** The holder hands the typed username and password to the saved logins ONCE and everything is gone, kept or
  not. A password under the minimum length, or a username that is not one sane line, is never offered (the same rules as any save).
  The account is saved as "Ask first": nothing approves a use in advance.
- **New or update.** An account of the same username that already signs in at the password's address is updated; anything else is
  a new account (its CLI name made from the address and the username, taken names skipped; its label the owner's, else the offered one).
- **A saved value is used only where it was typed.** The account signs in at the address the password was typed at. It signs in at
  the username's address too ONLY when Browsers says every address a value was typed at is one site
  (`end('worked', { oneSite: true })`, by its list of public endings; a second update that adds the place and no value). A name
  typed at a shop and a password typed at a sign-in company are not one site: the company's password is not offered at the shop,
  and the question names the password's address for both values. If the first save works and the second cannot be added, the
  answer is "Saved, but only for <address>." and the records are written. The store matches by host and port, so the scheme is not
  part of what is kept (https, or http on this machine only): a declared gap.
- **The words.** A new account says "Saved. Ferretry will ask you before it signs in with it."; an account that was there says
  "The password of <name> was changed."
- **Nothing is kept twice.** The answer closes the question. "Not now", the 15 minutes running out (the Save question closes with
  the sign-in) or a closed request say "Nothing was saved."; a second answer, or one after the end, finds no question and is refused.
  `codeFrom` is kept with the way for its typed code steps whether or not the account is saved.
- **The page is signed in, and Accounts is told.** After a save went through, for a run that ENDED AS WORKED, the Vault reports once for
  each host the save covers (two when every address is one site, one when the username's address could not be added) that the page
  is signed in there: `{ kind: 'signed-in', account, page, lifetime, host, at }`, names and times only, through the same hook as a
  saved fill (`noticed`), never through `pageNoticed`. `at` is the moment the run ended, and Accounts takes the report up to
  16 minutes later (the Save question stands as long as the run's 15-minute hold, and one minute for the clocks): the run has
  already proved the sign-in, so nothing waits for a page that moves. Accounts gives the account's sign-ins that cover the host the
  edge in the page's own profile (a pair the owner had forgotten is asked about as with a saved fill), so the ferret's next
  `sign_in` for that site in that profile answers "signed in". A run that ended unclear or stopped, "Not now" and a refused save send
  nothing; a provider that refuses the report changes nothing for the owner.
- **The record.** Each field kept is one `secrets.changed` record (`login-save`, names and ids only).
- **A computer's own password is never saved.** On a terminal request whose proved program is `sudo`, `su`, `doas`, `ssh` (and
  `scp`, `sftp`, `cryptsetup`, `veracrypt`, `fdesetup`), a deliver that asks to save is refused with one fixed sentence and
  types nothing. What was made by hand in Accounts stays, and a saved one still fills.

### Accounts and sign-ins (data model)

> **The store, the daemon's side of the input and the app's Accounts screen have landed.** The shapes are in
> `packages/plugins/accounts/contract/routes/accounts.ts`; the store and the `/v1/accounts*` routes are in
> [secrets](secrets.md#accounts-and-sign-ins-the-store). The input's offers, a deliver's `signIn`, the facts, the
> lock, `account_hint` and `account_propose` read sign-ins ([one tap](#the-next-time-one-tap)). The app reads
> `primary`/`why` whenever the daemon sends them (a one-tap is the daemon's `primary` only) and sends a deliver's `signIn` whenever the offer it answers carries one (only a daemon that understands sign-ins sends such an offer, so no feature name gates it); the daemon reports `accounts.signins.1` now that the Accounts screen exists, and that name only chooses between that screen and the older saved-logins one. The project, folder and site defaults are `config/account-defaults.yaml` ([config files](config-files.md#default-accounts)); the daemon feeds them to the input and to `account_hint`, and the input says which one chose ([which account is first](#which-account-is-first-and-why)).

An account and its sign-ins are separate:

- An **account** is one identity: label, **plain** username, its **secret** password, and its 2FA keys (an
  opt-in 2FA seed among them), sealed exactly as today. Its handle is the saved login's handle
  (`GITHUB_SAM_OSS`, still `[[GITHUB_SAM_OSS]]` in a recipe) and its immutable key is the saved login's `L…`
  key, so **no sealed name changes**.
- A **sign-in** is how that account signs in at **one place**: a website (its login domains, plus the hosts it
  is for) or a terminal tool (`sudo@studio-box`, `ssh@build.example.com`). It holds the method, the provider it
  goes `via`, the recipe (with a `recipeVersion`), what the daemon observed there and the ferrets' proposals. Its
  id is `si_` and 16 hex digits and never changes.

Same site, two accounts: two sign-ins. Same account, two places: two sign-ins.

**Matching does not change.** A sign-in's keys (`placeKeys`) are byte-identical to the target key the daemon
derives today: a page's host against a site's login domains, `program@host` (`ssh@<destination>`) for a
terminal. What a site is _for_ never matches a page. Matching is exact: no look-alike, parent domain, other
program or other ssh destination.

The index keeps its rules on every read: each sign-in's account exists, one account never has two sign-ins at
the same place, `via` names another account that signs in on a site and never goes round in a circle.

**Which account an input offers first** (`chosenSignIn`) is decided **only among the sign-ins the daemon matched**:
the ferret's `secretHint` (a handle or a `si_…`), then the session's project default, then (an Unfiled session)
its folder default, then the site default ([`config/account-defaults.yaml`](config-files.md#default-accounts): only the owner sets a line; the daemon feeds these lines to the input and to `account_hint`), then the only matched one.
Two or more matched and nothing chose one: **no one-tap primary**, the owner picks ("Pick one: 2 accounts sign
in here"). A hint or a default naming an account with no matched sign-in is ignored. None of them types
anything: **the tap is still the permission.** A line that would choose two matched sign-ins at once chooses
neither, so the answer never depends on list order.

#### Which account is first, and why

The daemon builds the order from **what it knows about the asking session, never from a field the ferret sends**
(`SessionSignInContext`, `lib/secrets/sign-in-context.ts`). It is used by BOTH the input's offers (every
`savedForFields` call: the offers and `InputSaved.suggest`) and BOTH `account_hint` paths (the agent tool and the
`/v1/accounts/hint` route), so both come from one function (`chosenSignIn`). They do not look at quite the same sign-ins: the input narrows to accounts that hold the field it asks for, while the hint deliberately looks at every matched sign-in, so that "only" does not reveal which accounts have no password. An input can therefore say "Only account here" while the hint shows no default:

- **The project** is the board project of the session, `projectOf(sessionId)`, resolved from the credential-derived
  actor (`peer:<id>`), never a query or a body field. It is named only when it is a registered project; a name two
  projects share is matched by id only (`nameIsUnique`).
- **The folder** is the working directory the daemon recorded for the session (already a real path, resolved when the
  session was created), and only for a session on the **Unfiled** board. It counts only while it is still its own real
  path: a folder a ferret has since swapped for a symlink to another folder earns no folder default (a filed session answers to its project). A `~/…` folder line expands against the real home.
- **Honest limit:** the project is the board's stamp, and an Unfiled ferret can influence it (a `.git` it writes in
  its folder lets `fy task new` adopt a registered project), so the label is only as trustworthy as that stamp.
  It still only orders sign-ins the daemon matched, and the owner's tap is still the permission. Closing it is a follow-up.
- **Anything unreadable is left out**, and the input falls to the next rule. A line that names an account with no
  sign-in matched here promotes nothing.
- **A site line also matches a site's `match` hosts** (what the account is for), both when a line is written (a 409
  `no_sign_in_here` is refused only if the account has no sign-in at the key or its `match` hosts) and in the status
  warning.

The owner reads it as one quiet line under the one-tap button: **"Ferret chose this"**, **"Default for ferretry"**,
**"Default for this folder"**, **"Default for app.clickup.com"**, **"Only account here"**; with two or more accounts and
nothing chosen: **"Pick one: N accounts sign in here"** over one button per account. The offer carries `primary`/`why`
(and `project`), and the input's `saved.project` names the project the daemon resolved.

**One tap is the daemon's `primary` and nothing else.** The app never takes "the first matched offer": an offer
without `primary` (an older daemon, or nothing chosen) is a button to pick by hand, and an input with no `primary`
anywhere keeps the typing field. After the owner **hand-taps** a matched account in a project, a quiet **"Always use
for <project>"** offers to write `projects.<project>.<place>: <account>` with `PUT /v1/accounts/defaults` (the owner's
route: a ferret is refused, a paired device asks the passkey, and the line is [in effect at once](secrets.md#accounts-and-sign-ins-the-store) as the owner's own act, not held).

`account_hint` answers one line per sign-in, with the sign-in id to propose against. It never says which
secret fields an account holds, nor its 2FA parameters, seal names, auto-apply or proposals. It lists an account's
2FA keys by kind and label only.

#### 2FA keys

> The shapes are in `accounts.ts` and `two-factor.ts`. The store and its routes — adding, relabelling and removing
> a key, and saving a seed with a passkey bound to that save — are built ([secrets: 2FA keys](secrets.md#2fa-keys)),
> and so is the daemon's side of the code inputs ([Codes Ferretry makes](#codes-ferretry-makes)); the app draws them and a daemon reports `accounts.2fa-keys.1`, so the app sends a `factor` and shows the keys under Settings › Accounts.

**An account is a username, a password and a list of 2FA keys** (`factors`, at most 8). Each key has an id
(`tf_` and 12 hex digits, never shown to people), a kind, a label **the owner wrote** ("Okta Verify on Pixel",
"Phone ••42") and a few plain facts:

| Kind           | Holds a value?                                                    | Plain facts                                              |
| -------------- | ----------------------------------------------------------------- | -------------------------------------------------------- |
| `totp`         | **only when the owner saved its seed** (sealed, as a password is) | code parameters, issuer and account name, checked by use |
| `sms`          | never                                                             | the last 2 to 4 digits (`••42`), never a whole number    |
| `email`        | never                                                             | where the code arrives                                   |
| `push`         | never                                                             | the app (Okta Verify, Microsoft Authenticator, Duo…)     |
| `security-key` | never                                                             | none                                                     |

A `totp` key with a seed is **automatic**: Ferretry makes its codes. Without one, it is an authenticator only
the owner holds, and they type its codes. At most 4 keys per account hold a seed.

The index keeps these rules on every read, so a hand-edited file is damaged, never half-trusted:

- a key's id is unique in the **whole** index, and its label within its account (case-folded);
- a seed's seal is a `…_TOTP_…` name under **this account's own key**, so it can never point at another
  account's secret or at a password;
- no sealed name appears twice in the index, whether a password's or a key's;
- a `totp` key keeps its code parameters exactly when it keeps a seed, and only a key with a seed is checked
  by use.

`sealedNamesOf(account)` lists every sealed name an account points at: its password's, each key's seed, each sealed
extra field, each recovery code and a private note ([kinds](#kinds-of-account)). A sweep of the sealed document must keep everything it lists.
**A sweep that skipped the keys would delete every saved seed.**

**What each reader sees:**

- **The owner** (`AccountSummary.factors`): each key without its seal, plus `automatic`. `fields.totp` and
  `totp` stay for one release, for an app from before 2FA keys.
- **A ferret** (`account_hint`): each key's id, kind and label, **nothing else**. A `totp` key reads the same
  whether Ferretry holds its seed or the owner does, so two accounts that differ only by a seed give
  byte-identical hints. The hint line reads `2FA: 'Okta Verify on Pixel' (push) [tf_…], 'Phone ••42' (sms) [tf_…]`.
  A ferret can tell which 2FA kinds an account has; it never learns whether a key holds a seed.

**A code input's title** comes from the keys (`factorAskWords`). The daemon's is agenda text, which every ferret and a
device without `secrets.use` reads, so it names the place and the keys' kinds alone ("One-time code for github.com, by
SMS or authenticator app"; with no code key, "One-time code for github.com"): never the account's label, its username,
a key's label, its digits or the address an email key goes to, which is often the username (secrev-1329a L6). The
app's input names the keys in the owner's words ("Code sent to ••42 (SMS)", "Code from Authenticator app") and the
account ("One-time code for GitHub · sam-oss") from the accounts it reads. A raise may name the key with `factor`. Like `secretHint`, it is a hint: it is used
only if it is a key of the matched account, and otherwise ignored ([Codes Ferretry makes](#codes-ferretry-makes)).

**Saving a seed** takes one field: a base32 key (spaces fine) or an `otpauth://totp/…` link. `parseTotpInput` is
the one parser, run by the app for instant feedback and again by the daemon, which has the final say. It refuses
each of these with its own fixed sentence, and **never repeats any part of the input**:

- an `otpauth://hotp` link (counter-based codes);
- any other `otpauth` type, or an `otpauth-migration://` export;
- an algorithm other than SHA1, SHA256 or SHA512;
- digits other than 6 to 8, or a period outside 15 to 120 seconds;
- a missing or malformed secret, or a setting named twice;
- a label whose issuer contradicts the `issuer` setting;
- hidden characters or a broken %-escape;
- anything over 2,048 bytes.

`factorMismatch` warns when the key says it is for another account. The issuer must match the account label,
or a label of a host its sign-ins name. The account name must match the username, or be an email whose local
part is the username. If either differs, the owner sees: "This key says it is for Okta · bob@x.com, but you're
saving it to GitHub · sam-oss." The daemon refuses the save unless the owner ticked "save it here anyway".

**The passkey is asked every time, even at the machine.** `add-2fa-key` is a step-up act that **every**
caller must prove, the admin token on loopback included (the others are `approve-paste-rule` and `approve-sign-in-rule` for a standing sign-in rule). Its proof is bound to the one staged save:
`StepUpOptionsRequest.subject` is the stage (`st_…`), and the challenge carries
`addTwoFactorKeySubject(accountKey, stage)`. A proof for one save can never commit another.

#### Approve on your phone

> **The app draws it.** The agenda shows the input only for a daemon that reports `input.phone-approval.1`
> (`DAEMON_FEATURES.phoneApproval`); an older daemon refuses `push: true` and the app shows nothing.
> The Accounts app draws it (`packages/plugins/accounts/app/features/sign-in-approval/`) and decides what it shows in
> that feature's `lib/` module. It is drawn in the Requests modal (see above), under the line naming the ferret, the
> account and the site; the ask page shows its words and a button that opens the modal.

A sign-in that waits for a push the owner approves on their phone has its own input, a `PhoneApproval`. It is
not an input request, because nothing is typed.

**How a ferret asks.** `browser_request_input` or `terminal_request_input` with `push: true` and no prompt. No
new tool: the MCP list stays under its byte budget. A page call names no element: the daemon reads only the provider's
own challenge view (see below). It may also pass `secretHint`, `factor` and `waitSeconds`. The answer is a `pa_…` id. The ferret
waits with `input_wait` on that id and is told `waiting`, `moved-on` (with `secondFactor: 'push'` when the daemon
kept that fact), `timed-out`, `refused` or `gone`. It is never told the number.

**How a ferret knows to.** Three places say it, each in one sentence, so a ferret need not have a `push` 2FA key on the
account to find it: the fixed-layer prompt ("Phone prompt (tap Yes, a number): request_input push: true"), the `push`
flag's own MCP description ("Approve on your phone"), and `account_hint`'s result (`ACCOUNT_HINT_PHONE`, appended whether or
not a sign-in is saved). Without it a ferret polled Google's own phone-number prompt with `browser_read` for about two
minutes and the owner saw no number on an input; with it the input and its high-priority push are raised in seconds.

**Nothing of the ferret's is shown.** The raise (`PhoneApprovalRaise`) names only:

- where: a page or a terminal;
- an `element` field the schema still carries for the wire. **The daemon ignores it**: see "Never where the ferret
  points" below;
- optionally, the account and the push key, as hints;
- how long to wait: 30 to 300 seconds, 2 minutes by default.

It has no prompt, message, label or number field, and it is strict, so an extra field is refused.

The account, site, time and number on the input all come from the daemon. `phoneApprovalWords` builds the input,
the agenda subject and the push from the approval's own fields, and from nothing else:

- **Input:** "Approve on your phone" · "ClickUp · a@gmail.com" · "ClickUp via Okta on company.okta.com" · "Tap 42
  on your phone" (Duo: "Enter 123456 in Duo Mobile").
- **Push** (owner ruling 17 Dec 2026, which reverses !A171): one plain line, "A ferret needs your approval", the same
  for every Request. No ferret, account, site or number is on the lock screen, and there are no action buttons: a push
  reaches every subscribed device, one without `secrets.use` included (secrev-1329a L7), and the owner can only tap it.
  The number, the place and the account are on the page the tap opens ([notifications](notifications.md#what-a-push-says)).
- **Agenda title and why:** never the number, and never the account's label, its provider or the username: the
  ferret and the place alone ("Willow needs a phone approval", "Approve only if you expected a sign-in on company.okta.com.", the whole place in the first detail), because agenda text is every ferret's to
  read. The input names the account from the approval, read on a person's route. It is a plain `info` item with a
  `phoneApproval` ref, so an older app shows it as an info input.
- **Asked:** "Asked 14:02 by lizzette", from the approval's own `raisedAt` and `agentName`.
- **A number is the daemon's read, nothing else:** a number marked as pointed at by a ferret draws as no number, and
  the number is dropped when the approval can no longer be read, after it expires, and the moment the input shows a
  different approval.
- **No number:** the input says why ("A ferret scripted this page, so Ferretry won't read a number from it.").
- **A sign-in Ferretry does not know:** the input says so, and where ("a sign-in Ferretry doesn't know, on
  login.microsoftonline.com"), so an unexpected push is easy to refuse.
- **Every input** ends with: "Never use a number a ferret tells you."

**Which sign-in it is.** The daemon matches the page's host, or the terminal's `program@host`, as an input does. The
ferret's hint only orders among the matched sign-ins. One more case: when the hint names a sign-in whose `via` chain
signs in at this host, the input names that sign-in. On ClickUp's Okta page, a hint of `CLICKUP` reads "ClickUp via
Okta on company.okta.com". A hint that reaches nothing here is ignored. The account's push key is named when the
ferret's `factor` is one of its push keys, or when it has exactly one.

**The number comes only from the page, past three gates.** The browser reads it (`push-number.ts`, in the page's own
queue). The daemon believes it only when all of these hold:

1. **Where.** The page is https, with no port, on a login domain of the matched sign-in or of a sign-in its `via`
   chain reaches, or on a fixed identity-provider host: `login.microsoftonline.com`, `login.live.com`,
   `accounts.google.com`, `*.okta.com`, `*.oktapreview.com`, `*.okta-emea.com` or `*.duosecurity.com`. This is
   what keeps an adversary-in-the-middle proxy's page off the input: it shows the real number of the attacker's
   sign-in. A provider's number must also be on that provider's own host, so a Microsoft number is believed only on
   Microsoft's two hosts. Okta's widget gives a number off Okta's own hosts only on an organisation's **custom Okta
   domain**: a login domain of a provider sign-in that the matched sign-in reaches through its `via` chain. A domain
   of the matched sign-in itself never qualifies, since a site the ferret can write pages on could carry the widget's
   markup (secrev-1244 R1). And it must be **the host the approval was raised on**: a page that moves to another host,
   even another tenant on the same identity provider, shows no number (`numberMissing: 'origin'`).
2. **Not steered.** No page script ran in this session (`browser.eval`). Otherwise the input says
   `numberMissing: 'scripted'`.
3. **What.** The number is in a provider's own challenge view: Okta's Identity Engine widget (Gen2 and Gen3),
   Microsoft Entra's `#idRichContext_DisplaySign`, Google's challenge page, or Duo's Verified Push code, and that
   provider's view is what the document is. It must be visible, not editable, in the main frame, and exactly 1 to 3
   digits to tap (3 to 6 to type into Duo Mobile). The document must be the same before and after the read. English
   pages only: another language reads as no number.

**Never where the ferret points** (secrev-1244 H1). An earlier design let a ferret name the element showing the
number. It is gone: a page may echo back text the ferret typed, and Okta shows the username it was given in a
visible element no one can type into. A ferret steered by an attacker could type the attacker's number as the
username and point at the echo. So the daemon reads only a recognised provider view. When it finds none, the input
says it couldn't read a number and offers View the page. The raise's `element` field and the `pointed` number source
stay in the protocol for the wire only: no daemon reads the one or produces the other.

**While it waits**, the daemon looks at the page every second. When the document changes, the number is cleared, and
only a number read in the new document shows. **After the ferret acts on its pages** (any browser tool that changes a
page: navigate, click, type, press, a script), a new document's number is never shown: the input says
`numberMissing: 'steered'`. Only a number from the page the owner's sign-in reached on its own counts, so a ferret
cannot restart challenges until the input matches an attacker's push (secrev-1244 R2). The page the approval was raised
on is still read. A new number pushes again, under the same tag, at most four pushes per
approval. A ferret may have two approvals waiting and raise ten an hour, and one page or terminal holds one at a time.

**A terminal never shows a number.** A ferret can print any text into its own pane, so a terminal input always
reads `numberMissing: 'terminal'` and sends the owner to the terminal.

**Success is observed, never claimed.** `moved-on` is set only by the daemon, when it sees the sign-in move on:

- **A page:** a new document that is no longer the challenge. That is another host that is not an identity
  provider's, or the same host once a provider's challenge view gives way to a page with none (Microsoft's "Stay
  signed in?", but also a provider's own "denied" or "expired" view, which Ferretry cannot yet tell apart). Only the
  first, a page that left the identity providers, keeps `secondFactor: 'push'` on the sign-in and tells the ferret
  so. The input only ever says "The page moved on.", never that the sign-in went through.
- **A terminal:** its prompt line or its program changed.

There is no "I approved" button and no route that sets it. When the ferret acted on that kind of surface since the
raise, or ran a page script, the move still ends the input. But the daemon keeps no `secondFactor: 'push'` fact on
the sign-in, and does not tell the ferret one: the move may be the ferret's own.

**How it ends.**

| State       | When                                                           | The input's note                                        |
| ----------- | -------------------------------------------------------------- | ------------------------------------------------------- |
| `moved-on`  | the daemon saw the page move on                                | "The page moved on."                                    |
| `refused`   | the owner tapped **Not me — stop**; the ferret is told to stop | "You said this was not you. Deny it on your phone too." |
| `timed-out` | its wait ran out                                               | "Nothing happened in time: the ferret can ask again."   |
| `gone`      | the page or terminal closed, or its name is another one now    | "The page or terminal closed."                          |

An approval lives in RAM. A restart ends it: at start, the daemon closes every input that still presents one.

**The owner's routes** (owner only, like every input route; an agent is refused before anything is read):
`GET /v1/phone-approvals` (the ones waiting), `GET /v1/ferrets/:ferretId/phone-approvals/:approvalId` (one, for
its input) and `POST /v1/ferrets/:ferretId/phone-approvals/:approvalId/refuse` ("Not me"). Answering the agenda
input itself is refused (`use_input_form`). They are `terminal.use` routes, and an approval names an account, its
username and the account it signs in via: a caller without `secrets.use` gets each approval **without** `account`,
`username` and `via`, as an input comes without `saved`. Only the daemon raises an input with the `phoneApproval` ref: the agenda's
add route has no field for it, so a ferret's own "Approve on your phone" note draws as a plain note.

**The security log** records `phone-approval.raised`, `phone-approval.refused` and `phone-approval.settled`. Each
names the account, the sign-in, the site, the ferret, where the number came from or why there was none, and how it
ended. **It never records the number.**

**The input** is drawn ONLY from a daemon-raised `phoneApproval` ref, never from a ferret's words. The number is large,
with a direction line from the daemon's words ("Tap 42 on your phone", "Enter 123 in Duo Mobile"); the site, account
and ferret are the daemon's facts. With no number (`numberMissing`) it says so, offers "View the page" and says
"Never use a number a ferret tells you": there is no path that shows a number a ferret supplied. A steered sign-in
and a terminal each have their own state, and "Not me — stop" calls the refuse route. A settled approval says how it
ended (moved on, timed out, refused, gone) and stops asking.

**The push** is high priority inside the code inputs' caps. It goes out once, at the raise (a new number sends no
second one), is held no longer than the input has left, and is of kind `request`, under the tag `pa-<id>`
([notifications](notifications.md#high-priority)).

**Declared GAPs.**

- **The recognisers are pinned from reconstructed fixtures, not live captures**
  (`packages/daemon/tests/fixtures/push/`). Okta's are built from the open-source sign-in widget. Microsoft's element
  id comes from public reports. Google's and Duo's have no public markup and rest on the plan's description. Each
  fixture says so. Replace them with scrubbed captures of real tenants.
- **The browser profile is shared, the "scripted" gate is per session** (secrev-1244 L3). Every ferret's pages share
  the machine's agent sign-ins, cookies and site storage. Gate 2 asks only whether THIS session ran a page script, so
  another session's script on the same identity-provider origin could arm site storage a later page renders. The
  recognisers read fixed provider elements, so this is not known to be exploitable, but the gate is not
  machine-wide.
- **A tenant host is anyone's.** `*.okta.com` and `*.duosecurity.com` are tenants that anyone can create. A sign-in
  Ferretry doesn't know may show a number there, and the input names that host so the owner can judge it.
- **No "denied" auto-close yet.** A sign-in the owner denies on the phone ends `timed-out` (or `moved-on`, if the
  page leaves the challenge), not `refused`.

While it waits, the ferret is told only the state and, once the sign-in moved on, `secondFactor: 'push'`
(`PhoneApprovalAgentView`). It is **never told the number**.

<a id="pre-approved-fills-the-shared-matcher"></a>

### Pre-approved fills: the shared matcher

> **Task plans are gone** (owner ruling 17 Dec 2026: "A grant covers what a plan pre-approved"). A ferret asks to sign in
> with the [just-in-time grant](#the-just-in-time-grant) and the [account switch](#the-account-switch); the only source
> of a fill in advance left in this section is the [standing rule](#standing-rule-fills-a-sign-in-the-owner-approved-for-any-ferret),
> which goes with W1-12. Any plan a machine still held is ignored (a leftover ask is closed, a leftover paste rule is
> dropped when the rules file is read) and named once in the log.

A standing rule the owner approved, with a passkey, is a **grant**: a
permission to fill ONE sign-in without a tap. The ferret still raises `browser_request_input` or
`terminal_request_input` as usual; when a grant covers the input, Ferretry fills it itself and closes the input.

**One shared matcher** (`packages/daemon/src/lib/sign-in-grants/`) decides, on what the daemon saw. It runs at the
raise, on the raise's facts, and again at the write, on the facts looked at before typing. Every check must hold,
or nothing is typed:

| #       | Check                                                                                                                                                                                                                                                                                         | Miss                                                                                                 |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| 1       | The grant is in force: not expired, not stopped (uses are row 9)                                                                                                                                                                                                                              | `expired` · `other-session` · `stopped` · `used-up`                                                  |
| 2       | The sign-in still exists, is still a password sign-in of its own, and still belongs to the account (its immutable key)                                                                                                                                                                        | `sign-in-gone`                                                                                       |
| 3       | Its login domains (or `tool@host`) are those pinned at approval                                                                                                                                                                                                                               | `place-changed` (stops the line)                                                                     |
| 4       | Its recipe version is the one pinned                                                                                                                                                                                                                                                          | `recipe-changed` (stops the line)                                                                    |
| 5       | The target's key is one of the pinned keys **exactly**: no parent domain, no look-alike, never a site's `match` host                                                                                                                                                                          | `not-here`                                                                                           |
| 6       | Every field is a role the line covers; `private` never; a code needs the code tick; one username and one password at most                                                                                                                                                                     | `field-not-covered` · `code-not-ticked`                                                              |
| 7       | The ferret's `secretHint`, if any, names this sign-in or its account (it can only prevent)                                                                                                                                                                                                    | `ferret-named-another`                                                                               |
| 8       | The account holds every value it must type (username, password, an automatic 2FA key)                                                                                                                                                                                                         | `account-lacks-field`                                                                                |
| 9       | A use left, or a later step of the open attempt typing a role it has not typed; at most 10 fills an hour of one sign-in, 30 an hour per session                                                                                                                                               | `used-up` · `rate`                                                                                   |
| 10–16   | A page: `https:` (not merely secure), every field in the page's own origin, the password a visible, uncovered `<input type=password>`, every other field visible and uncovered, no human check, **no page script the ferret ever ran in this session**, a code field the daemon may type into | `not-https` · `frame` · `password-field` · `field-hidden` · `challenge` · `scripted` · `code-target` |
| 10t–12t | A terminal: the program PROVED by the kernel, line mode, echo off, a known secret reader; every process of the foreground group setuid root, and the tool `sudo`, `su` or `doas`; one field, the password                                                                                     | `not-proved` · `not-system` · `field-not-covered`                                                    |
| 17      | The form's identity is one the sign-in has history with (for a password), and the one the first fill of this field set pinned                                                                                                                                                                 | `form-changed` (stops the line)                                                                      |

- **The form is pinned per field set** (`username`, `password`, `password+username`, `totp`): a two-step sign-in
  shows a different form at each step. A rule fills only forms the owner's own taps have history with (row 17 below).
- **What is typed** is what a tap types: the account's username and password, opened inside the use boundary after
  every check that can refuse, and a code Ferretry makes only when the rule's code tick was approved. Enter is
  pressed unless the ferret raised the input with `submit: 'agent'`. Nothing is held from the ferret after the write,
  as for a tap ([no lock after an answer](#no-lock-after-an-answer)); only the field's cleanup deadline applies.
- **Uses are spent synchronously** (`SignInGrantLedger`), inside the session lock, counting fills still in flight,
  so two raises can't both spend a grant's last use. **One use is one sign-in attempt, and each role is typed once per
  use.** An attempt records the roles it typed; a later step within three minutes that types only roles it has not
  typed continues on the same use. So a username page, a password page and a code page are ONE use, and a two-step
  sign-in works with the default of 1. A role already typed needs a new use: a second password (a "confirm your
  password" form) is never typed on the use the sign-in spent. A write that typed nothing gives the use back; an
  uncertain one spends it. With several grants for one sign-in, the one that expires first is used first.
- **A revoke stops a fill in flight.** The write re-reads the grant after its last look, and asks whether it is still
  held synchronously, again inside the target's own turn (the page's queue, right before arming and right before the
  first key; the terminal's guarded write): a grant revoked, expired or stopped while the fill looked or waited its turn
  types nothing. What is left is the worker's own round trip between that check and the keystroke.
- **A miss is the usual input.** Nothing is typed, the input stays for the owner, and the owner's view of the request
  carries `preapproval: { by: 'rule', rule, revision, outcome: 'did-not-apply', reason }`; the app draws one line from
  `grantMissLineFor`. The ferret is told nothing: a ferret can read its own session's agenda, and a reason like
  `account-lacks-field` would say which secret fields an account holds.
- **The input says so.** The owner's input carries the miss line above its fields, and `not-here` has none.
- **A filled input closes at once**, in a tap fill's words. It is raised **quiet**: it does not buzz the owner's phone ([notifications](notifications.md)).
- **A password left in a field is emptied, and the grant stops.** Before a grant types a password into a page, the
  browser arms (its own `inputArm` call) a `pagehide` listener in an isolated world that empties every password
  input when the page is hidden (the back/forward cache would otherwise keep the value). A worker that refuses the
  call (one from before it) types nothing. The write takes no hold on the page: shortly before the field's cleanup
  deadline (five seconds submitted, 120 seconds unsubmitted; see [no lock after an answer](#no-lock-after-an-answer)) the daemon
  asks the browser whether a typed field still holds ANY value (same document, node still connected). It sends only which nodes, never a value. A field that holds one is emptied,
  whatever it holds (a character added during the hold changes nothing), and the grant stops (`did-not-move-on`). A
  node DevTools says is gone, an empty field or another document is `moved`; any other failure is `unknown`, which
  stops the grant too (nothing is held from the ferret either way). The agent
  browser runs with the back/forward cache off, so a page never comes back with its old heap; the `pagehide` arm is
  defence in depth. A single-page app that swapped the form has moved on once the node is gone. Terminals need
  none: a line-mode prompt consumes the line. A write that could not say whether it typed (`uncertain`: the
  password may have landed) gets the same submitted/unsubmitted cleanup deadline, and stops the grant at once (`did-not-move-on`).

### Standing rule fills: a sign-in the owner approved for any ferret

An older rule for one project asks once before it can fill for newly started ferrets of that project. The Request names
the site and project; until you answer and confirm Allow with your passkey, the ordinary sign-in request still asks each
time. Allow signs the same rule again, with the same fields, pins, limits and end date. If less than an hour remains,
renew it in Accounts instead; renewal gives it a new end date. No is kept for that revision: Accounts says “Asks each
time for new ferrets of <project>” and offers “Allow it” to open the same passkey step later. An unanswered Request lasts
15 minutes and can be asked again only a day after it expires. One Request is shared across devices and ferrets; the
first answer wins. New project approvals explicitly say “for every ferret of <project>” and sign `projectFill: true` in
the rule body. No unsigned list can allow a fill. Session rules, any-ferret rules and saved project secrets keep their
existing behavior. Newly approved project rules live in their own file. For those rules: if you go back to an older
version, saved sign-in rules ask again until you update. Rules left in the original file stay readable by that version.

Both files keep format 1. A start, load, sweep or read moves nothing. A counted use keeps its ordinary usage write in
the rule’s own file. An approval writes the newly signed project rule before removing its older copy; a restart sees
only the higher revision. Revoke, narrowing and codes-off remove any stale old copy first. Damage in one file leaves
the other file’s rules available. A write that would replace damaged data asks the adapter to preserve it first; this
build cannot copy it through the kernel state port, so that write refuses and the damaged original stays untouched.

If an older build made a different rule for the same sign-in, its original-file rule wins here. The same precedence
keeps the merged store within 64 rules. A log line names each project-file rule left out; the next rule-file write
removes that omitted copy before changing the original file, so revoking its winner cannot expose it after a crash.
Two cross-version limits remain: making and revoking a rule entirely on the older build can expose the project file's
rule again here; damage to an original file holding a later rule can leave the project's older rule in force until the
original file is readable again. An older build cannot record those decisions in the project file it does not know.

> **Needs `sign-in-rules.1`, which this build reports** now that the app draws the rule sheet and its inputs (R3c-6). A
> daemon that did not report it would leave every sign-in a rule would cover as a normal input (invariant 32). How a rule
> is made, pinned, suspended and revoked is [secrets › Standing sign-in rules](secrets.md#standing-sign-in-rules).

A **standing rule** is one owner-signed permission for Ferretry to fill ONE sign-in, for any ferret unless the owner
narrowed its scope, until it expires: a page sign-in for at most 90 days, or sudo, su or doas in a terminal for at most 7
(below). It is read through the matcher above, the same write and ONE
ledger (`sign-in-grants/rules.ts`, `source.ts`). Every check in the table above holds for a rule, plus these:

| #   | Check (a standing rule only)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Miss                                                                                           |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| 1   | Not suspended, revoked or expired; its uses are row 9 (a rule may have no cap)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `suspended` · `expired` · `used-up`                                                            |
| 1b  | Its scope covers the session: any ferret (the default; sub-ferrets too), exactly one session (never its children), or the sessions STAMPED with one board project (never a project read from a folder, never Unfiled)                                                                                                                                                                                                                                                                                                                                                                                          | `out-of-scope` (no suspension)                                                                 |
| 2b  | The account's handle and username are the ones approved                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | `account-changed` (suspends)                                                                   |
| 8   | The account's 2FA keys are as approved (any change), and a code comes only from the key the rule PINNED, still one Ferretry makes codes for; never the first key by `verified` order, which a ferret can steer                                                                                                                                                                                                                                                                                                                                                                                                 | `factor-changed` (suspends)                                                                    |
| 9   | A code-only step types only as the NEXT STEP of the sign-in whose password this rule typed: the same session, the same tab, the same place (the daemon-observed host), on a document that tab navigated to since, within three minutes, with no act of the ferret on its pages in between                                                                                                                                                                                                                                                                                                                      | `code-without-sign-in`                                                                         |
| 15b | No page script ran on any of its login domains since it was approved, in ANY session (the machine-wide taint below)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | `scripted-origin` (suspends)                                                                   |
| 17  | EVERY field set it fills is a form the sign-in has history with: the owner's own taps (a terminal rule needs them; a page rule pins none) or, on a page, a form the owner said yes to on its picture (W1-12c). A rule never pins a new form: a page form outside both **asks once, on the machine's picture** (`form-unseen`, no suspension); a terminal one outside the history misses (`form-changed` suspends, `no-history` asks). One exception: a lone code box (field set exactly `totp`, one field, the code ticked) outside the history fills ONLY as row 9's join, pins nothing and starts no attempt | `form-unseen` (asks, once) · `form-changed` (a terminal: suspends) · `no-history` (a terminal) |
| —   | Right before the second match, its stored passkey proof is checked again offline against the registry, and its pinned facts against the accounts now                                                                                                                                                                                                                                                                                                                                                                                                                                                           | `proof-invalid` or the drift's reason (suspends)                                               |

- **Checked twice, then once more with nothing awaited.** The matcher runs at the raise and again at the write; before
  the second run the rule's proof and pinned facts are re-checked (a registry or account store that can't be read
  fills nothing and suspends nothing). The last check before typing (`held()`, asked again as `proceed()` inside the
  page's queue, or right before a terminal's guarded tmux write) is synchronous: the rule service still says its proof
  and facts checked out (`verified`, false while any check is pending or a suspension is being written), the rule is
  still in force at that revision, still covers every role being typed (a narrowing that dropped the code stops a
  code), its scope covers the session, no agent script is running anywhere, and, for a page rule, no page script ran
  on its places since. A revoke, a suspension or a narrowing that lands while the fill looked or waited its turn types
  nothing, and the use is given back.
- **One use, per session.** An attempt belongs to one session: another ferret's code step never joins it, and two
  ferrets signing in at once each spend their own use. A use is counted in memory the moment it is spent and written
  to the rule's record after the fill (a crash in between leaves one use uncounted).
- **The machine-wide script taint.** A rule fills for every ferret, in one shared browser profile, for weeks, so ferret
  A's script on github.com could plant what github.com's own code reads when ferret B's fill types. Every
  `browser_eval`, from any caller, taints three hosts: the one the page is on right before the script (read from the
  live page inside its queue), the ORIGIN OF THE WORLD THE SCRIPT ACTUALLY RAN IN (read by DevTools on that same world,
  in evaluations of their own before and after the agent's code, and trusted only when both agree; never from anything
  the agent's evaluation returns, which its source could forge: the page may move between the look and the world being
  made), and the one it left the page on. Each is tainted in memory at once, then every rule pinned to it is
  suspended on disk, so it outlasts a restart. While any agent script is running, NO rule fills anywhere, so nothing
  lands before the world's origin is known. A host that can't be read (an opaque origin, `about:blank` read from its
  address, a worker too old to report one) taints EVERY page rule, and so does a script that ran and then failed. A
  terminal rule is no page's: its key is never a host, and no page script reaches the tmux pane it types into. Only
  `browser_eval` is seen: a ferret editing the browser profile on disk, or an extension, is outside it.
- **The clear suspends.** A password left in its field at the cleanup deadline (`cleared`), or a clear that can't tell
  (`unknown`), suspends the rule (`did-not-move-on`), exactly as it stops any grant. A write that could not say whether it
  typed (`uncertain`) gets the same submitted/unsubmitted cleanup deadline, and suspends the rule at once.
- **What the ferret is told.** On a fill: "Filled under a rule the owner approved in advance." and `source: saved`,
  never the rule or the account. On a miss: **nothing at all**. Its view, its words and its agenda item are
  byte-identical to a sign-in no rule was ever about (no "didn't apply" note, no context line), and so are the states
  it can read while the rule is tried: until the request really ends it reads the input as it stood when the fill began
  (never `delivering`), so a late refusal looks the same as an input nobody answered yet. **Timing is not equal:** a raise a
  rule was tried on, and missed, does more work before it answers (the accounts are read, the miss is audited, the input
  is made to buzz), so a ferret that measures how long its raises take could tell that some rule is about that sign-in.
  It learns nothing more (not which account, not why), and it is accepted. A grant fill that finds the target changed
  is a miss: it neither redraws the input nor counts a failed check, because nobody tapped anything. **Declared (R4):**
  the session's event log (`GET /v1/events` socket from that ferret's cursor, readable by any ferret) is not frozen like the view. A rule
  attempt that reaches the write journals `surface.input_delivering`
  before its last `held()` check, because nothing may be awaited between that check and the write; a miss there
  journals the request pending again. So a ferret that reads the event log could tell that a
  fill was tried, as it could from the timing, and nothing more. A suspension raises no input in the ferret's session: the owner sees it in Settings, on the input's reason
  line and in the audit.
- **What the owner reads.** The request carries `preapproval: { by: 'rule', rule, revision, outcome, reason }`, and the
  input's line comes from `grantMissLineFor` ("Your standing rule for this sign-in didn't apply: … The rule is suspended
  until you approve it again." for a miss that suspends), and a fill's from `grantFilledLineFor` ("Filled under your
  standing sign-in rule on github.com."). The agenda item a rule filled closes in the words a tap fill closes with
  ("Input request delivered."): every ferret can read every session's agenda, so naming the rule there would let ferrets
  list which places have one. It is raised quiet, and a miss buzzes once, with no edit to the input
  ([notifications](notifications.md)).
- **Terminal rules: sudo, su or doas only** (owner decision !A197). A rule's signed `surface` is `page` or `terminal`.
  A terminal rule is pinned to exactly one `sudo@host`, `su@host` or `doas@host`, types the password alone, lasts a
  day unless the owner says otherwise and a week at most, and is drawn red as root. It fills only where every terminal
  check of the table above holds, the same rows a pre-approved terminal fill passes (10t–12t): the program PROVED by the
  kernel ([who reads the terminal](#who-reads-the-terminal)), every process of the foreground group setuid root, line
  mode, echo off, a known secret reader, the proved tool and this machine exactly the pinned key, one password field;
  and row 17, the prompt the owner's own taps have history with. Then the guarded write: `proceed()` is asked right
  before the tmux `if-shell` guard (pane pid, foreground command, cursor row, pane alive), so a revoke landing there
  types nothing. Under a rule the password goes in without Enter, and Enter follows only once the kernel proves again
  that the same setuid process leads the foreground group; a reader that changed, or a write the guard refused after a
  matching look, types nothing more and suspends the rule (`program-changed`). A program swapped in between the last
  kernel check and the typing can still read the password once; the rule then suspends, so it cannot be retried under
  that approval ([secrets › Terminal rules](secrets.md#terminal-rules-sudo-su-or-doas)). Terminal rules fill only while
  the daemon reports `sign-in-rules-terminal.1`, which this build does (owner decision !A226, the risk accepted in
  [secrets › Terminal rules](secrets.md#terminal-rules-sudo-su-or-doas)), and only beside `sign-in-rules.1`. A program the kernel did not prove has no key at all: a shell that renamed itself `sudo` makes no rule
  even be tried, and the input is a plain one. A setuid sudo with echo on, a prompt not proved to ask for secrets, or a
  sudo not running setuid root (`not-proved`, `not-system`) types nothing and suspends nothing. Any other program
  (ssh, npm, passwd) can never have a rule (`tool-not-covered`). Its history is the owner's own taps into a proved
  setuid sudo, su or doas ([secrets › What can have a rule](secrets.md#what-can-have-a-rule)), and a miss leaves the
  ferret's view byte-identical to sudo with no rule, as for a page.
- **A ferret cannot suggest one (W1-12b).** `account_propose` takes a recipe and/or a browser identity only; a `preapprove`
  field is refused as an unknown key. A website account's one automatic fill is its switch, and a ferret never asks for it.
- **Audited, never a value.** `input.delivered` carries `by: 'rule'`, `signInRule` and `revision` beside the sign-in,
  the account handle and the 2FA key id; a miss is `input.requested` with `preapproval: 'did-not-apply'`, the rule and
  `because`. Each suspension is `sign-in-rule-suspended` with its reason.

What it does NOT do, said plainly:

- **A rule checks where the password goes, not why.**
- **A refusal that lands in the last moment before typing is invisible.** The fill asks whether the rule still holds
  right before the write, and the page is held from the ferret at no point (no lock after an answer), so a refusal
  there leaves nothing the ferret can read changed: an input no rule was about looks the same.
- **A code page fills only right after the rule's own password.** The owner's history counts a form only when its
  secret went into a password box (`masked`), so a code page is never in it, however often you tap it. A rule with the
  code ticked therefore types a code on a separate page only as a JOIN to the sign-in it just did: the rule typed the
  password in this same session, IN THIS SAME TAB, at this same place, within the last three minutes; the tab has since
  navigated to a new document (the code page); the ferret has not clicked, typed, navigated or run a script on its pages
  since (reading and waiting are fine; the rule's own Enter is the daemon's); and the code page has exactly one code box.
  It never pins the code form and never starts an attempt. So a "confirm with 2FA" form in another tab, or one the
  ferret steered to, asks you (`code-without-sign-in`), and a page script on the place in between still suspends the
  rule. A site that shows its code step without loading a new document asks you too.
- **A username-only page asks you, once, on its picture** (`form-unseen`, no suspension): it is no password box either. So does a form that
  asks for the password and the code together when its code box is a plain text box.
- **Every ferret is honest-client** (`SIGN_IN_RULE_HONEST_LIMIT`):

> This stops a ferret putting the password anywhere else, or granting itself a rule, through Ferretry. It can't stop a
> ferret that reads Ferretry's own files, and any ferret may use this sign-in while the rule lasts.

- **A sudo rule gives every ferret root on demand while it lasts**: the one red block on every terminal rule says the
  root warning (`SIGN_IN_RULE_ROOT_WARNING`), then the accepted race (`SIGN_IN_RULE_TERMINAL_RESIDUAL`). And **the
  program is proved by the kernel, not by its name**: that limit (`SIGN_IN_RULE_TERMINAL_HONEST_LIMIT`) sits under
  "How it's checked". What reads the password is a setuid program root installed, but whoever starts it picks the name
  it runs under, so a ferret could start another such program (`passwd`, say) as `sudo`:

> Any ferret on this machine gets root while this rule lasts. In the split second before typing, a ferret could swap in
> another program and read the password once. Ferretry stops the rule if it notices.

> Ferretry types it only where the kernel proves sudo, su or doas is reading the terminal as root, never on a name a
> process gave itself. A ferret starts that program, so it could start another program root installed under the name
> sudo.

### Where each account lives: the identity graph

A browser **identity** is its own Chrome with its own profile ([browser-mode.md](browser-mode.md)). Accounts keeps a small
graph that says which sign-ins are live in which identity, because Accounts owns sign-ins and Browsers only reports what it
saw. An **edge** is one record: sign-in S is live in identity I, seen at T, and how Accounts came to know (`filled` after a
saved fill that worked, `provider-round-trip` after signing in through a provider, or `owner`). It is kept in
`state/accounts/identity-links.json` (mode `0600`). It holds keys, ids and times, never a value, a cookie or a page's text.

**The owner reads it** on the account's page ("Lives in: `work` (via Google alice), seen 2h ago") from the first route below. Under each
identity in Settings › Browser › Identities ("Signed-in accounts") the same edges are drawn as a tree, from
`GET /v1/accounts/sign-in-trees` ([below](#the-sign-in-tree-of-a-profile-and-one-approval-per-chain)). The routes:

| Route                                                                    | Who                                                    | What it answers                                                                                                                       |
| ------------------------------------------------------------------------ | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/accounts/identity-links`                                        | a person, `secrets` **use**; a ferret is refused       | each edge joined to its account (id and label), its place (hosts), the provider account it goes via, the identity, `seenAt` and `how` |
| `DELETE /v1/accounts/sign-ins/:signIn/identity-links/:identity`          | a person, `secrets` **configure**; a ferret is refused | `{ signIn, identity, forgotten }`; `forgotten` is `false` when there was no such edge (forgetting twice is not an error)              |
| `POST /v1/accounts/sign-ins/:signIn/identity-links/:identity/link-again` | a person, `secrets` **configure**; a ferret is refused | `{ signIn, identity, linked: true }`; body `{ forgottenAt }` must name the current forgetting, otherwise `409 stale_forgetting`       |

A governed device is decided per [grants.md](grants.md) like every other `/v1/accounts` route: a device without `secrets` use is
refused the read with `403 grant_device_not_granted`, one without `secrets` configure is refused the forget. A ferret reads the
one identity `account_hint` names and never this list. **No answer has a field for a credential, a token, a username, which
secret fields exist or anything a browser profile holds**, and an edge whose sign-in or account is gone is left out of the answer
(it stays in the file until something forgets it).

**Forget this link** takes that one edge and nothing else. The account, its sign-in, its standing rules and the login inside the
browser identity's profile all stay: Accounts cannot touch a profile, and a forgotten link is not a sign-out. A ferret's own
"S lives in I" proposal is separate and is not removed by forgetting.

**A forgotten link stays forgotten.** Forget writes the pair (sign-in, identity, and when) into the same file's `forgotten`
list, and nothing the daemon notices puts the edge back: not a fresh saved fill, not a provider round trip. Only the owner
can, on purpose. When a saved login is filled in that identity on that site, Accounts raises ONE ask for that forgetting
(source `sign-in-approval`, kind `permission`, ref `identity-relink`; it names the place and the identity, never the account).
**Approve** only acknowledges the ask and writes nothing. The ask points to Settings › Accounts: choose the account, then
**Link again** under "Where this account lives". This is the only relink writer, requires `secrets` **configure** (the same
grant as Forget), and records `AUDIT.secretsChanged`. The read also answers the held `forgotten` pairs so the account's
page can offer that action, even if no ask was raised. A device with only `fleet` use, or with `secrets` configure narrowed
away, cannot relink by approving an ask. A stale approval is refused in words. **Reject** (or dismissing it) keeps it forgotten,
and no further ask comes for that forgetting. Forgetting it a second time is a new forgetting and asks again. The pair is in the file, so a
restart changes none of this; if no ferret board is live to hold the ask, nothing is asked and the link stays forgotten.
The forgotten list holds at most 1,024 pairs. At the limit a new Forget is refused with a clear message and changes nothing;
it never drops an older forgetting. Linking again into a graph full of owner-chosen links is also refused and keeps the
pair forgotten.

**Honest limits.** The graph only knows what Browsers reported and Accounts accepted, so a login the owner did by hand in an
identity is not listed until a ferret uses that sign-in there. A provider's chooser-only sign-in (no direct row after recovery) is a declared gap, and so is a forgotten
link on a machine whose owner never sees the ask (it simply stays forgotten). The Browsers list shows what Accounts says and works nothing out
itself: on a machine without Accounts, or for a device that may not read it, the list is simply absent.

### The sign-in tree of a profile, and one approval per chain

Design: [Signing in](https://ferretry-secrets.pages.dev/sign-in/#tree). Today's "signs in with" link (`method.via`) is read as a
**tree per browser profile**: Google is the root, GitHub hangs off it, another site hangs off GitHub. A node is one sign-in,
tagged with its account and the profile, with its parent (the provider sign-in) and whether it is **signed in** now: an edge
above is live in the profile and no page has shown it signed out since. The tree is built from the links Accounts already holds
and nothing else (`signInTree`, `contract/routes/sign-in-tree.ts`); a provider the profile has not signed in yet still shows, as
a node that needs it. It holds names, ids, places and times only.

**The owner reads it** (W1-7) under each profile in Settings › Browser › Identities, in the "Signed-in accounts" list that used to be
flat: `GET /v1/accounts/sign-in-trees` answers `{ v: 1, trees }`, one tree per profile that holds a sign-in, in profile key order
(a person with `secrets` **use**; a ferret is refused; `503 unavailable` on a daemon that keeps no graph). The view is **read-only**:
an indented tree, root first, each line `site · account · profile`, with where it stands: **Signed in**, **Needs sign-in** (this profile
has never seen it) or **Expired** (it was live here and a page has shown it signed out since). A sign-in the profile does not hold but
another does carries an **elsewhere** tag, as information only. An unreadable route draws nothing, never "none noticed".

**The chain.** `signInChain(profile, host)` answers the ordered chain one login runs: the provider sign-ins root first, the site's
own sign-in last, and `needs`, what must still run. A node already signed in is skipped, and so is everything above it: Vercel
via GitHub via Google asks nothing about Google while GitHub is live.

**One approval, keyed by the root.** `chainAsk` keys the ask `accounts.sign-in-chain:<profile>:<root sign-in>` (ref
`sign-in-chain`), never by a child. Every site on the same tree in the same profile is the **same ask**, and the ask covers
every node that must run, root first. A root that expired is therefore one ask at the root, however many sites hang off it, and a
site that is already signed in asks nothing. The key names ids only, never an account or a value, and only the daemon raises it.

**Refused in words, never guessed.** No chain is drawn when: nobody signs in at the host (`unknown-site`); two accounts hold it and
none is signed in under the profile (`ambiguous-account`: a second account at a site needs its own profile); the `via` links go
round in a circle (`cycle`; saving such a link is already refused, and the walk ends anyway); a provider has no sign-in of its own
on a site (`no-provider`); the chain is longer than nine nodes (`too-long`); or a node that must run
is at a site where this profile is **already signed in as a different account** (`other-profile`: one account per site per profile,
so use another profile for this site). A sign-in held only in **another** profile is never a reason to refuse: the node says
`elsewhere` as information, and a provider that is not needed (the next node down is live) is not touched at all.

**Honest limits.** "Signed in" is what Accounts last saw, not a live check of the browser, so a session that ended unseen shows as
signed in until a page says otherwise. The chain's own ask (`sign-in-chain`) is not raised by anything: the just-in-time grant below
reads the chain's root and nodes from `chainAsk` and raises its own request, which adds the ferret to the key.

### The just-in-time grant

Design: [Just-in-time grant](https://ferretry-secrets.pages.dev/grant/) (owner ruling 17 Dec 2026). Before a ferret signs in through
a chain in a browser profile it needs **one yes for that chain**. The yes is a plain yes or no in the Requests modal: **no passkey by
default**, the unlocked phone is the check. The daemon half is `daemon/lib/just-in-time/`; the request in the Requests modal is described last, below.

- **One request per ferret, profile and chain root**, raised by the daemon under `accounts.sign-in-grant:<ferret>:<profile>:<root
sign-in>` (ref `sign-in-grant`; ids only, never an account or a value; the words name the sites, never an account). It is a
  **standing** ask (a task): while it is open a second site on the same root is **merged** into the request, which is re-worded in
  place to list every sign-in it covers, root first; once it closes, the next need raises a **new** request (so a root that expired,
  or a no, asks again). Every raise of a standing request carries the episode it opened in, so a new request is never a replay of the old.
- **A yes binds the request the owner saw.** The answer names the request and the sign-ins it listed; if the request was merged and
  re-worded since, or closed and a new one opened, the answer is `changed`: nothing is granted and the request stays open to be
  read again. Needs on one root are taken one at a time, so a merge always builds on the last raise. A request Asks shows as closed
  (dismissed in the agenda, retired) is never granted on and the next need raises a new one; a request left open by a restart is
  closed as `source-gone` at boot.
- **An answer is taken in the same line as the needs, and it grants only when Asks says THIS call consumed the revision the owner saw.**
  An answer waits its turn behind any need on the same root, so it never closes a request a need is re-wording. The owner's answer
  carries the revision (Asks' `version`) they read, and Asks closes the request in **one step** only if it is open at exactly that
  revision (`closeIfRevision`, the check and the close in one decision on the ask's own queue), answering whether THIS call did it. An
  edit in the agenda since the owner read the request moves its revision, so the close is refused, nothing is granted and the request
  stays open to be read again (`changed`); a request the owner dismissed meanwhile grants nothing either (the answer reads as gone).
- **A stop or a revoke wins over everything that began before it.** A ferret's stop and a profile or chain revoke move a generation
  (per ferret, per profile and per request) and drop EVERY affected request **before any close is awaited**; they close them after.
  A need or an answer takes the generations when it is called and may publish a request or grant only while they still hold, checked
  again after each wait on Asks: an answer on any root from before the stop (or arriving while the first close is still pending)
  grants nothing, and a raise in flight across a stop closes the request it raised and publishes no answerable one.
  **A request a stop or a revoke dropped is voided for good, and its replacement is a NEW request.** Its ask id goes on a voided list
  (memory only) and is never registered or answered again, and the generation rides in the request's raise key, so while the old
  one is still open in Asks (its close pending) a repeat need cannot be handed it back: it raises a new ask. If Asks still returns a
  voided id, the need closes it, publishes nothing and answers `unavailable`; the ferret's next need raises fresh.
- **A yes binds the listed sign-ins only.** It covers THAT ferret in THAT profile, for those nodes, **until the ferret stops, or
  8 hours, whichever comes first** (a stopped or gone ferret ends its grants and closes its requests; a restart forgets every grant,
  so a ferret asks again, never the other way round). A node the request did not list asks again, on its own merged request; **a second yes on the same root never shortens an earlier one**: the sign-ins it already covered keep their original expiry, and only the newly approved ones get the new 8 hours. The owner
  can take a grant back at any time (`revoke`: one chain's, or every grant of a ferret in a profile).
- **The grant gates the PROFILE.** While it stands the ferret can use **every site already signed in there**, not only the ones the
  request named. The owner accepted this on 17 Dec; the answer to wanting less is secure mode (a fresh, empty profile).
- **Strength** is one line in `accounts.yaml`, `signInApproval`: `app` (the default, a plain yes), `passkey` (a yes, then the
  owner's passkey: an answer without a verified proof grants nothing and leaves the request open) or `off` (no request; an **Ask first**
  account is used with no ask). **Use automatically** accounts never ask and **Never** accounts never fill, whatever it says.
  Turning it **up** is free; turning it **down** (`passkey`→`app`, anything→`off`, or removing a `passkey` line) is a loosening,
  so it is in effect at once only for somebody at the machine or a device that proved a passkey for the act, and held for the owner
  otherwise ([config-files.md](config-files.md)). The acts that **outlast one login** (Use automatically, a code seed, In every
  terminal, reveal or export, a plugin install) always take a passkey, whatever this says.
- **The account switch comes first**: see [The account switch](#the-account-switch).
- **Asks approves nothing.** The owner's yes or no reaches `JustInTimeGrants.answer`, never Asks' generic answer; the route that calls
  it is below.

**The grant in the Requests modal** (W1-9; Accounts registers it as its own request kind beside the sign-in kind, so Asks draws the
queue and Accounts draws and answers it). Design: [The modal](https://ferretry-secrets.pages.dev/grant/#modal).

- **One screen says which ferret wants which accounts, on which site and profile.** The header line is the sign-in kind's (ferret, then the
  account and site the chain ENDS at, then the profile); every word comes from what the daemon lists (ids, labels, places), never the
  ask's text. A chain lists **every sign-in, root first**, and takes **one Yes for all of it**. A grant waits on a blocked ferret, so it
  comes after a code and before a suggestion. The ask page keeps the daemon's words and a button that opens the modal on that ask.
- **Two person routes**, both `secrets.use` (a request names accounts): `GET /v1/sign-in-grants` lists the open requests (ask id, the revision
  Asks holds now, ferret, profile, root, strength, the steps root first, and any first-seen forms) and `POST /v1/sign-in-grants/:ask/answer`
  takes the yes or no. A ferret is refused `owner_only` on both, and no tool, verb or generic ask answer reaches the grant.
- **The yes sends what the screen SHOWED**: the ask, the revision and the sign-ins it listed. A moved request (merged and re-worded, edited in the
  agenda, or closed and raised again) answers `changed`: nothing is granted and the modal reads the list again and draws the request that
  stands now. A request that has ended is answered as gone.
- **Strength.** `app` (the default) is a plain Yes / No. At `passkey` the app asks the shell's one passkey prompt for the act
  `approve-sign-in-grant` right after the yes and sends nothing if it is dismissed (a device that cannot ask offers no yes and says why);
  the route then claims that one fresh proof, lazily, so a stale yes or a no spends none ([grants.md](grants.md#a-just-in-time-grant-is-not-a-device-grant)).
  The owner at the machine (the ungoverned admin token) is the check itself. A yes at `off` strength never reaches the modal, because no
  request is raised.
- **A first-seen sign-in form shows a picture**, approved by the same yes and never asked again for that form. The screen draws a form's
  picture (`forms`: the sign-in it belongs to and a PNG) as soon as the daemon lists one. **Declared GAP:** nothing lists one yet. The daemon
  half that SEES a form (the recipe that reads each page, W1-16) and keeps which forms were approved ("never again") comes with it, so
  today `forms` is always empty and the screen shows no picture.

### The account switch

Design: [Accounts](https://ferretry-secrets.pages.dev/accounts/#switch) and [Just-in-time grant](https://ferretry-secrets.pages.dev/grant/)
(owner rulings 17 Dec 2026). Every account has **one switch** that says what a ferret may do with it. It replaces the standing
sign-in rules and task plans. **Task plans are gone** (W1-11). **Use automatically IS a standing rule, made only by the switch (W1-12)**: the rule service stays as the
engine and every check below stays on it. **Since W1-12b no route, screen, `fy` verb or tool makes, lists, edits or ends any OTHER page
rule**: the public rule routes answer a website sign-in `409 use_the_switch` (stage), "not there" (narrow, revoke) or `use-switch`
(eligibility), and a hand-made page rule a file still holds is retired at boot. The checks a plan carried that are not already on the switch or grant path live in the shared matcher and the rule sheet: the sudo, su and doas tool list (`GRANT_TERMINAL_TOOLS`), the closed list of miss reasons and their words (`grant-words.ts`), and the "You'll still be asked" list.

| Switch                    | What happens                                                                                                                          | Words in the app                                                          |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `auto`                    | the just-in-time grant asks **nothing** for this account's sign-in                                                                    | Use automatically: "Ferrets sign in with this account and never ask you." |
| `ask-first` (the default) | the grant asks one yes in the modal, as above                                                                                         | Ask first: "A ferret asks for one yes from you before it signs in."       |
| `never`                   | the matcher **refuses** the whole chain before any request is raised, whatever the strength says; the owner can still use the account | Never: "Ferrets never use this account. You still can."                   |

- **Stored** as `switches: { <ACCOUNT>: auto | ask-first | never }` in `accounts.yaml` (the account's handle, one line each), read
  by `GET /v1/accounts/switches` and set by `PUT /v1/accounts/:id/switch`. It is the owner's: a ferret is refused before the body.
- **The matcher** (`JustInTimeGrants.need`) reads each account on the chain that must sign in, at the moment of the need (so a change
  applies at once): any `never` → verdict `refused` (the words name the site, never an account); an `auto` account is left off
  the request and, when every account on the chain is `auto`, the verdict is `clear` because `automatic`; the rest ask as before.
  A grant the owner already gave does not outlive a later `never`.
- **Use automatically is the account's ONE page rule, approved with ONE passkey; turning it down never asks one (W1-12).**
  `POST /v1/accounts/:id/switch/stage` has the daemon build the rule from the account (nothing is ticked by the caller): its username
  and password, its code **only when the owner chose "codes made here" in the stage's body (`{ codes: true }`) and a code seed exists** (`409 no-seed` otherwise), every ferret, and **no fixed end** (signed for ten years
  because the schema needs a bound; it pauses at 60 days unused instead). It needs the account's ONE password sign-in on a web page
  (none or several: refused; one through another account is that account's own switch). **It needs no hand sign-ins** (W1-12c): the
  rule pins no form, and the first automatic fill of each form asks once, on a picture (below). Then the ordinary bind and commit take it: ONE `approve-sign-in-rule` passkey bound to the
  staged bytes (the proof the daemon keeps and re-checks offline before every fill). The stage changes **nothing** (it only refuses Never);
  an owner's Ask first entry that would shadow the rule is dropped **inside the commit, after the passkey proof and before the rule is
  written** (and the commit fails, approving nothing, if it cannot be dropped). **`PUT /v1/accounts/:id/switch` to `auto` is
  refused** (`409 rule_required`): there is no bare write of Use automatically. A `Never` account is changed to Ask first first
  (`409 switch_is_never`). Turning Ask first or Never on **ends the account's page rule first, in one write, and writes nothing if that
  fails** (a repeat of the same value still ends a paused rule left behind); the machine's admin token may do it, since it only narrows. A terminal rule (sudo, su, doas) is no switch's: it keeps its
  own 7-day cap and its own rows, untouched.
- **Codes made here (W1-19; owner ruling 17 Dec: "two factors become one").** It is a part of the staged rule, not a second setting: the
  code factor is in the signed bytes the ONE `approve-sign-in-rule` passkey covers, so adding it is never a separate passkey act, and
  nothing about it is stored in `accounts.yaml` (a hand edit can add nothing; the rule alone says). Turning it off is a narrowing with
  no passkey (`DELETE /v1/accounts/:id/switch/codes`, which drops the code from the rule in force); adding it back is a new stage with the
  choice made, or turn Use automatically off and on. `GET /v1/accounts/switches` answers `codes` from the rule. The app draws it as a
  checkbox under the list (only beside a seed), the 2FA list says "Seed sealed on this machine" on every key whose codes Ferretry
  makes (up to 8 keys), and the account's page shows the red line **"Codes are made here: one factor."** whenever the machine holds the
  password AND a code seed (`codesAreMadeHere`), whatever the switch says. Saving a seed is unchanged: a fresh passkey each time.
- **What the switch reads.** The owner's `never` wins over everything; an owner's `ask-first` entry wins over a rule (a file edited by
  hand fails closed); **`auto` is read only from an active, unpaused rule that is the switch's own** (signed for the switch's lifetime): a
  bare `auto` entry with no rule (a held edit the owner confirmed) reads `ask-first` and the `paused` note says it needs
  the passkey; every page record of the account is considered (any paused one pauses the switch); a **paused** rule reads `ask-first` and `GET /v1/accounts/switches` says why
  (`paused: { <ACCOUNT>: "Paused: …" }`). A page rule **fills only while its account reads `auto`** (`RuleSignInGrants.switchAuto`, at
  every look and at the last check before typing); **no rule stays on disk under an account the config in effect turns down**: when
  `accounts.yaml` in effect reads Ask first or Never for an account (a hand edit, `fy config`, a `config_write`, a confirmed held
  edit; and once at boot), the account's page rule ends in one write. An account turned down stays noted until its rule is gone, so an
  edit that then removes the entry reads Ask first with no rule: it can never revive one.
- **The kept checks, all on this path** (each has a test in `switch-path.test.ts`): the pins (account, the sign-in's **exact** hosts,
  every ferret or the sessions stamped with one project, codes made here only from the pinned key); the passkey bound to the exact
  bytes; frame origin equals page origin; no script the ferret ran on that host in any session; the rate caps (10 fills an hour per
  sign-in, 30 per session); the form pin (a page form the sign-in has not seen asks once, on a picture, and a terminal form outside the tapped history suspends); and the pauses
  — the form, host list or 2FA keys changed, a rename or merge, **60 days unused** (from the last fill, checked at every fill and by
  the sweep: reason `unused`), and a revoked phone's passkey (`passkey-removed`). A pause is sticky: only a new passkey turns the
  switch back on (the next revision of the same rule).
- **Dropped:** the 30–90 day cap, "one rule per sign-in" as a screen, the rule sheet's ticks for a website, the ferrets' rule suggestions and the
  public page-rule routes (W1-12b). **Replaced (W1-12c):** "sign in by hand twice first" is one tap on a picture (below). **No data
  migration:** 0 standing rules are in use on this machine; a hand-made page rule (not signed for the switch's lifetime) is **retired at boot**
  (never loaded, removed from the file, audited, and named once in the daemon log: "a standing rule for <account> was removed; turn on Use
  automatically to keep signing in"), so `switchState` only ever sees the switch's own record. A terminal rule (sudo, su, doas) is untouched.
- **The first automatic fill of a form (W1-12c): one tap on a picture, then never again.** A Use-automatically page rule fills only
  a form the owner has seen once. When a fill meets a page form it has never filled (every other check held: only the form is new),
  nothing is typed and the SAME request the ferret raised is the one request the owner sees, in the Requests modal. It carries the
  machine's picture of the page (taken by the daemon before anything was typed, never by the ferret) with a box on each field that
  would be filled, and `preapproval: { by: 'rule', outcome: 'did-not-apply', reason: 'form-unseen' }`; the screen draws "First time
  on this form" with **Fill this form** and **Not now**.
  - **A sign-in the owner did counts too.** When a sign-in run (the owner's own, or one on a saved account) ends as worked, each form it typed
    into (never a stopped or unclear run, never a value the site refused, never a code-only form, never a form at an address the
    sign-in does not cover) is kept in the same way, as `shown` from the daemon's look right before the write, for the sign-in that
    covers that address: the sign-in the saved account used, or the one the Save has just made or changed.
  - **Yes** sends `POST …/approve-form` (owner only; the owner's act: no passkey, because it widens nothing the switch's passkey did
    not already approve: it only names which page the rule may fill). The daemon looks at the page again; it must still be the form
    the owner was shown (same observed digest AND same form identity), else `409 conflict` and nothing is recorded. Then the form's
    identity is kept as **one entry in the sign-in's form history**: `shown` on that sign-in's observed fact at the page's host (up to
    8 identities, newest last; it survives the place's identity being replaced, so a two-step sign-in asks once per form). It is
    NEVER a tap (`tapped` and its count are untouched), and no ferret reads it (`ferretObserved` and the hint omit it). Then the
    fill runs again through every check, the second match included.
  - **No** (Not now) sends nothing: nothing is typed, nothing is recorded, the account's switch and rule are untouched (a
    `form-unseen` miss never suspends), and the request stays an ordinary input to fill by hand or cancel. The next raise on that form asks again.
  - **Later fills of a form that was said yes to never ask**: the matcher reads `shown` beside the pinned tapped identities.
  - **The picture is not stored.** It lives in RAM beside the request and is dropped when the request ends. It is taken before anything
    is typed, so it shows no value; the request carries no value either (an input never does).
  - A ferret is told nothing: a rule's miss changes nothing it reads. A terminal rule (sudo, su, doas) is no part of this: it keeps its
    own tapped history, and a page rule's `identities` pin may be empty where a terminal rule's may not.
- **A direct edit of `accounts.yaml` to `auto` is HELD** like any default line (`accountSwitchDifferences` compares the switch **in
  effect** before and after for every handle either side names, so removing an entry or moving a default line can never reach Use
  automatically unseen). An `auto` entry written that way has **no rule**: it reads **Ask first**
  (the just-in-time chain and the app both), and nothing is filled without the account's rule.
- **A default line grants nothing by itself.** The switch in effect is the owner's entry and nothing else: no entry reads **Ask first**.
- **A rename, merge or removal never hands a switch to a different account.** A rename keeps the explicit state (Never, Ask first) and writes
  a Use automatically down to an explicit Ask first; a merge keeps Never if either side had it and writes the kept account's Use
  automatically down to an explicit Ask first (a moved default line can no longer make it `auto`); a removed or newly made handle starts clean.
- **GAP (W1-10, narrowed by W1-12a and W1-13): which paths read the switch.** Use automatically FILLS a page sign-in through the account's rule
  and the shared matcher, and [`sign_in`](#the-sign_in-tool) (W1-13) is the one production caller of `JustInTimeGrants.need`: Never and Ask first
  stop the rule from filling, and Never refuses a chain a ferret signs in through `sign_in`. A chain whose Never account is already signed in
  clears as signed-in (`ask.covers`). The other fill paths (an input request's saved login) still ask the owner's tap and do not yet read
  `never`; the app says "Saved now; ferrets start following it in a coming update". The passkey for `auto` stays.
- **Not here:** "this host only" matching, the 60-day pause and "Lock all" (later pieces).

### The `sign_in` tool

Design: [Signing in, "The sign_in tool"](https://ferretry-secrets.pages.dev/sign-in/) (owner ruling 17 Dec 2026). A ferret calls
**`sign_in`** with `{ site }` (a host or URL) or `{ tool }` (a program like `sudo`), and optionally `words` ("work"). It never names a
username or a password and **never gets one back**: the call is a strict schema (a `username`, `password` or `code` field is refused
as a call error, never ignored), and the answer is one of three, holding names and ids only:

| Answer      | Holds                                   | When                                                                                                                            |
| ----------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `signed-in` | the account (id, label) and the profile | the chain's every sign-in is already live in the ferret's browser profile, and the page shows no sign-in step                   |
| `waiting`   | the request id                          | an account on the chain is Ask first and not yet covered: one request under the chain's root ([grant](#the-just-in-time-grant)) |
| `stopped`   | the login, the step, why                | the call, the cap, the account, the switch (Never), the chain, the request, or the run (the machine's window could not finish)  |

- **Which account.** The owner's remembered pick (project, folder, site line: `chosenSignIn`) always wins; a ferret's words never
  override it. The switch comes first: Never is not "on", so words cannot reach it, and a remembered pick that names a Never account
  STOPS the call at `switch`. Words choose only among the accounts that are on, by their **label and handle, never their username**
  (so words cannot probe usernames); filler ("my", "account") is ignored; two matches stops at `account` with a sentence. **No saved account at all** is no longer a stop: with the site's address the machine opens its own window and runs the sign-in as one request ([A sign-in is one request](#a-sign-in-is-one-request)); a bare tool name (`sudo`) with none still stops at `account`.
- **A saved account can be one request too.** After the pick, the rival check, the chain and the route check, and BEFORE the grant request is
  raised, the call takes the new road only if ALL hold: the chain has exactly ONE node and it must sign in; that account is Ask first; the
  strength is `app`; no live grant covers it; it is a password sign-in on a page, through no other account; and the address is https. The
  machine then opens its window at the ferret's own address and the Vault offers THAT account on the one request ([A sign-in is one
  request](#a-sign-in-is-one-request)): the answer is `waiting` with `window: machine`, and the owner's one press signs in. A page that shows
  no sign-in step, or a window that could not be opened, leaves the call on today's road below, never a dead end and never two requests at
  once. Never, strength `passkey` or `off`, a chain through another account and two matching accounts do not change. Use automatically
  does not change either, with one addition: an account on Use automatically whose route was never cleared in this profile (it never
  signed in there) is taken as one request too: one press the first time, and by itself from then on.
  **A page that leads to another host** where a saved account signs in (the Browsers answer carries `savedAt`) makes the call go on ONCE as
  if the ferret had named that host: the pick, the switch, the rival, the chain and the route check all hold for it, and the one request is
  opened at the ferret's OWN address. A second lead in the same call is `stopped`, never a circle, and the whole call counts once for the cap.
- **"Signed in" is looked at first.** The graph remembers a sign-in, but a site signs out without telling anybody. So a chain with nothing
  left to sign in is not answered from the graph alone: the machine opens its own window at the ferret's https address, with no account
  named and nothing typed. A page that was read and shows no sign-in step: `signed-in` with
  `noStep`, and the words say only that (a front page is open to anybody), with what to do if the site still asks. The login page of a saved account: the call goes on as a sign-in that must
  run (the one request for Ask first, the machine for Use automatically). Any other end, a page that could not be read included, is `stopped` in its
  own words. The look waits up to 15 seconds for a step to show. An `http` address is
  not opened, so there the graph's word stands; and a login page that shows only another site's button is not told from a signed-in one.
- **Which profile.** The ferret's project's home profile (`ProjectsApi.homeProfileOf`, W1-1), else the machine's default profile
  `agent`. Until W1-1 merges every ferret signs in under `agent`. One account per site per profile: a profile already signed in at the
  site as ANOTHER account stops at `chain`.
- **The switch decides** (`JustInTimeGrants.need`, the first production caller): Use automatically → go; Ask first → the one
  just-in-time grant request for the chain; Never → stopped; strength `off` → go. **"Go" means the machine runs it** (next bullet).
- **The machine runs it, in its own window (W1-14).** A cleared sign-in is not reported as done: Browsers opens ITS OWN page in the profile
  (never the ferret's page), the profile's login turn is taken, the existing recovery runs there (the saved login typed only through the
  Vault's own request, the rules engine and every kept check unchanged), the identity observer must vouch for it since this run began,
  and the window closes ([browser-mode.md](browser-mode.md#the-machines-own-window-sign_in)). `signed-in` is only that proof;
  `waiting` carries the owner's open request id; anything the machine cannot do is `stopped` at `run` with a fixed sentence, the page
  handed to the owner where a passkey or verification is asked. No result holds a username, a value or page text.
- **Capped per ferret: 10 calls an hour** (a sliding window, memory only; a refused call counts, so a stopped ferret cannot call for free).
  The 11th is `stopped` at `limit`.
- **A tool** (`sudo`): the account is chosen the same way and a Never account stops it, then it stops at `run`: **no terminal password sign-in is built**,
  so nothing runs and it never reaches `JustInTimeGrants.need`; a terminal signs in at the program's own password prompt
  (`terminal_request_input`). **A tool with `terminal`** is a [device code](#device-codes-for-any-terminal-program) (aws, gcloud, az, gh),
  taken by its own request, not by this `run`.
- **Audit and redaction.** Each call is one `agent.tool` line (the tool and ids, never a value); every sentence goes through the vault redactor.
- **GAP: the always-on agent instruction names `sign_in` but a terminal sign-in is not built.** The fixed prompt says "To sign in to a site, call sign_in first, also when no account is saved (give the address of its login page); never type a password"; it says nothing of tools, because `sign_in { tool }` is always `stopped`.
- **GAP: the saved-login fill still goes through the existing rules engine.** The machine's window raises the Vault's ordinary input request, so a
  just-in-time yes does not itself type the password: with no standing rule the owner's input request is the `waiting` answer. The two meet when
  the standing rules are removed (W1-12).

### A password change is one yes

Design: [Accounts, "Generator and change password"](https://ferretry-secrets.pages.dev/accounts/) (W4-1b; the contract and the flow are in [secrets.md](secrets.md#change-a-password-one-yes-proven-by-a-sign-in)). A ferret that calls `change_password` raises **ONE request**, and nothing happens until the owner answers it.

- **The request.** The header line (who asked · account · site), one sentence saying who asked to change which account on which site, what a yes does
  (open the site's change page in the machine's own window, type the old password and a new one it makes, sign in with the new one in a fresh window,
  keep the old one current until that works) and two buttons: **Change it** and **Not now**. It lists `GET /v1/password-changes`; every word is a fact the
  daemon holds, never the ask's text, and no password (old, new or pending) is on it.
- **One yes per change.** The yes is `POST /v1/password-changes/:id/answer {choice}` under the `approve-sign-in-grant` act, so a remote device takes its
  passkey right after the tap and before anything is sent. It is never a standing rule and "Use automatically" does not apply. A request that settled
  answers `no-request`.
- **The ferret waits** with `input_wait` on the request id, then calls `change_password` again to read how it ended once (`changed` or `stopped` with a
  fixed sentence). The owner not answering for 30 minutes closes it and tells the ferret; a restart closes every open request; a ferret that ends takes its
  request with it, and the Warden counts it as waiting on the owner.
- **A stop** raises the stopped-sign-in request below, with the machine's masked picture; the account shows "A change did not finish — check the site" and
  offers **Make it current** (only after the owner checked the site takes it) and **Forget it**.

### A stopped sign-in shows a picture

Design: [Signing in](https://ferretry-secrets.pages.dev/sign-in/) ("Stuck?"; W1-17). When the machine's own window (above) stops, the
owner gets **ONE request** in the Requests modal and the window stays open until it settles. The stops are the ones Browsers already
makes: a screen the reader cannot read (`unknown`), a step the account holds nothing for, a consent screen asking for more than the recipe
recorded, and a host the recipe is not bound to (`host`).

- **What the request shows.** The header line (ferret · account · site · profile), the step in the owner's words, and the machine's own sentence
  for why. Every word is a fact the daemon holds or a fixed sentence the machine wrote: never page text, never the ask's text.
- **The picture is the machine's, masked, and held in memory.** Browsers takes it through the ordinary picture act (so the act runner
  refuses it while a value is held and the capture paints over every box that holds a secret before a byte leaves the worker) and
  hands it to Accounts with the stop. It rests in Accounts' memory while the request is open, is read only by the owner's own screen
  (`GET /v1/sign-in-stops`), and is dropped the moment the request settles (an answer, the clock, the ferret ending). It is never written,
  logged or sent to a ferret. No picture (the act was refused or failed) still raises the request, saying so.
- **Two answers**, `POST /v1/sign-in-stops/:id/answer` with `{ choice }` and nothing else (`secrets.use`, a person's route; a ferret's
  credential is `owner_only`):
  - **I'll finish it** → the machine's window is handed to the owner ("your turn here"). When it is handed back the recovery reads
    the page again and logs a sign-back-in only on the identity observer's fresh proof, as every sign-in does. A page that still shows a wall
    is not logged, and a second stop in the same run is never a second request.
  - **Stop** → the window closes and **the ferret is told once** (Asks `tell`, sent once per stop): the owner stopped it, nothing more was
    typed or pressed, do not retry on your own.
- **One request per stop.** The request is a task under `accounts.sign-in-stop:<ss_…>`; the id is the whole key. The ferret's own call
  was answered `waiting` with that request id (`sign_in`), so it waits with `input_wait`.
- **Only the machine's own window.** A page a ferret holds (no cleared sign-in) keeps the old hand-over and sentence. Where Accounts
  cannot raise the request (no Asks, an error) the stop is what it was before: the page is handed over and the ferret is told.
- **The owner not answering.** After 30 minutes the window closes and the ferret is told. A restart closes every stop request
  (`source-gone`): its window died with it. A ferret that ends settles its request as gone and tells nobody. The Warden counts a ferret
  with an open stop as waiting on the owner.
- **GAP: "finish by hand" does not record the owner's steps as a recipe.** The design's proposed "Ferretry records your steps" is not built;
  the owner's steps are not read. The recipe order the machine read is still proposed to the owner as before (W1-16).
- **GAP: the mask is the capture's own.** It paints the boxes the capture can scan; a page that draws a secret as an image or canvas is not
  masked by it, which is why the picture goes to the owner alone and is never kept.

### Device codes for any terminal program

Design: [Signing in, "In a terminal"](https://ferretry-secrets.pages.dev/sign-in/) (W3-2; RFC 8628). `aws sso login`, `az login --use-device-code`,
`gcloud` and `gh auth login` print a short code and an address; the person approves on their phone. The ferret calls
`sign_in({ tool: "aws", terminal: "dev" })` after starting the program in its terminal `dev`.

1. **The account switch first** (the same one-node [grant](#the-just-in-time-grant) consult as a site; a device code is approved afresh each
   time, so the node is never "already signed in"): Never stops, Ask first asks the account question, Use automatically goes.
2. **Then the daemon reads the terminal** (the Vault's `terminalLook`, handed to Accounts alone: the screen and the program the KERNEL
   proved in front of it, never argv text) for up to 15 seconds until the program prints a code and an address. None: `stopped` at `run`.
3. **One request per code, each time.** The ask on the agenda names who (the ferret, its terminal, the proved program) and for what (the
   service). It is a one-off request like a phone approval, so it stands under **Needs you** until it ends, not only under Updates. The owner opens the request and sees the **code in large type**, the service, the account and the **address as plain text** to
   compare and open themselves: **there is no one-tap Open button**. The owner approves on their phone, at the service; **no route
   approves**, and "Not me — stop" only ends the request.
4. **The ferret is told a request id and nothing else.** `{ status: "waiting", request }`; the code, the address and the account never
   enter its answer, the ask's words (agenda text is every ferret's), the logs or the push. They live in the daemon's memory and on the owner's
   request screen, read by a person's route (`GET /v1/device-codes`; `secrets.use` for the account).

| Service       | Address the table NAMES                                                                                 |
| ------------- | ------------------------------------------------------------------------------------------------------- |
| GitHub        | `github.com/login/device`                                                                               |
| AWS           | `device.sso.<region>.amazonaws.com` only (`<id>.awsapps.com` is any organisation's own portal: unknown) |
| Google Cloud  | `accounts.google.com/o/oauth2/device`, `google.com/device`                                              |
| Azure         | `microsoft.com/devicelogin`, `login.microsoftonline.com/common/oauth2/deviceauth`                       |
| anything else | none: reads as `host`                                                                                   |

The table only **names** the service so the request screen can say "AWS sign-in", and flags an address it does not know. It never makes a code
trusted.

- **No terminal code is trusted (every request is amber, with no one-tap button).** Text in a pane cannot be tied to a source a ferret does
  not control, with anything the daemon can see today:
  - **Any process of the ferret's user can write to the pane.** The pane's tty is an ordinary `/dev/pts/N` owned by that user; the ferret's
    own shell can `printf … > /dev/pts/N` while the real program waits, and the pane's proved foreground program does not change. Ferretry's
    terminal tools see only what goes through them.
  - **The proved program's own output can carry ferret text.** `aws logs tail --follow`, `aws sqs receive-message --wait-time-seconds`,
    `gcloud logging tail` and the like print what the ferret wrote into a log or queue, and they really are the program. Kernel
    attribution of pty output would not close this either.
  - The code reaches the owner as **amber** for one of three reasons the request states: `host` (the address is not in the table: the generic
    RFC 8628 reading), `several` (the screen shows more than one code or more than one address), or `program` (everything else: the address
    is a service's own, but nothing ties the text to the program). The owner reads the code and the address, **compares the address with
    the service's own and opens it themselves**, and approves on their phone only if they started this sign-in.
  - What would make a terminal code green is **not built**: the daemon would have to launch the program in a pty the ferret's user cannot
    open AND check the output for text the program cannot echo from ferret-controlled input.
- **Nothing is claimed that is not seen.** The request is `finished` when the program leaves the terminal or stops printing the code (the ask
  closes); Ferretry never learns that the owner approved and never says `signed-in` for a terminal tool: the ferret reads its own terminal for
  the program's result. At 10 minutes (a code lives about 15) it is `expired`; a ferret that ends takes its requests with it; a restart ends them all
  (RAM only). At most 2 waiting per ferret and 10 requests an hour.
- **GAP: no security-log line** for a device-code request yet (Gate's audit events are a closed list; adding `device-code.*` is a Gate change).
- **GAP: "Not me" ends the request but does not stop the program** in the terminal (the daemon never types into a terminal for this); the
  ferret's next `sign_in` for the same code is `stopped`, and the owner can take the terminal over.
- **GAP: the owner's own check is the only check.** Because every code is amber, an owner who approves a look-alike code on their phone
  without comparing the address is phished; the request screen says so in words but cannot stop it. `*.awsapps.com` is shown as an unknown address
  (the account's configured start URL is not known to this service).
- **GAP: the service table is the code's** (`daemon/lib/device-codes/table.ts`); a service not in it is named "an unknown service" until a row is added.

### Kinds of account

Design: [Accounts](https://ferretry-secrets.pages.dev/accounts/#kinds) (W3-1, part 1: the daemon and the contract; part 2:
[tags, favourites, archive and search](#tags-favourites-archive-and-search) and the screens). An account has a **kind**: `login`, `api-key`, `authenticator` (a 2FA seed on
its own), `recovery-codes`, `secure-note` or `ssh-key` (an SSH key for any server, W3-3b: [docs/secrets.md](secrets.md#an-ssh-key-for-any-server-w3-3b-accounts)). A passkey note comes later; payment, identity and bank items are not planned. An API key
can live ON a login account as a sealed extra field.

- **The record.** Every account stores its `kind`. `extras` (up to 16: an id `xf_…`, the owner's label, and a plain `value` or a `seal`, never both), `recoveryCodes`
  (up to 24: one seal each and `usedAt` once typed) and `note` (plain `text`, or a `seal` when marked private). A sealed value rests in the
  Vault under `<key>_EXTRA_…`, `_CODE_…` or `_NOTE_…`, claimed by its own account exactly as a password is, and is swept when it leaves the record.
- **A sealed value is only said to exist.** The owner's list says `sealed: true`, how many recovery codes are `left` and whether a note is
  private; a plain extra field's `text` is the owner's own text and is shown to the owner. A ferret's `account_hint` carries none of it, not even
  the kind. [Search](#tags-favourites-archive-and-search) matches names, labels, tags, kinds and hosts only.
- **A write.** `PUT /v1/accounts/:id` takes `kind`, `extras` (the list replaces the fields; an `id` with no `value` keeps what the field holds), `recoveryCodes`
  (the list replaces every code, none crossed off) and `note`; `null` removes a part. A new account is a login. A merge that would drop one of these
  from the account folded in is refused; move them first. **Recovery codes have two writes:** `addRecoveryCodes` appends (the codes saved, and the
  ones already crossed off, stay as they are; at most 24 in all) and `recoveryCodes` replaces every code with fresh, uncrossed ones. The two are never sent
  together, and the app says plainly, before it sends a replacement, that it forgets which codes were used.
- **A recovery code is typed once.** `AccountVault.useRecoveryCode` takes the next code not yet used, under the store's lock, and writes
  `usedAt` BEFORE it hands the value on, so a failure loses a code rather than allowing a second use. **GAP: nothing calls it yet.** The input
  request's typing path asks for a username, password or code role only; a recovery-code role arrives with the input work (W4), as does revealing a sealed value.

### Tags, favourites, archive and search

Design: [Accounts](https://ferretry-secrets.pages.dev/accounts/) "Every field of an account" and "The rest of 1Password" (W3-1, part 2). Three plain facts
about how the owner keeps their list, none of them secret and none of them in a ferret's hint.

- **The record.** `tags` (up to 12, one lowercase spelling each, a repeat refused at the edge), `favourite` (a `true` or absent) and `archivedAt`. The owner's
  view says `tags`, `favourite` and `archived`. `PUT /v1/accounts/:id` takes `tags` (the list replaces them; `null` removes them) and `favourite`.
- **Archive hides an account from ferrets entirely, and from the default list.** `POST /v1/accounts/:id/archive` and `…/unarchive` are the owner's own acts and only
  ever narrow, so neither takes a passkey. An archived account is: **left out of `AccountDirectory.list()`** (the one listing the ferret's hint, the sign-in tree, the
  rules and the fills read, so it is never offered to `account_hint` or by `sign_in`, and its sign-ins go with it); **Never** for the account switch
  (`AccountDefaults.switchOf` and `switches()` read it so whatever the file says; the just-in-time grant therefore refuses a chain through it and asks nothing); refused by
  name (`account_archived`) at `AccountVault.fill` and `useRecoveryCode`, whoever asks; and its switch cannot be set (`409 account_archived`). Masking
  still knows its values, so archiving never un-masks a secret. (The `sign_in` tool itself is W1-13; it reads the same listing and the same switch, so it inherits all of this.) The owner's `GET /v1/accounts` hides archived accounts unless `?archived=include` (every account, each marked)
  or `?archived=only`; the app asks for `include` and filters.
- **Unarchive returns the account to Ask first, never to Use automatically.** Archive and unarchive each write an explicit Use automatically down to an explicit Ask first
  FIRST (`AccountDefaults.stepDown`, a tightening that is never held); a Never the owner chose stays Never. Archive proceeds even if that write cannot be made (it reads
  Never regardless); unarchive refuses if it cannot, so the account can never come back automatic. Turning Use automatically on again is the passkey act it always was.
- **Search never shows a value.** `searchAccounts` (shared by the route's `?q=` and the app) reads an account's id, label, kind, tags, extra-field LABELS and the hosts of its
  sign-ins, and nothing else: not a username, a note, a field's text or any value. It answers the summaries it was given, so it cannot show more than the list does.
- **The screens.** The list draws a kind icon, a favourite star, tags and a kind-specific line (an API key says "key saved", recovery codes "8 of 10 codes left") and has a
  search box and chips for All, Favourites, Archived and each tag. An account's page draws the parts its kind has (a sealed value is dots and the words "hidden": there is no
  reveal here), its extra fields, a note and the recovery-code panel, then favourite, tags and Archive. An archived account's page says ferrets cannot see it and offers Unarchive
  instead of the ferret switch.

## Who reads the terminal

A secret input's green flag, the code exception, a secure-copy rule's destination and a saved login's
one-tap match all rest on ONE question: which program will read what the owner types? The daemon answers it from
the kernel (`TmuxInputTarget` with `KernelProgramProof`, `packages/daemon/src/adapters/system/kernel-program-proof.ts`),
never from the name `ps` shows. Before this (#1218's review, &B112) every one of them trusted that name, for the
foreground group's LEADER only, and both halves were wrong:

- **The name is the process's own.** Any process can rewrite it: `printf sudo > /proc/$/comm; read -s X` makes `ps`
  print `sudo` for a shell, and on macOS `ps -o comm=` is argv[0] (`exec -a sudo bash`). The input then said green
  "sudo is asking", locked for 10 s, and the owner's password landed in a variable the ferret could read.
- **The leader is not the only reader.** Every process of the TTY's foreground process group can read it: an ssh
  `LocalCommand` or `ProxyCommand` child, or `sudo … | sh -c 'read -s X'`, a pipeline a real setuid sudo leads.
  Which one wins a read is a race, so naming the one that is blocked in `read` (`/proc/<pid>/wchan`) would not say
  who gets the next byte, and a setuid process's wchan cannot be read by this account anyway.
- **A process of another session can read too.** The pty belongs to this account, so a ferret can `cat /dev/pts/N`
  from any other terminal: it has no controlling terminal there, so job control does not stop it.

So the daemon proves the GROUP or nothing:

1. Every process of the foreground group (`ps -t <tty>`, every row whose group is the terminal's foreground group) is
   proved, one by one. A process is proved when it runs **setuid root** right now (effective uid 0, real uid not: only
   a root-owned setuid file gives that) under a getpass name (sudo, sudoedit, su, doas, passwd); or, on Linux, when its
   **executable** (`/proc/<pid>/exe`) is what a root-controlled bin folder resolves its name to (the folders and walk
   of the [secure-copy rule](secure-copy.md#pasting)). The exe proof says WHICH system program runs, bash included;
   what the name is worth is each decision's own. A process root runs outright (`sudo -n bash -c 'read -s X'` leaves
   one) is never proved: its executable cannot be read, and it is whatever a ferret with a cached sudo started.
   Separately, the daemon may note a program every member runs that is proved only through the owner's OWN Nix
   profile (`~/.nix-profile`), and only under a name no root-controlled folder holds that is no password or code
   program. That note is the daemon's own, never on the input's facts; it earns no green and no one-tap,
   and only a secure-copy rule the owner allowed for it ([secure copy](secure-copy.md#programs-in-your-own-profile))
   reads it.
2. No process whose controlling terminal is another (or none) holds the TTY open: on Linux every `/proc/<pid>/fd`,
   each descriptor matched by the DEVICE it reaches, not by how its path is spelled; on macOS `lsof` and `ps`. A
   process of this account whose descriptors cannot be read (one can make itself not dumpable) makes the answer
   unknown, with one exception every systemd login has: systemd's own PAM helper `(sd-pam)`, singled out by the
   kernel, its name only one check among them: its parent runs a root-owned `systemd` this account cannot replace,
   it started within a second of that parent, it is that parent's EARLIEST child (other children start in the same
   second), and it is named `(sd-pam)`. A second hidden child of the manager stays unknown. tmux itself holds only
   the pty's master side.
3. Then `program` is the ONE program every member is proved to run (two different programs, such as sudo leading a
   proved `sh`, are unverified), `recognisedConsumer` says it is a program that asks for a secret, and `trustedProgram`
   says every member runs setuid root. Anything unread, unproved or thrown leaves `program` out: the input is
   **unverified** (amber, never green), the lock stays full, the code exception is refused, no secure-copy rule matches
   and no saved login is the one-tap choice. A member that joins the group after the input changes the facts, so the
   write refuses with nothing typed.
4. **Line mode too.** A proved program that RELAYS keys (`ssh -t` to a remote shell, `docker exec -it`) hands them to a
   reader outside this machine's foreground group. A real password prompt (getpass, readpassphrase, Go's
   `ReadPassword`) reads a line; a relay puts the terminal in raw mode. So green, a secure-copy rule's match and the
   one-tap saved login also need the terminal in line (canonical) mode, as the old short lock did. Otherwise the
   input is amber: "The terminal is not reading a line…".

Raising an input to a password from the NAME (`sudo` in `ps`, or the prompt line) still happens: a fake name there only
makes the input stricter.

- **GAP: a macOS daemon proves only setuid programs.** No reading of a macOS process's executable is wired, so ssh,
  gpg, psql and every other program there is unverified (amber); sudo and su stay green.
- **GAP: another account's processes are not looked at.** They cannot open this account's pty for reading unless
  they are root, and root is outside this model. A setuid-root process whose descriptors cannot be read is passed over
  too: it is a program root placed, the same trust its proof gives.
- **GAP: the name of a setuid program is the caller's choice.** Whoever starts it picks the name: a link's name on
  Linux, any argv[0] on macOS (`exec -a sudo /usr/bin/<another setuid program>`). So the proved `program` of a setuid
  process says only that root placed it and that it runs under a getpass name; the input may say sudo while another
  setuid program reads. What reads the value is still a program root put there, and no common setuid program is known
  to hand what it reads to its caller.
- **The stranger scan is a look at one moment, and best effort against this same account.** A TTY opened after the
  final look, or held outside any descriptor table, is not seen.
- **A ferret that can already run sudo without a password is root.** Nothing here holds against it.
- **The proof is as old as the last look.** The write still only ENQUEUES ([honest limits](#honest-limits)); a process
  that joins the group, or execs, between the final look and the program's read is not seen.

## A sign-in is one request

A site's sign-in used to be as many requests as the site had pages: one for the username, another for the password, another for
the code, and a ferret that had to guess each time what to wait for. Now a sign-in the machine can read is **one request**: the ferret
waits on one id, the owner answers one request that changes what it asks, and the machine takes the sign-in to its end. This chapter has
a part for each hand that built it: Browsers and Accounts (here) and the Vault (the holder, the run and the Save question).

<!-- Browsers and Accounts: what reads the page, drives it and keeps the way. The Vault's paragraphs follow under their own headings. -->

### Browsers: what reads and drives it

Browsers **reads the tab, drives it and decides whether it worked**; it holds no value and never asks for one. The drive
(`daemon/tools/sign-in-drive.ts`) is one loop over the Vault's `SignInRun`, built on the same page reader as a sign-back-in
(`RecoveryPage`: its guard, its page lifetime and its document check, so a read of a page that changed under it fails instead of
being believed):

| The page is at                                                                     | The drive                                                                                                                                                                   |
| ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| a username, password, login (both) or code step the reader is sure of              | `run.step(...)` with the boxes the reader proved; the Vault types and submits. Then it waits up to 20 seconds for the page to change. The same step again: `step` again.    |
| "is it you", a consent screen, a box it cannot tell, an app access, a phone number | the owner's: `run.person(...)` and the tab is handed over as `browser_ask_owner` does; when it comes back the page is read again. Nothing is pressed or typed.              |
| a provider's "approve on your phone" view                                          | `run.person({ kind: 'phone', number })` with the number the push reader found (1 to 3 digits). The same request shows it; **no separate phone request is raised** in a run. |
| an account chooser, an error, "Continue with ...", "Stay signed in?"               | the ferret's: after the page settles, `run.yours(...)` gives the tab back, only once no typed secret stands in it. The next readable step takes it again.                   |
| an address a value may not go to, a page it can't read                             | nothing is typed; the run ends (`stopped` before a value, `unclear` after).                                                                                                 |

What the ferret is told when it has the tab back: "This page needs a press. If it asks to stay signed in or to trust this browser,
choose No or Not now unless the owner said otherwise. Then wait again with `input_wait`." If the Vault says `closed` twice (a typed
secret may still stand there) the run ends `unclear`.

**What counts as a step** is the reader's boxes, judged by the drive: a passkey link beside the boxes ("Sign in with a passkey") does not turn a
confident step into a verification (`boxesStep`; the saved-account recovery keeps its own reading); an email box counts as a sign-in only with
evidence of one (a sign-in button, a password form, a chooser or a sign-in address), else the page is just the site (a newsletter box); a
lone code box only on a sign-in address or when it follows a step the drive typed, through presses and a person's step but not through a page
of the site. A **frame from another site** (a captcha, a tag manager) does not stop a run: the reader looks at the boxes of the main frame and
the Vault compares the frame of the very box before it types. The same step in the **same document** counts as asked again only after 6
quiet seconds (the page may still be working); a new document counts at once, once it stood still.

**A person's step may take minutes**, and the page may move meanwhile: while `run.step` waits the drive reads the page every 2 seconds, and a
page that settled on something else (two looks) is met by `withdraw()`: the waiting call is taken back and its answer read: `typed` (its write had begun, the page moved BECAUSE of it: go on as after a typed step, the page before is the baseline) or `moved` (read again, no refusal). After `moved` the page gets 500 ms and the call is not counted among the 24 steps (40 in a row end the run); a ferret's act that is no press, made while the step waits, ends the run too. `by_hand` (the Vault will not type there: a captcha, a box it cannot tell) goes the way of a person's step. The whole drive is 31 minutes (the Vault allows 15 to the first value and 15 after it). A run that ended before any value was typed, Stop included, offers no second run on the same document: the next `browser_request_input` there is today's request. The door tells the Vault the step it read (`first`).

**The ferret is never held up.** The tab it is given back ends the run at once at its first act that is no press (`unclear`, or `stopped` before a
value), and after 3 minutes; the sentence ends "If you are signed in already, go on with your work; this ends by itself." A phone page is asked of
the push reader before it is given to the ferret or to the owner, and counts with or without the number it shows. The machine's own window has
no ferret: a page that needs a press after a value is the owner's there, as a person's step.

**The drive reads through its own act runner** (`sign-in-reader.ts`), not `kernel.act`: the kernel stamps what runs outside a call as the
ferret's, and the Vault's lock refuses the ferret on the tab from the first typed value. The drive's runner allows a `read` and refuses every other
op, so "it presses and types nothing" is true by construction. A person's live view of the page asks no act runner for its frames, for the
same reason.

### The five facts of "it worked"

The drive ends a run `worked` **only with all five**, and one missing is `unclear` (no Save question, no way kept):

1. The Vault typed and submitted the last step.
2. A new document or a new address after it (a single-page site that only changes its address counts; a page that changes in place does not).
3. Two looks, 2 seconds apart, with no sign-in step, no account chooser, no verification, no password form and not a sign-in address (`loginAddress`).
4. The tab is on the address the run began for, the one the tab came from (a provider's sign-in), or another page of **the same site** (`daemon/tools/same-site.ts`: `https` only, http only on this machine; one registrable name by the repo's one list of public endings, `tldts` with private domains, the same list Browsers' challenge reader uses, so `co.uk` takes three parts and `a.pages.dev` and `b.pages.dev` are two sites; a numeric address, `localhost` or a name without a dot only the very same address; another port is another site). When it is not the address it began for, the end says where it landed (`landed`).
5. Nobody but the Vault acted on the tab since the **last typed value**. A press or a person's step **before** it is fine. The owner taking the tab over and finishing by hand is not (no Save question). LOOKING is no act: the app sizes the picture (`resize`) and follows a page (`activate-page`) when the owner only watches, and neither is listed. Every write passes ONE gate at the kernel seam (`daemon/tools/counted-act.ts`, wrapped once in `daemon/index.ts`): if the act runner says an op writes, the act is **in flight** from just before it runs (the landing waits and no step is made while one runs) and joins the list when it **ends**, also when it failed (a failed act may have moved the page). An act a hold refused never runs, so it is never listed and the list only grows. Every entry has a running NUMBER that is never reused, and a run reads "the acts after number n" and remembers the newest number (never a place in the list, which a trim at 4096 would slip). What nobody announced is `other`: only `browser_click` (its selector) and `browser_open` (its address) say more, for their first write; a key press is `other`. Who made it is the kernel's stamp: `ferret`, `warden` and `owner-tools` are the ferret's side, `owner-viewer` is the owner, the Vault's own hand (`owner-input`) and the machine's own recovery windows count for nothing. A person's own typing or press in the live picture does not pass the act runner: it is recorded where it lands, as the owner's act, every keystroke its own entry (never bundled into an older one: typing before the run, or in a step we asked for, must not hide typing after it); during a person's step the machine asked for it counts for nothing. A page the ferret opened on another site is its own work, not this tab's.

One exception is allowed after the last value: a ferret that **only pressed buttons** (`click`, nothing else: no key, fill, navigation,
script, upload or second tab of its own) on this run's own addresses, as told ("Stay signed in?" → Not now; "Text me a code" before the code). The two looks then count
from its last press, and the end carries what it pressed (`pressed`): the button's own words as the page says them (found from the selector it
pressed in what the drive read before; a claim, so cut to 40 characters and shown as plain text), or "a button" when it has none. A press between the
password and a code stays named when the code works; a password box asked for again after such a press, or any other act, is `unclear`, never `worked`.
A person's step the machine ASKED for (`run.person`, the tab handed over and given back) is fine too: the looks start from the hand-back, and a
password box after it is the site asking again, so not certain.

**The limit.** "It worked" is what the **browser saw**, never what the ferret said. A false page that takes any password and then
shows a quiet page on the same address looks the same, so a Save question can be shown for it. The save is bound to its exact address,
so it opens nothing on the real site; a false page is the owner's to notice (the Save question names the address and the username).

**`oneSite`.** A run that worked says `oneSite: true` when every address a value was TYPED at (the origins of the steps the Vault typed; a person's step does not count) is the same site as the first, by the same `sameSite` as fact 4; one single address is one site. Two names under a public ending (`a.pages.dev`, `b.pages.dev`) are two. Otherwise the word is left out, and Accounts may sign in only at the password's address.

### The three doors

All end in the same drive; **the ferret never decides that a page is a sign-in**: the daemon's reader does.

1. **`browser_request_input` on a ferret's own page** (`daemon/tools/sign-in-doors.ts`, `SignInDoors.offer`). After the page is resolved
   and before a request is raised, the reader reads the step. A run opens only if **all** hold: the reader is sure of the step; the page is
   in the shared profile (not incognito, not a secure ferret); the ferret's boxes are exactly the boxes the reader proved (a box named
   by `ref` cannot be proved, so it is today's call); the profile's login turn is free; and the Vault opens the run (it refuses a site
   where a page script ever ran, and one a saved account signs in to). For that last refusal Accounts is asked for the ONE saved sign-in of
   the page's address (`BrowserIdentityGuide.savedFor`, the choice `sign_in` makes: one clear account, not Never, no other account signed
   in there in this profile, one yes of the app, no live grant); with one, the same run opens with it, so an account never used before is
   one press here too; with none, the call is today's request. The answer to the ferret carries the run's request id and one
   sentence: the machine takes this sign-in to its end, wait with `input_wait`, the tab is closed to you until it ends. Otherwise the call
   is exactly today's request.
2. **`sign_in { site }` with no saved account.** The call used to stop at `account`. Now the machine opens its own window at the address
   the ferret gave (`fresh-url.ts`: a URL keeps its path, `https` only; a bare host opens its front page) and runs the drive there. The
   answer is `waiting` on the one request. A page with no sign-in step is `stopped` (with the fixed fact `noStep: true`), with one sentence that asks for the address of the
   login page itself. When the Vault refuses because a saved account signs in at the page the address led to, the answer is `stopped` with
   `savedAt` (that page's host) and the window closed: nothing was asked or typed, and Accounts goes on with that host. Accounts may also
   hand the door `signIn` (one saved, Ask first sign-in it chose): it goes to the Vault as it is. Door 1 takes it from
   Accounts alone, and a ferret can never name one: `sign_in`'s input is unchanged. The window closes at the end and the profile stays signed in. A page that needs a press has no ferret to give it to
   in this window: before a value it ends `stopped`; after one ("Stay signed in?") it is the owner's, as a person's step, so the Save is kept.

3. **A saved account whose session ran out** (`SignInDoors.whole`, called by the recovery of `daemon/tools/recovery.ts`). `sign_in` asks only
   while the graph does not hold the account as signed in, so after the first time it answers "signed in", the ferret opens the site and
   finds the login page. Accounts' `next` then says `whole: true` on its `raise` only when ALL hold: the step is the site's OWN password
   sign-in (no provider leg), the account holds a password, its switch is Ask first, the strength is the app's and no live grant of THIS
   ferret in THIS profile covers it (the just-in-time grants answer, `JustInTimeGrants.askedFirst`: no second rule lives in Accounts'
   recovery). Anything that cannot be read is no. Browsers opens the Vault's run (`openSignIn` with `signIn`) only on the ferret's own
   page (never the machine's window), when nothing was carded or handed over in this recovery and the page is at the address the ferret
   opened; the recovery **lends** the profile's turn it already holds (nobody begins a second one) and releases it once, at the end. The
   owner answers the one request with one press on the saved account, and the ferret is told one sentence: wait with `input_wait`, the tab
   is closed to you until it ends. The run's end is the recovery's answer: `worked` is `answered` (the page is read again and ends as
   today on the observer's fresh proof, which the Vault's signed-in report gives); every other end (Stop, the time, the ferret, a page
   that moved) is `refused` and ends the recovery. A run that ended before any value was typed is not offered again on the same
   document. Not opened (a refusal, no Vault, a script ran, a secure ferret, another profile): the request is raised exactly as before, and
   there are never two requests. Use automatically, Never, the passkey or off strength, a provider leg and a live grant stay as they were.

While a run holds a tab, a ferret's call on it is refused at once with "The owner is signing in on this tab (…); it is closed to you until
the sign-in ends", from the first typed value until the end. The profile's sign-in turn (`beginSignIn`) is taken as for a recovery; if it
is lost the run ends `stopped`. There is never more than one drive per tab.

### The owner's sign-in request

One request from the first step to the Save question (`SignInCard` in `app/features/input/`, routed from `InputCard` when the
request carries `signIn`; its words and the reading of addresses are a file of their own in `app/lib/`). It draws `request.signIn` and decides nothing else.

- **The address is always whole.** The head names the site the sign-in began at, and every field names the address THAT step goes
  to. It breaks after a dot, never inside a part (a hyphen is no place to break) and never with "…". A part longer than the line
  may break, and then the whole address stands once more below. A lock shows only at `https`; `http` on this computer shows none
  and says "not encrypted" in amber. A port that is not the usual one is part of the address. A name with foreign letters is shown
  as its letters and, on a line of its own, in its `xn--` form.
- **Values stay in the fields' own DOM nodes until Send** (as in `InputCard`): the boxes are uncontrolled and keyed by field id,
  so the request redrawing for a new step never touches a half typed value of the same box. Send is the ordinary deliver with the
  `observedDigest` the owner saw; the boxes are emptied at once and put back only when the daemon refused (nothing was taken). A
  page sent to the background empties them and says so.
- **Under a password or a code box**: "<ferret> never sees your password" / "… your code". Under a username: nothing.
- **A step that goes wrong** is one amber box of two sentences over the box: "The site did not take the password. Type it again.",
  "This code was too old. Type a new one.", "The site has changed. Ferretry asks step by step now. Nothing more was typed."
- **A phone approval** says "Approve on your phone", the number large and "Pick this number there."; with no number, only what to
  do. A person's step says it is theirs. Neither has a box or a Send. Nothing else the site says is shown.
- **Stop asks nothing**, throws away what was not sent, and says what was typed: "Stopped. Your username was typed there; the
  password was not."
- **Save** is the same request: the question, the name (changeable), a check mark with the full address at each of Username and
  Password, "Code: asked each time" only when a code was typed, "Only used at these addresses, and only after your press.", a
  ferret's press as plain text (`A ferret pressed "Not now" after your password.`, or "a button" when it had none), "You landed on …"
  only when it is not the start, "Where did the code come from?" (App / Email / SMS, none chosen beforehand, only when
  `askCodeFrom`; Save works without an answer), the buttons Save and Not now, and the quiet line that Ferretry keeps the steps and
  never what was typed. Past `save.until` it says "Too late: nothing was saved." and offers neither. Save and Not now are
  `POST …/input-requests/:requestId/save` (`SignInSaveBodySchema` → `SignInSaveResultSchema`); the request shows the sentence it returns.
- On a phone the box and its button are brought into view when a box takes the focus and when the keyboard changes the visible
  area; a box that wakes up takes the focus only when the owner was already in THIS sign-in (a box or a button of it had the focus) and types nowhere else; another sign-in in the same place starts with no focus taken. A password typed but not sent is emptied when the sign-in moves on to a step at another address.

The saved-account request ("all fields", "Use automatically") is not this one.

### Accounts keeps the way

`state/accounts/sign-in-ways.json` (mode `0600`, `format: 1`, read through the kernel's state store like Accounts' other files) holds **one
way per exact start origin**: the steps as origins and kinds (and where a code came from), with `learnedAt` and `workedAt`. The kinds of a step are a closed list: a new kind needs a new `format` and its step in the reader, because an older release refuses a kind it does not know. At most 200;
the one that worked longest ago goes out. It holds no path, query, username or page text, and **no ferret tool or route reads or writes it** (the Vault's `way`, `keepWay`
and `forgetWay` on `input.saved` do). A file that cannot be read means **no ways**, never a refused sign-in, and it is **never
written over**: `keepWay` and `forgetWay` raise and the Vault drops the lesson, as for the other Accounts files.
`account_hint` does not say that a way exists.

**The owner can see and forget them.** `GET /v1/accounts/sign-in-ways` (`secrets` use) answers `{ v: 1, ways }`, the one that worked
last first, each `{ start, steps, workedAt }`; `DELETE /v1/accounts/sign-in-ways?start=<address>` (`secrets` configure) forgets the
steps of that ONE exact address (never a path, a pattern or a sibling subdomain or port) and answers `{ start, forgotten }`, where
`forgotten: false` is no error. Both are persons only: a ferret is refused. A file that cannot be read makes the read AND the forget
say so in one sentence (`500 sign_in_ways_unreadable`), never "none", and the forget changes nothing. Forgetting takes the steps and
nothing else: no account and no saved login. Settings › Accounts draws it as "Sites Ferretry knows the steps of" (nothing is drawn
while there are none), and `fy account ways [--json]` and `fy account ways forget <address>` do the same at a terminal. An address
is shown as it is stored, which is already its `xn--` form when the name has foreign letters.

### Terminals keep today's requests

A terminal sign-in is not one request. A terminal has no page for the daemon to read twice and no address to compare, so none of the five
facts can be seen; its password prompt, its device code and its `sudo` stay today's requests, exactly. The later step that could change this
is the person's own "It worked" in place of the proof.

## Honest limits

- **Not a sandbox.** An agent running as the owner's user that builds a capture program and talks the
  owner past the warning can get the value. So can one that reads the admin token and calls deliver
  with a saved secret. The bridge **reduces accidents and makes phishing visible**. It is the same
  boundary `sudo` has ([secrets](secrets.md)). Answering and cancelling are owner-only by an
  honest-client rule, as everything under the admin token is.
- **A hand-typed value is masked for the window only, and masking is best effort.** Afterwards a program
  that echoes it is not masked, unless the value was saved to the vault, and a value it cannot recognise
  (cut at a row edge, wrapped, inside an escape, printed differently) is shown.
- **Declared GAP: nothing is held from the ferret after an answer.** A page or program that echoes a password in the
  clear, in a form masking does not recognise, is readable by the ferret at once. This is the owner's explicit call
  ([no lock after an answer](#no-lock-after-an-answer)): the old quarantine and page hold were the boundary behind the
  mask, and they are gone, with their restart replay lock, their journal and the owner's end / "Show anyway" routes.
- **The audit trail is best effort.** Each input's acts are recorded through the common audit log, which
  reports a persistence failure instead of propagating it: a record the log silently loses is lost. (The owner's
  "end quarantine" and "Show anyway" acts are gone with the quarantine, so nothing is audited for them.)
- **A pre-approved fill is for honest-client ferrets** (RF-5 is no-go: nobody can be walled on this machine). Ferrets
  here can read Ferretry's own files, so this stops misuse through their tools and page text, not a ferret that goes
  around Ferretry. A ferret that reads the admin token or `secrets.key` through its shell can already do everything a
  grant allows, and more: against it a grant is moot, not weakened. What the matcher still holds against is a
  ferret using its tools normally (it can only ask; the owner decides, a passkey confirms, the daemon matches) and page
  text or terminal output steering where a value goes: it can't approve a grant, or move a fill to another
  origin, a frame, a hidden or text field, or a renamed program.
- **The field is emptied; a page's own script state may still hold the value.** A framework (React, Vue, a form
  library) keeps a copy of what was typed in its own state, which the clear does not touch and which a page script
  can read. A sign-in that swaps the form without a new document leaves that copy behind too. A tap has the same
  property.
- **A terminal line is proved by the program's START NAME, not its binary.** The kernel proof names a setuid-root
  program by the name it was started under, so a program root installed (`passwd`, `chfn`) started through a link
  named `sudo` reads as `sudo`, and the approved password goes to it. With full sudo that gives nothing beyond the
  approval; under a restricted sudoers it could set a password the ferret then knows. Approve a terminal line only
  where that is acceptable.
- **A `plain` value is visible by design.** It is marked on the input.
- **A browser value drawn into pixels outside its sensitive field can appear in a screenshot.** The field itself is
  painted over; a canvas or generated image elsewhere is outside that mask.
- **A slow submitted login can lose its field before it changes documents.** Submitted browser fills clear at about
  three seconds. If the page has not moved on, cleanup reports `did-not-move-on` and suspends the owner's
  pre-approved rule. A login needing longer must be retried with that limitation in mind.
- **A one-time `code` is weaker than `private` on purpose** (the owner's decision, see [one-time codes](#one-time-codes-code)).
- **Not zeroed, not locked.** Strings are immutable in the runtime. "Dropped" means unreachable. Swap
  and core dumps are out of scope.
- **The guard is compare-and-ENQUEUE, not compare-and-deliver.** `if-shell -F` evaluates its condition
  inside the tmux server's command queue, and the branch's `send-keys -H` then only **enqueues** the
  bytes into the pane's pty buffer. tmux does not wait for the program to read them. So what is proven is:
  at the instant of the queue, the pane (by id), its shell pid, the foreground _command name_, the cursor
  row and liveness were what the owner was shown. What is NOT proven, and cannot be with tmux's formats:
  the foreground **process group** and the terminal's **echo flag** (tmux has no format for either), and
  anything that changes between the queue and the program reading the bytes. In that gap the foreground
  can become **any** command (a different name as well as a same-named replacement), echo can flip, and
  the prompt can change; the bytes then go to whatever reads the pty next. Unit tests pin each of these as
  a declared limit. One unit test pins the gap (`DECLARED LIMIT` in `terminal-target.test.ts`). The remaining defences are the owner's warning input, the risk flag, the
  short window and the masking above. The `if-shell` syntax itself is exercised against a real tmux
  in CI (`tmux-input-guard.test.ts`); if a tmux build rejects it the write fails closed as _uncertain_,
  never as a silent type.
- **A value cut by the capture window is not matched.** The viewer
  masks what one capture holds; a value whose head scrolled out of the capture, or a fragment at a row
  edge, is not found as a whole. Nothing hides the pane after the write, so this is reachable at once.
- **An uncertain write is not a retry.** If the single write fails or throws the owner is told the
  value may have been typed, and must raise a new request. Typing it again could put the password in
  the wrong place twice.
- **The value never appears in a process's arguments.** The guarded write (`tmux if-shell -F … send-keys -H`) is delivered on stdin to tmux, never in argv (#1115), so it is not readable from `/proc` or `ps`.
- **A saved login is as safe as the vault's key.** The sealed document sits beside the vault under the same
  key file: it fails safe when one file is copied somewhere, and protects nothing against someone with this
  user account ([secrets](secrets.md)). An agent that reads the admin token can deliver a saved login into a
  capture program it built; the input, the risk flag and the exact match make that visible, not impossible.
- **A 2FA seed beside its password is one factor.** That is why it is opt-in with the warning above.
- **Matching is exact and by the PROVED program.** `sudo@studio-box` is the proved program's name and this machine's
  name; a terminal whose program is unverified has no key, so a shell that renames itself `sudo` never makes the sudo
  login the one-tap choice (the owner can still pick any entry by hand, under the amber "unverified" flag). A `ssh` destination is read from the command line and can be wrong; it then
  matches nothing.
- **No migration from the first saved-login format.** An index written before versioned keys (an entry with
  `password: true` and no `seals`) does not parse, so the store reads as damaged — it fails closed: nothing is
  typed from it, nothing is swept, and every sealed value stays masked. No saved logins exist in a release yet,
  so the premise is a fresh store; a daemon that has one must remove `login-entries.json` and
  `login-secrets.json` and save the logins again.
- **GAP: no QR import yet.** A 2FA seed is entered as text; reading it from an uploaded QR image is a
  follow-up.
- **GAP: the ferret's hint and the target's key are not journalled**, so after a restart a request is offered
  saved logins again from what is re-observed, without the hint.
- **The relay carrier is not known where the owner is identified.** A paired device is recorded as
  `direct` in the audit record even when it came over the relay. GAP: `INPUT_MAX_REMOTE_DELIVERIES_PER_HOUR`
  is declared but not enforced yet, which waits on the carrier being known.
- **Today's transcript.** If an agent `terminal_send`s a password itself, the harness transcript keeps
  it. This bridge is how an agent avoids doing that; it does not scrub what an agent already did.

## Phases

| Phase | What                                                                                                                                    | State       |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| P0    | This contract and the schemas                                                                                                           | done        |
| P1    | Terminal secret and plain: service, agent tools, deliver and cancel, `fy input`                                                         | done        |
| P2    | The app input, inputs of several fields, `chain` steps                                                                                  | done        |
| P3    | Saved logins (one tap), "Save as", 2FA codes, `fy account` (alias `fy secret entry`), Settings › Saved logins (now Settings › Accounts) | done        |
| P4    | Pages: browser fields, field shot, page holds, passkeys off, captcha handover                                                           | done        |
| P4b   | Login recipes: steps, daemon-observed facts, ferret proposals the owner approves                                                        | this change |
| P5    | Multi-step chains, consumer configuration, a per-daemon remote cap                                                                      | later       |
