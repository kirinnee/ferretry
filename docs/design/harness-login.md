---
id: harness-login
title: Can a harness login be driven from the UI?
---

# Can a harness login be driven from the UI?

**Status: BUILT.** The decision in §7 was taken and answered **yes**, and §3 is implemented — the
credential-state read, both harness flows, the five routes and the surface that drives them. Section 6
records which GAPs survived and what closed.
**The design was verified against `origin/main` at `81158ca3` (`release: 3.1.2`)**, and every claim
about behaviour BEFORE the build cites a file and line at that commit. Where the build learned something
the design could only assume, the assumption is replaced in place and the observation is dated — §4.2 is
the one that mattered.

It answers the owner's request:

> it would do good if you could do what cliproxyapi do -- where we can login and it can help us keep
> the account logged in via the ui, instead of need us to go in and do a /login -- that is WAY too
> troublesome!

The complaint is correct and the cost is real. An operator who declares six provider accounts must
today walk to the daemon's host, open a terminal, and run `fy fleet login` — a command that only
exists locally (§1.3) — and the browser they were using instead shows them the words `quota auth!`
with no control to resolve it (`packages/pwa/src/shell/quota-readout.tsx:78-86`).

---

## 0. The part that cannot be copied, first

**`cliproxyapi` keeps accounts logged in by holding their tokens. Ferretry must not, and the reason
is not squeamishness: `docs/secrets.md:38-42` states that no route, command or API returns a secret
value and that the property is enforced by the types rather than by a check. A daemon that received
an OAuth callback, exchanged the code and wrote the token file would be a credential store with a
web front end — which is exactly what `cliproxyapi` is, correctly, because it is a proxy that must
make provider calls itself.**

Ferretry never makes those calls. The harness does. So the whole feature reduces to one question,
and the answer is the design:

> Can the UI drive **the harness's own login** without the daemon ever holding a token?

**Yes.** The credential is written by the harness into the harness's own store, exactly as it is
today (§1.1), and the daemon's part is a verification URL out and one short-lived code back. That is
reconcilable with `use, never read`, and §3 is the shape.

**Two things make it easy to get wrong, and both are already in the tree.**

1. **A UI for this was already on `main`, and it was one sentence away from the wrong design.**
   `packages/pwa/src/features/fleet/remote-login-surface.tsx` was a complete URL-out / URL-back login
   panel — rendered only in the dev harness, dialling nothing, because no daemon route existed. Its header
   said "The daemon owns callback-origin and OAuth-state validation" and its form said "The daemon checks
   the callback origin and one-time state". Read as _the daemon is the OAuth client_, that is the design
   this section refuses.

   > **RETRACTED BY THE BUILD.** This section concluded "the component needs no change; the reading has to
   > be written down". That was wrong, and the reason is a fact neither reading had: running
   > `claude auth login --claudeai` shows `redirect_uri=https://platform.claude.com/oauth/code/callback`
   > — a HOSTED page that shows the reader a code. **There is no localhost callback in this flow at all**,
   > so the panel's "after the provider redirects to the daemon's localhost callback, copy the complete
   > address-bar URL" asked for something a person never sees, and its "the daemon checks the callback
   > origin and one-time state" described a check the daemon cannot perform — it holds no verifier and no
   > state. Neither sentence was salvageable by choosing a reading. The panel is **deleted**, and
   > `claude-login-panel.tsx` and `codex-login-panel.tsx` replace it, one per harness. What it got right
   > is kept: it cleared the field before the request settled, and it said so to the reader.

2. **A route that feeds the CLI's token flags must not exist.** `codex login --with-access-token`
   reads the token from stdin, which beats a flag that takes a secret as an argument (argv is visible
   to other processes). That is the right choice for a person at the host and wrong for a UI: a route
   that accepts an access token to feed those flags makes the daemon a credential conduit and the
   browser a credential form. Those two flags stay host-and-CLI-only, and §3.3 says so as a rule.

Everything else in this document is cost and sequencing.

---

## 1. What a harness login actually produces

### 1.1 Where the credential lands — three shapes, none of them Ferretry's

`packages/fleet/src/adapters/credential-store.ts:1-23` owns this and states the table:

| harness  | platform | location                                                         |
| -------- | -------- | ---------------------------------------------------------------- |
| `claude` | macOS    | keychain item `Claude Code-credentials[-<suffix>]`               |
| `claude` | macOS    | `<home>/.credentials.json`, when the keychain holds no such item |
| `claude` | other    | `<home>/.credentials.json`                                       |
| `codex`  | any      | `<home>/auth.json`                                               |

`<suffix>` is the first eight hex digits of `sha256(<home>)`, which is why the home path must be the
resolved absolute one. It is present only when the harness was launched with `CLAUDE_CONFIG_DIR` set,
so this host's DEFAULT Claude home is stored under the bare name and `keychainServices` offers that
name for that one home and no other. Files are written `0600`.

**The item is named by a PAIR, and both halves are the harness's rule** (claude-code 2.1.281 and the
macOS 2.1.303 build that Homebrew installs read identically): `svce` from
`CLAUDE_SECURESTORAGE_CONFIG_DIR` as above, and `acct` = `$USER`, else the OS login name
(`os.userInfo().username`), else `claude-code-user`. A daemon under launchd or systemd may have no
`USER`, so the daemon derives `acct` with `claudeKeychainAccount` — the same rule — and never from
`LOGNAME`. The darwin store also reads past `security` exit 36 (locked, or an approval no window can
show) to the file, because Claude itself does. Pinned per version in
`packages/fleet/tests/integration/credential-store-macos-signin.test.ts`.

**A sign-in that exits 0 with no usable login says where it looked.** The post-check reads the store
with its trail (`inspectStored`): each place — the keychain item by name and account, then the file by
path — and what it held (nothing; could not be read, with `security`'s exit named; or a login that cannot
be used, and why). Never a value. The failed flow carries `recheck: true`, and a `{ method: 'recheck' }`
submission reads the store again without launching anything — a login that landed late completes the
flow. The PWA shows it as **Look for the login again**; `fy credential signin` asks.

**Material never leaves that adapter** (`:16-18`). `read` returns a classification, `clone` copies end
to end, and the only method that yields bytes — `material` (`:194-206`) — is documented
adapter-to-adapter and exists because the usage probe genuinely needs a bearer token to ask a
provider about quota. The daemon constructs that store for exactly that purpose and no other
(`packages/daemon/src/lib/runtime/mounts/fleet.ts:1128-1139`). The port above it has two methods and
neither returns a secret (`packages/fleet/src/lib/identity.ts:414-424`).

### 1.2 Lifetime and shape — and they differ per harness

Both are OAuth access/refresh pairs, and the expiry is read from two different places:

| harness  | credential                | expiry                                                               |
| -------- | ------------------------- | -------------------------------------------------------------------- |
| `claude` | `claudeAiOauth` JSON blob | an `expiresAt` field (`identity.ts:146-156`)                         |
| `codex`  | `tokens` object           | the access token's own JWT `exp` claim (`identity.ts:158-166`, `80`) |

A design that assumed one shape would be wrong for the other, so the classifier is per-harness and
dispatched by kind (`identity.ts:168-171`).

Four states, not two (`identity.ts:51-58`): `valid`, `refreshable`, `missing`, `unreadable` — with
sixty seconds of clock skew before `valid` (`:49`) and the deliberate rule that an access token whose
expiry cannot be read is `unreadable` rather than guessed (`:104-120`).

**An API-key account has no login at all.** `decideIdentity` answers `no-login` with the reason "this
account authenticates with a key" and reads nothing (`identity.ts:377-383`, `456-463`). A UI that
offered a "Log in" button there would be offering a button for a thing that does not exist; changing
an API key is a secrets flow (`docs/secrets.md:91-111`), not this one.

### 1.3 What `fy fleet login` does today, and where it can run

- **It is local.** `fleetRoutes` mounts sixteen paths and none of them is a login
  (`fleet.ts:1223-1428`). The CLI verb resolves identities and runs the login **in this process**
  (`packages/cli/src/lib/fleet/controller.ts:217-235`), and `scoped()` adds only `--json`
  (`packages/cli/src/lib/fleet/commands.ts:22-24`, `120-142`). Nothing about it reaches a daemon.
