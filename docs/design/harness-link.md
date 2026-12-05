---
id: harness-link
title: Harness link — how a ferret's harness is watched and driven, fast and reliably (5.0)
---

# Harness link

**Status: design, nothing here is built.** 5.0 only (`rebuild/5.0-after`). Owner ask 2026-12-05:
"how to reliably have a ferretry process WATCH a harness and make it fast and reliable?"
Companion document: [Never block](never-block.md) (how the daemon itself never stalls; landing in its own PR).

**Verified against `origin/rebuild/5.0-after` at `396f77674f` (2026-12-05).** Every `file:line` below was
re-read at that commit. Number labels: **M** measured · **D** documented (vendor doc, spec, or this repo) ·
**C** computed · **S** secondary source (issue tracker, forum, third-party page) · **G** guess.

---

## 0. The answer on one screen

1. **One Link manager per ferret, inside the daemon's session worker.** It owns every way Ferretry talks to
   that ferret's harness, keeps the ferret's state as small numbered changes, and reports per-channel health.
   No extra OS process per ferret.
2. **Protocol first. The tmux pane is always open. Typing is the last resort.**
   - **Codex** — its own app-server. The real Codex screen in the pane joins the SAME live thread (**M**).
   - **Claude Code** (every Claude-binary login: Claude, GLM, MiniMax, DeepSeek) — `claude -p` stream-json.
     Claude cannot share one live session between its screen and a protocol client (**D**), so "open in
     terminal" is a **hand-off**, not a share.
   - **ACP agents** (dsh today; Copilot, Kiro, OpenCode, Gemini API key later) — ACP, as now.
   - **Kimi** — typed only (its terms: "interactive use only", **D**). **Gemini personal sign-in** — gone (**D**).
3. **Watch by push, never by scraping, when a protocol exists.** Protocol events drive turn state. The pane
   look drops from every 2 s to a 30 s health check. The transcript stays the proof of arrival.
4. **Every send is exactly-once across channels.** One durable **Attempt** per try. A send moves to the next
   channel only when the first is _proven_ not to have taken it. Any doubt shows as "unconfirmed", never a resend.
5. **Protocol children survive a daemon restart** on **pane-held pipes**: they live in the ferret's tmux session,
   reading a FIFO and appending to a file. Fixes today's R1 (an ACP agent dies with the daemon) at 0 MB.
6. **Phone sync is mosh-style state sync on today's carriers.** One **Sync stream** per phone sends only what
   changed since the phone's acknowledged **Version**, skips stale in-between states on a slow link, and resumes
   by Version after any drop. Real UDP (a WebRTC unreliable "live lane") comes later, only if the rig shows it helps.

**Ship first** (§13): the rig's BEFORE rows → the Sync stream with transcript records → the Codex app-server
client. **Owner decisions** are in §15, each with a recommendation.

---

## 1. What exists today (5.0)

| Piece                  | Today                                                                                                                                                           | Evidence                                                                                                                                                  |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Runner contract        | `Runner` with `start`, `stop`, `signal`, `deliver`, `queue?`, `stopTurn?`, `look?`, `observe?`, `heldAt?`, `answerRequest?`                                     | `packages/core/ferrets/contract/kinds/runner.ts:230-454` (D)                                                                                              |
| Who runs on ACP        | **dsh only** (`runner: 'acp'`). Claude Code, Codex, Copilot, Kiro, OpenCode, Antigravity run as TUIs in tmux                                                    | `packages/plugins/dsh/daemon/harness.ts:103` (D)                                                                                                          |
| Claude sends           | Agent and daemon messages go over the MCP channel (`notifications/claude/channel`); "A claim is never proof of arrival. Only Claude's own transcript is."       | `docs/claude-channel.md:11`, `:45` (D)                                                                                                                    |
| Codex sends            | `codex queue --thread <id> --message=<text>` hands a message to the running TUI; Codex's "Queued message … for thread" line is the proof; otherwise it is typed | `packages/plugins/codex/daemon/harness/parts/inject.ts:18-59` (D)                                                                                         |
| Turn watch             | Pane look every **2 s** while working, backing off to **10 s** when quiet; transcript polled every **1 s** (a ruled design, 2026-11-16)                         | `…/ferrets/daemon/lib/session/peers/turn.ts:360`; `…/observer/turn-watch.ts:15,22-23`; `…/daemon/adapters/session/live/polled-transcript-events.ts:8` (D) |
| Send safety            | Durable queue, send ledger by id, transcript proof; "The fallback moves the SAME ledger row" in one settle; "unconfirmed" is never retyped                      | `docs/claude-channel.md:76`, `docs/message-delivery.md` (D)                                                                                               |
| ACP across a restart   | The agent is the daemon's child, so a restart kills it; the next boot says `RESTART_CUT_OFF` (**R1**)                                                           | `packages/plugins/acp/contract/index.ts:266-269`, `packages/plugins/acp/daemon/runner.ts` (D)                                                             |
| Phone wire             | 28-byte header; a sequence gap ends the session; 32-frame credit window; WebRTC "Every channel is reliable and ordered"                                         | `docs/relay-protocol.md:136`, `:165-166`, `:608`, `:3659` (D)                                                                                             |
| Carriers               | `direct`, `webrtc`, `tunnel`, `relay`; default `relay`                                                                                                          | `packages/plugins/connections/app/lib/carrier-preference.ts:16-18` (D)                                                                                    |
| Live feed to the phone | `/v1/events` frames: `event`, `idle`, and a `live` readout; screens then re-read                                                                                | `packages/core/ferrets/contract/view/event-stream.ts:60-71` (D)                                                                                           |
| Bad link, measured     | Profile A: agenda opens, **41 s median**. Profile B: **still does not open**, 0 KB daemon→phone in 709 s                                                        | `packages/app/tests/realworld/bad-network/RESULTS.md:8`, `:12` (M)                                                                                        |

