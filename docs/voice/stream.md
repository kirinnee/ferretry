# Voice: the voice stream

> Part of the voice docs: [index](../voice.md). The sealed, constant-shape audio stream between a device and the machine (`GET /v1/voice/stream`). The engine it feeds is in [host.md](host.md); the screen that opens it is [voice-mode.md](voice-mode.md).

### The voice stream (`GET /v1/voice/stream`)

A `voice.use` socket, **person-only** (`caller: 'person'`: a ferret's or the warden's credential is not a grant caller, so
the capability alone would not have stopped it). It is a §14 stream session (`docs/relay-protocol.md`), so direct, WebRTC
and relay carry it with no new code, and the kernel re-checks the device's grants on every frame: **narrowing `voice`
closes an open stream at once** (4401). `contract/stream.ts` is the wire; `daemon/lib/stream/` is the machine's end.

- **Open.** Before the protocol switches the machine answers with a status: `409 voice_not_ready` (speech not installed),
  `429 voice_busy` (one stream per device, two per machine). The first record is a text frame
  `{t:'start', v:1, purpose:'test'|'chat'|'dictate', ferretId?, session?, style?, reply?:'machine'}` (`session` is optional, and only a `chat` may carry it; a `dictate` carries nothing else, see [Dictation on the machine](dictation.md#dictation-on-the-machine)); anything else first is a protocol error
  (4400), and the machine **sends nothing until it has the start record** (what it asks for decides the size of every unit
  after it). A frame after the start is a `speak` line (below), and only on a stream that asked for `reply: 'machine'`. `test` shows live words and sends nothing. `chat` sends each finished turn to `ferretId` (an id or a
  callsign, resolved as a typed send resolves it), and a second stream for the same ferret, however it is named, is refused
  `voice_busy` in its first unit. **A chat needs `fleet.use` as well as `voice.use`**: without it the start is refused in
  a plain sentence (`fleet_not_granted`, close 4403), the grant is asked again before every message, and each message
  sent leaves the same `agent.prompted` audit record a typed send does.
- **Up: a constant 1,344-byte unit every 40 ms** — 640 samples of 16 kHz PCM16, then a 64-byte control slot (`none`,
  `muted`, `unmuted`, `end`, and the newest nonce echoed). Silence and muted time are zero samples, so a relay never sees
  when anyone speaks. More than 1.25× the nominal rate over 5 s is closed (1008).
- **Down: a constant 1,024-byte unit every 200 ms** — a length and JSON, zero-padded: the machine's state (`loading`,
  `listening`, `hearing`, `working`, `muted`), a fresh nonce, the words of the turn in fragments that arrive over
  consecutive ticks (the browser rebuilds them by `(turn, rev)`; over 16 KB is refused), and how the last turn ended
  (`sent`, `heard`, `dropped`, `cancelled`, `failed`), and `scanned`: how many uplink units (muted zeros included) the machine
  has received and looked at while no turn was open. It stands still while a turn is open (that turn's outcome is the
  acknowledgment), so a device that must leave (a slow link handing the loop to the phone) waits for no turn in flight and
  `scanned` at or past the units it sent, then closes 1000; past its bound it leaves and says delivery was not confirmed. A refusal is one unit with a fixed sentence, then the close. A
  stream that asked for the reply voice has a **larger constant unit, 7,424 bytes**: the same 1,024-byte slot, then 200 ms
  of 16 kHz PCM16 (see [The reply voice](reply-voice.md#the-reply-voice-kokoro-on-the-machine)).
- **The pause and the send (owner decision O1: no countdown).** Silero VAD finds the voice; a silence of 1.5 s (styles
  `quick` 1.0 s, `thinker` 2.5 s — **guesses**, tuned from unit 5's numbers) ends the turn, or 120 s whatever the voice
  is doing. The final decode starts **0.3 s after the last word**, not at the pause: a turn of at most 5 s is decoded in the pause, and
  the pause uses that result when no voice came back (voice that did outdates it, and the whole turn is decoded again).
  Measured on the real engine, `clip-5s`, last word → sent: **3.28 s before, 2.4–2.6 s after** (0.5 s trigger: 2.88 s). The
  floor is the decode itself (about 1.7 s for 5 s), which the offline engine cannot hide the way the browser's
  `beginFinish()` hides a streaming one. **On a busy machine** (the real engine and the stream pinned to 2 CPUs shared with 4
  busy loops, `clip-5s`, 12 runs each): **0 of 12 turns sent before, 12 of 12 after** (before, every run lost the turn as
  `engine_behind`: an interim decode over 2 s counted as unseen audio); last word → sent was about 3.3 s there. A longer turn is decoded at the pause as before. The message is sent **as soon as it is ready**, as the person's own
  message through Conversation's send, prefixed `(voice) `, with the stable id `<streamId>:<turn>`. A turn is handed over
  once; a refused or failed send is reported, never repeated by the stream.
- **Entering voice mode tells the ferret, once per chat.** A `chat` start MAY carry `session`, a name the page mints when voice
  mode is turned on and keeps across reconnects (8–64 URL-safe characters); **without it the stream is exactly what it was** (no
  entry message), so a client that predates the field still streams. The ferret is told by **one message per chat, whoever is in
  voice mode there**: the machine holds a **claim per chat** (in memory, in the stream registry) that a stream and a phone's own
  engine both enter. The one that finds no live claim sends the message as the owner, `(voice mode on) Speak first, narrate as
you work, speak the result.`, with the stable id `voice-on:<session>`; every other tab, device or engine that enters while
  the claim is live (a second tab whose stream got `voice_busy` and fell back to the phone, a phone started while another
  device is on the machine) sends nothing. The claim is renewed by anyone still in voice mode (the stream every
  `ENTRY_RENEW_MS`, 60 s; a phone on its own speech by asking again) and lapses `ENTRY_LEASE_MS` (3 min) after the last
  renewal, so a stream that drops and reopens inside it is not a repeat, and a later voice mode tells the ferret afresh. A refused
  entry gives the claim up (the next to enter sends it), does not end the stream, and is not audited (a fixed sentence with none
  of the person's words). A phone on its own speech has no stream, so it asks the machine: `POST /v1/voice/entry`
  `{ferretId, session}` → `{sent}` (`fleet.use`; `sent` is false when the claim was already live). The static instruction
  (`instructions/voice.md`) teaches the grammar on every turn; this message switches it on for the conversation.
- **A dead phone never sends.** The send waits for an echo of a nonce the machine issued **after** it heard the pause. A
  device that died, lost its network or entered a tunnel cannot echo it; the turn is cancelled
  (`phone_silent`) and nothing is sent. Units that arrive for a moment after a phone dies carry the OLD nonce, which proves
  nothing. A stream with no unit for 5 s is closed (4408).
- **Exactly once, said out loud (V-5).**
  - **Kept words.** A turn cancelled for `phone_silent` is **kept** on the machine, in memory, for **10 minutes**: ONE entry
    per (device, ferret), a newer turn replaces the older, at most **4,096 UTF-8 bytes** (counted in bytes, so two-byte and CJK
    text is not let through at three times the cap). A turn over the cap is not kept at all: half a message offered for Send is
    worse than a lost one. The machine offers the entry back in the snapshot's `kept` field, **a piece at a time like `words`**
    (never whole in one slot, and only in a unit that carries no piece of the words), once per stream, to the same device and
    ferret. A restart loses it (declared). It is never sent by the machine.
  - **Send / Drop.** The phone shows "Not sent: “…” · Send · Drop" (`app/components/kept-words.tsx`, in the panel's
    `belowStatus` slot). `POST /v1/voice/kept/:turn/send` and `…/drop` take `{ferretId, streamId}` (the stream that offered the words: turn numbers restart on every stream, so a `(streamId, turn)` that is not the held entry answers 409 `kept_changed` and sends nothing); they are a person's, behind `voice.use`,
    and Send asks `fleet.use` again at that moment. Send delivers `(voice) <words>` under the turn's **original** id
    `<streamId>:<turn>`, so a double tap or a retry is one message (the Mailbox ledger); the second tap answers `sent` (the entry
    stays, marked sent, until it expires) and does not send or audit again. A refusal (`send_refused`, 502) keeps the words kept.
    Drop is idempotent. Neither route returns the words.
  - **A restart is said.** A stream that closes abnormally (no code, 1001, 1006, 1012…) with a turn open and no outcome loses
    that turn; the phone's banner adds "The connection dropped — that turn may not have been sent. If it is offered back as “Not sent”, tap Send; if not, say it again." (it cannot know whether the machine kept the turn, so it never says it was lost) (`lostATurn`, `phone-loop.ts`).
  - **The phone's own engine sends through Conversation's durable outbox.** `conversation.enqueue-send(ferret, text, sendId)`
    (the same outbox writer `instant-send.ts` uses; one writer) stores the message on the device first and retries it, under id
    `phone-<loopKey>:<n>` with a random key per loop instance, so a reload resends the same id and a new loop never reuses an old
    one. The phone has no retry of its own. A machine that refuses (no `fleet.use`) is refused as a typed send is.
- **Words while you speak.** The engine has no streaming decode, so a turn of at most 5 s is re-decoded about every 1.2 s
  (5 s of speech decodes in about 1.9 s, above); a longer turn keeps its last words until the final decode. Past that the
  final decode has 5 s plus half the audio's length. **Interim words and the early decode are best-effort**: while one
  runs the VAD cannot look, so the audio that arrived meanwhile is scanned in full afterwards (no voice is skipped, the
  pause is still heard) and is not counted as unseen; the engine is then left alone for as long as that decode took (a
  busy engine skips interim words, it never queues them); one that runs over its budget is dropped, not a lost turn.
- **Fails out loud.** More than 2 s of audio the VAD itself has not had (`engine_behind`) or a FINAL decode over its
  budget (`engine_timeout`) loses that turn, with a sentence; three lost turns in a row end the stream (`engine_overloaded`, 4450). A speech host that cannot load speech
  ends it at once (`voice_not_ready` or `engine_failed`). Audio is never silently skipped inside a turn. Only the engine's
  public API is used: the load generation and the idle unload are the engine's own, and a load superseded by an unload is
  asked again once.
- **Never stored.** Audio lives in the stream's memory for the turn and is dropped when the turn ends.
- **Declared gaps.** The browser cannot yet see the socket's back-pressure (`PluginSocket` has no credit signal), so it
  does not stop at "2 s of audio it has no credit to send". The Opus uplink (design B6) is not built: about 190 MB an hour
  over the wire. The nonce proof is stricter than the design's text (an echo issued after the pause, not any echo within
  1 s), so a phone dying within the last second can no longer send.

**Measured here (2026-11-24; 32-core Linux x64, load average about 8, run under `nice`; one WebAssembly thread):**

| What                                                    | Measured                                             |
| ------------------------------------------------------- | ---------------------------------------------------- |
| Install, real download from Hugging Face + jsDelivr     | 699 MB in under 10 s (daemon, whole install)         |
| Load the models in the worker                           | 1.8 s (1.77–1.94 over five loads)                    |
| Decode `clip-5s.wav` (5.0 s), Parakeet v3               | 1.86–2.10 s: **real-time factor 0.37–0.42**          |
| Decode a real 5.8 s recording (`en.wav`)                | 2.08–2.12 s: real-time factor 0.36–0.37              |
| Silero VAD over `clip-5s.wav`                           | 0.44 ms per 32 ms chunk: real-time factor 0.014      |
| Daemon resident memory, idle → models loaded → unloaded | 272 MB → **1.83 GB** → 281 MB                        |
| The sherpa module's own heap once loaded                | 819 MB (the in-memory copies of the files are freed) |

The real-time factor matches the browser's single-thread number for the same model (`docs/voice.md` › Speed: 1.76 s
for 5 s), so the machine is **not faster per decode**; its gain is that a pass never competes with a page. Native
sherpa-onnx with several threads is the next step **only if** the first-audio target later needs it (plan risk 1).

Proof: `packages/plugins/voice/tests/realworld/speech-engine.realworld.test.ts` runs the engine's own entry (install →
load → decode) against the real files, first with one flipped bit (refused) and then the pinned bytes
(`FY_VOICE_ENGINE_FILES` names a folder holding the files by role; without it the test skips).
