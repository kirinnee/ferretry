# Proxies

`proxies.yaml` holds **a pool of proxies** and **one switch for the machine**. The plugin (`packages/plugins/proxies`)
owns the file and resolves it; other plugins read the pool through its port. Design:
<https://ferretry-surfaces.pages.dev/proxies/>. Browser identities that pick from the pool (X3) are
[below](#browser-identities); the machine forwarder ([below](#the-machine-forwarder)) is built on this.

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

## Worker machines

A worker (a home machine that dialled in, [remotes.md](remotes.md)) that **offers `proxy`** (`fyw run --offer browser,proxy`) receives an explicit
policy on its current link. It covers browser profiles only, on Linux and Mac alike: **no network-level rule is installed there**.
The machine switch alone sends a sign-in to **nobody**. `machine.workerApprovals` in `proxies.yaml` lists explicit pairs: a worker **device id** and a proxy name, address and exact sign-in references;
an absent or empty list approves nobody, and a worker registered later is never approved automatically. The held edit and passkey confirmation say “Let <worker> use the sign-in of <proxy>”. Choose the proxy even while the switch is off. Selecting another proxy or changing its address or sign-in references stops the old grant immediately and requires approval of the new pair. The unreleased device-only shape is refused; there is no converter.

**Settings › Proxies › Machine proxy › Approved workers** lists workers by name and device id. Approving one permits a copy of the machine proxy's
sign-in in that worker's memory for its browsers. Adding an id is a loosening, held for the owner's existing config-confirmation passkey act, exactly
as placing a browser identity on a worker is. Removing approval applies at once, including beside another held edit: the removal route patches both
the accepted and held versions without approving the held loosening.

| What happens                                                       | On the worker                                                                                              |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| no policy on this link, failed audit or failed push                | an inherited browser is refused, with instructions to reconnect or retry the proxy settings                |
| explicit `off` policy                                              | an inherited browser may start direct                                                                      |
| `configured`, approved worker                                      | the browser uses a generation-bound loopback relay; it never starts permanently direct because of a probe  |
| switch on, worker not approved                                     | `not-approved`: refused with the worker's name and instructions to approve it                              |
| missing proxy, missing secret or missing audit                     | `blocked`, under either `onDown` setting; failure to deliver a policy never permits direct traffic         |
| an identity's own proxy or explicit `direct`                       | independent of machine-policy inheritance                                                                  |
| proxy connection or authentication failure, `onDown: stop`         | that connection is refused; nothing goes direct                                                            |
| proxy connection or authentication failure, `onDown: direct`       | that connection may go direct; the next one tries the proxy again, so recovery resumes proxy use           |
| destination refusal from a working proxy                           | passed through as a refusal, never bypassed, under either setting                                          |
| generation replaced, approval lost, channel closed or link dropped | pending inherited launches are cancelled; dependent browser channels and relays close and drop the sign-in |

The daemon pushes when a worker links and when `proxies.yaml` moves. A replacement retires the previous generation on the worker; a failed push
closes the previous channel too. Every reconnect starts without a policy, so old state never authorizes the replacement link. The daemon does not
watch the secret store: a newly stored secret is picked up at the next file edit or link.

**The sign-in is a copy of a secret on another machine**, so it follows the browser identity's rule ([secrets.md](secrets.md)): only to a worker named by
its **approved device id**, inside the end-to-end encrypted session, after `proxies.worker-switch.sent` (proxy name and worker device id, no value)
is written. Approval and switch revision are checked again after the audit and synchronously before the send. If recording or revalidation fails,
nothing is sent. The worker keeps it **in memory only** (never a file, argument, environment variable or log line).

The command is `WorkerSwitchSchema` (`contract/worker.ts`), wire version 2, with `off | configured | blocked | not-approved` and a generation.
The host forwarder and worker relay share `proxyFailureDecision` for connection-level fallback. The `scope` list holds only `browsers`, so network-level enforcement, when the owner
agrees to it, is one more word and no redo. A worker's browsers use the one machine switch of `proxies.yaml`; a switch per worker is not built.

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

Inherited browser launches require an acknowledgment of the current policy on the current worker link. A switch or approval change closes admission immediately and retires the old worker policy before resolving or auditing its replacement. Reconnecting links share no policy state. Workers that omit the v2 proxy launch guard are shown as “Update this worker”; the daemon refuses inherited launches and sign-in sharing to them, while an own proxy or explicit direct choice remains usable. An older daemon cannot supply the new guard contract to a current worker.

An inherited relay sends plain HTTP to an HTTP proxy in absolute form; CONNECT is reserved for tunneled traffic. Each new connection retries the proxy. A plain HTTP sign-in or connection failure follows the same stop/direct decision; a destination response is preserved and never bypassed. For a request that streamed more than the bounded replay prefix before proxy failure, the relay refuses with a retry sentence rather than send an incomplete direct request.
