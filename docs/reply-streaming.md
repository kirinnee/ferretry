# Reply streaming

**A harness that can stream its reply shows the reply growing in the chat, and voice speaks finished lines while it
grows.** A harness that cannot stream shows the reply when its transcript has it, as before.

Owner order, 2026-12-17: "those that can stream, should stream".

## Where the words come from

| Harness                     | Source                                                                                                                                                | Why                                                                                                                                                                                                                    |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ACP (Ferretry harness, dsh) | the agent's own message chunks, held in memory until the message ends                                                                                 | native, every chunk                                                                                                                                                                                                    |
| Antigravity                 | the ACP chunks of `agy acp`, **once an ACP ferret can sign in** (the host login linked in place, not built yet); **a pane with no draft until then**  | agy streams over ACP (agy 1.5.32: 10 chunks about 0.12 s apart on a 15-line reply), but a pane's conversation cannot be read, so a pane has nothing to grow                                                            |
| Kiro                        | **opt-in:** ACP chunks when the ferret was created with `acp: true` (`harness-kiro.yaml`); **none by default**                                        | the default run is a pane whose conversation Ferretry cannot read. The ACP route streams (kiro-cli 3.11.1: 9 chunks about 0.25 s apart on a 15-line reply)                                                             |
| Copilot                     | **ACP chunks** (`copilot --acp`) when its runtime says `channel: protocol`; **by default** the `assistant.message_delta` pieces in its `events.jsonl` | the ACP route streams every delta (575 chunks over 14.8 s, first at 0.06 s, measured), but its GitHub sign-in has never run live, so it is opt-in; the pane route writes the same deltas to the file it already writes |
| Claude Code, Codex          | the harness's own reply as its TUI paints it in the pane (a **pane draft**)                                                                           | their transcript files get a message only when it is finished                                                                                                                                                          |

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

**Antigravity** is chosen once per ferret, from its runtime. A runtime file's `channel` key (`default`, `typed`, `protocol`) is resolved
by the one resolver (`resolveChannel`) when a NEW ferret is created: `protocol` is the ACP runner (`agy acp`, no pane), anything else
a pane. The answer is the ferret's own `runner` in its record, and every later launch, resume, message, draft and transcript read
follows that record, never the live setting: a ferret that started as a pane stays one, and a ferret created on ACP keeps its
runner whatever its runtime says later. An old `acp:` line in `harness-antigravity.yaml` is dropped when the file is read, with no
conversion. The one exception is Stop, which Ferrets reads as a property of the harness with no ferret to ask: Antigravity names it
for every ferret, so an ACP ferret keeps its Stop (`session/cancel`) and a default pane ferret gets Escape while its pane shows work.
Measured live (agy 1.5.32, 2026-12-18): Escape cancels a turn in the pane (`Interrupted · What should Antigravity CLI do instead?`,
back to the idle `>` prompt).

**Measured on agy 1.5.32** (host login, 2026-12-17; one sample each, not a benchmark): `initialize` 0.2 s, `session/new` 1.1 s. A one-word
reply came as 1 chunk (first text 2.4 s after `session/prompt`), a 12-line count as 2 chunks 0.02 s apart, and a 15-line reply as
**10 chunks about 0.12 s apart**, mid-sentence, after 5.4 s of thinking (answered at 7.6 s). So **agy streams over ACP**, which is the
fact the harness declares (`HarnessFacts.protocol`: `acp`, streams, a pane to fall back to).

**It is declared as NOT offered until an ACP ferret can sign in.** An ACP ferret has no terminal to sign in from, and agy keeps its
login in the host's own home, not in a ferret's private one. The fix is to link the host's agy token into each ferret's private home
IN PLACE, never copied (the spec, measured, is in the Antigravity README); the kernel can only share a host login for Codex today, so
that link is a separate change. Until it lands the fact reads `streams: false` with that reason, every Antigravity runtime runs in a
pane (the default stays typed), and an ACP start in a home with no agy sign-in is refused in one plain sentence that names the remedy.

