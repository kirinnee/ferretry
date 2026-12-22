# Proxies

`proxies.yaml` holds **a pool of proxies** and **one switch for the machine**. The plugin (`packages/plugins/proxies`)
owns the file and resolves it; other plugins read the pool through its port. Design:
<https://ferretry-surfaces.pages.dev/proxies/>. Browser identities that pick from the pool (X3) are
[below](#browser-identities); the machine forwarder ([below](#the-machine-forwarder)) is built on this.

```yaml
pool:
  us1:
    url: socks5://proxy.example:1080 # http:// or socks5://, host and port only
    username: ${secret:PROXY_POOL_US1_USER} # both or neither
    password: ${secret:PROXY_POOL_US1_PASS}
  eu1:
    url: http://eu.example:3128 # no sign-in
machine:
  via: us1 # off (default) or a name from the pool
  onDown: stop # stop (default) or direct
  scope: [ferrets] # v1 accepts only ferrets
```

## Rules

- **The address never carries a user name or password.** `fy config check` refuses `http://user:pass@host`.
- **Credentials are `${secret:PROXY_POOL_…}` references**, as a pair. A reference to any other secret is refused by the file's
  own check, not only at run time. Store the value with `fy secret set PROXY_POOL_US1_PASS`.
- **`via` must name a proxy of the pool, or `off`.** A typo is refused; it never silently means "off".
- **`onDown: stop`** is the default: with the proxy down, nothing leaves the machine by its own address. `direct` lets it.
- **`scope`** lists what the switch covers. v1 covers what ferrets start (`ferrets`) and accepts nothing else. The
  daemon's own traffic can be added later as one more word, which `proxiesLoosens` already holds for the owner.
  SSH and the relay link are never routed through it.
- A pool name is 1 to 32 lower-case letters, digits or `-`. At most 64 proxies.

## Held for the owner

An edit applies at once when it only tightens. These wait for the owner ([config-files.md](config-files.md)):

| Edit                                                             | Why                                                  |
| ---------------------------------------------------------------- | ---------------------------------------------------- |
| a proxy new to the pool, or an existing one with another address | a proxy sees every host that goes through it         |
| an existing proxy given other credentials                        | a stored secret would be sent to that address        |
| any new `${secret:NAME}` reference                               | the kernel's own rule: only the owner adds one       |
| `machine.via` newly set, or re-aimed at another proxy            | traffic starts to reach a proxy                      |
| `machine.onDown: direct`                                         | a dead proxy then sends traffic out the real address |
| `scope` gaining a word (not reachable in v1)                     | more traffic would go through the proxy              |

Removing a proxy, `via: off`, `onDown: stop` and a narrower scope apply at once. An agent cannot write `proxies.yaml`:
it is not in the files an agent may name (`host/config/agent-reach.ts`).

## Browser identities

`browsers.yaml` lets each identity use the pool (the owner's 17 Dec ruling: rotate or sticky, per profile):

```yaml
identities:
  work:
    proxyMode: sticky # keep one proxy
    pool: us1 # which one; absent: the one it used last
  scratch:
    proxyMode: rotate # the next proxy each session
```

**The pool is off until the owner turns it on for an identity.** An identity whose `browsers.yaml` entry has neither
`proxyMode` nor `pool` goes exactly as it did before the pool existed (its own `proxy:`, else the machine's, else
direct), whatever `proxies.yaml` holds. Writing `proxyMode` or `pool` is the opt-in:

| Written                         | The identity                                                                                          |
| ------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `proxyMode: sticky` (or `pool`) | **sticky**: the named one, else the proxy it used last (`proxy-last.json`), else the first that works |
| `proxyMode: rotate`             | **rotate**: a different proxy from the last, round the pool in name order                             |

- **A dead sticky proxy waits and tells.** If it is gone from the pool (an emptied pool included), Proxies is off, missing a secret or not answering, the launch is
  refused with a sentence naming it. It never takes another address: a logged-in account seen from a new place can be flagged.
- **Rotate** skips an entry that is down, reuses the last only when nothing else works, and waits (never goes direct) when none does.
- **Which wins:** the identity's own `proxy:`, then the pool for an identity that wrote `proxyMode` or `pool`, then the
  machine-wide `proxy:` of `browsers.yaml`. With Proxies off an identity that opted in refuses; it never goes direct.
- **Held for the owner:** any change of which proxy an identity uses, except onto a stricter setting: the pool newly on
  (leaving the machine proxy or direct), the pool off again, an identity newly `rotate`, a pool entry newly named or
  changed. Rotate to sticky, and sticky dropping its named entry, apply at once. Secrets come only through Proxies' port (`ProxiesApi.pool()`),
  revealed inside the daemon.
- `proxyMode` or `pool` together with `proxy:` on one identity is refused; so is `pool` with `rotate`.
- Liveness is one probe through the proxy (`TunnelProxyProbe`), made only for the entry about to be used.

## The port

`ProxiesPort` (`@ferretry/plugin-proxies/contract`) answers, from the file in effect at each call (a held or broken
edit is never served): `machine()`, `resolve(name)` and `pool()`. An entry is a `scheme`, a `url` (`scheme://host:port`)
and, when it signs in, a username and password as `OwnSecret` values, masked in every log, JSON body and string, and
readable only with `reveal()`. **No route or command returns a value.** A secret that cannot be
resolved makes that one entry `unusable`, naming the secret and why (`unknown`, `not_configured`), so a caller fails
closed on it and the rest of the pool stays usable.

A plugin that `uses` this port may call `reveal()` on any proxy's credentials: that is the point of the port, and it
stays inside the daemon. Nothing but a plugin's own build can reach it.

## The machine forwarder

While `machine.via` names a proxy and `scope` holds `ferrets`, every ferret the daemon starts, **and every terminal and
job an agent opens**, gets `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY` (and the lower-case spellings) pointed at a **loopback forwarder** of
the daemon, and `NO_PROXY=127.0.0.1,localhost`. The forwarder signs in to the proxy for the caller (so no credential is ever
in a pane's environment or a process list) and **splices bytes both ways as they arrive**: no buffering, so a server-sent
event or a long poll reaches the tool as written. This is the **soft route**: it covers tools that honour the variables
(`curl`, `git`, `gh`, Node, Python, Claude Code); a program that ignores them is not stopped here (hard enforcement is
the next piece).

| Switch                       | A connection to the forwarder                                                            |
| ---------------------------- | ---------------------------------------------------------------------------------------- |
| `via` a proxy that works     | goes through that proxy                                                                  |
| proxy down, `onDown: stop`   | refused with a sentence (502); the target is never dialled                               |
| proxy down, `onDown: direct` | dialled direct (a loosening, so held for the owner)                                      |
| `via: off`                   | dialled direct: a pane that kept the variables keeps working. New panes get no variables |

"Down" is: the proxy cannot be reached, refuses the sign-in, or a secret it names is not usable. A refused sign-in is never
a reason to go direct under `stop`. A proxy that is **up** and refuses one target (a `403`, a SOCKS ruleset refusal, a host it
cannot reach) is **not down**: that request is answered 502 under `stop` and `direct` alike, so the proxy's own block is never
bypassed.

**Terminals and jobs.** A terminal or job is started by the daemon's tmux server, not as a child of the ferret, so it does not
inherit the ferret's environment. Terminals asks Proxies' port (`ferretEnvironment()`, the same answer the ferret's own launch
part gets) at every open and adds it to the pane, **only when an agent opened it** (the opener the daemon derived from the
credential, recorded on the pane). A terminal the **owner** opens from the app is the person's own shell and is not routed:
`scope: ferrets` is the ferrets' work. If the forwarder cannot start, the agent's open is **refused**, never started around
the proxy. Panes that already exist keep the environment they were opened with (turning the switch on or off applies to the next
open).

**Who may use it.** It binds `127.0.0.1` only, drops any other peer, and answers only a caller that presents the machine's
forwarder token (`state/proxies/forwarder.json`, `0600`; the panes the daemon started carry it in their proxy URL). Another
user of the box, a browser page or the LAN cannot use it as an open proxy. The token only opens this listener: it is not a
proxy credential, and it is never forwarded. The port and token outlive a daemon restart so running panes keep working; if the
saved port is taken the forwarder takes another and panes started before must be restarted. A damaged file is replaced.

**What does NOT go through it.** SSH, the relay link, the tunnel and WebRTC, and the daemon's own traffic: they never
connect to the forwarder, and nothing here sets a variable on the daemon. `scope` is the one place "daemon traffic too" is
added later. Plain `http://` requests are sent on through a `CONNECT` tunnel to port 80, so an HTTP proxy that allows
`CONNECT` only to 443 refuses them; HTTPS is unaffected.

**Claude Code and repo settings.** A repo's own `.claude/settings*.json` `env` can still set `HTTPS_PROXY` for that Claude
(the `*_PROXY` refusal in `claude-code/daemon/lib/harness/launch.ts` is a declared follow-up, not code: the pin list leaves
the proxy variables alone on purpose, for the TLS reason written there). That is a soft-route gap, closed only by hard
enforcement; with TLS verified a hostile proxy sees `CONNECT host:443`, not the bearer token.

A launch that needs the forwarder and cannot start it is **refused** ("required" launch part), never started around the proxy.

## A proxy's sign-in

The Proxy tab never writes a secret itself. Adding a proxy writes `proxies.yaml` first (the entry names `${secret:PROXY_POOL_<NAME>_USER}` and
`…_PASS`), then hands the username and password to `POST /v1/proxies/:name/sign-in` (`secrets.configure`, a person's route, audited as
`proxy.sign-in-filed` by proxy name only). The daemon files them with the Vault's **create-only** write, and only when:

- **the exact approved revision and entry are in effect.** A held add files nothing. The tab binds its draft to the returned revision,
  address and secret references, checks that approval put that version into effect, and clears the boxes on replacement or decline.
  Backgrounding or leaving clears the typed values too. The approved row's **Finish sign-in** accepts fresh input without removing
  the proxy or approving it again. The daemon pins the same revision and entry through its writes.
- **the names are free.** A secret the Vault already holds is never replaced. A conflict has one generic response, independent of whether
  the submitted values match anything stored. Only a retry carrying the original filing request id can reuse its success receipt;
  the daemon never asks the Vault to compare supplied and stored values.

**Removing a proxy leaves its sign-in in Secrets.** The app asks before removing a pool entry and offers an **Also delete its sign-in** tick, off by default. The confirmation names the entry's actual `PROXY_POOL_` references; names every other pool proxy that uses one of them (read from the `proxies.yaml` text the page already holds); and uses the existing owner Secrets listing to warn about an **In every terminal** mark or a `vault.yaml` recipe that names one. That listing shows only `vault.yaml` recipes, so the dialog says that Runtimes and MCP servers are not checked. If that listing cannot be checked, remove just the proxy and manage the credentials in Secrets later.

The tick is the owner's explicit act: after the pool removal applies, the app calls the existing person-only secret DELETE route for each named field, with its existing `secrets.configure` and passkey checks. Deletion removes a mark too; it can break another proxy or recipe that uses the same name, which the confirmation says before the owner proceeds. A refusal says why; that field stays stored. There is no plugin delete grant, cross-config scan, automatic sweep or retention list. Removing a proxy without the tick leaves its credentials in Secrets until the owner deletes them there. Adding a proxy again under that name finds them still stored and never replaces them, and the page says so: change the sign-in in Secrets.

**A filing can be retried without comparing values.** The Vault records a value-free request UUID together with ownership before committing each value. The same request can acknowledge only its exact current owned write, checked inside the Vault write turn; an owner rotation or a different request is a conflict. A second-field failure leaves the first field stored. Retrying that same filing can complete it without replacing or deleting either field. Bounded successful request receipts contain ids and revisions, never values. A receipt-store failure is a refusal. Gate alone records the route's declared `proxy.sign-in-filed` audit.

## Seeing it

`fy proxies` (`GET /v1/proxies`, a person's read, `fleet.configure`) prints the switch and each proxy's address, whether it
signs in and whether it is usable now. An unusable one names the secret and why; no value is in the answer. There is no
screen yet: the settings UI (X7) reads the same route.

## Hard enforcement: plan, not built

**Status: parked.** Nothing here is built and nothing is built until the owner agrees to the one step below. Until then
the route is the soft one above.

**What it would do.** Make the soft route a hard one for Linux: a program that ignores `HTTP(S)_PROXY` still leaves
through the forwarder, because the network itself sends it there.

**The plan.**

1. One network rule (nftables) redirects outgoing TCP from the ferret slice (the cgroup every ferret starts in) to the
   forwarder's loopback port.
2. SSH, the daemon and the link to your devices are not in that slice, so they stay direct by construction. A dead proxy
   still cannot lock you out.
3. Rule text is generated by the daemon from `scope` and the forwarder port, so `scope` gaining a word later (daemon
   traffic too) is one more generated rule and no redo.
4. The forwarder needs a second, transparent listener: it must recover the original destination of a redirected
   connection. Today's listener expects authenticated HTTP proxy requests and cannot serve a redirected raw connection.
5. The doctor says one of two lines: **enforced** or **soft only** (the rule is missing, or it is not the one this
   machine would write now).

**The owner's one-time step.** The daemon never holds root. It prints the exact rule and a single command; the owner reads
it and runs it once with `sudo` at the machine, the same way the CPU-priority step in
[ferret-limits.md](ferret-limits.md) is done. Removing the rule is one more command, and the page prints it too. It is
never run from CI or from a preview install.

**Not covered.** macOS (browser profiles only, see the design page), UDP and anything that already runs outside the slice.

**Test plan.** Unit: the generated rule text. Integration (Linux only, skipped elsewhere): a process in the slice that
ignores the variables still exits through the proxy.

## Secret names: the prefix

The manifest declares `permissions.secretPrefixes: ['PROXY_POOL_']` instead of a fixed list, because each proxy names its own
pair. This is a narrow kernel widening of `kernel.secrets.resolve` and `send` only
(`packages/core/kernel/host/secrets.ts`, see [secrets.md](secrets.md)):

- A name must be longer than the prefix, upper-case, and under it (`PROXY_POOL_US1_PASS` yes; `GITHUB_TOKEN`, `PROXY_` and
  `XPROXY_POOL_A` no).
- The plugin's own configuration in effect must still name the secret, and the owner must have confirmed that reference.
- A malformed prefix (not `A-Z0-9_`, not ending in `_`, shorter than 3) widens nothing.
- The Vault's reach for a plugin (`allowedSecretNames`) does not read it.

The separate `permissions.createSecretPrefixes: ['PROXY_POOL_']` limits the Vault's create-only calls at their
own boundary. A route cannot grant another name. Ownership is durably recorded before its value commits in the same Vault
write turn. If that record fails, no value is committed; if only the value fails, the same filing can create it on retry.

[browser-proxy.md](browser-proxy.md) keeps the fixed `PROXY_USER` / `PROXY_PASSWORD` of the one browser proxy; both
names are outside the pool's `PROXY_POOL_` namespace. Vault enforces that namespace on create, and the plugin has no authority to delete a secret or compare a stored value.

## Worker browsers

Each worker browser launch carries its decided route: its own proxy, `proxyDirect: true`, or the machine switch.
An inheriting browser goes direct while the switch is off. While it is on, the daemon resolves that pool entry for this
launch. A missing secret, missing consent or failed audit refuses the launch; none means direct fallback. `onDown`
applies to a proxy connection or sign-in failure, including a final HTTP 407, after the launch was admitted.

Settings › Proxies lists each registered worker and its approved pool entries. **Approve sign-in** requires an owner
passkey for that exact worker device id, entry name, address and sign-in references. The confirmation names the worker
and proxy without truncating long names. The host admin token, agents and YAML edits cannot create consent. Consent is
kept in Vault’s authenticated, per-plugin sealed `state/proxies/worker-approvals.json`, with an approval id, timestamp and worker pairing lifetime. A missing or unreadable record grants nothing and explains why in Settings; the machine proxy route remains available. It is not a YAML setting. Editing, renaming or deleting an entry,
or removing its worker, destroys the consent; restoring the same values does not restore approval. Entries without a
sign-in need no approval. **Remove approval** invalidates launches immediately and reports success only after its withdrawal is saved. A failed save of any approval clears every approval in memory and invalidates every launch already resolved from one, so a sign-in waiting for its audit or transport handoff is not sent.

A switch, pool entry or approval change closes affected inherited worker browsers. Replacement launches of the same
identity wait at most twelve seconds for the previous browser program to confirm exit, with its relay closed and Chrome reaped; otherwise they refuse. A lost link is distinct from confirmed exit: after reconnect the worker refuses an identity while its earlier program is still stopping. Launch admission is
checked again after its own successfully appended audit entry, synchronously with admission to an empty authenticated worker link. A link that stays busy for three seconds refuses the launch; withdrawal with credential bytes still buffered ends the link. Proxies enabled but unavailable always refuses an inheriting browser; only an owner-disabled provider permits direct. A change while an
open is pending retires that process too. The worker never stores a current proxy policy: no proxy channel, generation,
guard version or acknowledgment protocol exists. A launch it cannot read says to update the worker.

The browser relay forwards plain HTTP in absolute form through an HTTP proxy and uses CONNECT for HTTPS and WebSockets.
Plain HTTP has one framed request per connection (`Connection: close`); informational responses such as 100 Continue do
not hide the final response. A permitted direct fallback strips proxy authorization and replays only a complete bounded
request. Extra bytes, ambiguous lengths and unframed bodies end the connection. Chunked plain HTTP bodies are refused;
use Content-Length. A non-idempotent request whose outcome is unknown is never replayed directly.
