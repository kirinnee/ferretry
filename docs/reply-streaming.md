# Reply streaming

**A harness that can stream its reply shows the reply growing in the chat, and voice speaks finished lines while it
grows.** A harness that cannot stream shows the reply when its transcript has it, as before.

Owner order, 2026-12-17: "those that can stream, should stream".

## Where the words come from

| Harness                     | Source                                                                      | Why                                                                    |
| --------------------------- | --------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| ACP (Ferretry harness, dsh) | the agent's own message chunks, held in memory until the message ends       | native, every chunk                                                    |
| Copilot                     | the `assistant.message_delta` pieces in its `events.jsonl`                  | native, in the file it already writes                                  |
| Claude Code, Codex          | the harness's own reply as its TUI paints it in the pane (a **pane draft**) | their transcript files get a message only when it is finished          |
| Antigravity, Kiro           | none                                                                        | Ferretry reads no transcript for them yet, so there is nothing to grow |

Measured 2026-12-17 with a fake model streaming ~3.7k characters over ~15 s: the Claude Code TUI painted text 0.42 s after
Enter and repainted about every 0.55 s; Codex painted at 0.32 s and repainted about every 0.1 s; both transcript files got
the reply only at ~15 s. Running either harness in a structured streaming mode was rejected: it gives up the interactive
pane, approvals and the queue.

A pane draft is the TUI's rendering, not the model's markdown: hard wraps are re-joined and formatting marks may be gone.
It is only ever shown until the real message replaces it.

## Live or Normal, per runtime

**A runtime's `channel` says whether its ferrets are talked to over the harness's own streaming protocol (Live) or by typing into the pane (Normal).** It is one key in `config/runtimes/<name>.yaml`: `default` (left out), `typed` or `protocol`. The Replies control on Settings › Runtimes › the runtime writes it (`fy runtime set <name> --channel <way>` does the same).

Only a protocol that was **measured to stream** is ever offered. A harness declares that as data (`HarnessFacts.protocol`: kind, `streams`, `typedRoute`, one evidence line); `resolveChannel` (`packages/plugins/runtimes/contract/channel.ts`) is the one place that decides:

| Asked      | The harness's protocol             | Live replies | Runs on                                             |
| ---------- | ---------------------------------- | ------------ | --------------------------------------------------- |
| `typed`    | has a normal route                 | any          | typed                                               |
| `default`  | streams, has a normal route        | on           | protocol                                            |
| `default`  | streams, has a normal route        | off          | typed (nothing would stream)                        |
| `protocol` | streams, has a normal route        | any          | protocol (an explicit ask beats the global switch)  |
| any        | none, or does not stream           | any          | typed; the reason is said when `protocol` was asked |
| any        | the protocol is its **only** route | any          | protocol, never typed                               |

| Harness                              | Protocol            | Streams (measured 2026-12-17)                 | Control shown                                                    |
| ------------------------------------ | ------------------- | --------------------------------------------- | ---------------------------------------------------------------- |
| Codex                                | app-server          | yes: 628 deltas over 16.6 s, first at 126 ms  | Live (default) / Normal                                          |
| Claude Code                          | none                | n/a                                           | one line: shows live text from its screen, nothing to switch     |
| Ferretry harness                     | ACP, the only route | yes: 139 chunks over 14.7 s                   | one line: replies always stream live                             |
| dsh                                  | ACP, the only route | **no**: one chunk, the whole reply at the end | one line: sends its reply when it is finished                    |
| Antigravity, Kiro, OpenCode, Copilot | none declared yet   | not declared                                  | one line: has no live route in Ferretry yet, so it runs normally |

A harness with nothing to switch shows **one plain line and no choice, never a disabled Live**. With the machine's Live replies switch off, Live is held on a Codex runtime that follows the default (and says why); an explicit `protocol` stays chosen. Switching to `protocol` is not a loosening: same login, same spend, same approvals.

