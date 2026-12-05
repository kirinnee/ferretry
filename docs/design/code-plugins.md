---
id: code-plugins
title: Code plugins — plugins that change Ferretry itself, installed and updated live (5.x)
---

# Code plugins

**Status: design. Nothing here is built.** 5.x only (`rebuild/5.0-after`). Card &F8129.

The owner asked (agenda A662, 2026-12-05, verbatim):

> bro i meant deepseek harness can have plugin, which changes the harness itself. i want such a power in ferretry --
> can we do that?

and then:

> code plugin with live updates -- i want ferretry v5 to have it

**Verified against `origin/rebuild/5.0-after` at `4066548058` (2026-12-05).** Every `file:line` below was read at that
commit unless it names another branch. Labels: **D** stated by the code or a document (cited) · **M** measured ·
**C** computed from D or M figures (the sum is shown) · **G** a guess or a target not yet measured.

This document **reverses one earlier answer on purpose**: the redesign's Q10 was "keep third-party code plugins
refused in 5.0" (`docs/design/redesign.md` §11, D), and `docs/design/plugin-system.md` (written for v3) refused
plugin JavaScript in the app. The owner has now asked for both. §0 says what changes, §13 says what it costs.

---

## 0. The answer on one screen

1. **Yes, Ferretry can have this.** A **code plugin** is a signed folder: a manifest (the same fields as a built-in
   plugin's `definePlugin`, as JSON), one JavaScript bundle, and optionally a UI bundle. Anyone can write one; a
   ferret can write one in **creator mode**.
2. **What it can add:** routes, agent tools, `fy` verbs, jobs and sweeps, hook entries (observe, contribute,
   transform, non-security decide and provide), settings tabs, screens and panels in the app, doctor checks, and it
   can **swap a built-in plugin** that is not core and not on the security path (turn the built-in off, provide its
   port). It **cannot** replace a core piece (Kernel, Gate, Vault, Ferrets, Asks) or take a security-path hook
   (carriers, session modes, credentials, step-up, input targets, harnesses, runners, logins) (§3).
3. **Where it runs:** its own process, `fyd plugin-host`, in its own cgroup slice (memory and CPU capped), **inside a
   jail** (it sees its own folder and nothing else of your home; no direct network). **Never** in the daemon's main
   thread or a worker thread of it (§4).
4. **How it talks to the daemon:** only through the **Plugin bus** — one unix socket, framed, with credits and a
   deadline on every call. A hang or crash costs that plugin, never the daemon: its routes answer `503`, it restarts
   with backoff, and after a budget it is parked with a sentence (§5).
5. **What it can reach:** named ports only (state, config, events, jobs, fetch to declared hosts, spawn of declared
   programs, roots it declared, secrets **by name**, and the ports of other plugins it declared). **Never** a secret
   value, a device or identity key, or another plugin's state (§6).
6. **Live:** install, update and remove **with no daemon restart**. An update starts the new version beside the old
   one, health-checks it, switches atomically and drains the old. In the first two minutes after a switch, a crash or
   a failing health check **rolls back by itself** to the last good pinned version and says so in words. Running
   ferrets never notice; open phones re-read the plugin list on `kernel.plugins-changed` and keep working (§8).
7. **Trust:** every file pinned by SHA-256; the manifest signed with the catalogs' RFC 8785 + daemon-identity
   scheme under a new label; a plain-words install screen listing every file and every grant; and a **fresh passkey
   from the owner for every install, update that widens anything, and grant change — at the machine too**, because a
   ferret holds the admin token there (§7).
8. **Creator mode:** a ferret writes and tests a plugin in a sandbox and **proposes** it; the proposal becomes an
   agenda ask the ferret cannot answer; nothing mounts without the owner's passkey on that exact hash (§11).
9. **Data plugins are the no-code tier:** same `fy plugin add`, same install screen, same pins, one trust step; they
   just carry no bundle (§12).
10. **When:** built **after the Thursday 2026-12-10 move**, as the **first 5.x feature** (5.1), as the owner asked.
    **Nothing has to land before Thursday**; seven facts of 5.0 must simply stay as they are (§14).
11. **Cost:** 11 PRs, ~7,400 lines (G), 5 with a full security review; ~2.5 weeks of builder time (G). Ten owner
    decisions, each with a recommendation (§15).

---

## 1. What DeepSeek harness does, and what we take from it

Read 2026-12-05 (PST). The New Stack article loaded only its title ("DeepSeek open sources an agent harness where
everything is a plugin"); its body did not come through, so nothing below is from it.

| dsh fact (D, source)                                                                                                                                                                                                                                                                          | What Ferretry takes                                               | What Ferretry refuses, and why                                                             |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| "everything is a plugin: models, tools, sandboxes, session storage, UI, even the agent loop itself"; plugins can "swap out its core parts" ([awesome list][dsh-awesome])                                                                                                                      | swap a built-in by providing its port (§3.3)                      | swapping the **core** or a security-path part: each closes a named hole (redesign §2.2)    |
| a plugin is a module exporting `apply(ctx)` on the Cordis framework; states PENDING → LOADING → ACTIVE → UNLOADING → DISPOSED; `dispose()` removes its registrations; HMR reloads it ([framework guide][dsh-framework])                                                                       | the lifecycle and live remount (§8)                               | in-process loading: one plugin can then read every secret the daemon holds (§4.1)          |
| `dsh plugin add` takes a folder, `github:you/x#<sha>`, a tarball or an npm name; `engines.dsh` is a SemVer range and an install refuses a mismatch ([publish guide][dsh-publish])                                                                                                             | many sources, one check; refuse on mismatch with a sentence (§10) | SemVer ranges: our wires are strict objects, so we pin port majors instead (§10)           |
| "Installing a plugin runs third-party code on your machine with your own permissions — it can read your files, use your credentials, and reach the network. Tool approvals don't sandbox plugin code." ([awesome list][dsh-awesome])                                                          | the honesty                                                       | that being the whole security model: we jail the process and hold secrets by name (§4, §6) |
| nine listed plugins say their HTTP routes "have no DSH access check" ([awesome list][dsh-awesome])                                                                                                                                                                                            | —                                                                 | a plugin route with no descriptor: every plugin route goes through Gate (§6)               |
| Creator mode: the agent loaded a plugin-development skill, wrote `package.json` and `client.js`, called `plugin_manager · install_bundle`, and verified "live plugin state" in one session; no human approval step appears in the captured steps ([dsh home][dsh-home], [market][dsh-market]) | the loop: write, test, mount, verify (§11)                        | the agent mounting its own code: a proposal waits for the owner's passkey (§11)            |
| no signing is documented; the publish guide recommends pinning a commit so "a later push cannot silently change what runs" ([publish guide][dsh-publish])                                                                                                                                     | pinning, made mandatory, plus signing                             | —                                                                                          |

**In one line:** dsh shows the _power_ the owner wants; Ferretry keeps the power and adds the three things dsh
leaves to the user — a process boundary, an approval nobody but the owner can give, and a rollback.

---

## 2. Words

| Word                | Means                                                                                                                 |
| ------------------- | --------------------------------------------------------------------------------------------------------------------- |
| **built-in plugin** | a plugin compiled into `fy`, `fyd` and the app from `packages/plugins/<id>/` (today's "code plugin" in redesign §3.1) |
| **code plugin**     | in this document: an **installed** plugin with code, added at run time (`x-<name>`)                                   |
| **data plugin**     | an installed plugin with no code (redesign §3.1; `packages/core/kernel/host/data-plugins.ts`)                         |
| **Plugin host**     | the process one code plugin runs in (`fyd plugin-host`), one per plugin                                               |
| **Plugin bus**      | the only channel between a Plugin host and the daemon                                                                 |
| **port**            | a named, typed interface the daemon offers on the bus (§6)                                                            |
| **pin**             | the SHA-256 of every file of one version, plus the signature over them                                                |
| **last good**       | the most recent pinned version that passed its health window; what a rollback returns to                              |
| **mount / unmount** | adding or removing a version's routes, tools, hook entries and screens in the running daemon                          |
| **generation**      | the counter `kernel.plugins-changed` carries; it goes up on every mount, unmount and switch                           |
| **health window**   | the first 120 s (G) after a version is switched in, during which a failure rolls it back by itself                    |
| **proposal**        | a plugin a ferret wrote, offered to the owner as an agenda ask                                                        |
| **jail**            | the operating-system limits on what the Plugin host process can open and connect to (§4.3)                            |

---

## 3. What a code plugin may add

### 3.1 The seams that exist, and the one that is missing

**Every seam a code plugin needs already exists as a manifest field** (D, `docs/design/redesign.md` §3.3, the field
table; `packages/core/kernel/plugin.ts` uses `routes`, `agentTools`, `sockets`, `settings`, `data`, `hooks`). What does
not exist is **adding one at run time**: today every field is read by `scripts/gen/registries.ts` at build time and
written into generated registries (D, redesign §7.5), the enabled set is decided once at boot (D,
`packages/core/kernel/host/host.ts:456-460`), and `kernel.plugins-changed` is published with `generation: 1` at boot
only (D, `host.ts:1740`). The one missing seam is **live mount** (PR 1, §16).

| A code plugin may add                                         | Manifest field (exists, D)                | Built-in path today (D)                              | What code plugins need (missing)                                                                                  |
| ------------------------------------------------------------- | ----------------------------------------- | ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| HTTP routes under `/v1/x-<name>/…`                            | `actions.routes` with the full descriptor | generated router, Gate's descriptor table            | mount/unmount at run time; handler answered over the bus                                                          |
| live sockets (event or byte streams)                          | `actions.sockets`                         | generated socket table                               | same, with credits on the bus                                                                                     |
| agent tools (MCP, for ferrets)                                | `actions.agentTools`                      | `POST /v1/agent/tools`; `fy`'s compiled list         | the door already names no plugin (`kernel-half.ts:102`); `fy mcp serve` must list installed tools from the daemon |
| `fy` verbs                                                    | `actions.cli`                             | `cli/src/generated/commands.ts`                      | `fy x-<name> <verb>` resolved at run time from the daemon                                                         |
| buttons on a thing (card, ferret, ask)                        | `actions.app`                             | generated app surfaces                               | a generic "installed plugin" surface in the app (§9)                                                              |
| screens, panels, settings tabs                                | `ui.screens`, `ui.panels`, `ui.settings`  | generated `app/src/generated/surfaces.ts`            | same surface; plugin UI as a view document or in a sandboxed frame (§9)                                           |
| jobs and sweeps                                               | the `jobs` kernel port                    | `kernel.jobs`, main or worker lane                   | the job runs in the Plugin host; the daemon only paces what it asks for (§5.4)                                    |
| hook entries: observe, contribute, transform, decide, provide | `hooks.takes`                             | hooks engine, resolved order in `generated/hooks.md` | re-resolve the order on mount; a bus call per entry with the offerer's timeout                                    |
| events it publishes and hears                                 | `data.publishes`, `data.subscribes`       | in-process event bus                                 | forwarded over the bus; still wake-ups, never records (redesign §7.4 rule 3)                                      |
| its own state and config files                                | `data.state`, `data.config`               | `state/<id>/`, `config/<id>.yaml`                    | unchanged: the kernel opens them for it (§6)                                                                      |
| doctor checks                                                 | `doctor`, the `doctor.checks` hook        | contribute hook                                      | a bus call with a deadline                                                                                        |
| instructions and words                                        | `instructions`, `words`                   | post-build snapshot                                  | re-freeze the snapshot per generation (new ferrets get the new text)                                              |
| a harness's **Translator** (ferret-tail)                      | (harness-link design, not built)          | —                                                    | **not in 5.1**: `harnesses` is a security-path hook (D10, §15); the Translator port must stay serializable (§14)  |

### 3.2 What it may never add

- **A security-path hook.** `carriers`, `session.modes`, `credentials`, `step-up`, `input.targets`, `harnesses`,
  `runners`, `logins` each name their allowed takers in the offering contract, and the build refuses any other (D,
  redesign §3.5 "A provide hook on the security path"). An installed plugin is never on any of those lists.
- **A decide hook that guards security.** "Only core offers or takes a security-path `decide` hook. A plugin's
  `decide` can only add a refusal" (D, redesign §3.5). Kept.
- **A kernel-bound port.** "No plugin can provide one" (D, redesign §7.4). Kept.
- **A new Gate capability or step-up act.** Both are closed lists in Gate's contract (D,
  `packages/core/gate/contract/policy.ts:14-24`, `:276-288`); a new member changes Gate's core hash (§14 R3).

### 3.3 Swapping a built-in (the dsh "swap a core part" power)

A code plugin may **replace** a built-in plugin that is not core and takes no security-path hook — for example its
own Board, Agenda view, Usage or Tidy. The rule is mechanical:

1. The manifest says `replaces: ['board']` and `provides` the same port tokens the built-in provides.
2. Installing it shows "This turns Board off and takes its place. Board's data stays in `state/board/`; this plugin
   cannot read it unless you also grant that folder." The built-in's state is **not** handed over by default.
3. Mounting it writes `board: off` into `config/plugins.yaml` (a loosening because the replacement adds things;
   already person-only and passkey-checked, D, `packages/core/kernel/plugin.ts:39-60`) and mounts the replacement in
   one generation.
4. Removing it, or a rollback past its first version, turns the built-in back on in the same generation.
5. Consumers that `need` the port get it over the bus with a deadline; one that cannot tolerate an async provider
   names that in its contract and refuses a replacement at install.

---

## 4. Where plugin code runs

### 4.1 Never in the daemon

- **Not on the main thread.** In-process code shares the daemon's object graph and can reach the Vault directly;
  the secret store's property is a property of the types the daemon hands out, and in-process code is not handed
  anything — it just takes it (D, `docs/design/plugin-system.md` §3.1). The never-block rule also forbids it: "the
  daemon's main thread, and every request path, does work bounded by the request, never by the data" (D,
  `origin/docs/never-block-design:docs/design/never-block.md` §1.1).
- **Not in a worker thread.** The kernel's own worker contract says so: "the thread itself is in-process and is NOT
  a sandbox … It can still import `node:fs`, call the global `fetch` or start its own `Worker`" (D,
  `packages/core/kernel/worker.ts:8-11`). Built-in workers are held by lints; an installed bundle is not linted by
  anything we run.