**Kiro** has an ACP mode (`kiro-cli acp`, documented at kiro.dev/docs/cli/acp, streaming `agent_message_chunk`, `session/load`,
`session/set_config_option` for `model` and `effortLevel`). It is **untested live**: only run against fixtures (no Kiro is installed
on the machine it was built on), the runner's launch guard cannot pass `--agent-engine=v3` or `--workspace-trust` (so the engine comes
from a `acp.agentEngine` setting and the folder is trusted, Kiro's documented ACP default), and the documented flags post-date the
pinned 3.8.1. Without the opt-in Kiro stays a pane with no readable conversation, so it cannot stream; a pane draft for it would
need a working Kiro TUI to fixture, which is out of scope.

**OpenCode** (`opencode acp`, OpenCode 2.4.5) **streams: measured** against a fake OpenAI-compatible endpoint (a 3445-character reply as 138 chunks
over 14.9 s, the first at 0.18 s), so it declares that as `HarnessFacts.protocol` (`streams: true`, with its pane to fall back to) and **the route
is its runtime's `channel`**. **Its default stays Normal for now:** only an explicit `channel: protocol` runs `opencode acp`; a runtime left on `default` keeps the pane even
with Live replies on, because Settings › Runtimes cannot yet switch a runtime of a harness other than Claude Code or Codex back to Normal, so a live
default would have no off switch in the app (one line, `OPENCODE_DEFAULT_IS_LIVE`, flips it once that write works). **Declared GAP:** until then the
Replies control reads `default` as Live for OpenCode while the route is the pane. A NEW ferret whose runtime resolves to the protocol
is created on the ACP runner, which runs `<opencode> acp` through the same wrapper, private home and child environment as the pane (the login's
environment, a BYOK key included, reaches it the same way and is never copied or printed); a `typed` runtime keeps today's pane, argv unchanged.
The choice is the record's own `runner`: a ferret never changes route when its runtime's channel changes later. The route is read from the runtime's own `channel` key through Runtimes' cached narrow `channel(id)` read (no catalog build, no credentials or tool discovery) and
`resolveChannel`, so it never depends on how loaded the machine is; a read that fails throws and Ferrets stamps the pane and says why. Over ACP the transcript and
usage are the runner's own `acp-v1` record and the reply draft is the runner's; a pane ferret keeps the session-export reader and has no draft.
**Declared GAP, folder trust (owner rule A703, W1d gate):** OpenCode has no folder-trust step and runs with its cwd = the work folder. It merges a project
`opencode.json(c)` up to the git root and the project's `.opencode/` (agents, commands and plugins, which are JS/TS it executes), and the wrapper does not
disable project config. This is the same exposure as the pane, now also on the ACP route, and OpenCode is not yet in the W1d gate table, so nothing gates it.
**Declared GAP:** after a daemon restart an ACP ferret with no ACP record yet reads the pane's session export, and right after a start `port.session()` can still be empty, so
that start records no `harnessConversation`. **Declared GAP:** an ACP OpenCode ferret has no Stop yet (a harness names Stop for every ferret, and OpenCode's pane has none today, so naming
one would change the pane); OpenCode's ACP `session/resume` was not run live here.

## Live or Normal, per runtime

**A runtime's `channel` says whether its ferrets are talked to over the harness's own streaming protocol (Live) or by typing into the pane (Normal).** It is one key in `config/runtimes/<name>.yaml`: `default` (left out), `typed` or `protocol`. The Replies control on Settings › Runtimes › the runtime writes it (`fy runtime set <name> --channel <way>` does the same).

Only a protocol that was **measured to stream** is ever offered. A harness declares that as data (`HarnessFacts.protocol`: kind, `streams`, `typedRoute`, one evidence line); `resolveChannel` (`packages/plugins/runtimes/contract/channel.ts`) is the one place that decides:

| Asked      | The harness's protocol             | Live replies | Runs on                                                         |
| ---------- | ---------------------------------- | ------------ | --------------------------------------------------------------- |
| `typed`    | has a normal route                 | any          | typed                                                           |
| `default`  | streams, has a normal route        | on           | protocol (typed when the harness says `defaultsTyped`: Copilot) |
| `default`  | streams, has a normal route        | off          | typed (nothing would stream)                                    |
| `protocol` | streams, has a normal route        | any          | protocol (an explicit ask beats the global switch)              |
| any        | none, or does not stream           | any          | typed; the reason is said when `protocol` was asked             |
| any        | the protocol is its **only** route | any          | protocol, never typed                                           |