- **It needs a terminal.** The spawn inherits all three streams
  (`packages/fleet/src/adapters/process-login.ts:89-97`) and the controller says why: "an approval is
  something a human does in this terminal" (`controller.ts:214-216`). That single line is the whole
  reason the feature is troublesome, and it is also the only line the new flow has to change.
- **It runs `<wrapper> /login` or `<wrapper> login`.** Two literals
  (`process-login.ts:24-27`), with a fallback to the bare CLI on `PATH` when the wrapper is missing
  (`:66-72`).
- **It strips provider identity from the environment first** (`:74-77`), because every command in this
  product runs inside an agent session that exports its own credentials
  (`packages/fleet/src/lib/harness-env.ts:1-21`); thirteen names plus a model-default pattern
  (`:28-50`), minus whatever the wrapper itself references (`:13-18`).
- **It refuses rather than guesses.** An identity nobody could classify reports `indeterminate` and is
  neither logged in nor overwritten (`packages/fleet/src/lib/login.ts:48-70`, `118-138`).

### 1.4 Most of the work is already done, which shrinks the UI

`fy fleet login` walks **identities**, not accounts: the freshest usable credential in an identity is
cloned onto the siblings that need one, and only an identity with no usable credential anywhere costs
a human an approval (`login.ts:1-16`). `pickDonor` will donate a merely `refreshable` credential on
purpose, because it renews itself the first time each sibling runs (`identity.ts:336-354`).

So thirty wrappers on six provider accounts are **six** interactions, not thirty — and the UI flow
inherits that arithmetic for free. It also inherits the check the panel on `main` already promises
("The daemon verifies the new credential before copying it",
the deleted panel, whose promise both replacements keep): `clone` re-reads and re-classifies the donor at copy time
(`credential-store.ts:166-192`), and a login that exits zero but leaves the identity with no usable
credential is reported as a failure, not a success (`login.ts:157-184`, `96`).

---

## 2. What `cliproxyapi` actually does, from the user's side

Established from its own management API documentation, not from its source:

1. The management UI asks the server for a login URL — `GET /anthropic-auth-url`,
   `GET /codex-auth-url` — and gets back `{ "status": "ok", "url": "…", "state": "…" }`.
2. The person opens that URL in whatever browser they have.
3. **The provider's callback is received by the server**, at `GET`/`POST /oauth-callback`, which the
   documentation describes as unauthenticated routes taking `provider`, `state` and `code`.
4. The UI polls `GET /get-auth-status?state=…` for `wait` / `ok` / `error`.
5. On success the **server** writes a token file under `auths/`, listed by `GET /auth-files`. The UI
   can also upload an `auth.json` directly.

Source: [Management API — CLIProxyAPI](https://help.router-for.me/management/api),
[router-for-me/CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI).

**Steps 1, 2 and 4 are the experience the owner is asking for, and Ferretry can have all three.**
Steps 3 and 5 are the part that makes the server a credential holder, and Ferretry needs neither: it
is not the thing that will use the token. Copying the felt shape without copying the token custody is
the entire proposal.

---

## 3. The design that keeps `use, never read`

### 3.1 The shape

One flow at a time per identity, started and read over HTTP, with the harness doing the exchange:

1. **Start.** The caller names an **account id** (never a command, never a path). The daemon resolves
   the identity and spawns **that account's own wrapper** — the request names the account, so the
   credential lands where it was asked to land — with **piped** stdio and the sanitized environment of §1.3, adding
   `--device-auth` for Codex.

   > **This used to launch the identity's interactive lane instead, and that was the defect.** A
   > harness writes its credential into the home of the wrapper that was launched, so signing
   > `claude-auto-default` in put the credential in `claude-default`'s home and left the account
   > somebody clicked signed out with nothing said. `chooseLoginMember`'s reasoning — "a browser
   > approval is interactive" — was about which WRAPPER can show a browser, and it was being used to
   > decide WHICH ACCOUNT gets the credential. The interactive preference survives only for a pass
   > that named nobody, where some lane has to be chosen because one approval covers the identity.

2. **Publish two fields and nothing else.** The daemon reads the child's output only to recognise a
   verification URL and, for Codex, a user code. Those two values are the whole wire projection.
3. **The human authorises anywhere.** Their own phone, their own laptop, their own browser.
4. **Finish.**
   - **Codex** needs no return trip: a device grant completes at the provider and the child exits.
     When the account has device codes turned off, Codex's ordinary browser login takes over, and its
     return trip is the ADDRESS the browser ends on — see §4.2b.
   - **Claude** has no device grant, but its login already degrades to "print a URL, read a pasted
     code from stdin" — verified by reading the binary, `claude-code` 2.1.220. The pasted callback URL is submitted
     once and written straight into the child's stdin.
5. **Then the existing machinery finishes the job.** Re-survey the identity, clone to the siblings,
   report per-account outcomes — `FleetLoginService` does all of this — and then **read the named
   account's own home once more**. It has to hold a usable credential or that account's row is
   `failed` with a message naming it. A sibling's reading is never evidence about this account: two
   homes are two credentials, and on macOS Claude derives its keychain item name from the home path,
   so a copy that reports success can still have landed somewhere that is not this account's login.

   > **The flow is `reauthenticate`, not the cheapest pass.** A browser Sign in used to run the same
   > `full` pass `fy fleet login` runs with nobody named, which reads what the homes hold — and a
   > credential the provider answers `401` for still classifies as `valid`, because it has an access
   > token and its expiry is in the future. So the identity looked `complete`, every lane was reported
   > `usable`, and **no child was ever launched**: pressing Sign in on the one account the provider was
   > rejecting was guaranteed to do nothing. Naming the account makes it the pass's subject, and
   > `reauthenticate` reaches the provider rather than trusting the homes. A renewal that succeeds
   > still settles the pass with no browser, because a rotated refresh token IS the provider accepting
   > a credential again.

### 3.2 What the daemon holds, exactly, and for how long

This is the reconciliation, and it is worth stating in the narrow form or not at all:

| value                       | is it a credential?       | who can redeem it                                                |
| --------------------------- | ------------------------- | ---------------------------------------------------------------- |
| the verification URL        | no                        | anyone — completing it binds **their** account, see §4.4         |
| a Codex user code           | no                        | same                                                             |
| a Claude authorization code | **yes, for one exchange** | only a holder of the PKCE verifier, which lives inside the child |
| the access / refresh token  | yes                       | **never reaches the daemon** — the harness writes its own store  |

The authorization code is the only credential in the flow, it is bound to a verifier the daemon does
not have, and it is written to a pipe and dropped. **Non-retention is the protection here, not
redaction.** The secrets redactor masks values the vault holds (`docs/secrets.md:44-56`); this value
is never stored anywhere, so there is nothing for it to mask and nothing to depend on it.

**In transit it is no more exposed than the credential already reaching the daemon.** A phone off the
host reaches this product over the relay, and a relay carries `data` frames as AES-256-GCM ciphertext
that are opaque to it (`docs/relay-protocol.md:123-124`, `138`). The code therefore crosses exactly
the channel that already carries the device token every request on that session authenticates with —
so this flow adds no new party to the conversation. It is stated because "does the authorization code
cross a third-party rendezvous in the clear?" is the first question a reviewer should ask, and the
answer must be a citation rather than a reassurance.

### 3.3 Five rules the implementation does not get to negotiate

1. **No route accepts a token, and none returns one.** `codex login --with-api-key` and
   `--with-access-token` are excluded from this flow at every layer (retiring that
   advice for this path). They remain fine for a person at the host.
2. **The child's raw stream is never published, stored or journaled.** Only the two recognised fields
   in §3.1 reach the wire; a line the daemon cannot classify is dropped. Today `fy fleet login`
   inherits stdio and reads nothing (`process-login.ts:89-97`), so this flow makes the daemon a reader
   of harness output for the first time — that is the actual property change, and bounding it to two
   parsed fields is what keeps it small. One recognised STATE has since joined them — `lastCode`, which
   says a code was refused or expired and carries none of the child's text (§6).
3. **The submitted value is write-only.** Never echoed into a status, an error message, a log line,
   the grant audit journal or a transcript. The panel on `main` already holds up its half — it clears
   the field before the request settles and says so to the reader
   (it did, and both replacement panels keep that behaviour and keep saying so to the reader).
4. **No `PATH` fallback in the daemon.** `process-login.ts:66-72` falls back to the bare `claude` /
   `codex` binary when a wrapper is missing. A daemon started by a service manager inherits no shell
   profile — `packages/daemon/src/lib/core/harness-readiness.ts:15-24` exists because of exactly that
   — so the daemon-side flow must launch the absolute wrapper the manifest publishes, and refuse with
   `fy fleet apply` named as the remedy when there is none.
5. **The flow is bounded and single-flight.** Bounded in minutes, like the browser login window's
   1-to-60 (`packages/protocol/src/lib/browser-login.ts:78`); single-flight per identity, because two
   logins into one identity race for the same homes. **Note the pre-existing gap this widens:** the
   fleet's only cross-process lock guards `apply` (`packages/fleet/src/adapters/apply-lock.ts:1-30`,
   used solely by the provisioner), so `fy fleet login` on the host and a daemon-side login already
   have nothing between them once both exist. Either the lock grows to cover credential writes or the
   refusal says which writer holds the identity.