- **Not in a shared host.** One leaking plugin would take the others down, and one slice cannot cap one of them.

### 4.2 One process per plugin, in its own slice

```mermaid
flowchart TB
  U["user manager"] --> A["app.slice: fyd (daemon)"]
  U --> P["ferretry_plugins.slice"]
  P --> P1["plugins-x-pomodoro.slice<br/>fyd plugin-host x-pomodoro"]
  P --> P2["plugins-x-standup.slice<br/>fyd plugin-host x-standup"]
  A -- "Plugin bus (unix socket)" --> P1
  A -- "Plugin bus (unix socket)" --> P2
  U --> F["ferretry_fleet.slice (ferrets)"]
```

- **The program is the daemon's own executable**, `fyd plugin-host <id> <version-hash>`, the same trick
  `fyd --plugin-child` uses so a compiled build has a program to start (D,
  `packages/core/kernel/host/plugin-child.ts:4-11`). It answers before reading any home, lock, port or secret, opens
  the bus from an inherited descriptor, applies the jail (§4.3), checks the bundle's SHA-256 against the pin it was
  started with, and only then imports it.
- **The bundle imports one thing: `@ferretry/plugin-sdk`, provided by the host, never bundled.** So the SDK always
  matches the daemon's bus, and the bundle's version check is the bus check (§10).
