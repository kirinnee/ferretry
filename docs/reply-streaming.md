# Reply streaming

**A harness that can stream its reply shows the reply growing in the chat, and voice speaks finished lines while it
grows.** A harness that cannot stream shows the reply when its transcript has it, as before.

Owner order, 2026-12-17: "those that can stream, should stream".

## Where the words come from

| Harness                     | Source                                                                                                                                      | Why                                                                                                                                                                                                                       |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ACP (Ferretry harness, dsh) | the agent's own message chunks, held in memory until the message ends                                                                       | native, every chunk                                                                                                                                                                                                       |
| Antigravity, Kiro           | **opt-in:** ACP chunks when the ferret was created with `acp: true` (`harness-antigravity.yaml` / `harness-kiro.yaml`); **none by default** | the default run is a pane whose conversation Ferretry cannot read, so there is nothing to grow. The ACP route streams like any ACP agent but has not run live (Antigravity: no verified-account run; Kiro: fixtures only) |
| Copilot                     | the `assistant.message_delta` pieces in its `events.jsonl`                                                                                  | native, in the file it already writes                                                                                                                                                                                     |
| Claude Code, Codex          | the harness's own reply as its TUI paints it in the pane (a **pane draft**)                                                                 | their transcript files get a message only when it is finished                                                                                                                                                             |

Measured 2026-12-17 with a fake model streaming ~3.7k characters over ~15 s: the Claude Code TUI painted text 0.42 s after
Enter and repainted about every 0.55 s; Codex painted at 0.32 s and repainted about every 0.1 s; both transcript files got
the reply only at ~15 s. Running either harness in a structured streaming mode was rejected: it gives up the interactive
pane, approvals and the queue.

A pane draft is a masked capture of the ferret's pane (`Runner.replyPane`: the screen and at most 400 lines of scrollback,
held 150 ms so any number of readers cost one capture), read by the harness's own pure parser: the last assistant block after
the last user prompt, never a tool call, with the TUI's hard wraps re-joined where it had to wrap. Anything that is not the
assistant's words is skipped: Claude's tool headings (also wrapped ones and a collapsed or live group's
`(ctrl+o to expand)` row) and status rows; Codex's work cells (a `└` or `│` row, a diff row, an `(+N -M)` edit heading),
an approval overlay (`Would you like to …`, or a choice open in the composer) and the `Worked for` row that ends a turn,
indented or ruled. It is offered only while the turn runs. It is `covered`, and so not offered, once the transcript's newest
assistant text opens with the draft's first 60 letters and digits (a draft shorter than 60 is covered only when it equals
that whole text, so a new short block that merely starts like the landed one is still drafted). Its id is the turn's start
plus how many assistant messages the transcript already holds, so the next block is a new draft. When the turn is not
known (no proved transcript, or its start is outside the tail read) there is no id and no way to tell a landed block from a
new one, so **no draft is offered** and the reply lands as it did before.

A pane draft is the TUI's rendering, not the model's markdown: hard wraps are re-joined and formatting marks may be gone.
It is only ever shown until the real message replaces it.

### Antigravity and Kiro

Both are **opt-in and chosen once per ferret**. `acp: true` (default `false`; turning it on is held for the owner) makes ferrets
CREATED afterwards run on the ACP runner; the choice is the ferret's own `runner` in its record, and every launch, resume, message,
draft and transcript read follows that record, never the live setting. A ferret that started as a pane stays one, and a ferret that
started on ACP stays on ACP, whatever the setting says later.
The one exception is Stop, which Ferrets reads as a property of the harness with no ferret to ask: both harnesses name it for every
ferret, so an ACP ferret keeps its Stop with the setting off, and a default pane ferret now gets Escape while its pane shows work.

**Antigravity** (`agy acp`, F10086): with the route on, it has a chat transcript and, through the same ACP source as dsh, native
streaming, ACP permission prompts and a resume after a relaunch; it loses the tmux terminal (the Console tab reads "Agent process").
**By default it stays the pane route, with no transcript, until two things land:** the app's sign-in is shared into a ferret's
private HOME (shared in place, never copied; an ACP ferret has no terminal to sign in from, so a home with no agy token is refused
at start in one plain sentence), and a verified-account run shows real chunked streaming. Measured on agy 1.5.24 (the pin is 1.5.26):
`initialize` offers `loadSession`, `resume`, `close`, `list`, `fork` and `additionalDirectories`, `session/new` offers `model`,
`thought_level` and `mode` options. **First-text time and chunk cadence were not measured**: the host Google account answered every
prompt with one chunk, "Verification Required", so whether agy sends many chunks per message is still unknown.

**Kiro** has an ACP mode (`kiro-cli acp`, documented at kiro.dev/docs/cli/acp, streaming `agent_message_chunk`, `session/load`,
`session/set_config_option` for `model` and `effortLevel`). It is **untested live**: only run against fixtures (no Kiro is installed
on the machine it was built on), the runner's launch guard cannot pass `--agent-engine=v3` or `--workspace-trust` (so the engine comes
from a `acp.agentEngine` setting and the folder is trusted, Kiro's documented ACP default), and the documented flags post-date the
pinned 3.8.1. Without the opt-in Kiro stays a pane with no readable conversation, so it cannot stream; a pane draft for it would
need a working Kiro TUI to fixture, which is out of scope.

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
first 60 such characters (a draft with fewer than 60 is covered only by a message that reduces to exactly the same text). The draft goes in the same render the real message appears, so there is no duplicate, no
flicker and nothing lost. A draft that ended and is never covered (an interrupted turn) goes 10 s after its end or when the
next user message appears.

## Voice

The message that covered a draft carries the draft's row id as its `speechId`, and Voice's reader keys every row by
`speechId ?? id`. So the `<voice>` lines a draft closed are spoken while it grows, and the real message does not speak them
again. The unclosed answer is said once at turn end, as before (`docs/voice/reply-voice.md`).

The machine-side tail speaker (`startTailSpeak`) is still not connected: it needs a tail host that does not exist yet.
While the chat is open, the phone path above speaks the draft.

## Status

Built: the wire contract and the `Harness.replyDraft` member, the ACP drafts (`AcpApi.draft`, served by the Ferretry
harness and dsh; Antigravity and Kiro only for a ferret created with `acp: true`), and the pane drafts for Claude Code and
Codex (the runner's `replyPane` capture, one pure parser per harness, `replyDraft` in both harnesses). In flight under
&F10067: the daemon's `draft` frames, the Copilot source, the chat's draft row and Voice's `speechId`. Each piece corrects
this line when it lands.