| Harness          | Protocol              | Streams (measured 2026-12-17)                                                                                                           | Control shown                                                    |
| ---------------- | --------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Codex            | app-server            | yes: 628 deltas over 16.6 s, first at 126 ms                                                                                            | Live (default) / Normal                                          |
| Claude Code      | none                  | n/a                                                                                                                                     | one line: shows live text from its screen, nothing to switch     |
| Ferretry harness | ACP, the only route   | yes: 139 chunks over 14.7 s                                                                                                             | one line: replies always stream live                             |
| dsh              | ACP, the only route   | **no**: one chunk, the whole reply at the end                                                                                           | one line: sends its reply when it is finished                    |
| OpenCode         | ACP                   | yes: 138 chunks over 14.9 s, first at 0.18 s                                                                                            | Live / Normal (the default stays Normal for now)                 |
| Antigravity      | ACP (`agy acp`)       | yes (agy 1.5.32): 10 chunks about 0.12 s apart on a 15-line reply, **held back** until a ferret can sign in through the host login link | one line: has no live route in Ferretry yet, so it runs normally |
| Copilot          | ACP (`copilot --acp`) | yes: 575 chunks over 14.8 s, first at 0.06 s, GitHub Copilot CLI 1.0.121 on a fake BYOK endpoint                                        | Live / Normal (default): Normal until a person picks Live        |
| Kiro             | none declared yet     | not declared                                                                                                                            | one line: has no live route in Ferretry yet, so it runs normally |

A harness with nothing to switch shows **one plain line and no choice, never a disabled Live**. With the machine's Live replies switch off, Live is held on a Codex runtime that follows the default (and says why); an explicit `protocol` stays chosen. Switching to `protocol` is not a loosening: same login, same spend, same approvals.

**Copilot** is the first harness whose launch reads it, and **its default stays Normal (the pane)**: the ACP route's GitHub sign-in has never run live (only a fake bring-your-own-provider endpoint did), so Copilot declares `defaultsTyped` and only an explicit `channel: protocol` runs `copilot --acp`. On a `default` Copilot runtime, with Live replies on, a NEW ferret still runs the pane with argv byte-identical to before. A NEW ferret on a runtime whose channel is `protocol` is stamped with the ACP runner (`Harness.runnerFor`, asked once at creation; it reads only that runtime file's `channel` and Live replies, never the whole catalog) and runs `copilot --acp` over stdio with no pane — the same wrapper, private home, login environment and safety flags as the pane. A ferret keeps the runner its record names, so changing the channel later never moves one. Its transcript, usage and reply drafts come from the ACP runner; a pane ferret keeps reading `events.jsonl`. **The Replies control writes the key** for Copilot and for every harness that declares a protocol with a normal route (OpenCode included once it does): the write edits only the `channel` key and keeps the file's comments. A harness with no protocol, or whose protocol is its only route, still has no control and a write is refused. Not yet measured: a real GitHub sign-in over ACP.

**Declared GAP (folder trust, owner rule A703, W1d gate):** `copilot --acp` showed **no folder-trust dialog**, so the ACP route effectively trusts the work folder and loads that folder's own instructions, hooks and agents (`.github/…`) with no prompt; after PR #3524 both routes trust it. Copilot is **not yet in the W1d gate table** (docs/harness-dialogs.md), so nothing proves a person agreed to that trust. This is why the ACP route is opt-in and not the default.