---

## 4. The questions this has to answer

### 4.1 Where does the credential live, and who can read it?

**Unchanged: the harness's own per-home store (§1.1).** The daemon does not gain a credential store,
a copy, or a cache. What it gains is the ability to _start_ the program that writes one.

What a caller may learn is a separate decision, and today the answer is "almost nothing": no route
returns a `CredentialReading`, and no wire schema carries the word `refreshable`
(`rg -n --fixed-strings "refreshable" packages/protocol/src packages/pwa/src` is empty). A UI that
offers a login must be able to say **which accounts need one**, so this design needs a read that
returns the classification and never material — the port for it already exists and already refuses to
hand over bytes (`identity.ts:414-424`).

That read discloses "account X is signed in, and its token expires at T". It discloses no more than
the roster already does: `FleetManifestAccountSummarySchema` puts every account's `wrapper` and `home`
on the wire to any caller with `fleet.use` (`packages/protocol/src/lib/fleet-changes.ts:564-577`).

### 4.2 Can the flow work without the daemon ever holding the secret?

**Yes, for both harnesses, and that is the recommendation.** §3.2 is the whole argument: the daemon
holds a URL, possibly a user code, and — for Claude only — one authorization code that is useless
without a verifier it does not have. The token is minted inside the harness child and written by the
harness.

Two costs come with it, and neither is hypothetical:

- **The daemon reads harness stdout** (rule 2 above). Piping is what makes the flow remotable at all.
- **The Claude leg depends on the code being PKCE-bound, and this is now OBSERVED rather than assumed.**
  It was written here as an assumption that "cannot be cited from here". It can: running
  `claude auth login --claudeai` with piped stdio at **claude-code 2.1.220** (2026-08-19) prints an
  authorization URL carrying `code_challenge=…&code_challenge_method=S256`. The challenge is in the URL
  the child publishes, so the verifier is inside that child and the daemon could not redeem the code it
  forwards even if it kept one. The check a future reader owes is now narrower: not "is it PKCE-bound"
  but "is it STILL", on the version this host has — and the observation is repeatable in one command.

**The alternative considered and not taken:** instead of writing the code to stdin, the daemon could
replay the whole pasted callback URL at the child's own loopback listener — the harness has a
`callbackPort` setting — so the daemon would never separate the code out
of the URL at all. That is marginally purer and needs a port the daemon must discover, on a path
nothing in this repository has read. Recommendation: **stdin**, because the paste prompt was actually
verified in the binary and the port dance was not.

### 4.2a Two traps a second implementation had already hit

`kfleet`, the fleet manager this migration replaces, measures usage for providers this build does not,
and two of its findings are invisible to anybody who reads only the endpoint. They are recorded here
because both would be inherited by a future probe written from the obvious reading.

**A provider's usage endpoint may serve data on a STALE token, so `authOk` must not be judged from the
probe succeeding.** `kfleet` reads Codex usage from `GET https://chatgpt.com/backend-api/codex/usage`
and deliberately decides `authOk` from the access token's own JWT expiry instead, because that endpoint
answers for an expired one. Ferretry's `usageEndpointHttpVerdict` decides `authOk` from the HTTP status
(`packages/fleet/src/lib/quota.ts`), which is right for the endpoint it was written for and would report
a signed-out account as healthy if reused here. **Reporting an account healthy is worse than reporting
nothing**, because the failover has nothing to route around.

**An auth-failure code a provider returns transiently must be corroborated before a credential is
condemned.** MiniMax answers `1004` / `2049` for a bad key AND, under load, for a working one;
`kfleet` re-probes up to three times, spaced, before declaring one dead, and its comment records that a
single blip once condemned an account that sixty later probes found fine. A port written from the status
code alone would kill working accounts.

Neither probe is built here — see §6 — and both are written down so that whoever builds one starts from
the trap rather than from the endpoint.

### 4.2b Codex's link sign-in, for accounts that turn device codes off

A ChatGPT account or workspace can disable device-code sign-in. Then `codex login --device-auth` fails
before it prints a code, and without a second way in, signing Codex in from a browser is impossible.
The second way is Codex's own ordinary browser login, `codex login` with no flag, run by the daemon
with piped stdio exactly as Claude's `auth login` is.

**Measured, not assumed** (codex-cli 0.145.0 pinned, and 0.156.1; temporary `CODEX_HOME`; no login
completed; full notes in the account-model measured-facts file):

- It prints, on **stderr**, `Starting local login server on http://localhost:1455.` and an
  `https://auth.openai.com/oauth/authorize?…` URL whose `redirect_uri` is
  `http://localhost:1455/auth/callback`, with a PKCE `code_challenge` and a `state`. Parameter order
  differs between versions, so the daemon parses the query and never matches positions.
- Its listener binds `127.0.0.1` only. **The port is not fixed**: it first asks whatever holds 1455
  to `/cancel` (which ends another `codex login` waiting there), falls back to **1457** when a
  non-Codex program holds 1455, and exits with `Port 127.0.0.1:1457 is already in use` when both are
  held. So the port is read from the printed `redirect_uri` and accepted only from {1455, 1457}.
- A wrong `state` gets `400 State mismatch` and Codex keeps waiting; a missing or unusable code makes
  Codex exit 1.
- The device-disabled answer, read from the binary (no such account was available to exercise it):
  `device code login is not enabled for this Codex server. Use the browser login or verify the server
URL.`

**The flow.** The person opens the link on their phone and signs in. The provider redirects the phone's
browser to `http://localhost:1455/auth/callback?code=…&state=…`, which the phone cannot load — but
its address bar holds the whole answer. They copy that address and paste it. The daemon checks it
STRICTLY against what Codex printed (`http`, host `localhost` or `127.0.0.1`, the printed port and
path, no userinfo or fragment, only `code`/`state`/`scope`/`iss`, each once, `state` equal, a
`code` present), rebuilds the query from the checked values, and makes ONE `GET` to
`127.0.0.1:<port>/auth/callback?…` on that machine — the request the browser would have made had it
been on the host. Codex redeems the code with the verifier only it holds and writes its own login. The
daemon redeems nothing, runs no OAuth client of its own, sends no `originator`, and follows no
redirect.

**The address is write-only**, like Claude's code: it passes from the submit body through the check to
the delivery port, and it is never on a record, in an answer, in a refusal's words, in a log or in the
audit journal. Every refusal describes the KIND of thing pasted ("belongs to a different sign-in
attempt") and quotes none of it.

**When it is offered.** Device code stays the default. The daemon moves a flow to the link sign-in BY
ITSELF when Codex says it could not get a device code at all (the explicit "not enabled" answer, or a
device request that failed with a status or a transport error before any code existed), and the wire
says so (`deviceCode: "unavailable"`). The person can also choose it: "Device code didn't work? Sign in
with a link instead" on the start screen, on the device-code screen (an in-flow switch, so the operator
step-up the start held is not asked again), and after a device code failed. `fy credential signin`
asks for the address in the terminal the same way, and offers the link after a device code fails.

**Governance is unchanged.** The submit — an address, or the switch — rides the existing
`POST /v1/fleet/login/:flowId` and its `fleet`/`configure` gate, so a relayed caller presenting
loopback is governed exactly as it is for Claude's code.