- **Started through the Slice launcher** designed for the Tail and Work hosts (D,
  `origin/docs/harness-link-design:docs/design/component-map.md` §4.2): it proves the scope, starts the process in
  its slice, and starts it unconfined with a loud status if the scope is refused. For a code plugin "unconfined" is
  **not** a fallback: the plugin is not started and the screen says why (D3, §15).
- **macOS**: no cgroups. CPU and disk priority are lowered (`taskpolicy -c utility`, `nice -n 10`) and memory is
  watched every 30 s, as for the other hosts (D, component-map §3.4); a plugin over its cap is restarted at its next
  idle moment.

| Slice setting (Linux)                 | Default (G)                                          | Who may raise it                                                                 |
| ------------------------------------- | ---------------------------------------------------- | -------------------------------------------------------------------------------- |
| `ferretry_plugins.slice` `CPUWeight`  | 50 (same as the fleet)                               | `limits.yaml`, a loosening held for the owner (D, `docs/ferret-limits.md`)       |
| `ferretry_plugins.slice` `MemoryMax`  | 2 GiB, inside the 4 GiB reserve (C: ≤ half of 4 GiB) | same                                                                             |
| one plugin `MemoryHigh` / `MemoryMax` | 192 MiB / 256 MiB                                    | the manifest may ask up to 1 GiB; shown at install; above the default is a grant |
| one plugin `TasksMax`                 | 256                                                  | manifest, shown at install                                                       |
| one plugin `IOWeight`                 | 20                                                   | —                                                                                |
| installed code plugins on             | at most 8 (G)                                        | `limits.yaml`                                                                    |

A bare Bun process costs ~47 MB PSS (M, measured for the Tail host design,
`origin/docs/harness-link-design:docs/design/harness-link.md` §0 item 1), so eight plugins cost ~376 MB (C: 8 × 47)
before they do anything — inside the slice cap.

### 4.3 The jail

A process boundary stops a plugin from **calling** into the daemon's memory. It does not stop a process running as
you from **opening** `~/.ferretry/state/secrets.key` (D, `docs/secrets.md`: anything running as your user can read
the store off the disk). So a code plugin also gets a jail, applied by `fyd plugin-host` to itself before the bundle
is imported:

