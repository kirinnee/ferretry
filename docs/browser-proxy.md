# Browser user agent and proxy

Two things about how the machine's one agent browser (the Chrome the browser pane streams and the agents'
browser tools drive — see [browser-mode.md](browser-mode.md)) presents itself to the network.

## The user agent is the real browser's, honestly

A **headless** Chrome announces itself in its user agent: `…AppleWebKit/537.36 (KHTML, like Gecko)
HeadlessChrome/154.0.0.0 Safari/537.36`. That `HeadlessChrome` token is the **only** thing that differs from
the same Chrome with a window — its client hints (`Sec-CH-UA`) already say Google Chrome — and many sites
treat it as "a bot" and serve a block page.

What changes, exactly:

- A headless browser starts with one extra switch, `--user-agent=Mozilla/5.0 (<platform>) AppleWebKit/537.36
(KHTML, like Gecko) Chrome/<major>.0.0.0 Safari/537.36`.
- `<major>` is the installed Chrome's own version (what `chrome --version` prints), and `<platform>` is the
  platform token Chrome itself uses on this OS: `X11; Linux x86_64` / `X11; Linux aarch64`,
  `Macintosh; Intel Mac OS X 10_15_7` (the value Chrome has frozen at), or `Windows NT 10.0; Win64; x64`.
- If the version or the OS is not recognised, **no switch is passed** and the browser says whatever it says.
- A **Real window** browser is not headless and already sends the ordinary token, so nothing is passed.

What does NOT change: no other browser, device, OS or version is ever claimed, no client hint, screen,
WebGL, canvas, language or timezone value is touched, and no automation switch is hidden or added
([browser-mode.md](browser-mode.md) holds that line). The result is the string the same Chrome would send with
a window. It is not a disguise; a site that blocks automation on other evidence will still block it.

## Browser proxy

Set per machine, in `machine.yaml` or in the app under Settings › a machine › **Browser** (the one home for the
browser: its mode, this proxy, a user-agent note and a live status). Empty means
the browser goes direct (the default).

```yaml
browserProxy:
  url: socks5://proxy.example:1080 # http://, https:// or socks5:// — only scheme, host and port
  bypass: ['*.internal.example', '10.0.0.0/8', '<local>'] # optional: hosts that skip the proxy
  username: ${secret:PROXY_USER} # optional, both or neither
  password: ${secret:PROXY_PASSWORD}
```

