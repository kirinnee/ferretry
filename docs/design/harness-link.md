---
id: harness-link
title: Ferret-tail — how Ferretry watches, drives and remembers each ferret's harness (5.0)
---

# Ferret-tail

**Status: design, nothing here is built.** 5.0 only (`rebuild/5.0-after`). **Revision 2, 2026-12-05**, rewritten after
the owner's review of revision 1. Owner ask: "how to reliably have a ferretry process WATCH a harness and make it fast
and reliable?"

Companions: [Component map](component-map.md) owns every 5.0 component's process, cgroup slice, caches and
interfaces, the secrets design, and the **owner-review answers** (§9 there). [Never block](never-block.md) owns the rule
that the daemon's main thread never does work that grows with data.

**One name.** The owner's "harness-tail", and revision 1's "Harness link", "Link manager" and "LinkState" (and so
"harness-link choices"), are all the **ferret-tail** (and "ferret-tail choices"). This document uses only that word. The
file keeps its old name so links keep working.

**Revision 2.1, 2026-12-05 (owner, A662):** every harness gets **both** channels, typed-in-tmux and its protocol, as a
per-runtime choice (§5). Antigravity is allowed both ways (§6).

**Verified against `origin/rebuild/5.0-after` at `63fe5e96f9` (2026-12-05).** Every `file:line` was re-read at that
commit. Labels: **M** measured · **D** documented (vendor doc, spec or this repo) · **C** computed from M or D ·
**S** secondary source (issue tracker, forum, third-party page) · **G** guess or target.

---

## 0. The answer on one screen

1. **One ferret-tail per running ferret.** All of them live in one new process, the **Tail host** (`fyd tails`), in its
   own cgroup slice. Not inside the daemon, and not one process per ferret (one minimal Bun process costs ~47 MB PSS, M).
2. **The Unified Conversation is the source of truth.** Each ferret-tail keeps its ferret's conversation in memory, in one
   shape for every harness: messages, tool calls, tool results, turns, approvals, sends. Every change has a **Version**.
3. **A Translator per harness** decides how that harness's output (transcript lines, protocol events, pane looks) becomes
   **Records** and small live **Registers**. The harness plugin owns its Translator. Core never names a harness.
4. **Channels: every harness has both, as the owner decided (2026-12-05).** **Every harness always has the typed-in-tmux
   channel**, and **also its protocol channel where one exists** (Codex app-server; ACP for Antigravity, Copilot, Kiro,
   OpenCode and dsh; Claude's opt-in stream-json). Which one a ferret uses is a **per-runtime choice**, the `channel`
   key in the runtime's YAML (§5.2). **The defaults stay:** Claude Code and Kimi are typed into tmux, as today, plus
   Claude's MCP channel (every Claude-binary login, GLM included; **no `claude -p` by default**); every other harness
   uses its protocol where it has one. These are the **ferret-tail choices** (§5).
5. **The Tail log** is an append-only file (AOF) cut into 16 MiB segments with a small offset index. A read is one lookup
   and one positioned read. Nothing is scanned or rewritten, so there is **no read amplification**.
6. **Sync is mosh-style.** A client (phone, browser, `fy`) joins with the Versions it holds and gets only what changed:
   new Records by sequence number, the newest value of each Register. Stale in-between states are skipped. It resumes the
   same way after a drop, a phone suspend or a daemon restart. **UDP live lane: not yet, measure first (owner, Q2).**
7. **Sends stay exactly-once** across Channels: one durable Attempt per try; doubt shows as "unconfirmed", never a resend.
8. **A restart loses nothing.** Harnesses and their protocol children run in tmux, protocol children on **pane-held
   pipes**. The Tail log plus the harness's own files rebuild every ferret-tail after any restart.

**Ship first** (§15): the rig's BEFORE rows → the Tail host with the Unified Conversation, the Tail log and the Claude and
Codex transcript Translators → the Device Sync stream → the Codex app-server Channel. **Decisions** are in §16.

---

## 1. What a ferret-tail is

**Problem.** Today the daemon learns about a ferret by looking. A pane capture every 2 s while the pane draws, a
transcript read every 1 s, and a re-read for every phone screen (§3). Each reader keeps its own idea of the conversation.
The phone re-reads whole tails to catch up.

**Design.** One component per running ferret owns everything Ferretry knows about that ferret's harness. Everybody else
reads from it.

```mermaid
flowchart TB
  H["Harness<br/>(in tmux)"] --> S["Sources<br/>transcript, protocol,<br/>pane"]
  S --> T["Translator<br/>(per harness)"]
  T --> U["Unified<br/>Conversation"]
  U --> L[("Tail log<br/>on disk")]
  U --> Y["Tail Sync"]
  Y --> D["Daemon"]
  D --> P["Phone, browser,<br/>fy"]
  M["Mailbox"] --> C["Channel"]
  C --> H
```

| Part                     | In plain words                                                                                |
| ------------------------ | --------------------------------------------------------------------------------------------- |
| **Unified Conversation** | The ferret's conversation in memory, one shape for every harness, a Version on every change.  |
| **Translator**           | The harness plugin's code that turns that harness's output into Records and Register changes. |
| **Channel**              | One way to put a message into the harness: typed keys, the MCP channel, app-server, ACP, ….   |
| **Tail log**             | The Unified Conversation on disk: an append-only file, rotated into segments.                 |
| **Tail Sync**            | How the daemon, and through it every client, follows the Unified Conversation by Version.     |

**What it does not replace.** The harness's own transcript stays the harness's record, and it stays the **Proof** that a
send arrived (§8). The Unified Conversation is **Ferretry's** record, built from the harness's output. It is the only
conversation Ferretry's screens, indexes and phones read.

---

## 2. Names (ubiquitous language)

One meaning each. Code types are in `code`. The whole-system names (Daemon, Work host, slices) are in
[Component map](component-map.md) §2.

### 2.1 Components

| Name                                             | Runs in                                                | Owner (folder)                                          | One line                                                                                    |
| ------------------------------------------------ | ------------------------------------------------------ | ------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| **Ferret-tail** (`FerretTail`)                   | the Tail host                                          | `core/ferrets`                                          | Everything Ferretry knows about one running ferret's harness.                               |
| **Tail host**                                    | process `fyd tails`, slice `ferretry_tails.slice`      | `core/kernel` hosts it; `core/ferrets` fills it         | The one process that runs every ferret-tail.                                                |
| **Tail supervisor** (`TailSupervisor`)           | daemon main thread                                     | `core/ferrets`                                          | Starts and restarts the Tail host, routes Sends and Tap bytes to it, keeps the Sync mirror. |
| **Tap** (`TranscriptTap`)                        | daemon main thread                                     | `core/ferrets`; the proof of which file from the plugin | Reads one harness-written file by offset through a held, fenced handle; forwards new bytes. |
| **Unified Conversation** (`UnifiedConversation`) | inside a ferret-tail                                   | `core/ferrets`                                          | Records, Registers and their Versions.                                                      |
| **Translator** (`Translator`)                    | inside a ferret-tail                                   | each harness plugin                                     | Harness output in; Records and Register ops out.                                            |
| **Channel** (`Channel`)                          | inside a ferret-tail (keys typed by Terminals on main) | each harness plugin; `plugins/terminals` for `typed`    | One way to send into a harness.                                                             |
| **Tail log** (`TailLog`)                         | inside a ferret-tail; files in the Tail host's state   | `core/ferrets`                                          | Append-only segments, an offset index per segment, a checkpoint.                            |
| **Protocol child**                               | the ferret's tmux session, the ferret's own slice      | harness plugin; pipes from `plugins/terminals`          | A harness's protocol process: Codex app-server, an ACP agent, a Claude stream child.        |
| **Pane**                                         | tmux (one shared server, `plugins/terminals`)          | `plugins/terminals`                                     | The ferret's screen. Always open while the ferret runs.                                     |
| **Sync mirror** (`SyncMirror`)                   | daemon main thread                                     | `core/kernel` (sync)                                    | Newest Registers and a short Record window, only for ferrets somebody watches.              |

### 2.2 Interfaces

The owner asked: "what interface does the link use? lets give them a name". Each interface below has its own diagram in
the section named.

| Interface                              | Between                                  | Carries                                                                       | Section                                 |
| -------------------------------------- | ---------------------------------------- | ----------------------------------------------------------------------------- | --------------------------------------- |
| **Harness Source** (`HarnessSource`)   | harness → ferret-tail                    | transcript bytes (through a Tap), protocol events, pane looks                 | §4.1                                    |
| **Translator port** (`Translator`)     | Source input → Unified Conversation      | Records, Register ops, cursors, Proofs                                        | §4.2                                    |
| **Harness Channel** (`HarnessChannel`) | ferret-tail → harness                    | one Attempt of one Send                                                       | §5.3                                    |
| **Send port** (`SendPort`)             | Mailbox (daemon) and ferret-tail         | `deliver(attempt)` in; `attempt-settled` out                                  | §8                                      |
| **Tail log** (`TailLog`)               | ferret-tail and its disk files           | `append`, `readFrom(seq)`, `checkpoint`                                       | §9                                      |
| **Tail Sync** (`TailSync`)             | ferret-tail → daemon                     | `sub`, `ack` in; `snap`, `patch`, `append`, `text`, `gap`, `gone`, `idle` out | §11.4                                   |
| **Device Sync** (`/v1/sync`)           | daemon → each device                     | the same ops, sealed in a §14 session, per device                             | §11.5                                   |
| **Records feed** (`records-appended`)  | ferret-tail → indexes                    | a sequence range and small digests, never the text                            | §12; [Never block](never-block.md) §6.3 |
| **Process bus** (`ProcessBus`)         | daemon and Tail host (and the Work host) | framed, versioned messages for the ports above                                | [Component map](component-map.md) §4.1  |

### 2.3 Words

| Word                | Meaning                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Harness**         | The agent program a ferret runs: Claude Code, Codex, dsh, Copilot, Kiro, OpenCode, Antigravity. Ferretry never patches it and installs no harness hooks.                                                                                                                                                                                                                                 |
| **Record**          | One whole, immutable entry of the Unified Conversation (`TailRecord`): a user message, assistant message, tool call, tool result, turn start or end, approval asked or answered, or a send receipt. Not the DDD "Record" structure; where this document means that, it names the type.                                                                                                   |
| **seq**             | A Record's sequence number in its ferret-tail: 1, 2, 3, … Durable (it is in the Tail log), never reused.                                                                                                                                                                                                                                                                                 |
| **Register**        | One small, mutable live object: `turn`, `partial`, `tools`, `approvals`, `usage`, `sends`, `channels`. Only its newest value matters.                                                                                                                                                                                                                                                    |
| **Version**         | For the Record log: `(tailId, seq)`, where `tailId` names this Tail log (a new log gets a new id). For a Register: `(boot, n)`, where `boot` is the Tail host's boot id and `n` counts that Register's changes.                                                                                                                                                                          |
| **Diff**            | The ops that move an object from one Version to a later one: `set`, `delete`, `upsert-by-id`, `append`. Applying one twice is the same as once.                                                                                                                                                                                                                                          |
| **Turn**            | One prompt-to-result cycle. States: `idle`, `working`, `waiting_approval`, `compacting`, `stopped`, `exited`.                                                                                                                                                                                                                                                                            |
| **Partial**         | Assistant text being written now, before its Record exists. Replaced by the Record with the same id when it lands. Only protocol Channels produce one.                                                                                                                                                                                                                                   |
| **Send**            | One message a person, the daemon or an agent asked to deliver to a ferret. Its id is the request id the device chose. Owned by Mailbox.                                                                                                                                                                                                                                                  |
| **Attempt**         | One try of a Send on one Channel (`AttemptRecord`). A Send has at most one open Attempt.                                                                                                                                                                                                                                                                                                 |
| **Proof**           | The harness's own transcript (or, with no transcript, its protocol's own echo) showing the Send. The only thing that makes a Send `proven`.                                                                                                                                                                                                                                              |
| **Pane-held pipes** | A protocol child started inside the ferret's tmux session, reading a FIFO it opened read-write and appending to an out file, so it outlives every Ferretry process.                                                                                                                                                                                                                      |
| **Out journal**     | That append-only out file (`out.jsonl`). Read by byte offset, like a transcript.                                                                                                                                                                                                                                                                                                         |
| **Hand-off**        | Moving a Claude (stream option) or ACP ferret between its protocol child and its own TUI, one writer at a time, through the harness's resume.                                                                                                                                                                                                                                            |
| **Channel policy**  | Per runtime, the `channel` key in its YAML: `default`, `typed` or `protocol` (§5.2). Every harness always has `typed`.                                                                                                                                                                                                                                                                   |
| **Channel health**  | Per Channel: `up`, `degraded`, `down`, `off`, with since, last event, last Proof, error code.                                                                                                                                                                                                                                                                                            |
| **Frame clock**     | Sync's pacing: at most one outgoing frame per `clamp(SRTT/2, 20 ms, 250 ms)` (mosh's constants).                                                                                                                                                                                                                                                                                         |
| **Live lane**       | A later, optional WebRTC unreliable data channel for small Registers only. Not built (owner, Q2).                                                                                                                                                                                                                                                                                        |
| **File watcher**    | Asking the operating system "wake me when this file changes" (Linux `inotify`, macOS FSEvents) instead of re-reading it on a timer. Ferretry may use one only to wake a reader early. It never trusts one as the only signal: watchers drop events when their queue fills, have per-user limits, and behave differently on macOS and on network disks. The reader still reads by offset. |

