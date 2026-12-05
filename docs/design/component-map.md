---
id: component-map
title: Component map — every 5.0 component, where it runs, its slice, its caches and its interfaces
---

# Component map

**Status: design, nothing here is built unless a row says "today".** 5.0 only (`rebuild/5.0-after`). Written
2026-12-05 from the owner's review of the harness-link and never-block designs:

> "what about caching? i want to know each component in terms of process etc yknw?"
> "also use cgroup to limit them! so they wont kill each other etc can you redesign the design again, with each
> component with architectural diagrams to show how it works?"

Companions: [Ferret-tail](harness-link.md) (how each ferret's harness is watched, driven and remembered) and
[Never block](never-block.md) (the daemon's main thread never does work that grows with data). This page owns: the
process and slice plan, the Process bus, the Slice launcher, the secrets design, the per-component cache list, and
**the owner-review answers (§9)**.

**Verified against `origin/rebuild/5.0-after` at `63fe5e96f9` (2026-12-05).** Labels: **M** measured · **D**
documented (code, vendor doc or spec) · **C** computed · **S** secondary source · **G** guess or target.

---

## 0. The answer on one screen

1. **Six kinds of process, each in its own cgroup slice**, so none can starve or kill another: the **daemon** (`fyd`),
   the **Tail host** (every ferret-tail), the **Work host** (index building and folding), the **tmux server**, the
   **ferrets** (one slice each, browser included), and the **Voice host**. Two of them are new (Tail host, Work host).
   One is new as a slice (tmux). One exists in name only today (voice).
2. **The daemon's main thread only communicates.** It runs routes, sessions, grants, the fence and small index
   queries. Parsing, folding and per-ferret state move to the Tail host and the Work host. Neither of them holds a
   root: the daemon reads harness files through the fence and hands them bytes.
3. **Every cache has an owner, a key, an invalidation event and a size bound** (§6). Today three caches have no bound;
   each gets one.
4. **Secrets: speed was never about the secrets.** Masking runs on every terminal redraw (10 times a second) and every
   lease decrypts every secret on the main thread (D). The fix: build a **fingerprint matcher** once per change and
   drop the plaintext; decrypt only the named secret at use time. **Password managers plug in behind one Secret
   backend port**; 1Password first, Bitwarden second; Ferretry's own store stays the default (§7).
5. **macOS has no cgroups.** There, CPU and disk priority are lowered per process and memory is watched, not capped;
   a host over its cap is restarted at an idle moment, which is cheap because its state is on disk (§3.4).

---

## 1. How to read this page

| Word             | Meaning                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Process**      | One running program with its own memory. Linux and macOS can limit and kill a process on its own.                                                                                                                                                                                                                                                                                                 |
| **Thread**       | A second line of work inside a process. It shares that process's memory. A thread cannot get its own memory cap.                                                                                                                                                                                                                                                                                  |
| **Worker**       | A JavaScript thread (a Bun Worker). It has its own heap but lives in its parent's process and slice.                                                                                                                                                                                                                                                                                              |
| **Main thread**  | The daemon's one JavaScript thread: every route, event and timer runs on it ([Never block](never-block.md) §2).                                                                                                                                                                                                                                                                                   |
| **Slice**        | A Linux cgroup made by the user's systemd manager. It can cap memory (`MemoryHigh` slows, `MemoryMax` kills inside it), weigh CPU (`CPUWeight`) and disk (`IOWeight`), and count tasks. Limits are per group of **processes**, never per thread: cgroup v2's memory controller is a domain controller, and only `cpu`, `cpuset`, `perf_event` and `pids` are threaded (D, kernel cgroup-v2 docs). |
| **Scope**        | One launched process (and its children) placed in a slice (`systemd-run --user --scope`).                                                                                                                                                                                                                                                                                                         |
| **Cache bound**  | The most a cache may hold (entries or bytes), and what it drops first when full.                                                                                                                                                                                                                                                                                                                  |
| **File watcher** | Asking the operating system "wake me when this file changes" (Linux `inotify`, macOS FSEvents) instead of re-reading on a timer. Ferretry uses one only to wake a reader early, never as the only signal: watchers drop events when their queue fills, have per-user limits, and differ on macOS and network disks.                                                                               |
| **Root**         | A folder outside Ferretry's own state that the kernel's fence vouches for (a harness home, a project). Only the daemon's main thread reads roots.                                                                                                                                                                                                                                                 |

Every component in §5 is shown the same way: where it runs, its slice, what it reads and writes, its caches, its
limits, its interfaces, and one diagram.

---

## 2. The whole system

```mermaid
flowchart TB
  APP["App on a phone<br/>or browser"] -- "Device Sync,<br/>requests" --> CAR["Carrier: relay,<br/>direct, WebRTC"]
  CAR --> D["Daemon fyd<br/>main thread"]
  D -- "Process bus" --> T["Tail host<br/>(ferret-tails)"]
  D -- "Process bus" --> W["Work host<br/>(indexes)"]
  D -- "tmux commands" --> X["tmux server"]
  X --> F["Ferrets: harness<br/>+ protocol child"]
  T -- "FIFO, socket,<br/>out journal" --> F
  F -. "transcripts:<br/>Taps read" .-> D
  D --> V["Voice host"]
  D --> B["Agent Chrome"]
```

| Component                                    | Process                        | Slice (Linux)                  | Today                                                         |
| -------------------------------------------- | ------------------------------ | ------------------------------ | ------------------------------------------------------------- |
| Daemon: kernel, core contexts, plugin halves | `fyd`, main thread             | `app.slice` → `fyd.service`    | exists                                                        |
| Ferret-tails                                 | `fyd tails` (Tail host)        | `ferretry_tails.slice`         | **new** ([Ferret-tail](harness-link.md))                      |
| Context workers (indexes, folds)             | `fyd work` (Work host)         | `ferretry_work.slice`          | **new**; today threads, mostly not built                      |
| tmux server                                  | `tmux -S …/tmux.sock`          | `ferretry_tmux.slice`          | exists, **inside `fyd.service`'s cgroup** (D)                 |
| Ferrets (harness, protocol child, terminals) | one scope each                 | `ferretry_fleet-<id>.slice`    | exists (D)                                                    |
| Agent Chrome and its worker                  | two scopes                     | `ferretry_fleet-browser.slice` | exists (D)                                                    |
| Voice host (native speech, engines)          | child process                  | `ferretry_voice.slice`         | the slice is **named but empty**: nothing is placed in it (D) |
| Tunnel (`cloudflared`)                       | child process                  | `fyd.service`                  | exists                                                        |
| App (PWA)                                    | the browser tab                | — (the phone)                  | exists                                                        |
| CLI `fy`, `fy mcp serve`                     | short-lived; per Claude ferret | the caller's; a ferret's slice | exists                                                        |

`ferretry` is the product name; the code derives every slice name from it (`packages/plugins/terminals/daemon/lib/cgroups/scope.ts:3-16`).

---

## 3. Processes and slices: who cannot kill whom

**Problem.** Today the daemon's own cgroup also holds the tmux server (`packages/cli/src/lib/daemon/unit-file.ts:243-247`),
every voice engine thread and every parse the index does. The voice slice is named but nothing is placed in it
(`packages/plugins/terminals/daemon/adapters/cgroups/service-weights.ts` only reads it). So a memory cap on the daemon would also be a cap on
every ferret's screen, and a cold index build (3.1 GB peak on the parse subset, M) grows the daemon itself. Only the
ferrets are limited ([Ferret limits](../ferret-limits.md)).

**Design.** One slice per component class, all direct children of the user's systemd manager, so their CPU weights
compare as siblings (the reason the slice names carry no dash: [Ferret limits](../ferret-limits.md)).

### 3.1 The slice tree

```mermaid
flowchart TB
  U["user manager<br/>user@UID.service"] --> A["app.slice<br/>fyd.service"]
  U --> T["ferretry_tails.slice<br/>Tail host"]
  U --> W["ferretry_work.slice<br/>Work host"]
  U --> X["ferretry_tmux.slice<br/>tmux server"]
  U --> V["ferretry_voice.slice<br/>Voice host"]
  U --> F["ferretry_fleet.slice"]
  F --> F1["fleet-ID.slice<br/>one per ferret"]
  F --> B["fleet-browser.slice<br/>agent Chrome"]
```

### 3.2 Settings (defaults, all G except "today")

| Slice                     | Holds                                                  | `CPUWeight`                             | `MemoryHigh` (slows)    | `MemoryMax` (kills inside)                       | `IOWeight` |
| ------------------------- | ------------------------------------------------------ | --------------------------------------- | ----------------------- | ------------------------------------------------ | ---------- |
| `app.slice`/`fyd.service` | daemon, its I/O pool, small threads, `cloudflared`     | 100 (slice); 200 in the unit (today)    | **1.25 GiB** (new)      | **1.5 GiB, only after tmux has moved out** (new) | 100        |
| `ferretry_tails.slice`    | Tail host                                              | 100                                     | 512 MiB                 | 768 MiB                                          | 100        |
| `ferretry_work.slice`     | Work host                                              | **20**                                  | 768 MiB                 | 1 GiB                                            | 20         |
| `ferretry_tmux.slice`     | tmux server                                            | 100                                     | 256 MiB                 | **none**: killing tmux would kill every ferret   | 100        |
| `ferretry_voice.slice`    | Voice host                                             | 200 (today's design value)              | largest model + 512 MiB | largest model + 1 GiB                            | 100        |
| `ferretry_fleet.slice`    | every ferret and the agent browser                     | 50 (today)                              | budget − 4 GiB (today)  | budget − 2 GiB (today)                           | 50         |
| one ferret                | harness, protocol child, its terminals, `fy mcp serve` | 100; 200 if a person started it (today) | 25 % of budget (today)  | 30 % of budget (today)                           | —          |
| `fleet-browser`           | Chrome and its worker                                  | 100 (today)                             | 25 % (today)            | 30 % (today)                                     | —          |

- **The caps are ceilings, not reservations.** Everything outside the fleet shares the fixed **4 GiB reserve** (owner
  decision, [Ferret limits](../ferret-limits.md)). Typical use is well under it (daemon ≤ 1 GiB is Never block's
  budget; Tail host ~300 MiB for 40 ferrets, C from §5.7; Work host ~300 MiB, G). Each cap only stops one component
  from eating the others' share.
- **The daemon gets a hard cap only after tmux moves out.** Today an OOM kill inside `fyd.service` could pick the tmux
  server and end every ferret. After P-2 (§10) a daemon over its cap is restarted by systemd (`Restart=always`, D) and
  loses nothing: ferrets are in tmux, ferret-tails rebuild from disk.
- **tmux is protected, not capped:** its `MemoryHigh` slows it and raises a status line; there is no kill.
- **`IOWeight`** is new (nothing sets it today, D). Like `ionice`, it only acts where the disk's scheduler honours it
  (BFQ, or `io.cost` configured); on most NVMe (`none`) it does nothing, and the status says so, as it already does for
  `ionice` ([Ferret limits](../ferret-limits.md)).
- **Configured in `limits.yaml`** under a new `components:` block (`tails`, `work`, `tmux`, `voice`, `daemon`), with the
  existing rule: a tightening applies at once, a loosening is held until the owner confirms it.

### 3.3 Who is protected from whom

| If this goes wrong …        | … the kernel acts here                                                      | … and these keep working                                               |
| --------------------------- | --------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| a ferret runs away (memory) | that ferret's slice (slowed, then killed)                                   | every other ferret, the daemon, the hosts, tmux                        |
| the whole fleet fills       | `ferretry_fleet.slice`                                                      | the daemon, the hosts, tmux, voice                                     |
| a cold index build balloons | `ferretry_work.slice` (the Work host restarts)                              | everything else; the index resumes from its cursor                     |
| one ferret-tail leaks       | `ferretry_tails.slice` (the Tail host restarts in < 1 s, G)                 | every harness; phones see a Register snapshot, Records resume by `seq` |
| the daemon leaks            | `fyd.service` (systemd restarts it)                                         | every harness (tmux is in its own slice); hosts restart with it        |
| voice loads a huge model    | `ferretry_voice.slice`                                                      | everything else                                                        |
| the machine is CPU-busy     | weights: voice 200 > daemon 100 = tails 100 = tmux 100 > fleet 50 > work 20 | the daemon answers; indexing waits                                     |

### 3.4 macOS, honestly

- **No cgroups, so no memory caps.** Each process is launched the way ferrets already are: `taskpolicy -c utility nice
-n 10` for the Work host (background), default priority for the Tail host and tmux (they face the person), the
  ferrets as today (`scope.ts:200-202`, D).
- **Memory is watched every 30 s, not capped** (the ferret watcher's rule, `watch.ts:35`, D). A host over its configured
  cap is **restarted by the daemon at its next idle moment** (no open Attempt, no Turn mid-write). That is cheap because
  the Tail host and the Work host rebuild from disk. A spike between two looks is not seen.
- **The daemon and tmux get no protection** on macOS beyond lower priority for everything else.

---

## 4. Interfaces between processes

The ferret-tail's own interfaces (Harness Source, Translator, Harness Channel, Send port, Tail log, Tail Sync, Device
Sync, Records feed) are defined in [Ferret-tail](harness-link.md) §2.2. The Work port and the Pacer are defined in
[Never block](never-block.md) §6.4–6.5. This page owns three.

### 4.1 Process bus (`ProcessBus`)

**What.** How the daemon talks to the Tail host and the Work host: one unix socket per host, framed, versioned, with
credits.

```mermaid
sequenceDiagram
  participant D as Daemon (main)
  participant H as Host (tails or work)
  D->>H: spawn in its slice (Slice launcher)
  H->>D: hello {role, build, busVersion}
  D-->>H: ok + credits
  D->>H: frames (stream id, kind, payload)
  H-->>D: frames back, within credit
  Note over D,H: socket closes → host flushes and exits
```

| Property     | Value (G unless marked)                                                                                                                                                                                 |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Transport    | unix socket in a `0700` run folder in Ferretry's state; the peer's uid is checked on accept (`SO_PEERCRED` / `getpeereid`; Bun support is spike S4, else a 32-byte token handed over an inherited pipe) |
| Frame        | `[u32 length][u8 kind][u32 stream][payload]`; payload JSON, or raw bytes for Tap ranges; **≤ 1 MiB per frame**                                                                                          |
| Version      | first frame `hello {role, build, busVersion}`; the daemon only starts hosts from its own binary, so a mismatch is a bug and restarts the host                                                           |
| Flow control | per stream credits (like the relay's 32-frame window, D). **The file is the buffer:** a Tap sends a byte range only when the ferret-tail has credit, so nothing piles up in memory                      |
| Deadlines    | every request carries one (250 ms for a page). Past it the caller answers from what it has (the Sync mirror, the index) with `stale: true`, never waits                                                 |
| Lifetime     | a host exits when the socket closes; the daemon restarts a host that exits (1 s, 2 s, 4 s … ≤ 30 s)                                                                                                     |

### 4.2 Slice launcher (`SliceLauncher`)

**What.** Starts a process in a named slice with properties, proves the scope first, and falls back loudly. It is
today's ferret launch (`packages/plugins/terminals/daemon/lib/cgroups/scope.ts`, `launch.ts`), moved into the kernel so
the kernel can start its own hosts (a plugin cannot be a kernel dependency, [spine](../rebuild/spine.md) §4).
Terminals then calls the kernel's launcher for ferrets.

```mermaid
flowchart TB
  C["Caller: kernel<br/>or Terminals"] --> L["Slice launcher"]
  L --> P{"Prove scope<br/>around true"}
  P -- ok --> S["systemd-run --user<br/>--scope --slice=…"]
  P -- refused --> U["start unconfined<br/>+ loud status"]
  L -- macOS --> M["taskpolicy +<br/>nice"]
```

### 4.3 Secret backend (`SecretBackend`)

Defined with the secrets design in §7.4.

### 4.4 Every interface, and its owner

| Interface       | Between                                  | Owner document                                                         |
| --------------- | ---------------------------------------- | ---------------------------------------------------------------------- |
| Harness Source  | harness → ferret-tail                    | [Ferret-tail](harness-link.md) §4.1                                    |
| Translator port | Source input → Unified Conversation      | [Ferret-tail](harness-link.md) §4.2                                    |
| Harness Channel | ferret-tail → harness                    | [Ferret-tail](harness-link.md) §5.3                                    |
| Send port       | Mailbox and ferret-tail                  | [Ferret-tail](harness-link.md) §8.1                                    |
| Tail log        | ferret-tail and disk                     | [Ferret-tail](harness-link.md) §9                                      |
| Tail Sync       | ferret-tail → daemon                     | [Ferret-tail](harness-link.md) §11.4                                   |
| Device Sync     | daemon → device                          | [Ferret-tail](harness-link.md) §11.5                                   |
| Records feed    | ferret-tail → indexes                    | [Ferret-tail](harness-link.md) §12; [Never block](never-block.md) §6.3 |
| Work port       | daemon → Work host                       | [Never block](never-block.md) §6.5                                     |
| Pacer           | background job → kernel                  | [Never block](never-block.md) §6.4                                     |
| Index query     | route → read-only SQLite                 | [Never block](never-block.md) §6.5                                     |
| Process bus     | daemon and hosts                         | this page §4.1                                                         |
| Slice launcher  | kernel, Terminals → systemd / taskpolicy | this page §4.2                                                         |
| Secret backend  | Vault and a secret store                 | this page §7.4                                                         |
| Fingerprint set | Vault → every masker                     | this page §7.3                                                         |

---

## 5. Components

### 5.1 Daemon main thread (kernel)

| Aspect     | Detail                                                                                                                                                                                                                                                                                                                      |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Runs in    | `fyd`, main thread; the runtime's I/O pool for async disk, gzip and hashing; the loop watchdog thread (`packages/core/kernel/host/adapters/loop-watchdog.ts:80`, D)                                                                                                                                                         |
| Slice      | `app.slice` → `fyd.service` (`CPUWeight=200`, `MemoryLow=4G` today, D)                                                                                                                                                                                                                                                      |
| Does       | carriers and §14 sessions, Gate (grants, step-up), routing, the event bus, the fence, jobs, the Pacer, the meters, the Sync mirror                                                                                                                                                                                          |
| Reads      | roots through the fence (one bounded window at a time); its own state                                                                                                                                                                                                                                                       |
| Writes     | every source of truth the core contexts own (§5.2–5.5)                                                                                                                                                                                                                                                                      |
| Caches     | **fence index**: key = device and inode of private places; invalidated when a folder's identity moves; bound 4,096 members per tree, 65,536 per collection, depth 3, fails closed past it (`host/fence-index.ts:51-55`, D) · **route etags**: from each index's version · **Sync mirror**: §5.2 · **fingerprint set**: §7.3 |
| Limits     | Never block's budgets, now **gates** (owner Q5): slice ≤ 50 ms, loop p99 ≤ 20 ms, idle busy ≤ 2 %, GET p99 ≤ 50 ms                                                                                                                                                                                                          |
| Interfaces | Device Sync and request sessions; Process bus; event bus; Pacer; fence; Slice launcher                                                                                                                                                                                                                                      |

```mermaid
flowchart TB
  IN["Sessions in<br/>(carriers)"] --> G["Gate<br/>grants"]
  G --> R["Router"]
  R --> Q["Index queries<br/>(LIMIT)"]
  R --> FE["Fence<br/>(bounded reads)"]
  EV["Event bus<br/>(coalesced)"] --> R
  PB["Process bus"] --> EV
  PA["Pacer"] -.-> FE
```

### 5.2 Ferrets (`core/ferrets`, on main)

| Aspect     | Detail                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Runs in    | `fyd` main thread; its ferret-tails run in the Tail host (§5.7)                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Does       | ferret records and journals; the **Tail supervisor** (starts the Tail host, routes Sends and Tap bytes); one **Tap** per running ferret's transcript; the **Sync mirror**                                                                                                                                                                                                                                                                                                                     |
| Writes     | session records, `history.jsonl` journals (appended from the kept tail, Never block W2-1), `index.sqlite`                                                                                                                                                                                                                                                                                                                                                                                     |
| Caches     | **session index** `index.sqlite` (a cache; rebuilt by `ferrets.index-rebuild`, D) · **listed index** in memory (`listed-session-index.ts:36`, D): today one row per session on record, **unbounded**; new bound: the live set plus the 500 newest (G), older rows read from SQLite · **Taps**: one held handle per running ferret (bound: running ferrets) · **Sync mirror**: newest Registers + last 256 Records per ferret somebody watches, dropped 60 s after the last watcher leaves (G) |
| Limits     | a Tap reads ≤ 4 MiB per tick of whole lines; a mirror miss pages from the Tail log (≤ 50 Records)                                                                                                                                                                                                                                                                                                                                                                                             |
| Interfaces | Process bus (Tap bytes, Tail Sync, Send port), Device Sync, Records feed (re-published on the event bus)                                                                                                                                                                                                                                                                                                                                                                                      |

```mermaid
flowchart TB
  TR["Harness transcript"] --> TAP["Tap<br/>(held handle)"]
  TAP -- "bytes" --> TS["Tail supervisor"]
  TS -- "Process bus" --> TH["Tail host"]
  TH -- "Tail Sync" --> MIR["Sync mirror"]
  MIR -- "Device Sync" --> DEV["Devices"]
  TH -- "records-appended" --> BUS["Event bus"]
```

### 5.3 Mailbox (`core/mailbox`, on main)

| Aspect     | Detail                                                                                                                                                                   |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Does       | owns Sends and their Attempts; writes `prepared` before any byte leaves; settles results; decides the next Channel ([Ferret-tail](harness-link.md) §8)                   |
| Reads      | the send ledger **by id and by version**, never whole (today `MailboxApi.sends` answers the whole ledger, `core/mailbox/daemon/mailbox-api.ts:100`, D; Never block W2-4) |
| Caches     | **open Attempts by send id** (bound: open sends; settled rows leave memory) · **ledger offset index** (one entry per 64 rows, G)                                         |
| Limits     | one open Attempt per Send (S-1); a waiter reads from a cursor                                                                                                            |
| Interfaces | Send port (Process bus); Conversation's send ledger                                                                                                                      |

```mermaid
flowchart TB
  REQ["Send request"] --> W["Write prepared<br/>(disk first)"]
  W --> SP["Send port"]
  SP --> FT["Ferret-tail"]
  FT -- "settled, proof" --> ST["Settle Attempt"]
  ST --> NX{"refused?"}
  NX -- yes --> W
```

### 5.4 Asks, Agenda and Board (on main)

| Aspect     | Detail                                                                                                                                                                                                                                                                                                                                                 |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Does       | agenda ledgers and ask versions (`core/asks`); the board's tasks and lanes; the agenda view                                                                                                                                                                                                                                                            |
| Caches     | **agenda ledger cache** (`file-agenda-ledger-repository.ts:135`, D): key = session; checked by `stat` per read, dropped on write; limit 2,048, raised to the number of ledgers last listed (so it grows with data) → new: **one agenda snapshot per version**, shared by Board, Agenda and Warden (Never block W4-2), bounded at 4,096 ledgers LRU (G) |
| Limits     | every list pages (50, max 200, owner Q7); the 60 s board tick reacts to `agenda-changed`, never re-derives the whole board                                                                                                                                                                                                                             |
| Interfaces | event bus (`agenda-changed {version}`); Device Sync (agenda summary as a sync object)                                                                                                                                                                                                                                                                  |

```mermaid
flowchart TB
  W["Asks: own write"] -- "agenda-changed v" --> S["Snapshot v<br/>(built once)"]
  S --> B["Board"]
  S --> A["Agenda"]
  S --> WD["Warden"]
```

### 5.5 Vault (`core/vault`, on main)

Secret storage, use and masking. The full design is §7. In one line: today every lease decrypts every secret on the
main thread; after this design the Vault builds a **fingerprint set** once per change, ships only that to every masker,
and decrypts only the named secret at use time.

### 5.6 Conversation (`plugins/conversation`)

| Aspect     | Detail                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Runs in    | main thread (routes, send ledger, attachments); the Work host (index building, search index); a `pdf-decrypt` thread (stays in `fyd`: it handles a password per request, and a password never crosses a process it does not need to)                                                                                                                                                                                                                                                                                                           |
| Writes     | the send ledger (`sends.jsonl`), the queue, attachments; on the Work host: `conversation-index.sqlite`, `search.sqlite`                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Reads      | running ferrets: the Unified Conversation (Device Sync, pages from the Tail log). Resting conversations: transcripts through the fence, bounded windows                                                                                                                                                                                                                                                                                                                                                                                        |
| Caches     | **conversation index** (SQLite, one row per transcript file; today refreshed by a whole walk, D) → fed by `records-appended` and the backstop · **transcript rows index** (bound 64 MiB, LRU, D `reader/lib/session/conversation-index.ts:54`) · **tail cache** (256 sessions, D `tail-cache.ts:45`) · **describer cache** (`links/lib/conversation-describer.ts:264`, D): **unbounded** today → moves into the index DB · **work index** (in-memory inverted index, `search/lib/work-index.ts:106`, D): bound to the hot set (48 h, owner Q7) |
| Limits     | every list pages (50, max 200); answers ≤ 256 KiB; gzip only on audited routes (owner Q7)                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Interfaces | Records feed (consumer); Work port; Index query (read-only SQLite on main)                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

```mermaid
flowchart TB
  RA["records-appended"] --> M["Main: coalesce"]
  M -- "Work port" --> CI["conversation-index<br/>(Work host)"]
  CI --> DB[("index + search<br/>SQLite")]
  RQ["GET list (page)"] --> RO["read-only<br/>handle"]
  RO --> DB
```

### 5.7 Tail host and ferret-tails

| Aspect     | Detail                                                                                                                                                                                                                                                        |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Runs in    | process `fyd tails` (the same binary, another role), child of the daemon, in `ferretry_tails.slice`                                                                                                                                                           |
| Does       | one ferret-tail per running ferret: Translators, the Unified Conversation, Channels, the Tail log ([Ferret-tail](harness-link.md))                                                                                                                            |
| Reads      | Tap bytes from the daemon; its own Out journals, FIFOs and app-server sockets in `state/tails/`. **No root.**                                                                                                                                                 |
| Writes     | `state/tails/<ferret>/`: Tail log segments, indexes, checkpoint, pipes                                                                                                                                                                                        |
| Caches     | per ferret-tail: **hot window** (newest 2,000 Records or 4 MiB) · **Registers** · **segment index** (~100 KB per 256 MiB log, C) · **parser buffer** (≤ 4 MiB of an unfinished line). Invalidation: none needed — Records never change; a new `tailId` resets |
| Limits     | input queue 256 messages per ferret-tail, pane looks coalesced; Records ≤ 64 KiB bodies (T5). Memory ≈ 40 × ~7 MiB + ~50 MiB runtime ≈ **330 MiB at 40 ferrets** (C from G sizes), under its 512 MiB `MemoryHigh`                                             |
| Interfaces | Process bus; Harness Channel; Tail Sync; Send port; Records feed                                                                                                                                                                                              |

```mermaid
flowchart TB
  PB["Process bus"] --> Q["Per-ferret queue<br/>(bounded)"]
  Q --> TR["Translator"]
  TR --> UC["Unified<br/>Conversation"]
  UC --> LOG[("Tail log")]
  UC --> OUT["Tail Sync,<br/>records-appended"]
  OUT --> PB
```

### 5.8 Work host and context workers

| Aspect     | Detail                                                                                                                                                                                                                         |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Runs in    | process `fyd work`, child of the daemon, in `ferretry_work.slice` (CPU weight 20)                                                                                                                                              |
| Does       | `conversation-index` (parse heads, tails and appended ranges; write the index and search DBs), `usage-fold` (fold Turn usage into `analytics.sqlite` and each ferret's spend). Later context workers that only compute join it |
| Stays out  | Logins' `housekeeping` thread (it handles sign-in tokens), `pdf-decrypt` (a password per request), voice engines (§5.12)                                                                                                       |
| Reads      | bytes the daemon read through the fence (transferred); Tail log segments, read-only, by offset. **No root, `env: {}`**                                                                                                         |
| Writes     | its own derived SQLite files only (WAL; it owns checkpoints). The main thread opens them read-only (Never block K-12)                                                                                                          |
| Caches     | **parse batch**: at most 64 files or 64 MiB in flight (G) · **statement cache** per DB. The DBs themselves are caches of sources it does not own; each is rebuildable                                                          |
| Limits     | queue depth 64 per worker (over it a request path answers `503 Retry-After`, a sweep waits); the main-side reads that feed it go through the **Pacer** (owner Q7: background work ≤ 20 % of the main thread)                   |
| Interfaces | Process bus; Work port; Records feed (consumer)                                                                                                                                                                                |

```mermaid
flowchart TB
  M["Main: fenced read<br/>(paced)"] -- "bytes" --> WP["Work port"]
  RA["records-appended"] --> WP
  WP --> CI["conversation-index"]
  WP --> UF["usage-fold"]
  CI --> D1[("index DB")]
  UF --> D2[("analytics DB")]
  CI -- "small diff" --> M
```

### 5.9 Terminals and the tmux server

| Aspect     | Detail                                                                                                                                                                                                        |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Runs in    | Terminals on the main thread; **one shared tmux server** (`terminals/daemon/index.ts:177-190`, D), one tmux session per ferret; one long-lived control-mode client for queries (`control-tmux-process.ts`, D) |
| Slice      | tmux server: **today inside `fyd.service`** (it is spawned from the unit; `KillMode=process` keeps it alive across restarts, D) → **`ferretry_tmux.slice`** (P-2)                                             |
| Does       | panes, pane looks, typed keys, agent terminals, the terminal viewer stream, pane-held pipes ([Ferret-tail](harness-link.md) §10)                                                                              |
| Caches     | **viewer frames** per open viewer (last screen; bound: open viewers) · pane looks are not cached: each answers one question                                                                                   |
| Limits     | viewer redraw poll 100 ms (`TERMINAL_REDRAW_POLL_MS`, D); each poll today takes a Vault lease (`terminals/daemon/index.ts:445`, D) → after §7 it masks with the fingerprint set and takes no lease            |
| Interfaces | Harness Source (`pane`); Harness Channel (`typed`); Slice launcher                                                                                                                                            |

```mermaid
flowchart TB
  T["Terminals<br/>(main)"] -- "control mode" --> X["tmux server<br/>(tmux slice)"]
  X --> P1["ferret pane"]
  X --> P2["protocol child<br/>window"]
  T -- "look, keys" --> FT["Ferret-tail"]
```

### 5.10 A ferret: harness and protocol child

| Aspect     | Detail                                                                                                                                                                                                                                                             |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Runs in    | the harness is the pane's program, wrapped in `systemd-run --user --scope` in `ferretry_fleet-<id>.slice` (`tmux-runner.ts:1194-1204`, D). Its protocol child (Codex app-server, an ACP agent) runs in a second window of the same tmux session, in the same slice |
| Writes     | its own transcript in its harness home (Claude, Codex); its Out journal (protocol children); nothing of Ferretry's                                                                                                                                                 |
| Caches     | the harness's own (not Ferretry's)                                                                                                                                                                                                                                 |
| Limits     | per-ferret memory 25 % soft / 30 % hard of the budget, 4,096 tasks, CPU weight 100 (200 if a person started it), `ionice -c2 -n7` (D, [Ferret limits](../ferret-limits.md)). Its agent terminals and `fy mcp serve` share the allowance                            |
| Interfaces | Harness Source; Harness Channel                                                                                                                                                                                                                                    |

```mermaid
flowchart TB
  S["ferret slice"] --> H["harness<br/>(pane 1)"]
  S --> C["protocol child<br/>(window 2)"]
  S --> TM["agent terminals"]
  H --> TR[("transcript")]
  C --> OJ[("out journal")]
```

### 5.11 Agent browser

| Aspect     | Detail                                                                                                                                      |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Runs in    | Chrome and the browser worker, two scopes in `ferretry_fleet-browser.slice`, children of the daemon (`browsers/daemon/index.ts:139-143`, D) |
| Survives   | not a daemon restart (stopped on stop, D). Accepted: an agent's page is reopened, its profile kept                                          |
| Caches     | the profile lease; the worker's line assembler (today O(n²), Never block W5-2)                                                              |
| Limits     | one shared allowance: 25 % soft, 30 % hard of the budget, 4,096 tasks (D)                                                                   |
| Interfaces | the DevTools pipe; the browser tools                                                                                                        |

```mermaid
flowchart TB
  D["Daemon<br/>(browser tools)"] --> W["browser worker"]
  W -- "DevTools pipe" --> C["Chrome"]
  C --- S["fleet-browser slice"]
  W --- S
```

### 5.12 Voice host

| Aspect     | Detail                                                                                                                                                                                                                                                  |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Today      | a native speech child process (`voice/daemon/adapters/child-speech-thread.ts:90-93`, D) **plus** WASM engine threads `speech`, `reply`, `google` **inside `fyd`** (`voice/manifest.ts:45`, D). The voice slice is named but nothing is placed in it (D) |
| Design     | one **Voice host** process in `ferretry_voice.slice` (CPU weight 200, as designed): the native child is launched there, and the WASM engines move into it, so a model's memory stops counting against the daemon                                        |
| Caches     | **loaded model** (bound: one model per engine) · **"verified" memo** by file identity (device, inode, size, mtime), kept across restarts, so the 652 MB model is not hashed again (Never block W5-1) · decoded audio buffers (bound per utterance)      |
| Limits     | `MemoryMax` = largest installed model + 1 GiB (G)                                                                                                                                                                                                       |
| Interfaces | its own pipes (stdin/stdout and one extra pipe, D)                                                                                                                                                                                                      |

```mermaid
flowchart TB
  D["Daemon<br/>(voice plugin)"] -- "pipes" --> VH["Voice host<br/>(voice slice)"]
  VH --> E["engines<br/>(WASM, native)"]
  VH --> MV["model verify<br/>(streamed, memo)"]
```

### 5.13 Every other daemon plugin

All run their daemon half on the main thread, in `fyd.service`. Each keeps the rules of [Never block](never-block.md):
a request reads a page, a timer reacts to an event, a sweep is paced.

| Plugin                                                                                                                                                                | Main cache today (D unless marked)                                       | Bound today                          | After                                                              |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------ | ------------------------------------------------------------------ |
| `warden`                                                                                                                                                              | reads the send ledger and agenda per pass                                | none (whole reads, A24)              | agenda snapshot per version; `records-appended` instead of rereads |
| `pulls`                                                                                                                                                               | GitHub ETag answers on disk, indexed in memory (`lib/cache/store.ts:35`) | 32 MiB per project, 8 MiB per answer | kept                                                               |
| `projects`                                                                                                                                                            | project file index (`features/files/cache.ts:64`), stale after 30 s      | 16 projects, 2 builds                | judge each folder once per stamp, paced (W6-6)                     |
| `usage`                                                                                                                                                               | usage feed snapshot every 300 s; provider quota per login, 60 s          | one per login                        | spend from `records-appended`; fold on the Work host               |
| `codex`                                                                                                                                                               | model catalog by binary and folder, 300 s; proof per ferret              | per binary; per ferret               | proof kept as a held handle (W3-1)                                 |
| `runtimes`                                                                                                                                                            | command results, 10 s window (`adapters/command-cache.ts:18`)            | per command                          | setup scan by stamp, paced (W6-7)                                  |
| `packs`                                                                                                                                                               | probe results (`lib/probe.ts:84`)                                        | per probe                            | kept                                                               |
| `skills`, `mcp`, `catalogs`, `logins`                                                                                                                                 | inventories rebuilt on read                                              | none                                 | built once per config change (W4-3…W4-5)                           |
| `connections`                                                                                                                                                         | carrier state; `cloudflared` child                                       | bounded                              | kept                                                               |
| `access`, `accounts`, `agenda`, `board`, `connector`, `create`, `git-accounts`, `layouts`, `lessons`, `onboarding`, `relocate`, `search`, `shells`, `tidy`, `updates` | small, per config or per request                                         | bounded by configuration             | each list pages; each sweep paced (Never block §9)                 |

### 5.14 The app (PWA)

| Aspect     | Detail                                                                                                                                                                                                                                              |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Runs in    | the browser tab (main thread) and its service worker                                                                                                                                                                                                |
| Caches     | **sync store** in IndexedDB: per watched ferret the Registers and the newest 500 Records; LRU over ferrets, 50 MB total (G) · **signed release** in Cache Storage (re-checked on every read, D) · **outbox** (unsent requests, keyed by request id) |
| Limits     | phone main thread < 30 ms/s while streaming (rig row H13, G); one Device Sync session per daemon                                                                                                                                                    |
| Interfaces | Device Sync; request sessions                                                                                                                                                                                                                       |

```mermaid
flowchart TB
  DS["Device Sync"] --> ST[("sync store<br/>IndexedDB")]
  ST --> SC["Screens"]
  SC -- "tap" --> OB["Outbox<br/>(local echo)"]
  OB --> RQ["Request session"]
```

### 5.15 The CLI

`fy` is short-lived and holds no cache. `fy mcp serve` is one stdio MCP server per running Claude ferret, started by
Claude itself, so it lives in that ferret's slice and is limited with it (D).

---

## 6. Every cache, with its bound

The rule (new in [Never block](never-block.md) NB10): **every cache has one owner, a key, an invalidation event and a
size bound, and says what it drops first.** A cache whose size grows with stored data needs a bound or a move to disk.

| Cache                                | Owner, where it runs             | Key                         | Invalidated by                        | Bound today (D)                       | Bound after (G)                                |
| ------------------------------------ | -------------------------------- | --------------------------- | ------------------------------------- | ------------------------------------- | ---------------------------------------------- |
| fence index                          | kernel, main                     | device, inode               | folder identity moved                 | 4,096 / 65,536, depth 3; fail closed  | kept                                           |
| listed session index                 | Ferrets, main                    | session id                  | own writes                            | **none** (one row per session)        | live set + 500 newest                          |
| session index (SQLite)               | Ferrets, main                    | session id                  | own writes; format change → rebuild   | disk                                  | kept                                           |
| Sync mirror                          | kernel sync, main                | ferret                      | Tail Sync                             | — (new)                               | watched ferrets; 256 Records each; 60 s linger |
| hot window, Registers, segment index | ferret-tail, Tail host           | seq                         | never (immutable Records)             | — (new)                               | 2,000 Records or 4 MiB per ferret              |
| open Attempts                        | Mailbox, main                    | send id                     | settle                                | —                                     | open sends only                                |
| agenda ledgers                       | Asks, main                       | session                     | `stat` per read; own write            | 2,048, raised to the ledger count     | one snapshot per version; 4,096 LRU            |
| conversation index (SQLite)          | Conversation, Work host          | transcript file             | `records-appended`; backstop sweep    | disk; refreshed by whole walks        | event-fed, paced backstop                      |
| describer cache                      | Conversation, main               | source path                 | size and mtime                        | **none**                              | moved into the index DB                        |
| transcript rows index                | Conversation, main               | session                     | file identity, last-record hash       | 64 MiB LRU                            | kept (resting conversations only)              |
| tail cache                           | Conversation, main               | session                     | file change, fingerprint              | 256 sessions                          | kept (resting conversations only)              |
| work index (inverted)                | Conversation search, main        | term                        | own writes                            | **none stated**                       | hot set (48 h)                                 |
| project file index                   | Projects, main                   | project                     | 30 s staleness                        | 16 projects                           | per folder stamp                               |
| pulls answers                        | Pulls, disk + main               | request                     | GitHub ETag                           | 32 MiB per project                    | kept                                           |
| usage snapshot, provider quota       | Usage, main                      | login                       | 300 s / 60 s                          | one per login                         | spend from events                              |
| Codex catalog, proof                 | Codex, main                      | binary + folder; ferret     | 300 s; reuse window                   | per binary; per ferret                | proof as a held handle                         |
| command results                      | Runtimes, main                   | command                     | 10 s                                  | per command                           | kept                                           |
| fingerprint set (redaction)          | Vault, main → shipped to maskers | every mask source's version | `vault-changed`, a login secret saved | — (today: none, every lease decrypts) | one set per version (§7.3)                     |
| voice "verified" memo                | Voice host                       | device, inode, size, mtime  | file identity changes                 | —                                     | one entry per model                            |
| app sync store                       | app, IndexedDB                   | ferret, seq                 | Device Sync                           | —                                     | 500 Records per ferret; 50 MB                  |

---

## 7. Secrets: speed, isolation and password managers

The owner: "for passwords and encryption -- why does it need to be fast? isn't it a different isolated thread? can we
use 1password or other password manager instead of our own?"

### 7.1 What the audit found (D, `packages/core/vault` at `63fe5e96f9`)

- **Storage:** `state/vault/vault.json`, AES-256-GCM per entry with a random 96-bit IV and the secret's name as
  associated data; the 32-byte key is `vault.key`, mode `0600`, beside it (`contract/store.ts:5-8`, `:31-62`). The
  store protects against accidents only, because the key sits beside the ciphertext (`docs/secrets.md`).
- **Every masking read is a "lease"** (`kernel.redaction.read`, `core/kernel/host/host.ts:851-853`): it reads the vault
  file and the key, then decrypts **every** secret (`vault.ts:266`, `webcrypto-secret-cipher.ts:118-135`), plus the
  Accounts plugin's login secrets, and drops them when the call returns. **No cache, by design** (`vault.ts:246-252`):
  the plaintext lives only for that call.
- **It runs on the main thread** with no worker. Decryption is async WebCrypto; the file reads, JSON parse, base64 and
  the scrub itself are main-thread work.
- **It runs often:** the terminal viewer takes a lease on every 100 ms redraw poll, with bursts after each keystroke
  (`terminals/daemon/index.ts:445`, `stream-policy.ts:37`): about **10 leases a second per open terminal viewer**. Also
  the agent terminal tool (250 ms), snapshots, session files, live events, the Warden and Codex rollouts. One `use`
  opens the vault at least 3 times (`use.ts:102`, `:128`).

### 7.2 Why it needs to be fast

**Not because secrets are special: because masking sits on every screen refresh.** Every piece of text Ferretry shows
or stores passes the scrub, so the scrub's cost is paid at the rate text moves: 10 times a second per terminal viewer.
Today each of those decrypts every secret and re-reads two files. At 30 secrets and 3 open viewers that is ~900
decrypts and ~60 file reads a second on the main thread (C).

**Would an isolated thread help?** Only partly. Decryption could move off the main thread, but the masking needs the
values (or something derived from them) **where the text is**: the main thread for terminals and routes, the Tail host
for Records. Moving decryption alone would still ship plaintext to every masker. The better fix changes the shape:

### 7.3 The fingerprint set (masking without holding the secrets)

**Design (G; spike and security review).** Once per change of any mask source, the Vault decrypts everything once,
builds a **fingerprint set**, and drops the plaintext. Every masker gets only the set.

```mermaid
flowchart TB
  CH["vault-changed or<br/>login secret saved"] --> B["Vault: decrypt all,<br/>once"]
  B --> FP["Build fingerprint set"]
  FP --> DROP["Drop the plaintext"]
  FP --> M1["Main: terminals,<br/>routes"]
  FP --> M2["Tail host:<br/>Translators"]
```

- **Needles.** Every spelling today's scrub looks for becomes its own byte string: UTF-8, Latin-1, UTF-16 LE and BE,
  and the line-break forms (`packages/core/vault/daemon/lib/secrets/encoded-values.ts`, D).
- **The set.** For each needle length `L`: a 64-bit rolling hash of the needle (random base per build) mapped to a
  keyed fingerprint `HMAC-SHA-256(k, needle)` truncated to 128 bits, where `k` is a random key made at each build. No
  needle is kept.
- **The scan.** For each distinct length, roll the hash over the text; only on a rolling-hash hit, fingerprint that
  window and compare. Cost is a few cheap operations per byte per distinct length, plus one HMAC per (rare) hit.
- **Partial text** (streaming) holds back the last `L − 1` characters, as before.
- **Parity:** the set must mask exactly what today's scrub masks; a corpus test compares both on every change.

**What it buys.** No decrypt and no file read per lease: one build per change. No plaintext copies spread into the
Tail host or kept in memory between changes (this replaces Never block's D10, "keep one decrypted set per version").
**What it does not buy:** a fingerprint with its key is still a hash an attacker who can read the process memory could
test guesses against, so a **weak** password is still guessable offline; a random API token is not. The store still
protects against accidents, not against the same user (`docs/secrets.md`).

**Use.** `${secret:NAME}` decrypts **only the named entries**, once, at exec time, into the child's environment (today's
opaque handle path, `core/kernel/host/permissions.ts:457-461`, D). That is microseconds and stays on main.

### 7.4 Password managers: one Secret backend port

**Answer: yes.** A password manager can hold the secrets, behind one port, and "use, never read" still holds. Ferretry's
own store stays the default, because it works offline and headless with no account, and because a password manager's
own access token has to be kept somewhere.

```ts
// core/vault/contract (shape, G)
interface SecretBackend {
  readonly id: 'ferretry' | '1password' | 'bitwarden' | 'keychain';
  names(): Promise<readonly SecretName[]>; // what exists; never a value
  version(): Promise<string>; // moves when any value may have moved
  /** Prepare ONE child: either values into its environment (reader) or a wrapping argv (injector). */
  prepare(names: readonly SecretName[], child: ChildSpec): Promise<ChildSpec>;
  /** For the fingerprint build only; the capability is held by the Vault alone (as SecretVault is today). */
  maskValues(): AsyncIterable<Uint8Array>;
}
```

```mermaid
flowchart TB
  A["Agent: run with<br/>secret:GH_TOKEN"] --> V["Vault"]
  V --> SB{"Backend of<br/>GH_TOKEN"}
  SB -- ferretry --> R["decrypt, put in<br/>child env"]
  SB -- 1password --> I["wrap: op run<br/>--env-file …"]
  R --> C["Child process"]
  I --> C
  C -- "output" --> S["Scrub with<br/>fingerprint set"]
```

Two kinds of backend:

- **Reader:** the Vault reads the value at spawn and puts it in the child's environment (Ferretry's store, `op read`,
  1Password Connect, OS keychain).
- **Injector:** the Vault wraps the child so the manager puts the value in (`op run`, `bws run`). Ferretry never sees
  the value at use time, and `op run` also masks the child's output by default ("`<concealed by 1Password>`",
  `--no-masking` turns it off, D).

**Masking still needs the values once per change.** Ferretry masks its own screens and transcripts, which `op run`
never sees. So the Vault reads each value once per backend version to build the fingerprint set, then drops it
(`maskValues()`). For 1Password this costs reads, and service accounts are rate-limited (D): Individual and Families
1,000 requests a day; Teams 1,000 reads an hour and 5,000 a day; Business 10,000 reads an hour and 50,000 a day. One
version check every 5 min is 288 a day, plus one read per secret only when an item's version moves (C): it fits even
the smallest plan, while today's 10-per-second lease loop never could.

| Backend                               | Unattended sign-in                                                                                                              | Inject without reading   | Masking                                                                              | Cost (D)                                  | Verdict                                                          |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------ | ------------------------------------------------------------------------------------ | ----------------------------------------- | ---------------------------------------------------------------- |
| **Ferretry store** (today)            | key file                                                                                                                        | no (reads, today's path) | fingerprint set                                                                      | free                                      | **default**                                                      |
| **1Password** `op`                    | service account token (`OP_SERVICE_ACCOUNT_TOKEN`, CLI ≥ 2.18.0) or Connect; the desktop app only while it is open and unlocked | **yes**, `op run`        | `op run` masks child output; Ferretry builds its set from `op read` once per version | a 1Password plan                          | **first plugin backend**                                         |
| **Bitwarden Secrets Manager** `bws`   | machine access token (`BWS_ACCESS_TOKEN`)                                                                                       | **yes**, `bws run`       | no masking documented; Ferretry's set                                                | free plan exists; Teams $6 a user a month | second                                                           |
| Bitwarden password manager `bw`       | needs the master password to unlock                                                                                             | no                       | Ferretry's set                                                                       | free                                      | no: not unattended                                               |
| macOS Keychain / Linux Secret Service | only with a logged-in session and an unlocked keyring (S)                                                                       | no                       | Ferretry's set                                                                       | free                                      | **only for Ferretry's own `vault.key`**, where a keyring answers |
| `pass` (GPG)                          | a preset passphrase in `gpg-agent`                                                                                              | no                       | Ferretry's set                                                                       | free                                      | not planned                                                      |

**Use, never read, still holds.** An agent still only names a secret. No route, command or API gains a getter: the port
has no "return a value" verb that a route can reach, and `maskValues()` is a capability only the Vault holds, enforced by
types the way the six `SecretVault` holders are today (`docs/secrets.md`). The password manager's own token (the 1Password
service account token, the `bws` token) is itself a secret in Ferretry's store: that is the bootstrap.

**Configuration** (`config/secrets.yaml`, shape G): which names live in which backend.

```yaml
backends:
  onepassword:
    kind: 1password
    token: ${secret:OP_SERVICE_ACCOUNT_TOKEN}
names:
  GITHUB_TOKEN: op://Dev/GitHub/token # a 1Password reference
  DEEPSEEK_KEY: ferretry # Ferretry's own store
```

A new backend or a moved name is a loosening of where secrets come from, so it is **held until the owner confirms it**
([config files](../config-files.md)).

### 7.5 Recommendation

1. **Now:** the fingerprint set (P-4). It removes the per-lease decrypt from every hot path and stops plaintext
   spreading into the Tail host.
2. **Then:** the Secret backend port with **1Password** (service account, `op run`) as the first backend (P-5);
   **Bitwarden `bws`** second (P-6).
3. **Optional:** keep Ferretry's `vault.key` in the macOS Keychain or Linux Secret Service where one answers, falling
   back to the file (P-7). This moves the key away from the ciphertext, the store's biggest weakness today.
4. **Not planned:** `bw` (not unattended) and `pass` (fragile headless).

---

## 8. Fan-out: nothing waits in line

The owner: "always fan out many request so its scalable and nothing is blocking". The rule is Never block's NB9; on
this page it shows as **separate processes with their own queues**: a slow Work host cannot delay a route, a slow
ferret-tail cannot delay another ferret-tail, a slow subscriber cannot delay the others.

```mermaid
flowchart TB
  R["One request"] --> A["read A"]
  R --> B["read B"]
  R --> C["read C"]
  A --> J["join with<br/>deadline"]
  B --> J
  C --> J
  J --> ANS["answer<br/>(stale parts marked)"]
```

---

## 9. Owner review: answered

Every comment from the owner's review (2026-12-05), and where it is handled. "New" means this revision adds it;
"already covered" means the earlier design had it, now stated plainly.

| #   | The owner said                                                                                                                                                                                                       | Answer, in one line                                                                                                                                                                   | Where                                                                               | Status                                               |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------- |
| 1   | "wait what? what about antigravity?"                                                                                                                                                                                 | Google moved personal plans to Antigravity CLI; `agy acp` is official and its terms allow ACP wrapping; Ferretry uses it.                                                             | [Ferret-tail](harness-link.md) §6                                                   | new                                                  |
| 2   | "-p seems to charge differently … lets try not to use -p can we?"                                                                                                                                                    | Yes. Same plan pool when signed in, but an API key silently wins in `-p` and the terms are grey; typed is the default.                                                                | [Ferret-tail](harness-link.md) §5.4                                                 | new                                                  |
| 3   | "file watcher" — "what does this mean?"                                                                                                                                                                              | Asking the OS "wake me when this file changes"; Ferretry uses it only to wake a reader early.                                                                                         | this page §1; [Ferret-tail](harness-link.md) §2.3; [Never block](never-block.md) §2 | new                                                  |
| 4   | "for historical reasons, just use typed with GLM too. keep them as options, tho"                                                                                                                                     | Every Claude-binary login, GLM included, is typed; protocol is a per-runtime option, held for the owner.                                                                              | [Ferret-tail](harness-link.md) §5.1–5.2                                             | new                                                  |
| 5   | "can you have 1 page per problem, with illustration? … MORE architectural diagram, and make sure they fit?"                                                                                                          | Every section is one problem with its own diagram; diagrams are top-down with short labels for a phone.                                                                               | all three documents                                                                 | new                                                  |
| 6   | "what interface does the link use? lets give them a name"                                                                                                                                                            | Every interface is named, with a diagram and an owner.                                                                                                                                | this page §4.4; [Ferret-tail](harness-link.md) §2.2                                 | new                                                  |
| 7   | "1 ferretry comes with a 'harness-tail', a problem UL, which shows how it communicates with the harness"                                                                                                             | One name, **ferret-tail** (= harness-tail), one per running ferret, in the Tail host.                                                                                                 | [Ferret-tail](harness-link.md) §1–2                                                 | new                                                  |
| 8   | "for claude and kimi, lets use the existing -- typing in tmux. for others, as long as they have a protocol, let them do what they want"                                                                              | Yes: a harness plugin provides a Translator and its Channels; defaults are data.                                                                                                      | [Ferret-tail](harness-link.md) §5                                                   | new                                                  |
| 9   | "for passwords and encryption -- why does it need to be fast? isn't it a different isolated thread? can we use 1password …?"                                                                                         | Masking runs on every redraw; build a fingerprint set once per change; password managers plug in behind one port.                                                                     | this page §7                                                                        | new                                                  |
| 10  | "what about caching? i want to know each component in terms of process etc"                                                                                                                                          | Every component: process, slice, reads, writes, caches with bounds, limits, interfaces.                                                                                               | this page §5, §6                                                                    | new                                                  |
| 11  | "also use cgroup to limit them! so they wont kill each other"                                                                                                                                                        | One slice per component class; tmux moves out of the daemon's cgroup; macOS stated honestly.                                                                                          | this page §3                                                                        | new (builds on [Ferret limits](../ferret-limits.md)) |
| 12  | the ferret-tail "should have: a unified memory version of the conversation, translator from each harness, protocol … versioned … including tool calls … AOF and file rotation"                                       | All of it: Unified Conversation, Translators, Channels, Tail log with rotation, Sync by Version.                                                                                      | [Ferret-tail](harness-link.md) §4, §9, §11                                          | new                                                  |
| 13  | "the daemon stuff should always have limit, or use search etc -- make sure its all fast, and have cache if needed. and always fan out … let me know if these makes sense, or are all of these accounted for already" | It makes sense. Limits and paging: **already covered** (NB2, NB7). Search: partly (FTS), now a rule. Caches: partly (NB8), now every cache is bounded (NB10). Fan-out: **new** (NB9). | [Never block](never-block.md) §1.1, §6.6–6.9                                        | partly covered; gaps closed                          |
| Q1  | stream mode by default                                                                                                                                                                                               | Superseded by his later comments 2, 4 and 8: typed default, options per runtime.                                                                                                      | [Ferret-tail](harness-link.md) §16.1                                                | decided                                              |
| Q2  | UDP live lane                                                                                                                                                                                                        | Not yet; measure first.                                                                                                                                                               | [Ferret-tail](harness-link.md) §16.1                                                | decided                                              |
| Q3  | four smaller harness choices                                                                                                                                                                                         | Skipped: kept open with recommendations.                                                                                                                                              | [Ferret-tail](harness-link.md) §16.2                                                | open                                                 |
| Q4  | order of leaving tmux                                                                                                                                                                                                | Skipped: recommendation now Codex, then Antigravity, then the other ACP agents.                                                                                                       | [Ferret-tail](harness-link.md) §16.2                                                | open                                                 |
| Q5  | speed budgets as automatic gates                                                                                                                                                                                     | Adopted as written.                                                                                                                                                                   | [Never block](never-block.md) §1.2, §11                                             | decided                                              |
| Q6  | CI re-runs and conflicts                                                                                                                                                                                             | Skipped; it belongs to the parallel-PRs page, not these designs.                                                                                                                      | —                                                                                   | open                                                 |
| Q7  | eight smaller never-block settings                                                                                                                                                                                   | Accepted: 20 % background, 48 h hot set, 256 KiB and pages of 50, gzip opt-in. The other four stay open.                                                                              | [Never block](never-block.md) §11                                                   | partly decided                                       |

---

## 10. PR plan for this page

Sizes are lines including tests (**G**). Kernel changes need the lead's yes ([spine](../rebuild/spine.md)).

| #    | PR                                                                                                                  | Home                                  | Size (G) | Proves                                                                                     | Security review |
| ---- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | -------- | ------------------------------------------------------------------------------------------ | --------------- |
| P-1  | `feat(kernel): hosted processes (fyd tails, fyd work), the Process bus and the Slice launcher` (= Ferret-tail PR 3) | `core/kernel` + Terminals calls it    | 1,500    | spawn in slice; hello; credits; restart backoff; peer check (S4)                           | **yes**         |
| P-2  | `feat(terminals): tmux server in its own slice`                                                                     | `plugins/terminals`                   | 250      | a daemon OOM kill leaves every pane alive (test on a scratch slice)                        | light           |
| P-2b | `feat(voice): one Voice host in the voice slice; engines move into it`                                              | `plugins/voice`                       | 500      | daemon RSS no longer includes a model; weight 200 read back                                | light           |
| P-3  | `feat(terminals,kernel): limits.yaml components block; daemon MemoryHigh/Max after P-2; IOWeight`                   | `plugins/terminals` + `core/kernel`   | 400      | read-back status per slice; loosening held                                                 | no              |
| P-4  | `perf(vault): fingerprint set once per change; use decrypts only named entries`                                     | `core/vault`, then `plugins/accounts` | 700      | parity with today's scrub on a corpus; no lease on the terminal redraw path                | **yes**         |
| P-5  | `feat(vault): Secret backend port; 1Password backend (service account, op run)`                                     | `core/vault`                          | 900      | `op run` child; version checks within the rate limit; names map; refusal when `op` missing | **yes**         |
| P-6  | `feat(vault): Bitwarden Secrets Manager backend (bws run)`                                                          | `core/vault`                          | 400      | as P-5                                                                                     | **yes**         |
| P-7  | `feat(vault): vault.key in the OS keychain where one answers`                                                       | `core/vault`                          | 300      | fallback to the file; headless refusal said plainly                                        | **yes**         |

Order: **P-2 → P-1 → P-3** (the daemon cap only after tmux has moved) · **P-4** any time (biggest hot-path win) ·
**P-2b** after P-1 · **P-5 → P-6 → P-7** after P-4.

---

## 11. Open decisions (each with a recommendation)

| #   | Decision                                                                   | Recommendation                                                                                                               |
| --- | -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| M1  | Two new host processes (Tail host, Work host) vs threads inside the daemon | **Processes.** Only a process can have its own memory cap (D); the cost is ~47 MB PSS each (M, a minimal Bun process).       |
| M2  | A hard memory cap on the daemon                                            | **Yes, 1.5 GiB, only after tmux has its own slice (P-2).** A daemon restart then loses nothing.                              |
| M3  | Default caps in §3.2                                                       | **As written**, then moved by the standing bench's numbers. All are in `limits.yaml`; tightening is free, loosening is held. |
| M4  | The fingerprint set instead of a cached decrypted set (Never block D10)    | **Fingerprint set.** Same speed, no plaintext kept between changes.                                                          |
| M5  | First password-manager backend                                             | **1Password** (service account + `op run`), then Bitwarden `bws`.                                                            |
| M6  | Where Ferretry's own `vault.key` lives                                     | **The OS keychain where one answers**, else the file (as today).                                                             |

---

## 12. Risks

| Risk                                                          | Mitigation                                                                                                 |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| More processes means more to start, watch and restart         | One binary, two roles; the Process bus is the only new channel; a host restart rebuilds from disk          |
| A slice cap set too low slows a host in normal use            | The status prints what the kernel holds and each host's peak; the standing bench sets the defaults         |
| `systemd-run --user` missing (containers, `su`)               | Today's rule: start unconfined with a loud status ([Ferret limits](../ferret-limits.md))                   |
| The fingerprint set misses a spelling today's scrub catches   | The parity corpus test runs on every change to either side                                                 |
| A password manager is down or rate-limited at spawn time      | The spawn is refused with the backend's reason; masking keeps the last set (fail closed if none was built) |
| The 1Password token in Ferretry's store is a key to many keys | Scope the service account to one vault; the token is a secret like any other (use, never read)             |
| macOS has no caps                                             | Watched every 30 s, restart at idle; declared, not hidden                                                  |

---

## 13. Sources

- Repo (D): `packages/plugins/terminals/daemon/lib/cgroups/` (`scope.ts`, `launch.ts`, `limits.ts`, `watch.ts`);
  `packages/plugins/terminals/daemon/adapters/cgroups/service-weights.ts`; `packages/cli/src/lib/daemon/unit-file.ts`; `packages/core/kernel/host/` (`fence-index.ts`,
  `jobs.ts`, `adapters/process.ts`, `adapters/loop-watchdog.ts`, `permissions.ts`); `packages/core/vault/` (`contract/store.ts`,
  `daemon/lib/secrets/vault.ts`, `redaction.ts`, `encoded-values.ts`, `daemon/adapters/secrets/webcrypto-secret-cipher.ts`);
  `packages/plugins/voice/manifest.ts`; `docs/ferret-limits.md`; `docs/secrets.md`; `docs/config-files.md`.
- cgroup v2 (threaded and domain controllers, `io.weight`): https://docs.kernel.org/admin-guide/cgroup-v2.html ·
  `systemd.resource-control(5)` · `systemd.slice(5)`
- 1Password: https://www.1password.dev/cli/reference/commands/run/ · https://www.1password.dev/cli/reference/commands/inject/ ·
  https://www.1password.dev/service-accounts/use-with-1password-cli/ · https://www.1password.dev/service-accounts/rate-limits/ ·
  https://www.1password.dev/connect/ · https://www.1password.dev/cli/app-integration/
- Bitwarden: https://bitwarden.com/help/secrets-manager-cli/ · https://bitwarden.com/help/secrets-manager-overview/ ·
  https://bitwarden.com/help/cli/ · https://bitwarden.com/pricing/business/
- OS keychains (S): https://developer.apple.com/forums/thread/656000 · the Arch wiki on GNOME Keyring and Secret Service
- pass: https://www.passwordstore.org/
