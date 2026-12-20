# Secure copy: moving a value the agent never sees

An agent often has to move a value from one place to another: click "Create token" on one site and put the
token into another site's settings, or run `gh auth token` and paste the result into a prompt. Doing that
through the agent puts the value in its context, its transcript and every log of the turn. **Secure copy**
lets the agent move the value **by name**:

1. The agent asks the **daemon** to capture a value: a page element, the page's clipboard after the page's
   own Copy button, or what a command prints.
2. The daemon reads it into memory under a handle, `sealed:<name>`, and tells the agent only facts about it.
3. From that moment the value is **masked** wherever the daemon scrubs text.
4. To use it, the agent pastes the handle into a destination. A paste always needs the owner's approval,
   unless the owner approved that route in advance.

The wire contract is `packages/plugins/accounts/contract/routes/secure-copy.ts`. This page says what it means and what it
does not promise.

> **State on 5.0 (units 1 and 2).** Capturing a command's stdout, a page element or a page's clipboard, the masking,
> `secure_copy` / `secure_list` / `secure_discard` / `secure_paste`, pasting into a terminal, a page field or the secret store, the
> owner's rules and the app's **Allow paste** input are all wired. So are the guards that keep a value out of the agent's context
> even in a form the mask cannot recognise: [pages that hold a value](#pages-that-hold-a-value) are closed to an agent's read,
> script, log, picture and text wait while the copy lives (for the agent's **HTTP action route and viewer stream** too, not only
> its tools), a picture or script of any page whose text shows a live copy is withheld, a page's other words (a dialog, a
> browser error, a title, a selector that depends on text) are withheld on such a page, and a value pasted into a terminal stays
> masked for the life of its scrollback. **Not built:** `--stdin` / `--secret`
> on the CLI (the `fy browser` CLI unit) and recording which documents the agent read (`pageReadBeforeCapture` is still always
> `true` for a page copy). Each place below says so where it matters. The [phase table](#phases) is the one list. It extends [input requests](input-requests.md) (a paste **is** an input request whose
> value comes from a handle) and [secrets](secrets.md) ("use, never read").

## What the agent is told

Everything an agent ever learns about a copy is `CopyMeta`:

| Field                     | Meaning                                                                                 |
| ------------------------- | --------------------------------------------------------------------------------------- |
| `handle`, `name`          | `sealed:vercel_token`, the name the agent chose                                         |
| `from`                    | Where the daemon read it: the program's base name, or the page's origin (`https://…`)   |
| `length`, `lines`         | How many characters, and how many lines. A count only: never a prefix, digest or class. |
| `capturedAt`, `expiresAt` | When it was read, and when the daemon lets go of it                                     |
| `state`                   | `live`, `discarded` or `expired`                                                        |
| `exposure`                | Whether the agent may already have seen it (below)                                      |
| `uses`                    | How many times it has been pasted                                                       |

A command copy also reports how the command ended (`exited` with its code, `timeout`, `spawn_failed`) and its
**stderr**, with the would-be value masked, then put through the vault redactor, and cut to 2,048
characters. A vault that cannot be opened withholds stderr. Stderr that holds any piece of the value (six characters or more
in a row, or all of a shorter one) is withheld whole, because masking only recognises the whole value. **Stdout is never returned.** No schema here has
a field for the value; a protocol test walks every schema to keep it that way.

## Who is handed the reach

The capture runner and the masking registry are `VaultApi.captureCommand` and `maskCopy`; the page reach is Browsers' `copy`.
They are **per-needer**, and the precise rule is not "everyone but Accounts is stripped":