---

## 3. What exists today (5.0)

| Piece                  | Today                                                                                                                                                                                    | Evidence (D unless marked)                                                                                                                                                                |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Who runs on a protocol | **dsh only** (`runner: 'acp'`). Claude Code, Codex, Copilot, Kiro, OpenCode and Antigravity run as TUIs in tmux                                                                          | `packages/plugins/dsh/daemon/harness.ts:103`; `RUNNER_KEYS` = `tmux`, `acp` (`packages/core/ferrets/contract/ids.ts:83`)                                                                  |
| Claude sends           | Typed into the pane, plus the MCP channel (`notifications/claude/channel`). **No `claude -p` anywhere in product code**                                                                  | `packages/plugins/mcp/cli/lib/serve/channel.ts:121`; `docs/claude-channel.md`                                                                                                             |
| Codex sends            | `codex queue --thread <id> --message=<text>` to the running TUI; else typed                                                                                                              | `packages/plugins/codex/daemon/harness/parts/inject.ts:34`                                                                                                                                |
| Antigravity            | `agy` typed into its pane. **No transcript at all**: "agy documents no conversation file on disk"                                                                                        | `packages/plugins/antigravity/daemon/harness.ts:110-120`                                                                                                                                  |
| Kimi                   | **No harness plugin.** Kimi is a login preset: Claude Code or Codex on Moonshot's platform endpoint with a platform key                                                                  | `packages/plugins/logins/daemon/data/endpoints/kimi.yaml:1-26`                                                                                                                            |
| Turn watch             | On the **main thread** (the session worker exists but is not mounted). Pane look every 2 s while the pane draws, 10 s only when it looks quiet and decides nothing; transcript every 1 s | `packages/core/ferrets/daemon/modules/turn-watch.ts:1-7`; `…/lib/session/peers/turn.ts:360`; `…/observer/turn-watch.ts:15,22-23`; `…/adapters/session/live/polled-transcript-events.ts:8` |
| tmux                   | One shared server. It lives in the daemon unit's cgroup and survives a daemon restart (`KillMode=process`)                                                                               | `packages/plugins/terminals/daemon/index.ts:177-190`; `packages/cli/src/lib/daemon/unit-file.ts:243-247`                                                                                  |
| ACP across a restart   | The agent is the daemon's child; a restart kills it and the turn says `RESTART_CUT_OFF` (**R1**)                                                                                         | `packages/plugins/acp/daemon/runner.ts:248-253`, `:722-727`; `packages/plugins/acp/contract/index.ts:269`                                                                                 |
| Send safety            | Durable queue, send ledger by id, transcript Proof; "unconfirmed" is never retyped                                                                                                       | `docs/claude-channel.md`, `docs/message-delivery.md`                                                                                                                                      |
| Live feed to the phone | `/v1/events` frames `event`, `idle`, `live`, `transcript`; screens then re-read                                                                                                          | `packages/core/ferrets/contract/view/event-stream.ts:60-76`                                                                                                                               |
| Phone wire             | 28-byte header; a sequence gap ends the session; 32-frame credit window; WebRTC "Every channel is reliable and ordered"                                                                  | `docs/relay-protocol.md` §3, §7, §16                                                                                                                                                      |
| Bad link, measured     | Profile A: agenda opens, **41 s median**. Profile B: **still does not open**, 0 KB daemon→phone in 709 s                                                                                 | `packages/app/tests/realworld/bad-network/RESULTS.md` (M)                                                                                                                                 |