**Declared GAP:** the resolver and the control are built; no launch reads the resolved channel yet (the Codex app-server route and the ACP runner choice are later changes), and Live replies reads as on until the streaming plugin provides it to Runtimes. A Codex ferret follows its runtime's channel at every launch; an ACP harness at creation only.

## The wire

`GET /v1/events?sessionId=<id>&draft=1` adds `draft` frames to a session's own stream
(`SessionReplyDraftSchema`, `packages/core/ferrets/contract/view/session-live.ts`):

- `{ kind: 'draft', draft: { sessionId, id, at, from, text } }` — from character `from` on, the draft is `text`. The
  first frame a socket gets for an `id` has `from: 0`. A reader applies it with `applyDraftPiece`; a piece past what it
  holds means it missed one, and it waits for the next `from: 0`.
- `{ kind: 'draft', draft: { sessionId, id, at, end: true } }` — that draft is over.

A draft frame is not a journal event: nothing is stored and nothing replays. At most one burst of frames per 150 ms per
socket. Characters are UTF-16 code units (JavaScript `length`) everywhere:

- **One frame carries at most `SESSION_DRAFT_PIECE_MAX_CHARS` (8 000).** A session stream sends a text frame as one sealed
  record and closes the whole stream on an oversize one, so the daemon splits a longer piece into consecutive pieces.
- **A whole draft holds at most `SESSION_DRAFT_MAX_CHARS` (65 536).** Past it the daemon ends the draft and the final
  message lands as before.
- **`end` goes out once** for the id the socket last got, when the harness has no draft, the id changes or the turn
  stops working.
- **Mask before you cut.** The daemon masks the whole draft with its redaction, then holds back any trailing run that
  could be the start of a secret value until it is complete; at the end it is never sent, because the final message
  carries it, masked. Sending the cut first would hand a reader a secret's prefix before the mask could cover it.
- **Only the reply.** A pane draft carries the reply block the transcript will hold, never other pane content, so a
  device that may read the chat learns nothing it would not read there.

A harness offers drafts through the optional `Harness.replyDraft(ferret, signal)`: the whole draft so far and a stable id,
asked only while a `?draft=1` reader watches a working turn. An ACP source holds back its own runner-only secret values
(an MCP server's env and headers, which the daemon's redaction does not know): a trailing run that may be the start of one is
cut from the draft until the value is whole and masked, while the daemon's hold-back covers the vault's values. Its id names
the agent's life as well as the block, so the first reply after a restart or resume is a new id.

## The chat

The app applies pieces where the socket is (one held text per draft id) and hands the whole text to whatever draws or
reads it, so a reader that joins mid-draft never needs a `from: 0` of its own.

The draft is drawn as the last assistant message until the transcript holds a message that **covers** it: an assistant
message after the turn's last user message whose text, reduced to lowercase letters and digits, starts with the draft's
first 60 such characters. The draft goes in the same render the real message appears, so there is no duplicate, no
flicker and nothing lost. A draft that ended and is never covered (an interrupted turn) goes 10 s after its end or when the
next user message appears.

## Voice

The message that covered a draft carries the draft's row id as its `speechId`, and Voice's reader keys every row by
`speechId ?? id`. So the `<voice>` lines a draft closed are spoken while it grows, and the real message does not speak them
again. The unclosed answer is said once at turn end, as before (`docs/voice/reply-voice.md`).

The machine-side tail speaker (`startTailSpeak`) is still not connected: it needs a tail host that does not exist yet.
While the chat is open, the phone path above speaks the draft.

## Status

Built: the wire contract and the `Harness.replyDraft` member, and the ACP drafts (`AcpApi.draft`, served by the Ferretry
harness and dsh). In flight under &F10067: the daemon's `draft` frames, the
Copilot and pane sources, the chat's draft row and Voice's `speechId`. Each piece corrects this line when it lands.