**Declared GAP:** the resolver and the control are built; Copilot's launch reads the resolved channel, but the Codex app-server route, Antigravity and Kiro (which still read their `acp` switch) do not yet, and Live replies reads as on until the streaming plugin provides it to Runtimes. A Codex ferret follows its runtime's channel at every launch; an ACP harness at creation only.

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
message after the turn's last user message (or a send of theirs still landing) that the chat did NOT already hold when it first
held the draft, that no other draft covered, and whose text, reduced to lowercase letters and digits, starts with the draft's
first 60 such characters (a draft with fewer than 60 is covered only by a message that reduces to exactly the same text). The draft
goes in the same render the real message appears, so there is no duplicate, no
flicker and nothing lost. A draft that ended and is never covered (an interrupted turn) goes 10 s after its end or when the
next user message appears.

## Voice

The message that covered a draft carries the draft's row id as its `speechId`, and Voice's reader keys every row by
`speechId ?? id`. So the `<voice>` lines a draft closed are spoken while it grows, and the real message does not speak them
again. The unclosed answer is said once at turn end, as before (`docs/voice/reply-voice.md`).

The machine-side tail speaker (`startTailSpeak`) is still not connected: it needs a tail host that does not exist yet.
While the chat is open, the phone path above speaks the draft.

## The switch

Live replies is a plugin: **`streaming`, shown as "Live replies", on by default** (a plugin is on unless
`config/plugins.yaml` says off). It owns the policy over a draft: masking before cutting, the cap and one shared ask per
ferret. Ferrets owns the rest: the `?draft=1` flag, the sampler, the per-socket diff and the read of the harness.

- **Where to switch it.** `fy plugin off streaming` / `fy plugin on streaming`, or the line `streaming: off` under
  `plugins:` in `config/plugins.yaml` (person-only; turning it on again is held for the owner, like any plugin). The daemon
  picks its plugins at boot, so the change takes a restart (`fy plugin` does it). In the app, Settings › General ›
  Plugins has the Live replies row: the page says "Restart to apply" and offers Restart now
  (`docs/design/plugin-system.md` §4.4).
- **Off is today's behaviour exactly.** Ferrets offers the hook `ferrets.reply-drafts` and the plugin fills it; with no
  provider a `?draft=1` stream starts no sampler and sends no `draft` frame, and no harness's `replyDraft` is ever
  called, so no pane is captured for a draft. A reply appears when the transcript has it.
- **Voice follows the switch.** Voice speaks a draft's closed lines early only because the draft row exists; with no
  draft row the voice reader sees only the transcript's message, as before.

## Mask before you cut

The plugin masks the whole draft with the daemon's redaction, then holds back the trailing characters that could be the
start of a secret value (`RedactionScope.heldBack`, the Vault's: the last 11 characters, and more when the matcher's
anchor sees a longer prefix of a value). A prefix shorter than 12 characters cannot be recognised without a hash of it, so
a draft never shows its last 11 characters until more text arrives; the final message carries them, masked. A redaction
that cannot say what to hold back sends no draft.

## One ask per ferret

The plugin shares one harness ask per ferret across every reader (within 150 ms). That ask runs under its **own** abort signal,
handed to `Harness.replyDraft` through `read(signal)`: it is aborted when it is given up (still unanswered after 5 s, so a
hung pane capture never stacks a second ask behind it) and when no reader still waits on it. One reader's socket closing only
ends that reader's wait. A ferret nobody has asked about for 60 s is forgotten, so the table follows the ferrets being read.

## Status

Built: the wire contract, the `Harness.replyDraft` member, the daemon's `draft` frames (`?draft=1`, sampled every 150 ms
while a turn works, diffed per socket, split into frames of at most 8 000 characters, `end` once per id), the Live
replies plugin with its switch, the ACP drafts (`AcpApi.draft`, served by the Ferretry harness and dsh;
Antigravity only for a ferret created on the ACP runner, Kiro only with `acp: true`), the pane
drafts for Claude Code and Codex (the runner's `replyPane` capture, one pure parser per harness, `replyDraft` in both
harnesses), the Copilot source (it tail-reads the last 256 KiB of the proved `events.jsonl`, skipped when the file has
not moved, and drafts nothing when a block began before that window), the chat's draft row, the `covered` rule and
`speechId` on the covering message (Conversation `app/chat/reply-draft.ts`), and Voice keying every row by
`speechId ?? id` (reader and reply picker). Each piece corrects this line when it lands.