**What is missing:** one owner of a ferret's conversation and live state; a structured channel for most harnesses
(Antigravity has nothing but its screen); protocol children that outlive the daemon; and a phone feed that sends
_changes_ instead of "something changed, re-read everything". In-flight work this builds on:
[#2777](https://github.com/kirinnee/ferretry/pull/2777) (bubble on tap) and
[#2778](https://github.com/kirinnee/ferretry/pull/2778) (forward transcript read).

---

## 4. Translators: how harness output becomes Records

**Problem.** Every harness speaks differently. Claude writes a JSONL transcript. Codex emits app-server events and a
rollout file. ACP agents emit `session/update`. Antigravity writes nothing to disk, so today its screen is all Ferretry
has. Each reader of today's code re-decides how to read each one.

**Design.** The harness plugin owns one **Translator**. It is the only code that knows that harness's shapes. It turns
each piece of **Source** input into Records and Register ops. It decides, per field, which source is the truth.

### 4.1 Harness Source (interface)

```mermaid
flowchart TB
  TR["Harness transcript<br/>(file)"] --> TAP["Tap on daemon main<br/>held handle, by offset"]
  OUT["Out journal or<br/>app-server socket"] --> FT["Ferret-tail"]
  PANE["Pane"] --> TERM["Terminals on main<br/>pane look"]
  TAP -- "bytes from..to" --> FT
  TERM -- "look (masked)" --> FT
```

| Source kind  | Who reads it                                                                             | What reaches the ferret-tail                | Rate                                                                                             |
| ------------ | ---------------------------------------------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `transcript` | a **Tap** on the daemon's main thread, through the fence, by a held handle (one `pread`) | whole lines `[from, to)` and the file token | checked every 1 s (`TRANSCRIPT_POLL_MS`, a ruled design: kept); a file watcher may wake it early |
| `protocol`   | the ferret-tail itself: its own Out journal by offset, or the Codex app-server socket    | one decoded message at a time               | push                                                                                             |
| `pane`       | Terminals on main (the one tmux control-mode client, `capture-pane` in-band)             | the screen text, masked, plus the cursor    | typed ferrets: 2 s while drawing, 10 s quiet (today); protocol ferrets: 30 s health look (G)     |

**Why the Tap stays on the daemon's main thread.** A harness writes its transcript inside a harness home, which only the
kernel's fence may vouch for. The fence is security code on the main thread
([Never block](never-block.md) §6.1). A Tap reads O(new bytes) with one `pread` through a handle that was fenced once,
which never blocks and never grows with data. So the Tail host gets **bytes, never a root**. The out journals and the
Codex socket live in the Tail host's own state folder, so it reads those itself.

### 4.2 Translator port (interface)

```ts
// core/ferrets/contract — the port every harness plugin provides (shape, G)
interface Translator {
  readonly harness: HarnessId;
  /** Pure: same input and state, same output. Recorded fixtures are its tests. */
  translate(input: SourceInput, state: TranslatorState): TranslateResult;
}
type SourceInput =
  | { kind: 'transcript'; token: FileToken; from: number; to: number; bytes: Uint8Array } // whole lines only
  | { kind: 'protocol'; offset: number; message: unknown } // one decoded message
  | { kind: 'pane'; look: PaneLook } // masked screen text and cursor
  | { kind: 'attempt'; result: AttemptResult }; // what a Channel saw
interface TranslateResult {
  records: TailRecord[];
  ops: RegisterOp[];
  proofs: SendProof[];
  state: TranslatorState;
}
```

```mermaid
flowchart TB
  IN["SourceInput"] --> TR["Translator<br/>(pure)"]
  ST["TranslatorState"] --> TR
  TR --> REC["Records"]
  TR --> OPS["Register ops"]
  TR --> PRF["Proofs"]
  REC --> UC["Unified<br/>Conversation"]
  OPS --> UC
  PRF --> MB["Mailbox"]
```

Rules:

| #   | Rule                                                                                                                                                                                                                                                                                                                                           |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T1  | **Pure.** No I/O, no clock reads (time comes in the input). Recorded fixtures per harness version are its tests.                                                                                                                                                                                                                               |
| T2  | **One key per Record.** The harness's own id (Claude `uuid`, Codex item id, ACP tool call id), else `(source, token, offset)`. The same thing seen twice (protocol first, transcript later) is **one** Record: the later sighting adds provenance and may mark it proven. Never a duplicate row.                                               |
| T3  | **The Translator picks the truth per field.** Codex: text from the protocol's `item/completed`, confirmed by the rollout. Claude typed: Records only from the transcript; the pane decides the Turn and approvals only. A pane look never creates a message Record when a transcript exists.                                                   |
| T4  | **Masking happens once, here.** Every Record body and every Partial delta passes the redaction (the fingerprint matcher, [Component map](component-map.md) §7) before it enters the Unified Conversation. Partial holds back the last `L − 1` characters (`L` = the longest secret length the matcher knows), so no prefix of a secret leaves. |
| T5  | **Bounded bodies.** A Record body over 64 KiB keeps 4 KiB of head and 4 KiB of tail and a `source` reference `(token, offset, length)` to the harness's own bytes; the full body is read on demand through the Tap (sizes G).                                                                                                                  |
| T6  | **Version-pinned.** Protocol messages are zod-parsed against the schema pinned for that harness version. A mismatch marks the Channel `degraded` and falls back (§5); it never guesses.                                                                                                                                                        |

### 4.3 What each Translator reads

| Harness (runtime)                                           | Records come from                                                                                                                                    | Turn comes from                                     | Live text (Partial)          |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- | ---------------------------- |
| **Claude Code**, typed (default; every Claude-binary login) | the transcript (Tap)                                                                                                                                 | transcript markers + pane look                      | none: record-level streaming |
| **Claude Code**, stream option (§5.4)                       | protocol events, confirmed by the transcript                                                                                                         | protocol `system/init`, `result`                    | yes, token deltas            |
| **Codex** (ChatGPT sign-in), protocol (default)             | app-server `item/*`, confirmed by the rollout                                                                                                        | protocol `turn/started`, `turn/completed`           | yes                          |
| **Codex**, typed (`channel: typed`), and Codex on a Kimi    | the rollout (Tap)                                                                                                                                    | rollout + pane look                                 | none                         |
| **ACP agents**: dsh, Antigravity, Copilot, Kiro, OpenCode   | `session/update` from the Out journal                                                                                                                | protocol (`session/prompt` result)                  | yes, `agent_message_chunk`   |
| **The same ACP harnesses, typed** (`channel: typed`)        | the harness's transcript if it writes one (Tap), else pane looks only (**Antigravity writes none**, so its typed Records are the lossy pane view; G) | transcript markers where there are any, + pane look | none                         |

**Every row is a Translator the plugin owns.** A harness plugin ships a typed Translator as well as its protocol one
(§15.2), so a runtime switched to `typed` loses no ferret-tail feature a transcript can supply, and one with no
transcript says so on its status line (§7).

---

## 5. Channels per harness

**Problem.** The owner's review (2026-12-05): "for claude and kimi, lets use the existing -- typing in tmux. for others,
as long as they have a protocol, let them do what they want, can we do that?" and on Claude's terms: "for historical
reasons, just use typed with GLM too. keep them as options, tho". Revision 1 had made `claude -p` the Claude default.
A later decision (A662, the same day) widened it: "for claude and agv and everything, always allow the tmux version
too" and "do tmux and non-tmux for ALL".

**Answer: yes, and every harness gets both.** The ferret-tail does not care which Channel a harness uses. A harness
plugin provides a Translator and an ordered list of Channels; that is the whole contract. Two rules follow:

1. **Typed-in-tmux is always available, for every harness** (Claude, Kimi, Codex, Antigravity, Copilot, Kiro, OpenCode,
   dsh). A harness plugin that has no typed launch is incomplete (§15.2).
2. **The protocol Channel is available wherever the harness has one** (Codex app-server; ACP; Claude's stream-json).

**Which one a ferret uses is a per-runtime choice** (§5.2), so the defaults below are data, not code paths. These are
the **ferret-tail choices**: one `channel` value per runtime, the same words for every harness.

### 5.1 Defaults

| Harness / login                                                                             | Default Channels, in order                                                | Pane shows                                                      | The other channel, per runtime (always allowed)                              |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | --------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| **Claude Code**: Claude, GLM, MiniMax, DeepSeek and Kimi logins (every Claude-binary login) | `mcp-channel` → `typed` (**today's path, unchanged**)                     | the real Claude TUI                                             | `protocol`: the stream-json child (§5.4); held until the owner confirms      |
| **Kimi on any binary** (the `kimi` login preset)                                            | as its binary's typed path                                                | the real TUI                                                    | `protocol` where its binary has one, with the terms warning (§5.4); held     |
| **Codex** (ChatGPT sign-in)                                                                 | `app-server` → `codex-queue` → `typed`                                    | the real TUI, joined to the same live thread (`codex --remote`) | `typed`: the plain TUI, no app-server                                        |
| **Antigravity** (`agy`)                                                                     | `acp` (`agy acp`) → `typed`                                               | a live view; hand-off to the TUI (§13)                          | `typed`: `agy` in the pane (§6)                                              |
| **Copilot**, **Kiro**, **OpenCode**                                                         | `acp` (`copilot --acp --stdio`, `kiro-cli acp`, `opencode acp`) → `typed` | a live view; hand-off to the TUI                                | `typed`: the harness's own TUI in the pane                                   |
| **dsh**                                                                                     | `acp` (as today, now on pane-held pipes)                                  | a live view                                                     | `typed`: dsh's interactive terminal mode in the pane (the plugin adds it, G) |

Evidence (all D unless marked): Codex app-server and the shared TUI thread were **measured** on the owner's login
(11 of 11 protocol cells passed on 2026-12-04, M); Copilot ACP server (public preview); Kiro and OpenCode ACP docs;
Antigravity §6. Sources in §19.

### 5.2 Channel policy (per runtime)

**Where it lives.** A runtime is one file, `<FY_HOME>/config/runtimes/<name>.yaml` ([config files](../config-files.md)),
which today holds `login`, `profile`, `disabled` and `compactAt`. The Channel policy is **one more key there**, named
`channel`. The app, `fy` and an agent edit it like any other runtime key: only the changed key is written, comments
survive, a broken file keeps its last good version. It is a per-**runtime** choice, never per harness, so two runtimes of
one harness (a Claude login and a GLM login; a Codex ChatGPT runtime and a Codex Kimi runtime) can differ.

```yaml
# <FY_HOME>/config/runtimes/<name>.yaml (shape, G)
channel: default # default | typed | protocol
```

- `default` resolves by the table in §5.1: **Claude and Kimi typed, every other harness its protocol where it has
  one, else typed.**
- `typed` forces the typed-in-tmux Channel for **any** harness. Always allowed, never held.
- `protocol` asks for the harness's protocol, for **any** harness that has one. On a **Claude-binary** or **Kimi**
  runtime it is **held until the owner confirms it** (the config-files rule for a change that can move spend;
  [config files](../config-files.md)), because it changes which terms and which billing trap apply (§5.4). On every
  other harness it is already the default. A harness with no protocol answers `protocol` with a sentence and runs typed.
- **When it takes effect:** at the ferret's next start. It decides what the launch puts in the pane (the real TUI, or
  a protocol child with a live view). Changing channel under a running ferret is the Hand-off (§13), one writer at a
  time, never a silent switch. How a setting reaches a running ferret is in [launch settings](../launch-settings.md).
- **Fallback inside a ferret is unchanged:** a protocol ferret whose Channel goes `degraded` or `down` falls back to
  `typed` where the harness has a TUI to type into (S-4, S-8); a `typed` runtime has no protocol to fall back from.

```mermaid
flowchart TB
  R["Runtime<br/>channel: ?"] --> Q0{"typed?"}
  Q0 -- "yes (any harness)" --> TY["typed<br/>(+ MCP channel for Claude)"]
  Q0 -- "default" --> Q1{"Claude binary<br/>or Kimi login?"}
  Q1 -- yes --> TY
  Q1 -- no --> Q2{"Harness has<br/>a protocol?"}
  Q2 -- yes --> PR["its protocol"]
  Q2 -- no --> TY
  R -- "protocol<br/>(held for the owner<br/>on Claude and Kimi)" --> PR
```

### 5.3 Harness Channel (interface)

```mermaid
flowchart TB
  MB["Mailbox<br/>(daemon main)"] -- "deliver attempt" --> FT["Ferret-tail"]
  FT --> K{"Channel kind"}
  K -- typed --> TM["Terminals:<br/>send-keys"]
  K -- mcp-channel --> MC["fy mcp serve<br/>(Claude's child)"]
  K -- app-server --> AS["Codex<br/>app-server socket"]
  K -- acp --> FI["FIFO of the<br/>ACP agent"]
  FT -- "attempt-settled" --> MB
```

| Kind          | Who writes the bytes                                                                                                                         | Acknowledgement (S-3)                                                 |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `typed`       | Terminals on the daemon main thread (it owns tmux), asked by the ferret-tail after its own checks: empty composer, no dialog, not compacting | none; Proof by reading                                                |
| `mcp-channel` | `fy mcp serve`, the stdio MCP server Claude starts                                                                                           | the channel's own accept                                              |
| `codex-queue` | `codex queue --thread …`                                                                                                                     | Codex's "Queued message … for thread" line                            |
| `app-server`  | the ferret-tail, over the app-server's unix socket                                                                                           | the `turn/start` or `turn/steer` result                               |
| `acp`         | the ferret-tail, one JSON line per `write()` into the agent's FIFO                                                                           | a `session/update` for our request id                                 |
| `stream-json` | the ferret-tail, into the Claude stream child's FIFO (option only)                                                                           | the replay of our `uuid` (`--replay-user-messages`, G until spike S3) |

### 5.4 Claude and `-p`: what changes, what does not

The owner: "-p seems to charge differently -- and we should take note of that -- lets try not to use -p can we?"
**Yes: typed is the Claude default, and `-p` is only an opt-in.** What the documents and the test matrix say:

| Fact                                                                                                                                                                                                                                                                                                                                                   | Label               |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------- |
| Signed in with a plan, "`claude -p` and Agent SDK usage still draw from your plan's usage limits and don't use your API credits" (Help Center, monthly API credits, ~2026-11-17).                                                                                                                                                                      | D                   |
| The `-p` stream on the owner's Claude login reported the plan's own `seven_day` window; `/usage` showed no separate SDK meter (2026-12-04).                                                                                                                                                                                                            | M                   |
| **The trap:** "In non-interactive mode (`-p`), the key is always used when present." A stray `ANTHROPIC_API_KEY` silently moves `-p` to API billing. `--bare` "doesn't use your subscription login".                                                                                                                                                   | D                   |
| The Agent SDK credit announced in June is paused: "That credit isn't available."                                                                                                                                                                                                                                                                       | D                   |
| Terms: the Consumer Terms forbid automated access "except when you are accessing our Services via an Anthropic API Key or where we otherwise explicitly permit it" (§3.7). The legal page allows "an end user … signing in to the unmodified Claude Code binary with their own Claude subscription". Whether a daemon driving `-p` counts is not said. | D; the reading is G |

**So the difference is not the price per token, it is the two traps** (API-key precedence and the grey terms reading).
Typed avoids both. If the owner turns the option on for a runtime, the launch **removes `ANTHROPIC_API_KEY`** from a
subscription child and refuses `--bare` on a subscription login (both mandatory, tested).

**Kimi.** The Kimi Code subscription terms say "Kimi Code subscriptions are for interactive use only" (D). Ferretry's
`kimi` preset uses Moonshot's platform key, a separate pay-as-you-go API (D), so that sentence may not apply. The owner
chose typed anyway; the `protocol` option shows that sentence before it is confirmed.

---

## 6. Antigravity and Gemini

**Problem.** Revision 1 said "Gemini personal sign-in is retired" and left Antigravity typed. The owner: "wait what?
what about antigravity?"

**Answer.** Google **moved** personal plans from Gemini CLI to the Antigravity CLI; it did not drop them. `agy` has an
official ACP server, and its terms allow wrapping the unmodified harness through ACP. **Antigravity is allowed both
ways (owner, A662):** over `agy acp`, signed in by `agy` itself (the default, interactive), **and** typed into `agy`
in tmux, chosen per runtime by the `channel` key (§5.2). **Automated loops on a personal plan stay off, on either
channel, until Google says otherwise** (§6.1).

| Fact                                                                                                                                                                                                                                                                                           | Label                                                         |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| "On June 18, 2026, Gemini CLI will stop serving requests for Google AI Pro and Ultra, as well as those using it free of charge." Those tiers "are now supported via Antigravity CLI". Paid API keys and Code Assist Standard/Enterprise keep working in Gemini CLI.                            | D                                                             |
| Antigravity CLI (`agy`) is Google's "new terminal experience", sharing "the same agent harness as Antigravity 2.0". Current release 1.5.24 (2026-12-04); ACP arrived in 1.5.0 (2026-11-04).                                                                                                    | D; versions S                                                 |
| ACP: "The `agy acp` command starts an Agent Client Protocol (ACP) server"; the client "talks to it with JSON-RPC over stdin and stdout". Sign in first, or `agy acp --login`.                                                                                                                  | D                                                             |
| Headless: `-p` (`--print`), `--output-format text\|json\|stream-json`, `--input-format stream-json`. Reports that `agy -p` prints nothing without a TTY are open.                                                                                                                              | D; bug S                                                      |
| Sign-in: personal Google account for "individual Google AI subscription plans (including Free, Pro, and Ultra)"; Gemini Enterprise or a Cloud project; or a Gemini API key, which "suits headless and CI runs". "Google Workspace plans don't include Antigravity plans."                      | D                                                             |
| Terms: clause 6 of the Antigravity Additional Terms **permits** wrapping the unmodified harness "with a third-party user interface (e.g., via agent client protocol)" and **prohibits** using its OAuth tokens inside third-party software. Verbatim text, URL and dates are in §6.1.          | D (read as page text on 2026-12-04, not through a summariser) |
| Google staff speak only about token reuse and "third-party tools" (forum 2026-03-12, Gemini CLI repo 2026-02-27); neither names ACP. Replies that do say "ACP clients are fine" or "only a thin client is fine" come from forum accounts not marked as Google staff and contradict each other. | D for the staff posts; S for the replies; see §6.1            |

**What Ferretry uses.** `agy acp` on pane-held pipes (§10), the owner's own personal sign-in done by `agy` (never read,
copied or forwarded: the token never leaves `agy`'s keyring). One person, one machine, no pooling. **Typed is a full
channel, not just a fallback:** `channel: typed` runs the real `agy` TUI in the pane and types into it, exactly like
Claude today. `agy` documents no conversation file, so a typed Antigravity ferret's Records come from pane looks only
(lossy; §4.3). Spike S6 checks `agy acp` 1.5.24 end to end before PR 14. A Gemini CLI plugin (API key only) is not in
5.0 and is not proposed.

```mermaid
flowchart TB
  FT["Ferret-tail"] -- "JSON-RPC lines" --> IN["FIFO in"]
  IN --> AGY["agy acp<br/>(ferret's slice,<br/>in tmux)"]
  AGY --> OUT["out.jsonl"]
  OUT -- "by offset" --> FT
  AGY -. "own sign-in,<br/>own keyring" .-> G["Google"]
```

### 6.1 What the terms say about third-party ACP clients

**Verdict: yes on the text, with one open grey zone.** Google's own terms permit a third-party client that runs the
unmodified `agy acp` and leaves sign-in to `agy`. Ferretry's plan (launch the official `agy acp`, never touch its OAuth
token, one owner, one machine) sits on the **permitted** side. The grey zone is **automation**: a forum reply
(unofficial, disputed) says a human must send the raw prompts; see "Not verified" below.

**Primary text.** Fetched from `https://antigravity.google/terms` (HTTP 200, canonical
`https://antigravity.google/terms/`) on **2026-12-04 21:48 PST** (2026-12-05 05:48 UTC). The page prints **no
"last updated" or "effective" date**; its HTTP `Last-Modified` header read 2026-12-04 16:51 PST (00:51 UTC on the 5th),
which says when the file was last built, not when the terms took effect. Clause 6 of the "Google Antigravity Additional
Terms of Service" (a numbered list; this is the sixth item), verbatim:

> Do not abuse, harm, interfere with, or disrupt the Service. This includes, but is not limited to: (a) using
> entitlements or credentials (such as OAuth tokens) provided by the Antigravity service directly within third-party
> software, tools, or services outside the official Antigravity runtime; (b) modifying or bypassing the Antigravity
> runtime, or repurposing the Antigravity harness to act as a raw model proxy for an external agent loop or inference
> backend; or (c) sharing, pooling, or reselling individual entitlements across multiple users. However, running the
> unmodified Antigravity harness through its supported interfaces—such as wrapping it with a third-party user interface
> (e.g., via agent client protocol), calling it as a tool or subagent from another harness, using the Antigravity CLI in
> headless mode, or configuring it through supported customization and extension mechanisms (such as custom agents, MCP
> servers, skills, rules, hooks, plugins, or supported prompt extensions)—is permitted. Violations may result in
> suspension of your Antigravity access with an appeal path for re-enablement. This will have no impact on your broader
> Google account.

No other clause names ACP, headless mode or third-party clients. (Clause 4 makes the user responsible for "authorizing
an AI Agent's access and connection to data, applications, and systems"; clause 8 binds the user to a third-party
model's terms, "For Anthropic specifically" included.)

**Primary FAQ.** `https://antigravity.google/docs/faq` (also served as `.md`), same fetch, no date on the page. Under
"Can I use third-party software (such as Claude Code, OpenClaw, or OpenCode) with my Antigravity account?":

> Running the unmodified Antigravity harness through its supported interfaces is permitted—including wrapping it with a
> third-party UI (for example, via Agent Client Protocol), calling it as a tool or subagent from another harness, using
> the Antigravity CLI in headless mode, or configuring it through supported customization and extension mechanisms
> (such as custom agents, MCP servers, skills, rules, hooks, plugins, or supported prompt extensions).

and, under "Can I use Antigravity CLI headless mode from another harness or share accounts?": "Yes, running the
unmodified Antigravity CLI in headless mode (`agy -p`)—including calling it as a tool or subagent from another
harness—is permitted under our Terms of Service."

**Primary ACP page.** `https://antigravity.google/docs/cli/acp.md`, same fetch, no date, and it does not mention the
terms: "The agent, its tools, your sign-in, and your settings come from Antigravity CLI" and "`agy acp` reuses the
cached credentials."

**The wording changed on about 2026-11-28/29.** An archived copy of the same page dated 2026-11-28 09:50 UTC
(`https://web.archive.org/web/20261128095024/https://antigravity.google/terms/`, fetched the same evening, 2026-12-04 PST) read:

> You must not abuse, harm, interfere with, or disrupt the Service. This includes, but is not limited to, using the
> Service in connection with products not provided by us. Using third party software, tools, or services to access the
> Service (e.g. using OpenClaw with Antigravity OAuth) is a breach of this Agreement. Such actions may be grounds for
> suspension or termination of your Antigravity and/or Gemini CLI accounts.

InfoWorld (2026-12-02, S) reports the rewrite followed a viral account-ban post on 2026-11-28 and was announced by
Varun Mohan, who leads Antigravity at Google, on X. Anything dated before 2026-11-28 that quotes the terms quotes the
old text and is out of date on the permitted side.

**Google statements on bans and third-party clients.**

| Date (PST) | Who                                                                      | What                                                                                                                                                                                                                                                                                                                                                                                                            | Label                            | Source                                                                                                                            |
| ---------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| 2026-02-27 | `jackwotherspoon`, Gemini CLI repo collaborator, announcement            | A week of bans "to address violations of the Antigravity Terms of Service, specifically the use of 3rd party tools or proxies to access Antigravity resources and quotas". Bans also blocked Gemini CLI and Code Assist. Automated unban; second violation is permanent. "Using third-party software, tools, or services to harvest or piggyback on Gemini CLI's OAuth authentication … is a direct violation." | primary (Google repo, staff-run) | `https://github.com/google-gemini/gemini-cli/discussions/20632`                                                                   |
| 2026-03-12 | `pradeepkuppala`, forum account flagged `staff` and `admin`, pinned post | Remediation form; "un-banning every single user affected by the initial wave of ToS bans". "using third-party tools with your Antigravity login remains against our terms." No tool is named.                                                                                                                                                                                                                   | primary (Google forum, staff)    | `https://discuss.ai.google.dev/t/update-on-antigravity-tos-ban/131424`                                                            |
| 2026-03-12 | A banned user                                                            | Appeal after using the `opencode-antigravity-auth` plugin with OpenCode. This is the OpenCode ban: a community OAuth plugin, not OpenCode itself.                                                                                                                                                                                                                                                               | secondary (user report)          | `https://discuss.ai.google.dev/t/account-banned-after-using-opencode-oauth-plugin-appeal-request/130898`                          |
| 2026-11-28 | `@NewsFromGoogle` on X (via InfoWorld)                                   | The viral suspension "was not the result of Antigravity or Gemini usage"; automated hijack and abuse systems.                                                                                                                                                                                                                                                                                                   | secondary (press quoting Google) | `https://www.infoworld.com/article/4255695/google-limits-antigravity-bans-to-the-coding-tool-spells-out-banned-agent-setups.html` |

**Not verified (G).**

- The forum thread `…/tos-clarification-is-t3-code-official-antigravity-acp-agent-permitted-under-the-antigravity-terms-of-service/192027`
  has replies of 2026-10-26 and 2026-11-02 saying a third-party ACP client that launches the official unmodified
  `antigravity-acp` binary and signs in with its native `oauth-personal` flow "for single-user interactive development"
  is permitted. **G:** the forum data marks those accounts as ordinary users (`staff: false`), not Google staff, and they
  predate the 2026-11-28 rewrite. They agree with the new text; they do not add to it.
- A reply of 2026-11-20 in the OpenCode thread (`…/202970`) says wrapping `agy acp` inside an outer harness that injects
  "system instructions, serialized tool definitions, replayed cross-model context, or automated loops" is "not
  permitted on oauth-personal". **G:** same account type (not staff); an ACP-client maintainer asked on 2026-11-23
  where that boundary is written, and the thread shows no answer. Neither the old nor the new terms contain it. Treat it
  as a risk signal about automated loops, not as policy.
- Whether Google enforces "supported interfaces" mechanically (for example by checking the binary) is **G**: no
  primary source says.
- The Gemini CLI plugin path (API key only) is unaffected: Google's FAQ names a Gemini API key from Google AI Studio as
  the route for third-party agents.

**What this means for Ferretry.** Permitted: the ferret-tail launches the official `agy acp` and relays JSON-RPC for a
human-driven session, and `agy` signs itself in (§10). Prohibited: reading, copying or forwarding the OAuth token,
pooling several people's logins, or using `agy` as a raw model behind Ferretry's own agent loop. The grey zone is a
Ferretry-run automated loop (a sub-ferret fleet) on a personal plan: the text allows "calling it as a tool or subagent
from another harness", the unofficial forum reply does not. **So, as the owner decided (A662):** Antigravity is allowed
over ACP (interactive, per clause 6) **and** typed in tmux; **automated loops on a personal plan stay off, on both
channels,** until Google says otherwise in writing. A human prompt, a person's own queued message and a ferret's
reply to a person are interactive; a Ferretry-started loop of sends with no person in it is not. The gate is a PR 14
check on the Antigravity runtime's login kind (personal plan vs API key or Enterprise, which are unaffected; G); spike
S6 should re-fetch the terms and record the date.

---

## 7. Watching: listen, do not look

**Problem.** Looking at a screen to learn state is slow, racy and costs a process spawn per look. Today the pane is
captured every 2 s while it draws, for every working ferret, on the main thread.

**Rule.** When a ferret's runtime uses a protocol Channel, its ferret-tail learns everything from events the harness
pushes; a pane look is a health check. A typed ferret (Claude and Kimi by default, and **any harness whose runtime says
`channel: typed`**) keeps today's looks, because its screen is the only place a Turn's live state shows, and its Records
come from the transcript by offset (or, with no transcript, from the looks alone; Antigravity). The status line names
the Channel and the source of Records, so a lossy typed ferret is never mistaken for a proven one.

```mermaid
flowchart TB
  P["Protocol events<br/>(push)"] -- primary --> R["Translator"]
  J["Out journal<br/>(after restart)"] --> R
  T["Transcript via Tap<br/>(1 s, by offset)"] -- "Records, Proof" --> R
  C["tmux %output"] -- "wake a look" --> L["Pane look"]
  L -- "typed: Turn;<br/>protocol: health" --> R
  R --> U[("Unified<br/>Conversation")]
```

| Source                      | Role                                                            | Rate                                                                                                             |
| --------------------------- | --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Protocol events             | **Primary** for Turn, Partial, tools, approvals, usage          | push; zero polling                                                                                               |
| Out journal                 | the same events, durable; replayed after any restart            | read by offset on demand                                                                                         |
| Transcript (Tap)            | Records for typed ferrets; Proof for every harness that has one | 1 s, as today (ruled design: kept); a file watcher may wake it early, never replaces it                          |
| tmux control mode `%output` | "the pane changed": wakes a look only when needed               | push; the control-mode client exists (`packages/plugins/terminals/daemon/adapters/tmux/control-tmux-process.ts`) |
| Pane look                   | Turn for typed ferrets; health for protocol ferrets             | typed: today's 2 s drawing / 10 s quiet; protocol: 30 s (G)                                                      |

Effect on protocol ferrets: about **28 fewer `capture-pane` runs per minute** each (C: 30/min → 2/min). The turn-watch
fold moves off the main thread into the ferret-tail's Translator (the pane capture itself stays a Terminals call).

**Health is judged, not assumed.** Each Channel keeps `state`, `since`, `lastEventAt`, `lastProofAt`, restarts, the last
error code (never text) and the last 50 sends (success, fallbacks, unconfirmed, p50/p95 send→Proof). A protocol Channel
goes `degraded` when it is silent during a working Turn while the pane changes, and `down` on socket close, child exit or
a schema mismatch. `fy tail status <ferret>` and `GET /v1/ferrets/:id/tail` show the same object under the ferret's own
read guard:

```text
byran · Codex · app-server                                           overall: ok
  app-server  up      2 h 13 m · last event 0.4 s ago
  pane        up      codex --remote (fy attach byran opens it)
  transcript  up      proved · last record 0.9 s ago
  turn        working 34 s · tool shell running 12 s
  sends       s_81 acked over app-server · s_82 waiting (busy)
  last 24 h   0 typed fallbacks · 1 tail host restart (rebuilt in 0.2 s)
```

---

## 8. Sends exactly once

**Problem.** A message must reach the harness once, even when a Channel fails half-way, the daemon restarts, or the
link drops. Revision 1's rules stand; the Channel orders follow §5.

### 8.1 Send port (interface)

```mermaid
sequenceDiagram
  participant M as Mailbox (main)
  participant F as Ferret-tail
  participant H as Harness
  M->>M: write Attempt prepared (disk first)
  M->>F: deliver(send, attempt n, channel)
  F->>H: bytes on the Channel
  F-->>M: attempt-settled (acked / refused / unknown)
  H->>H: transcript shows it
  F-->>M: proof(send)
```

### 8.2 The Send aggregate (root `Send`, owned by Mailbox)

```text
AttemptRecord: { n, channel, key?, phase, at }
SendPrincipal: { id, record: SendRecord, attempts: AttemptRecord[] }
```

`key` is the id the harness carries for us: the Codex `turn/start` turn id (D), the ACP JSON-RPC request id (D), the
Claude stream child's user message `uuid` (option only; G until spike S3).

```mermaid
stateDiagram-v2
  [*] --> prepared
  prepared --> handed
  handed --> acked
  handed --> refused
  handed --> unknown
  acked --> proven
  acked --> unconfirmed
  unknown --> acked
  unknown --> refused
  unknown --> unconfirmed
  refused --> [*]
```

| #   | Invariant                                                                                                                                                                                                                                                                                                                          |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S-1 | **At most one open Attempt per Send.** A new Attempt starts only by settling the old one, in one write.                                                                                                                                                                                                                            |
| S-2 | **Write-ahead.** `prepared` is on disk before any byte leaves.                                                                                                                                                                                                                                                                     |
| S-3 | **One result per Attempt:** `refused` (provably nothing left), `acked` (the Channel's acknowledgement, §5.3), or `unknown`.                                                                                                                                                                                                        |
| S-4 | **`refused` → next Channel**, same Send.                                                                                                                                                                                                                                                                                           |
| S-5 | **`acked` → never sent again, anywhere.** No Proof in the window → `unconfirmed`; the person decides.                                                                                                                                                                                                                              |
| S-6 | **`unknown` → look for evidence, never guess.** Codex `thread/turns/list`; the Out journal echo (ACP, Claude option); the transcript; the Unified Conversation. Found → `acked`. Proven absent (the reader covers the time since `prepared`, and the child is gone or provably idle) → `refused`. Else `unconfirmed`.              |
| S-7 | **Typing is the last Channel** and keeps every check it has today: empty composer, no dialog, not compacting, Proof by reading.                                                                                                                                                                                                    |
| S-8 | **Channel order comes from the runtime's `channel` (§5.2), §5.1 and Channel health.** Default: Claude and Kimi `mcp-channel → typed`; Codex `app-server → codex-queue → typed`; ACP agents `acp → typed` where the agent has a TUI. `channel: typed` makes the order just `typed` (Claude: `mcp-channel → typed`) for any harness. |

**Why exactly-once holds:** a Send reaches a second Channel only through S-4 or S-6's "proven absent", and both mean the
first Channel provably did not take it. Every other doubt stops at `unconfirmed`.

---

## 9. The Tail log: append-only, rotated, no read amplification

**Problem.** The owner: "it can have an AOF and file rotation (so that it has no read amp etc)". Today a growing
transcript is re-read from byte 0 in several places ([Never block](never-block.md) §4, pattern 3), so the cost of a read
grows with the file: that is read amplification.

**Design.** Each ferret-tail writes its Records to its own append-only file, cut into segments. Nothing is rewritten. A
reader finds its place through a small in-memory index and reads one window.

```mermaid
flowchart TB
  U["Unified<br/>Conversation"] -- "append (batched)" --> A["Active segment<br/>seg-000007.aof"]
  A -- "16 MiB or 24 h:<br/>seal" --> S["Sealed segments<br/>+ .idx files"]
  U -- "every 30 s<br/>and at Turn end" --> C["checkpoint.json"]
  R["Reader: seq N"] --> I["Sparse index<br/>(in memory)"]
  I -- "one pread" --> S
```

| Piece         | Shape (sizes G)                                                                                                                                                                                                                                                   |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Folder        | `state/tails/<ferret>/` in the Tail host's own state, `0700`                                                                                                                                                                                                      |
| Record frame  | `[length u32][crc32 u32][seq u64][JSON bytes]`: a torn last frame is found by its CRC and cut                                                                                                                                                                     |
| Segment       | `seg-<n>.aof`, sealed at **16 MiB** or **24 h**. Sealed segments never change                                                                                                                                                                                     |
| Segment index | `seg-<n>.idx`, written at seal: one `(seq, offset)` entry per 64 Records. The active segment's index is kept in memory                                                                                                                                            |
| Checkpoint    | `checkpoint.json`, replaced atomically (write, `fsync`, rename) every 30 s when dirty and at every Turn end: `tailId`, last `seq` and offset, every Source cursor (transcript token and offset, Out journal offset, Codex thread and last turn id), the Registers |
| Writes        | grouped: one `write` per 50 ms or 64 KiB; `fdatasync` at Turn end, at seal and at checkpoint                                                                                                                                                                      |
| Hot window    | the newest 2,000 Records or 4 MiB, whichever is smaller, held in memory; older Records are read from disk                                                                                                                                                         |
| Retention     | kept while the ferret is on record; deleted with it by the existing sweep. Past 256 MiB per ferret the oldest sealed segments go, and a read there answers `gap` with a pointer to the harness's own transcript                                                   |

**Why there is no read amplification.**

- A read of "Records from seq N" is a binary search of the in-memory index (one entry per 64 Records: a 256 MiB log at
  ~1 KiB per Record is ~4,000 entries, about 100 KB, C) and **one `pread`** of at most 64 Records or one page (50 Records,
  256 KiB, owner's Q7).
- Writes are sequential appends. No compaction, no rewrite, no merge: Records never change after they are written.
- Rotation deletes whole sealed segments; a delete never touches a live segment.

**Crash safety.** On start a ferret-tail reads its checkpoint, then scans the active segment forward **from the
checkpoint offset only** (at most 30 s of appends), checks each frame's CRC and cuts a torn tail. Records written after
the last `fdatasync` and lost to a power cut are rebuilt from the Source cursors in the checkpoint: the Translator
re-reads the harness output from there and T2 drops what is already in the log.

---

## 10. Restart survival

**Problem.** A protocol child whose pipes are held by the daemon dies with the daemon (R1, §3). A ferret's state must
survive a daemon update, a Tail host crash and a phone that was away.

**Design.** Nothing a ferret needs lives in a Ferretry process.

- **Harnesses** already run in tmux panes in their own slice, and the tmux server survives a daemon restart (§3).
- **Protocol children** run in a window of the ferret's own tmux session, on **pane-held pipes**:

  ```sh
  sh -c 'exec 3<>"$DIR/in"; exec <harness argv> <&3 >>"$DIR/out.jsonl" 2>>"$DIR/err.log"'
  ```

  `$DIR` is the ferret's `0700` I/O folder in the Tail host's state. `in` is a FIFO the child opens **read-write**, so it
  holds a writer itself and never reads EOF when a Ferretry process goes (Linux known; macOS is spike S1). The child is
  launched through the same per-ferret scope wrapper as the harness, so it shares the ferret's memory allowance.

- **Codex** needs no FIFO: its app-server is the long-lived process in the window, on a unix socket in `$DIR`; a new Tail
  host reconnects and calls `thread/resume`.
- **The Unified Conversation** is rebuilt from its Tail log (§9) and the Source cursors, then continues.

```mermaid
sequenceDiagram
  participant S as Tail supervisor (main)
  participant T as Tail host
  participant H as Harness + child (tmux)
  Note over S,T: daemon update: both restart
  H->>H: keeps working, appends files
  S->>T: start (new boot id)
  T->>T: load checkpoint, scan to the end
  T->>H: reopen FIFO / socket, read from cursors
  T-->>S: ready: Attempts in doubt
  S->>S: settle them by S-6
```

| What restarts                        | What happens                                                                                                                                                                                                                  |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The **daemon** (update, crash)       | The Tail host sees the Process bus close, flushes and exits. The new daemon starts a new Tail host. Every ferret-tail reloads; open Attempts become `unknown` and settle by S-6; approvals found in the log are raised again. |
| The **Tail host** alone (crash, cap) | The Tail supervisor restarts it (1 s, 2 s, 4 s … at most 30 s, G). Devices see a new Register `boot` and get Register snapshots; the Record log resumes exactly by `seq`. No harness is touched.                              |
| **tmux** itself (reboot, kill)       | Only then does a ferret's process die: the old path runs (resume), and `RESTART_CUT_OFF` is written only when the log shows a Turn that started and never ended.                                                              |

**Why not one keeper process per ferret?** Measured: a minimal compiled Bun keeper costs **71 MB RSS, 46–47 MB PSS**
each (M, 3 instances): ten ferrets ≈ 470 MB (C). Pane-held pipes cost 0 MB per ferret, and the one Tail host costs about
one keeper for all ferrets. ACP's boot-time reap is **deleted** once pane-held pipes are the only path.

---

## 11. Sync: join and resume by Version (mosh-style)

**Problem.** The owner: "the unified memory version allow us to quickly stream and reply back when clients join etc
(versioned etc so we can use the mosh thing, no?)". **Yes.** The Unified Conversation is versioned, so a client that
joins or returns gets only the difference, on any carrier.

### 11.1 What mosh actually buys (D, Winstein & Balakrishnan, USENIX ATC 2012, and mosh's source)

- **Latest state, not a byte stream.** Each datagram is "an idempotent … 'diff' between a numbered source and target
  state"; "it is not required to send every octet it receives."
- **Pacing** `SEND_INTERVAL_MIN = 20 ms`, `SEND_INTERVAL_MAX = 250 ms`, `ACK_DELAY = 100 ms`; retransmit floor **50 ms
  instead of 1 s**.
- **Measured in the paper:** at 29 % loss each way, with no prediction, SSH mean **16.8 s** vs mosh **0.329 s**.

The wins come from latest-state Diffs, pacing and fast repair: **ideas that port to any carrier** (G), not from UDP alone.

### 11.2 Carriers (iOS Safari decides: the owner is on a phone)

| Carrier                                                             | iOS Safari                                        | Our server side                                                                | Verdict                                                                    |
| ------------------------------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| WebSocket over TCP (today: direct, relay, tunnel)                   | yes                                               | Bun, today                                                                     | **Keep.** Carries Device Sync                                              |
| WebRTC data channel, reliable (today, §16)                          | yes (D)                                           | `node-datachannel`, embedded (D)                                               | **Keep.** Carries Device Sync when it wins the walk                        |
| WebRTC data channel, unreliable (`ordered:false, maxRetransmits:0`) | yes; Safari 26.4 fixed checks on these fields (D) | `node-datachannel`: spike S5                                                   | **Live lane: not yet (owner, Q2).** Built only if rig row H14 shows ≥ 30 % |
| WebTransport (QUIC streams + datagrams)                             | since Safari 26.4, 2026-03-24 (D)                 | Bun: no WebTransport, HTTP/3 "highly experimental" (D, Bun 1.3.14)             | **Not now** (open Q3-C)                                                    |
| WebSocket over HTTP/3 (RFC 9220)                                    | no browser ships it (S)                           | Bun `server.upgrade()` refuses over h3 (D)                                     | No                                                                         |
| QUIC through the Cloudflare relay                                   | browser→edge HTTP/3 yes                           | edge→origin is TCP: "HTTP/3 connection to the origin is not yet supported" (D) | No gain                                                                    |

Two facts matter more than the carrier: **iOS suspends a backgrounded PWA** in ~10–32 s, killing every carrier, UDP
included (S, WebKit bug 308073), so **fast resume by Version** wins; and **peer-to-peer often fails on mobile networks**
without TURN (S). Ferretry has no TURN (D).

### 11.3 Why today fails on profile B (C)

- TCP ceiling (Mathis, MSS/RTT × 1.22/√p): A ≈ **103 kbit/s** of 256; B ≈ **22.5 kbit/s** of 64.
- A 100 KB re-read is ~69 segments; P(no stall at 10 % loss) = 0.9^69 ≈ **0.07 %**. Today every new chat line triggers
  such a read.
- Opening a session costs 4–5 round trips: B ≈ 8–10 s against the 10 s pre-credential bound (D), and a cold open starts
  ≥ 3 sessions. That matches "B never opens" (M).
- Streaming reply text at one frame per 250 ms ≈ ~200 B/frame ≈ **6.4 kbit/s**: 10 % of B (C from a G token rate).

**Conclusion:** on B the first problems are session count, handshakes and big re-reads. Fixing them is carrier-independent.

### 11.4 Tail Sync (interface: ferret-tail → daemon)

| Object        | Version                   | How it moves                                                                       |
| ------------- | ------------------------- | ---------------------------------------------------------------------------------- |
| Record log    | `(tailId, seq)`           | `append` of whole Records from the client's `seq`. Durable: survives every restart |
| each Register | `(boot, n)`               | `patch` from the acked `n`, or `snap` on a new `boot`                              |
| `partial`     | `(recordId, char offset)` | `text` suffix from the client's offset                                             |

The daemon holds one Tail Sync subscription per ferret that at least one device watches, and keeps a **Sync mirror**
for it: the newest Registers and the last 256 Records (G). Each device's acked Versions live in its Device Sync session.
A device behind the mirror's window gets the missing Records paged from the Tail log (one `pread`, §9), at most 50 per
frame burst; anything bigger becomes a `gap` the device reads by page.

### 11.5 Device Sync (interface: daemon → device, `/v1/sync`)

One §14 stream session per (device, daemon): "one job" under §14's rule. Bulk reads (history pages, attachments) stay on
request sessions. Messages ride today's sealed `data` records:

| Direction       | `t`      | Meaning                                                                        |
| --------------- | -------- | ------------------------------------------------------------------------------ |
| device → daemon | `sub`    | Subscribe; per object what the device has: `{tailId, seq}` or `{boot, n}`      |
| device → daemon | `unsub`  | Stop following                                                                 |
| device → daemon | `ack`    | Applied up to this Version; ≤ 100 ms after a change, piggybacked when possible |
| daemon → device | `snap`   | Whole object at a Version (first time, new `boot`, base too old)               |
| daemon → device | `patch`  | Register Diff from the acked Version to now                                    |
| daemon → device | `append` | Whole Records from the device's `seq` up                                       |
| daemon → device | `text`   | Partial suffix `{id, from, to, text}`                                          |
| daemon → device | `gap`    | Records skipped on purpose (too big for the link); readable by page            |
| daemon → device | `gone`   | Object no longer readable (grant changed, ferret deleted)                      |
| daemon → device | `idle`   | Quiet, not dead, every 30 s                                                    |

```mermaid
sequenceDiagram
  participant P as Phone
  participant D as Daemon
  participant T as Ferret-tail
  P->>D: sub {log: seq 412, turn: (b7, 41)}
  D->>T: (mirror cold) sub
  T-->>D: append 413..420, turn 44
  D-->>P: append 413..420, patch turn 41→44
  Note over P,D: phone suspends 40 s
  P->>D: reopen, sub {log: 420, turn: (b7, 44)}
  D-->>P: append 421..433, patch turn 44→47
```

**Sending rules (mosh ideas):** the Frame clock `clamp(SRTT/2, 20 ms, 250 ms)` from the session's own ping/pong; Diff
from the _acked_ Version, so a backlog collapses into one Diff; when `bufferedBytes` > 16 KiB (G) send only the newest
Partial and Registers, and Records wait or become a `gap`; priority inside a frame: Send receipts and approvals → Turn →
Partial → Records → agenda. **No compression** (masked text next to attacker-chosen text: §14's BREACH rule, D).

**Later, only if measured (owner Q2: not yet).** When Device Sync runs on WebRTC, a second channel `{ordered: false,
maxRetransmits: 0}` could carry only small Registers as self-contained datagrams ≤ 1,100 B. It needs a new frame kind,
its own key labels and nonce prefix, a 64-entry replay window and a relay-protocol change, so it waits for rig row H14.

### 11.6 The phone side

- **One store** mirrors subscribed objects into IndexedDB. Screens read the store. The 3 s chat poll and "re-read the
  tail on every change" are **deleted** for screens on Device Sync (an old tab hits the existing version-skew reload; no
  dual path).
- **Local echo:** the device outbox row is the bubble on tap
  ([#2777](https://github.com/kirinnee/ferretry/pull/2777)); approvals, stop and agenda answers work the same way, each
  keyed by request id until the synced object shows it.
- **Streaming text:** `partial` grows as the last bubble (protocol ferrets); the Record with the same id replaces it.
- **Resume:** on `visibilitychange`, `online` or a network change, reopen and `sub` with the saved Versions. Show "As of
  3:42 PM" (PST) only when older than ~10 s (G). Web Push stays the only wake-up for a suspended iPhone.

---

## 12. Records feed: how indexes learn

**Problem.** The conversation index, Usage and the Warden each re-read transcripts today to find out what changed
([Never block](never-block.md) §4).

**Design.** After each batch is in the Tail log, the ferret-tail publishes one **`records-appended`** event over the
Process bus, and the daemon passes it to the kernel event bus (coalesced per subscriber). It carries ids and small
digests, never the text:

```text
records-appended { ferret, tailId, fromSeq, toSeq, segment, fromOffset, toOffset,
                   kinds, title?, lastAt, turnsEnded, usage? }
```

```mermaid
flowchart TB
  FT["Ferret-tail"] -- "records-appended" --> D["Daemon<br/>event bus"]
  D --> CI["Conversation index<br/>(Work host)"]
  D --> US["Usage fold<br/>(Work host)"]
  D --> WD["Warden<br/>(main)"]
  CI -. "text for search:<br/>pread the segment" .-> L[("Tail log")]
```

- Titles, latest time, turn counts and spend come **in the event**: most consumers read nothing.
- Search needs the text: the conversation index reads `[fromOffset, toOffset)` of the named segment, read-only, on the
  Work host. It never parses a harness transcript for a ferret Ferretry runs.
- Usage counts each Turn's `usage` from its end Record, so the whole file is always counted
  ([Never block](never-block.md) §4.2, slip A9, is fixed by construction).
- Conversations Ferretry never ran (the **resting set**) are still found by Never block's paced backstop sweep.

---

## 13. Hand-off ("open in terminal")

- **Codex:** no Hand-off. The TUI and the client share the thread (M). Approvals go to every client; the first answer
  wins and `serverRequest/resolved` tells the other (D). The unix/WS transport is "experimental and unsupported" (D):
  the schema is pinned per Codex version (T6).
- **Any harness on `channel: typed`** (Claude and Kimi by default): nothing to hand off. The pane is the real TUI. The runtime's `channel` decides the **launch**; a Hand-off is the live, one-ferret move between the two (below).
- **Claude typed (default):** nothing to hand off. The pane is the real Claude.
- **Claude stream option:** (1) wait for the Turn to end or ask to interrupt; (2) stop the stream child and prove it
  exited; (3) `claude --resume <id>` in the pane; sends go `mcp-channel → typed`. "Back to stream" reverses it. Claude
  cannot share one live session between its screen and a protocol client: "If you resume the same session in two
  terminals … messages from one of them can be missing" (D). One lock per ferret makes it one writer at a time.
- **ACP agents (Antigravity, Copilot, Kiro, OpenCode):** hand-off to the agent's own TUI where it has a resume flag
  (per agent, G; Antigravity spike S6); else the pane shows a **live view**, a slim viewer that draws the Unified
  Conversation, started only while someone is attached.

```mermaid
stateDiagram-v2
  [*] --> protocol
  protocol --> stopping: open in terminal
  stopping --> tui: child exited (proven)
  tui --> stopping2: back to protocol
  stopping2 --> protocol: TUI exited (proven)
```

---

## 14. Security

- **The Tail host holds no root.** Harness-written files are read by Taps on the daemon's main thread through the fence;
  the Tail host gets bytes. Its own grant is its state folder (`state/tails/`) and the sockets and FIFOs inside it. Its
  environment is empty except what its own children need (G; security review on PR 3).
- **Masking happens once, at translate time** (T4), before anything enters the Unified Conversation, the Tail log, the
  Records feed or Sync. Partial holds back `L − 1` characters. The Tail host never receives secret values: it receives
  the redaction **fingerprint set** ([Component map](component-map.md) §7).
- **Device Sync** is an ordinary §14 session: same handshake, pinned fingerprint, device proof, lease, AES-256-GCM records
  and sequence rules. A relay sees only sizes and timing (`docs/relay-protocol.md` §10). **Per-object authorization**
  maps each object to the guard of the route it replaces, checked at `sub`, on lease renewal and on a grant change; a
  lost grant answers `gone`.
- **The Process bus** is a unix socket in a `0700` folder, peer uid checked on accept (G), framed and length-capped.
- **Pane-held pipes and the Tail log:** `0700` folders, owner-only files. They hold what the transcript already holds,
  masked.
- **Codex socket:** its parent folder must be `0700` or the app-server refuses to start (M). Terms: own local use only.
- **Sign-ins never pass through Ferretry:** Codex, Claude and `agy` sign in through their own flows and keep their own
  tokens ([harness login](harness-login.md)). The `ANTHROPIC_API_KEY` scrub (§5.4) is mandatory for the Claude option.
- **Pairing is untouched:** it never crosses WebRTC or Device Sync ([Pairing](../pairing.md)).

---

## 15. Proof plan and PR plan

### 15.1 Rig rows

Rig: `packages/app/tests/realworld/bad-network/` and `scripts/test/shaper/`, with test-only fake harnesses (a fake Claude
transcript writer, a fake Codex app-server on a unix socket, a fake ACP agent; no model calls), and a 30 s page freeze to
mimic iOS suspend. Real CLIs get one manual smoke with one tiny prompt on a personal login. Five runs each, median and
worst, on **clean / A (800 ms, 256 kbit/s, 3 %) / B (2 s, 64 kbit/s, 10 %)**. BEFORE runs on the base first. Every cell
ends as (M) or "failed (reason)".

| Row | What                                                                   | Target clean / A / B (G)                            | Before                    |
| --- | ---------------------------------------------------------------------- | --------------------------------------------------- | ------------------------- |
| H1  | tap → bubble                                                           | < 50 ms everywhere                                  | up to ~1 s on A/B (C)     |
| H2  | tap → "on the machine"                                                 | < 0.1 s / < 1.5 s / < 4 s                           | POST may wait 20 s (D)    |
| H3  | tap → proven in transcript                                             | < 1 s / < 3 s / < 6 s                               | measure                   |
| H4  | first reply token → phone (protocol ferrets)                           | < 0.3 s / < 1.2 s / < 3 s                           | impossible today          |
| H5  | finished Record → phone (every ferret, typed included)                 | < 1.3 s / < 2.5 s / < 4 s (the 1 s Tap included)    | ~0.7 s / ~5 s / ~16 s (C) |
| H6  | bytes daemon → phone, 60 s reply at 40 tok/s                           | ≤ 1.3 × text + framing                              | ~tail size per line (C)   |
| H7  | 30 s blackout mid-reply → caught up; resent ÷ missed                   | < 1 s / < 4 s / < 10 s; ≤ 1.2                       | measure                   |
| H8  | page frozen 30 s → caught up                                           | as H7                                               | measure                   |
| H9  | cold open → readable ferret status                                     | < 1.5 s / < 15 s / **< 40 s**                       | B never (M)               |
| H10 | sessions per cold open / per reconnect                                 | 2 / 1                                               | ≥ 3 (D)                   |
| H11 | daemon restart mid-Turn: Records lost / Sends duplicated / child alive | 0 / 0 / yes                                         | ACP child killed (D)      |
| H12 | 200 Sends, faults injected at random points                            | 0 duplicates; 0 lost (doubt = unconfirmed)          | measure                   |
| H13 | CPU: daemon main ms/s per streaming ferret; Tail host ms/s; phone      | < 2 ms/s main; < 10 ms/s Tail host; < 30 ms/s phone | measure                   |
| H14 | live lane on vs off, H4/H5 p95 on B (only if Q2 changes)               | ≥ 30 % cut, or the lane is not built                | —                         |
| H15 | Tail host killed with 40 ferrets: time to every ferret-tail serving    | < 1 s (G)                                           | —                         |
| H16 | Tail log: read of 50 Records at seq 1 of a 256 MiB log                 | one `pread`, < 1 ms; bytes read ≤ 256 KiB           | —                         |

### 15.2 PRs

Sizes are lines including tests (**G**). One PR = one folder unless marked (listed under `## Outside files`). Kernel
changes need the lead's yes ([spine](../rebuild/spine.md)).

| #   | PR                                                                                                                                                                                                                                                                           | Home                              | Size (G)                                                  | Proves                                                                                              | Needs         | Security review |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | --------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ------------- | --------------- | --- | ----- |
| S   | Spikes, no product code: S1 pane-held pipes (Linux + macOS); S2 Codex own app-server + `--remote` TUI + approvals + reconnect; S4 Tail host cost (PSS), Process bus round trip, rebuild time at 40 ferrets; S6 `agy acp` 1.5.24 with a personal sign-in (no-TTY bug, resume) | sandbox                           | —                                                         | the G's here                                                                                        | —             | no              |
| 1   | `test(app): ferret-tail rows H1–H16, BEFORE`                                                                                                                                                                                                                                 | rig                               | 1,000                                                     | BEFORE numbers                                                                                      | —             | no              |
| 2   | forward transcript read with whole-record `end`, **in flight as [#2778](https://github.com/kirinnee/ferretry/pull/2778)**                                                                                                                                                    | `plugins/conversation`            | 600                                                       | as planned there                                                                                    | —             | **yes**         |
| 3   | `feat(kernel): hosted processes (fyd tails, fyd work), the Process bus, slice launch`                                                                                                                                                                                        | `core/kernel` (spine: lead's yes) | 1,500                                                     | [Component map](component-map.md) §10 P-1                                                           | S4            | **yes**         |
| 4   | `feat(ferrets): ferret-tail core: Unified Conversation, Translator port, Tail log, Tail Sync, Tail supervisor, Taps`                                                                                                                                                         | `core/ferrets`                    | 2,200                                                     | H15, H16; crash safety; T2 dedupe                                                                   | 3             | **yes**         |
| 5   | `feat(claude-code): Translator (transcript + pane); typed and MCP channel unchanged`                                                                                                                                                                                         | `plugins/claude-code`             | 900                                                       | fixtures per Claude version; Turn parity with today's watch                                         | 4             | light           |
| 6   | `feat(codex): rollout Translator`                                                                                                                                                                                                                                            | `plugins/codex`                   | 600                                                       | fixtures                                                                                            | 4             | light           |
| 7   | `feat(kernel): Device Sync stream` + `docs/relay-protocol.md` §14 text                                                                                                                                                                                                       | `core/kernel` (spine: lead's yes) | 1,500                                                     | resume after drop; skip-stale; per-object guard                                                     | 4             | **yes**         |
| 8   | `feat(app): sync store, resume by Version, local echo for approvals and stop`                                                                                                                                                                                                | `packages/app`                    | 1,200                                                     | H5, H7, H8                                                                                          | 7             | light           |
| 9   | `feat(conversation): chat views read the Unified Conversation; tail re-reads deleted`                                                                                                                                                                                        | `plugins/conversation`            | 900                                                       | no duplicate rows; `gap`                                                                            | 4, 7          | **yes**         |
| 10  | `feat(mailbox): Attempt ledger, S-1…S-8 over the Send port`                                                                                                                                                                                                                  | `core/mailbox`                    | 900                                                       | H12; each invariant red → green                                                                     | 4             | **yes**         |
| 11  | `feat(terminals): pane-held pipes`                                                                                                                                                                                                                                           | `plugins/terminals`               | 700                                                       | reattach after kill; no EOF; offsets                                                                | S1            | **yes**         |
| 12  | `feat(codex): app-server Channel and events; the TUI shares the thread`                                                                                                                                                                                                      | `plugins/codex`                   | 1,400                                                     | H4 for Codex; approvals both ways; schema mismatch → typed                                          | 6, 10, 11, S2 | **yes**         |
| 13  | `feat(acp): agents on pane-held pipes (fixes R1); boot reap deleted; dsh typed launch`                                                                                                                                                                                       | `plugins/acp`                     | 700                                                       | H11 for ACP                                                                                         | 11            | light           |
| 14  | `feat(antigravity): agy acp Channel and Translator; typed (pane-look) Translator; no automated loops on a personal plan`                                                                                                                                                     | `plugins/antigravity`             | 1,000                                                     | H4 for Antigravity; first Records ever for it                                                       | 13, S6        | light           |
| 15  | `feat(copilot                                                                                                                                                                                                                                                                | kiro                              | opencode): ACP Channels and the typed launch` (three PRs) | each plugin                                                                                         | 550 each      | H4 each         | 13  | light |
| 16  | `feat(ferrets): the `channel` runtime key (default / typed / protocol), its schema and docs/config-files.md row, the held-on-Claude-and-Kimi rule, launch by channel; fy tail status`                                                                                        | `core/ferrets` + cli slice        | 700                                                       | every harness can be forced typed or protocol; Claude and Kimi never on a protocol unless confirmed | 4             | no              |
| 17  | `feat(ferrets,agenda): fleet rows, status, agenda summary as sync objects`                                                                                                                                                                                                   | ferrets + agenda                  | 900                                                       | H9, H10                                                                                             | 7, 8          | light           |
| 18  | `feat(claude-code): stream option, hand-off, env scrub` — **only if the owner turns the option on (N2)**                                                                                                                                                                     | `plugins/claude-code`             | 1,600                                                     | H4 for Claude; one writer; `ANTHROPIC_API_KEY` scrub                                                | 10, 11, S3    | **yes**         |
| 19  | `test(app): ferret-tail AFTER numbers`                                                                                                                                                                                                                                       | rig                               | 100                                                       | AFTER table                                                                                         | all           | no              |

Total ≈ **20,000 lines over 21 PRs** (G; +1,150 for both channels on every harness: PR 13 +100, PR 14 +300, PR 15 +150 each, PR 16 +300), without the gated live lane. The UDP shaper and live lane (revision 1's PRs 14
and 15, ~1,900 lines) are **not planned** (owner Q2).

```text
Wave 1 (parallel):  S1 S2 S4 S6 · 1 (BEFORE) · 2 (#2778) · 3
Wave 2:             4 → 5, 6 (every ferret has a ferret-tail; typed unchanged)
Wave 3:             7 → 8, 9 (phone sync for every harness) · 10
Wave 4:             11 → 12 (Codex) · 13 → 14 (Antigravity), 15 · 16 (channel key; needs each plugin's typed launch) · 17
Wave 5 (gated):     18 (Claude option, only on the owner's yes) · 19
```

- **Phone:** PRs 7–9 work for every harness, typed included. Line → phone ~5 s → ~2 s on A, ~16 s → ~4 s on B (C).
- **Harness side:** PR 12 (Codex) and 14 (Antigravity): token streaming, exact Turns, approvals from the phone.
- **Reliability:** PRs 11 and 13 (R1).

---

## 16. Decisions

### 16.1 Made by the owner (2026-12-05)

| #   | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                        | Where        |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| Q1  | Revision 1 asked "stream mode by default?" and the owner first said yes; his later, more specific comments win: **Claude and Kimi typed in tmux by default; GLM typed too; stream-json and other protocols stay as per-runtime options.** Every other harness with a protocol uses it by default.                                                                                                                                               | §5           |
| Q2  | **UDP live lane: not yet. Measure first.** Ship Device Sync; build the lane only if rig row H14 shows the slowest-link delays drop by ≥ 30 %.                                                                                                                                                                                                                                                                                                   | §11.2, §11.5 |
| Q5  | **Every harness gets both channels** (A662): "for claude and agv and everything, always allow the tmux version too" and "do tmux and non-tmux for ALL". Typed-in-tmux is always available; the protocol is available wherever one exists; the choice is the per-runtime `channel` key. Defaults unchanged (Claude, Kimi typed; others protocol where it exists). Antigravity is allowed both ways; automated loops on a personal plan stay off. | §5, §6       |

### 16.2 Still open (each with a recommendation)

| #    | Decision                                                                                                                                | Recommendation                                                                                                                                                                                               |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Q3-A | Claude permission prompts (stream option only): the documented `--permission-prompt-tool` MCP tool, or the undocumented `stdio` control | **The documented tool.** It now matters only if the Claude option is turned on (N2).                                                                                                                         |
| Q3-B | Paid TURN ($0.05/GB after 1,000 GB free, D) so WebRTC works behind mobile CGNAT                                                         | **No for now.** Count peer-to-peer success first.                                                                                                                                                            |
| Q3-C | WebTransport (iOS has it since 26.4)                                                                                                    | **Wait** for Bun support; re-check each Bun minor.                                                                                                                                                           |
| Q3-D | Pane-held pipes vs a keeper process per ferret (~47 MB PSS each, M)                                                                     | **Pane-held pipes.** The one Tail host (N1) removes the last reason for a per-ferret keeper.                                                                                                                 |
| Q4   | In what order do harnesses leave typing?                                                                                                | **Codex first** (app-server, PR 12), **then Antigravity** (PR 14: today it has no transcript at all), then Copilot, Kiro, OpenCode. Claude and Kimi stay typed by default (Q1); any runtime can switch (Q5). |

### 16.3 New in this revision

| #   | Decision                                                                                            | Recommendation                                                                                                                                                                                                                                                                                                  |
| --- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| N1  | Where ferret-tails run: one **Tail host** process; threads in the daemon; or one process per ferret | **One Tail host process** in `ferretry_tails.slice`. Threads cannot get their own memory cgroup (cgroup v2's memory controller is per process, not per thread, D), so a leaking tail would grow the daemon. One process per ferret costs ~47 MB PSS each (M). One host costs ~47 MB once (C) and can be capped. |
| N2  | Turning on the Claude stream option for a runtime                                                   | **Off; held for the owner per runtime.** Build PR 18 only when the owner wants token streaming for Claude badly enough to accept the hand-off and the `-p` traps.                                                                                                                                               |
| N3  | Tail log retention per ferret                                                                       | **256 MiB**, oldest sealed segments first; the harness's own transcript stays readable for older history.                                                                                                                                                                                                       |

---

## 17. Risks

| #   | Risk                                                                                  | Mitigation                                                                                                                                                 |
| --- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| K1  | Codex unix/WS transport is "experimental and unsupported"; Codex ships often (D)      | Version-pinned schema; zod at the boundary; mismatch → `degraded` → `codex-queue` → typed                                                                  |
| K2  | Claude's transcript format is "internal" (D)                                          | The Claude Translator's fixtures per Claude version; T6; parity tests against today's turn watch                                                           |
| K3  | `agy` is young (ACP since 1.5.0, a no-TTY headless bug open, S)                       | Spike S6; typed fallback; Channel policy can force typed                                                                                                   |
| K4  | FIFO behaviour on macOS; a partial line if a writer dies mid-write                    | Spike S1; ≤ 60 KiB per write; the reader keeps only whole lines                                                                                            |
| K5  | Partial text could leak a prefix of a secret                                          | T4 hold-back; security review on PR 4                                                                                                                      |
| K6  | One Tail host is one crash domain for every ferret-tail                               | Nothing a ferret needs lives in it (§10); restart rebuilds in < 1 s (H15, G); per-tail queues and windows are bounded so one ferret cannot starve the rest |
| K7  | Two copies of the conversation (the harness transcript and the Tail log) can disagree | The Translator is the only writer of the log; T2 keys by the harness's own ids; the transcript stays the Proof                                             |
| K8  | iOS suspends every carrier                                                            | Resume by Version + Web Push                                                                                                                               |
| K9  | PRs 3 and 7 are spine changes                                                         | Ask the lead before building                                                                                                                               |
| K10 | Terms: Codex own local use; Antigravity no token reuse; Kimi Code interactive only    | Channel policy; never a hosted mode; sign-ins stay inside each harness                                                                                     |
| K11 | A typed harness with no transcript (Antigravity) gives only lossy, pane-look Records  | The status line says so (§7); the protocol stays the default there; `channel: typed` is the owner's explicit choice (Q5)                                   |

---

## 18. Rules this design keeps

- **Docs only now; 5.0 only.** Nothing ships to v4.
- **No harness hooks.** Ferretry reads the harness's own output and talks only through its documented flags and protocols.
- **One feature, one folder.** Each PR is one plugin or core folder; shared files are named under `## Outside files`.
- **No back-compat deadweight.** Replaced paths are deleted in the PR that replaces them: the chat's poll and tail
  re-reads (PR 9), ACP's boot reap (PR 13), the main-thread turn-watch fold (PR 5), the unmounted session worker code
  once the Tail host owns the fold (PR 5).
- **Fact ownership:** the ferret-tail owns the Unified Conversation; the harness owns its transcript; Mailbox owns Sends;
  Terminals owns tmux; Gate owns grants. **Parse at the boundary:** every protocol message is zod-parsed in its plugin.

Every owner comment and where it is answered: [Component map](component-map.md) §9.

## 19. Sources

- Repo: `docs/relay-protocol.md` §3, §7, §10, §14–16; `docs/claude-channel.md`; `docs/message-delivery.md`;
  `docs/rebuild/spine.md`; the files cited in §3.
- Measured matrix (2026-12-04) and desk research on billing and terms (sub-ferrets dia and sherwin), Antigravity
  research (2026-12-05): working notes outside the repo; their numbers and quotes are carried here with their labels.
- Claude: https://code.claude.com/docs/en/headless · https://code.claude.com/docs/en/authentication ·
  https://code.claude.com/docs/en/sessions · https://code.claude.com/docs/en/legal-and-compliance ·
  https://www.anthropic.com/legal/consumer-terms ·
  https://support.claude.com/en/articles/17154008-monthly-api-credits-for-max-ultra-and-team-plans ·
  https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan
- Codex: https://developers.openai.com/codex/app-server · https://learn.chatgpt.com/docs/app-server ·
  https://github.com/openai/codex
- ACP: https://agentclientprotocol.com · https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server ·
  https://kiro.dev/docs/cli/acp/ · https://opencode.ai/docs/acp/
- Antigravity and Gemini: https://github.com/google-gemini/gemini-cli/discussions/27274 ·
  https://geminicli.com/docs/get-started/authentication/ ·
  https://developers.googleblog.com/en/an-important-update-transitioning-gemini-cli-to-antigravity-cli/ ·
  https://antigravity.google/docs/install.md · https://antigravity.google/docs/cli/acp.md ·
  https://antigravity.google/docs/cli/headless.md · https://antigravity.google/terms ·
  https://antigravity.google/docs/faq (D) · https://discuss.ai.google.dev/t/update-on-antigravity-tos-ban/131424 (D) ·
  https://github.com/google-gemini/gemini-cli/discussions/20632 (D) ·
  https://www.infoworld.com/article/4255695/google-limits-antigravity-bans-to-the-coding-tool-spells-out-banned-agent-setups.html (S) ·
  https://www.havoptic.com/releases/antigravity-cli/2026/11 (S) ·
  https://discuss.ai.google.dev/t/tos-clarification-is-t3-code-official-antigravity-acp-agent-permitted-under-the-antigravity-terms-of-service/192027 (S)
- Kimi: https://www.kimi.com/code/docs/en/kimi-code/community-guidelines.html
- mosh: https://www.usenix.org/system/files/conference/atc12/atc12-final32.pdf ·
  https://github.com/mobile-shell/mosh/blob/master/src/network/transportsender.h
- Transport: https://caniuse.com/webtransport · https://webkit.org/blog/17862/webkit-features-for-safari-26-4/ ·
  https://bun.com/blog/bun-v1.3.14 · https://developers.cloudflare.com/speed/optimization/protocol/http3/ ·
  https://developers.cloudflare.com/realtime/turn/faq/ · https://bugs.webkit.org/show_bug.cgi?id=308073
- cgroup v2 (threaded vs domain controllers): https://docs.kernel.org/admin-guide/cgroup-v2.html
- Libraries (adopt vs build): `node-datachannel` (kept), `rfc6902` (drop-in if Registers deepen), Automerge/Yjs/Loro
  (not needed: one writer), `@anthropic-ai/claude-agent-sdk` (not used: we run the owner's own `claude`),
  `@agentclientprotocol/sdk` (keep our codec; use its v1 schema as a test fixture).
