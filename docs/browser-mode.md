# Browser mode

The machine's one agent browser — the Chrome the browser pane streams and the agents' browser tools
drive — runs in one of two modes, set per machine in `machine.yaml` (`browserMode`) or in the app under
Settings › a machine › **Browser** › **Browser mode**:

| Mode                     | What runs                                                                                                                              | For                                                     |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `headless` (the default) | Chrome with no window (`--headless=new`)                                                                                               | agents, and any server with no screen                   |
| `window` ("Real window") | a real, headed Chrome window: on **Linux** inside a private Xvfb display the daemon starts; on **macOS** a real window on your desktop | an owner who browses and signs in through it themselves |

The mode is read **every time the browser starts**, so a switch applies the next time it starts; a browser
already running keeps its mode until it stops (it stops on its own after 15 idle minutes, or with
`fy browser stop`). It is not a loosening ([config-files.md](config-files.md)): it changes how the one
browser draws, not what an agent may do with it, so it applies at once.

## What Real window changes

- **No `--headless`.** A site sees Chrome's own user agent, not `HeadlessChrome`, and the page renders
  the way a desktop Chrome does. (A headless browser is given the same honest user agent — see
  [browser-proxy.md](browser-proxy.md).)
- **The installed Google Chrome first.** In either mode the daemon prefers a real Google Chrome over a
  Chromium wherever each was found (`/usr/bin`, `/opt/google/chrome`, `PATH`, `~/Applications`).
- **Every window keeps painting.** Each page has its own window, and an agent may be driving, and a
  person watching, any of them at once — so the browser is told not to stop rendering a window that is
  not focused (`--disable-backgrounding-occluded-windows`, `--disable-renderer-backgrounding`,
  `--disable-background-timer-throttling`).