**What is missing:** a structured channel for most harnesses; protocol children that outlive the daemon; one
owner of a ferret's link state and health; and a phone feed that sends _changes_ instead of "something changed,
re-read everything". Instant-stream work in flight that this design builds on:
[#2777](https://github.com/kirinnee/ferretry/pull/2777) (bubble on tap) and
[#2778](https://github.com/kirinnee/ferretry/pull/2778) (forward transcript read).

---

## 2. Ubiquitous language

Each word has one meaning in this design. Code types are named in `code`.

| Term                | Meaning                                                                                                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Harness**         | The agent program a ferret runs: Claude Code, Codex, dsh, Copilot, Kiro, OpenCode, Kimi, Antigravity. Ferretry never patches it and installs no harness hooks.                        |
| **Channel**         | One way to talk to a harness. Closed set: `protocol` (Codex app-server, Claude stream-json, ACP), `mcp-channel` (Claude TUI mode), `codex-queue`, `typed` (send-keys into the pane).  |
| **Dialect**         | A harness's own protocol shape (`HarnessDialect`): how to encode a send and decode events. One per harness plugin.                                                                    |
| **Link**            | The aggregate that owns one ferret's channels, state and health (`HarnessLink`). One per running ferret.                                                                              |
| **Link manager**    | The service that runs a Link: picks the channel, reduces events into LinkState, judges health. Lives in the session worker.                                                           |
| **LinkState**       | The ferret's live state as a set of versioned objects (`turn`, `partial`, `tools`, `approvals`, `usage`, `records`, `sends`, `channels`). What the phone mirrors.                     |
| **Version**         | `(epoch, n)`: `epoch` is the daemon's boot id, `n` counts changes to one LinkState object. A log object (records) uses the transcript's own `(file token, byte offset)` instead.      |
| **Diff**            | The ops that take an object from one Version to a later one: `set`, `delete`, `upsert-by-id`, `append`. Idempotent: applying it twice is the same as once.                            |
| **Turn**            | One prompt-to-result cycle of the harness. States: `idle`, `working`, `waiting_approval`, `compacting`, `stopped`, `exited`.                                                          |
| **Record**          | One whole entry of the harness's own transcript (message, tool call, result) — `TranscriptRecord`. Not the DDD "Record" structure; where this document means that, it names the type. |
| **Partial**         | The assistant text being written right now, before its Record exists. Replaced by the Record with the same id when it lands.                                                          |
| **Send**            | One message a person, daemon or agent asked to deliver to a ferret. Its id is the request id the device chose. Owned by Mailbox.                                                      |
| **Attempt**         | One try of a Send on one Channel (`AttemptRecord`). A Send has at most one open Attempt.                                                                                              |
| **Proof**           | The harness's own transcript showing the Send. The only thing that makes a Send `proven`.                                                                                             |
| **Pane**            | The ferret's tmux pane. Always open: a person can watch and type. Survives a daemon restart.                                                                                          |
| **Pane-held pipes** | A protocol child started inside the ferret's tmux session, reading a FIFO it opened read-write and appending to an out file, so it outlives the daemon.                               |
| **Out journal**     | That append-only out file (`out.jsonl`). The daemon reads it by byte offset, like a transcript.                                                                                       |
| **Hand-off**        | Moving a Claude or ACP ferret between its protocol child and its own TUI, one writer at a time, through the harness's resume.                                                         |
| **Live view**       | A slim viewer in the pane that draws LinkState for a ferret driven by protocol (Claude, ACP), started only while someone is attached.                                                 |
| **Link policy**     | Per login: `protocol` or `typed-only`, plus the channel order.                                                                                                                        |
| **Channel health**  | Per Channel: `up`, `degraded`, `down`, `off`, with since, last event, last proof, error code.                                                                                         |
| **Sync stream**     | One end-to-end session per (device, daemon) that carries subscribed LinkState objects as Diffs and resumes by Version.                                                                |
| **Frame clock**     | The Sync stream's pacing: at most one outgoing frame per `clamp(SRTT/2, 20 ms, 250 ms)` (mosh's constants).                                                                           |
| **Live lane**       | A later, optional WebRTC unreliable data channel for small live objects only.                                                                                                         |

---

## 3. Bounded contexts and owners

One fact, one owner ([One fact, one owner](one-fact-one-owner.md), [Fact ownership](../standards/fact-ownership/index.md)).
Every context is one plugin folder, so one feature is one folder.

```mermaid
flowchart LR
  subgraph Ferrets["core/ferrets — Link"]
    LM[Link manager] --> LS[(LinkState)]
  end
  subgraph Mailbox["core/mailbox — Send"]
    SL[(Send + Attempts)]
  end
  subgraph Kernel["core/kernel — Sync stream"]
    SS[Sync stream]
  end
  subgraph Harness["harness plugins — Dialect"]
    CX[codex] & CC[claude-code] & ACP[acp]
  end
  T["plugins/terminals — Pane, pane-held pipes"]
  CV["plugins/conversation — Records"]
  APP["packages/app — phone store"]

  Mailbox -- "deliver(send) via best Channel" --> LM
  LM -- "Attempt results" --> Mailbox
  LM -- "encode / decode" --> Harness
  Harness -- "start child on" --> T
  LM -- "look, keys (fallback)" --> T
  CV -- "Records by offset" --> LM
  LS -- "Diffs" --> SS --> APP
```

| Fact                                          | Owner (only writer)                      | Everyone else                                  |
| --------------------------------------------- | ---------------------------------------- | ---------------------------------------------- |
| Was this Send taken, by which Channel         | `core/mailbox` (Attempt ledger)          | Link manager reports results; never decides    |
| The ferret's Turn, Partial, tools, approvals  | `core/ferrets` (Link manager, LinkState) | Read through LinkState or the Sync stream      |
| Channel health                                | `core/ferrets` (Link manager)            | `fy link status`, the app, the Warden read it  |
| How a harness encodes a send / decodes events | Each harness plugin's Dialect            | Link manager calls it; no harness `if` in core |
| The pane, its tmux session, pane-held pipes   | `plugins/terminals`                      | Harness plugins ask the Runner for pipes       |
| Transcript Records and their byte offsets     | `plugins/conversation`                   | Link manager subscribes; the app reads Diffs   |
| Masking of anything that leaves the machine   | `core/vault` redaction                   | Applied by the Link manager before a Diff      |
| Sync stream wire shape (sub, ack, patch, …)   | `core/kernel` + `docs/relay-protocol.md` | Plugins publish objects; never touch the wire  |
| Which Channel a login may use                 | Link policy on the login preset          | Link manager obeys; a refused Channel is `off` |

Two rules follow. **A harness plugin never decides delivery** (it encodes and reports). **Core never names a
harness** (it calls the Dialect it was given); `scripts/validate/no-closed-harness.sh` already fails product code that treats the harnesses as a closed set.

---

## 4. Aggregates and their invariants

The DDD standard's structures apply: a record structure (no id), a Principal (id + records), a Model (view).

### 4.1 Link (root: `HarnessLink`, one per running ferret)

```text
LinkPrincipal:
  ferret: FerretId
  record:   LinkRecord           // which harness, Dialect, Link policy, channel order
  live:     LinkStateRecord      // the versioned objects, §5
  health:   ChannelHealthRecord[]
```

Invariants:

- **L1 — one writer.** Only the Link manager changes LinkState. Every change bumps that object's Version by 1.
- **L2 — state is rebuildable.** LinkState is never the source of truth. After a restart it is rebuilt from the
  Out journal, the transcript and the Attempt ledger. Nothing is lost by losing memory.
- **L3 — one live writer per harness session.** For Claude and ACP, the protocol child and the harness TUI never
  run on one session at once. A Hand-off proves the old process exited before the new one starts (one lock per ferret).
- **L4 — the pane always exists** while the ferret runs, whatever channel drives it.
- **L5 — Partial is masked and held back.** Accumulated text is masked; the last `L − 1` characters are held
  until the next delta (`L` = the longest value the redaction knows), so no prefix of a secret ever leaves.

### 4.2 Send (root: `Send`, owned by Mailbox)

```text
AttemptRecord: { n, channel, key?, phase, at }
SendPrincipal: { id, record: SendRecord, attempts: AttemptRecord[] }
```

`key` is the id the harness carries for us: Codex `turn/start` turn id (D), Claude stream-json user message
`uuid` (G, spike S3), ACP JSON-RPC request id (D).

```mermaid
stateDiagram-v2
  [*] --> prepared: written to disk first
  prepared --> handed: bytes left
  handed --> acked: harness said it took it
  handed --> refused: provably nothing left
  handed --> unknown: silence / drop / crash
  acked --> proven: transcript shows it
  acked --> unconfirmed: no proof in window
  unknown --> acked: evidence found
  unknown --> refused: proven absent
  unknown --> unconfirmed: still unclear
  refused --> [*]: next Channel, same Send
```

Invariants (S-2 to S-5 are today's rules, now said for every channel):

| #   | Invariant                                                                                                                                                                                                                                                                                                |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S-1 | **At most one open Attempt per Send.** A new Attempt starts only by settling the old one, in one write.                                                                                                                                                                                                  |
| S-2 | **Write-ahead.** `prepared` is on disk before any byte leaves.                                                                                                                                                                                                                                           |
| S-3 | **One result per Attempt:** `refused` (socket closed before the write, or harness said "not accepted"), `acked` (Codex `turn/start`/`turn/steer` result; Claude replay of our `uuid`; ACP update for our request id), or `unknown`.                                                                      |
| S-4 | **`refused` → next Channel**, same Send.                                                                                                                                                                                                                                                                 |
| S-5 | **`acked` → never sent again, anywhere.** No Proof in the window → `unconfirmed`; the person decides.                                                                                                                                                                                                    |
| S-6 | **`unknown` → look for evidence, never guess.** Codex `thread/turns/list`; the Out journal echo (Claude, ACP); the transcript. Found → `acked`. **Proven absent** (reader covers the time since `prepared`, and the child is gone or provably idle with an empty queue) → `refused`. Else `unconfirmed`. |
| S-7 | Typing is the last Channel and keeps every check it has today (empty composer, no dialog, not compacting, Proof by reading).                                                                                                                                                                             |
| S-8 | Channel order comes from Link policy and Channel health: Codex `protocol → codex-queue → typed`; Claude stream mode `protocol → (hand-off) typed`; Claude TUI mode `mcp-channel → typed`; ACP `protocol`; Kimi `typed`.                                                                                  |

**Why exactly-once holds:** a Send reaches a second Channel only through S-4 or S-6's "proven absent", and both
mean the first Channel provably did not take it. Every other doubt stops at `unconfirmed`.

### 4.3 Sync subscription (root: one per Sync stream session)

- **Y1 — versioned Diffs.** A Diff names its base Version and target Version. The phone applies it only on a
  matching base; otherwise it asks for a snapshot. Applying the same Diff twice is a no-op.
- **Y2 — resume by Version.** The phone stores each object's last Version (or byte offset). Any reopen sends
  them; the daemon replies with only what changed. A Version from another epoch, or older than the kept window
  (512 changes or 5 min, G), gets a snapshot. Logs resume exactly by `(file token, offset)`, across restarts.
- **Y3 — authorization per object.** Each object maps to the route guard it replaces; checked at `sub`, on lease
  renewal and on a grant change. Lost grant → `gone`.
- **Y4 — latest wins.** Under backpressure, only the newest state of a register is sent; in-between states are skipped.

---

## 5. Domain events

The DDD standard rejects event sourcing; so does this design (L2: state is rebuilt from files, not from events).
These are **facts the Link manager publishes** — into the ferret's journal and as Diffs to subscribers.

| Event                        | Raised when                                                                       | Changes                       | Seen by                      |
| ---------------------------- | --------------------------------------------------------------------------------- | ----------------------------- | ---------------------------- |
| `TurnStarted` / `TurnEnded`  | Protocol `turn/started`, `system/init`, `result`; pane look as fallback           | `turn`                        | Phone, Warden, mailbox queue |
| `PartialGrew`                | A text delta (masked, held back)                                                  | `partial`                     | Phone (frame clock)          |
| `RecordLanded`               | The transcript reader passes a whole Record                                       | `records`; replaces `partial` | Phone, Proof of Sends        |
| `ToolCallChanged`            | Tool call started / updated / ended                                               | `tools`                       | Phone                        |
| `ApprovalRequested/Resolved` | Harness asks; anyone answers (first answer wins)                                  | `approvals`                   | Phone, terminal, agenda      |
| `UsageReported`              | Claude `rate_limit_event`; Codex `account/rateLimits/updated`; ACP `usage_update` | `usage`                       | Usage plugin                 |
| `AttemptSettled`             | Mailbox settles an Attempt                                                        | `sends`                       | Phone (receipts)             |
| `ChannelHealthChanged`       | `up` ↔ `degraded` ↔ `down`, with the reason code                                  | `channels`; journalled        | `fy link status`, Warden     |
| `HandedOff`                  | Protocol ↔ TUI Hand-off completed                                                 | `channels`, `turn`            | Phone, journal               |
| `ChildReattached`            | Daemon boot found a live protocol child                                           | none (state rebuilt)          | journal                      |

---

## 6. Channels per harness (with evidence)

Live tests 2026-12-04 PST on the owner's own logins: **11 of 11 protocol cells passed first try** (M); billing
did not change with the mode (M where a meter was readable, D elsewhere).

| Harness / login                                                                                                         | Primary Channel                                                                                                                                                 | Pane shows                                              | Shared live session with the pane?                                                                                                                                                                                                        | Fallback                                          |
| ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| **Codex** (ChatGPT sign-in)                                                                                             | `codex app-server --listen unix://<0700 dir>/as.sock`; daemon is a client: `thread/resume`, `turn/start`, `turn/steer`, approvals, `account/rateLimits/updated` | The real TUI: `codex --remote unix://… resume <thread>` | **Yes (M).** A protocol turn showed in the TUI; a prompt typed in the TUI streamed to the client (`turn/started` → `item/completed` → `turn/completed`). One app-server only: two Codex processes on one rollout fight over a writer lock | `codex-queue` (with `--remote`), then `typed`     |
| **Claude Code** (claude-\*, GLM, MiniMax, DeepSeek)                                                                     | `claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages --replay-user-messages`, long-lived, on pane-held pipes  | Live view                                               | **No (D):** "If you resume the same session in two terminals … messages from one of them can be missing." Hand-off only                                                                                                                   | Hand-off → `mcp-channel` → `typed`                |
| **ACP** (dsh today; Copilot `--acp --stdio`, Kiro `kiro-cli acp`, OpenCode `opencode acp`, Gemini `--acp` with API key) | ACP v1 over stdio, on pane-held pipes                                                                                                                           | Live view                                               | **No (G):** one client per stdio process (D)                                                                                                                                                                                              | Hand-off to the agent's TUI where it has a resume |
| **Kimi**                                                                                                                | none                                                                                                                                                            | Real TUI                                                | n/a — "Kimi Code subscriptions are for interactive use only." (D)                                                                                                                                                                         | `typed` is the only Channel                       |
| **Gemini personal / Antigravity**                                                                                       | none                                                                                                                                                            | Real TUI                                                | n/a — "On June 18, 2026, Gemini CLI will stop serving requests for Google AI Pro and Ultra, as well as those using it free of charge." (D)                                                                                                | `typed`                                           |

Measured timings (M, one tiny prompt each): Claude `-p` 1.8 s wall, first token 1.1 s; two turns in one session
1.2 s / 0.9 s. GLM 2.6–3.8 s; MiniMax M4 3.0 s; DeepSeek 1.9 s. Codex app-server turn 3.0 s; `codex exec --json` 4.0 s.
Versions measured: `claude 2.1.327`, `codex-cli 0.170.0`.

**Link policy (per login).** `typed-only`: Kimi (terms); any login whose headless terms are unread (Antigravity).
`protocol`: Claude-binary logins (the unmodified binary on the user's own login is allowed, D), Codex (own local
use allowed; "never permitted for commercial or hosted services", D), Copilot (AI credits, D), Gemini API key (D).
**Mandatory env scrub:** no `ANTHROPIC_API_KEY` in a subscription child — in `-p` mode "the key is always used when
present" (D), which would silently move billing to the API.

---

## 7. The watching model

**Rule: listen, do not look.** When a ferret has a protocol Channel, the Link manager learns everything from
events the harness pushes. Looking at the screen is a health check, not a data source.

```mermaid
flowchart TB
  P["Protocol events (push)<br/>turn, deltas, tools, approvals, usage"] -->|primary| R[Link manager reducer]
  J["Out journal by offset<br/>(same bytes, durable)"] -->|after restart| R
  T["Transcript by offset<br/>1 s poll, ruled design"] -->|Records + Proof| R
  C["tmux control mode %output<br/>(pane changed)"] -->|"wake a look"| L
  L["Pane look (capture-pane)<br/>30 s health / typed-only ferrets"] -->|fallback| R
  R --> S[(LinkState + Versions)]
```

| Source                      | Role                                                     | Rate                                                                                                                         |
| --------------------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Protocol events             | **Primary** for Turn, Partial, tools, approvals, usage   | Push; zero polling                                                                                                           |
| Out journal                 | The same events, durable; replayed on reattach           | Read on demand by offset                                                                                                     |
| Transcript                  | Records and Proof (ground truth on every harness)        | 1 s, as today (`TRANSCRIPT_POLL_MS`, a ruled design: keep it)                                                                |
| tmux control mode `%output` | "The pane changed" — wakes a look only when needed       | Push; the control-mode client already exists (`packages/plugins/terminals/daemon/adapters/tmux/control-tmux-process.ts:233`) |
| Pane look                   | Health check on protocol ferrets; primary for typed-only | 30 s with protocol up (G); today's 2 s → 10 s for typed-only                                                                 |

Effect: about **28 fewer `capture-pane` process spawns per minute per working protocol ferret** (C: 30/min → 2/min).

**Health is judged, not assumed.** Each Channel keeps `state`, `since`, `lastEventAt`, `lastProofAt`, restarts,
the last error code (never text), and the last 50 sends (success, fallbacks, unconfirmed, p50/p95 send→Proof).
A protocol Channel goes `degraded` when it is silent during a working Turn while the pane changes, and `down` on
socket close, child exit or a schema mismatch (Codex is version-pinned; a mismatch falls back to typing).

`fy link status <ferret>` and `GET /v1/ferrets/:id/link` show the same object (the ferret's own read guard):

```text
byran · Claude Code · stream mode                                     overall: ok
  protocol    up      claude -p stream-json · 2 h 13 m · last event 0.4 s ago
  pane        up      live view (fy attach byran opens the terminal)
  transcript  up      proved · last record 0.9 s ago
  turn        working 34 s · tool Bash running 12 s
  sends       s_81 acked over protocol · s_82 waiting (busy)
  last 24 h   0 typed fallbacks · 1 child restart (resume 2.1 s)
```

**Never block.** All Channel IO is async on the session worker; a slow or dead harness can degrade its own Link,
never the daemon. That rule is [Never block](never-block.md)'s; this design only obeys it.

---

## 8. Restart survival: pane-held pipes

**Problem.** A protocol child whose pipes are held by the daemon dies (or reads EOF) when the daemon restarts.
Panes survive; protocol children do not (R1).

**Design.** Terminals starts the protocol child in a window of the ferret's own tmux session:

```sh
sh -c 'exec 3<>"$DIR/in"; exec <harness argv> <&3 >>"$DIR/out.jsonl" 2>>"$DIR/err.log"'
```

- `$DIR` is a per-ferret `0700` folder in Terminals' state. `in` is a FIFO the child opens **read-write**, so it
  holds a writer itself and never sees EOF when the daemon goes (Linux known; macOS is spike S1).
- `out.jsonl` is the **Out journal**: append-only, read by byte offset. Nothing is lost while the daemon is down.
- The daemon writes one JSON line per `write()`, at most 60 KiB; larger text goes through today's turn-file path.
- **Codex needs none of this:** its app-server is the long-lived process in the window, on a unix socket; the daemon
  reconnects and calls `thread/resume`.
- **Size cap:** past ~64 MB (G), at an idle moment, the manager restarts the child with resume into a new file.
- **Why not a keeper process per ferret?** Measured: a minimal compiled Bun keeper costs **71 MB RSS, 46–47 MB PSS**
  each (M, 3 instances). Ten ferrets ≈ 470 MB (C). Pane-held pipes cost 0 MB. The keeper is the fallback if S1 fails.

```mermaid
sequenceDiagram
  participant D as Daemon (Link manager)
  participant T as tmux (ferret session)
  participant H as Harness child
  D->>T: start child on pane-held pipes
  D->>H: send (Attempt prepared → handed)
  Note over D: daemon restarts
  H->>T: keeps working, appends out.jsonl + transcript
  D->>T: boot: reopen in FIFO / Codex socket
  D->>D: read out.jsonl from saved offset, rebuild LinkState
  D->>D: open Attempts → unknown → settle by S-6 (echo found → acked)
  D->>D: re-raise approvals found in the journal; new epoch → phone snapshots registers
```

Only when the child itself died (tmux died, reboot) does the old path run: resume, and `RESTART_CUT_OFF` only when
the journal shows a Turn that started and never ended. ACP's boot-time reap is **deleted** once pane-held pipes are
the only path (no deadweight).

---

## 9. Hand-off ("open in terminal")

- **Codex:** no Hand-off needed — the TUI and the client share the thread (M). Approvals go to every client; the
  first answer wins and `serverRequest/resolved` tells the other (D), so the owner can answer on phone or terminal.
  The unix/WS transport is "experimental and unsupported" (D): pin the generated schema per Codex version.
- **Claude:** (1) wait for the Turn to end or ask to interrupt; (2) stop the stream child and prove it exited;
  (3) `claude --resume <id>` in the pane; sends now go `mcp-channel → typed`. "Back to stream" reverses it.
  Cost ≈ 2–4 s per switch (G, spike S3). Claude's `--bg` background sessions are not a seam: a running one refuses
  `claude -p --resume` (D).
- **ACP:** Hand-off to the agent's own TUI where it has a resume flag (per agent, G); else the live view only.

---

## 10. Phone sync: mosh-style state sync

### 10.1 What mosh actually buys (D, Winstein & Balakrishnan, USENIX ATC 2012, and mosh's source)

- **Latest state, not a byte stream.** Each datagram is "an idempotent … 'diff' between a numbered source and
  target state"; "it is not required to send every octet it receives."
- **Pacing** `SEND_INTERVAL_MIN = 20 ms`, `SEND_INTERVAL_MAX = 250 ms`, `ACK_DELAY = 100 ms`; retransmit floor
  **50 ms instead of 1 s**.
- **Measured in the paper:** at 29 % loss each way, with no prediction, SSH mean **16.8 s** vs mosh **0.329 s**.

The wins come from latest-state Diffs, pacing and fast repair — **ideas that port to any carrier** (G), not from
UDP alone.

### 10.2 Carrier verdicts (iOS Safari decides: the owner is on a phone)

| Carrier                                                             | iOS Safari                                        | Our server side                                                                | Verdict                                                                       |
| ------------------------------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| WebSocket over TCP (today: direct, relay, tunnel)                   | yes                                               | Bun, today                                                                     | **Keep.** Carries the Sync stream                                             |
| WebRTC data channel, reliable (today, §16)                          | yes (D)                                           | `node-datachannel`, embedded (D)                                               | **Keep.** Carries the Sync stream when it wins the walk                       |
| WebRTC data channel, unreliable (`ordered:false, maxRetransmits:0`) | yes; Safari 26.4 fixed checks on these fields (D) | `node-datachannel`: spike S5                                                   | **Live lane, later, gated by rig row H14**                                    |
| WebTransport (QUIC streams + datagrams)                             | since Safari 26.4, 2026-03-24 (D)                 | Bun: no WebTransport, HTTP/3 "highly experimental" (D, Bun 1.3.14)             | **Not now.** No Bun server; Cloudflare cannot terminate it for us (D absence) |
| WebSocket over HTTP/3 (RFC 9220)                                    | no browser ships it (S)                           | Bun `server.upgrade()` refuses over h3 (D)                                     | No                                                                            |
| QUIC through the Cloudflare relay                                   | browser→edge HTTP/3 yes                           | edge→origin is TCP: "HTTP/3 connection to the origin is not yet supported" (D) | No gain                                                                       |

Two facts matter more than the carrier: **iOS suspends a backgrounded PWA** in ~10–32 s, killing every carrier,
UDP included (S, WebKit bug 308073), so **fast resume by Version** wins; and **peer-to-peer often fails on mobile
networks** without TURN ("anything between 0 and 50 percent", S). Ferretry has no TURN (D, §16); Cloudflare TURN is
$0.05/GB after 1,000 GB free (D).

### 10.3 Why today fails on profile B (C)

- TCP ceiling (Mathis, MSS/RTT × 1.22/√p): A ≈ **103 kbit/s** of 256; B ≈ **22.5 kbit/s** of 64.
- A 100 KB re-read is ~69 segments; P(no stall at 10 % loss) = 0.9^69 ≈ **0.07 %**. Today every new chat line
  triggers such a read.
- Opening a session costs 4–5 round trips: B ≈ 8–10 s, against the 10 s pre-credential bound (D), and cold open
  starts ≥ 3 sessions. That matches "B never opens" (M).
- Streaming reply text at one frame per 250 ms ≈ ~200 B/frame ≈ **6.4 kbit/s**: 10 % of B (C from G token rate).

**Conclusion:** on B the first problems are session count, handshakes and big re-reads. Fixing those is
carrier-independent. Datagrams only shave the loss tail, only peer-to-peer, only in the foreground.

### 10.4 The Sync stream (all carriers, first)

One §14 stream session per (device, daemon), `/v1/sync` — "one job" under §14's rule. Bulk reads (history pages,
attachments) stay on request sessions. Messages ride today's sealed `data` records:

| Direction      | `t`      | Meaning                                                                     |
| -------------- | -------- | --------------------------------------------------------------------------- |
| phone → daemon | `sub`    | Subscribe; per object what the phone has: `{epoch, v}` or `{file, offset}`  |
| phone → daemon | `unsub`  | Stop following                                                              |
| phone → daemon | `ack`    | Applied up to Version v; ≤ 100 ms after a change, piggybacked when possible |
| daemon → phone | `snap`   | Whole object at a Version (first time, new epoch, base too old)             |
| daemon → phone | `patch`  | Register Diff from the acked Version to now                                 |
| daemon → phone | `append` | Whole Records from `offset` to `end`                                        |
| daemon → phone | `text`   | Partial suffix `{id, rec, from, to, text}`                                  |
| daemon → phone | `gap`    | Log bytes skipped on purpose (too big for the link); readable by page       |
| daemon → phone | `gone`   | Object no longer readable (grant changed, ferret deleted)                   |
| daemon → phone | `idle`   | Quiet, not dead, every 30 s                                                 |

```mermaid
sequenceDiagram
  participant P as Phone (store + IndexedDB)
  participant D as Daemon (Sync stream)
  P->>D: sub {turn: (e7, 41), records: (f3, 88120)}
  D-->>P: patch turn 41→44 · append records 88120→91002
  Note over P,D: link drops / iPhone suspends
  P->>D: reopen, sub {turn: (e7, 44), records: (f3, 91002)}
  D-->>P: patch turn 44→47 · text partial · (nothing re-read)
```

**Sending rules (mosh ideas):** frame clock `clamp(SRTT/2, 20 ms, 250 ms)` from the session's own ping/pong; Diff
from the _acked_ Version, so a backlog collapses into one Diff; when `bufferedBytes` > 16 KiB (G) send only the newest
Partial and registers, and logs wait or become a `gap`; priority inside a frame: Send receipts and approvals →
Turn → Partial → Records → agenda. **No compression** (masked transcript text; §14's BREACH rule, D).

**Later — live lane (optional, gated).** When the Sync stream runs on WebRTC, a second channel
`{ordered: false, maxRetransmits: 0}` carries only small objects (`turn`, `partial`, `usage`, approvals summary). Every
datagram is self-contained ("object X from acked a to b"), ≤ 1,100 B. A loss is repaired by the next frame. Needs a new
frame kind (`0x05 datagram`), its own key labels and nonce prefix, a 64-entry replay window, and silent drop on a bad
tag — because today "Every channel is reliable and ordered" (`docs/relay-protocol.md:3659`). Relay §7/§16 change +
security review.

### 10.5 The phone side

- **One store** mirrors subscribed objects. Screens read the store; the 3 s chat poll and "re-read the tail on every
  change" are **deleted** for screens on the Sync stream (an old tab hits the existing version-skew reload; no dual path).
- **Local echo:** the device outbox row is the bubble on tap ([#2777](https://github.com/kirinnee/ferretry/pull/2777));
  the same pattern covers approvals, stop and agenda answers, each keyed by request id until the synced object shows it.
- **Streaming text:** `partial` grows as the last bubble; the Record with the same id replaces it in place.
- **Resume:** on `visibilitychange`, `online` or a network change, reopen and `sub` with saved Versions. "As of 3:42 PM"
  (PST) only if older than ~10 s (G). Web Push stays the only wake-up for a suspended iPhone.

---

## 11. Security

- The Sync stream is an ordinary §14 session: same handshake, pinned fingerprint, device proof, lease, AES-256-GCM
  records, sequence rules. A relay still sees only sizes and timing (`docs/relay-protocol.md` §10).
- **Per-object authorization** (Y3) maps each object to the guard of the route it replaces (transcript = the
  log-page route's guard). Security review required.
- **Partial masking** (L5): mask accumulated text through the Vault redaction, hold back `L − 1` characters. The ACP
  runner already scrubs agent output (`packages/plugins/acp/daemon/lib/scrub.ts`).
- **Pairing is untouched:** it never crosses WebRTC or the Sync stream ([Pairing](../pairing.md)).
- **Pane-held pipes:** `0700` folder, owner-only FIFO and journal; the journal holds what the transcript already
  holds, deleted on the existing sweep when the child ends.
- **Codex socket:** its parent must be `0700` or the app-server refuses to start (M). Terms: own local use only.
- **No secrets** pass through any of this: the env scrub (§6) and the existing secret store are unchanged.

---

## 12. Proof plan on the bad-network rig

**Rig additions** (`packages/app/tests/realworld/bad-network/`, `scripts/test/shaper/`): test-only fake harnesses
(`fake-claude` stream-json, a fake Codex app-server on a unix socket, a fake ACP agent; no model calls); a userspace
UDP shaper for the live lane; a 30 s page freeze to mimic iOS suspend. Real CLIs get one manual smoke with one tiny
prompt on a personal login.

Rows: 5 runs each, median and worst, on **clean / A (800 ms, 256 kbit/s, 3 %) / B (2 s, 64 kbit/s, 10 %)**. BEFORE
runs on the base first. Every cell ends as (M) or "failed (reason)".

| Row | What                                                                   | Target clean / A / B (G)                   | Before                    |
| --- | ---------------------------------------------------------------------- | ------------------------------------------ | ------------------------- |
| H1  | tap → bubble                                                           | < 50 ms everywhere                         | up to ~1 s on A/B (C)     |
| H2  | tap → "on the machine"                                                 | < 0.1 s / < 1.5 s / < 4 s                  | POST may wait 20 s (D)    |
| H3  | tap → proven in transcript                                             | < 1 s / < 3 s / < 6 s                      | measure                   |
| H4  | first reply token → phone                                              | < 0.3 s / < 1.2 s / < 3 s                  | impossible today          |
| H5  | finished Record → phone                                                | < 0.3 s / < 1.5 s / < 3 s                  | ~0.7 s / ~5 s / ~16 s (C) |
| H6  | bytes daemon → phone, 60 s reply at 40 tok/s                           | ≤ 1.3 × text + framing                     | ~tail size per line (C)   |
| H7  | 30 s blackout mid-reply → caught up; resent ÷ missed                   | < 1 s / < 4 s / < 10 s; ≤ 1.2              | measure                   |
| H8  | page frozen 30 s → caught up                                           | as H7                                      | measure                   |
| H9  | cold open → readable ferret status                                     | < 1.5 s / < 15 s / **< 40 s**              | B never (M)               |
| H10 | sessions per cold open / per reconnect                                 | 2 / 1                                      | ≥ 3 (D)                   |
| H11 | daemon restart mid-Turn: Records lost / Sends duplicated / child alive | 0 / 0 / yes                                | ACP child killed (D)      |
| H12 | 200 Sends, faults injected at random points                            | 0 duplicates; 0 lost (doubt = unconfirmed) | measure                   |
| H13 | CPU: daemon ms/s per streaming ferret; phone main thread               | < 10 ms/s; < 30 ms/s                       | measure                   |
| H14 | live lane on vs off, H4/H5 p95 on B                                    | ≥ 30 % cut, or the lane is not built       | —                         |

---

## 13. PR plan

Sizes are lines including tests (**G**). One PR = one folder, except where marked (listed under
`## Outside files`). Kernel changes need the lead's yes ([spine](../rebuild/spine.md)).

| #   | PR                                                                                                                                                                                                                                                                       | Home                                   | Size (G) | Proves                                                                  | Needs           | Security review |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------- | -------- | ----------------------------------------------------------------------- | --------------- | --------------- |
| S   | Spikes, no product code: S1 pane-held pipes (Linux + macOS, Claude and dsh, daemon killed mid-Turn); S2 Codex own app-server + `--remote` TUI + approvals + reconnect; S3 Claude `uuid` echo, MCP permission tool wait, Hand-off timing; S5 unreliable channel to Chrome | sandbox                                | —        | the G's here                                                            | —               | no              |
| 1   | `test(app): harness-link rows H1–H13, BEFORE`                                                                                                                                                                                                                            | rig                                    | 900      | BEFORE numbers                                                          | —               | no              |
| 2   | forward transcript read with whole-record `end` — **in flight as [#2778](https://github.com/kirinnee/ferretry/pull/2778)**                                                                                                                                               | `plugins/conversation`                 | 600      | as planned there                                                        | —               | **yes**         |
| 3   | `feat(kernel): sync stream session` + `docs/relay-protocol.md` §14 text                                                                                                                                                                                                  | `core/kernel` (spine: lead's yes)      | 1,500    | resume after drop; skip-stale; per-object guard                         | —               | **yes**         |
| 4   | `feat(conversation): Records + Partial as sync objects`                                                                                                                                                                                                                  | `plugins/conversation`                 | 900      | masking with hold-back; no duplicate rows; `gap`                        | 2, 3            | **yes**         |
| 5   | `feat(app): sync store, resume by Version, local echo for approvals and stop`                                                                                                                                                                                            | `packages/app`                         | 1,200    | H4, H5, H7, H8                                                          | 3, 4            | light           |
| 6   | `feat(ferrets): Link manager, LinkState, health, fy link status`                                                                                                                                                                                                         | `core/ferrets` (+ cli slice)           | 1,500    | reducer from recorded fixtures; health transitions                      | —               | light           |
| 7   | `feat(mailbox): Attempt ledger, invariants S-1…S-8`                                                                                                                                                                                                                      | `core/mailbox`                         | 900      | H12; each invariant red → green                                         | 6               | **yes**         |
| 8   | `feat(codex): app-server client; TUI shares the thread`                                                                                                                                                                                                                  | `plugins/codex`                        | 1,400    | H4 for Codex; approvals both ways; rate limits; schema mismatch → typed | 6, 7, S2        | **yes**         |
| 9   | `feat(terminals): pane-held pipes`                                                                                                                                                                                                                                       | `plugins/terminals`                    | 700      | reattach after kill; no EOF; offsets                                    | S1              | **yes**         |
| 10  | `feat(acp): agents on pane-held pipes (fixes R1); delete boot reap`                                                                                                                                                                                                      | `plugins/acp`                          | 600      | H11 for ACP                                                             | 9               | light           |
| 11  | `feat(claude-code): stream mode + Hand-off`                                                                                                                                                                                                                              | `plugins/claude-code`                  | 1,600    | H4 for Claude; single writer; env scrub                                 | 6, 7, 9, S3, O1 | **yes**         |
| 12  | `feat(ferrets): Link policy (protocol / typed-only)`                                                                                                                                                                                                                     | `core/ferrets` + login presets         | 300      | Kimi never on protocol                                                  | 6               | no              |
| 13  | `feat(ferrets,agenda): fleet rows, status, agenda summary as sync objects`                                                                                                                                                                                               | ferrets + agenda                       | 900      | H9, H10                                                                 | 3, 5            | light           |
| 14  | `test(app): UDP shaper + live-lane rows (H14)`                                                                                                                                                                                                                           | rig                                    | 600      | lane benefit measured                                                   | 1               | no              |
| 15  | `feat(connections): live lane (frame kind 0x05)` + relay §7/§16 text                                                                                                                                                                                                     | `plugins/connections` + kernel session | 1,300    | H14 target met                                                          | 3, 14, O3       | **yes**         |
| 16  | `test(app): harness-link AFTER numbers`                                                                                                                                                                                                                                  | rig                                    | 100      | AFTER table                                                             | all             | no              |

Total ≈ **15,000 lines over 16 PRs** (G): 8 full security reviews, 4 light.

**Order — biggest win first:**

```text
Wave 1 (parallel):  S1 S2 S3 · 1 (BEFORE) · 2 (#2778) · 3 · 6
Wave 2:             4 → 5  (phone streaming, record level, every harness)  ·  7 → 8 (Codex protocol)
Wave 3:             9 → 10 (R1 fixed)  ·  12  ·  13
Wave 4:             11 (Claude stream mode, after O1)
Wave 5 (gated):     14 → 15 (live lane, only if O3 = yes and H14 passes)  ·  16
```

- **Phone:** PRs 2–5. Works for every harness as it is today. Line → phone ~5 s → ~1 s on A, ~16 s → ~2 s on B (C).
- **Harness side:** PR 8 (Codex): token streaming, exact Turns, approvals from the phone, exact rate limits; TUI stays.
- **Reliability:** PRs 9–10 (R1).

---

## 14. Risks

| #   | Risk                                                                                           | Mitigation                                                                                                   |
| --- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| K1  | Codex unix/WS transport is "experimental and unsupported"; Codex ships often (D)               | Version-pinned generated schema; zod at the boundary; mismatch → typed + `degraded`                          |
| K2  | Claude's control protocol is documented through the SDK only; transcript format "internal" (D) | Feature-detect from `system/init`; keep the transcript parser's format tests; documented MCP permission tool |
| K3  | Two writers on one Claude session lose messages (D)                                            | L3: Hand-off proves the old process exited; one lock per ferret                                              |
| K4  | FIFO behaviour on macOS; a partial line if the daemon dies mid-write                           | Spike S1; ≤ 60 KiB per write; keeper fallback (O6)                                                           |
| K5  | Partial text could leak a prefix of a secret                                                   | L5 hold-back; security review on PR 4                                                                        |
| K6  | iOS suspends every carrier                                                                     | Resume by Version + Web Push                                                                                 |
| K7  | WebRTC peer-to-peer fails on many mobile networks                                              | Live lane optional; the reliable stream on the relay always works                                            |
| K8  | PR 3 is a spine change                                                                         | Ask the lead before building                                                                                 |
| K9  | Terms: Codex own local use; Kimi interactive only                                              | Link policy; never a hosted mode                                                                             |
| K10 | Out journal growth                                                                             | Size cap → resume into a new file at idle; delete on the existing sweep                                      |

---

## 15. Owner decisions (each with a recommendation)

| #      | Decision                                                                                                                                                                                    | Recommendation                                                                                                                          |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| **O1** | Claude's default: **stream mode** (protocol, token streaming, exact Turns; pane shows a live view; "open in terminal" hands off) or **TUI mode** (real screen; record-level streaming only) | **Stream mode by default**, one tap to hand off either way; TUI mode as a per-ferret switch. It is what makes phone streaming reliable. |
| **O2** | Claude permission prompts in stream mode: documented `--permission-prompt-tool mcp__ferretry__…` or the undocumented `stdio` control                                                        | **Documented MCP tool.** Revisit only if S3 shows a timeout problem.                                                                    |
| **O3** | Build the UDP live lane (PRs 14–15, ~1,900 lines G, a crypto change; WebRTC only, foreground only)                                                                                          | **Not yet.** Ship the Sync stream, measure H14, build PR 15 only if the B tail drops ≥ 30 %.                                            |
| **O4** | Paid TURN ($0.05/GB after 1,000 GB free, D) so WebRTC works behind mobile CGNAT                                                                                                             | **No for now.** Count peer-to-peer success first; decide on real numbers.                                                               |
| **O5** | WebTransport (iOS has it since 26.4)                                                                                                                                                        | **Wait** for Bun support; re-check each Bun minor.                                                                                      |
| **O6** | Pane-held pipes vs a keeper process per ferret (~47 MB PSS each, M)                                                                                                                         | **Pane-held pipes**; keeper only if S1 fails.                                                                                           |

---

## 16. Rules this design keeps

- **Docs only now; 5.0 only.** Nothing ships to v4.
- **No harness hooks.** Ferretry reads the harness's own output and transcript, and talks only through its documented
  flags and protocols.
- **One feature, one folder.** Each PR above is one plugin folder; shared files are named under `## Outside files`.
- **No back-compat deadweight.** Replaced paths are deleted in the PR that replaces them: the chat's poll and tail
  re-reads (PR 5), ACP's boot reap (PR 10), the `codex queue` path without `--remote` (PR 8).
- **Fact ownership** (§3) and **parse at the boundary**: every protocol message is zod-parsed in the harness plugin.

## 17. Sources

- Repo: `docs/relay-protocol.md` §3, §7, §8, §10, §14–16; `docs/claude-channel.md`; `docs/message-delivery.md`;
  `docs/performance.md`; `docs/rebuild/spine.md`; files cited in §1.
- Measured matrix (2026-12-04, sub-ferrets dia and sherwin) and the source design (sub-ferret byran): working notes
  outside the repo; their numbers are carried here with their labels.
- Claude: https://code.claude.com/docs/en/headless · https://code.claude.com/docs/en/cli-reference ·
  https://code.claude.com/docs/en/sessions · https://code.claude.com/docs/en/legal-and-compliance
- Codex: https://developers.openai.com/codex/app-server · https://learn.chatgpt.com/docs/app-server · https://github.com/openai/codex
- ACP: https://agentclientprotocol.com · https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server ·
  https://kiro.dev/docs/cli/acp/ · https://opencode.ai/docs/acp/ · https://geminicli.com/docs/cli/acp-mode/
- Kimi: https://www.kimi.com/code/docs/en/kimi-code/community-guidelines.html
- Gemini: https://github.com/google-gemini/gemini-cli/discussions/27274 · https://geminicli.com/docs/get-started/authentication/
- mosh: https://www.usenix.org/system/files/conference/atc12/atc12-final32.pdf ·
  https://github.com/mobile-shell/mosh/blob/master/src/network/transportsender.h
- Transport: https://caniuse.com/webtransport · https://webkit.org/blog/17862/webkit-features-for-safari-26-4/ ·
  https://bun.com/blog/bun-v1.3.14 · https://developers.cloudflare.com/speed/optimization/protocol/http3/ ·
  https://developers.cloudflare.com/realtime/turn/faq/ · https://bugs.webkit.org/show_bug.cgi?id=308073 ·
  https://www.rfc-editor.org/rfc/rfc6298.html
- Libraries (adopt vs build): `node-datachannel` (kept), `rfc6902` (drop-in if registers deepen), Automerge/Yjs/Loro
  (not needed: one writer), `@anthropic-ai/claude-agent-sdk` (not used: proprietary licence; we spawn the owner's
  own `claude`), `@agentclientprotocol/sdk` (keep our codec; use its v1 schema as a test fixture).
