# Proxies

`proxies.yaml` holds **a pool of proxies** and **one switch for the machine**. The plugin (`packages/plugins/proxies`)
owns the file and resolves it; other plugins read the pool through its port. Design:
<https://ferretry-surfaces.pages.dev/proxies/>. Browser identities that pick from the pool are
[below](#browser-identities); the machine forwarder (X4) is built on this and is not part of it.

```yaml
pool:
  us1:
    url: socks5://proxy.example:1080 # http:// or socks5://, host and port only
    username: ${secret:PROXY_US1_USER} # both or neither
    password: ${secret:PROXY_US1_PASS}
  eu1:
    url: http://eu.example:3128 # no sign-in
machine:
  via: us1 # off (default) or a name from the pool
  onDown: stop # stop (default) or direct
  scope: [ferrets] # v1 accepts only ferrets
```

## Rules

- **The address never carries a user name or password.** `fy config check` refuses `http://user:pass@host`.
- **Credentials are `${secret:PROXY_…}` references**, as a pair. A reference to any other secret is refused by the file's
  own check, not only at run time. Store the value with `fy secret set PROXY_US1_PASS`.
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
| `proxyMode: sticky` (or `pool`) | **sticky**: the proxy it used last (`proxy-last.json`), else the named one, else the first that works |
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

## Seeing it

`fy proxies` (`GET /v1/proxies`, a person's read, `fleet.configure`) prints the switch and each proxy's address, whether it
signs in and whether it is usable now. An unusable one names the secret and why; no value is in the answer. There is no
screen yet: the settings UI (X7) reads the same route.

## Secret names: the prefix

The manifest declares `permissions.secretPrefixes: ['PROXY_']` instead of a fixed list, because each proxy names its own
pair. This is a narrow kernel widening of `kernel.secrets.resolve` and `send` only
(`packages/core/kernel/host/secrets.ts`, see [secrets.md](secrets.md)):

- A name must be longer than the prefix, upper-case, and under it (`PROXY_US1_PASS` yes; `GITHUB_TOKEN`, `PROXY_` and
  `XPROXY_A` no).
- The plugin's own configuration in effect must still name the secret, and the owner must have confirmed that reference.
- A malformed prefix (not `A-Z0-9_`, not ending in `_`, shorter than 3) widens nothing.
- The Vault's reach for a plugin (`allowedSecretNames`) does not read it.

[browser-proxy.md](browser-proxy.md) keeps the fixed `PROXY_USER` / `PROXY_PASSWORD` of the one browser proxy; both
sets of names start with `PROXY_`, so they never need the other's declaration.