| Layer       | Linux                                                                                                                                              | macOS                                      |                        Label                         |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | :--------------------------------------------------: |
| files       | **Landlock**: read the bundle folder and the runtime's own libraries; read-write `state/<id>/` and its declared roots' fenced copies; nothing else | `sandbox-exec` profile with the same paths |                          G                           |
| network     | Landlock TCP rules (ABI 4, Linux ≥ 6.7): no `connect`, no `bind`; all HTTP goes through the `fetch` port                                           | `sandbox-exec` `(deny network*)`           |                          G                           |
| processes   | it starts none itself; the `spawn` port starts declared programs **outside** the jail, in the plugin's slice                                       | same                                       |            D (port exists, redesign §7.4)            |
| environment | empty except `PATH`, `LANG`, `TZ` and the bus descriptor; no `FY_HOME`, no token, no daemon URL                                                    | same                                       | D (the browser worker's rule, plugin-system.md §3.2) |

- **Why Landlock and not namespaces:** Landlock needs no privilege and no user namespace (Ubuntu restricts
  unprivileged user namespaces by default since 23.10, so `bwrap` would fail on the owner's kind of machine — G,
  checked in spike S1). This box runs Linux 7.0 (D, the session environment), so ABI 4 is present.
- **Residual, said plainly:** Landlock's network rules cover TCP only; a UDP socket is not stopped by it. Spike S1
  measures whether a seccomp filter that refuses `socket(AF_INET*, SOCK_DGRAM)` can be added from Bun; until it is,
  the install screen says "this plugin could still send UDP packets".
- **Where the jail cannot be applied** (no Landlock, an older macOS without `sandbox-exec`), the plugin is **not
  started** and the screen says why — unless the owner has turned on "Run x-name without a jail" for that one plugin,
  a loosening held for the owner's passkey (D3).

---

## 5. The Plugin bus

### 5.1 Transport

It is the **Process bus** of the component map (D, component-map §4.1) with a new role, `plugin`, and one deliberate
difference: the Tail and Work hosts are started from the daemon's own binary, so for them "a mismatch is a bug";
a code plugin is somebody else's bytes, so the bus is **versioned for real** (§10).

```mermaid
sequenceDiagram
  participant D as Daemon (main)
  participant H as Plugin host
  D->>H: start in its slice, with the pin and the bus descriptor
  H->>H: jail, check the bundle hash, import
  H->>D: hello {role: plugin, id, version, bus: 1, ports: {state: 1, …}, manifestHash}
  D-->>H: ok + credits (or a refusal sentence, then close)
  D->>H: call {stream, port, op, deadline, body}
  H-->>D: answer within credit and deadline
  H->>D: port call (state, fetch, events …) within its own credit
```

| Property       | Value                                                                                                                                                            |         Label          |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------: |
| socket         | one unix socket per plugin in a `0700` run folder inside the daemon's state, passed as an inherited descriptor (the plugin never learns a path)                  |           G            |
| frame          | `[u32 length][u8 kind][u32 stream][payload]`, payload JSON or raw bytes, **≤ 1 MiB**                                                                             | D (component-map §4.1) |
| parse          | the daemon parses every frame from a plugin with the port's schema; anything else closes the bus                                                                 |           G            |
| credits        | per stream, like the relay's 32-frame window; a plugin that does not return credit stops receiving, it does not pile up memory in the daemon                     | D (component-map §4.1) |
| in flight      | at most 32 calls into one plugin (G); the 33rd answers `503 plugin_busy` at once — the daemon never queues for a plugin                                          |           G            |
| deadlines      | every call carries one: route handler 10 s, page read 250 ms, hook = the offerer's (decide default 200 ms, D redesign §3.5), job tick 30 s                       |           G            |
| port calls out | a plugin's calls into the daemon are paged and bounded like any route (never-block NB rules); a plugin over its share of main-thread time is slowed by the Pacer |  D (never-block §6.4)  |

### 5.2 Crash and hang

| What happens                          | What the daemon does                                                                                                  | What people see                                                                            |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| the process exits                     | its routes answer `503 plugin_failed` (the existing lifecycle state, D redesign §3.4); restart 1 s, 2 s, 4 s … ≤ 30 s | its screens show "x-name stopped; restarting"                                              |
| it misses 3 heartbeats (5 s apart, G) | kills its scope (`SIGKILL` to the slice), then as above                                                               | same                                                                                       |
| a call passes its deadline            | answers the caller now: a route `504`, a decide hook **no** (the rule, D), a contribute hook leaves the item out      | the one request fails; nothing else waits                                                  |
| 5 restarts in 10 minutes (G)          | **parked**: not restarted, its hook entries removed, its routes `503`; inside a health window → rollback (§8.3)       | an agenda notice: "x-name crashed 5 times in 10 minutes and is parked. [Restart] [Remove]" |
| it floods the bus                     | credits stop it; over the frame size the bus closes                                                                   | as a crash                                                                                 |

**A parked plugin's decide entries are removed, not left saying no.** Leaving them would let a broken plugin refuse
every ferret start for ever. That is safe only because a plugin's decide can never be the one guarding security
(§3.2). Owner decision D9.

### 5.3 Boot

Installed plugins are mounted **after** the daemon listens (redesign §7.6 step 8, jobs), each on its own, so a
broken plugin never delays the daemon being ready. Until a plugin is mounted its routes answer `503 plugin_starting`.

### 5.4 Jobs and sweeps

A plugin's own timers run in its own process. When a job needs the daemon's data (a root walk, a big state read) it
asks the matching port, which serves it as a paced background read under the kernel Pacer (D, never-block §6.4), so
a plugin can never turn "walk every transcript" into main-thread time.

---

## 6. The port surface

A plugin gets **only** the ports its manifest declares, each a thin bus adapter over the kernel port of the same name
(D, redesign §7.4 "Kernel ports"). The adapter is what is versioned (§10), so the in-process kernel ports can keep
changing.

| Port            | Gives                                                                                                                                               | Bounded by                                                              |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `log`           | lines in its own log scope                                                                                                                          | rate and size caps (G: 100 lines/s, 4 KiB/line)                         |
| `clock`         | `now()`                                                                                                                                             | —                                                                       |
| `state`         | its own `state/x-<name>/` (also opened directly in the jail for SQLite)                                                                             | its folder only; quota (G: 512 MiB, shown)                              |
| `config`        | its own declared config files, parsed, live                                                                                                         | the config-files rules: a loosening is held (D, `docs/config-files.md`) |
| `events`        | publish its declared events; hear the events it declared                                                                                            | wake-ups only                                                           |
| `jobs`          | interval, cron, once-after-start                                                                                                                    | in its own process                                                      |
| `fetch`         | HTTP to its **declared hosts**, made by the daemon                                                                                                  | host list; response cap (G: 8 MiB)                                      |
| `spawn`         | a **declared program**, in its slice, outside the jail, with no secret unless named                                                                 | `permissions.spawn`                                                     |
| `roots`         | read-only handles to the roots it declared, through the fence                                                                                       | the fence (D, redesign §7.7)                                            |
| `secrets`       | **run** a declared program with a named secret in **that child's** environment; or `send` its own secret on one request to an exactly declared host | the Vault port has no getter (D, redesign §3.7 "Secret values")         |
| `redaction`     | masks a text before it leaves                                                                                                                       | —                                                                       |
| `act`           | the act runner for tool acts                                                                                                                        | holds per operation (D, redesign §4.7)                                  |
| `<plugin>` port | another plugin's port it declared in `needs`/`uses`, by token                                                                                       | that plugin's contract                                                  |

**What it can never reach, and what stops it:**

| Never reachable                          | Stopped by                                                                                                                |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| a secret value                           | no port returns one ("use, never read", D `docs/secrets.md`); the jail keeps `state/vault*` unopenable                    |
| the daemon's identity key                | it is `privacy.private` (D, `packages/core/kernel/plugin.ts`, `privacy: { private: ['identity.json'] }`); not in the jail |
| device keys, passkeys, pairing codes     | Access and Gate expose no port for them; their state is outside the jail                                                  |
| another plugin's state                   | the `state` port is its own folder; the jail opens only `state/x-<name>/`                                                 |
| the admin token, a ferret's `fys_` token | not in its environment; no port carries one                                                                               |
| a route of another plugin                | it holds no credential and no daemon URL; it can only use declared ports                                                  |
| the app's session or DOM                 | §9: plugin UI runs in an opaque frame that talks only to the shell, which forwards only to the plugin's own routes        |

---

## 7. Grants, approval, pinning and signing

### 7.1 Two kinds of authority, kept apart

- **What the plugin may do** is its manifest's `permissions` (roots, network hosts, programs, secret names, ports,
  hooks, limits). It is shown in full at install and is the plugin's grant. Widening it is an update that asks again.
- **Who may call the plugin** is Gate, unchanged: each route and tool names an **existing** core capability and axis
  (for most plugins `fleet.use`; one that drives terminals names `terminal.use`), and Gate admits callers as it does
  for built-ins. A plugin cannot invent a capability; an unknown one already fails closed (D,
  `packages/core/gate/contract/policy.ts:49-51`, `coreCapabilityName` returns `undefined`).

### 7.2 The owner's approval

| Act                                               | Needs                                                                                                                                             |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| install, any update, a grant widening, `replaces` | `fleet.configure` **and a fresh passkey proof for the `catalog-install` act, bound to the version's pin — from every caller, at the machine too** |
| turn on after an off                              | the existing `config/plugins.yaml` rule: person-only, passkey (D, `plugin.ts:39-60`)                                                              |
| turn off, remove, roll back                       | `fleet.configure`; no passkey (narrowing is never harder than it needs to be, D `docs/grants.md`)                                                 |