- **Its own display, never yours.** On Linux the browser draws into an Xvfb this daemon starts on first
  use (`-nolisten tcp`) and stops with the daemon — never the host's `$DISPLAY`, and never the login
  window's display, which is served over VNC. A Linux host with no Xvfb refuses to start the browser with
  one sentence naming the install command (`sudo apt-get install -y xvfb`, or your manager's) or "set
  Browser mode back to Headless". The dev shell carries Xvfb on Linux.
- **Other users on the host cannot see it.** The display's unix socket is reachable by every local account,
  so the Xvfb is started with `-auth` and a random cookie kept in a `0600` file under the daemon's own
  `0700` state directory (`browser/x11/`); the browser and the login window's x11vnc are handed it through
  `XAUTHORITY`, and the file is removed when the daemon stops. Without the cookie another user could
  screenshot the window or type into it.
- **The same profile.** Both modes use the machine's one persistent agent profile, so what you sign in to
  in a Real window stays signed in, for you and for your agents, until you sign out.

Both modes keep Chrome's loopback debugging port, because that is what the view streams through and the
agent tools drive. (A DevTools pipe transport, `--remote-debugging-pipe`, also exists; it is not on by default.)
On Linux the daemon talks to that port only once the kernel shows it is held by the Chrome it just started
— the same proof the login window's x11vnc port passes before its port, password and ssh line are shown —
so a program another account bound there first is refused with one sentence naming the port and its uid
("port N is held by another program (uid U), not this browser — …"). macOS has no `/proc` to prove it from
and starts as before. **Neither mode passes an automation switch** — no `--enable-automation`, and no
`--disable-blink-features=AutomationControlled` either: Ferretry does not announce automation and does
not hide it — **unless stealth is in effect** ([Stealth](#stealth)). In a Real window `navigator.webdriver` is `false` because nothing about the browser is
automated until an agent acts on a page.

## Secure mode: a fresh profile every time

The machine's agent profile is shared: every ferret in it can use every site signed in there, so a grant gates the
profile, not a site (design: <https://ferretry-secrets.pages.dev/grant/>). **Secure mode is the
way to give a ferret none of that.** Start it with `fy start --secure-browser` (also `fy new`):

- **One throwaway context for the whole ferret** — the same kind of context an agent's `--incognito` page gets, but the ferret
  cannot forget to ask for it: `start`, `open` and `new-page` all land in it, and a popup stays in it. A sign-in or local
  storage from one tab is there in the next tab the ferret opens; the context is kept until the ferret's LAST page or popup closes.
- **No saved logins, no sign-in tree — decided where the ferret is known, not in the call.** A secure ferret's `browser_open`
  never asks the identity graph (so no identity choice is disclosed) and never runs login recovery, whatever the call names; an
  explicit `--incognito` page is treated the same. The Vault enforces it again at its own boundary: an input request on a page with no
  shared profile gets no saved-sign-in offer, takes none by name, and is filled by no plan line or standing rule
  (`noSavedSignIns`, set by the browser from the page's profile scope). **Your own typing into the request still works.**
- **Gone with the last page.** When the ferret's last page closes (an opener and its popups alike) the context is discarded and
  nothing remains; a later page starts clean.
- **The login lock never applies.** `BrowsersApi.profiles.profileOf` answers `undefined` for an incognito page, so Accounts has
  no profile to lock or to take a saved login from.
- **Helpers inherit it, for every way a ferret starts.** A ferret's helper starts secure whatever its start asks: the daemon
  reads the parent's own record (the start's parent, or the agent that made the call), never the request. It is decided in
  `FerretService.start`, the one admission every start passes, so a loop's rounds, a board Start, the Warden, the lessons
  miner, a pack build and a relocate import get it with no code of their own, and a fork of a secure ferret is secure. A move keeps it: the export record names `secureBrowser` and the import asks for it, so a secure ferret never lands on the target's signed-in profile. A secure
  ferret cannot hand browsing to a helper on the shared profile and read the result back.
- **A project can make it the default.** `browser: { secure: true }` in `config/projects/<project-id>.yaml` starts every
  ferret in that project's folders (any spelling, symlinks resolved) secure, whoever starts it (the app, the board's Start, the
  Warden, a pack). A start's work folder counts too. An agent's start can never go below it; only the owner's start can, by
  naming `secureBrowser: false`. A project that cannot be read refuses the start rather than guessing "not secure". Turning the default off is a loosening and waits for the owner's confirm.
- **Kept for every relaunch.** The daemon decides the effective value at the start and records it with the start options, so a
  Restart or revive repeats it without asking the project again. Turning it on only narrows what the ferret can reach, so it
  never waits for the owner.

Declared gaps: the **app's New session form has no toggle** yet (UI later). A secure ferret's page still counts toward the
session and machine page caps. What the owner types into a secure page's input request and then saves with "Save as" is the owner's own act, not covered here.

## Your input is your own

When you take a page over, your pointer and keyboard reach Chrome the moment they arrive, as trusted
input with your own timing — nothing is batched, smoothed or delayed. One thing is added: a tap or click
that arrives at a point the pointer never moved to (a phone tap, typically) is preceded by a single move
to that point, because a real pointer is always somewhere before it presses. No curve, jitter or delay
is ever invented.

## Typing something sensitive from the command line

`fy browser page type <page> <target> [text…]` (and `fy browser type`) take the text as words, as they always did. **A word on
the command line is not private**: every user of the machine can read it in `ps` and `/proc`, and it lands in shell
history. For anything sensitive give the text another way:

- `--stdin` reads it from standard input (one trailing newline is dropped): `pass show site | fy browser page type app '#pw' --stdin`.
  Leave the text off the command line when you use it.
- `--secret NAME` names a stored secret instead of carrying a value. **This is a declared gap, not a feature yet**: the
  Vault runs a command with a secret in that child's environment but has no way to hand one to a page act, and
  Ferretry never reads a secret back, so the verb says so and types nothing. Until the Vault grows a use that
  reaches a page, ask the owner to type it (`browser_request_input`) or use `--stdin`.

Whatever the source, the typed text is never printed back: the answer, an error and `--json` show `[typed text]` where the
daemon echoed it, however it spelled it (as it is, as JSON writes it with `\"`, `\\`, `\n` and `\/`, as `\uXXXX`, or
percent-encoded in a URL). A value too short to hide without hiding the words around it (under three characters) is not
masked: an answer that repeats it is withheld whole, and says so.

## Where `--ferret` goes, and the older spellings

`--ferret <id>` (also `-s` and `--session`) may be written before the verb, between its words or after it
(`fy browser --session f1 page click app '#go'`); the one nearest the end wins. `browser close`, `browser goto` and
`browser login close` still work as `stop`, `navigate` and `login stop`.

A **ferret's own** whole-browser verbs (`fy browser click`, `navigate`, `status`, …) pass the same checks as its page
verbs: the owner's Browsers switch, its own browser only, a page that is its own, and nobody holding the page.

## Captchas and "checking your browser" pages

With stealth off (the default) Ferretry **never solves, skips or works around** a captcha or a bot check. With stealth in effect and a solver set up, it solves the token checks a solver can answer (see [The captcha solver](#the-captcha-solver)); everything else stays with you. What it does:

1. **Recognises** a page that appears to be asking for one, from what the browser already knows about the
   page — its address, title and frame addresses — without running anything inside it: Cloudflare's
   "Just a moment…" and Turnstile, a visible reCAPTCHA or hCaptcha checkbox, Google's "unusual traffic"
   page, DataDome, Arkose and HUMAN (PerimeterX) challenges, and titles like "Verify you are human". An
   invisible widget (reCAPTCHA v3) is not flagged — it asks nobody anything. Each page in the browser
   status carries the hint as `challenge: { provider }`.
2. **Tells the person.** The browser pane shows a strip over that page: it appears to be asking you to
   prove you're a person; take the page over, solve it yourself, then hand it back.
3. **Tells the agent to stop.** An agent whose act lands on such a page is told it appears to be a human
   check, that it must not try to solve or get around it, and to ask its owner to take the page over. Where the
   solver below is running it is told instead that the browser is solving the check: wait, read the page again,
   and if it still shows the check, ask its owner.

The recognition is a hint, not a verdict: a check in a shape it has not seen is not flagged, and a page
that merely embeds a widget can be.

### The captcha solver

Where stealth is in effect (the switch on and the identity not opted out), a page that shows a **Cloudflare Turnstile,
reCAPTCHA v2 or v3, or hCaptcha** box is solved by [CapSolver](https://www.capsolver.com) for the owner. DataDome, Arkose and
HUMAN are not token checks a solver sells, and a picture puzzle is the agent's to try first; both stay with you.

- **Set up.** Store the key with `fy secret set CAPSOLVER_API_KEY`, then name it in `config/browsers.yaml`:
  `captcha: { apiKey: '${secret:CAPSOLVER_API_KEY}' }`. Naming the key is a loosening and waits for you to confirm it. The
  daemon resolves the key at the moment of a solve and sends it to CapSolver in the request body; it is never in an
  argument, an environment, a route, the audit log or a log line, and the worker gets only the token. A missing key is a plain
  sentence to the agent and the takeover as before.
- **How.** The recogniser flags the page; the daemon reads the widget's kind, site key and action in the page, asks the
  solver (through the browser's own proxy when it has one without a login), and the worker puts the token in the widget's
  response field and calls its callback. The agent is told to wait; the banner and your takeover stay if it fails.
- **The cap.** $5 a month, kept in `captcha-spend.json`: a solve's list price is counted before the task is sent and given
  back if it fails. Past the cap the solver refuses in one sentence until the 1st and says so once in the audit log
  (`browser.captcha.cap-reached`).
- **Declared gaps.** A proxy with a `${secret:…}` login is not handed to the solver (the Vault gives Browsers no proxy
  credential to pass), so such a solve is proxyless; Turnstile is sold proxyless only.

## Identities: one Chrome each

An **identity** is a key under `identities:` in `config/browsers.yaml`, plus the built-in `agent`. Each identity is its own
native Chromium: its own profile folder (`state/browsers/data/<key>`; `agent` is the folder the machine's single browser
always used, so every existing sign-in stays), its own lease, DevTools port, worker process and, in a real window, its own Xvfb
display and its own proxy (with its own sign-in relay when it has credentials). Identities run in parallel and share nothing:
one stopping, crashing or going idle (15 minutes, per identity) closes only its own pages. A browser stops with its last
page; after the machine's own sign-in window it stays until the idle clock, so the ferret's next page finds a site's session
that lasts only as long as the browser.

### What ends a browser

A running Chrome never outlives what started it, and never ends under a person:

- **The daemon dies, even by `kill -9`.** Chrome, the private display, the VNC and the worker are started _tied_ to the daemon
  (`SpawnOptions.tied`, the kernel's own small watcher beside each): within a few seconds of the daemon no longer being their
  parent they get SIGTERM and, after 8 s, SIGKILL. The watcher names its child by pid **and** start time, so a reused pid is
  never signalled, and it leaves as soon as the child has gone. Linux and macOS.
- **A ferret ends.** When a ferret is removed or archived its pages close at once; when it is stopped they close a minute
  later if it is still stopped (a restart, a revive and a live move bring the same ferret back and close nothing). The last
  page closing ends the Chrome. An idle or sleeping ferret keeps its browser.
- **Never under a person.** A page a person took over, and a page a screen is watching right now, stays until they have left it,
  and then closes. The daemon cannot see more than an attached screen, so someone using only the toolbar with no screen on the
  page is not seen.
- **Signed-in state stays.** Only the _running_ Chrome ends; `state/browsers/data/<key>` is never touched, so the next ferret that
  opens the identity is signed in as before.

```yaml
engine: chromium # the engine every identity runs; chromium is the only value
maxRunning: 4 # how many identities may run at once (1-16, default 4); one more is refused, naming the running ones
identities:
  work:
    engine: chromium
    proxy: { url: 'http://proxy.example:8080' } # this identity's own egress; the machine's proxy when absent
```

A page belongs to (identity, session): one ferret can hold pages in two identities, and two ferrets can drive two identities at
the same time. The caps stay per session (20 pages) and per machine (60), counted across identities. A page name is unique
within a session whichever identity holds it, and another identity's page ids carry its key (`work-pg-1`), so two Chromes never
mint the same id. The two headful Chrome process trees measured about 0.6 GB of RAM in all by proportional share,
and about 1.3 GB each counting shared pages in every process. These numbers exclude Xvfb and the workers; the full
window session costs more, which is why `maxRunning` exists.

**A project can name its home identity.** `config/projects/<id>.yaml` holds `browser.homeProfile` (an identity key; absent is `agent`), which Projects keeps and other plugins read through `ProjectsApi.homeProfileOf`; the setting is only kept and shown for now, and `browser_open` does not read it yet (see [the Projects settings](../packages/plugins/projects/README.md#home-profile)).

**Choosing the identity.** An agent names it: `browser_open` takes `identity` (a key as above), and a call that names none
opens in `agent` — never in whichever identity the session happened to use last. `browser_list` and `browser_tabs` show each
page's identity, and every other tool drives a page in the Chrome that holds it. The browser panel puts an identity chip on each
page once any page is outside `agent`, and showing a page of another identity moves that screen's live display to that
identity's Chrome (one screen, one stream, whichever browser the page is in). **Only a configured identity can be named**: a key
that `identities:` does not hold (a retired one, whose profile folder may still be on disk, included) is refused in plain words
by `browser_open`, by the sign-in window and by its routes, before any Chrome or profile is touched; the built-in `agent` needs no
entry. A person's input is bound to the page their screen was painting: the screen says which page each key or click was meant
for, and the daemon drops what is not for the page the screen is attached to now, so a click meant for one identity's page can
never land on another's while the screen is being moved.

**The sign-in window is per identity.** `GET|POST /v1/browser/login?identity=<key>` (`agent` when absent; a key that is no
identity, or one `identities:` does not hold, is a 400) opens a window on that identity's own profile and, for any identity but `agent`, on a private screen of its
own. It closes **only that identity's** agent browser first: every other identity's pages stay live, and two identities can be
signed in at once, each with its own VNC listener and password.

- **GAP: the app's login button is still `agent`'s.** Settings › Browser › Identities (below) lists, adds and stops identities,
  but does not yet open an identity's sign-in window: the route and the daemon take `?identity=`, the app's button does not.

### `browsers.yaml` and Settings › Browser › Identities

`config/browsers.yaml` is the file the identities live in; the keys are `mode`, `proxy`, `engine`, `maxRunning`, `captcha`,
`stealth` and `identities:` (each entry takes `engine`, `proxy` and the `stealth: false` opt-out, and nothing else: a typo is a
refused file, never a guess). It is edited in the app, with `fy config`, or by hand; every route to it is the kernel's config
file service ([config-files.md](config-files.md)), so a broken file keeps its last good version in effect, a raw secret is
refused, and **an edit that loosens waits for the owner**.
For governed callers, edits additionally require **Browser configure**, alongside the existing Fleet grants; adding an
identity keeps comments inside the file's identities map.

**Settings › Browser › Identities** lists the identities the daemon would open **now**: the built-in `agent` first, then each key
the file holds, from `GET /v1/browser/identities`. Every row is a real identity, running or not, with its engine, the proxy it
goes through **by name only** (`host:port`, and whether it is the identity's own or the machine's: never a user name, a
password or a `${secret:…}` reference), and when its profile folder last changed ("Never opened" when it has none; "In use now"
while its Chrome runs). A row that is running has **Stop**, which is `POST /v1/browser/identities/<key>/stop`: it closes **only
that identity's** Chrome and pages and leaves every other identity's pages live. It never touches a profile folder, so every
sign-in on the identity is there the next time it opens. Both routes are a person's: a ferret cannot list or stop identities.
A running row says **Now** from Chrome's launch proxy. If the configured proxy changed meanwhile, **Next launch** names
the new setting separately: changing the file cannot reroute an already running Chrome.

**Add identity** writes `identities.<name>` into `browsers.yaml` through the same config write the mode and the proxy use (the
app sends the edited text with the digest it read, so a file changed meanwhile is refused). It is never a second path to the
profile folders: the daemon creates an identity's folder on its first launch, and a name is checked against the key grammar
(lowercase letters, digits and dashes, starting with a letter, up to 32) and against the names already taken before anything is
sent. An identity with a proxy of its own is a loosening — it sees every site that identity visits — so the daemon **holds it for
the owner**: the tab says "Waiting for your OK" once, with **Decide**, which opens the Request; the row reads "Not in use yet" (from the
file, so it outlasts a reload), and the identity is not listed as running or openable until it is allowed. An identity with no proxy applies at once. The form takes a proxy
**address** only; a credential is a `${secret:NAME}` reference added to the file, and a credentialed proxy still refuses to launch
(see [browser-proxy.md](browser-proxy.md)). No identity's profile folder is ever deleted by this view: a name that leaves the
file stops being openable, and its folder stays on disk.

## One login at a time, and no sign-outs

A browser profile is shared: every ferret in it gets its own pages and uses the same logins (owner ruling, 17 Dec; the
design is the sign-in page of the Secrets plan). Two rules keep that safe.

- **One login at a time per profile.** When Accounts signs a page back in (a login wall on a site it holds), that sign-in
  takes the profile's turn — **only when the page really shows a login wall**: the page is read and Accounts asked first, with
  no turn, and a page that needs nothing (already signed in) returns at once and never waits, whoever holds the turn. A second sign-in on the same profile **waits**, in order, then reads its page again
  and finds the profile signed in. **The turn lasts while the owner is the one acting**: past the owner's input request (no
  standing rule covers the login) it is released only when that request is delivered, refused, expired or cancelled, and past a
  page handed over (a passkey, "verify it's you") only when the page is handed back or closed — so the second sign-in never
  raises a second request for a login the owner has not yet answered. A crash or an error releases it at once. The turn is keyed by the profile Browsers reports for the ferret's own page
  (`BrowserProfileScopePort.profileOf`); an incognito or throwaway page has none, so it takes no turn and never waits.
  The wait is bounded (2 minutes; retry after `input_wait`): past it the second sign-in is refused with a sentence ("This sign-in waited 120 seconds behind
  another sign-in on the same browser profile…"), and nothing is typed. A holder that never finishes, an unanswered request
  included, is dropped after 10 minutes so one stuck sign-in cannot lock a profile for good; the drop is logged
  ("a sign-in held its browser profile for over 10 minutes and was dropped"), and a holder dropped this way may still be running
  beside the next one. The queue is in
  memory only; a restart ends every sign-in.
- **No ferret signs out.** Ferretry's own tools never press a sign-out, and the browser itself refuses each site's **known
  sign-out addresses** in every page a ferret holds (`daemon/pages/sign-out-urls.ts`: a small table, one row per site, GitHub,
  GitLab, Google, Microsoft, Atlassian, Amazon, Facebook, LinkedIn, X, Reddit and Dropbox to start). A typed address, a link, a
  redirect and a form post are all refused by DevTools before anything is sent; `browser_navigate` says so in a sentence
  naming the site. The owner's sign-in window is a different Chrome and is never blocked.

**Declared gaps.** The block is an address list, not a guarantee. A sign-out done by page script (an API call to an address
that is not listed, storage or cookies cleared by the page), "sign out everywhere" in a site's settings, and any site not in
the table are not stopped; the block is set on the page's own DevTools session, so a sign-out request fired from a cross-origin
iframe (an out-of-process frame) or a service or shared worker, which are separate targets, is not stopped either; a sign-out that gets through is healed at the login wall (below). A person driving a
ferret's page by hand through its screen meets the same block: they sign out in the sign-in window. The block is set on a
page a moment after Chrome opens it, so a request fired in that first instant is not covered; a direct `navigate` is checked
before it is sent and is not subject to that.

**A sign-out that gets through is healed at the login wall.** After a ferret's own act on a page (a click, a navigation, a
read), if the page now shows a login wall on a site the sign-in graph holds **in that page's own browser identity**, Accounts
signs it back in by the same recovery `browser_open` runs. **Only the page's live shared profile heals**: Browsers asks
`profileOf` for the page and requires it to be that identity, so an incognito or throwaway page (same page-id prefix, separate
storage) never heals. The same sign-in turn on the profile applies, and a login a standing rule covers is typed with **no new
ask**. **A provider press is the owner's until W1-8's chain grant lands**: the site's provider button and the
provider's chooser are pressed only under an approval bound to the **live profile and the exact relying-site → provider chain**
for this ferret. A standing rule for the provider's own sign-in is **not** that (it covers typing a password where it was
pinned, and names no profile), and neither is a live provider session. W1-8's chain grant is the one source that can prove that
scope and it is not built, so today **every provider chain hands the page to the owner and nothing is pressed**: Ferretry would
rather ask than guess a grant from an approval given for something else. A password sign-in the site holds itself is unchanged
(a standing rule types it with no new ask). **One recovery, one owner request**: recoveries are coalesced by profile and the
canonical sign-in **root** Accounts resolves (the provider's sign-in for a site that goes through one), before the turn is taken,
so two sites under one provider share one recovery and an overlapping act is told one is under way. The recovery outlives the act
while the owner answers and goes on **only on their answer** (a delivered request, or a page handed back): a refusal, an expiry, a
cancel, a closed page and a polling timeout all stop it, log nothing and ask nothing again. The recovery must hold a **valid
profile turn** for every action: Accounts' lease reports whether it is still the profile's, and if the owner's wait outlasted it
the recovery stops rather than press or raise under a turn another recovery may hold. The Vault's chain continuation needs the
first request's agenda id, which Browsers is not given, so a **second step that needs the owner is never a second unlinked
request**: the page is handed to the owner (once), and a third stops. After an owner's step the page may come back to the
original site from a provider and that return is accepted; the first landing on a provider is still checked as before. The answer
to the act says so ("`<site>` had logged out; it is signed back in"), and **it is never silent but never premature**: the
security log gets `accounts.sign-in-recovered` with `step: signed-back-in` (the ferret, the identity, the site; names only,
[audit.md](audit.md)) only when the live page shows the wall gone **and the identity observer saw the page signed in there**
(a saved login was delivered into it and it moved on to the site), including after the owner's own step. **Only proof this
recovery produced counts**: the observer forgets a page's mark whenever a login wall shows on it, and is asked only for a mark made
at or after the recovery began, so a sign-in from before the sign-out can never vouch for the sign-back-in. A page that merely shows
no login control, a same-site wall with no recognised next action and a recovery the owner refused are never logged as success. A
page in another identity, a site the graph does not hold and a person's own act never heal.
**Declared gaps:** the heal runs when the ferret next acts on the page, not the instant a script signs it out; a site that
redirects to a login host the graph does not hold is not healed; until W1-8 every provider chain hands over to the owner; a
sign-in the owner completes with no saved login from Ferretry (a passkey, a code typed by hand) is not seen signed in, so it is not
logged; a refused recovery can be started again by a later act once it has ended; a recovery that waits on the owner is bounded by
their request or hand-over settling and by the turn's hold limit.

### The machine's own window (`sign_in`)

When [`sign_in`](input-requests.md#the-sign_in-tool) clears a sign-in (Use automatically, a yes already given, strength off), Ferretry
signs in **in a window of its own** in the ferret's profile; it never reads, presses or fills a page the ferret holds. Accounts hands
Browsers (`BrowsersApi.signIn`, Accounts alone) the ferret, the profile, the host and **what the owner cleared** (the sign-in to run and
the sign-ins of its providers, by id). Browsers opens a page named `machine-sign-in`
in that profile's Chrome under the ferret's session (so the Vault's request names the ferret and "What agents may control › Browsers"
is the ferret's own, asked live: off, nothing opens), opened `local` and not by the agent, so the ferret's page list does not show it
and its tools cannot drive it. It then runs **the same recovery** as a healed page (the profile's one-login turn taken and released,
the graph's provider press only under an approved chain, a saved login typed only through the Vault's own request) and closes the page
when the whole recovery is over: at once, or after the owner's request settles. The answer is `signed-in` **only on the identity
observer's proof made since the run began**; a page that showed no login proves nothing and is `stopped`; the owner's open request is
`waiting` (its id, never a value); a passkey, a verification page, a refused or expired request, a turn that ran out or any error is
`stopped` with a fixed sentence, the page handed to the owner where one is asked. The ferret's own window then sees the site signed
in through the shared profile. **The machine signs in only the account the owner cleared (fail closed, twice).** Before anything is asked or opened, Accounts checks that
the ONE route the graph would sign the host back in by lives in the cleared profile, starts at the cleared sign-in and passes only
through providers on the cleared chain; a route that belongs to another account (the chosen account has no edge there, the
graph links a different one), no route, or several is `stopped` at `run` with nothing asked, opened, typed or raised. Browsers
then refuses, in the recovery itself, a step that would raise any sign-in not on the cleared chain. **A step runs only on the exact host its recipe is bound to (W1-15):** each cleared node carries its recipe's hosts (exact origins, `BrowserClearedSignIn.hosts`), and before any step the recovery reads the page's top-level origin (`BrowserInputDocument.origin`, from the browser) and the origin of the document the step acts in, and runs it only when both are one of the hosts of the node the step is for. A redirect to a look-alike, an unlisted subdomain, another port or scheme, an origin the browser could not tell, or a node bound to no host (its recipe needs approval) is `stopped` with `unexpected host <host>` before anything is pressed, typed or raised ([hosts](input-requests.md#login-recipes-how-it-signs-in-and-what-the-daemon-saw)). A page with no step to run (the signed-in check) is not a step. **Declared gaps:** a profile the graph already knows is signed in is answered `signed-in` without a
window; a second `sign_in` for the same ferret while its window is open finds the name taken and stops; the window is a page of the
ferret's session (so it counts against its page cap and the machine's), not a separate browser. **sign_in on a secure ferret:** the machine still signs the shared home profile in for a ferret that works only in incognito or secure pages; it should stop for a secure ferret once W1-5 (the ferret secure-browser flag) lands. A first-ever sign-in of an account the graph has no edge for in the profile is `stopped` (nothing to run), never a guess.

**A stop in this window is one request with a picture (W1-17).** When the recovery in the machine's window stops (a screen it cannot read, a
step the account holds nothing for, a consent screen asking for more, a host the recipe is not bound to) and the guide can raise it
(`BrowserIdentityGuide.stopped`), Browsers takes the window's picture through the ordinary picture act (masked by the capture; refused while a
value is held), hands Accounts the step, the fixed sentence and the picture, and the answer to `sign_in` is `waiting` with the one request's id. The
window stays open until the owner chooses: **I'll finish it** hands the window over and, when it is handed back, the recovery reads the page
again and logs only on the observer's fresh proof; **Stop** closes it and Accounts tells the ferret. Contract and declared gaps:
[A stopped sign-in shows a picture](input-requests.md#a-stopped-sign-in-shows-a-picture). A page a ferret holds keeps the old hand-over.

## Stealth

`config/browsers.yaml` has **one** stealth switch:

```yaml
stealth: off # off (the default) | on
identities:
  work:
    stealth: false # optional: this identity opts out while the switch is on
```

`on` opts in every identity on this machine (all of them are the owner's); an identity can only opt **out**
(`stealth: false`), never in by itself. Settings › a machine › **Browser** › **Stealth** is the same switch.

- **Off → on is a loosening** ([config-files.md](config-files.md)): it spends money (a captcha solver) and
  changes what the browser does, so the daemon **holds** it until the owner confirms it, and the tighter
  setting (off) stays in effect meanwhile. Dropping an identity's opt-out while the switch is on is held the
  same way. **On → off, and a new opt-out, apply at once.**
- **The hygiene layer is the first thing behind it** — and only for an identity whose stealth is in effect (the
  switch on and the identity not opted out); every other launch is byte for byte what it was:
  - **A real window, always.** Whatever Browser mode says, a stealth identity runs headful (on Linux, on the private Xvfb): a
    headless Chrome is the first thing a bot check reads.
  - **`navigator.webdriver` is turned off** with `--disable-blink-features=AutomationControlled`.
  - **No `Runtime.enable` trace.** The worker drives Chrome through `patchright-core` — the same Playwright release as
    the stock worker (one test pins both to `PLAYWRIGHT_REACHED_VERSION`), so the private reach `fields.ts` makes into
    Playwright, and the sealed pages, work unchanged — instead of `playwright-core`, which enables the DevTools Runtime
    domain on every page, a thing a page can detect. The price: **the page's console is not captured** in a stealth
    browser (that needs the same domain), and its console log says so first rather than looking like a quiet page.
  - **Time zone and language follow the proxy.** With a proxy, the exit's country and zone are read through it
    (`ipinfo.io`, asked with the same sign-in as the proxy test, once per launch) and set as the browser's `TZ`, `--lang` and
    `--accept-lang`, so the page's clock and `navigator.languages` match where it appears to be. Only a country the daemon has a
    language for sets one; an answer it cannot read, or no proxy at all, leaves the machine's own zone and language.
  - **The captcha solver** (above) solves the token checks the recogniser flags.
  - **What it needs.** Linux needs Xvfb (a launch without it is refused with the one-line fix, never started headless); on macOS
    the window is visible on the desktop. The stealth worker is about 13 MB larger (it carries `patchright-core` beside `playwright-core`).
  - **Turning it off does not touch a running browser.** `on` → `off` applies to the next launch: a stealth Chrome that is
    already running keeps running as it was until it closes or the machine's browser is restarted.
  - **The per-identity opt-out is asked per identity:** each identity's Chrome (below) launches with the answer for its own key.
  - **No patched engine.** One was measured (fingerprint-chromium 150, fetched by hash, three runs per layer, direct IP) and it did
    worse than the stock browser with this layer: 3 of 7 checks against 5 of 7 (it fails the user-agent test and Navia's Cloudflare
    check never cleared), and it is an extra binary to download. So `engine` has one value, `chromium`.
  - Still to come, on its own: a stable fingerprint per identity.
- **The audit log** ([audit.md](audit.md)) records metadata only: `browser.stealth.switched` (from, to) when the switch
  really changes — a held `on` leaves no record until it is confirmed — and, as the layers arrive,
  `browser.stealth.session`, `browser.captcha.solve` and `browser.captcha.cap-reached` (identity key, never an
  email; hosts, kinds, outcomes, times, estimated cost). **Never** a token, a site key, a page, a cookie or a
  secret: the shapes are closed and tested for that.
- **Site terms.** Hiding that a browser is automated, and solving captchas, can break a site's terms of use.
  It is your call, site by site. Ferretry never signs in anywhere on its own beyond what you set up, and a bank
  can lock an account for unusual access.

## Tab icons: read, never fetched

A browser tab in the app draws the page's own icon (a PNG, ICO, JPEG or WebP of at most 8 KiB and 256 px a side) instead
of the globe. **No SVG ever leaves the worker**: when no raster icon passes, an SVG the page names (at most 32 KiB, from what Chrome
itself fetched or from the page's own `data:image/svg+xml` link, and an SVG only if its response type AND its bytes say so) is
drawn by that same Chrome as an `<img>` onto a fixed 32 px canvas in the DevTools isolated world the reader already uses, and only the
resulting PNG goes on, through the same byte checks (exactly 32 x 32, 8 KiB). An SVG in an `<img>` runs no script and loads nothing
(the tests count the requests: zero), the bytes are a call argument and never put into a document, there is one draw at a time per
page with a 1 s limit and no retry, and a page whose own content security policy would refuse a `data:` image is never asked to draw: a refused image is an event and
a report the page could read, so the tab stays on the globe ("unsupported"; news.ycombinator.com is one). The policy is **Chrome's own
answer** (`Network.getSecurityIsolationStatus` for the frame, asked right before the draw; every header, `<meta>`, enforced and
report-only policy in force, already split), never parsed from headers or markup here; no answer, or an answer that is not clear, is no
draw, and a Chrome older than 154 (the first measured to list policies; CI pins 156) is no draw, since it would leave the list out whatever
the page says. **The worker sends no request to get it.** The page is only read, in a DevTools isolated world, for its
`link rel=icon` addresses; the picture is what **Chrome itself already fetched** for the page, taken from Chrome's own DevTools record of
the page (never Playwright's body reader, which can fall back to a network request): only a request of type `Other` made by the
**main frame for the page's current document** and named by that document as its icon is read; its decoded size is counted as it
arrives and past 8 KiB it is refused without its body ever being asked for; the body is asked of Chrome's own buffer
(`Network.getResponseBody`, no network fallback) only after it finished, one read at a time; a navigation discards a read in
flight and everything kept. The picture is checked byte by byte before anything leaves the worker, then again by the daemon and
by the wire schema. There is therefore no destination, route, proxy, local-network or window question for the lookup to get
wrong. Measured on a real Chrome 154 (headless and headed alike): 4 of 7 popular sites give a usable picture on the first visit
to a profile (2 more were SVG-only and refused before SVGs were drawn, and 1 names no icon link), 0 of 7 on a later visit, because Chrome's own icon cache
issues no request; Chrome fetches an implicit `/favicon.ico` in the browser process, where no page event sees it.

**What Chrome itself keeps, the worker reads.** Chrome keeps every icon it fetched in the profile's `Default/Favicons` and then does not
fetch it again, so a site the profile had seen before (a revisit, or any visit after a restart) made no request to watch. The worker
reads that file (a copy named `Favicons-fy-copy` beside it in the profile, owner-only from its creation and unlinked as soon as it is open,
because Chrome holds the file locked; a worker killed in between leaves that one file and the next read removes it; refused above
16 MiB or while Chrome is writing it) for the icon address the page's own document named, and the picture, which Chrome already
scaled to 16 and 32 px, goes through the same byte checks as a fetched one. It sends nothing, runs nothing in a page, serves one
identity's Chrome only, and gives it to the profile's own pages only: an incognito or secure page is watched like any other but reads no store, because
the store tells which sites the shared profile has visited. Chrome writes a new icon to that file about 10 s
after it fetched it; until then the first visit is the watcher's and the memory below. Measured on a real Chrome 154: 0 requests and
nothing seen on every revisit that was not a reload, in the same run and after a restart; with the file read, the icon shows.

**What an identity has shown, it remembers, in RAM only.** Each identity keeps a small memory of icons per origin (at most 500
origins, least recently used forgotten first, only icons that passed every check). **It is never written to disk**: no file, no
flush, nothing that could keep a value the status would hide, and it is lost when the daemon restarts, after which a tab shows
Chrome's own kept icon (above) or the globe. A later page of that origin shows the remembered icon with no request at all; a tab
shows the globe and its reason only for an origin that identity has not shown an icon for since the daemon started. The memory is
**per identity and never shared** (a stealth or proxied identity's origins reach no other identity), it is **not written for or read by
a page that is not attested to be in the identity's own profile** (incognito and secure pages), it is checked with the status's own
redaction (an icon, or the origin it is kept under, that the status would change is neither kept nor shown), and it lives on the
daemon's machine even when the identity's Chrome runs on a worker.

**A protected context shows no icon.** Once a native password or one-time code of any length has been typed into a browser
context, the same decision that withholds PDFs and downloads withholds every tab icon of that context: an icon is opaque
attacker-chosen bytes that no text mask can judge, so the status carries neither an icon nor a reason and the memory neither
keeps nor shows one for those pages, until that identity's browser is restarted.

## The last picture of a page that stands still

A page that stops moving sends Chrome's screencast nothing more, so the picture a viewer is left with is the last one that reached it, and it must be the page as it ends. Two things used to throw that last picture away, and neither does now:

- **The daemon's frame governor never refuses a picture for a full window.** When as many pictures wait for their acknowledgement as the window holds, the oldest acknowledgement is released and the newest picture is kept (it replaces the one waiting for its turn). Pictures that arrive in a bunch inside one interval therefore end on the last of them.
- **A picture Chrome made earlier never replaces one it made later.** Chrome turns several pictures into JPEGs at once and hands each over when its own is done, so a small plain picture can arrive before a big one taken just before it. The worker reads the stamp Chrome puts on every picture, acknowledges and drops one that is older than the newest by less than two seconds, and takes a picture with no stamp, or a stamp that steps far back (the computer's clock was set back), as it always did. The stamp starts anew with every cast.

Neither touches the guard: every picture that is sent still passes the capture's own check, and nothing skips it. They were measured with a real Chrome on a test server (a page that scrolls and then turns plain, 20 runs: the plain picture was the last one in every run, where it was lost in roughly a third of the runs before); not measured on a small ARM computer.

**Declared gap:** when the computer's clock is set back by less than two seconds and the page then stands still, its last picture can still be missing until the next change, because a stamp that little older is taken for one that was overtaken.

## Honest limits

- **Some sites challenge anyway.** Plenty of sites score the network, not the browser: a datacenter IP —
  an EC2 or any cloud VM — is challenged, rate-limited or refused however ordinary the browser is. Real
  window cannot change where your traffic comes from; only running the daemon on a residential connection
  (your own machine) does.
- **A virtual screen has no GPU.** On Linux, Chrome under Xvfb renders WebGL in software (SwiftShader),
  and a site that fingerprints graphics can see that. Ferretry does not disguise it.
- **macOS windows are real windows.** In Real window mode on a Mac, each page the browser opens is a
  Chrome window on your desktop. They are not hidden or moved off-screen.
- **Agents share what you sign in to.** The profile is the machine's agent profile; anything you sign in
  to there, your agents can use. Use an incognito page (its own throwaway cookies) for anything they
  should not.

## Loopback ports

The agent browser's DevTools port, the proxy sign-in relay and the sign-in window's screen share are
listeners on this machine's loopback. By default (`browserPorts: random`) each gets a free port every
time. On a host that other people also log in to, any of them can reach those ports, so a host admin can
fence **fixed** ports per user with a firewall rule, and each user pins theirs in `machine.yaml`:

```yaml
browserPorts: per-user # random (default) | per-user | { cdp: 20004, relay: 20005, vnc: 20006 }
```

- `per-user` derives the ports from your user id: `base + (uid − 1000) × 4` for `cdp`, then `+1` for `relay`
  and `+2` for `vnc`. The base is 20000 unless the admin's firewall file moves it. A uid below 1000, or a
  port past 32767, is refused with a sentence; set explicit ports or ask for another base.
- Explicit ports are three different numbers between 1024 and 65535.
- It is read when the browser or the sign-in window starts, like Browser mode. `random` behaves exactly as
  before.
- `fy browser firewall entry` prints the one line to give your host admin for
  `/etc/ferretry/loopback-firewall.conf` (`user <uid>`, or `user <uid> <cdp> <relay> <vnc>`). It says
  "set browserPorts first" when you are on `random`.

### The firewall is read, never trusted blindly

While `browserPorts` is not `random`, the daemon reads the host's marker (`/run/ferretry/loopback-firewall.json`)
when the browser starts and every five minutes, and shows one of these states. Several can hold at once; the
first in this list wins.

| State        | Means                                                                                      |
| ------------ | ------------------------------------------------------------------------------------------ |
| `failed`     | the last check connected to one of your ports as another user: the rule did not protect it |
| `missing`    | no marker, or the last check did not find your rule                                        |
| `stale`      | the marker does not list your user, or lists other ports for it                            |
| `unverified` | no check for 15 minutes: the 5-minute firewall check is not running                        |
| `applied`    | your ports are listed and a recent check agrees                                            |

Anything but `applied` is a warning: a note on the Browser tab, a line in `fy daemon status`, a row in
`fy doctor`, and a daemon notice each time the state **changes** (not every five minutes). Each says what to
ask the host admin. It never stops the browser by itself.

```yaml
browserFirewallFailure: warn # warn (default) | refuse
```

With `refuse`, a browser start on a fixed port is declined, with one sentence naming the remedy, while your own
user shows `failed`. A browser that is already running is not stopped. `unverified`, `missing` and `stale` only warn.

## An identity on a worker machine

`identities.<key>.machine: <worker device id>` ([remotes.md](remotes.md); the id shown in Settings › Machines is the recommended value, a worker's name also works for an identity with no proxy sign-in) puts that identity's profile and its Chrome on a worker machine. A
profile lives on **exactly one** machine, and moving it is an explicit act: a launch for a machine that is not linked refuses with a
sentence and **never falls back to this one** (that would make a second copy of the profile).

- **The daemon decides, the worker machine carries out.** Mode, proxy (and its sign-in), stealth and the page-id prefix are decided here
  from the same reads as a local launch and sent as one `launch` document (`RemoteBrowserLaunchSchema`). Chrome, its DevTools port and
  the proxy sign-in relay all stay on the far machine; the DevTools port is never exposed over the link or the network.
- **The proxy's sign-in does cross the link** (the declared gap in [secrets.md](secrets.md#a-proxys-sign-in-on-a-worker-machine-a-declared-gap)):
  only for an identity the owner placed on that worker, only to the worker whose **device id** `machine:` names (a name is refused), only
  after `browser.proxy-credential.sent` (identity and worker id, no value) is written, inside the end-to-end encrypted session, in that one
  document. The relay that answers the proxy's challenge runs on the worker, in memory, so Chrome never holds it.
- **Leaving the worker closes the browser.** When the configuration in effect moves an identity to another machine, changes its proxy
  or removes it, its browser on the worker is closed over the link and its pages end with "this identity moved off its machine or
  changed its proxy, so its browser was closed", so the sign-in does not stay in the worker's memory.
- **What the owner types there goes there.** A value typed into a remote page (`browser_request_input`, `secure_paste`) crosses to the
  worker, because the page is there ([secrets.md](secrets.md#a-proxys-sign-in-on-a-worker-machine-a-declared-gap)).
- **What is not carried yet:** downloads, PDFs and uploads (their files are on the worker's disk) refuse in a sentence naming the machine, and the
  browser program there refuses them too ([remotes.md](remotes.md#the-browser-driver-the-workers-half)); the sign-in window does not open for a remote identity.
- **Offline mid-session:** the page's browser ends, what was waiting is told "The machine "…" went offline, so its browser ended.", and the
  next launch refuses naming the machine.

## Picture in Browser: how often a page is drawn

Settings › This device › **Picture in Browser** is one choice per device: **Automatic**, **Sharp**, **Smooth** or **Save data**. The
screen, not the daemon, knows the live way (direct, WebRTC, tunnel or relay) of the machine the tab belongs to, so it decides the
number and sends it as one small message on its own display stream (`{"picture":"smooth","fps":30}`), again whenever the choice or the
way changes. The daemon says it understands the message (`{"pictureWish":1}`, right behind its hello) and only then is it sent: an older
daemon is never sent it, an older screen ignores the frame.

| Choice    | While the page moves                                                |
| --------- | ------------------------------------------------------------------- |
| Automatic | 15 a second, fewer while the way cannot take them                   |
| Sharp     | 15 a second; at home every one of them crisp, then 8 to 11 a second |
| Smooth    | up to 30 a second at home (a direct or WebRTC way), 15 on the way   |
| Save data | 5 a second                                                          |

- **The daemon bounds the number** from 5 to 30 and keeps its own measure: a way that cannot take a picture for 200 ms (or drops one)
  slows **that viewer** to 5 a second for two quiet seconds. Frames are replaced, never queued, and nobody else is held.
- **A page's cast follows its quickest viewer** (`stream/cast-pace.ts`): the time between pictures is the smallest of what its viewers
  wish (a viewer that asked for nothing counts at the ordinary 15 a second and is held to it), changed at most once a second. A
  viewer that leaves, or moves to another page, takes its wish along.
- **Sharp at home is crisp in motion too.** The screen adds `"crisp":true` to its message on a direct or WebRTC way. The page is then drawn
  at the full pixels of the screen for every change, not only when it stands still: up to five times the data, 8 to 11 pictures a second.
  It is so only while **every** viewer of the page wishes it, on a screen with more than one pixel per point. A way that falls behind gets
  the ordinary pictures until it was quiet for ten seconds; a shot that is refused (a key is being typed, a secret field came) is replaced
  by the ordinary picture.
- **A page that is scrolled keeps moving on the screen.** A wheel, and a move with no button down, hold back no picture
  (`worker/passing-input.ts`). A press, a drag and every key do, until the page was looked at again, and on a page with a secret field, or one
  that could not be looked at first, a scroll does too. A scroll that waits takes in what follows it (`stream/joined-input.ts`), so a slow
  page does not go on scrolling after the finger stopped.
- **Every choice ends with one crisp picture** (JPEG quality 80, against 50 while the page moves) after the page stood still for
  150 ms. A page with a masked secret field is drawn as before.
- Not measured on a small computer.