- **Accounts** is handed them (the Vault's own constant, `SECURE_COPY_OWNER`), and Browsers' `copy` reach too.
- **A trusted core caller** (a plugin the kernel marks core) is handed the Vault's **full** reach, these members included
  (`per-needer.test.ts` pins it). That is the existing trusted-core architecture, not a getter for agents: no agent tool, route
  or public API returns a value, but the trusted internal seam does hand raw output back (`captureCommand` returns the program's
  stdout to the sealing service, which stores it and never forwards it).
- **Every other plugin** gets fresh Vault objects without `captureCommand` or `maskCopy`, and Browsers' port without `copy`.
- `pageTakenOver` (Browsers' report that a person took a page over, which ends waiting pastes) goes to Browsers and core callers
  only: any other plugin could only cancel inputs with it.

## Capturing

| Source      | What the daemon does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | State |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| `command`   | Runs `argv` with **no shell**, in the session's folder (or `cwd`), through the **Vault's** child runner (`VaultApi.captureCommand`: Accounts and the trusted core callers, see [Who is handed the reach](#who-is-handed-the-reach)) on **its own sealed child path**: the nine names v4 let a child inherit (`PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`, `LANG`, `LC_ALL`, `TMPDIR`, `TERM`) and nothing else. In particular **none of the git/gh tool environment** (the proxy variables, the ssh agent, `GH_CONFIG_DIR`) the host gives an ordinary `git` or `gh` child, whatever the executable is called: a name is no evidence that a program is the trusted tool, and a proxy URL can hold a password. No admin token, none of the daemon's own secrets, stdin closed, a timeout (30 s, 60 s at most) and a byte cap. Stdout, trimmed unless `trim: false`, is the value. It needs the owner's Terminals switch. **GAP:** the runner does not locate the program on disk yet, so a copy records no `from.path` and **no rule matches a command copy**: every paste of one asks the owner.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | live  |
| `browser`   | Reads one element of a page the agent opened or was handed (not one taken over), by `ref` or `selector`, in the page's own queue: its text, a field's value or one attribute. White space around it is dropped. Its origin is the FRAME's the element is in, and the browser names the document it was read from (a page that navigated mid-read copies nothing). It goes through Browsers' own checks, which Browsers repeats **inside the page's queue** right before the read: the "What agents may control › Browsers" switch, a page of the ferret's own (opened or handed, or a popup of those) and **nobody holding it** (a switch turned off, a page handed back or a takeover that lands while the copy waits its turn each refuse it before the read; a takeover is `taken_over`). The value is masked and held before the queue moves on. **Not built yet:** the page read's other in-queue checks (a pending input value, the owner's hold). A field's value, or the text of an element anyone may edit (`contenteditable`), is `editable`: no rule matches it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | live  |
| `clipboard` | What a page put on the clipboard with its own Copy button (an API key shown once). The agent presses Copy by a selector or ref (not by reading the page: that would put the value in its context), then `secure_copy` with `{ kind: "clipboard", key }` names that page. The daemon's browser worker reads the clipboard in **a context of its own**, with the `clipboard-read` permission for one made-up origin (`https://clipboard.ferretry.invalid`) that no tool can name, list or script, and **no agent page is ever granted `clipboard-read`** (a page script asking for it is denied). The clipboard is **emptied right after it is read, and the empty is CONFIRMED** (the worker writes an empty text and reads it back): so a Control+V the agent presses itself carries nothing. **When the empty cannot be confirmed, the capture still succeeds but the clipboard counts as still holding the value**, and that is **state of the browser's own, not a copy**: the page it was read from is closed to every agent (every page when the source cannot be told), an agent's keyboard paste chord (Control/Meta+V, Shift+Insert) is refused on every page, and each agent browser call retries the empty first. The copy being discarded or expiring, another copy being captured under the same name and the session ending **do not lift it**; it lifts only when a retry confirms the clear (a browser that is gone has nothing left to empty, which is the private browser's own reset). **A failure after the read does not lose it either**: a page that vanished during the worker's second look at its document, or a worker that failed anywhere in the read, still leaves the clipboard unconfirmed, because nothing said it was emptied. The agent is told so in a sentence. It is filed under the named page's origin and document, queued in that page's own queue like a page read, with the takeover check repeated there, and refused as a page read is when a person holds the page; **nothing is read, and the clipboard is not emptied, when it is refused.** While a clipboard capture runs, `browser.eval` is refused on every page of **the browser** (every ferret's), and a capture waits up to five seconds for a script that was already running, refusing (reading nothing) if it has not finished: the check is repeated at the moment of the read, inside the page's queue. It works only where the browser's clipboard is its own: headless, or a real window on Linux's private display. A real window on a desktop that is not Linux draws on **this computer's own clipboard**, which is never read ("this browser is a real window on this computer"). A normal page Copy button and a paste into a field work as in any Chrome: the browser grants each page `clipboard-write` for its own origin, and never read. | SC3c  |

A capture is refused, and nothing is held, when the command fails, times out, prints nothing, prints fewer
than 4 characters (too short to mask without masking it everywhere by chance), or prints more than 16 KiB on
stdout (stderr's size does not count); or when the element is not on the page, holds nothing, or holds fewer
than 4 characters or more than 16 KiB. Capturing needs no approval: the agent could run the command or read the page itself. The
tools are an AGENT's: a person's terminal and browser tool routes refuse every `secure.*` call, so a device granted only
the browser can never reach a command through them.
Capturing **instead** keeps the value out of its context. It does need the "What agents may control"
switch for what it reads: `terminal` for a command, `browser` for a page.

Limits per session: 10 live copies, 20 capture attempts an hour (failed ones count), one live copy per
name. A copy lives one hour by default and four at most.

## Lifetime

- **RAM only.** A copy is never written to disk, the journal, the audit log or a push payload.
- It ends when it **expires**, when the agent **discards** it (`secure.discard`), or when its **session
  ends**. A **daemon restart forgets every copy**; the agent is told there is no such copy.
- An ended copy stays listed, without its value, for 10 minutes, so the agent can tell "discarded" from
  "never existed".
- "Save to the secret store as NAME" is a paste destination (see [Into the secret store](#into-the-secret-store)):
  the copy outlives its hour there, encrypted, used by name and never read back.

## Hiding

From the moment it is read, before anything else is awaited, a copy is held in the daemon's one masking
registry (`EphemeralValues`, the one the input bridge uses) as `[sealed:<name>]`, in every spelling a reader may
meet it in (as read, and without its surrounding white space), until it expires **plus 10 minutes** (it may
still be on a screen it was pasted to). A session that ends lets go of its copies at once, and their masks
run the 10 minutes from then. That masks it in:

- the agent's `terminal.read` and `terminal.wait`, and the live terminal viewer;
- the owner's screen, transcript, journal and process reads;
- a command copy's own stderr;
- a page read, as the page snapshot lays it out: the value's white space collapsed, each of its lines long enough
  to mask on its own (a list of recovery codes, a key's lines), and each escaped as a JSON or YAML string would. A
  page result passes the mask once more as it leaves, so a read that ran while a copy sealed is masked too.

- **Pages that hold a value are closed to the agent, and a picture or script of a page that shows one is withheld**
  ([below](#pages-that-hold-a-value)). A page that draws the value where masking cannot see it (a canvas, an image) is the one
  residual: see its GAP.
- **GAP: page scripts.** With scripts on, the agent can write any text into a page with `browser.eval`, so a rule
  for a page's origin trusts what that page shows, which the agent may have put there. A field's value is never
  matched by a rule for that reason, nor editable text; other text is, so keep page scripts off where a rule names a
  page. Text a page REFLECTS (a preview echoing what was typed elsewhere) is not detected either.

### Pages that hold a value

Masking recognises a value as it was written. An agent that may run a script or read a console can ask for it in another form
(`btoa(input.value)`, its characters one by one, a patched `navigator.clipboard.writeText`), and a picture of a page is pixels no mask
can touch. So, for as long as a copy **lives** (not just a short window after a paste):

- **The guard is the BROWSER's, not the ferret's.** A machine has one agent browser (one profile, one clipboard), so a page that holds
  a value is closed to **every** ferret that uses it, not only the one that sealed it. A ferret that did not seal the value is told
  "a value another ferret sealed" and never its name; the one that did is told the name. A clipboard capture running anywhere in
  the browser closes scripts everywhere in it.
- **A page that holds a copied or pasted value is closed.** Browsers keeps which copies live and on which origins
  (`BrowsersApi.copy.sealed`, told by Accounts: the copy's name, the origins it was read from or pasted into, and a function that
  answers when it ends; **never a value**). An agent's `browser.read`, `eval`, `console`, `network`, `screenshot`, `pdf`, `highlight`,
  `download` and `wait_for` on a text are refused on a page of one of those origins. **One gate is asked by every agent path**: the
  tools, the HTTP action route (`POST /v1/ferrets/<id>/browser`) and the viewer stream. The route checks before the act and again
  inside the page's queue; its status answers an agent a covered page by origin only. The viewer stream is **closed to an agent's
  credential while any copy lives** (a picture of a page cannot be masked; a stream that is already open is **ended the moment a
  value is sealed**, with a policy close and a sentence, and what it still held back is dropped). A person's own calls and viewer pass. The sentence says why, until when, what still
  works and how to end it sooner ("discard the copy with `secure_discard`"). Clicking, typing, navigating and a `wait_for` for a
  duration still work. A page is matched by **where it is now** (its host and port) **and by every frame in it**: the document's host and each
  frame's effective origin (a blank or srcdoc frame takes its parent's, a `blob:` frame its inner origin; a `data:` frame, a
  frame with no host or a page with more than 32 frames **cannot be told and fails closed**), asked inside the page's own queue
  right before the act, so renaming a page, reopening it or navigating onto the origin does not lift it, a page of another site
  that embeds the protected one is closed too, and a page whose host cannot be read is treated as covered. **A person's own calls pass**: the owner's tools and viewer are not affected.
- **Output is checked where it LEAVES, not only before the work that made it.** `SealedGate.stamp` is taken when an output begins
  to be made and `SealedGate.mayDeliver(caller, since)` is asked, synchronously, **right where the bytes would go**: the HTTP
  action route's read, picture and status answer after every await that built them, and every frame an agent's viewer stream sends (a
  frame held back for a congested socket is checked again on every retry, and on each chunk). A seal that began since the stamp
  (even one that has already ended again: the output may show it) withholds the output with a sentence and nothing of it is passed
  on; an agent's viewer picture is never delivered while any value lives. A person's output always leaves. **What this does not
  do**: it does not decide which agent may watch which page (that is the viewer-scope check, which composes with `mayDeliver`
  because it takes the caller as a value), and the viewer socket's INPUT is the handover's.
- **An agent's URL actions over HTTP take only http(s).** `open`, `navigate` and `new-page` on `POST /v1/ferrets/<id>/browser`
  refuse a `javascript:`, `data:`, `file:`, `chrome:`, `about:` or `blob:` address before anything is dispatched, the rule the MCP
  tools already hold, so a script address cannot be admitted as navigation on a page that holds a value. A person's own navigation
  is unchanged. (The browser worker itself still takes any address: it cannot tell who asked, so the rule sits at the transport.)
- **It begins at the seal and ends with the copy.** A page copy and a clipboard capture are registered inside the page's queue,
  right after the read and before anything queued behind it. A paste into a page field adds that page's origin when the Vault tells
  Accounts where it typed. It ends the moment the copy is discarded or expires (the registry asks the copy each time), or the
  session ends; the value's _mask_ then runs on its own ten minutes.
- **A page whose text shows a live copy is withheld wherever it is.** Before an agent's `screenshot`, `pdf`, `highlight` **or
  `eval`**, the page's text (what a read could show: visible text, accessibility tree and markup) is masked by the registry; if the
  copy's `[sealed:<name>]` shows, the call is refused with a sentence naming the copy ("a picture cannot be masked"; "a script could
  return it encoded or split"). A page whose text cannot be read (too long) is refused too while a copy lives, not guessed. This
  covers another origin's dashboard that shows the same key, and a command copy (which closes no page). Reading that page as text
  still works and comes back masked. The owner's own viewer stream is unaffected.
- **A closed page says nothing else of what it shows.** The words a page puts in other channels are withheld from the agent on a
  covered page: a **dialog's message** is replaced by a fixed sentence (the dialog is still reported, and `browser.dialog` still
  answers it), a **browser error** (which can quote an element or the page) is replaced by one fixed sentence, and `browser.list`
  / `browser.tabs` / the status show the page's **origin and a fixed title, never its title, path, query or fragment**, and a page
  is judged covered by its address **and by the host of every frame in it, read from the live page** (so a page that merely embeds
  the protected site is listed by origin too). **Every selector an agent names is accepted only from a parsed safe structural
  subset, and anything else is refused (fail closed)**: element names, `*`, `#id`, `.class`, attributes whose value is structure
  (`type`, `id`, `name`, `role`, `data-testid` and the like), the structural pseudo-classes (`:nth-child(…)`, `:first-child`,
  `:nth-of-type(…)`, `:enabled`, `:disabled`, `:checked`, `:visible`) and the combinators; `id=`, `data-testid=`, `nth=`, `visible=`, `role=` with
  options but never a `name`; and `xpath` of element names, `*`, `.`, `..` and positions. `text=`, `:has-text`, `:has`, `:is`, a role with a
  name, an attribute-value selector on any other attribute, `xpath` with an attribute test, function or string, and any syntax this file
  does not know are refused. The same gate is asked by `browser_type` and `browser_fill_form` (every field's selector), and their
  failures are the one fixed sentence on a covered page. A ref and a wait for a duration still work.
- **A clipboard capture closes scripts while it runs**, so nothing the agent runs can see what the page just copied.
- **Terminal scrollback.** A value pasted into a terminal is held in the masking registry for as long as the session lives (and the
  ten minutes after), not until the copy's expiry plus ten minutes: the terminal keeps the screen, and every read of it, `read`,
  `wait`, tail, logs and snapshots, goes through the one redaction. It holds up to 256 such values per session. **A mask is never
  dropped while its value can still be read**: at the cap a new paste into a terminal of that session is **refused, with a sentence**
  (what was not done, why, and that the masks end with the session), the masks already held are kept, and a copy already held
  stays pastable.

**GAPs, said plainly.** A page that draws the value where no text shows it (a canvas, an image of it) is not detected, and a
picture of it can show it. **The oracles that remain on a closed page** are the ones that do not depend on what the page says:
whether a click by structure succeeds or a structural selector exists (the page's shape, not its words), how long a wait took,
and whether a dialog appeared (its words are withheld, its existence is not). A frame an act itself loads is seen only on the
next call, and a page whose frames change between the check and the read is checked again in the page's queue but not after it.
A `data:` frame, a page with more than 32 frames or an unreadable one is refused outright rather than inspected. The page's text is checked for
the value as written, so a page that shows it only encoded (the agent can't read that, but a screenshot shows the encoded form) is
not withheld. What an agent pressed itself before it captured (a Control+V it read) is not recoverable: capture before you read.
And everything above stops at a value's **lifetime**: once it is discarded or expires, a page that still shows it is open (masked
for ten minutes, then plain), because by then the value is no longer a secret this daemon holds.

### A value the agent had already seen

Masking cannot take back what the agent already read. So a capture says, honestly:

- **`exposure.transcript`**: the daemon searches the end (32 MiB) of the session's own transcript file for
  the value, as it is and as JSON escapes it. `found` means it is in the agent's context and **is not
  protected**: the agent is told so in plain words and should tell the owner to rotate it. `clean` means
  it was not found in what was read; `unknown` means the transcript could not be read. **GAP on 5.0:** Ferrets publishes no
  transcript FILE to search, so every capture answers `unknown`, never `clean`; and `unknown` is treated as exposed: **no rule
  pastes it unasked** (the owner is asked on an input), and an `unknown` copy is never green: its input is **amber** and says
  "Ferretry could not check whether the ferret already saw this value, so it may not be protected; consider rotating it if it
  matters." It says what is not known and never claims that anything leaked.
- **`exposure.pageReadBeforeCapture`**: the agent read, screenshotted or evaluated that very document of the
  page before the copy, so the value may be in its context already. **Not built yet:** recording each such act inside the
  page's queue. **Until then it is not recorded, so a page copy always says `true`: the agent MAY have read the page** (the
  conservative answer, and the one under which no rule pastes it unasked). Its input is **amber** too ("The ferret may have read
  this value on the page before it was sealed, so it may not be protected"), for the same reason: confidentiality was never established.

The agent instruction teaches the rule that makes this work: **capture before you read**.

## Pasting

`secure.paste` names a handle and where it goes: a terminal the agent opened, one field on a page the agent
opened (`{ kind: "browser", name, ref | selector }`), or the secret store. The daemon raises an **input request** whose
value comes from the copy (`InputRaise.source`), so the input, the daemon-observed destination facts,
`observedDigest`, the single guarded write, the quarantine and the audit are all the input bridge's own
([input requests](input-requests.md)):

- **A paste is always a `secret`**, whatever the agent said, and its input says what is pasted and where it
  came from: "Allow pasting sealed:vercel (40 characters from gh) into the terminal. You type nothing."
- **The owner allows it; there is nothing to type.** The deliver body is `{ sealed: true }`: it names no copy
  and no value, and the daemon pastes the copy the REQUEST names. A typed value or a saved login on a paste
  input is refused, and so is `sealed` on an ordinary input. `fy input answer ^A7` allows it at the machine
  (no prompt, so it also works from a pipe); the app's input shows **Allow paste** and no field.
- **An input is for ONE capture.** It pins the copy's `capturedAt` (a capture is always later than the copy its name held
  before), and the write opens the copy only if that capture still holds the name. A copy discarded and captured again under
  the same name while the input waits is another value: allowing the old input ends it as `copy_gone`, typing nothing.
- **The input shows what the daemon saw, never the value**: the handle, how many characters and what kind of source ("40
  characters · what a command printed"), where it came from, where it goes and, for a page, the field's observed type and
  name with the ferret's own label kept apart as the claim it is. A paste that **replaces** a secret says so in its own
  box, and its approval is a destructive button ("Replace secret"). The generic "typing is hidden" line is not repeated on a
  paste input: it says once that you type nothing.
- **The copy is opened once, at the write**, after every check that can refuse without typing. A copy that
  was discarded or expired since the input was raised ends the request as `copy_gone`, with nothing typed;
  so does a paste still waiting when the daemon restarts, because a restart forgets every copy. A copy with
  a line break or a control character is refused for a terminal ("this would press keys").
- **Risk flag**: as for any terminal secret, and never green when the ferret had already seen the value
  ("The ferret saw this value before it was sealed, so it is not protected; consider rotating it.") or when it may have
  (a transcript that could not be searched, a page it may have read first: amber, "may not be protected").
- **Into a page field** it is one field of the input bridge's page request: the input says "into a field on
  <host>", the daemon observes the field and the page's origin, the write is the bridge's own guarded one, and
  the page is held afterwards like any typed secret (pictures refused while held). It needs the `browser`
  switch, as any page tool does, and allowing it from a device needs `browser.use` too. A rule for
  `browser:<origin>` names the TOP page, so it pastes unasked only where the input would be green for every field:
  a visible, uncovered password field of that page itself (not a frame from another site), on https, with no
  challenge showing. Anything the input would flag waits for the owner.
  **The protection is installed in the write's own turn, before the first byte**: the target observes the page's host and every
  frame's origin first, THEN repeats the copy-live and takeover check as the last thing awaited, and the Vault repeats the
  copy check synchronously once more right before the protection (a copy discarded, expired or captured again in between ends
  the input as `copy_gone` with nothing typed); the protection is bound to the capture the input is for (`capturedAt`), so it can
  never reopen another capture under the name. Accounts closes the origins and masks the value there, and a destination that cannot be protected (an
  origin that cannot be read, a frame that cannot be told, a terminal whose masks are full) is **refused with nothing typed**. It
  is never lifted for a write that failed or may have landed (the page may hold the value). It then lasts for the copy's life, as
  [pages that hold a value](#pages-that-hold-a-value) say. **GAP:** once the copy ends, the field still holds the value and a page
  script (`browser.eval`, with scripts on) can read it, so a page paste shares the value with whatever the page runs; a rule for
  a page is that trust, given ahead.
- **A page a person has taken over takes no paste.** `secure_paste` clears the page as a browser tool would (the switch, the
  ferret's own page, nobody holding it). The Vault asks again at the raise and **again right before the write**, through the
  `input.secure-copy` hook Accounts provides, and a third time **inside the destination page's queue, immediately before the
  write** (the last thing asked, after the copy was opened and the attempt journalled and the page held: a person can take a
  page over in any of those gaps, and nothing looked at earlier can see it). A paste input that is waiting when a person takes
  the page over is **refused at once** (Browsers tells the Vault of the takeover, and the Vault ends every waiting paste into
  that page as `refused`/`taken_over`, closing its input and telling the ferret), and one that is allowed anyway ends
  `refused` (`taken_over`) at the check; both type nothing, whether the owner or a rule would have allowed it. A takeover
  caught before the copy was opened (the raise, the proactive refusal, the check at the open) never opens it; one caught only
  at the last check inside the page's queue has already opened it into the daemon's memory, and still types nothing. The
  same turn also asks whether **the copy is still live and still the capture the input was raised for**. That live-copy check at
  the write is enforced by exactly three destinations, each inside its own serialized turn right before it commits: a page
  (its queue), a terminal (just before its guarded write) and a named secret (the store's write turn, see below). A copy
  discarded, expired or captured again while the attempt was journalled, the page held or the write queued ends `cancelled`
  (`copy_gone`), nothing typed, and no value is returned to anyone to decide it (the daemon's own record of the capture answers). The app settles the input (refreshes it and takes Allow away) instead of offering another try. After a handback
  the ferret raises it again.
- **Audit**: `input.delivered` with `source: sealed` and the copy's name, never the value. Each tool call is one `agent.tool`
  record with the copy's length, the transcript answer, the program's base name and which route (never the value).

### Into the secret store

`secure.paste` with `to: { kind: "secret", name: "VERCEL_TOKEN" }` saves the copy as that secret
([secrets](secrets.md)), so a minted token outlives the copy and the ferret uses it as `${secret:VERCEL_TOKEN}`
without ever reading it. It is the same input request, with the store as the destination:

- **Where it lands: a scope.** `to` may carry `scope: "machine" | "project" | "ferret"`. Absent, the secret goes to the
  ferret's **project** if it has one, else the machine. `project` is the project Ferrets stamped on the ferret when it
  started (the Vault asks Ferrets; the ferret's words never name one), and a ferret outside any project that asks for it is
  refused in words and nothing is raised. `ferret` is the caller's OWN id and nothing else, so a ferret in project A cannot
  save into project B or into another ferret. A ferret secret ends with the ferret unless the owner taps **Keep**
  ([secrets › Scopes](secrets.md#scopes-machine-project-ferret)); it is stored at the scoped key
  (`project:<id>:NAME`, `ferret:<id>:NAME`) and its exists check and its write are on that key, so a machine `NAME` never
  makes a project paste "replace". A paste rule names the PLACE as well as the name: `to.scope` and `to.scopeId` (absent: the machine). A rule matches only a
  save to the same name, scope and id, so a rule approved when pastes went to the machine never covers a project or ferret
  save (and the reverse): a save to a place no rule names raises the owner's request. Rules stay add-only at any scope.
- **The name is a suggestion.** `name` is optional: left out, it comes from where the DAEMON saw the copy (the page's
  host, never the ferret's words) through a small table (`platform.openai.com` → `OPENAI_API_KEY`, `vercel.com` →
  `VERCEL_TOKEN`, `github.com` → `GITHUB_TOKEN`, …; `daemon/lib/secure-copy/suggested-names.ts`). A name the ferret gave wins
  over the table's. A copy from a command has no host, so with no name there is nothing to suggest and the ferret is told to
  name it. The machine checks the shape (`SecretNameSchema`) either way.
  **The owner can change both before saving.** The save approval shows the name in an editable box and the scope as a three-way
  choice (Machine, Project, This ferret); what is changed travels as `place: { name?, scope? }` beside `sealed` in the
  deliver body (never a project id or a ferret id: the Vault resolves `project` and `ferret` itself, as for the ferret's
  own ask). A changed place is **add-only**: the daemon looks at the new place and, when that name already holds a value
  there, refuses the save in words and writes nothing (the owner never replaces a value the approval did not show them); a place
  that cannot be resolved (a project for a ferret that has none) is refused with the same sentence the ferret would get.
  A place equal to the one shown (the default scope picked by name) is no edit. Once saved, the ferret's `input_wait` note
  says where ("Saved as the secret NAME in project shop."): a name and a place, never a value. A paste rule never covers an
  edited place (rules are matched on the place the ferret asked for, at raise time).
- **Only a paste writes the store.** An ordinary input request naming the store is refused: the owner adds
  other secrets in Settings or with `fy secret set`.
- **The daemon observes the store, never a value**: the name and whether it exists. A new name is green; an
  existing one is amber ("This replaces the value the secret holds now; the old value is gone for good.").
  If the name appeared or went between the input and the write, the write is refused as `target_changed`
  and nothing is stored. The check and the write are one turn of the store's own, which every writer shares
  (the secrets routes, an import, an MCP sign-in refresh), so nothing lands between them and no write is lost.
  A full or unreadable store refuses before writing, so nothing is uncertain and a rule's use is given back.
  The live-copy check is asked in that same turn, after those checks and immediately before the commit: a copy
  discarded, expired or captured again after it was opened, even while the write waited behind another writer, ends
  the request as `copy_gone` and changes nothing under NAME.
- **It needs the secrets grant too.** Allowing a store paste, adding a `secret:` rule and approving a plan
  item into the store are `terminal` routes, but they change the store, so a governed device also needs
  `secrets.configure` (or its passkey confirmation), exactly as `POST /v1/secrets` does
  ([grants](grants.md)). A device paired without it cannot overwrite a secret by allowing a paste instead.
- **Nothing is shown**, so there is no quarantine, and a rule naming the exact NAME pastes unasked, but only
  to ADD that secret: replacing a value the store holds now always waits for the owner.
- **Audit**: `input.delivered` as for any paste, and `secrets.changed` with the name, `paste` or
  `paste-replace`, the request, the scope and its id when it is not the machine, the host the copy came from, and the rule
  if one allowed it; never the value. The tool's own record (`agent.tool`) names the secret, the scope asked and the host.
- **A key from a page starts limited to that page's host.** A NEW secret saved from a page (or its clipboard) gets
  `hosts: [<source host>]` in `config/vault-limits/<scoped key>.yaml` (docs/secrets.md › Per-secret limits), written in the
  store's own turn right BEFORE the value, as a narrowing (free, no hold). The save is refused, and nothing is stored, when that
  limit cannot be written or the name's limits cannot be read, so the secret never exists without its limit. The host is the
  one the DAEMON saw (`host[:port]`), never the ferret's words. A copy from a command has no host, so it gets no host limit,
  and the approval says so ("No host limit: this copy came from a command"). A replaced secret keeps the limits it has, and so
  does a name whose limits file already lists hosts: this only ever narrows "any" to one host. Widening it later is the
  owner's, held as the limits say. A write that was cut off is
  kept as `paste-uncertain` (outcome `failed`), because the store may hold the copy now.
- **GAP: a replaced value stops being masked.** The live redactor masks what the store holds, so after a paste
  replaces a secret the OLD value (often still valid after minting a new token) is no longer masked in old
  scrollback. Revoke the old credential when you replace it.
- **A paste is the only way a ferret writes the store.** The secrets routes (`POST /v1/secrets`,
  `DELETE /v1/secrets/:name`, saved logins, copy-in and copy-out) refuse a ferret outright, so `fy secret set`
  from inside a ferret is answered with a sentence pointing here, and the owner's input is the only way in.
  The owner's own `fy` at a shell and the app's secret form are not refused. The refusal reads the caller
  the daemon derived, so it holds against an honest or confused agent; one that forges its identity is the
  per-session token work, separately ([secrets](secrets.md) threat model).

### Onto an account

`secure_paste` with `to: { kind: 'account', account?, field?, name? }` asks the owner to keep the copy on an
[account](secrets.md#a-copy-saved-onto-an-account) instead of typing it anywhere.

- **With `account`**: a sealed extra field on that account. `field` is its label, "API key" when left out. The account
  must be one the ferret's project uses (the project's own account list); any other, an Unfiled ferret's, and one whose
  switch is **Use automatically** are refused in words ("that is not an account this ferret's project uses").
- **Without `account`**: a NEW account of kind API key. Its name is `name`, else the host the copy was read on; its only
  place is that host, the DAEMON's fact, never the ferret's word. Its switch is **Ask first**. A copy with no source
  host (a command) cannot make one.
- **The owner's Save is the permission.** The ferret's call raises an ask only; nothing is written, and the ferret
  cannot answer it. The approval names the host the copy came from, its length, the account with the browser profile
  the ferret's project signs in from, and the field, and is amber "replaces the field's current value" when that field
  already holds one. A Decline saves nothing; the copy lives on until it lapses.
- **Accounts writes the value itself**, after the Save, through its own seal path, in one turn of the account
  directory. The copy is opened only inside that write (after every refusal check, bound to the capture the approval
  was drawn for). If the account moved since the approval was drawn, or the copy is gone or was captured again, nothing
  is written and the ferret is told so.
- **What the ferret learns**: only a sentence. Asking again with the same call answers where it stands: waiting,
  declined, expired, changed, or "saved as <field> on <account>". Never a value, a prefix or a hash.
- **Audit**: the ask is logged by account id, field label and source host; the Save is the account store's own
  `secrets.changed`. No value is in either.
- **GAPs**: the ferret has no `input_wait` for an account save (it asks again instead); the owner's picker offers only the project's
  accounts, and Save is refused (the card is drawn again) if the picked account moved since the card showed it; one
  decision answers a save, so a second card reports the first; a pending save lives in memory and a restart drops it with the
  copy; a project's list is the only "in the ferret's project" the daemon can read today.

### Approving in advance

On screen: Settings › Secure copy › Pastes approved in advance.

- **A paste rule** allows pastes from a source (`command:<program>`, `browser:<origin>`, `clipboard:<origin>`) to
  a destination (`terminal:<program>`, `browser:<origin>`, `secret:<NAME>`), for one session or any, with an
  optional expiry and count. Only the owner adds or removes one (`fy copy rules add|rm`): every route refuses an
  agent before it reads a body and the service refuses again. Each add, removal and plan answer is kept in the
  security log as `security.changed`.
- **Making or widening one needs a passkey for that one rule** (owner decision !A244), from every caller, the
  machine included, like a standing sign-in rule. A rule is **staged** first (`POST /v1/copy-rules/stages`,
  `terminal.configure`, plus `secrets.configure` into the store and `browser.use` into a page): it allows nothing,
  and the daemon answers its own line and rows (From, To, Who, Pastes, Until) and whether the destination runs
  whatever it reads. The passkey prompt lists exactly those, and the act `approve-paste-rule` is bound to that one
  stage (`subject`: the staged rule `prs_…`, `pasteRuleApprovalSubject(stage, canonical)`). The commit
  (`POST /v1/copy-rules/stages/:stage/commit`) takes only that proof: a held step-up window, an unlock, a proof for
  another act or another stage, and the machine's own token are all answered the step-up demand, and nothing is
  made. A stage lives one passkey challenge (two minutes), in memory only.
- **Who may answer a stage** (secrev-1334 L1, L2). A stage a paired device made is that device's alone: no other
  device sees it, gets its challenge or commits it. A stage the machine made (`fy copy rules add`, `fy copy rules
profile on`) is listed for every paired device under Settings › Secure copy › Pastes approved in advance ›
  **Waiting for your passkey**; Approve with passkey… first TAKES it (`POST /v1/copy-rules/stages/:stage/bind`), and
  from then on only that device gets its challenge or commits it. The machine reads and drops only its own stages and
  never commits one. Every stage's rows end with **Staged**: "At this machine" or "On <device name>", and when, so a
  stage nobody expected stands out. Each stager has at most eight waiting: a ninth is refused
  (`409 paste_rule_stages_full`, "Too many paste rules waiting; approve or drop one first."), and a waiting stage, one
  a device took included, is never dropped to make room. "The machine" is one stager, shared with anything that holds
  its token. A dismissed prompt drops a stage this device made, and leaves a machine's stage waiting (Deny
  drops it). `fy copy rules add` stages at the machine, prints the rows, and waits while you approve it there. The old
  one-step `POST /v1/copy-rules` makes nothing and answers `409 paste_rule_passkey_needed`; an app or `fy` on a
  daemon that does not report `copy-rules.passkey.1` keeps the one-step add.
- **Narrowing and removing stay tap-free.** Removing a rule (`DELETE /v1/copy-rules/:ruleId`) and dropping a staged
  one (`DELETE /v1/copy-rules/stages/:stage`) are narrowing routes: they ask the grant and a proven device, never a
  passkey, whatever "ask again for each act" says.
- **Matching** runs on what the DAEMON observed: the program the copy was captured from, and the program
  reading the terminal as the KERNEL proves it (`program` in the input's facts: the one program every process of the
  terminal's foreground group runs, in line mode: [who reads the terminal](input-requests.md#who-reads-the-terminal)). The name
  `ps` or tmux shows is never enough: a ferret's shell can call itself `vercel` (`printf vercel > /proc/$/comm`),
  so a terminal whose program is not proved matches no rule and the owner is asked. A match
  pastes at once, still as one guarded write, with the input raised and closed so it shows in the log, and the
  audit actor is the rule. A rule's use is taken synchronously, so two pastes can never both spend its last
  use. A write that typed nothing gives the use back and leaves the input for the owner; a write that may have
  typed (uncertain) spends it. A use is recorded in memory even when the rules file cannot be written.
- **Only where typing is hidden.** Nobody sees the input of a pre-approved paste, so a rule pastes unasked only
  into a terminal with echo off (or a page's password field). Anywhere the value would show on screen, the input
  waits for the owner even under a matching rule.
- **Never a copy the ferret saw, or may have.** A copy whose value was in the ferret's transcript is not protected, and one
  whose transcript could not be searched (`unknown`) or whose page the ferret read first (`pageReadBeforeCapture`) may be, so
  its paste always waits for the owner; the input says so for a copy it was `found` in.
- **A program run by its path never matches.** A rule names a bare program (`gh`), the one the daemon's PATH
  finds. A copy captured from `./gh` or `/tmp/x/gh` keeps that path as its source, because it may be a file the
  ferret made to print a value of its choosing, so no rule matches it and the owner is asked.
- **The input names the file that printed it (GAP on 5.0: not yet).** The design: the child runner finds the program once, on
  the command's own PATH, runs that very file, and the copy records its path (`from.path`), so the input, `fy input answer` and
  `fy copy ls` show WHICH `gh` printed the value. The Vault's runner locates no program yet, so a command copy has no path and
  matches no rule; what follows describes the check the rule makes once a path exists. A program given by a path is walked on the disk itself, every `..` and symlink as the kernel takes
  them, so neither a symlinked folder nor a link inside the path can point it at another file. A rule matches the
  bare name only for a program the daemon found AND that this account cannot change. It is `replaceable` (and every
  paste of it asks the owner, whose input shows the path) when any part of its path, or of the real file behind it,
  up to `/`, is OWNED by the account the daemon and every ferret run as, or is a folder anyone may write without the
  sticky bit. Ownership, not permission bits: an owner can `chmod` its way back in. EVERY hop is checked: the path is
  walked one part at a time as the kernel walks it, so a root-owned link that points through a link the account
  owns (`/usr/bin/gh` → `~/link` → anywhere) is replaceable too. A file in the **Nix store** is root-owned whoever
  put it there (any user can `nix-store --add` a shell copy named `<hash>-gh/bin/gh`), so a store file counts only
  when a root-controlled bin folder leads to it: `<folder>/gh` walks to that very file, for a folder of
  `/usr/bin`, `/bin`, `/usr/sbin`, `/sbin`, `/usr/local/bin`, `/run/current-system/sw/bin`,
  `/nix/var/nix/profiles/default/bin` or `/etc/profiles/per-user/<account>/bin` (the per-user profile a nix-darwin or
  NixOS activation builds as root), each itself passing the same walk. So a rule auto-pastes only from system
  programs (`/usr/bin/gh`, a system profile's `gh`); anything under `$HOME`, a `~/.nix-profile` link included, or a
  store path named directly, always asks.
  A rule names a program, not what it runs: `gh` (its aliases and extensions), `env`, `node` or `op run` can run
  anything, and a rule for one matches whatever arguments the ferret gives it.
- **The secret store is never written by a rule** unless that rule names the exact secret NAME: `secret:<NAME>`
  has no pattern and no wildcard, so a rule for `VERCEL_TOKEN` never writes `VERCEL_TOKEN_2`.
- **A plan**: `secure.preapprove` raises ONE input listing the pastes the agent plans, each with its route and
  the agent's reason (shown as its words). The owner allows some or all with `fy plan approve <id> 1 3`
  (`fy copy plan approve` is the same command; none declines; it stages and waits for the passkey in the app like any
  plan), or ticks them on the input, a permission input whose own Allow and Decline answer it (the
  generic agenda answer is refused). Each allowed item becomes a rule for that session allowing one paste until
  the plan's expiry, which the input states (two hours by default, a day at most: a longer route is the owner's to add as a
  rule). Two answers arriving together make the rules once. Closing the input approves nothing. A paste plan is now a
  [sign-in plan](#sign-in-plans) of paste lines only, answered the same way: allowing any line needs the plan's bound
  passkey (owner ruling on !A244), and the old one-step `POST …/copy-plans/:pid/approve` only declines now (a tick is
  `409 needs_passkey`).
- **A plan's rules live in memory only.** They are kept apart from the owner's own rules, never written to the rules
  file, and end with their plan: at its expiry, when it is revoked, and when its session ends. A restart forgets them,
  so those pastes ask again. Plan rules a store from before this change still holds are dropped when the daemon reads it.
  The owner's rules and the plans' pastes share one cap of 50, so the rules listing always fits.
- **The rules file** (`<state>/secure-copy/rules.json`) holds the owner's own rules (made in Settings or with
  `fy copy rules`) and the profile-targets setting: routes, counts and one switch, never a value. These stay on disk
  across a restart. One that cannot be read is NO rules: every paste then asks the owner.

<a id="task-plans"></a>

### Sign-in plans

> **The app draws the sign-in plan, and the daemon reports `task-plan.1`.** The daemon raises, resolves, stages,
> approves and revokes plans (`packages/daemon/src/lib/task-plans/`); the app shows the input
> (in the Accounts app, `packages/plugins/accounts/app/features/secure-copy/`) and the shared matcher fills under an approved line
> ([input requests › Sign-in plan fills](input-requests.md#sign-in-plan-fills-a-sign-in-the-owner-approved-in-advance)).
> The agent tool `signin_plan` is NOT listed in MCP on 5.0 yet (it returns after merge, M2); once it is, the owner answers with `fy plan` (R3a-3) or on the input.
> `secure.preapprove` still raises paste-only sign-in plans. An app that doesn't know `task-plan.1` draws a plan with
> paste lines as the old copy-plan input; on a daemon of this build its Allow is refused (`409 needs_passkey`), and its
> Decline still works.

A sign-in plan widens the paste plan. One input holds up to 10 lines, each with 1–5 uses (1 by default), for 2 hours
by default (5 minutes to 1 day). A line is one of three kinds:

- a **sign-in** (`kind: sign-in`): Ferretry types an account's username and password on a page, and a code only
  with its own tick;
- a **terminal sign-in** (`kind: terminal-sign-in`): the account's password typed into `sudo`, `su` or `doas`.
  Other programs read their environment and config files, which the ferret controls, so Ferretry can't prove where
  they send the password. A line for one is `unavailable` (`tool-not-covered`);
- a **paste** (`kind: paste`): today's planned paste.

The rules the contract fixes:

- **A line names only what the owner saved.** That is a sign-in id (`si_…`), or a host or `tool@host` the owner
  already saved, as a lookup key. A line never carries an origin, a URL, a program path or a value. Two lines for
  one sign-in are refused. The daemon resolves each line against Accounts and draws the input from what it found.
- **The owner only narrows.** They tick lines and pick one of the daemon's candidate accounts (needed when there
  are two or more). They tick codes only where the ferret asked for them and the account can make them. They can't
  raise uses, lengthen the plan or add a field (`taskPlanSelection`). One account can be ticked on only one line, even when one
  line named it and another reached it through a site picker; otherwise their uses would add up.
- **Any ticked sign-in line needs a passkey, at the machine too.** The act is `approve-task-plan`, asked of every
  caller. Its proof is bound to `taskPlanApprovalSubject(stage, canonical)`:
  `sha256("ferretry.task-plan.v1\0" + stage + "\0" + sha256(canonical))`. `canonical` is the RFC 8785 JSON of the
  plan id, its session, its expiry and every ticked line with its pins: the account's immutable key, the login
  domains (or `tool@host`), the recipe version and the field identities with history. A change to any one of them
  changes the subject. A plan record with an approved sign-in line and no passkey answer, or a passkey answer from
  the machine itself, doesn't parse. Whatever the daemon resolved, the bytes bind a page line only to web hosts and a
  terminal line only to `sudo`, `su` or `doas`. A selection of paste lines only needs the same passkey (owner ruling
  on !A244): any ticked line, paste or sign-in, is staged and bound.
- **The ferret learns nothing about secret fields.** Its view (`taskPlanAgentView`) has each line's state, the
  picked account's name and uses left. It has no `can`, `history`, flags, reasons or code tick. When a plan doesn't
  fill an input, the ferret gets one sentence for every reason. The owner's input gets the reason as a fixed sentence
  (`grantMissLine`).
- **The old tool keeps working.** `secure.preapprove { items }` reads as a sign-in plan of one-use paste lines
  (`taskPlanCallOf`). Its answer is projected back to the old plan shape (`copyPlanOf`). An old item number is
  never a line number: `taskPlanLineOfCopyItem` maps it back, so "approve item 0" can't land on a sign-in line.
- **The app ships first.** An input a plan fills carries a `plan` actor and a `preapproval` note, and an
  older app's strict parse refuses them. So the daemon reports `task-plan.1` only because the app draws the plan
  input; a machine whose daemon doesn't report it gets today's copy-plan input and no fills.

#### The sign-in plan in the app

The input is drawn only from the `taskPlan` ref the daemon sets on the agenda item (`AgendaItem.taskPlan`), never from
a ferret's words: a plain item with the same text is a plain item.

- **Lines, grouped by account.** Each line says what it does and for how many uses, with the ferret's reason small
  beneath. **No line starts ticked**, and a line with several accounts can't be ticked until one is picked.
- **Colour means a risk.** A `sudo`, `su` or `doas` line is red ("root on <host>"); an account with no history here is
  amber. Ticking the automatic 2FA code is red with the login-code warning; the tick is hidden when the ferret didn't
  ask for a code, hidden until an account is picked on a picker line, and disabled ("No automatic codes for this
  account") when the picked account can't make them. A disabled Allow says why ("Tick at least one line…").
- **"You'll still be asked."** Every sign-in plan lists what a plan never covers, from the one protocol list a rule sheet
  shares (`stillAskedFor('plan')`): push approvals, security keys and passkeys, captchas, sign-ins not in Accounts or
  through another account, a paste that would replace a secret the store already holds, ssh, scp, npm or docker login,
  gh and any program but `sudo`, `su` and `doas`, SMS and email codes, and anything after a line stopped.
- **The honest-client line**, on every sign-in plan: "This stops misuse through a ferret's tools and page text; it can't
  stop a ferret that reads Ferretry's own files."
- **The passkey.** A sign-in tick asks the daemon to stage the selection, then runs the `approve-task-plan` passkey bound
  to that stage. The dialog lists the DAEMON's `summary` lines under "This approves exactly:", never text a ferret
  wrote. Dismissing the passkey drops the stage (`DELETE …/approval/:stage`); nothing is approved.
- **Staged at the machine.** A selection `fy plan approve` made shows on the same input as "Asked at the machine by
  `fy` at HH:MM: lines 1, 3. If you didn't just run this, Deny." with _Confirm with passkey_ and _Deny_, and every warning the
  ticked lines would carry (root, no history, a code). The list is the daemon's own summary of that stage. Only a stage
  the machine made is shown this way. A merged passkey prompt (several acts at once) never claims to cover "exactly
  what is listed, once": only a prompt bound to one act says so.
- **Approved, settled, stopped.** An approved line shows its uses left and when it ends, with _Revoke_ per line and
  for the plan. A plan that is declined, expired, revoked or ended says so in one line. The approved input and Settings name the account
  each line was approved for and flag a ticked code; every settled input keeps the honest-client line, and "Answered at"
  is the time the owner answered.
- **A device without `secrets.use`** can't read the plan: the input says so once, stops retrying, and keeps the paste-plan
  input for the item's `copyPlan`.
- **At the machine, `fy plan ls`** prints each line with the same flags under it, in the protocol's words: a terminal
  line's root (`taskPlanRootWords`, "this gives the ferret root on kirin-box"), a code the ferret asked for
  (`AUTOMATED_CODE_WARNING`, said as "with --totp N: …" while the line waits) and a first fill
  (`TASK_PLAN_FIRST_FILL_WORDS`), then the honest-client line. `fy plan approve <id> <lines> --totp N` ticks a code
  only with `--i-understand-one-factor`, the same rule and words as `fy rules` (`AUTOMATED_CODE_ACK_WORDS` is its
  help); either flag without the other is refused before anything is read.
- **Settings › Secure copy › Sign-in plans** lists the live plans with the same revoke. **A link opens an input:**
  `<app>/#agenda/<id>?session=<sid>` (printed by `fy plan approve`, and opened by `--open`) goes to that agenda item on
  the machine that runs the session. The fragment never reaches a daemon; it only picks the input.
- **Names come from the secrets-gated routes only.** Account labels and usernames reach the app through the plan
  routes, which also need `secrets.use`; a device denied the accounts sees none of them.

#### How a plan is raised and answered

- **Raised by the ferret, drawn by the daemon.** `TaskPlanService.propose` takes the call's lines and expiry and
  nothing else: no page, no terminal, no facts. Each line is resolved against Accounts: a named sign-in is that one
  account ("Ferret chose this"); a site or `tool@host` lists every password sign-in saved for it (at most 8), with
  the owner's own default for the project, folder or site preselected (never the ferret's hint) or nothing. A line is
  `unavailable` when it is not in Accounts, signs in through a provider ("ClickUp via Google"), or is a terminal tool
  other than `sudo`, `su` or `doas`. Two lines that resolve to one sign-in, or a sign-in of the other kind, are
  refused with no input. The ferret's reason is masked by the vault redactor before it is kept, shown or audited.
  At most 3 plans wait and 3 are in force per session, and a session raises at most 6 an hour. A proposal takes its
  place against these caps before it awaits anything, so proposals sent together can't all pass; a refused one gives
  its place back.
- **One input, raised only by the daemon.** The input carries the `taskPlan` ref (and the paste-plan ref when the plan
  has paste lines, so an older app answers those as it always did). A ferret's agenda add has no field for either,
  and the agenda refuses a plain answer to the input (`use_input_form`): only the plan routes answer it. Every input
  says: "This stops misuse through a ferret's tools and page text; it can't stop a ferret
  that reads Ferretry's own files."
- **Stage, passkey, commit.** `POST /v1/ferrets/:ferretId/task-plans/:planId/approval` with the ticks and picks. Nothing
  ticked declines the plan, at once and with no passkey. Any ticked line, a paste line included (owner ruling on
  !A244), is STAGED (`201`, `{ stage: "tps_…", summary, expiresAt }`): the daemon snapshots its pins from Accounts now (a
  sign-in removed, moved to another account or with other login domains than the input showed is refused) and holds
  the canonical bytes for 2 minutes. One stage per plan: a new one drops the old. The app runs the passkey for
  `approve-task-plan` with the stage as its subject (`POST /v1/step-up/options` binds the challenge to that
  stage's subject; an unknown or finished stage is `404 stage_not_found`), then sends
  `POST …/approval/:stage/commit`. The commit takes only a fresh proof for that act bound to THAT stage's subject,
  once; without one it answers the ordinary step-up demand. It never reads the grants, an unlock or
  `stepUpOnActions`, so the machine's token can never commit a sign-in line. All or nothing: the plan's paste rules
  and its sign-in grants are made together, or the plan stays pending. No device with a passkey: `409
passkey_required` ("Add a passkey in Settings › Security first"); only declining works without one.
- **At the machine.** `fy` stages the same way, then `POST …/approval/:stage/confirm-in-app` shows the selection on
  the plan's OWN input (`machineStage`) for the passkey in the app; no second input is raised. Only a stage the machine
  made can be shown this way, so "Asked at the machine" is always true; a paired device commits its own stage directly. `GET …/approval/:stage`
  answers `waiting`, `approved`, `denied` or `expired`, and carries `codes`: the staged lines that also type the
  6-digit code, so the app's red code warning never depends on the (clipped) summary text. The machine reads and drops only the stages it made; a
  paired device, where the passkey lives, answers any. `DELETE …/approval/:stage` drops one, approving nothing.
- **Revoke, one tap, no passkey.** `POST …/task-plans/:pid/revoke` with `{ lines }` ends those lines, or every line
  with none; a plan still waiting is declined whole. Its pastes and grants go at once. A plan also ends at its
  expiry and when its session ends, its input closed. Plans live in RAM: a restart forgets them, their pastes and
  their grants. No route edits a plan; more lines are a new plan.
- **Owner only, twice.** Every plan route is `caller: 'person'`, so a ferret's session credential is refused
  `owner_only` before a body is read; the service refuses an agent caller again. `GET /v1/task-plans` and
  `GET …/task-plans/:pid` are the owner's reads. A plan names your accounts (labels, usernames, places), so every
  route that answers a plan or a stage's summary also needs `secrets.use`, as `GET /v1/accounts` does.
- **The kept paste-plan routes** answer from sign-in plans: `GET /v1/copy-plans` lists the waiting plans with paste
  lines, as paste plans of those lines only, and `POST …/copy-plans/:pid/approve { items }` reads each item through
  `taskPlanLineOfCopyItem`. An item a plan doesn't have is `400`; a sign-in line can never be ticked this way.
- **Audit, never a value.** The service writes `security.changed` itself: `task-plan-raised` (one record per line:
  its kind, uses, sign-in or route and the masked reason), `task-plan-answered` (who, the proof, the expiry, the lines
  allowed and declined), `task-plan-line-approved` (one per allowed line: the sign-in, account, fields and uses) and
  `task-plan-ended` (`revoked`, `expired` or `session-ended`). A restart writes nothing.

### Standing sign-in rules

> This stops a ferret putting the password anywhere else, or granting itself a rule, through Ferretry. It can't stop a
> ferret that reads Ferretry's own files, and any ferret may use this sign-in while the rule lasts.

That is `SIGN_IN_RULE_HONEST_LIMIT`, verbatim, the honest-client line of every rule. A rule is one owner-signed permission to fill one sign-in for any ferret until it ends; its sheet, input and Settings list
are described in [secrets › Standing sign-in rules](secrets.md#standing-sign-in-rules). On this screen: the sheet
starts with nothing ticked when a ferret suggested it, the code needs its own red acknowledgement and is never carried
over on resume or renew, a terminal rule is password-only with the root warning, and approving always asks for the
passkey. The owner's input a rule filled says "Filled under your standing sign-in rule on <site>." (the same
`grantFilledLineFor` sentence a plan fill's history uses); its agenda item closes in a tap fill's words, because every
ferret can read every agenda. A rule that did not apply shows one plain line on the owner's input and none on the
ferret's.

## Programs in your own profile

Settings › Secure copy › "Paste rules may target programs in my own profile" (`allowProfileTargets`, owner decision
!A182). **Off** unless you turn it on.

- **The risk, plainly:** every process running as you, so every ferret, can change your profile. `~/.nix-profile`
  and the generations behind it are links your account owns, and anyone may add a path to the Nix store. A ferret can
  therefore put a program of its own in your profile under ANY name a rule of yours could name, and a rule for that
  name would then paste into it without asking you. That covers every rule marked "your profile" below, including
  one whose program is not in your profile yet.
- **Which rules it can reach, and which never:** only a `terminal:<program>` rule whose program **no
  root-controlled folder holds** (`/usr/bin`, `/bin`, a system profile, …; an entry your account could replace does
  not count), and never one for a password or code program (sudo, sudoedit, su, doas, passwd, ssh, scp, sftp, mosh,
  and the aws, gcloud, az and vault CLIs). So a rule for `/usr/bin/gh`, `sudo` or `ssh` is still met only by the
  root-placed program, setting on or off: a fake `sudo` in your profile is never proved. This is checked when the
  terminal is looked at, with the same check the badge uses.
- **How the program is proved:** the entry `~/.nix-profile/bin/<program>` is walked one part at a time, every link on
  the way must stay inside the profile chain (`~/.nix-profile`, `~/.local/state/nix/profiles`,
  `/nix/var/nix/profiles/per-user/<you>`, the store), and the walk must end at the very store file every process
  reading the terminal runs. Everything else still holds: every process of the foreground group proved, line mode,
  no process of another session holding the terminal. A program in `~/bin`, any other path, or a store path your
  profile does not name is never matched. The write itself checks again that the same profile program, by name and
  by store file, still holds the terminal, or nothing is typed. Names are judged in any case: a rule for `Sudo` is
  a rule for sudo.
- **What it never allows:** a program proved through your profile earns no green input, no short lock and no one-tap
  saved login; it only lets a rule you wrote match. The proof is the daemon's own and is never sent to the app.
- **Who may turn it on:** the owner only, and only with a passkey bound to what it widens (secrev-1334 M2, under
  !A244), from every caller, the machine included. Turning it on is **staged** (`POST /v1/copy-rules/settings/stages`,
  `terminal.configure`): the daemon lists, as Widens rows, every paste rule a program from your profile could satisfy
  now, and the act `allow-profile-targets` is bound to that stage and that list
  (`profileTargetsApprovalSubject(stage, canonical)`, its own domain). The commit
  (`POST /v1/copy-rules/settings/stages/:stage/commit`) takes only that proof, and refuses (`profile_targets_changed`)
  if the list it would widen changed since. `PUT /v1/copy-rules/settings` turning it on makes nothing
  (`409 profile_targets_passkey_needed`); turning it off never asks. A ferret is refused before its request is read.
  `fy copy rules profile on` stages at the machine, prints the rows and the risk, and waits for the passkey in the app
  (Waiting for your passkey); `off` is the one-step write. It is kept beside the rules in
  `<state>/secure-copy/rules.json`; a file that cannot be read holds it off. "The owner only" is the honest-client
  boundary in [honest limits](#honest-limits): a ferret that reads the admin token is taken for the owner here too.
- **What you see:** while the setting is on or off, every terminal rule a program from your profile could satisfy
  is marked "your profile — a ferret could swap this program" (Settings, and `fy copy rules ls`), with "asks you"
  while the setting is off. The settings and these marks come from `GET /v1/copy-rules/settings`, a route of its own;
  an app or CLI talking to an older daemon (a 404) shows neither, and the rules list itself is unchanged. Any other
  failure to read it is said ("could not check which rules a program in your own profile could satisfy"), never a
  silently missing setting.
- **What is logged:** a paste under a rule into such a program is audited as every rule paste is (`by: rule`, the
  rule), with the store file it pasted into (`profileProgram`); never the value. Turning the setting on or off is
  kept as `security.changed` (`copy-rule-settings`).
- **A rule into a shell or an interpreter** (bash, sh, zsh, fish, csh, tcsh, busybox, nu, pwsh, python, pypy, node,
  bun, perl, ruby, php, lua, …) is warned about when you add it (Settings, `fy copy rules add`), on the rule's row,
  in `fy copy rules ls`, and on a ferret's paste plan input: such a program runs whatever it reads.
- **GAP: Linux only.** No reading of a macOS process's executable is wired, so nothing is proved through a profile
  there.

## Honest limits

- **Not a sandbox.** An agent running as the owner's user can run the same command again and print it, or
  read the page. Secure copy keeps an honest agent's context clean and makes the route visible; it does
  not stop one that is trying to read the value. That is the boundary [secrets](secrets.md) states.
- **Masking is best effort.** A value printed differently (cut, wrapped, encoded) is not recognised. A
  fragment of the value in a failed command's stderr is not masked.
- **`clean` is not a proof.** The transcript check reads the file's end and matches the value whole.
- **Owner-only is an honest-client rule.** Allowing a paste, adding a rule and answering a plan refuse a caller
  that says it is a ferret, as every route under the admin token does ([input requests](input-requests.md)). A
  ferret that clears its own session variables and reads the admin token is taken for the owner, and since
  allowing a paste needs no value and no terminal, that is one command. It gains no more than the
  [secrets](secrets.md) boundary already gives it; it is said here so nobody reads "owner only" as stronger.
- **A rule's program must be a system program, unless you allow your own profile.** A `terminal:<program>` rule
  matches only when EVERY process reading the terminal is proved to be that program, in line mode: on Linux, a file a
  root-controlled bin folder leads to under that name (`/usr/bin/gh`, a system profile's `gh`), or a setuid getpass
  program (sudo, su, …). So a program from `~/bin` or `~/.local/bin`, a script (a Node CLI such as `vercel` runs as
  `node`), or a program behind a relay (`ssh -t`, `docker exec -it`) is never proved, and every paste into it asks the
  owner. One from your own Nix profile (`~/.nix-profile`) asks too, unless you turned on
  [programs in your own profile](#programs-in-your-own-profile). On macOS only a setuid getpass program is ever proved, so a
  `terminal:` rule there matches only sudo, su and the like (GAP). A proved program started by the ferret is still the
  ferret's own process, with arguments of its choosing: approve routes into programs you know the ferret is running,
  and prefer a count or an expiry.
- **Command arguments are the agent's own words.** They are not audited (only their count), but they are in
  the agent's transcript, so a secret belongs in a `${secret:NAME}` use, never in `argv`.
- **Not zeroed, not locked.** Strings are immutable in the runtime; "let go of" means unreachable.

## Phases

| Phase | What                                                                                                                                                                                                                                                                                                                         | State on 5.0                                                             |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| SC1   | The contract, the in-memory store, command capture, masking, the exposure check (transcript `unknown`), `secure_*` agent tools                                                                                                                                                                                               | **unit 1: wired**                                                        |
| SC2a  | Paste to a terminal prompt, pre-approval rules, `fy copy`, **Allow paste** on the input                                                                                                                                                                                                                                      | **unit 1: wired** (rules never match a command copy: no path yet)        |
| SC2b  | Paste to the secret store, with the exact-NAME rule                                                                                                                                                                                                                                                                          | **unit 1: wired**                                                        |
| SC3a  | Paste to a field on a page; a page a person has taken over takes no paste                                                                                                                                                                                                                                                    | **unit 1: wired**                                                        |
| SC3b  | Copy from a page element, with takeover refused in the queue; `pageReadBeforeCapture` (always `true` until reads are recorded)                                                                                                                                                                                               | **unit 1: wired**; picture refusal **unit 2: wired**; recording **next** |
| SC3c  | Clipboard capture (headless only; an unconfirmed empty is the browser's own kept state); `browser.eval` / read / screenshot guards for the tools, the action route and the viewer stream, checked where output leaves; agent URL actions over HTTP take only http(s); frames; other channels; scrollback masking and its cap | **unit 2: wired**                                                        |
| SC4   | The settings screen, the agent instruction, `--stdin` / `--secret` on the CLI; a transcript file for the exposure check                                                                                                                                                                                                      | **next (the `fy browser` CLI unit)**                                     |