- **The address never carries a user name or password.** `fy config check` and the app refuse
  `http://user:pass@host`. Credentials are `${secret:NAME}` references to the machine's secret store
  ([secrets.md](secrets.md): `fy secret set NAME`), so the value is in neither the file nor the app, and
  nothing here can read it back. The tab opens with a **Now:** line saying what is saved (the address, whether it
  signs in, how many addresses it skips, or that there is no proxy). It has write-only **Username** and **Password**
  fields: what is typed is stored through `POST /v1/secrets` under `PROXY_USER` / `PROXY_PASSWORD` when you press
  **Save and test** or **Test proxy** (the value goes to the daemon, is never returned and is cleared from the form once
  stored), and the setting points at that name. **Save and test** tries the proxy as typed first and saves it only if it works,
  except when its sign-in names a secret the saved settings do not name yet: the daemon reads a proxy's secrets only
  for the settings in effect (for a test and a launch alike), so that sign-in cannot be tried first. It is stored,
  the setting is saved (held for the owner), the proxy in effect stays, and **Test proxy** tries the new one once you
  confirm it. **Test proxy** says so, and stores nothing, for such a sign-in. The proxy path reads only
  `PROXY_USER` and `PROXY_PASSWORD`: any other secret name in a proxy setting (the captcha solver's key included)
  is refused before it is looked up. A credential that is already stored shows as a masked, read-only box with
  **Replace** and **Remove**, never the value; Remove detaches it from the proxy and leaves the secret in the store
  (Settings › Secrets deletes it). A small **Use a different stored secret** link opens the two secret-name boxes. The
  store keeps values of at least 8 characters (a redaction rule), so a shorter one gets a one-line error on that field
  and is never sent.
- **Applied at launch.** The browser reads the setting every time it starts, so a change applies the next
  time it starts; a browser already running keeps its network route until it stops (it stops after 15 idle
  minutes, or with `fy browser stop`).
- **A new or re-aimed proxy is held for the owner** ([config-files.md](config-files.md)): a writable proxy
  could aim a stored secret at somebody else's server, so setting one, or changing its address or secrets,
  waits for approval. Turning it off, or editing only the bypass list, applies at once.
- **Shown where you work.** A running browser that goes through a proxy carries a **via proxy** chip in the
  browser pane's status bar; its tooltip names the address and whether it signs in, never a credential.
- **`fy config check` validates it**: a bad scheme, an address with a path or credentials, a malformed
  bypass entry, a lone username or password, or a value that is not a `${secret:NAME}` reference.

### What Chrome is told

`--proxy-server=<url>`, `--proxy-bypass-list=<entries joined by ;>` when there are any, and
`--force-webrtc-ip-handling-policy=disable_non_proxied_udp`, so WebRTC cannot reach around the proxy and
reveal this machine's address.

### Credentials

Chrome's `--proxy-server` has no place for a user name or password. When credentials are configured, the
daemon starts a **sign-in relay** on a loopback port (`127.0.0.1`, chosen by the OS) for the life of that
browser, points Chrome at it as a plain HTTP proxy, and the relay reaches the real proxy, adding the
credentials: HTTP Basic (`Proxy-Authorization`) for an `http`/`https` proxy, and username/password
(RFC 1929) for `socks5`. With no credentials there is no relay and Chrome talks to the proxy directly.

It **fails closed**: if a named secret is not in the store the browser refuses to start, with one sentence
naming the secret and `fy secret set NAME`; it never falls back to direct, and a relay failure answers the
page with an error rather than a direct connection.

### Honest limits

- **Loopback is open to this machine.** Any other process on this host can connect to the relay's port while
  the browser runs and borrow the proxy's credentials. It listens on loopback only and is closed with the
  browser, but a host you do not trust with a proxy login is not made safe by it.
- **The sign-in window is not proxied.** The window you open to sign in to a site yourself
  (the VNC login window) is a separate browser and goes direct.
- **A proxy does not make a bot a person.** Datacenter proxy addresses are still recognised as datacenter
  addresses; use a proxy whose exit you trust to look the way you need.
- **A missing `machine.yaml`** is read as "no proxy": a machine that has never been set up goes direct. An
  invalid file is refused at edit time by `fy config check`.
- **One proxy per machine, unless an identity has its own.** An identity's `proxy:` entry in `browsers.yaml`
  (`identities.<key>.proxy`, the same shape) replaces the machine's for that identity's Chrome, and a credentialed one gets its
  own sign-in relay. Setting or changing one is a loosening, held for the owner like the machine's. There is no per-site or
  per-agent routing beyond the bypass list.
  - **Where it is set.** Settings › Browser › **Identities** adds an identity, with an optional proxy **address** of its own
    (`identities.<key>.proxy.url`): the app writes it into `browsers.yaml` through the config write, the daemon holds it for the
    owner, and the row says "Waits for you" until it is confirmed. The list shows each identity's proxy **by name only**
    (`host:port`, and whether it is the identity's own or the machine's) — never a credential or a secret name. Credentials for an
    identity's proxy are `${secret:NAME}` references written in the file; the form does not take them.
    A running identity's **Now** label comes from its launch proxy. When that differs from the configured setting,
    **Next launch** shows the new setting separately, including a switch to or from direct traffic.
  - **A credentialed proxy launches** for either: the daemon reads the proxy's `${secret:NAME}` references through the kernel's own-secret
    rule at the moment the browser starts, uses the values only to answer the proxy's sign-in, and they never reach a ferret, a page,
    a log or a transcript. **Only `PROXY_USER` and `PROXY_PASSWORD` can be named** (the two Browsers declares, and the ones the app
    stores under): any other name refuses the launch with a sentence naming it and those two, never a value. **GAP:** per-proxy names
    need a kernel permission that matches a name pattern, which belongs to the proxy pool work, not here.

## Test proxy

Settings › a machine › **Browser** has a **Test proxy** button (it stays pressable when the form is invalid
and then says plainly what to fix instead of calling the daemon), and `fy browser proxy test` does the same
from a terminal. It answers "does this proxy work, and is my traffic really leaving through it?" without
starting the agent browser.

- **What it does.** The daemon opens one short-lived connection through the proxy (the saved one, or the one
  being edited and not yet saved), asks a single neutral HTTPS endpoint for the address it sees, and closes.
  It reports **reachable or not**, the **error class**, the **round-trip time in ms** and the **egress IP** the
  endpoint saw, which is the proxy's own when it works. In the CLI, `fy browser proxy test` tests the saved
  proxy; add `--url` (and `--bypass`, `--username-secret`, `--password-secret` as secret _names_) to test one
  that is not saved.
- **Error classes.** `dns` (a name did not resolve), `connect` (nothing accepted a connection at the proxy's
  address), `auth` (the proxy answered 407 or refused the user name and password), `tls` (the secure step
  failed), `timeout` (no answer within 10 s), `proxy` (the proxy answered but would not open the connection),
  `secret` (a secret the setting names is not in this machine's store), `no-proxy` (nothing saved and nothing
  given) and `other`.
- **Nothing is kept and nothing leaks.** The credentials are resolved inside the daemon from the secret store
  and never shown or returned; the result carries a class, one sentence, a time and the egress address, and no
  header, no proxy address and no URL. The audit log records `browser.proxy-tested` by name with the outcome
  class and the time, never the proxy or the address ([audit.md](audit.md)).
- **Testing an unsaved proxy is allowed.** A test is not a save, so it does not wait for the owner's approval
  the way saving a new proxy does ([config-files.md](config-files.md)). That is exactly why it is owner-only: a
  test signs in with the secrets a setting names, so an agent that could run one against an address of its
  choosing could send a stored secret to a server it controls. **An agent or a Warden is refused**, and a
  paired device confirms with a passkey like any other act that touches the machine's secrets. The route is
  `POST /v1/browser/proxy/test`; `GET /v1/browser/state` is the machine-wide status line (running or stopped,
  and the proxy it started with).
- **The test endpoint** is `api64.ipify.org`, reached over TLS through the proxy. A proxy that cannot reach it
  fails the test even if it is fine for other sites.
- **The location endpoint** is `ipinfo.io`, reached the same way, and asked only when a stealth browser starts behind a
  proxy ([browser-mode.md](browser-mode.md#stealth)): it answers the country and time zone of the exit address, which set the
  browser's zone and language. It sees the exit address, which every site the browser visits sees too, and nothing else.