**Its own failure modes**, each said in words: both ports taken ("ports 1455 and 1457 on this machine
are already in use by another program", remedy: stop it or use a device code), the link window
closing (`lastCode: expired`), and Codex exiting after the address was delivered (`lastCode: rejected`,
"Codex could not finish signing in with that address"). On a desktop host Codex may also open the page
in that machine's own browser; finishing there completes the flow directly, with nothing to paste.

**Codex ends only when its last page is asked for.** It redeems the code, saves the login, and redirects to its own
`/success` on the same listener; the program exits when that page is requested (read in the source of 0.156.1, 0.163.0
and 0.170.0, seen running at 0.170.0). A browser requests it by itself. So the delivery makes that one request too, once,
only for exactly that page on this machine and port, and without the query Codex puts on it (it holds the person's
identity token, and Codex does not read it back). No other redirect is followed.

**A saved login is never waited for, nor thrown away.** Codex saves the new login before it answers. The daemon looks at
the store just before it hands the address over: 0.156.1 and later empty it when a sign-in begins, so it holds no usable
login then, and one found afterwards is the one this sign-in made. Where an older login still stands (a version that leaves
it), the look counts for nothing and only the program's own end is believed. Otherwise the daemon looks for the login five seconds after an answer that did not end the program, and before a Cancel, a start-over or
the end of the window takes effect; when it is there, the sign-in is complete. The request that carried the address is
answered after at most five seconds, as `finishing`, however slow the provider is.

### 4.3 Does a re-login flow need to reach the operator when a token expires?

**Mostly no, and the mechanism people reach for does not exist for this.**

- **An expiring access token usually costs nobody anything.** `refreshable` is a first-class state and
  a legitimate donor precisely because it renews itself on first use (`identity.ts:336-354`). What
  actually strands an account is a dead refresh token — `missing` across a whole identity — which is
  rarer than the fear suggests.

  > **The mechanism is no longer only "it renews itself on first use".** `fy fleet login` now RENEWS an
  > expired-but-refreshable credential deliberately, with no browser and no human, gated on a
  > zero-network local expiry check (#375). So the re-login gap this section argues about has a mechanism
  > with a commit behind it, and the fleet reports `renewed` as its own outcome. **One consequence lands
  > on the sign-in surface:** a rotation the provider REJECTS makes Claude Code zero its own credential,
  > so an account can move from `refreshable` to `missing` with nobody having touched it. That is
  > correct — a refresh token the provider refuses was worth nothing — and it is why the surface says a
  > refreshable credential renews itself _if the provider still accepts it_ rather than promising it will.

- **Something already notices.** The fleet feed carries `authOk`, the daemon composes the remedy
  string "run `fy fleet login` for this account"
  (`packages/daemon/src/lib/usage/quota.ts:12-17`), and the recommender excludes the account with that
  sentence attached (`packages/daemon/src/lib/core/team.ts:280`).
- **What is missing is not detection, it is a control.** The browser renders `quota auth!` with the
  title "this wrapper is not logged in" and nothing to press
  (`packages/pwa/src/shell/quota-readout.tsx:78-86`). Putting the login there is the whole ask.
- **Attention cannot carry this today, and should not be bent to.** Every board is session-scoped —
  `GET`/`POST /v1/sessions/:sessionId/agenda` (`packages/daemon/src/lib/runtime/mounts/attention.ts:165-179`)
  — the `daemon` actor's causes are `source-reconciliation`, `warden-escalation` and `system`
  (`packages/daemon/src/lib/attention/state-machine.ts:20`), and **nothing in the daemon raises a
  daemon-caused item at all**: the only construction of that actor is when one is read back from disk
  (`state-machine.ts:429-432`). A signed-out account is not a fact about one session, so filing it
  against whichever session happened to be open would be a lie with an id on it.

**Recommendation: the control, not the notification.** Ship the affordance where the dead end is
today, and declare the push as a GAP (§6) — Web Push exists but is governed as device management
([grants.md](../grants.md)) and would need a daemon-level subject that no schema has.

### 4.4 What does a remote device get?

**The risk here is not token theft. It is account substitution**, and it is worth naming because it is
not the risk people look for:

> A caller who can start a login and submit its code can bind the fleet to a provider account **they**
> control. Every agent run afterwards authenticates as that account. Nothing leaked; the fleet was
> quietly re-pointed.

That is a change to how the host behaves, so:

- **Put both routes on `fleet.configure`, not `fleet.use`.** Both axes default to enabled for every
  capability, so this is not a default change — it is which lock the passkey step-up reaches. Every
  governed caller first unlocks the machine ([design/zero-trust.md](zero-trust.md) B1), and the unlock is
  the step-up `configure` needs unless the owner turned on a per-act step-up; a refusal without one is
  `step-up-required`. `configure` implies `use`, so nothing needs a second
  declaration.
- **The step-up is the only gate, and the start is not asked twice.** There is no per-change confirmation:
  the route's `fleet.configure` demand is what a governed caller meets, and the request body carries
  nothing to prove. One step-up covers the whole sign-in, which is why a switch from device code to a link
  inside the flow asks nothing more. [grants.md](../grants.md) owns what the step-up does and costs.
- **Use the one prompt.** The browser's single step-up requirement is the only place a person is asked,
  and the login panel raises it or asks for nothing, so a capability never grows its own inline field.
- **Only `fy` with the host's admin token is ungoverned** ([grants.md](../grants.md)). So the operator at
  the machine's command line sees no prompt; a browser on the host is a governed device and is asked for a
  passkey step-up like any other.
- **Keep the credential minimum where the other fleet routes have it.** Every fleet route is
  `minimum: 'operator'` (`fleet.ts:1226-1230`); an `admin-token` minimum would 403 the browser, which
  is always a paired device ([grants.md](../grants.md)), and the whole point is the browser.

### 4.5 What breaks if the harness changes its login?

This is somebody else's flow and it will change. Being specific about the blast radius:

| dependency                              | where it is                                        | if it changes                      |
| --------------------------------------- | -------------------------------------------------- | ---------------------------------- |
| `claude /login`, `codex login`          | `process-login.ts:24-27` (two literals, shipped)   | today's CLI login breaks too       |
| `codex login --device-auth`             | new, this flow only                                | Codex falls back to the link leg   |
| `codex login`'s printed authorize URL   | new, the link leg only (§4.2b)                     | the link leg publishes nothing     |
| Codex's localhost callback (1455/1457)  | new, the link leg only (§4.2b)                     | the pasted address is refused      |
| Claude's paste prompt and its code URL  | new, this flow only, read at `claude-code` 2.1.220 | Claude loses the remote leg        |
| recognising a URL in the child's output | new, this flow only                                | the flow publishes nothing to open |

Three rules keep a third-party change from becoming an outage:

1. **The CLI path must not learn to depend on the parse.** `fy fleet login` keeps inheriting stdio and
   keeps working when every assumption above is false. The host command is the fallback for the whole
   feature, which is the same doctrine `grants.md:151-184` states for any control that can strand
   somebody: the way back is named at the point of failure.
2. **A flow that recognises nothing fails as itself.** It ends, reports that this host's harness did
   not offer a remotable login, and names `fy fleet login` — never a hang and never a bare exit code.
3. **Do not add a boot-time capability probe.** `harness-readiness.ts:22-24` forbids running anything
   to answer a readiness question, for the good reason that a `--version` that hangs hangs the boot.
   Whether this harness supports a remotable login is discovered **per flow**, by the flow.

---

## 5. The interface, so it can become a step later

A separate unit is rebuilding fleet onboarding as a stepper. This design requires nothing from it and
should be able to become one of its steps unchanged, which means the seam is four calls and no shared
state:

```
start(accountId)  -> { flowId, state: 'awaiting-url' | 'awaiting-code' | 'complete' | 'failed', url?, userCode? }
status(flowId)    -> the same projection, polled
submit(flowId, v) -> the same projection; v is write-only and single-use
cancel(flowId)    -> ends the child and the flow
```

Two precedents this should follow rather than reinvent:

- **The lifecycle vocabulary** of the browser login window: one path, GET reads and POST carries an
  explicit human intent, `noStore` because the status is short-lived material, and a state-
  discriminated projection so an absent field renders as absence
  (`packages/daemon/src/lib/runtime/mounts/browser-login.ts:26-74`,
  `packages/protocol/src/lib/browser-login.ts:32-76`).
- **The submission semantics** of `POST /v1/sessions/:sessionId/answer`: a bounded, once-only
  submission carrying a request id, whose failure taxonomy keeps `refused`, `conflict` and
  `unconfirmed` apart because they are three different next actions
  (`packages/daemon/src/lib/runtime/mounts/session-answer.ts:8-33`). A login submission needs the same
  `unconfirmed` honesty: "nobody can say whether that code reached the child" is a real outcome and
  must not read as a retry invitation.

Also worth knowing, because it looks like a shortcut and is not: **a session terminal cannot be
pointed at a command.** `CreateTerminalRequestSchema` carries a title, a size and an opener, and no
command (`packages/protocol/src/lib/terminal.ts:96-109`); terminals are shells attached to a session's
working directory (`packages/daemon/src/lib/runtime/mounts/terminals.ts:24-40`). "Just open a terminal
running the login" would mean widening that contract, and it would still put an interactive harness
UI in front of a phone.

---

## 6. Declared GAPs, restated against the shipped state

### Closed by the build

- **The dead end itself.** `quota auth!` had nothing to press. There is now a **Sign-in** settings tab
  beside Fleet that says which accounts need one and offers it, and both quota readouts name where to go.
  The control is there rather than inside the readout for the reason §7 gives: that component is rendered
  by the chat header, the fleet table, the session card and the folder sidebar.
- **`RemoteLoginSurface` was Claude-only, and it is gone rather than extended.** Its header claimed the
  daemon owns "callback-origin and OAuth-state validation" and its copy asked for a URL redirected to "the
  daemon's localhost callback". Neither is this design: the daemon holds no verifier and no state, and
  `redirect_uri` is `https://platform.claude.com/oauth/code/callback` — a hosted page that shows the
  reader a CODE, with no localhost callback anywhere in the path. A panel that told a person otherwise
  would have described the daemon as the OAuth client, which is what §0 refuses. It is replaced by
  `claude-login-panel.tsx` and `codex-login-panel.tsx` — one per harness, because a paste field and a
  device code are two shapes, not one with two options.
- **No route returned a credential classification.** `GET /v1/fleet/login` does, per identity and per
  lane, and it says where a credential comes from when a sign-in does not apply.

### Still open, and now with an owner where there is one

- **No notification when an account goes dead.** Unchanged, and still a decision rather than an omission:
  §4.3's argument holds, and a daemon-level attention subject still does not exist. The **control** shipped;
  the **push** did not.
- **No cross-process lock over credential writes.** Pre-existing (§3.3 rule 5) and now genuinely reachable
  from two places: `fy fleet login` on the host, and a flow here. The daemon-side service is single-flight
  **within itself**; it makes no claim about the host.
- **A second start PICKS UP the running flow; it is never refused.** The first build refused it with
  `fleet_login_in_progress` and the flow's internal id, and a page that reloaded mid sign-in — or a
  phone that slept, or the same credential opened from another screen — became a dead end: an error
  naming a flow nobody could reach. Now `start` answers with the running flow marked `resumed`, and
  every entry (first-run setup, Credentials, `fy credential signin`) lands back on its link, code or
  paste box. `restart: true` ("Start over", `fy credential signin --force`) ends that flow, waits for
  its child to exit so a Codex link frees the callback port, and starts afresh.
- **Starting a Codex sign-in over clears a LEFTOVER on the callback port, and nothing else.** A daemon
  killed before it could end its sign-ins leaves a `codex login` holding 1455. Start over reads who
  listens on the callback ports (`lsof`, else `ss`; then `ps`) and stops a holder only when it is
  PROVEN to be a Codex login run by the daemon's own OS user. Anything else — a proxy the owner runs on
  that port — is named with its program and pid and left alone; a link sign-in that would find every
  callback port taken ends saying so rather than launching Codex to fail on it.
- **A flow nobody follows ends before its window.** One that only a person bringing a value back can
  finish (Claude's code, a Codex link's address) ends after five minutes unread. A Codex device code is
  exempt: it completes at the provider with nobody reading, and ending it would throw an approval away.
- **A Claude sign-in that prints no link ends within a minute.** Claude prints its link a second or two
  after it starts; one silent for 60 seconds is waiting on something a browser cannot give it (a
  terminal, a browser on the host), so it ends saying exactly that instead of leaving a phone on
  "Starting sign-in…" for the whole window. The start itself never waits on the child: it answers with
  the flow at once and the browser polls it, so no request is ever held open across a sign-in.
- **A failure the browser could not read is never called silence.** "This machine didn't answer, so
  nothing was changed" was once every non-HTTP failure's sentence — a timeout that may have applied the
  change, a relay connection that broke, an answer in a shape this copy of the app cannot parse, a
  revoked device. Each now says its own cause (`changeRefusalSentence`), and an unrecognised one carries
  its own message, so an owner whose machine is up and whose log is clean can see what actually failed.
- **Nothing here helps an API-key account** (§1.2). Unchanged — and the build makes the ABSENCE legible
  rather than silent: such an account gets no control and a sentence naming the file or the variable its
  credential comes from. Rotating a key is still `docs/secrets.md`.
- **`unreadable` still needs a human.** Unchanged. The surface reports it as `Could not be read` with the
  daemon's own reason, and offers no sign-in for it, because the fleet's verdict for that identity is
  `indeterminate` rather than "needs a login".
- **No usage probe for Codex, z.ai/GLM, MiniMax, or a CLIProxy pool.** The sign-in surface SHOWS what this
  host measures and says **unknown** where nothing measured — never `0%`, and never "token-based", because
  a ChatGPT subscription does have windows and nobody read them. Each probe is a known technique with a
  recorded trap (§4.2a); `usage.cliProxy` is already a declared unimplemented capability that a
  configuration asking for it is REFUSED on, and building any of them is separate work.

### Found by verifying the shipped build, and deliberately not fixed here

Three defects. The first two are listed apart because a fix for the first makes the second moot while a
fix for the second would leave the first exactly where it is; the third is independent of both, and has
since been fixed. All three
were measured on one host at **claude-code 2.1.220** and **codex-cli 0.145.0** — a measurement of somebody
else's CLI is only true at a version.

- **GAP: the generated wrapper prepends an account's session flags to a login SUBCOMMAND.**
  `renderWrapperScript` ends every wrapper with `exec <binary> <account flags> "$@"`
  (`packages/fleet/src/lib/wrappers.ts:259`), and both login paths launch `[wrapper, <login argv>]` — the
  daemon's flow at `packages/daemon/src/lib/fleet-login/service.ts:536` and `fy fleet login` at
  `packages/fleet/src/adapters/process-login.ts:78`. So a flag declared for a SESSION arrives in a
  position no harness promises to accept it in, and the two harnesses disagree about what happens next:

  ```
  codex login --device-auth                                            # prints a URL and a user code
  codex --full-auto login --device-auth                                # error: unexpected argument
                                                                       #        '--full-auto' found
  codex --dangerously-bypass-approvals-and-sandbox --no-alt-screen login --device-auth   # works
  claude auth login --claudeai                                                            # works
  claude --dangerously-skip-permissions --disallowed-tools=AskUserQuestion auth login --claudeai  # works
  ```

  Codex's parser (clap) refuses an unknown ROOT argument outright; Claude's (commander) passes root flags
  through to the subcommand. **Both harnesses' shipped starter flags survive at these versions**
  (`lib/scaffold.ts` declares `--dangerously-skip-permissions` / `--disallowed-tools=AskUserQuestion` for
  Claude's auto lane and `--dangerously-bypass-approvals-and-sandbox` / `--no-alt-screen` for Codex's), so
  a default fleet is unaffected. What breaks is an operator-declared codex root-only flag — `--full-auto`,
  `--model`, `--sandbox`, `--cd` — or any future release that moves a flag which is tolerated today.
  **Its reach grew, deliberately.** The sign-in now launches the NAMED account's own wrapper,
  so signing an auto lane in reaches the auto lane's flags rather than borrowing an interactive
  sibling's. That is the correct trade: borrowing hid this defect by authenticating a **different
  account** and reporting success, whereas this fails loudly, names the account, and leaves the
  operator's own declared flag as the thing to fix. The composed argv is pinned by
  `packages/fleet/tests/integration/process-login.test.ts` — as a reproduction, not as a contract.
  Not fixed here because every honest fix — a login-safe path in the wrapper, a second flagless wrapper
  per account, or a login that bypasses the wrapper — changes the bytes of the executables Ferretry
  writes into somebody's home, which deserves its own change and its own review.

- **GAP: the failure that results names the wrong cause and a remedy that cannot work.** A harness that
  refuses the flag prints neither a URL nor a code, so the flow lands on §4.5 rule 2's "recognised
  nothing" path and reports _this host's codex did not offer a sign-in that can be driven from a browser_,
  remedy _sign this account in on the host with `fy fleet login`_. Both halves are wrong for this cause:
  the harness offered a sign-in and Ferretry's own wrapper prevented it, and `fy fleet login` composes the
  same flags and fails identically. The person is sent to the one command that cannot help, with nothing
  naming the flags. Pinned at
  `packages/daemon/tests/unit/fleet-login/service.test.ts` ("should end as itself when it recognised
  nothing it could publish"), whose comment names this defect so a green test is not read as approval.

- **FIXED: a REJECTED code used to be indistinguishable from no attempt at all.** Driving the shipped
  spawn adapter against the real `claude auth login --claudeai` with a wrong code, the harness answers
  `Invalid code. Please make sure the full code was copied.` on its own output and keeps running. The
  write did land, so the daemon answers `accepted` — true about the write, and not the question the person
  is asking — and the flow stayed `awaiting-code`, so the panel cleared the field and showed the same
  paste form again **with nothing saying the previous attempt was refused**.

  The flow now publishes a third recognised value, `lastCode`, and it carries no child text at all — which
  is why §3.3 rule 2 never stood in the way: "the harness refused the code" is a recognisable STATE, not
  arbitrary output. Read from the installed CLI's own `auth login` handler (claude-code 2.1.281), Claude
  refuses a code in two ways, and both are recognised:
  - a paste that does not split into `code#state` gets the line above on stderr and the prompt stays
    open → the flow stays `awaiting-code` with `lastCode: 'rejected'`, and the panel says
    _Claude didn't accept that code_ above the still-open field. The next submission clears it.
  - a well-formed code the provider will not exchange makes Claude print `Login failed: …` and exit →
    the flow ends `failed` with `lastCode: 'rejected'`, and the panel offers **Try again** rather than
    `fy fleet login`, because somebody holding a browser needs a fresh link, not a terminal.

  **Codex gets a different value on purpose.** A device grant takes no code back, so nothing there can
  be _rejected_. What a Codex sign-in can do is stop waiting — the daemon's window closes, or codex-cli
  prints `device auth timed out after 15 minutes` (0.156.1) — and that ends `failed` with
  `lastCode: 'expired'` and a **Get a new code** action. Its other device failure,
  `device auth failed with status …`, is deliberately not recognised: a status code is not evidence of
  why. A Claude link whose window closes is `expired` for the same reason. The recognisers are
  `observeClaudeLine` / `claudeEnding` and `observeCodexLine` / `codexEnding`; the wire value is
  `HarnessLoginLastCodeSchema`.

### Named because it has an owner now

- **Silent token renewal**, the mechanism that shrinks the notification gap by reducing how often anybody
  is asked at all: renew an expired-but-refreshable credential with no browser and no human, gated on a
  zero-network local expiry check. It is being built as its own unit (`feat/silent-token-refresh`) behind
  `FleetTokenRefreshService`, deliberately outside this change: it is a third spawn path with two more
  undocumented third-party dependencies. **One consequence lands on this surface and is worth knowing:** a
  rotation the provider REJECTS makes Claude Code zero its own credential, so an account can move from
  `refreshable` to `missing` with nobody having touched it — which is why this surface says a refreshable
  credential renews itself "if the provider still accepts it" rather than promising that it will.

---

## 7. The decision

The engineering is tractable and mostly already written. The trade is one question:

> **Do we build a daemon-orchestrated harness login in which (a) the daemon spawns the account's own
> wrapper with piped stdio and a sanitized environment, (b) the only values published are a
> verification URL and a device/user code, (c) the only value accepted back is one short-lived
> authorization code written straight to that child's stdin and retained nowhere, (d) no route ever
> accepts or returns a token — `--with-access-token` and `--with-api-key` stay host-only — and (e) the
> two routes sit on `fleet.configure`, so a governed caller starts one with a passkey step-up?**

**Yes** → the order was: the credential-state read (§4.1) so a surface can finally say who needs a
sign-in; then both harness legs; then the surface that drives them and the control where the dead end was.
**That last step was wider than it looks:** the `quota auth!` readout is one component deliberately shared
by the chat header, the fleet table, the session card and the folder sidebar
(`packages/pwa/src/shell/quota-readout.tsx:1-19`), so the control went **beside** it rather than inside a
readout four screens render. Both readouts gained one sentence naming where to go, which is the only
change either of them needed.

> **SUPERSEDED TWICE, and neither correction is a reversal.** That control shipped as a
> Sign-in tab immediately after Fleet; it then became **the Accounts page** —
> `packages/pwa/src/features/fleet/accounts-page.tsx`, at `/d/:daemonId/accounts`. Two things forced the
> move. A settings sub-tab is selected by component state and therefore **has no address**, so the
> readout's "where to go" sentence could not link to it; and the tab grouped by provider login and
> offered one control per group, which started the sign-in of whichever member was listed first — the
> exact conflation the named-account sign-in ends. The page is one row per ACCOUNT, the row's
> own `accountId` goes to `POST /v1/fleet/login`, and each row carries the stored health verdict and the
> instant behind it. Everything else in this section still holds: one flow per harness, the credential
> source deciding whether a sign-in is offered at all, and the shared operator prompt.
>
> **THE SECOND CORRECTION: it is a settings panel again, and it is a LEVEL rather than a tab.** The
> route is deleted. `accountsSettingsTab` mounts it as the CHILD of Fleet in the daemon settings frame
> — one rail row, indented under its parent — and `parentId: 'fleet'` is declared by the tab factory
> itself, so the relation cannot be flattened by reordering `daemonSettingsTabs`. What forced this back
> is the fact the first move papered over: everything the page reads belongs to ONE daemon, and a
> top-level destination whose breadcrumb named the page and never the machine could not say which host
> it was showing. Scope now comes from the path taken to it.
>
> **The "has no address" objection is answered rather than reversed**, and this is the part worth
> reading before anyone re-promotes it. It was true, and the fix for it was a route; the fix now is
> `DaemonSettingsTabProps.openPanel(id)` — the frame owns the panel selection, so a panel that needs to
> send a reader somewhere asks the frame instead of asking the router. The quota readout's sentence is
> unchanged in substance; what it can no longer do is link, because there is nothing to link to. That
> is a real cost, accepted: an address that names the wrong scope is worse than no address.

**No** → the honest alternatives, both coherent:

- **Be `cliproxyapi`.** The daemon receives the callback, exchanges the code and writes the token
  file. It is simpler, it is what was asked for literally, and it ends `use, never read` — choose it
  in those words, and amend `docs/secrets.md:38-42` in the same change or not at all.
- **Keep the login at the host and fix the signpost instead.** The panel says which accounts need a
  login and prints the exact command, and `fy fleet login` stays the only way to run one. That is a
  half-day of work and it does not answer the owner's actual complaint.

**The decision was taken and the answer was YES.** What shipped differs from the sketch above in three
places, each stated so a reader is not left comparing prose to code:

1. **One flow per harness, not one parameterised flow.** `claude-flow.ts` and `codex-flow.ts` are two sets
   of pure functions over two different stage unions, dispatched by a `switch`, with no base class and no
   shared driver. Codex needs a partial stage (two values arrive on two lines) and has no submission at
   all; Claude has a submission and no device code. A single flow would have needed both as options, which
   is a shape that can express a Codex sign-in waiting for a paste.
2. **Both shipped harnesses log in**, so there is no per-harness declaration of whether one does; a harness
   that does not would need one added with its first consumer.
3. **The credential SOURCE decides whether a sign-in applies at all** —
   `packages/fleet/src/lib/credential-source.ts`, derived from the declared configuration and nothing read
   from the host. A credential that arrives from a token file, the environment or the configuration gets no
   control and a sentence naming where it does come from. This is not in §3 because §3 asked whether the
   flow was possible; this is what stops it being offered where it cannot succeed.

Five routes, not four: the §5 seam plus the credential-state read §4.1 asks for, which is the one that was
blocking everything else. The seam is otherwise unchanged and the stepper was not touched.

---

## A login folder holds only the sign-in

The harness's own CLI runs with its home set to the login folder (`state/logins/credentials/<id>`) for a Codex sign-in, a
Codex sign-out and a Codex renewal (`codex app-server`), and a Claude sign-in uses the folder's `sign-in/` as its config
directory. A harness writes its caches into its home. **Measured** (codex-cli 0.170.0, a fresh `CODEX_HOME`, no login, 12
seconds of `codex app-server`): 8,467 entries — a plugin clone under `.tmp/plugins`, `skills/.system`, four SQLite databases
with `-wal` and `-shm`, and `installation_id`. In 4.x that filled one credentials tree to 18,527 entries and a stat loop over it
stalled the daemon.

What 5.0 does about it, and what it does not:

- **The scan is bounded.** The kernel's private-place index indexes at most 4,096 places a tree to a depth of 3, so a deep cache
  is not a walk (`packages/core/kernel/host/fence-index.ts`). The risk left is disk growth and any new unbounded walk.
- **The folder is swept after every child Logins starts in it, and before the next one** (`credential-folder.ts`,
  `OwnedLoginStore`): by an explicit allow-list of cache names, never by "everything except". `auth.json`, `usage.json`,
  `sign-in/`, `config.toml` and any name nobody has seen stay. It never runs while another child Logins started for that folder
  is still running (the last one out sweeps), removes at most 64 entries and runs at most 5 seconds a pass, never follows a link,
  and runs off the request path (a child's exit, never a read).
- **The doctor says so** (`logins-store`): a login folder holding more than 500 entries is a warning naming the folder, the count
  and what to delete.
- **GAP: the harness's home is still the login folder.** Moving it needs a rename between two roots, or `credentials` in the
  kernel's rename roots with an overwrite-safe swap of `auth.json` (a harness may write it by temp file and rename, which replaces
  a link). That is a kernel change, not made here.

## The refresher: agent logins renewed ahead (W1-20 part A)

Design: <https://ferretry-secrets.pages.dev/refresher/>. **One loop**, the Logins health job (`logins.health`, every 60 seconds,
45 s per pass, on the housekeeping lane), reads each Ferretry-kept login's own record and renews a login **before** it lapses. It grew
out of the 15-minute "read and mark ended" job; there is no second loop. Code: `daemon/lib/health/{health,renewal,index}.ts`.

- **The rule** (`renewalDueAt`): renew at **80 % of the access token's life or 10 minutes before it expires, whichever comes first**.
  Codex's issue time is its `last_refresh` and its expiry the token's own `exp` (no readable `exp`: Codex's own 8-day rule stands in).
  Claude's file carries an expiry and no issue time, so the instant a _new_ expiry is first seen stands for it; right after a restart,
  before one change has been seen, only the 10-minute half applies. A login whose expiry cannot be read is not renewed ahead.
- **Only the harness's own refresh** (`renewAhead`, the same refresh and the same per-credential lock as Check now and a start, with no
  usage read after it): the harness reads and writes its own token file. It answers one closed word (`advanced`, `unchanged`, `refused`,
  `unavailable`) and the refresher records that, never the harness's words. The daemon never holds a token or a password (the 8 Dec call). Codex has such a refresh (`app-server`);
  **Claude has none that runs without a person**, but it does not need one while its file still holds the RENEWAL token: Claude Code
  renews the login itself on the next use. That login is **resting** (`HealthReading.renewable`, read from the file as a flag, never the
  token): nothing is marked, nothing is asked ahead (no Request, no push, no started sign-in) and a `needs_you` held for it from the
  old rule falls away on the next pass. Only a Claude login whose file holds NO renewal token is marked **renewal needs you**
  (`renewal.last.result: needs_you`, nothing tried — part C is what asks), only when no live ferret is on it, **once for each
  expiry**: a new sign-in brings a new expiry, which clears the old mark and lets the next due time mark it once more. `needs_you`
  is never read as "refused": a person is needed only where the record says there is no renewal token, or the harness really
  refused one. Nothing is faked.
- **Safe to run**: `store: ferretry` only; the login is alive; no live ferret on it (a roster that cannot be read counts as "maybe");
  no start under way (the launch lease); at most two renewals machine-wide. **A renewal never runs twice at once for one login**:
  the per-login single flight, the refresh lease and the running set each refuse a second.
- **A failed or fruitless renewal backs off** (`renewalBackoffMs`): 5 minutes, doubled for each one in a row, never more than an hour,
  cleared by a success. The result and the back-off are recorded before the login is released, so a pass already reading it can never
  start a second child (a per-login generation counter, taken when a read begins and compared before a renewal is admitted: not a clock,
  so a renewal that ends in the same millisecond is still told apart). The view the renewal returns is decided from the facts its own
  refresh just read: no extra read of the file. A person’s Check now that arrives during an automatic renewal shares that refresh and then
  makes its own authorized usage read once. A renewal that is refused or cannot be run is warned about **by login name only** — no token, no harness output, no error text.
- **Credentials from a token file or an environment variable** have nothing to renew and are never read here: the surface says where
  they come from (the existing rule), as before.
- **Order of groups**: agent logins first, then **tools** (part B, below), then **MCP servers** (later, behind the Warden gateway). The
  groups run in that order in the same pass (`LoginHealthOptions.groups`, `RenewalGroup`); agent logins and tools exist today, and the
  slot is there so MCP servers join this loop. One group failing stops no other.
- **Tools renewed ahead (part B, Registry REG-W4c)**: the second group walks the INSTALLED tools. They come from a slot Logins DECLARES, not a port it uses (Tools needs Logins, so a port would close a loop):
  `logins.tool-renewals` (`contract/renewal-sources.ts`), which only Tools may fill and Logins looks up on every pass; a machine without Tools has an
  empty slot and no tool to renew. What crosses is plain data (names, ids, instants, the rule, a number of seconds), parsed at Logins' boundary; a source that
  throws, hangs or answers the wrong shape costs the tools group of that pass and nothing else, and a warning names it, never its answer. Each tool's Registry entry (`packages/plugins/tools/contract/package.ts`) says how, and the
  rules are pure (`daemon/lib/health/tool-renewal.ts`): a sign-in that is not `ok`, a `selfMaintaining` tool and `expiry: never` are
  walked past, in that order. A tool with a `timeLeft` command is run by Tools through the Registry's ONE shared runner
  (`ToolsApi.runCommand`, REG-W4b; revision, rule and deadline are checked there: argv only, no shell, that one install's secrets in that child alone, masked output, `quiet`, 20 s, never a
  ferret): there is no second runner. Tools reads its output **strictly** (one run of digits, at most ten years; the output never leaves Tools, only the seconds): anything else, a refusal, a
  non-zero exit, a cut stream or a timeout is **unknown, never fine**. A tool with no command but an `every` rule is estimated from its
  last sign-in; one with neither has no entry to go by and is not renewed early (Warden catches its failure). The due time is the same rule
  as agent logins (80 % of the life or 10 minutes before the end; the issue time is the end minus `every`). **One run per installed tool per
  minute at most, one at a time** (a kept reading serves the passes between, and its end is absolute so it never drifts); a pass has 40 s
  and goes on from where it stopped. Only a number of seconds, an instant and a closed word (`skipped`, `ok`, `needs_you`, `unknown`) are
  kept; a warning names the tool, never what its command printed.
- **Every due tool is `needs_you` today (declared GAP).** A quiet renewal would need a non-interactive renew command in the Registry entry;
  the entry has none (a tool signs in by `oauth` or a pasted `token`: a person's step). Nothing is faked: the tool is marked, and asking
  ahead (W1-21) acts on it. When the Registry adds a renew command, only the group's `#due` changes. The group's `snapshot()` is what
  W1-21 reads; no surface shows tool renewals yet.
- **Asking ahead (W1-21)**: the third group (`daemon/lib/health/ask-ahead.ts`, rules in `ask-ahead-plan.ts`) raises ONE Request when a
  renewal that needs a person is within **30 minutes** of its expiry: a Claude login that cannot renew itself (its file holds no renewal token, or the provider refused it; `LoginHealth.needsYouSoon`: no live ferret on it,
  its expiry known, listed well before its renewal is due) and every tool with a known end (`ToolRenewals.askItems`). Several due together
  are one Request in the refresher's order (agent logins, tools, MCP servers; soonest first inside a group), under the one problem key
  `signin:renewals:machine` (`raiseRequest`, place `request`, default `park`, expiry = the earliest end it lists, urgency 3 so it appears
  in Requests). Its title names the sign-in (several: the one that ends first, and how many more), for the bar on top of the app shows the title alone; the push has fixed words and no name. Each login's line says only when it ends, and the last line says where to go (Settings › Logins). No address is written in a Request's text, for the page drops one on purpose: the way is a button the item page draws over the answers, decided by the Request's problem key (`agenda/app/features/agenda/item/notice-ways.tsx`). When the
  list changes the old Request is ended (`cleared`) and a new one lists the whole list; when nothing is left it ends (`resolved`, or
  `cleared` if one lapsed). **The first notice is silent; one push is asked for (`requestPush`) when an item has 10 minutes left**, once
  per unresolved login on its Request (countdown estimate jitter keeps the same identity). A positive decision delivers one generic push
  through Agenda's durable buzz ledger and Access; tapping opens that Request. The reminder is left to a sender through a slot Logins declares
  (`logins.request-reminders`, `contract/renewal-sources.ts`), which only Agenda may fill: Logins hands it a key and the Request's reference, waits at most
  10 s, reads the answer as a plain yes or no, and says a late, wrong or thrown answer by name (`agenda`) only; with no sender none is sent. At the lapse the Warden takes over as today: a lapsed
  item is never asked about. On startup the refresher ends durable Requests with this exact problem key before raising the current list,
  so a renewal while the daemon was down leaves no stale Request and a different due login never inherits the old list.
  **The machine keeps a Claude login's own sign-in ready**: it starts the harness's own flow (`startForLaunch`), and when that flow's window
  closes it starts it again silently through normal resume (no forced restart, no new Request, no push). The owner opens Settings › Sign-ins,
  which picks the running flow up, and pastes the code there: **no code, provider URL or answer passes through the Request or Asks** (its words carry names and Pacific times
  only; its title names the sign-in; the lock-screen push is Asks' generic Request line, owner ruling 17 Dec). Codex renews quietly, so it is
  never asked; only a flow the refresher itself started is cancelled when its login leaves the list. An owner-started flow it resumed is
  never cancelled by the refresher.
  Declared GAPs: a tool's sign-in is not started by the machine (the Registry names no command); what was buzzed is held in memory, so a
  restart inside the last 10 minutes may ask for one more push (Asks' cap of one push per cause per 10 minutes bounds it).
  **GAP: each login and tool asks on its own; related sign-ins are not yet grouped by their root (follow-up).**
- **Status surface**: a login row carries `renewal: { nextAt?, last?: { at, result } }` (`renewed`, `no_change`, `failed`, `needs_you`; the
  schema is `contract/renewal-wire.ts`). The Sign-ins tab (card and login page) and `fy login ls` show it in one sentence
  (`contract/renewal-words.ts`): the next renewal, the last result, and for a Claude login with no renewal token "Needs you to sign in again". A resting login (access token run out, renewal token held:
  status `refresh_due`, reason `access_expired_refreshable`, Claude only) says "Resting. It renews itself when a ferret uses it." and is
  drawn without the warning tone on every surface that shows it (`contract/resting.ts` is the one predicate); Codex keeps "Refresh due".
  Its last quota stays on the Logins page and in `login list` with its age, for nobody uses it; a window whose refill time has passed since the reading says "refilled at 5:00 AM, not read since" and no number.
  `nextAt` is when the next renewal is due (after any back-off). The result is held in memory: a restart forgets the last result, not
  the schedule, which is derived from the file every pass.
- **Declared GAPs**: the refresher adds no read of a credential; it reuses what the existing health pass already read (expiry instant and
  status only), but that existing pass itself reads the whole sign-in file and parses a Codex access token for its `exp`, and the
  harness refresh it starts re-reads the file before and after — both are inherited from before the refresher and are not changed here;
  Claude's issue time is inferred (above); a Codex renewal that "ran" but moved nothing is `no_change` and backs off
  (Codex renews only when it judges itself due: whether its app-server forces a refresh before that was not measured here); asking
  early is built (above); tool renewals have no row on a surface yet (the group's `snapshot()` is the seam).

## Appendix A: what this document does not propose

- **No change to the credential store.** No new reader, no getter, no cache. `material` stays
  adapter-to-adapter (`credential-store.ts:194-206`).
- **No change to `fy fleet login`.** It keeps inheriting a terminal and stays the fallback for
  everything the remote flow cannot do.
- **No new capability.** `fleet` covers this; `docs/grants.md:151-184` sets the bar for a seventh and
  this does not meet it.
- **No use of the VNC login window.** `/v1/browser/login` primes an agent's Chrome profile, and its
  status is reached with a VNC client over the operator's own SSH tunnel
  (`packages/protocol/src/lib/browser-login.ts:14-30`). It is a good precedent for lifecycle shape
  (§5) and a bad answer for a phone.
- **No opinion on the stepper's screens.** §5 is a seam, not a layout.
- **No fix for the fleet's missing credential-write lock** (§6). It is pre-existing.

## Appendix B: the claims a reader is most likely to want to re-check

**Four rows below were TRUE BEFORE THE BUILD AND ARE FALSE NOW**, and they are marked rather than
deleted: a reader comparing this document to `main` needs to see which claims moved. A grep whose answer
has inverted is the dangerous kind — "no hits" reads as confirmation either way — so each says what the
answer is now.

| claim                                                                                                                | how to re-check it                                                                                                                                                                                                   |
| -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ~~no daemon route logs the fleet in~~ **NOW FALSE**: five do                                                         | `rg -n --fixed-strings "path: '/v1/fleet/login" packages/daemon/src/lib/runtime/mounts/fleet-login.ts`                                                                                                               |
| `fy fleet login` inherits a terminal                                                                                 | `packages/fleet/src/adapters/process-login.ts:89-97`                                                                                                                                                                 |
| the login command is two literals                                                                                    | `rg -n --fixed-strings "HARNESS_LOGIN" packages/fleet/src/adapters/process-login.ts`                                                                                                                                 |
| credential material never leaves the adapter                                                                         | `packages/fleet/src/adapters/credential-store.ts:16-18`, `194-206`                                                                                                                                                   |
| ~~the wire carries no credential classification~~ **NOW FALSE**                                                      | `rg -n --fixed-strings "refreshable" packages/protocol/src packages/pwa/src` — `FleetCredentialReadingSchema` carries it                                                                                             |
| the roster already puts `home` and `wrapper` on the wire                                                             | `packages/protocol/src/lib/fleet-changes.ts:564-577`                                                                                                                                                                 |
| ~~a login UI already exists and dials nothing~~ **NOW FALSE**: it is deleted, and the two that replace it dial       | `rg -n --fixed-strings "startHarnessLogin" packages/pwa/src` — a grep for `RemoteLoginSurface` now finds NOTHING, which is the answer inverting rather than confirming                                               |
| both fleet axes default to enabled                                                                                   | `packages/daemon/src/lib/grants/policy.ts:42-49`                                                                                                                                                                     |
| `use` is never step-up-gated for fleet; `configure` is                                                               | `packages/daemon/src/lib/grants/policy.ts:211-229`                                                                                                                                                                   |
| every attention board is session-scoped                                                                              | `rg -n --fixed-strings "path: '/v1/sessions/:sessionId/agenda'" packages/daemon/src`                                                                                                                                 |
| nothing raises a daemon-caused attention item                                                                        | `rg -n --fixed-strings "kind: 'daemon'" packages/daemon/src` (state-machine read-back only)                                                                                                                          |
| ~~the browser meets a dead end today~~ **NOW FALSE**: the readout names where to go, and the Accounts panel is there | `rg -n --fixed-strings "Accounts panel, under Settings" packages/pwa/src` — the readout names the PATH now (`Settings › Daemons › Fleet › Accounts`) rather than a page, because the panel has no address to link to |
| a relay cannot read a data frame                                                                                     | `docs/relay-protocol.md:123-124`, `138`                                                                                                                                                                              |
| the remedy the daemon composes is a host command                                                                     | `packages/daemon/src/lib/usage/quota.ts:12-17`                                                                                                                                                                       |
| a terminal cannot be pointed at a command                                                                            | `packages/protocol/src/lib/terminal.ts:96-109`                                                                                                                                                                       |
| readiness never runs a harness to answer a question                                                                  | `packages/daemon/src/lib/core/harness-readiness.ts:22-24`                                                                                                                                                            |
| the harness flows were read out of the installed binaries                                                            | run the installed CLIs with piped stdio (not `--help`) and read the prompts they print                                                                                                                               |

Use `--fixed-strings` on every one of those greps. `rg -r` is `--replace`, so `rg -rn "pattern" path`
prints each hit with the pattern rewritten to `n` and reads as "it is not there" — the mistake
`docs/grants.md:186-190` records, and one made again while writing this document.
