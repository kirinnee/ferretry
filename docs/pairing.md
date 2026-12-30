# Pairing — how another device gets access to one machine

A Ferretry daemon serves exactly the devices it has been told to serve. Pairing is the whole of that
decision: a short-lived code is minted on one side, read by the device being added, and exchanged once
to register that device's own key. This document is the contract. Implement against it rather than
against the code, and change it in the same commit as the behaviour.

## The one-sentence version

The machine mints a code that lives for **two minutes** and works **once**; the device that reads it
registers a **key it generated and can never export**; the machine keeps only the public half, and the
grant ends when it is revoked or goes unused for its idle period — **30 days** unless the machine's owner
changed it. No bearer value exists anywhere — the
rationale and the threat model are [design/zero-trust.md](design/zero-trust.md) A1–A7.

## What travels, and what never does

| value              | where it lives                                            | who may read it                                         |
| ------------------ | --------------------------------------------------------- | ------------------------------------------------------- |
| pairing code       | the daemon's memory for its TTL, and one screen           | whoever is being shown the code                         |
| pairing id         | the mint response, and revoke URLs                        | anybody who may reach the pairing API                   |
| device private key | the redeeming browser's IndexedDB, **non-extractable**    | nobody — the browser will sign with it but never export |
| device public key  | `state/devices.json` (SPKI), and the sealed `pair` record | the daemon, to verify each session's proof against      |
| device id          | the device, and `devices.json`                            | names a grant; proves nothing on its own                |

Two properties hold by construction rather than by discipline:

- **There is no device credential to return.** A device proves its grant by signing each session's
  handshake transcript ([relay-protocol.md](relay-protocol.md) §14), so a captured record is worth
  nothing in any other session, and the daemon holds nothing a thief could replay. `PairedDeviceSchema` —
  the projection that crosses the wire — has no field for a key or a proof.
- **The code never enters a URL path or query.** Revocation is addressed by **pairing id**, which is a
  non-secret handle the mint answers with for exactly this reason: a URL reaches every access log in
  the path, and a code in a log outlives its two minutes. The pairing _link_ carries the code in a
  **fragment**, which is never sent in an HTTP request.

## The exchange

```
POST /v1/pair/code            (operator minimum, `pairing.use`)   → { pairingId, code, expiresAt, link+reach | refusal }
GET  /v1/pair/code/:pairingId (operator minimum, `pairing.use`)   → pending | redeemed | expired
DELETE /v1/pair/code/:pairingId (operator minimum, `pairing.use`) → the code's fate, never the code
(no route)                    a sealed `pair` record inside a session  → { deviceId, daemonId, daemonName, capabilities, carriers, idleExpiryDays }
GET  /v1/pair/devices         (operator minimum, `pairing.use`)   → who may reach this machine
DELETE /v1/pair/devices/:id   (operator minimum, `pairing.use`)   → the remaining list
GET  /v1/carriers             (authenticated minimum, no-store)    → { carriers } — the set, asked again later
GET  /v1/pair/identity        (operator minimum, `pairing.use`, person only, no-store) → { daemonId } — this daemon's id, which the CLI puts in the links it prints so the app opens on this machine; nothing secret
```

**`operator` is the route's credential minimum, not an admin token.** Any credential but a warden's
meets it — a paired device's session included — which is what lets a browser, whose only grant comes
from redeeming a pairing code, add the second device. An `admin-token` minimum would have left that
journey where it started: on the command line. The narrowing that remains is the capability demand
beside it, and off the host that is the operator's to switch off.

**There is no public route on this surface at all.** Redemption is not an HTTP request on either
carrier: `POST /v1/pair` is deleted, and an app that still calls it is answered by nothing.

### Redemption is one sealed record, on whichever carrier reaches the daemon

The browser mints a fresh non-extractable Ed25519 key, then opens a **pre-auth session** — on the
daemon's own address first (`/v1/rendezvous/<daemonId>/client` on its listener), then on the rendezvous
its build discovered — and sends **one sealed `pair` record** carrying the code, its device name, the
public key and a signature by that key over this session's transcript, specified exactly in
[relay-protocol.md](relay-protocol.md) §14. The daemon is proved against the QR-pinned fingerprint
before the code is sent; there is exactly one attempt per session and one sealed outcome (`paired`
carrying the redemption response, or one generic `pair-refused`), then the session closes.

- **A bad proof is a wrong code.** An attempt whose signature does not verify spends one guess and gets
  the same uniform refusal, so the proof is not a second oracle.
- **The two carriers keep separate budgets** (below): a direct attempt is keyed by its peer address and
  spends the code's five direct guesses; a relayed one spends the relay budget.
- **The key is saved only after `paired`.** A refused or unreachable pairing leaves nothing in the
  browser. An attempt whose record left but whose answer never arrived is reported plainly, and a later
  refusal of the same code says the earlier attempt may have paired a device nobody holds and tells the
  reader to check the device list.
- **When every carrier fails, every leg is reported**, in plain words, one sentence each
  (`PairingUnreachableError` in `packages/plugins/connections/app/pairing/unreachable.ts`), in the order tried,
  followed by "Most likely fix" and a numbered list (the pairing screen draws it as a list). A loopback direct
  address is normal over an SSH tunnel, so it is one clause ("only works on that machine itself, or through an SSH tunnel from this computer"),
  never the verdict; the first fixes are the tunnel still running, the same browser on the same computer, and
  Chrome's local network access prompt. The relay leg says whether the machine is not connected to the relay, the
  relay is switched off or busy, or it could not be reached at all; when the machine is not connected it adds that
  that "Ferretry may not be running on that machine, or its relay may be switched off there" — "may", because the link carries no machine or relay state — and that pairing from another device needs it running with the relay on (or an SSH tunnel). When no relay
  was discovered, the sentence says so. Sentences name a host and port only, never a path, so the fingerprint
  stays out of them.

What a relay operator can and cannot observe about a redemption is §10 and §13 of the same document:
fingerprint, client IP, timing and frame shape, and the fact that a first pairing happened — never the
code, the key, the minted device id, the device name, or the outcome of the exchange itself.

**What the device does next is ordinary.** The pairing session ends the moment its outcome is
sealed, so the browser reconnects proving the key it just registered and speaks the ordinary
authenticated request session — on either carrier — and opens a separate stream session per live
stream when it wants events or a terminal. Pairing is one exchange, and everything after it is the
product's normal traffic over whichever carrier the walk won.

**The browser is asked to keep what pairing stored.** At start with a machine stored, and right after each pairing, the app calls `navigator.storage.persist()` (`packages/app/src/storage/keep-storage.ts`) so the machine list and device keys are not evicted under storage pressure; it is a request with no prompt of ours. Only when storage is truly unavailable (no `localStorage` or IndexedDB, or a write throws, so the app runs memory-only) the paired screen says once, without blocking, "This browser will not remember this connection: its site data is turned off here."; what `persist()` answers, `false` or a rejection included, is never shown.

### What a redemption hands back

The `paired` outcome carries `carriers`: **every way this daemon can be reached**, not merely the address
this device happened to pair over. A phone that learned only the direct address has nothing to fall back
on when it leaves the house, and it cannot discover a rendezvous by itself — each end used to read its own
build-time directory, so the two met only by coincidence of picking the same service.

The daemon resolves that set **once, at boot**, and hands the same value to this response and to the
refresh route below. Neither entry is a secret: a rendezvous address is already known to the rendezvous,
and a daemon address is already known to whoever was authorised to pair. The daemon **fingerprint** is the
secret in this subject and it is not on the list — the wire schema has no field for one. The full carrier
contract is [relay-protocol.md](relay-protocol.md) §13.

### What a new device may do