- **Reuse the `catalog-install` act** (D, `policy.ts:283`): a new act name would be a Gate core change (§14 R3).
- **"From every caller" is the important part.** Today the machine's own admin token skips most step-ups (D,
  `policy.ts:305-321`), and a ferret on the host has that token in reach (D, `docs/secrets.md`: "agents run as the
  same user, with the admin token in reach"). If the machine could approve a plugin without a passkey, a ferret
  could approve its own. So code-plugin approvals join the every-caller list the way `approve-task-plan` already is
  (D4).
- **The proof is bound to the pin**: the request carries the version's pin hash, and the daemon installs exactly
  that hash or nothing.

### 7.3 Pinning

A version is identified by its **pin**: the SHA-256 of every file (path → hash) plus the manifest, canonical JSON.
The store is content-addressed and read-only once written:

```text
state/code-plugins/
├── store/x-pomodoro/<pin>/        manifest.json, bundle.js, ui/…, README.md  (read-only)
├── pins.json                      per plugin: current pin, last good pin, publisher key, health state
├── proposals/<id>/                creator-mode proposals (§11)
└── snapshots/x-pomodoro/<pin>/    state copies kept for a rollback (§8.3), bounded
state/x-pomodoro/                  the plugin's own data (kept on remove → plugins-removed/)
```

Nothing is fetched at run time: an install copies bytes in, checks them, and never looks at the source again.

### 7.4 Signing

The catalogs scheme, unchanged except for its label (D, `docs/catalogs.md`, "Signed manifests"):

```text
pin       = "sha256:" ‖ hex(SHA-256(canonical JSON of { manifest, files: { path: sha256 } }))
signature = Ed25519(publisher's daemon identity key, "ferretry-code-plugin-v1" ‖ 0x00 ‖ SHA-256(canonical JSON …))
```

- **RFC 8785 canonical JSON, the same `canonicalJson` function**, no schema transforms (D, catalogs.md).
- **A new label**, so a code-plugin signature never verifies as a catalog manifest or a relay handshake (D: the
  catalogs label rule).
- **Publisher pin, trust on first use**: the first install records the publisher's key; an update signed by another
  key is a **new install**, reviewed from scratch, never an update.
- **Your own plugins** (creator mode, your own folder) are signed by **this daemon's identity** at the moment you
  approve, so the store holds only signed versions and "who made it" is always answerable.
- **Shared through Catalogs**: a code plugin is one more catalog item kind; the catalog carries it, the signature
  above protects it.

### 7.5 The install screen

Every word below is generated by the daemon from the manifest and the files; the plugin's own description is shown
last, under a label that says the author wrote it.

```text
Install x-pomodoro 1.2.0?                                    signed by fy_daemon_9xQ… (first install from this publisher)

It adds
  • a screen "Pomodoro" in the navigation
  • a panel on each ferret: "Focus timer"
  • 2 routes: GET /v1/x-pomodoro/timers, POST /v1/x-pomodoro/timers   (callers need: fleet · use)
  • 1 agent tool: x_pomodoro_start   (ferrets can start a timer)
  • 1 hook: adds a line to each ferret's sitrep

It may
  • keep up to 512 MiB in its own folder
  • reach: api.example.com (HTTPS only, through Ferretry)
  • run: nothing
  • use secrets: none
  • memory up to 256 MiB, CPU at low priority
  • run UI code in a sandboxed frame. That frame cannot read your other screens, but it could still send what it
    shows to the internet by navigating itself (a known browser gap).

It cannot
  • read any secret, your device keys, or another plugin's data
  • change how Ferretry signs in, connects or starts ferrets

Files (6) — every file, with its SHA-256                                              [show all]
What the author says: "A focus timer for your ferrets."

                                         [Cancel]   [Install — confirm with passkey]
```

An **update** shows the same screen as a diff: files added, changed, removed; grants added (in red) and removed.

---

## 8. Live: install, update, remove with no restart

### 8.1 Install

1. Check the signature and every file against the pin; check the bus and port majors (§10); check the id is
   `x-<name>` and not taken.
2. The owner approves (§7.2).
3. Copy into `store/<id>/<pin>/`, write `pins.json`.
4. Start the Plugin host; wait for `hello` (15 s, G) and its first `health` (§8.3).
5. **Mount** in one step: Gate admits its descriptors, the router adds its routes and sockets, the hooks engine
   re-resolves order, the snapshot is re-frozen, its row joins `GET /v1/plugins` as `{ id, on: true, contract }`.
6. Publish `kernel.plugins-changed { generation: n + 1 }`. The app already re-reads the inventory on that event (D,
   `packages/app/src/client/daemon-client.ts:326`); the plugin's screens appear.

### 8.2 Update: blue/green

```mermaid
sequenceDiagram
  participant O as Owner
  participant D as Daemon
  participant A as Old host (1.2)
  participant B as New host (1.3)
  O->>D: approve 1.3 (passkey, bound to its pin)
  D->>B: start beside 1.2, same state folder read-only until switch
  B-->>D: hello + health ok
  D->>D: snapshot state if 1.3 declares a new state format
  D->>D: switch: one generation, routes now go to B
  D->>A: drain: in-flight calls finish (≤ 10 s), sockets get "updated, reconnect"
  D->>A: stop
  D->>D: health window 120 s on B
  alt B fails in the window
    D->>B: stop
    D->>D: restore snapshot if one was taken
    D->>A: start 1.2 (last good), switch back
    D->>O: "Rolled back x-pomodoro 1.3 → 1.2: it crashed twice in 40 s after the update."
  end
```

- **The switch is one generation.** No request ever sees half of each version: the route table entry, the hook
  entries and the snapshot change together, and the inventory row's `contract` changes in the same generation.
- **Sockets** of the old version close with a frame that says it was updated; the app's existing reconnect opens
  them again against the new version.
- **State** is the same folder. The new version may open it only after the switch (until then it gets its state
  read-only). If its manifest declares a higher state format, the daemon copies the folder to
  `snapshots/<id>/<old pin>/` first (bounded: the last 2 snapshots per plugin, and none over 1 GiB — a bigger state
  makes the update say "a rollback will not restore your data" before you approve, G).

### 8.3 Health and automatic rollback

**Healthy** means, during the 120 s window (G): the process stays up, `health()` answers ok every 10 s, fewer than
half of at least 10 route calls failed with `5xx`, and fewer than 5 hook calls missed their deadline. Any one
failing **rolls back by itself**:

1. stop the new host; unmount it (one generation);
2. if a snapshot was taken, put it back (the new version's writes are kept beside it, named, never deleted);
3. start the last good pin; mount it (one generation);
4. one agenda notice in words, in PST: "**Rolled back** x-pomodoro 1.3 → 1.2 at 14:02 PST: it crashed twice in 40 s
   after the update. What 1.3 wrote is kept in `snapshots/…`. [Try 1.3 again] [Remove 1.3]".

A version that passes its window becomes **last good**. A plugin with no last good (a first install that fails) is
unmounted and parked with the same notice.

### 8.4 Remove and off

- **Off**: unmount, stop the host, keep everything. `config/plugins.yaml` gets `x-name: off` (D, the existing file).
- **Remove**: unmount, stop, move `state/x-name/` to `plugins-removed/x-name-<date>/` (the data-plugin rule, D
  redesign §3.6), keep the store version for 30 days (G) so "undo" is one step.

### 8.5 Who notices

| Who                          | During an install, update, rollback or remove                                                                                                                                                                                                    |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| running ferrets              | **nothing**: they run in tmux and never call a plugin directly. New hook entries reach new launches; a ferret's MCP tool list changes only if its harness re-reads it (G: Claude Code honours `tools/list_changed`; otherwise at its next start) |
| a phone on a plugin's screen | the screen re-reads on `plugins-changed`; during the switch a call may answer `503 plugin_starting` once and is retried                                                                                                                          |
| a phone elsewhere            | nothing; other plugins keep working (the per-package check, D redesign §9.6)                                                                                                                                                                     |
| `fy`                         | the next verb resolves against the new generation                                                                                                                                                                                                |
| the daemon                   | no restart, no main-thread work that grows with the plugin (a mount is a table update)                                                                                                                                                           |

---

## 9. Plugin UI in the app

### 9.1 Why plugin UI cannot be ordinary app code

The hosted app is a **signed release**: the service worker serves only bytes the release list names, and the page's
`script-src` lists only build-time hashes (D, `docs/pwa-release-signing.md`; `packages/app/public/_headers:2`). A
plugin's script is not in the release, so it can never run in the app's own document. That is the point of the
signing, and this design keeps it.

### 9.2 Two forms, both live

| Form              | What the plugin ships                                                                                        | Who draws it                                            | Live without a reload? |
| ----------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------- | ---------------------- |
| **view document** | data: a tree of Ferretry components (list, table, card, form, chart, markdown, buttons that call its routes) | the app's own components                                | **yes**                |
| **frame**         | an HTML + JS bundle                                                                                          | the plugin's own code, inside an opaque sandboxed frame | **yes**                |

The **frame** is the same shape the owner already accepted for `fy-render` `html` blocks with script (D, CLAUDE.md
"author code runs in exactly one kind of frame, the interactive shell"; `packages/app/scripts/fy-render-shell/html-bootstrap.ts:1-35`):

- a **static shell page in the signed release** (`/plugin-frame.html`), with its own `_headers` block —
  `frame-ancestors 'self'; sandbox allow-scripts` and the load-bearing `!` line — exactly like `/fy-render-html` (D,
  `_headers:38-54`), pinned by `scripts/validate/pages-config.sh`;
- the plugin's bytes **arrive as data** over a `MessagePort` after the parent proved the frame's identity, and only
  then are its scripts re-created (D, the html bootstrap's rule);
- opaque origin, `default-src 'none'`, `connect-src 'none'`: no app storage, no cookies, no session, no fetch;
- its only channel is the port: it may ask the shell to call **its own plugin's routes**, and the shell sends them
  through the generated per-daemon client, so Gate and the per-package check apply (D, redesign §9.6);
- the shell draws a fixed label above every frame, "Drawn by x-name", that the frame cannot cover, so a plugin cannot
  pass off a fake Ferretry prompt; a passkey prompt cannot start in the frame (the opaque origin is not `self` for
  `publickey-credentials-get`, G — checked by a test in PR 7).

**Residual, the same one `fy-render` declares:** an opaque frame that runs script can still navigate itself,
prerender and open WebRTC; those were measured egressing (D, `docs/fy-render.md` gap 1). So **a frame can send what
it shows to the internet**. The install screen says so (§7.5), and a plugin that only needs view documents does not
get a frame.

### 9.3 Where it is live, and where it cannot be

- **New and updated screens, panels and settings tabs appear without a reload**: both forms are data to the app, so
  a `plugins-changed` and one read of the plugin's UI descriptors (`GET /v1/code-plugins/ui`, the new first-party
  plugin's route) is enough.
- **A reload is needed only when the app itself changes**: a new built-in component for view documents, or a change
  to the frame shell. Those ship in an app release, whose new service worker takes over on the next load — the signed
  release's rule (D, `docs/pwa-release-signing.md`), not something a plugin can or should get around.
- **A plugin's own reference prefix or ask renderer** (`%x-name:<key>`) is **not in 5.1**: the reference grammar is
  one closed grammar (D, `docs/reference-standard.md`), and extending it at run time is its own design (G).

### 9.4 `fy` and ferrets

- `fy x-name <verb>` asks the daemon for that plugin's verbs and calls the route each names; a 5.0 `fy` says "this
  plugin needs a newer fy".
- `fy mcp serve` lists installed plugins' tools from the daemon and calls them through the existing tool door,
  `POST /v1/agent/tools` with `{ tool, input }` (D, `kernel-half.ts:102`). Installed tool names start with the
  plugin's id (`x_pomodoro_…`), so they stay unique.

---

## 10. Versioning: what happens when the kernel moves

The product's wires are lockstep: strict objects, one effective contract hash per package, a mismatch blocks that
package (D, redesign §9.6). That works because Ferretry ships both ends. A code plugin is the one place where
somebody else ships one end, so it gets a narrower, slower-moving contract: **the bus**.

| Thing                             | Rule                                                                                                                                                                                                                             |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `api`                             | stays `5` (`PLUGIN_API`, D `packages/core/kernel/contract/ids.ts:39`); a plugin for another major is refused "made for Ferretry N; this is M" (D, redesign §3.2)                                                                 |
| bus                               | `bus: 1`; the daemon accepts exactly the bus majors it implements                                                                                                                                                                |
| each port                         | its own **major** and a **schema hash**. Within a major a port only **adds**: a new optional field or a new op. The plugin side parses permissively (unknown fields are dropped); the daemon side parses strictly                |
| the manifest                      | names the ports and majors it uses: `ports: { state: 1, events: 1, x-board: 2 }`                                                                                                                                                 |
| a mismatch                        | **refused at mount, never at first call**, with one sentence: "x-pomodoro needs the Asks port 2; this daemon has 3. Update the plugin (`fy plugin update x-pomodoro`) or ask its publisher." Its screens show the same line      |
| a daemon update that moves a port | release notes list every port major that moved; the update notice says which installed plugins it will park before you update (the owner allows `fy daemon update --yes` on this box, so the notice must come before, not after) |
| CI                                | a gate regenerates every bus port schema and compares it with the last release: a non-additive change without a major bump fails                                                                                                 |

**Never silently load:** a plugin whose ports do not match is never started, and nothing tries a "close enough"
major. That is the owner's rule and the redesign's (zero compatibility, D redesign §3.2), applied per port instead of
per release.

**Why not exact hashes, as built-ins use:** every release touching a consumed contract would park every installed
plugin until its author shipped again. Port majors with additive-only changes keep plugins working across releases
and still refuse every real break. Owner decision D8.

---

## 11. Creator mode

```mermaid
flowchart TB
  A["Owner: 'make me a plugin that…'"] --> W["Ferret writes it<br/>in its worktree / scratch"]
  W --> C["fy plugin check (schema, ports, grants)"]
  C --> T["fy plugin test: a jailed test host,<br/>fake ports, no real state, no secrets"]
  T --> P["fy plugin propose → pinned copy<br/>in state/code-plugins/proposals/"]
  P --> K["Agenda ask: diff + grants + 'written by ferret X'"]
  K -- "owner: passkey on this pin" --> M["signed by this daemon → installed → mounted"]
  K -- "owner: no / changes" --> W
```

1. The ferret writes the plugin anywhere it may write (its worktree). The SDK and a `create-plugin` skill teach it.
2. `fy plugin check` and `fy plugin test` run in a jailed test host with fake ports — the kernel's own test-host idea
   (D, redesign §3.9) — so the ferret can iterate without anything mounting.
3. `fy plugin propose <path>` copies the folder into `proposals/`, pins it, and raises an agenda ask. **The ferret's
   job ends here.**

**Why a ferret can never approve its own plugin** — five locks, any one of which is enough:

| Lock                                                                                                                 | Source                                     |
| -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| the approval needs a fresh passkey proof **from every caller, the machine included** (§7.2); a ferret has no passkey | D4                                         |
| answering an ask is a person's route; a ferret's `fys_` credential is refused there                                  | D, `caller: 'person'` routes (`plugin.ts`) |
| `state/code-plugins/` is inside the kernel's fence; a ferret never reaches it                                        | D, redesign §7.7                           |
| turning a plugin on in `config/plugins.yaml` is a loosening; an agent "can never confirm its own held edit"          | D, `plugin.ts:211-214` (config tools)      |
| the proof is bound to the pin; a change after the ask is a new proposal                                              | §7.2                                       |

**The ask shows what the ferret could gain:** "Written by ferret `:mxa0`. It asks for **more than that ferret has**:
network `api.example.com`, secret `GITHUB_TOKEN` (send)." Grants wider than the writing ferret's own runtime are in
red, and the default answer for them is "approve without these". A plugin is never a way to give a ferret something
it did not already have without the owner reading that sentence.

---

## 12. Data plugins: the no-code tier

One install surface, one trust step, two tiers.

|                   | Data plugin                                                      | Code plugin                                  |
| ----------------- | ---------------------------------------------------------------- | -------------------------------------------- |
| carries           | manifest + YAML, markdown, assets                                | the same + a bundle (and optional UI bundle) |
| runs              | nothing (its items may cause runs: each pinned, D redesign §3.2) | a Plugin host                                |
| added with        | `fy plugin add`                                                  | `fy plugin add`                              |
| install screen    | §7.5, without the process and UI lines                           | §7.5                                         |
| approval          | `catalog-install` passkey (the data-plugin proposal's PR 1)      | the same, from every caller                  |
| pinned and signed | yes, the same pin and label                                      | yes                                          |
| store             | `state/kernel/plugins/<id>/` (D, `data-plugins.ts`)              | `state/code-plugins/store/<id>/<pin>/`       |
| live              | yes (D, redesign §3.1)                                           | yes (§8)                                     |
| id                | kebab name (D)                                                   | `x-<name>`                                   |

**Build order:** the data-plugins proposal's PR 1 (`fy plugin add/check/remove`, ~700 lines, G) is the shared install
surface; this design's install PR builds on it rather than beside it (§16, PR 4 depends on PR D1).

---

## 13. Threat model

| Threat                                                      | What stops it                                                                           | What is left (declared)                                                                                    |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| **a malicious plugin** reads secrets                        | no port returns a value; jail keeps the store unopenable; no token in its environment   | where the jail is off (owner's per-plugin choice) it can read the store off disk, like any program you run |
| it exfiltrates what it is shown                             | no direct network (jail); `fetch` only to declared hosts, shown at install              | UDP until spike S1 closes it; a UI frame's navigation/prerender/WebRTC egress (§9.2)                       |
| it starves the machine                                      | its slice caps memory, tasks and CPU weight; in-flight cap; Pacer on port reads         | on macOS memory is watched, not capped                                                                     |
| it blocks the daemon                                        | it is never in-process; every call has a deadline and credits; a decide timeout is a no | none on the daemon; its own callers see 503/504                                                            |
| it phishes the owner in the app                             | frame is opaque, labelled "Drawn by x-name", cannot start a passkey prompt              | a convincing fake inside its own labelled box                                                              |
| it attacks another plugin                                   | separate processes, slices and state folders; ports only through declared contracts     | —                                                                                                          |
| **a buggy plugin** crash-loops or hangs                     | heartbeats, restart backoff, park after 5 in 10 min, rollback in the health window      | a bug that passes the window stays until you roll back by hand (one tap)                                   |
| **a compromised update** (publisher key stolen)             | no auto-apply (D5); update screen diffs files and grants; jail bounds it; rollback      | an update that widens nothing and is approved by the owner runs; that is the trust you gave the key        |
| a publisher key swap                                        | a different key is a new install, reviewed from scratch                                 | —                                                                                                          |
| a tampered store on disk                                    | the host checks the bundle hash against the pin before import                           | a process running as you can edit both; same as any file you own                                           |
| **a ferret writes a plugin to escalate**                    | the five locks (§11); grants wider than the ferret's shown in red                       | an owner who approves without reading                                                                      |
| a ferret installs through the admin token (`fy --as-owner`) | install, update and widening need a passkey from every caller (§7.2)                    | turning a plugin **off** stays passkey-free (narrowing)                                                    |
| a plugin swaps a built-in to change security                | security-path hooks and core are never swappable (§3.2)                                 | —                                                                                                          |

---

## 14. Ready by the move (Thursday 2026-12-10)

**Must land before Thursday: nothing.** Code plugins can ship in 5.1 with no breaking change **if 5.0 ships with
these seven facts as they are today** (all true at `4066548058`, D). They were sent to the lead on 2026-12-05 and are
a guard on the cutover plan.

| #   | Keep as it is                                                                                           | Where (D)                                                                                                         | Why it matters                                                                                                                                                                   |
| --- | ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1  | `GET /v1/plugins` rows are `{ id, on, contract }` and nothing else                                      | `packages/app/src/client/inventory.ts` (`InventoryBodySchema`), `packages/core/kernel/contract/kernel.ts:106-110` | the 5.0 app parses rows strictly: one new key makes it read the whole list as damaged and block **every** plugin. Installed plugins are ordinary rows                            |
| R2  | anything code-plugin-specific lives on a **new first-party plugin's own routes** (`/v1/code-plugins/…`) | (new in 5.1)                                                                                                      | a 5.0 app or `fy` sees one more unknown id and ignores it; the app's standing looks up only compiled ids (`inventory.ts`, `ownStanding`)                                         |
| R3  | no new Gate capability and no new step-up act                                                           | `packages/core/gate/contract/policy.ts:14-24`, `:276-288`                                                         | either changes Gate's **core** hash: the full-screen "update" sentence on every skewed app/daemon pair. Reuse `fleet.configure` and `catalog-install`                            |
| R4  | installed code plugins live in `state/code-plugins/`, **not** `state/kernel/plugins/`                   | `packages/core/kernel/host/data-plugins.ts` (strict schema)                                                       | a 5.0 daemon (after a downgrade) would doctor-flag every one as a broken data plugin                                                                                             |
| R5  | no built-in plugin id starts with `x-`                                                                  | checked: no package's `ferretry.id` starts with `x-`                                                              | `x-` is kebab-valid (passes `config/plugins.yaml`'s id rule, `plugin.ts:21-24`) and keeps installed ids from ever colliding with a later built-in. A validate check comes in 5.1 |
| R6  | `kernel.plugins-changed { generation }` exists and the app re-reads the inventory on it                 | `kernel.ts:47`; `packages/app/src/client/daemon-client.ts:326`                                                    | live mount reuses it with `generation + 1`; no new event                                                                                                                         |
| R7  | `api: 5` and `PROTOCOL = 1` stay; installed plugins talk only over the separately versioned Plugin bus  | `contract/ids.ts:39`, `contract/session.ts:8`                                                                     | in-process kernel ports may keep changing after the move; only the bus adapters (§6) are held still                                                                              |

**Optional insurance, not recommended:** loosening the app's inventory row parser to tolerate unknown keys. It goes
against the strict-wire rule (D, relay-protocol.md, redesign §9.6), and R1 and R2 make it unnecessary.

**One note for another design, not a Thursday item:** the harness-link Translator port is designed as pure functions
over plain data (D, `origin/docs/harness-link-design:docs/design/harness-link.md` §4.2, rule T1). Keep its input and
output serializable when it is built, so a plugin's Translator can run out of process later.

**If one of R1–R7 is broken before Thursday,** the 5.1 code-plugins release needs a core hash change, and every
app/daemon pair on different releases shows the full-screen update sentence until both update.

---

## 15. Owner decisions

| #   | Question                                                | Options                                                                                                                              | Recommendation                                                                                                              |
| --- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| D1  | When                                                    | (a) first 5.x feature after the move (5.1); (b) later                                                                                | **(a)**, as you asked. Nothing lands before Thursday (§14)                                                                  |
| D2  | Whose plugins in 5.1                                    | (a) your own and creator-mode only, third-party in 5.2; (b) all three in 5.1                                                         | **(a).** Ship the loop you asked for first; third-party adds Catalogs sharing and publisher pins (PR 10), one release later |
| D3  | Jail                                                    | (a) required; you may allow one plugin to run without it (held for your passkey); (b) optional                                       | **(a).** Without it a plugin can read your secret store off the disk                                                        |
| D4  | Passkey at the machine too, for install/update/widening | (a) yes, every caller; (b) the machine skips it, as for most acts                                                                    | **(a).** A ferret holds the admin token on the host; (b) lets it approve its own plugin                                     |
| D5  | Updates                                                 | (a) offered, applied live on one tap; (b) also auto-apply updates that widen nothing, per plugin, off by default; (c) auto-apply all | **(b).** "Live" without "silent"; a stolen publisher key still cannot widen anything unseen                                 |
| D6  | UI                                                      | (a) view documents and frames; (b) view documents only                                                                               | **(a).** Frames carry the same declared residual you accepted for `fy-render` html, shown on the install screen             |
| D7  | Swap built-ins                                          | (a) non-core, non-security-path only; (b) none in 5.1                                                                                | **(a)**                                                                                                                     |
| D8  | Versioning against the kernel                           | (a) port majors, additive within a major; (b) exact contract hash, like built-ins                                                    | **(a).** (b) parks every plugin on most releases                                                                            |
| D9  | A parked plugin's decide hooks                          | (a) removed, with a notice; (b) keep saying no                                                                                       | **(a).** (b) lets a broken plugin block every ferret start; plugin decides never guard security                             |
| D10 | Harness plugins (a new ferret type, a Translator)       | (a) not in 5.1; revisit after harness-link ships; (b) open the `harnesses` taker list to installed plugins                           | **(a).** `harnesses` is a security-path hook: it launches processes with your credentials                                   |

Also open: **native plugin programs** (a Go or Rust binary as the plugin itself). Recommendation: not in 5.1; a JS
bundle may already run declared programs through `spawn`.

---

## 16. PR plan

Builders on Sonnet; reviews on Opus or gpt-6.2-sol (the routing rule). Sizes are G. **SEC** = full security review.
Each PR lives in one home folder; the kernel PRs are the exception and name their outside files.

| #   | PR                                                                                                                                             | Home                                        | Lines (G) | Review  | Needs    |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | --------: | :-----: | -------- |
| S1  | spike: Landlock (fs + TCP) and a UDP seccomp filter from Bun; `sandbox-exec` on macOS; numbers + a yes/no                                      | `scripts/local/` (not shipped)              |       200 |    —    | —        |
| 1   | kernel: **live mount** — add/remove a package's routes, sockets, tools, hook entries and snapshot at run time, one generation each, under Gate | `packages/core/kernel`                      |       900 | **SEC** | —        |
| 2   | kernel: Slice launcher + Process bus (shared with the Tail/Work host plan; skip if those land first)                                           | `packages/core/kernel`                      |       700 | **SEC** | —        |
| 3   | `@ferretry/plugin-sdk` + Plugin bus contract: ports of §6 as versioned adapters, CI schema gate                                                | `packages/std` or new `packages/plugin-sdk` |       800 | review  | 2        |
| D1  | data-plugins PR 1: `fy plugin add/check/remove` (from the data-plugins proposal)                                                               | `packages/cli`, kernel `data-plugins.ts`    |       700 | review  | —        |
| 4   | new plugin `code-plugins`: store, pins, signature check (`ferretry-code-plugin-v1`), install screen data, approvals (every caller)             | `packages/plugins/code-plugins`             |       900 | **SEC** | 1, D1    |
| 5   | `fyd plugin-host` + jail (Linux Landlock, macOS profile), heartbeats, crash/park                                                               | `packages/plugins/code-plugins`             |       700 | **SEC** | 2, 4, S1 |
| 6   | live update: blue/green, drain, snapshots, health window, automatic rollback, notices                                                          | `packages/plugins/code-plugins`             |       600 | review  | 5        |
| 7   | app: installed-plugin surface, view-document renderer, `/plugin-frame.html` shell + `_headers` + `pages-config.sh`                             | `packages/app`                              |       800 | **SEC** | 4        |
| 8   | `fy`: `fy x-<name> <verb>`, `fy mcp serve` lists installed tools                                                                               | `packages/cli`                              |       400 | review  | 4        |
| 9   | creator mode: `fy plugin test/propose`, the `plugin-proposal` ask source, the `create-plugin` skill                                            | `packages/plugins/code-plugins`             |       600 | review  | 4, 5     |
| 10  | third-party: code plugins as a Catalogs item kind, publisher pins (5.2 if D2 = a)                                                              | `packages/plugins/catalogs`                 |       500 | review  | 4        |
| 11  | docs (`docs/code-plugins.md` contract, `docs/security.md` rows), an example plugin, an end-to-end rig row                                      | `docs/`, `examples/`                        |       500 |    —    | all      |

**Total ~7,400 lines for PRs 1–11 (G; C: 900+700+800+900+700+600+800+400+600+500+500 = 7,400). D1 (700) is already
counted in the data-plugins proposal and S1 (200) ships nothing. About 2.5 weeks of builder time (G).** PR 2 may already be in flight for
the component map; then it drops out.

**What you can do after each step:** after 4 + 5, install your own plugin from a folder and see its routes and tools;
after 6, update it live and watch a bad version roll back; after 7, see its screen on your phone without a reload;
after 9, ask a ferret to write one and approve it from the agenda.

---

## 17. What this does not do

- **No in-process plugins, ever.** The secret property and never-block both rule them out (§4.1).
- **No plugin code in the app's own document.** The signed release forbids it (§9.1).
- **No run-time extension of the reference grammar** in 5.1 (§9.3).
- **No harness plugins** in 5.1 (D10).
- **No silent loading** across a port change (§10), **no silent update** (D5).
- **No sandbox claim beyond the jail.** Where the owner turns the jail off for a plugin, that plugin is a program
  running as you, and the screen says exactly that.

---

## 18. Sources

Read 2026-12-05 (PST).

- [dsh-home]: DeepSeek harness — https://deepseek.com/en/harness/ (reached from https://deepseek.com/harness/en/, which
  answered with a "Page moved" stub)
- [dsh-awesome]: awesome-dsh-plugin README — https://github.com/awesome-dsh-plugin/awesome-dsh-plugin (first ~40,000
  characters of a 5.4 M-character README read)
- [dsh-publish]: publishing a bundle — https://deepseek-harness.github.io/deepseek-harness/en/develop/basic/publish
- [dsh-framework]: the plugin framework — https://deepseek-harness.github.io/deepseek-harness/en/develop/framework/
- [dsh-market]: plugin market — https://deepseek-harness.github.io/deepseek-harness/en/guide/plugin-market
- The New Stack, "DeepSeek open sources an agent harness where everything is a plugin" —
  https://thenewstack.io/deepseek-harness-open-source-plugins/ (title only; the body did not load)

Ferretry documents: `docs/design/redesign.md` (§2–§5, §7, §9.6, §11), `docs/design/plugin-system.md`,
`docs/design/daemon-plugins.md` (compiled-in modules, not third-party code), `docs/catalogs.md`, `docs/grants.md`,
`docs/secrets.md`, `docs/ferret-limits.md`, `docs/fy-render.md`, `docs/pwa-release-signing.md`, the data-plugins
proposal (lead brief, 2026-12-05), and on unmerged branches
`origin/docs/never-block-design:docs/design/never-block.md`,
`origin/docs/harness-link-design:docs/design/harness-link.md` and
`origin/docs/harness-link-design:docs/design/component-map.md`.

[dsh-home]: https://deepseek.com/en/harness/
[dsh-awesome]: https://github.com/awesome-dsh-plugin/awesome-dsh-plugin
[dsh-publish]: https://deepseek-harness.github.io/deepseek-harness/en/develop/basic/publish
[dsh-framework]: https://deepseek-harness.github.io/deepseek-harness/en/develop/framework/
[dsh-market]: https://deepseek-harness.github.io/deepseek-harness/en/guide/plugin-market