**A newly paired device can do anything on this machine — once it unlocks it with its passkey**
(owner decision 2026-10-14; [design/zero-trust.md](design/zero-trust.md) B1 and B5; [grants.md](grants.md)).
Before its first unlock it can do nothing but unlock and register its first passkey (a device paired as a **phone** is asked for no unlock at all, [below](#what-a-new-device-may-do)). Every unlock lasts the
machine's unlock period (8 hours unless the owner changed it), for every page of that device, and a revoke
ends it at once.

**Phone or laptop** (owner ruling 2026-12-17). The person who mints a code says what the device is — `POST /v1/pair/code`
takes `{ "form": "phone" | "laptop" }`, and a mint that says nothing is a `laptop`. The machine cannot tell them apart and
what a redeeming device says about itself is untrusted, so the choice is the minter's, held with the code (the QR and the
link carry nothing extra). A **phone** starts with the machine unlock OFF (its own screen lock is the check); a **laptop**
with it ON. The mint answers `form`, so the host's screen says which it drew. Turning the unlock off later is a loosening
that needs a passkey ([grants](grants.md#the-unlock-is-per-device)). Add a device asks "Phone or laptop?" (prefilled from the minting browser, one sentence each) and `fy pair --phone|--laptop`
says it at a terminal (default `--laptop`); each paired device's row in Settings › Devices holds its own unlock switch, and
turning it off asks for the passkey.

**`fy pair` at a terminal asks ONE question and prints only the answer** (owner decision 2026-12-26: "it should ask do they need the
code, QR or link and print accordingly"). The question is asked BEFORE the code is minted (it lives two minutes), so Ctrl-C leaves nothing
behind: **1** a link, for a browser on this computer (Enter), **2** a QR code, for a phone's camera; another answer is asked once more, then
the link. It asks only when stdin AND stdout are terminals and none of `--link --qr --code --open --large --host --worker` was given. The
screen is then the link alone (or the QR with one line above it), ONE live line that says the code is a key (`Works once, and only for you.
Waiting, 1:58 left`; with `--no-wait`: `Works once, and only for you, for 1:58.`), and the ending, which keeps the NAME the device chose
(`<device> is paired with <computer>.`) because that is how the owner sees that a stranger used it. `--phone` and `--limited` keep ONE
line, decided by what the daemon applied: "This device will not ask for a passkey." / "This device may only read and chat." Choosing QR
never makes it a phone (that would take the unlock away). A problem is one line, said INSTEAD of the thing that cannot work: a QR when no
other device can reach this computer (the link is given for this computer), a window too narrow (the columns needed, or `fy pair --link`),
no address at all, and a daemon that did not apply `--limited`: when `--limited` was asked and the mint does not answer `grants: "limited"`, the screen stops FIRST, before anything else is written, with exactly "Read and chat only was asked, but this daemon gave full access. No link is shown. Update Ferretry, then try again." (no link, no QR, `--open` opens nothing, exit 1; the same for `--link`, `--qr`, `--code` and the question). The long screen of a pipe is as it was. The relay explanation, the spelled-out code and the rights text live in
`fy pair --help` and here, not on the screen. `--code` says "A code alone cannot connect a browser. Use this link, or --qr:" and gives the
link (a line that already leads to the link takes the place of "Open this link:", which is then not said twice): the app's page takes a pasted link or a QR, never a typed code, and a code is typed only by `fy pair --host` on another machine, which
stays as it was and is not in the question. `--open` at a terminal ALWAYS shows the link ("Opening your browser. If nothing opens, use this link:"): the opener answers "opened" before its launcher has failed, so a computer with no browser would otherwise say "opened" and show nothing; when the opener itself says no, "No browser could be opened here. Use this link:". A QR is judged for the window only after the mint (its size depends on the link), so a window too narrow ends with exit 1 and a code that lives on unused. **Without a terminal nothing is asked and the screen is byte for byte the full one** (scripts read
it: `scripts/local/try/lib.ts`, `install.sh` without a terminal, `fy setup` in a pipe); `--link`, `--qr` and `--code` in a pipe print the
short form without a question. `install.sh` hands the keyboard to `fy pair` at a terminal, and runs `fy pair --link` under `FY_INSTALL_YES=1`.

**`fy pair --limited`** mints a code whose redemption gives the device `fleet.use` only: it can read the
fleet and work with sessions (send, stop, resume, rename, signal, pin), and terminals, files, the browser, secrets,
the warden, pairing and every `configure` axis start off — so it cannot start, fork, move, hand over, revoke or restart a ferret
([grants](grants.md#the-ferret-writes-are-fleet-c58-sec3)). A limited device is widened one capability at a time: by the owner with
`fy device grant <device> <capability> --use` (the admin token, the only ungoverned caller — B4), or from
any browser's Settings → Devices toggles by a device that holds `pairing.configure` and the capability
it is giving.

- **A full code from another device is checked.** `POST /v1/pair/code` mints `full` by default; from a
  paired device it is refused (`403 grant_forbidden`) unless that device holds every capability itself,
  so no device can mint a code giving a new device more than it holds. At the machine anything goes. A
  limited code, `{ "grants": "limited" }`, can be minted by any device allowed to pair.
- **The code carries the choice, the link does not.** The daemon holds the grant set with the live code and
  applies it at redemption; the QR stays the one-version `v1` fragment, so nothing about what a code grants
  is visible to whoever reads it. A newer mint replaces the code and its choice together.
- **It is not a bypass.** The daemon-wide document still narrows the device, and the device still has to
  unlock before it can do anything. The mint answers `grants: "full" | "limited"`, so the host's screen says
  which it drew; a daemon too old to know `limited` echoes nothing, read as `full`, and `fy pair --limited`
  says it was not applied.
- **`fy pair --full` is gone**: it is the default now.

### Asking again — `GET /v1/carriers`

A set published only at pairing time goes stale while both halves stay healthy: an operator changes or
switches off a rendezvous, and the only repair a device has is to pair again. This route is the second
moment.

- **`authenticated`**, so any caller this daemon issued a credential to may refresh its own copy —
  including a paired device and the capability-scoped warden. One class higher would refuse the reader
  that needs it and protect nothing.
- **`no-store`**, because the entire value of the answer is that it is current. A cached copy re-serves
  the rendezvous the operator just switched off.
- **Not `privilegedOnly`, and no capability demand.** The owner's command line already has the machine
  and needs no list; a paired device — a phone, or a browser on the host — is the reader. And an operator who switches `pairing` off to stop **new**
  devices being added must not thereby strand the devices already paired on a rendezvous this daemon no
  longer dials.
- **Read-only.** There is no `POST`, `PUT` or `DELETE` here. A device may learn where this daemon can be
  reached and can never re-point it: that is a change to the operator's own document.

**The daemon is authoritative and a client's copy is a cache.** A client REPLACES its stored set with this
answer rather than merging into it — that is what makes both halves of a disagreement resolve, because a
relay the daemon dropped disappears instead of being dialled forever, and a relay the daemon added arrives
without anybody re-pairing. A merge would only ever fix the second.

**This route is not a way in.** It is reached inside a session the paired device key opened, on any
carrier. Pairing itself has a relayed form — the sealed record above, not a route — so first contact
does not require an address reachable on its own: a daemon that publishes a rendezvous is pairable by
a phone that can never dial it directly.

### Who may mint

Read [grants.md](grants.md) first: minting is governed by the `pairing` capability, so only **the owner at
the machine** — `fy pair` with the host's admin token — is ungoverned, and **every paired device**, a browser
on the host included, mints while the operator leaves `pairing` on (B4: a tunnel to `127.0.0.1` is
indistinguishable from a local browser). The two facts a UI needs before it offers anything — whether this
caller is the owner at the machine, and which grant is the caller's own — are on `GET /v1/pair/devices` as
`hostLocal` and `thisDeviceId`. `hostLocal` is `arrivedOnHost`, never the bare loopback flag, so a caller behind
a local proxy is never told it is at the machine. Since B5 a paired device also needs `pairing.use` in its
OWN grants, which a newly paired device holds unless it was paired `--limited`. Both are
carrier-derived and server-derived respectively; neither may be inferred in a browser.

The app mints from one panel, Settings → ‹machine› → **Devices**, and opens that same panel from two
shortcuts: **Pair a phone with ‹machine›…** in the machine switcher at the top of the sessions bar, and
the same act in the finder. Both are offered only while `GET /v1/grants` reads this caller's `pairing.use`
as open or waiting only on a passkey; any other answer, or none, hides them, and Settings still explains
why.

### Minting needs no password

**`POST /v1/pair/code` asks for no secret.** The owner's `fy pair` mints freely. A **governed** caller — a
paired phone, a browser across the network or on the host itself — mints only while the operator leaves `pairing`
on **and** it has just confirmed **this mint** with a passkey — a proof at most two minutes old, spent by
the one code it buys. The unlock is NOT enough, and neither is a step-up merely inside its window, whatever
`stepUpOnActions` says (owner decision 2026-10-14, [design/zero-trust.md](design/zero-trust.md) B6). The
refusal is `403 grant_step_up_required` with `demand.act: "add-device"`, and the app answers it by raising
the passkey prompt — "Confirm with your passkey to add a device on ‹machine›" — and retrying once; a remote
warden has no device and can never mint. Widening another device's grants is held to the same rule
(`act: "widen-device"`).

There is no first-password requirement, because there is no password. What stops a stolen or unattended
phone from handing out more access is the passkey each mint asks for, not a secret that had to exist before
the first device did. An unlocked phone in the wrong hands cannot pair another device without its owner's
face, finger or PIN; revocation remains the control for everything else it can do inside its unlock.

What this deliberately does **not** do:

- **It does not gate local use.** A machine nobody has paired starts, serves and configures itself with no
  setup at all.
- **It does not govern redemption.** The code is the credential, redeemed inside a sealed session; the
  step-up guards the act of _creating_ a code, and the code's two-minute life bounds the rest.
- **It does not migrate anything.** A `state/operator-password.json` left by an older build is deleted at
  boot with one notice line, and nothing is revoked.

### Who may redeem

**Never mint a link without saying who can redeem it.** The advertisement decision has three answers,
and the mint response carries that answer rather than making each renderer infer it again:

- `reach: "any-device"` accompanies an address another device can dial. The command line and browser
  panel show the link and draw its QR.
- `reach: "local-only"` accompanies a loopback address, and describes the **direct** address alone.
  Alone, it means no QR: on a phone, loopback names the phone. Beside a `discoveredRelayUrl` it no
  longer means unredeemable — the QR is drawn, because another device can redeem the link through a
  rendezvous **it discovers for itself** — and the notice says what that rendezvous can observe.
  `localOnlyNotice` owns both sentences; no surface re-derives the answer, and
  `invitationRedeemableByAnotherDevice` in `@ferretry/protocol` is the one narrowing that decides
  whether a QR is drawn at all.
- `refusal` replaces `daemonUrl`, `pairUrl`, and `reach` when a wildcard bind or missing port leaves no
  address to hand out. The daemon still mints the short-lived code; the surfaces show no link and name
  the fix for **that** reason. A refusal never carries a `discoveredRelayUrl` — the supported
  invariant, enforced by the schema, is that **a disclosed rendezvous only ever rides beside a link**:
  there is no address to disclose one beside, and no link to draw.

### `/start`: install and pair in one stepper

A device with no machine yet, and no Ferretry on the computer it will pair with, opens **`/start`** (Access, daemon-less, no menu around
it, like `/pair`): one question at a time in the app's own step frame. Computer (Mac, Ubuntu or Debian, Fedora, another Linux; "I use Nix"
small under them) → Install (ONE line, Copy, Next) → Start (only for Homebrew and Nix, which install and stop: `fy setup`) → Pair, which is
`/pair`'s own scanner, paste field and confirm page given the stepper's bar. The script's own end starts the daemon and shows the code, so
with the script there is no Start step. The lines come from `packages/std/src/install-lines.ts` (`installPlan`) and from nowhere else;
`INSTALLATION.md` is pinned to them. On a phone, where a copied line cannot reach the computer, the install step shows the short address
(this page's host and `/start`) to open there, and the line only as the second way (Share, or Copy).

The step and the computer chosen are kept on this device (one small versioned key, `fy.start.v1`, in local storage: **never a code, a link
or an address**) and cleared when a pairing worked; the step is also in the address (`?step=`), so a reload keeps it and the browser's Back
is one step back. `/start` takes **no link**: a pairing link goes to `/pair`, and `arrival.js` drops a fragment that lands on `/start`
like on any undeclared path. After a pairing from the stepper the labels of the steps walked wait in the tab's session storage
(`@ferretry/std` `start-walk`; labels only) and the setup flow that opens by itself draws its bar with them in front ("Step 5 of 9"); a
setup opened any other way looks as it did. `/get-started/` stays an address only: a static page that forwards to `/start`
(`public/start-forward.js`) and, with no JavaScript, shows the install line of each computer as text. `/pair` keeps one quiet button,
"Ferretry isn't on that computer yet", that opens `/start`.

### The code leaves the address bar before anything else loads

A pairing or share link's fragment must not sit in the tab's address while the app downloads, because anything that reads
the address (an agent's browser tool, an extension, a shared screen) would see a live one-time code. The shell's
`AddressTaker` strips it, but it is built only when the app's module graph has loaded: measured on a local 5.0 build, the
fragment stayed ~0.5-0.7 s, through the first paint (the v4 app: ~0.8 s). So `packages/app/public/arrival.js`, a classic
same-origin script (it satisfies `script-src 'self'`), is **the first script of every HTML document the build emits**: the
app (`app/index.html`, ahead of the theme script), the landing page, `get-started/` and the OAuth callback page. The build
refuses any emitted page that does not start with it, or that has a stylesheet before it (`scripts/get-started-page.ts`;
the only exemptions are the generated `fy-render` shells, which `_headers` serves sandboxed with an opaque origin, where
`replaceState` is refused and no link is ever aimed). With `history.replaceState` it strips every fragment on a declared
`path` screen (`/pair`, `/join`; also under `/app/`) and every pairing-shaped fragment (`#v1;…`) on ANY path, while the
document is still parsing (~20-45 ms on the same build, before first paint). It keeps listening for the life of the page:
a fragment navigation (`hashchange`) or a history traversal (`popstate`) into a code is the same case as the first
arrival. The router's own `pushState` is covered by `AddressTaker.read`, which the router calls after every write and which
also drops a pairing-shaped fragment on an undeclared path.

**What it keeps, and for whom.** Only a value that arrived on exactly a declared screen is held, in the script's own closure
and on no property of `window`; a path beneath a screen, an undeclared path and a page with no taker (`data-drop`) are stripped
and dropped at once. The hand-off is one non-enumerable function, `window.__fyArrival`, which `AddressTaker` calls once when
it is built: it returns the value with **what is left of its two minutes, counted from the arrival**, and removes itself. A
second call finds nothing; an unclaimed value is removed at its deadline whether or not the module ever boots; and a late boot
holds it only for the time that remains. Once the taker has called it the taker owns the page: a later arrival on a declared
screen is left for its own `hashchange` listener, and only the credential-shaped strays are still dropped by the script.

**The guarantee, said narrowly.** The function is take-once; it is not secret from a script already running on this origin.
`script-src 'self'` (plus the build's hashes) and Trusted Types allow only first-party code to run, so the one intended caller
is the shell, which calls it before any plugin has a chance to; a script injected into the origin could call it first, but the
same script could read the address earlier, so this is the boundary the whole app already has. **And the strip cannot be
earlier than the file's download:** a classic external script must arrive before it runs, so the address holds the link from
the moment the navigation commits until `arrival.js` has run (an inline strip would run sooner but would need a hashed CSP
entry, and still cannot precede the commit). A tool that reads the address at commit, or echoes the URL its caller typed,
has to redact it on its own side; nothing in the page can do that for it. The script's path list and credential pattern are
second statements of the plugins' declarations and the access contract's `PAIRING_FRAGMENT_PATTERN`;
`tests/unit/arrival-script.test.ts` fails if they drift.

### The link names no rendezvous; the device finds one itself

The fragment is one form, `#v1;url=…;code=…;fp=…`, byte-identical to every link a daemon has ever
written. One codec in `@ferretry/protocol` (`formatPairingFragment` / `parsePairingFragment`) writes
and reads it, so the daemon and the browser cannot hold different opinions about the same string:
readers require `url`/`code`/`fp`, ignore an unrecognised field name — a stray `relay=` included, which
is therefore never honoured — and refuse a duplicated one.

Two names are refused rather than ignored: `share`, which only a registry share link carries, and `k`, which only a
catalog download link (`/get#v1;b=…;k=…;fp=…`, [registry.md](registry.md) § Links) carries. A fragment holding a pairing
code and either is read by no reader, and a download link is routed by its `/get` path, so it is never handed to this one.

**A relayed first pairing needs nothing in the link when both ends resolve the same directory
candidate.** The scanning device's build carries `HOSTED_RELAY_DIRECTORY_ORIGIN` by default, reads
that no-store advertisement once per document, and dials the address it names when the daemon's own
address fails ([relay-protocol.md](relay-protocol.md) §14). The daemon uses the same default, so stock
builds meet at one rendezvous. Its runtime override and the PWA's build-time override are independent,
however; an operator using them must point both ends at the same directory. That address serves **one
redemption** and is never stored — what a device navigates by afterwards is the redemption response's
`carriers`, and the browser refuses a relayed pairing whose published set does not name the rendezvous
the exchange crossed.

**A registry share link follows the same rule** ([registry.md](registry.md) "A link works on the carriers
pairing uses"). The daemon's share gate is fed the same `discoverableRelayUrl`, so a loopback-bound machine
on the hosted relay mints a share link exactly when it would draw a pairing QR, the link carries the same
loopback `url` and `fp` and names no rendezvous, and the join is the sealed `join` record on whichever
carrier answers. One difference is deliberate: for a share link with a loopback `url`, the reader's browser
does not dial that address at all while it has a rendezvous to try (unless the app was itself opened on
loopback, where it goes last), because the reader is by definition another person and the address names
their own computer.

`discoveredRelayUrl` on the mint response is **host-facing only**. It exists so `fy pair`, the
Add-a-device panel and `fyd --check` know a loopback-bound daemon is redeemable anyway, and so they can
disclose which rendezvous the daemon expects to see the exchange's metadata. It is derived from relay
**provenance** at the composition root — only an address read from the daemon's directory, never an
operator's own configured block, and never merely the first published relay. It therefore describes
the daemon's candidate; it cannot prove that a PWA compiled with an independent override reads the
same directory. **No version escape hatch was spent:** a relay-bearing `v2` form was built and
withdrawn before any release, so a future second version may still land its pattern and its parser
together.

**A remedy that cannot be followed is a dead end with extra steps**, so there is one per reason rather
than one for all of them — `localOnlyNotice` and `refusalNotice` in `@ferretry/protocol` own every
sentence, and `fy pair`, the Add-a-device panel and `fyd --check` all render those and never their own.

**The advertisement is decided at each mint, from the listener the kernel really bound.** The kernel binds after
every plugin is built, so Access asks Connections for the advertisement on every `POST /v1/pair/code` (never once at
build), and Connections takes the host and port from `kernel.bind` — whichever of `--host`, `--port`, `FY_PORT`, the home's `direct.port` or the
default decided them — and falls back to `direct` in `config/connections.yaml` only while nothing is bound. A loopback
bind with a relay source is therefore `local-only` with a link on its own port, and needs no `direct` block. Only the
advertisement and the reachability check follow the bound listener. Connections' browser-origin allowlist remains
configuration-based, independent of the bound listener; production Access passkeys remain restricted to the hosted app
origin.

Each remedy below answers **the direct address**, which is the only thing these reasons describe. **The supported way
to pair a phone is a loopback listener plus the discovered relay**: the link names the daemon's own loopback address,
the phone finds the rendezvous in the same hosted directory the daemon read, and redeems through it. A `local-only`
daemon that already holds a discovered relay therefore needs no change at all — `localOnlyNotice` says so itself.
5.0 has **no separate public-address setting yet**, and the listener refuses a peer that is not on this machine, so no
configuration turns the direct address into one another device can dial. The wording is the same at the terminal and in
the browser:

| reason          | what actually fixes it                                                                                                                                                                                                                                       |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `local-only`    | keep the daemon on a loopback listener and let it use a discovered relay. Until a relay is discovered, pair from a browser on this machine. There is nothing to widen: a wider listener does not give another device a direct route.                         |
| `wildcard-bind` | start the daemon on a loopback listener (`fyd --host 127.0.0.1`) and let it use a discovered relay. A wildcard listener stays refused: there is no single address to hand out, and no public-address setting to say which one.                               |
| `no-port`       | start the daemon so it binds a port (`--port` or `FY_PORT` chooses it), or write `port` under `direct` in `config/connections.yaml` (a new `direct` block also needs `host`). `direct` answers only while nothing is bound, and the listener you start wins. |

`config/connections.yaml` has exactly one block for the direct carrier, `direct`, with a `host` and an optional `port`
and nothing else. The listener's HOST is chosen by `fyd --host`. Its PORT is chosen by `fyd --port`, then `FY_PORT`, then
the home's own `direct.port` in this file, then 7457 — `fyd --print-config` says which one won (`home config
(config/connections.yaml direct.port)`). **The home's port is the version in effect, never the text on disk**: a changed `direct` block
is a loosening, so an edit to it is held on disk until the owner confirms it and the accepted port keeps binding across
restarts. The daemon asks the configuration service's own read-only decision before it binds; `fy`, which must not run the
service, reads the service's record of it (`state/kernel/accepted-config/connections.yaml.json`) while no run record exists,
so neither ever adopts a held edit. A home whose `direct` block was never accepted binds 7457 until the owner confirms it.
A port that is not a whole number from 0 to 65535, with nothing in effect, refuses the start with one fixed sentence that
names the key and the range and never the value (a run that names `--port` or `FY_PORT` does not read the file). That one
key has one reader (`homePortOf` in `@ferretry/kernel/contract/home-port`), so a migrated home's own port is never traded
for 7457 — which a still-running v4 daemon may hold.

Where a client on the machine **dials** the daemon is a different fact. The listener writes a run record,
`run/daemon.json` (`DaemonRunSchema`: the Unix socket, the loopback bind's `host` and `port`, the pid and version), when
it starts to listen. The CLI reads it through `daemonAddressing`, `parseDaemonRun` and `resolveDaemonUrl`, and both ends
turn it into an address with the kernel's one `recordedBindAddress`, so they cannot disagree about the port. A wildcard
bind resolves to loopback at the recorded port, so a daemon on `0.0.0.0` is still reachable by `fy pair` on its own
desk. `FY_URL` still wins outright, and a genuinely remote daemon still requires its own `FY_TOKEN`.

The requester's own carrier never changes this answer. `ApiRequest.loopback` says who is **minting**,
not who will **redeem**; the normal phone journey is minted locally and redeemed elsewhere.

### What bounds a guess

- a **two-minute** TTL and a **five-attempt** budget per code, whichever comes first;
- a **separate relay budget** per code for attempts arriving through a rendezvous, which can never
  spend the direct five: without the split, anyone on the internet who knows a public fingerprint
  could expire a code sitting on somebody's desk. Exhausting the relay budget closes the **relay**
  path for that code and leaves a device on the LAN able to redeem it —
  [relay-protocol.md](relay-protocol.md) §14 owns the numbers and the disclosure;
- a fixed-window rate limit per peer, independent of that budget, so broken uploads cannot spend it —
  and a relayed caller's rate-limit identity is derived from its rendezvous session, never collapsed
  into a bucket the whole internet shares;
- one active code per daemon: minting **replaces** its predecessor, which is why a UI must not offer a
  mint button beside a live code;
- the comparison is constant-time and runs even when there is no active code, so timing says nothing
  about whether one exists.

### Try builds only: a code that lives two hours

A **try build** is the daemon that `scripts/local/try/` compiles in a throwaway Docker container (and the hosted try app) to test one
pull request. It is the only build in which a pairing code lives **two hours** instead of two minutes, so the owner can be handed one
connect link on his agenda and use it when he gets to it (`fy-try link`, [scripts/local/try/README.md](../scripts/local/try/README.md)).

- **What changes:** the code's lifetime (`pairingCodeTtlSeconds()`, 7 200 s), the daemon says `tryInstance: <pr>` on
  `GET /v1/health`, and an app connected to it shows a red "TEST INSTANCE · PR n" banner (the daemon says `testInstance: "try"` on `/v1/health` too; the app reads it per machine, see [grants.md](grants.md#test-builds-ask-no-passkey)). Nothing else about pairing moves.
- **What does not change:** a code still works **once**; the next mint still replaces it; the budget is still **five
  guesses per code** (and the separate five on the relay path) — a **count**, not a rate, so two hours give an attacker no more guesses
  than two minutes did; a daemon still grants at most 10 redemptions an hour and holds at most 32 devices. A device that pairs
  holds what any new device holds (the grants of [What a new device may do](#what-a-new-device-may-do)); the instance is
  seeded with no passkey, so on it that is a full device grant until revoked or one day idle.
- **How it stays off a real install:** it is a **compile-time define** (`__FY_TRY_INSTANCE__`), not a setting. No file,
  environment variable or route turns it on. Only `fy-try`'s in-container compile (**every** fy-try instance, real logins or not) and
  the preview's own daemon compile set it (through `scripts/ci/hosted-app-origin.sh`, which requires a test origin too), and
  `scripts/validate/try-instance.sh` fails if any release, nix-release, hosted-app workflow or other CI route can. A daemon built with it **refuses to
  boot** (exit 78, one sentence) unless its hosted-app origin is `https://try-pr-<n>.ferretry-try.pages.dev`, its port is 7600–7602
  and `FY_TRY_SLOT` is 0, 1 or 2 — `fy-try` sets that variable on its containers. (The design first said "`FY_HOME` under
  `~/.fy-try`"; inside Docker `FY_HOME` is the ordinary `~/.ferretry`, so the slot is the fact.)
- **The 5.0 preview is a test build too (owner order, 2026-12-11).** The owner's `fy5` test install (`https://ferretry-v5.pages.dev`, port 7457,
  `~/.ferretry5`) carries the same define: codes live two hours, no passkey is asked, and an app connected to it says "TEST INSTANCE · PREVIEW · no passkey".
  The define is set by the preview's daemon compile only (`FY_TRY_INSTANCE=1 ./scripts/release/compile.sh --preview-test-build`; the script refuses the switch on the default address without that argument, and beside any release tag, or the nix `#preview` package);
  `hosted-app-origin.sh` honours it on exactly the default origin (which IS the preview's address: Ferretry 5 keeps one) or a try origin. **A test build
  is known by its switch, never by the address**: without it the same address is a real build, and no default route carries the switch. **The hosted preview app is NOT built with it** (owner, 2026-12-12): it also serves real `v5.0.0-rc.N` daemons, which keep their passkey,
  so each daemon tells the app on `/v1/health` whether it is a test instance. Its boot guard admits exactly: the preview origin, port **7457** and `FY_PREVIEW_INSTANCE=1` (set in the `fy5.service` unit through a systemd drop-in with `Environment=FY_PREVIEW_INSTANCE=1`, the daemon on port 7457; without it the preview refuses to boot with exit 78 and a sentence naming the missing field); any other
  field refuses with a sentence naming it. A release build never sets the define, and the daemon says no `tryInstance` on `/v1/health` (there is no pull request).
- **Real logins are a try build too (owner order, 2026-12-11).** Every `fy-try` build, including `up --real-logins`, is compiled with the define, so its devices
  ask no passkey and its codes last two hours. `--owner-asked` is still accepted and does nothing. The only thing that keeps the define off a real install is
  the boot refusal above and `scripts/validate/try-instance.sh` (no release route can set it).
- **The link may be copied onto the owner's agenda item.** That is an owner-accepted residual for try instances only: the copy is a
  live credential until its code is paired or expires (two hours at most).

### Workers: another machine that dials in

A **worker** is a second kind of grant for the SAME redemption path: a machine (a build box, a Mac, a VM) that dials this
daemon to be driven. A mint takes `kind: "device" | "worker"` (absent is `device`); the redemption is the sealed `pair` record
above, unchanged, so a worker registers its own key and the daemon keeps only the public half.

- **Minted from the app only, with a passkey for this act.** The refusal for a governed caller who has not confirmed is
  `403 grant_step_up_required` with `demand.act: "register-worker"`. It is its own act: a passkey proved for `add-device` buys
  no worker, and one proved for `register-worker` buys no device. The owner's passkey, once, is the whole authorisation —
  no approval waits anywhere.
- **The host admin token is refused**, not asked: `fy pair --worker` answers `403 worker_registration_from_app` with a
  sentence that names the app (Machines › Add machine). A host command line cannot give a passkey, and a browser on the host
  is an ordinary governed device that can.
- **Every grant is off.** The record is `platform: "worker"` with `NO_DEVICE_GRANTS`; a worker code names no grant set (a request
  that does is refused) and the mint answers `grants: "none"`. No route can give a worker grants — the machine included:
  `PATCH /v1/pair/devices/:deviceId/grants` refuses it. To change what a worker is, remove it and register it again.
- **A live link counts as seen.** While the worker holds a session it never idles out, a lease renewal keeps the on-disk
  "last seen" moving (so a restart after weeks connected does not expire it), and its idle period counts from the moment
  the link ended. A worker offline for **30 days** expires like a device. A browser's open tab does NOT count: only a
  worker is kept alive by a link.
- **It is audited by its own kinds** — `worker.registered` (instead of `device.paired`) and `worker.revoked` (instead of
  `device.expired`) — and still counts toward the 32-device ceiling and the hourly grant limit below. The other devices are
  still sent the new-device alert.

- **It reaches one route.** Gate admits a worker session only on a route that declares `principal: 'worker'` and refuses it on every
  other (`403 worker_not_admitted`), the pairing mint and the passkey routes included; see [grants.md](grants.md#a-worker-machine-reaches-only-its-own-route).

The worker program is [`fyw`](remotes.md#the-worker-program-registering): `register` redeems the code, `run` stays connected, `install` keeps it running; what the daemon then asks of it is another piece
([surfaces design](https://ferretry-surfaces.pages.dev/workers/)); this section is the registration.

### What bounds how many devices

A paired device may mint a code and redeem it itself, so guesses are not the only thing to bound. A
daemon holds at most **32** paired devices (`PAIRING_MAX_DEVICES`), and grants at most **10** redemptions
an hour on **each** carrier (`PAIRING_GRANTS_PER_HOUR`) — a count, not a per-peer window, because a
relayed redemption has no peer address to key on. Both are checked after the code is judged and before
it is consumed, with the same refusal as a wrong code, so a full daemon leaves the code live for when a
device is removed. They bound the new-device alerts and the idle expiries the security log records
([audit.md](audit.md)).

## The QR code is a live credential

Whatever draws a QR of a pairing link is handling a credential for somebody's machine, so:

- **Generate it locally.** Never call a QR image service and never put a pairing URL in any third-party
  request. The browser does it with `packages/pwa/src/lib/qr-code.ts` — a pure byte-mode encoder in the
  bundle — and the command line does it with block characters in the terminal.
- **Never announce it.** The rendered symbol's accessible name says what it _is_, never what it encodes:
  a screen reader reading a pairing URL aloud puts a credential in the accessibility tree.
- **Never persist it.** No store, no `localStorage`, no URL, no log, no memo keyed by input. A code lives
  in component state for its TTL and then it is gone.
- **Never put it in an argument vector.** A command-line argument is world-readable on a shared host —
  `/proc/<pid>/cmdline` on Linux — and a browser started with a link repeats it in its own. So
  `fy pair --open` never hands `xdg-open`, `open` or `start` the link. It writes a one-line redirect page
  (`packages/cli/src/lib/pair/redirect-page.ts`) into a fresh `0700` directory under the user's state home
  (`<FY_HOME>/pair-open-*`, never the shared `/tmp`), as a `0600` file created with `O_EXCL`, and opens
  _that path_; the page's script does `location.replace(<link>)`, fragment intact. The DAEMON makes the page
  (`POST /v1/pair/redirect`, the host's admin credential only, and only when it arrived on the host: the route is
  `privilegedOnly`, so the admin bearer carried over a relay, a tunnel or WebRTC is refused with 403; the CLI sends
  the page and the daemon names the directory), not the CLI, which holds no file-writing code for it: a file the CLI's own state port made would be pinned in the fence only at its index's
  next look, within 250 ms, and a file the daemon makes is pinned by identity before the write returns, so no
  alias of it is reachable through any root before the write returns. This is the one place the
  code touches disk, so the page lives seconds, not minutes: it is deleted 10 seconds after the launcher
  starts, at once if the launcher is missing, and when the process exits or is stopped. The timer holds
  `fy pair --no-wait` open for those seconds so the page is not removed before a cold browser reads it.
  Declared GAP: a `SIGKILL` or a power loss inside that window leaves a page behind. **A code expires two
  minutes after it is minted whether or not a leftover file survives** — the page can outlive its
  usefulness but never extend the code's life, and a code older than that opens nothing. The file is still
  a stale credential on disk, so it is swept rather than trusted to the expiry: the daemon's own timer (armed
  for just past 30 seconds after every page it makes, so a lost `201`, a killed CLI or an `FY_HOME` mismatch leaves
  no page past the code's life), the next `fy pair` and the daemon's boot each remove any `<FY_HOME>/pair-open-XXXXXX/pairing.html` older than 30 seconds
  (`sweepPairingRedirects` in `packages/protocol/src/adapters/pairing-redirect-sweep.ts`, the names and age
  in `pairing-redirect.ts` so the two programs cannot disagree). The sweep matches the directory name
  exactly, never follows a symbolic link, unlinks only a regular file, removes the directory with a plain
  `rmdir`, and treats an absent state home as nothing to do. A page younger than 30 seconds is left to the
  `fy pair` that may be showing it to a browser right now.
- **Never screenshot a real one.** Committed captures use a fixed fake code (`HARNESS_INVITE`). A QR is a
  machine-readable label, not obfuscation, so a PNG of a real code in a repository is a leaked credential.
- **Never show it to an agent.** What decides is the daemon's own record, in its own memory, **outside any page**:
  a pairing code is **live** from the instant `mint` runs — before its answer can leave — until it is redeemed, revoked,
  replaced, past its two minutes (with no one asking) or out of direct guesses (a spent relay budget alone does not end
  it), and Registry keeps the same record for a **share invite** (its link and QR let a browser join without an existing
  member passkey, so it is a credential too: live from the mint until it is ended, used up or expired, and read back from
  disk at start; an ending closes the interval only once its write has **committed**, because a write that is pending or fails
  puts the share back to joinable, so the interval stays open through it and until the share's own deadline). Each is a `LiveWindowLedger` (`@ferretry/std/live-window`) that remembers every interval, offered through
  a Browsers-facing contract port (`PairingWindowPort` from Access, `ShareWindowPort` from Registry) that answers only
  **yes or no** to "was a credential live at any instant since T" — never a code, an id or a boundary. A ledger that
  overflows its history, or a catalogs list not yet read, answers yes for what it can no longer prove; a provider that is
  missing, throws or cannot say counts as live.
  Browsers declares those ports (and Connections') as dependencies. While a credential is live, or was at any instant
  during an agent's call, the agent gets exactly the one sentence (`PAIRING_SCREEN_REFUSAL`, byte for byte v4 PR 1597's: it
  begins `hidden: this page shows a pairing code` and is pinned by equality) and no content, **for any page on a Ferretry app
  origin** — the hosted app (always), the app and browser origins Connections advertises, the address of the daemon's own
  listener, **and the daemon's own loopback app on every spelling** (`127.0.0.1`, `localhost`, `[::1]`) at the port it listens
  on, whatever it is bound to (`0.0.0.0`, `[::]`, a public address) — read live and never a single hard-coded address (every
  page, when Connections cannot say); an unrelated port or host is not in the set — and for any window that can
  reach one: the page's opener group **and every same-origin window**, opener or not (any window nobody can place counts too).
  The check runs inside the page's queue before anything reaches the page, and again when the call ends, **success or failure**:
  a call that overlapped a live interval at any point has its answer **and its error text** discarded.
  What an agent asks for is classified by what the answer depends on, not by tool name: a read, screenshot, highlight, pdf,
  console, network, `eval`, a wait on text, text gone or an element, `fill_form`, and **any act that finds its element by
  a selector, a ref or the text it shows** (click, hover, drag, select, check, type, press, upload, scroll-to-text) are reads — "found"
  against "not found", and the error that says why, is a boolean about hidden content. Coordinate acts, scrolling by distance,
  waits on a time, an address or a load, navigating, opening and closing read nothing and still work. The same classification
  holds for `POST /v1/sessions/:id/browser`. A person's own calls, and the owner's view, are unchanged; the picture stream
  refuses a ferret.
  **The browser keeps its own history of where each page has been.** The worker records every committed address per target
  from DevTools' frame events (`Page.frameNavigated`, `navigatedWithinDocument`, `frameAttached`, `frameDetached`, and
  Playwright's mirror of them for frames in other processes), including frames that are gone by the time anyone asks, and the
  daemon compares two answers (the strictly parsed `NavigationEvidence`): a navigation or a swapped frame during a call that
  touched an app origin is treated as the call having read it. A committed address carrying the pairing-fragment grammar
  **taints the target for life** (`eval` on it is refused wherever it goes after, and so is a read of an app page it sits on **while a
  credential was live at any instant that page's documents have existed**: `NavigationEvidence.documentAt`, when the oldest
  document a frame shows now began, against the daemon's own ledger). So a target a link once tainted reads the app's own page again
  once a REAL document load brought it in after the pairing was over: that is why the `/pair` page leaves by a document load
  (`location.assign`) rather than a router move, which would keep the link's own document.
  **A document that comes AND goes between the two looks of a call takes its marker and its sighting count with it**, so
  both looks can say "nothing". The worker therefore counts real document commits and frames that go
  (`NavigationEvidence.documents`; a hash change or a pushState does not move it), and a call that HANDS CONTENT BACK (a read, a
  picture, a pdf, a script's result, the console and network logs, a wait or scroll that answers about the page's words — not a
  click or a form fill) is discarded when that count moved and an app origin was in the group before, after or at any point
  between — with no credential of this daemon live, because a code another machine minted is not in the daemon's own ledger. A
  That refusal has its OWN sentence ("not shown: the page loaded a new document during this call. Nothing was read; try
  again."), because an ordinary redirect of an app page ends there with no code anywhere and "this page shows a pairing code"
  would be untrue; a marker seen or a live code keeps the pairing sentence (HTTP 409 on the REST route, `conflict` in the tools). A
  page that loads foreign frames all the time (an ad, a video) is not refused. The worker also asks the sighting count BEFORE
  the marker, so a code that shows between the two searches is found by the second.
  **Console and network reads keep the lifetime refusal**: their worker buffers span document loads and may still hold
  records from the pairing document. A new document authorizes only current-document content, never those older logs.
  The non-secret, pending "Name this machine" offer stays with the paired machine across this document load until the
  offer first shows or is settled. By itself it shows on that machine's Home only, never over a chat or another page (pressed for
  beside the machine switcher, it opens where the person is). Showing it consumes the stored flag while keeping the open form in memory, so
  subsequent loads do not offer it again.
  **A document a pairing link opened is refused on ANY origin, while it is the page’s current document** (`NavigationEvidence.linked`, v4
  #1598): the daemon cannot know every deployment’s app origin (another daemon’s app, a self-hosted one), and a link-entered page
  is a pairing screen wherever it is served. It falls when a new document replaces that one (an in-document change of its
  address does not), where the life-long taint does not.
  **The worker also keeps totals across every page it has ever watched** (`NavigationTotals`, in the worker, not on any page):
  how many addresses carrying the pairing grammar were committed under each origin, and how many navigations it **lost** track
  of. Every answer carries them, they only go up, and a page that closes or leaves the group takes none of it away. A call
  during which **any** link was committed on an app origin (or one that cannot be told apart from it: an opaque or unreadable
  origin, the overflow bucket) or any navigation was lost has its answer **and its error** discarded **whatever its endpoints
  were** — it may begin away from the app, take the app's page in on the way and finish away from it. A lost navigation makes
  the worker **blind for good**: while the count is above zero the app's own pages are not answered (a page elsewhere still is),
  even with no code live and whichever pages the call touched, and only a fresh worker — a fresh, complete ledger — clears it.
  **`eval` is never run on a Ferretry app origin.** A script shares the document's DOM with the app, where the codes and the
  app's own hints sit, and discarding a result does not undo what a running script did, what it sent elsewhere or the callback
  it leaves behind — so no state of the page makes it safe. `browser_eval` (the one tool that runs page script) through the agent
  tools and `POST /v1/sessions/:id/browser` — the browsers CLI half is still a skeleton, so `fy browser eval` is not built yet and the rule is
  not claimed for it — on a page of any Ferretry app origin, or on one with a window that can reach one, is **always**
  refused with the sentence `eval is not available on Ferretry's own app pages` (`APP_EVAL_REFUSAL`) — with no code live, no
  history and no marker — and the script never reaches the browser; a script that ends on the app has its answer and error
  discarded the same way. There is no hint-based path: nothing the page says is asked. On a page that is only possibly the app's
  (blank, opaque) the older lifetime rule stays: refused once a credential was live since it first showed the app, and for a
  page that ever committed a pairing link. **What still works** on an app page: reading it (once nothing is live), screenshots,
  waits, navigating away, clicking by coordinates, and every page on another origin keeps its scripts. A person's own calls are
  unchanged.
  The app's marker — `<meta name="ferretry-pairing-screen" content="shown">`, with the `-seen` counter beside it — is now
  **only a hint** the browser also looks for with a DevTools DOM search (no page script runs; every same-process frame is
  covered). It can ADD a refusal and can never remove one, so a page script that deletes or forges it changes nothing. A search
  that cannot be answered, a node that cannot be inspected, a malformed attribute reply or a count that is not plain digits
  counts as marked (**fail closed**). The marker lands in the same synchronous commit as the code (a layout effect) and is
  released **after** the code's nodes are gone (the hook defers its removal past the commit; React runs a deleted component's
  cleanup before removing its host nodes).
  A mint's response is never shown either: `POST /v1/pair/code` is a person's route, Access has no agent tool, and
  `browser_network` prints `(body not shown: a pairing code)` for that address, and for `/v1/registry-shares` and what is under
  it (a share mint's answer carries the invite's code, link and QR text), on any page, live or not.
  Declared GAPs: the window cannot know a code that was minted by ANOTHER machine and pasted or scanned here (the pair screen
  holding a pasted link): for that the arriving fragment's taint and the app's own marker are all there is, and a page script
  can forge the marker only to lose its own reads, but it can also delete it; a window opened before the worker began watching
  it has only what its frame tree said then; Registry' join screen holding a pasted invite link is covered the same way
  (the fragment taint and `/join`'s own screen) and has no marker of its own; the share sheet itself sets no marker, so for it
  the ledger is the whole protection; the history of an overflowed target (more than 64 distinct origins) counts as having
  touched the app; a switched-off Registry plugin makes every app-origin read refuse while it is off (an absent provider is
  unknown, and unknown is live); the text of a JavaScript dialog an app page has open (`browser_dialog`: the page is frozen
  while it is open, so nothing can be asked of it first); and a marker inside a shadow root or a cross-site frame is not searched for.

## When no code could be redeemed

A computer holds at most 32 devices and takes at most 10 new ones an hour on each way in. A redeemer who meets either limit is given
the one answer a wrong code gets, so a stranger learns nothing. The person MAKING the code is told instead, before a code is made and
before a passkey proof is spent (`409 pairing_not_possible`, `mintBlock`): "This computer has 32 devices, the most it can hold. Remove
one first: …" naming the device unused longest, or "10 devices were added in the last hour, the most this computer takes. Try again in
N minutes." The hourly sentence is said only when both ways in are spent; a computer reached by one way alone hears nothing when that
way is spent, and the code fails as it did before. A device past its idle time is ended first, so it never counts toward the 32.

## Revoking

A carrier walk that proves the daemon at the paired address was replaced offers **Pair again** and opens
`/pair?replaced=<machine>`. That page says Ferretry on the machine was reinstalled or replaced and asks
the browser to pair again; it never describes this as the browser being removed or idle-expired. The
old pairing stays until the person replaces or removes it. The proof is defined in
[relay-protocol.md](relay-protocol.md#a-replaced-daemon).

A browser that reaches a machine **only over a relay** (it did not pair over a direct address and holds no direct or
tunnel address for it) can never prove a replacement: a relay's `4404` reads the same for a reinstalled machine and an
asleep one. So no verdict is drawn. Once such an outage has lasted about ten minutes (`PAIR_AGAIN_AFTER_MS`, measured
from the first failure of the outage), the machine's Connection panel adds the line "If Ferretry was reinstalled
there, pair again." and a **Pair again** button, which opens `/pair?unreachable=<machine>`. That page names the machine
and says this browser has not been able to reach it for a while, with the same conditional; it claims neither
replacement nor removal. The backoff keeps running underneath, the first answer clears the offer, and nothing
removes or changes the stored pairing: the person decides. The same offer is drawn on that machine's stop page
(a machine whose plugin list cannot be read when the app opens or reloads, which has no Connection panel), with the
same words and the same ten minutes, so it is there in the case it exists for; it stays quiet on every other
machine's pages.

Two different things are revocable and they are not the same act:

- **A code** — ends the window early. Idempotent for a code the daemon knows; a 404 for an id it never
  minted, because "revoked" and "there was nothing here" are different answers and a screen that cannot
  tell them apart claims to have closed a door it never found. A code that was already **redeemed** stays
  reported as redeemed rather than becoming "expired": a device got in, and saying otherwise is a lie.
- **A device** — ends its access. The document is written **first**, and only a successful write drops the
  live grant from the registry; the other order turns a failed write into a phone that stops working now
  and works again after a restart. There is no `await` between the two, so no request can authenticate
  against a credential the daemon has already promised to forget. Only **then** is every live session
  the device holds closed — direct and relayed alike, with the same `4403` an unknown device gets —
  because a session is authorized once, at its proof, and would otherwise outlive the grant. A request
  already in flight on a closing session is refused at the request boundary too: the dispatcher re-asks
  whether the device is still paired, and an unanswerable question is a refusal.
- **Idle expiry** — a device nobody has USED for the idle period is removed the next time the daemon looks
  (at boot, at a session's proof, at a device-list read) and must pair again. Use means a request the
  page marks `presence` — visible and touched within five minutes, by real input. A page that only
  loaded is not use, and neither is a proof or a silent renewal, so a tab left open on a forgotten
  laptop cannot keep the device paired.
  `lastSeenAt` reaches disk at most once an hour, so a busy phone is not a write per request;
  `idleExpiresAt` on each row says when the grant ends. The period is the `idleExpiryDays` security
  setting (1–90 days, default 30; [design/zero-trust.md](design/zero-trust.md) B6), read at every check, so
  shortening it can unpair devices at once. The change's answer says how many (`devicesExpiring`), and the
  redemption response's `idleExpiryDays` reports the value in force. Change it at the machine with
  `fy daemon security set idleExpiryDays <days>`, or shorten it from a paired device in Settings.

**At the machine: `fy device revoke <device>`.** This is THE way to remove a stolen phone without a
browser. `<device>` is a paired device's id, or its name when exactly one device has that name (the same
resolver as `fy passkey window`); it calls `DELETE /v1/pair/devices/:deviceId` with the host's admin token
over loopback, which is ungoverned, so no step-up is asked. From a paired device the same route asks only its
`pairing.use` grant and the unlock — never a per-act passkey, because revoking only takes away
([grants.md](grants.md#narrowing-never-asks-again)) and must be instant in an emergency. **The cost, said plainly:** an
unlocked phone that holds `pairing.use` (a default `full` pairing does) can revoke your OTHER devices with no
passkey, which locks you out of remote access until you reach the host (`fy device revoke`, then pair again). A
caller with no proven device (the admin token off loopback) is refused. Revoking is the one change here that cannot be
undone — the device must pair again — so it asks you to type `revoke` unless `--yes` waived it, and off a
terminal it refuses without `--yes` rather than skip the question. It ends in one sentence: the device can
no longer reach this machine, its open sessions were closed and its passkeys forgotten. An unknown name, two
devices with one name, a daemon that is not running and a device already gone are each one plain sentence
naming what to do, with exit code 1.

**Every revocation somebody asked for is recorded.** The act is written to the owner's grant journal
(`state/grant-audit.jsonl`, the one the grant changes and re-opened passkey windows already use) as
`device.revoked=<deviceId>` beside the resolved actor — `admin-cli` for this command line, `device:<id>` for a
governed device that asked — never a credential. The record is the LAST step, written only after the grant
is gone and its sessions are closed, so a refused or unknown revocation leaves none; a journal that cannot be
written does not undo the revocation, it surfaces as an error after the device is already gone.

**A revoked device's standing sign-in rules are suspended.** Every standing rule whose passkey was proved on that
device is suspended (`passkey-removed`) as part of the same revocation, because the rule service is one of the
device-state purges. Every purge is attempted even when an earlier one fails, so a push store that cannot be written
still leaves the rules suspended. A rule's kept proof also stops verifying once its device is no longer paired, so a
missed purge costs a refusal, never a fill. Only a new passkey from a device that is still paired resumes one
([secrets.md](secrets.md#standing-sign-in-rules)). The same holds for an idle expiry. Settings › Devices says so
before the owner revokes: "N standing rules were approved with this device's passkey; they will be suspended." It is
shown only on a machine that reports `sign-in-rules.1`, and only to a device that may read the rules.

**Order matters when a device is stolen: revoke the device first, then switch `pairing` off.** Both acts
carry the same `pairing.use` demand, so turning the capability off from away from the machine also refuses
the revoke — and turning it back on is a local act. See [grants.md](grants.md).

Revoking the credential **you are currently using** is legitimate — handing a laptop back is exactly that
— so it is offered rather than blocked. What is not acceptable is being surprised by it, which is why each
row states what its revoke will do before the press.

## Pairing a host

A **Tail host** on another machine is paired with the same two-minute, single-use code, but it is not a device. `fy pair --host` mints
a code that, when redeemed, registers the redeemer's key as a **linked host** with Gate instead of adding a device. Minting needs
what `full` needs: the machine, or a device that holds every capability (with its passkey step-up).

1. **Mint.** `fy pair --host` prints a command and a code to paste on the other machine. The command carries the code and the
   daemon's fingerprint, so the host can PIN the daemon; there is no QR, because nobody can point a camera at a server. How the
   host finds the daemon:
   - `--url` is printed only when the daemon publishes an address another machine may dial (a loopback one would dial the host
     itself).
   - On the hosted relay nothing more is printed: the host reads the same directory the daemon read.
   - On a relay the owner wrote into this daemon's carriers, `--relay <address>` is printed, only when no hosted relay
     address came with the code. A relay on the daemon's own loopback is of use to a host on that same machine only.
   - With none of the three, the command says so in one sentence, shows no code and exits with a failure.
     A tunnel or a port forward to this daemon is not a supported way: neither has been tried.
2. **Redeem.** On the other machine that command (`fyd tails link <code> --fingerprint …`) makes the host generate an Ed25519 key, then
   tries the daemon's address and then the relay (relay-protocol §18), proves the daemon holds the fingerprint, and sends the
   ordinary `pair` record (§14) with its PUBLIC half. A new code is a new pairing: only the flags typed with it count, and they
   replace what an earlier pairing kept. The
   daemon keeps only that half and answers a host id. A reserved name, a key already paired, too many hosts (16) or a failed save are the
   same refusal a wrong code gets. A host name longer than 64 characters (a pairing name may be 100) is refused **before** the code is
   spent, so a corrected name still redeems it. A host never names this machine: a `machineName` sent beside a host code is ignored.
   Every other enrolled device is told, as for a new device: "A new host was linked", with where to revoke it.
3. **Link.** The host opens a `link` session (relay-protocol §18) as that id. A hello from a host on another build is refused with a
   sentence that tells the owner to update that machine; there is one build, never a negotiation.
4. **Revoke.** Settings › Devices › Linked hosts, or `DELETE /v1/hosts/:id`. The host is removed and **every open link of it ends at once**
   (`4406`, relay-protocol §18); it cannot renew a lease it no longer holds. A linked machine that hears `4406` twice, ten
   minutes apart, stops the ferrets it runs for this daemon; a daemon where linking is only switched off says `4403`, and
   stops nothing.

### What the linked machine allows

Nothing is allowed on a linked machine until its owner types it **there**:

- `fyd tails allow <folder> --harness claude-code [--auto] [--name <name>]`: a ferret may be started in that folder. `--auto`
  also allows unattended ferrets. The folder's real path is kept; it is refused inside the Ferretry home or a harness home,
  **and as a parent of one** (so not `~` and not `/`). Allowing the same folder again replaces what was allowed for it.
- `fyd tails deny <folder or name> [--stop]` takes it back; `--stop` also has this machine stop the ferrets running in
  that folder (within a second, or when its link process next starts). `fyd tails allowed` shows the list and the logins.

A folder is remembered by its path **and** which folder that was (device, inode, birth time). One that was moved, deleted
and made again, or replaced is refused until it is allowed again. A filesystem with no birth time may give a new folder the
old one's inode; that case is not caught.

The list is `allow.json`, `0600` beside the host key, and it is given to **one daemon**: `allow` needs a pairing first, and
after pairing with another daemon the old list allows nothing, and a link still running to the earlier daemon ends itself
the next time it is asked what is offered. Two commands at once take turns. No bus method writes it, and a file anybody else could have written
allows nothing. The daemon can ask what is offered (`tails.offer`): folder **names** and login **names** (with whether they
look signed in), never a path or a credential.

**What this does not protect.** An allowed folder is where an agent starts, not a sandbox: a ferret there can do what the
host's user can, including editing `allow.json`. A separate OS user for the host is the boundary.

### What the daemon does with it

The daemon can start, stop and follow the state of a ferret on a linked machine. **Nothing in the app or in `fy` asks for one
yet** (no machine picker), and a linked ferret has **no conversation view, no send, no restart and no resume** from the daemon.

- **A person's start only.** A ferret, a plugin or the daemon itself can never start one: it would run code on another
  computer.
  The plugin port refuses any start that names a machine; only the start route, from an admitted person's own request, holds
  the authority (`mintLinkedAuthority`) the service demands, and an agent's call mints none.
- **Once asked, never made again.** The host's ledger prunes old ended launches but keeps each pruned ferret's newest launch
  number (`forgotten`, a ferret id and a number, about 100 bytes), so a replay of a pruned start is refused.
- **Never twice.** A start the machine did not answer stays `starting`. It is not sent again: the daemon reads what the
  machine holds, at link-up and every ten seconds, until it says.
- **"Not listed" ends it only from the same ledger.** Each linked machine names its launch ledger. When that name changed
  (the host's state folder was replaced), the daemon cannot tell whether an old ferret still runs and changes nothing:
  revoke the machine to clear it.
- **Every act is aimed at a ledger and a launch.** A start names the ledger id the daemon last read, and a stop names the
  ledger and the launch the record was started on. The host refuses either when its own ledger has another id (its records
  were replaced) or holds another launch of that ferret, so a reconnect to a replaced state folder cannot be made to start
  or stop work on the strength of an old reading. State is read-only: the host's answer names its ledger, and the daemon
  compares it with the record's before it believes "not listed".
- **What a machine says of its OWN ferrets cannot be confirmed (declared).** That one runs, that one ended, that its first
  prompt was typed: a compromised machine can say anything about what it runs. The daemon shows such a state as the
  machine's word ("reported by machine …, and not confirmed here", on the ferret's notice and on the reason it ended)
  and never as proved. It still cannot be made to say a ferret is another machine's, or to start or end one that is not its own.
- **A stop** is never held for a link that is down, and says so. One sent and not answered in time says it may still happen.
- **A revoked machine's ferrets** are marked ended here, saying they may run there until that machine next reaches the
  daemon.
- **The record** has the machine and the folder's **name**, never a folder path, so nothing on the daemon's machine reads
  one: these ferrets are not in projects, Git views, worktrees or terminals. The first message's fate is written on the
  ferret when it is not known to have arrived; nothing sends it again by itself.
- **Audit:** `ferret.linked-start` and `ferret.linked-stop`, ids and names only, written as the daemon's own act (the
  request's own row names the device).

### What runs a ferret there

The daemon names a harness, a model, an effort, a mode, a conversation, the text of its instructions and first prompt, and
an allowed folder. It sends no command, path, environment or tool setup: the linked machine builds those itself, reads
consent again, and starts the ferret in `tmux`.

- **What it needs:** `tmux` and Claude Code (the only harness built), found on the `PATH` of the link process. The
  harness settings files of this machine are not read there.
- **A private terminal server:** a socket in the host's state folder, started with no user `tmux.conf`. A state folder
  whose socket path is over 100 bytes is refused when the link starts.
- **One pairing, one state folder:** the launch ledger, the terminal server's socket, the private homes and the tail log live under
  `state/tails-link/tails/<24 hex>`, named by a hash of the daemon's id and this host's id. A machine paired again (another
  daemon, or this one with a new key) starts from an empty folder, so the new daemon is never told of, and can never stop or
  restart, work the former pairing started. That work keeps running there under its own socket, for this machine's owner alone
  (`tmux -S <that folder>/t.sock attach`); no daemon manages it any more.
- **A private home per ferret** (`0700`, files `0600`) with its instructions. When the ferret is gone only the
  conversation stays, so it can be resumed; nothing removes those conversations in this version.
- **The sign-in** is the machine's own Claude sign-in, read where Claude keeps it. Nothing is copied.
- **The environment** is `HOME`, `PATH`, `LANG`, `LC_*`, `TERM`, `SHELL`, `USER`, `LOGNAME` and `TMPDIR`. **Not passed:**
  API keys, proxies and `SSH_AUTH_SOCK` (so `git push` through an ssh agent does not work there), and no `FY_` name. A
  machine that reaches the model only through a proxy or an API key cannot run one.
- **No tools, MCP servers, hooks, skills or lessons** from either machine, and no `fy` in the pane. The ferret asks before
  anything risky, unattended ones included.
- **No memory or CPU limits** (docs/ferret-limits.md); at most eight ferrets.
- **Under systemd**, set `KillMode=process` in the unit that runs `fyd tails link`. With the default, stopping or
  restarting the unit ends the ferrets too. No unit is installed for you.

The Tail host on **this** machine is paired by the admin token over the local listener (`POST /v1/hosts/local`, decided only by
`arrivedOnHost`: how the call arrived, never a peer address or a header). The same key answers the host already paired.

A linked host holds exactly one grant, `tails.link`: no fleet, terminal, browser, filesystem, warden, pairing or secrets. A link
session carries process-bus frames only, so a `link` principal reaches no route at all, and the bus stamps its requests
`{ kind: 'host', hostId }`. The log names it `linked-host` (never "this computer") and records `host.paired`, `host.linked` and
`host.revoked`.

**Key at rest.** The host's private key is an Ed25519 key in a `0600` file inside a `0700` folder on its own machine. That is weaker than a
phone's non-extractable key (a process running as the same user can read it); the gap is listed in [known gaps](security/known-gaps.md).
A key file others can read is refused, not used.

## A ferret asks for a pairing

A ferret that was told "add my phone" cannot add it: a code is a live key, and a ferret must never hold one. It **asks**, a person decides,
and the code is made on the person's own screen.

- **The call.** `pair_ask` takes a name for the device (up to 40 characters), `limited` or `full`, and one sentence why. When the person
  did not say which rights, the ferret asks the person first; the tool's words say so. The answer is a phase (`open`, `made`, `declined`,
  `expired`, `left`) and a fixed sentence. **There is no field in it a code, a link or a picture could ride in** (the schema is strict),
  and `made` means a code was made, never that a device is paired. One open ask per ferret, three on the machine, a lifetime of 15 minutes.
  After a no that ferret may ask for no pairing at all for a day.
- **The request.** One Request, drawn the same in the window, the chat, its item and a list, raised by Access under a `pair-ask:` key. The item
  carries none of the ferret's words; the request draws the name and the reason as plain text marked as the ferret's own, says what it asked in
  this program's words, and has two buttons: Allow and No. Only a device that may pair (`pairing.use`) reads the list at all; a device that may
  not sees no request, and an answer given on the item page anywhere is refused with a sentence and changes nothing.
- **Allow opens, it does not make.** It opens THIS device's own Add a device screen over the app, with the rights on **limited** whatever
  the ferret asked (`full` is the person's own press), and the code is made by a second press there, behind the passkey every governed device
  needs for it (also within the minute). That screen is the one Settings uses: it holds the code in its own state, carries the same screen
  marker for exactly as long as the code stands, and is hosted by the shell, so it stays when the request leaves.
- **One yes, one code.** The mint names the ask (`ask` on `POST /v1/pair/code`, only with `grants`: a machine never fills in `full` for an
  ask). The ask is checked before the passkey is claimed and spent in one synchronous step right before the code is made, so two devices pressing
  at once make one code, and the Request ends on every device. A mint that fails after that ends the ask with no word of a code. A second code
  after that is the person's own press, without the ask and with the rights still chosen on the screen.
- **What the ferret may never ask for:** to revoke a device, to change the rights of a paired one, a worker machine, a code of its own
  choosing.
- **Never read by an agent.** The pairing window and the screen marker are the ones the code already has (see "Never show it to an agent"):
  while a code lives the daemon refuses a ferret's own browser the page's text, picture, script and history on any app page. The request shows no
  code, before or after.

Declared GAPs: the day after a no is kept in memory and a restart forgets it (the Requests an earlier run left are ended at start); a no holds
the ferret that asked, not the helpers it starts; an ask whose ferret ended stays until its fifteen minutes run out.

## Where it lives

| concern                     | module                                                             |
| --------------------------- | ------------------------------------------------------------------ |
| the state machine           | `packages/daemon/src/lib/pairing/service.ts`                       |
| the routes and their minima | `packages/daemon/src/lib/runtime/mounts/pairing.ts`                |
| the carrier refresh         | `packages/daemon/src/lib/runtime/mounts/carriers.ts`               |
| durable identity and grants | `packages/daemon/src/adapters/pairing/state-pairing-repository.ts` |
| the wire contract           | `packages/protocol/src/lib/pairing.ts`                             |
| the command line            | `packages/cli/src/lib/pair/`                                       |
| the browser panel           | `packages/pwa/src/features/settings/add-device-settings.tsx`       |
| the panel's two shortcuts   | `packages/pwa/src/features/settings/pair-phone.tsx`                |
| the QR encoder              | `packages/pwa/src/lib/qr-code.ts`                                  |

## Declared GAPs

- **A device cannot be renamed.** The name is whatever the device called itself when it redeemed, and it
  is attacker-influenced text bounded by `PairingDeviceNameSchema`. Two phones that both say "Chrome" are
  told apart only by when they were added.
- **The pairing audit record is only the revocations somebody asked for.** `device.revoked=<deviceId>` is
  recorded with its actor (above). Still NOT recorded: a pairing (a device redeeming a code), a minted or
  revoked code, and **idle expiry** — a device removed because nobody used it for 30 days leaves no trace
  beyond its absence from `devices.json`, since no actor asked for it. So "when did this credential go
  away" is answerable for a revocation and not for an expiry, and "when did this device first join" is not
  answerable at all.
- **Code running in the paired page can USE the device key while the tab is open.** The key cannot be
  exported, so a cross-site script or a malicious deploy cannot carry it away, but it can sign sessions
  for as long as it runs. Signed PWA releases ([design/zero-trust.md](design/zero-trust.md) D) narrow
  the deploy half; nothing here narrows the in-page half.
- **An unanswered attempt can leave a grant nobody can name.** If a direct attempt's record left but its
  answer never arrived, and the browser's next attempt on the relay is refused (the code was spent),
  the daemon may hold a grant for a key the browser has but under a `deviceId` it never learned. Nothing
  can use it — the browser saved no pairing — and it lapses with idle expiry after 30 days; the
  refusal tells the reader to check the device list and revoke it sooner.
- **Devices paired before device keys were deleted on upgrade.** A `devices.json` from before schema 2
  held only token digests, which no session can prove against, so the daemon drops those grants at boot
  and says so once. Each such device must pair again.
- **An unlock bounds who acts, not what the act does.** A governed device inside its unlock may open a
  terminal or apply a fleet change for the rest of the unlock period with no further prompt; minting a code
  still wants a passkey for that one act. The passkey says the person holding the device agreed recently,
  nothing about the act itself ([grants.md](grants.md), [design/zero-trust.md](design/zero-trust.md) B1).
- **A device's first passkey has a ten-minute window.** It can be added only in the ten minutes after
  pairing (B2), so a newly paired device with no passkey for the machine sees one dismissible line
  pointing at Settings → this machine → Devices & access → Security → Add a passkey. A device that misses the window cannot unlock
  the machine, so it can do nothing there, until the owner re-opens it at the machine (below) or it pairs
  again ([design/zero-trust.md](design/zero-trust.md) B1, B2).

**Recovering a device that cannot add a passkey: `fy passkey window <device>`.** A device that missed its
first ten-minute window, or lost the authenticator that held its passkey, cannot unlock again — and a
browser cannot re-open its own window, because no browser is ever "at the machine". The owner does it at
the machine: `fy passkey window <device>` takes a paired device's id, or its name when exactly one device
has that name, and calls `POST /v1/passkeys/registration-window` with the host's admin token over loopback.
Anybody else is refused (`403 step_up_not_at_machine`), an unknown device is `404 step_up_unknown_device`,
and the window is ten minutes, admits ONE passkey and is audited. The device then opens Settings →
Security → Add a passkey inside it. Nothing here pairs the device again, so its grant and its other
sessions are untouched.

**The unlock prompt says the command.** A device with no passkey and no open window cannot get in by itself, so
its unlock prompt (and Settings → Security) says so in plain words and prints the exact line for the owner, with
this device's own name in it and a copy button: `fy passkey window 'Name'`. The name is text the device chose, so it
is always printed as ONE single-quoted word, and a name that is empty, starts with `-` or holds a control character
is replaced by the device's id. The screen only READS `GET /v1/passkeys` (which now also answers the caller's own
`deviceName` and `clientName`, the client program this machine runs: `fy5` on a preview, so the printed line reaches THIS daemon and
not whichever one a bare `fy` points at); it opens nothing. Pressing **Add a passkey** afterwards works only once the owner has run the command.

**The step-up prompt ("Confirm it's you") says the same, in the same order.** A device with no passkey is never left at a dead end
when it opens a terminal or changes a setting: (a) with a passkey window open it offers **Add a passkey** in place and confirms with the new
passkey in the same press, (b) with no window it says "This device has no passkey yet" and prints the owner's command, and (c) with a passkey
held it confirms as before. Only the daemon decides: a registration outside an open window is refused exactly as in Settings, and the screen
never offers a way around the step-up. The program in the command is the `clientName` the daemon reports, which the daemon reads from the
`FY_BINARY_NAME` of its own environment (a launcher that runs a renamed client, such as a `fy5` preview, sets it); a daemon that reports none
is printed as `fy`.

**The first window is offered at pairing.** Where the success screen has a way to reach the machine it just paired with, it offers
**Add a passkey now** while that first window is open (with the minutes left) and runs the same ceremony; once the window has
closed, or the device holds a passkey, nothing is offered. The post-pairing reminder line also says how many minutes the window has left.
The hosted `/pair` page, which has no daemon client of its own, reaches the machine it just paired with through Access's passkey
provision (the same guarded client the unlock prompt uses), so the owner who pairs there meets the button too. While the offer
shows, that page stays on "Connected" and moves on only when the person presses **Not now** (or **Continue** once the passkey
is added); with nothing to offer (window closed, a passkey held, no browser support, or no way to reach the machine) it moves on at once, as before.

- **Three equal ways to read the code.** The cold `/pair` page offers **Scan QR code** (the camera), **Upload a QR
  image** and **Paste a link**. `BarcodeDetector` is Chromium-only, so on WebKit the camera and the upload both
  use `jsqr`, a software decoder fetched only when somebody taps Scan or picks a picture (a Chromium visitor who
  only pastes never downloads it). An uploaded picture is drawn into an off-screen canvas, decoded in this tab and
  let go: it is never uploaded, stored, logged or put in React state, its object URL is revoked as soon as it is
  read, the file input is emptied, and the decoded text takes the scan path: it goes straight to the confirm screen, with no
  submit step, and is never rendered. A read that finishes after the person has moved on (another link pasted, the
  paste field opened, the screen gone) is discarded and changes nothing. A picture with no code says "No QR code found in that image." and nothing else about it.
- **`pairing.configure` governs no route.** Like `terminal` and `browser`, its configure
  axis governs exactly one thing: whether a remote caller may re-grant the capability. See
  [grants.md](grants.md).
- **A stock fresh device cannot discover an arbitrary self-hosted rendezvous.** A pairing fragment
  carries only the daemon's direct address, code and fingerprint, so its sole relayed first-pairing
  candidate is whatever directory its own build reads. A private PWA build can discover a self-hosted
  address when both ends are pointed at the directory that advertises it, but no existing link tells a
  stock build where an operator's directory lives. A daemon published only through an explicit
  self-hosted carrier is therefore pairable only from a device that can already reach its direct
  address, and naming a rendezvous in the link is deferred. `fy pair`, the Add-a-device panel and
  `fyd --check` fail closed for that daemon: they draw no QR and print the plain local-only sentence.
- **A private directory origin must be configured independently on both ends.** Both ends share the
  default, but `FY_RELAY_DIRECTORY_ORIGIN` is a runtime daemon override and a build-time PWA override.
  Setting only one sends the scanning device to a rendezvous the daemon does not hold, so direct is
  still tried first but relayed first contact ends at `4404`; the current pairing surface does not name
  the configuration mismatch. The fingerprint is pinned before any pairing code, token or payload is
  sent, so the wrong directory or rendezvous learns none of those secrets. It can still learn metadata
  the owner did not intend to share: the directory sees the device IP and request timing, and its
  rendezvous sees the device IP, daemon fingerprint and connection timing.
