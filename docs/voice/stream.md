# Voice: the voice stream

> Part of the voice docs: [index](../voice.md). The sealed, constant-shape audio stream between a device and the machine (`GET /v1/voice/stream`). The engine it feeds is in [host.md](host.md); the screen that opens it is [voice-mode.md](voice-mode.md).

### The voice stream (`GET /v1/voice/stream`)

A `voice.use` socket, **person-only** (`caller: 'person'`: a ferret's or the warden's credential is not a grant caller, so
the capability alone would not have stopped it). It is a §14 stream session (`docs/relay-protocol.md`), so direct, WebRTC
and relay carry it with no new code, and the kernel re-checks the device's grants on every frame: **narrowing `voice`
closes an open stream at once** (4401). `contract/stream.ts` is the wire; `daemon/lib/stream/` is the machine's end.

- **Open.** Before the protocol switches the machine answers with a status: `409 voice_not_ready` (speech not installed),
  `429 voice_busy` (one stream per device, two per machine). The first record is a text frame
  `{t:'start', v:2, codec:'opus', class:'clean'|'a', purpose:'test'|'chat'|'dictate', ferretId?, session?, style?, reply?:'machine', timeline?:1}` (`session` is optional, and only a `chat` may carry it; a `dictate` carries nothing else but `timeline`, see [Dictation on the machine](dictation.md#dictation-on-the-machine); `timeline: 1` says the page speaks the **audio timeline**: it reads `began` and sends the `heard` mark, below, and a page that leaves it out gets neither, because an older page refuses a snapshot key it does not know — review 3361); anything else first is a protocol error
  (4400), and the machine **sends nothing until it has the start record** (what it asks for decides the size of every unit
  after it: its `class`). **There is one version, v2: a `v:1` start, or any PCM, is refused** (4400); there is no second path. A frame after the start is a `speak` line (below), and only on a stream that asked for `reply: 'machine'`. A `chat` stream that asked for the machine's voice may also be spoken to from the ferret's tail by the machine itself (V-3: [voice-mode.md](voice-mode.md#the-machine-speaks-from-the-ferrets-tail-v-3-daemon-half)); those lines take their own ids, counting up from 0. `test` shows live words and sends nothing. `chat` sends each finished turn to `ferretId` (an id or a
  callsign, resolved as a typed send resolves it), and a second stream for the same ferret, however it is named, is refused
  `voice_busy` in its first unit. **A chat needs `fleet.use` as well as `voice.use`**: without it the start is refused in
  a plain sentence (`fleet_not_granted`, close 4403), the grant is asked again before every message, and each message
  sent leaves the same `agent.prompted` audit record a typed send does.
- **Speaker lock (chat streams, owner order 2026-12-15).** The call locks onto whoever starts it: the machine learns that
  voice from the first 3 s of voiced speech after Talk (a voiceprint in memory only, never written, logged or sent, gone
  when the stream ends — except that a stream's print is kept in memory for the SAME device and the SAME voice-mode session for 10 minutes, so the next stream the session opens (a lost link, a class change) starts locked instead of learning again; a new session, another device or a lapsed lease learns afresh, and the daemon's restart drops it). It judges **windows, not turns**: the open turn is embedded in 1.5 s windows every 0.75 s while the
  person talks, each labelled `me` (cosine >= 0.40), `other` (< 0.30) or `unsure` (between; it takes its neighbours' label), so
  a TV that never stops cannot merge with the person into one turn that passes. Once locked, an `other` window counts as
  silence for the pause that ends a turn (except in a turn that began over the reply: the reply heard back is another voice too, and ending that turn early would delay the live words the page cuts the reply on — the lock filters only what is SENT, never the open turn's live words), and only the words (by the engine's word times) that fall in the caller's windows are
  sent; a lookalike voice that passes window by window is cut by **stage 2**: a locked turn's `me` windows are embedded as one
  stretch (the last 6 s at most, started beside the last window and the decode, so the verdict waits for one embed) and
  compared with the **current** print (the one the windows are judged against, as adapted; after `me` it is the one learned again): a stretch of 3 s or more must score at least 0.47, one of 1.5 s or
  more at least 0.40, a shorter one is judged by the short-turn rules; a stretch that cannot be embedded is skipped (the windows' verdict
  stands, `stretch_embed_failed` is logged); a turn left with none is **dropped, never sent** (`outcome: 'dropped'`, `code: 'other_speaker'`; a turn too short to
  judge is `speaker_unsure`), and its words still go down so the page can grey them. **A turn too short to judge whose best window scores at least `bareStopScore` is HELD, not dropped** (V2): nothing is sent, its words wait in the stream's held words for the pause style's `hold`, and the next turn is judged on the evidence of both (the seconds add up, the best window is the better of the two) and sent as ONE message, with only the words the lock attributes to the caller (`speaker.mine`). If nothing follows, the held words stay unsent and visible (`dropped`, `speaker_unsure`, claimable with "That was me") and are never offered back as kept words. A turn under that bar (another voice, a TV) is dropped at once and never held; a bare stop is never held (it acts at once, and drops any held words first). Declared gap: a short phrase of the caller's that scores under `bareStopScore` is still dropped, not held. **The lock only removes**: a stop word (`hasStopWord`) said over the reply, or within the echo tail just after its sound (the page may have paused or hushed it an instant before), is never `speaker_unsure` when its best window scores at least `bareStopScore` (a short phrase in another voice over the reply, or a TV's "wait, what was that" in the tail, is dropped `speaker_unsure`, never sent as the caller's turn, even within the 8 s short-turn grace after the caller's own turn; the page still cuts the reply's AUDIO on its own words). Declared GAP, open: OUTSIDE the reply (nothing playing, and not just after its sound), a short phrase of another voice within 8 s (`shortGraceMs`) of the caller's last accepted turn that scores at least `otherScore` (0.30) is still sent as his turn; over or near the reply the same phrase needs `bareStopScore` at any gap, so it is dropped (decided at the re-gate). **A bare stop** (`isStopWordOnly`) that would be dropped as `speaker_unsure` is sent when its best window scores at least `bareStopScore`, and once the lock is locked that bar applies to EVERY verdict of a bare stop (a `me` the short-turn rules gave just after the caller is dropped `speaker_unsure` below it) (0.40: the enrolled voice's short stops scored 0.42-0.45 (the old bar was 0.45), other voices topped at 0.35 and a TV at 0.32), because a lost stop lets the ferret's work run on and a false one costs little; below the bar, or judged `other_speaker`, it is dropped. **Over the reply, cutting the audio is always safe but stopping the work needs the lock to vouch**: a bare "Stop." dropped as `stop_word` that the lock does not vouch for (verdict `other`, or unsure under `bareStopScore`) is never armed for `StopAlone` and is never named by a cut, so the page's cut of the audio sends a PLAIN cut note (`[cut after: ...]`, no `[interrupted:`) and a TV does not stop the work while the lock is locked (during the re-learn after "It's me" the voice just thrown away is not vouched for either: a bare stop whose every window matches the thrown print, and was not counted as the person's, never stops the work, and the keyword spotter is off for the re-learn; a first-time learning stream has no thrown print, so there any voice's stop is the caller's; declared GAP, open: a caller who sounds like the thrown voice (every window of their turn scores at least `thrownScore` (0.40) to the thrown print and is not loud enough over the room to count as the person's) loses the WORK stop during the re-learn: the audio is still cut, the ferret is not told to stop); no verdict (lock off, unavailable, not yet locked) is the caller's, so the reply's own "Stop." heard back then goes as the stop-and-wait (accepted: a false stop costs little). Every judged bare stop logs `voice.stream.bare_stop` (stream, turn, score, verdict, sent: numbers and codes, never words) so real stops can retune the bar; and the echo rules also read the turn's WHOLE heard text, so trimming a turn to the caller's words can never turn an echo into a message. The voiceprint adapts only from `me`
  windows scoring >= 0.55 of a turn with no `other` or `unsure` window, and the enrolment stays at least half of it. Someone new
  who keeps talking (2 dropped turns, or 4 s of `other` windows, within a minute; the reply's own echo is not a second person and must not become the print, so it is decided PER WINDOW from when that window was captured, the turn's onset plus the window's start or end: a window inside a run of the reply's sound or within its 2 s echo tail (`ECHO_TAIL_MS`; a hush ends the run where it is) is labelled like any other but never enrolled while learning, never remembered toward the question once locked and never adapted from; a window clear of both counts whenever its turn began, so a caller who answers a reply at once or talks over it is learned from for the rest of their turn. A turn that BEGAN over or near the reply is not counted as a dropped turn, but its clear windows' seconds are. Declared GAP: a TV that talks only while the reply plays never opens the question, and a continuous TV turn that BEGINS over the reply is one long over-reply turn (`limit` does not cut it), so only its windows outside the run and its tail count toward the 4 s and none counts as a dropped turn) opens **one question**, ids counting up from 0
  and spoken once in the machine reply voice; the page answers with a `{t:'speaker', ask, answer}` text frame (`me`: learn again,
  skipping the voice thrown away, `admit`: let that voice in too, `ignore`: never ask again: that voice's dropped turns, with under `longSeconds` of anyone else in them, do not count toward asking either, `speaker/ignored-voices.ts`), accepted whatever the reply
  setting. `me` while the lock is still learning restarts the learning and throws nothing (only a LOCKED print is ever thrown); `admit` while learning is a no-op that closes the question and starts the cool-down; an answer to a question opened under another print (the lock has locked, thrown or learned again since) or with an id that is not the open one is stale: ignored, and the question closes. When learning completes into `locked`, any open question closes. After any answer the question is not asked again for 120 s. After `me` the voice is learned again from the windows that count: a window **6 dB or more over** the median level of the voice thrown away (last minute) whatever it sounds like (the person and the TV voice can be lookalikes) short of 0.65 to a thrown print (that is the thrown voice itself, never counted), or **3 dB or more over** it and under 0.40 to every thrown print; nothing relaxes with time: the
  median level of the windows that matched it in the last 60 s (the TV that enrolled first). The `other` windows are never the
  reference (in the TV-first case they are the person's own, so a bar over them would never let the person in), and a window
  turned away only for being quiet never counts. With none of the thrown voice in that span there is no bar, so a person at
  the TV's own level is learned; a person over a TV that goes on talking must be louder than it. Declared GAP, open: while the lock is still learning (its first seconds), every voice that is alone and loud enough is learned, so a second person who talks in those seconds feeds the print; gating enrolment would need a new threshold, and threshold tuning is parked (owner decision !A836). "It's me" re-learns the print and the question still opens for a voice that keeps talking. The snapshot carries `speaker: {lock, verdict?, ask?}` only to a page that sent `speaker` in its start record;
  `verdict` is the label of the first full window while the turn is open, moves from `other` to `me` only where a later window of the same turn labelled `me` overlaps, by at least 200 ms, the audio where a stop word was said (the engine's word times when it gives them, else the audio of the decode that first held the word: `TurnDecode`), so the page cuts the reply audio at once for the stop word the turn held, however soon after the other voice opened the turn the caller says it; a window of the caller anywhere else moves nothing (unless a TV stop word falls inside her `me` window run, about 2.25 s for a short word: audio only); never back inside the turn, and is final when it ends. No field is added: the key's size is unchanged. While the lock is `locked`, the page cuts the reply's AUDIO for a stop word whatever the verdict is, even none yet (a bare stop is too short to judge), and NEVER asks the ferret's WORK to stop for a BARE stop word (a stop word and nothing else, "Stop.", "Wait", "Stop, uh", or under two real words): no verdict (none, `me`, `unsure`, `other`), early, late or stale, can do it on the page. The WORK stop is the daemon's judge below, which applies the vouched bare-stop bar (`bareStopScore`) and sends stop-and-wait whether the stop is said during silent work, over the reply or just after it. **That send is a send-now ONLY when the lock is `locked` AND a speaker reading vouches for the stop** (a caller window at `bareStopScore` or more; one predicate, `SpeakerGate.vouchesStop`, used by the turn's send, `StopAlone` and the cut note): no reading (silent work, machine audio, a detector that failed or timed out) or a score under the bar sends plain, and so does every send while the lock is off, learning or unavailable, because the page interrupts the work itself then and one stop must be one interrupt. A send-now goes through Conversation's send (`now: true`, `conversation-send.ts`; the same for a stop-word-only turn such as "Wait."): the Mailbox ends the ferret's ACTIVE turn first, at once, so a stop never waits in the harness queue behind the work it should end (`tests/unit/daemon/stream-stop-ends-busy-turn.test.ts`, against a ferret that stays busy; an unvouched voice's stop sends none). A SENTENCE with a stop word in it ("Stop, use the other file") is speech, and speech wins: the page interrupts the work for it exactly as before the lock, on a turn no other voice opened, and the daemon sends it as an ordinary message. With the lock off, learning or unavailable the page behaves as before the lock. The WORK stop for such a turn is the judge's, once: when a window labelled `me` holds a stop word WHOLE by the engine's final word times and the turn is dropped as another voice's, the daemon sends one stop-and-wait (the bare-stop path, send id `<stream>:stop:<turn>`) and the turn's words stay unsent, but only over or just after the reply and only for a word that would stop the work said with no TV in the room (over the reply a bare stop word, never "no"; just after it only "stop"); with no word times (WebAssembly, Google) only the audio is cut (declared, `voice-mode.md`). Declared GAP, open: on an engine with no word times (the WASM fallback), the caller's stop word inside a turn another voice opened cuts the reply's AUDIO but does not stop the WORK: without word times the only way to tie the word to a caller window is the decode span, which would let a caller window next to a TV's "stop" vouch for it. The native engine has word times and is not affected. `speaker: 'off'`, or a
  machine with no embedder, hears every voice as before (`lock: 'off'` / `'unavailable'`). The matcher and every threshold are
  `daemon/lib/speaker/` (`thresholds.ts`); the stream's end of it is `daemon/lib/stream/speaker-gate.ts`. A dropped turn never
  joins or releases held words: they are sent at their own deadline. The wire is `contract/speaker.ts`.
- **"That was me" (owner order 2026-12-16).** The machine keeps the last 3 turns the lock dropped (`SPEAKER_CLAIM_KEPT`) **in memory only**: their final
  words and their windows' embeddings (`daemon/lib/speaker/dropped.ts`; never written, cleared when the stream ends). The page names one
  with a `{t:'claim', turn}` text frame (the speaker answer's fixed size; a wrong size is a protocol error). The words are then sent exactly as a
  spoken turn's are, under that turn's usual send id `<streamId>:<turn>` (a double tap or a replay is one message, `claim.ts`), and the turn's
  windows adapt the CURRENT voiceprint (`SpeakerLock.adaptFrom`, under the same enrolment-keeps->=50% cap; nothing else changes: no re-learning, no
  question). How it ended is in `speaker.claims` of the snapshot, the newest result only and for `SPEAKER_CLAIM_SHOWN_MS` (2 s) after it settles, because the key shares class A's 510 byte slot with the live words and the reply audio (a repeat settles it again; the page keeps what it saw in its draft) (`{turn, outcome: 'sent', sendId}`, `{turn, outcome: 'dropped', code: 'claim_expired'}` for a
  turn too old, unknown, never dropped or on a stream with the lock off, or `failed` with the send's code, which leaves the turn claimable), never in
  `last`: a claim settles an OLDER turn and `last` is the newest one's.
  A claimed turn that is a bare stop word ("Stop.", "Wait.") goes as the stop it is: his tap vouches for it, so it is a send-now through the one-turn
  claim (`Deliverer.claim`) and the stop-and-wait message, ending the ferret's active turn once, never a plain "(voice) Stop." queued behind the
  work. Declared GAP: when the Mailbox refuses that send-now (a hold, input pending), the claim is spent and a retry goes plain, queued
  behind the work, as for a turn's own stop: the Mailbox keeps the refused send's id and its codes do not say whether stop was pressed,
  so giving the claim back could press stop twice. Short held words (V2) that "It's me" dropped are kept like any dropped turn's (`SpeakerGate.expireHold`) and stay claimable for the same window.
- **A stop only the keyword spotter heard stops the WORK on the engine's proof, not a brush.** The spotter puts a stop the lock removed back into
  the turn's words and, as before, a window of the caller that brushes it by 200 ms is enough to cut the reply's AUDIO. The WORK stops only when
  a window of the caller holds the whole span of the spotted stop (`heldByCaller`, the proof the engine's word times get; `stream/spotter-proof.ts`), so
  a television's "stop" ending just past the caller's "Yeah." never stops what another voice must never stop.
- **One spoken turn, at most one work interrupt.** Two actors can end the ferret's work for the words of one turn: the page (speech wins,
  on the turn's interim words) and the machine (the vouched bare stop, sent as a send-now). Both on one turn would end the REPLACEMENT work
  the first interrupt let start, so whichever acts first owns the turn, whatever the lock says when each decides. The page tells the machine
  with a `{t:'interrupted', turn}` text frame (`speaker.ts`, the claim frame's fixed size; a wrong size is a protocol error) only AFTER its
  interrupt request was answered as done (no hook offered, a refusal, a failed or thrown request send no frame, so the machine's vouched stop
  for that turn still goes as a send-now and the owner's stop is never lost). The machine believes the report only for the voice turn that is
  open or the one just before it; a stale or future turn is ignored. Once told, the machine sends that turn's work stop plain, never as a send-now (the turn's send, the
  stop sent alone and the cut note alike). The machine tells the page in the snapshot's `speaker.stoppedNow` (one turn number, only while
  that turn is the snapshot's `turn`) that it already sent turn N's work stop as a send-now, and the page then never interrupts the work for
  turn N or an earlier one (it still cuts the reply's audio). Declared gap: the two decisions cross on the wire when the page's frame is
  still in flight as the machine's send-now goes out (or the marker is, as the page interrupts), about one round trip; the frame leaves the
  page when its request is answered, on interim words, normally before the turn's final words; the request's own round trip widens the window
  (a slow request can still be in flight when the machine's send-now goes out, and then both interrupt).
  A page newer than its machine would send a frame the machine does not know (a protocol error): page and machine ship together.
- **Opus, constant shape, one size per class (V-2).** Both directions carry 16 kHz mono Opus, **constant bitrate, no DTX**, one
  40 ms packet per frame, so silence, muted time and speech are the same length on the wire and a relay never sees when anyone
  speaks. The `class` in the start record picks the sizes, once, for the whole stream:

  | class   | bitrate | up, every 40 ms               | down, every 200 ms              | bytes per hour (up + down) |
  | ------- | ------- | ----------------------------- | ------------------------------- | -------------------------- |
  | `clean` | 32 kbps | 224 B (160 Opus + 64 control) | 1,824 B (800 Opus + 1,024 slot) | 20.2 + 32.8 = **53.0 MB**  |
  | `a`     | 16 kbps | 112 B (80 Opus + 32 control)  | 912 B (400 Opus + 512 slot)     | 10.1 + 16.4 = **26.5 MB**  |

  A packet longer than its slot is a protocol error, never truncated. Class B has no machine stream: the loop is the phone's own
  engine. (Unit bytes, before the carrier's seal; the plan's acceptance is clean ≤ 60 MB and A ≤ 32 MB an hour.)

- **Up: a constant unit every 40 ms** — the Opus area (one packet, zero padded), then the control slot: a control byte (`none`,
  `muted`, `unmuted`, `end`), the newest nonce echoed (8 bytes), the packet's length, from a page on the audio timeline, the `heard` mark (1: the unit was captured while the page's reply was in its player or paused there; anything but 0 or 1 is a protocol error) and the `preRoll` mark (1: a unit kept while the phone's own voice spoke, released on a barge-in on top of real time; the same 0-or-1 rule). A mute or silence is the phone encoding
  zeros (the encoder runs in the microphone, so a muted sample never reaches it), and an empty packet that is not an `end` is a protocol error. **A stream faster than real time is closed (1008)** by one rule: the units counted never pass the units real time could have sent since the first one (one per 40 ms, plus 0.2% for an audio clock that runs fast) plus 6 s of units (150: the longest stall that is not a silent phone, and 1 s more, because the clock starts at the first unit, so a stall at the very start has no real time behind it). A source that never gets ahead of real time is admitted for ever, however its tunnel stalls, trickles and catches up (it can only deliver what the phone really sent); one that does runs out of slack: twice real time in about 6 s, 1.2x in about 30 s, 1.05x in about 2 min. **A marked `preRoll` unit is not counted**, so a barge-in never spends that slack: the pre-roll has a budget of its own, a bucket of 60 units (four releases, as a stall or a slowdown delivers them close together), full at the start and refilled at 15 a second, so a barge-in every second is always admitted. The mark is the phone's word, so it is bounded: at most 15 marked units in a row (one pre-roll) come out of the bucket, and past either bound a marked unit counts like any other. **Declared gaps:** a paired device that lies about the mark can sustain about 1.6x real time (25 units a second counted plus 15 marked, and the 0.2% drift: 1.602x); it is an authenticated device, and this guard stops runaways, not exact rates. An honest phone is only refused if more than four releases land within about a second of each other after a stall has already spent the slack (a silent phone closes at 5 s, and releases are barge-ins, so this needs a barge-in about every second through a long stall). **An `end` waits its turn, while the socket stays open:** it goes through the same line as the audio, so an `end` that arrives with decodes still pending ends the stream only after every unit sent before it has been decoded and counted. The phone's own End does not rely on that: it sends `end` and closes the socket straight away, and a close finishes the stream at once, so a decode still pending is dropped. What protects the person's words is the phone's drain: a class switch ends the stream only after the machine's `scanned` has reached the units sent (see [voice-mode.md](voice-mode.md)). The units sent after that snapshot, about 200 ms plus the round trip, are not scanned into a turn either way.
- **The page reads the microphone with an AudioWorklet in Chrome and Edge (`app/lib/stream/mic-source.ts`, `app/worker/mic-worklet.ts`).** The old reader, a
  ScriptProcessor, runs on the page's main thread and holds two blocks of 128 ms: a page held longer than about 130 ms had sound written over before it was
  read, and a sentence was sent with wrong words and logged as `sent`. The worklet copies the microphone off the main thread in the same 2048-sample blocks and
  posts each with the audio time at which it ended, so a block that comes late is whole, and is judged by when it was CAPTURED: sound captured while muted
  (or before the Mute, or just after the Unmute) goes out as zeros however late the block arrives; a block captured while the page's own voice spoke
  (local only) is never sent live (nor is a unit that holds any of its sound: the first unit after local only ended, when sound of it still waits in the page's queue, is local too; the exception is a barge-in, a `release`, whose last 600 ms and any block of it still on its way go out in order after the kept units); a late block is never marked heard (the echo guard's answer belongs to the moment); the echo canceller places a block by its own time;
  a block older than 5 s is dropped and treated like a pause. **One limit for a hung page or a held encoder:** the worklet posts at most 8 blocks beyond what the page says it
  has taken (`{ taken }`, sent after each) and keeps only the newest 5 s of the rest; a page that comes back after 30 s is given the few blocks it was owed (too old, dropped)
  and then the last 5 s, in order, nothing between (a gap between two blocks is a hole, never joined), and nothing older than 5 s is ever sent. Units waiting for the encoder are
  bounded the same way: past 125 (5 s) the oldest are dropped and the newest 25 stay, in order. **Memory, whatever the length of the hang:** about 0.33 MB waiting in the worklet
  (40 blocks of 8 KB), 0.07 MB posted (8 blocks), and at most about 0.3 MB of units waiting for the encoder: under 0.8 MB. Today's reader stays in the code and is used for the rest of
  the call when there is no `audioWorklet`, loading the script takes more than 2 s or fails (a script that comes later is ignored), or no block has come a second after the context
  ran (one line on the page's console names the reader and why). Only voice mode's own microphone reads with a worklet; the talk test in Settings and dictation read as they always did.
  Every browser on an iPhone or iPad (Safari inside), desktop Safari and Firefox keep today's reader. One constant (`MIC_READER`) chooses the reader;
  `localStorage['fy-voice-reader'] = 'script' | 'worklet'` switches one browser without a new version. The script is allowed through the `fy-worker` Trusted
  Types policy as exactly `/assets/mic-worklet-<hash>.js` (and its dev address).
- **The machine decodes in the voice host, never in `fyd`'s main thread.** Each stream has an `opus` channel of the Voice host
  ([host.md](host.md)), on its real-time lane, running the pinned libopus (opusscript 0.1.1, libopus 1.4, WebAssembly): the
  stream copies bytes and never decodes. A stream that never hears speech or a reply never starts it. A codec that stops ends the
  stream out loud (`codec_failed`).
- **Down: a constant unit every 200 ms** — the audio area (up to five 40 ms packets, back to back), then a slot of a length and JSON, zero-padded: the machine's state (`loading`,
  `listening`, `hearing`, `working`, `muted`), a fresh nonce, the words of the turn in fragments that arrive over
  consecutive ticks (the browser rebuilds them by `(turn, rev)`; over 16 KB is refused), and how the last turn ended
  (`sent`, `heard`, `dropped`, `cancelled`, `failed`), `began` (only to a page on the audio timeline): the uplink unit (counted from the stream's first, muted zeros
  included) in which the newest turn's speech began, so the page can tell whether it was said over the reply on the audio
  timeline (see [voice-mode.md](voice-mode.md)), and `scanned`: how many uplink units (muted zeros included) the machine
  has received and looked at while no turn was open. It stands still while a turn is open (that turn's outcome is the
  acknowledgment), so a device that must leave (a slow link handing the loop to the phone) waits for no turn in flight and
  `scanned` at or past the units it sent, then closes 1000; past its bound it leaves and says delivery was not confirmed. A refusal is one unit with a fixed sentence, then the close. The audio
  area is the machine's voice (see [The reply voice](reply-voice.md#the-reply-voice-kokoro-on-the-machine)): the snapshot's
  `packets` says how many and how long each is, and `audio.samples` how many of the decoded samples are sound (the rest of the last
  frame is padding); a stream that did not ask for it has the same unit with an empty area.
- **Back-pressure on the down side.** The machine queues at most **2 s of reply audio** on the socket (read from its own
  `bufferedBytes()`); beyond that, synthesis pauses until it drains. A line that has started is never dropped.
- **Which class, and when it changes.** A call opens in **clean** and stays in one class (owner call 2026-12-20: a class change reopens the
  stream and class A's 16 kbps reply sound is a different-sounding voice); only the person's always-on slow-link mode opens in `a`. The
  class is asked again only on a **fixed 10 s timer boundary** (never when a turn ends, so open and close times say nothing of when anyone
  stopped talking), and a turn in flight at a boundary settles first. It steps down to `a` **once**, and only after the link has failed to
  carry the stream for **60 s without a break** (Connections' reading worse than clean, or the backlog trigger, at every boundary of
  that time; the rule is read through `currentLinkClass`, this feature adds no threshold of its own); it **never steps back up**, and the
  Talk button says "Slow connection: lower sound quality." once it has stepped down. **A switch drains before it closes:** the boundary only
  decides; the old stream is ended and the new one opened once the machine has looked at every unit sent by the boundary (`scanned`), no
  turn is in flight and no line of its voice is playing, bounded by `SWITCH_WAIT_MS` (30 s), after which the switch is given up, never
  forced, and the wait starts over. A reopened stream starts with its own counts (the old stream's `scanned` never stands in for it).
  **The backlog trigger**: units sent minus `scanned`, while the machine is idle, above 50 (2 s of audio) for 5 s means the link is not
  carrying the stream; it counts toward the 60 s only while it holds at every boundary.
- **The pause and the send (owner decision O1: no countdown).** Silero VAD finds the voice; a silence ends the turn: **1.0 s in voice mode (`quick`, the default for a `chat` start; owner decision D1 of the voice conversation plan)**, 1.5 s for Talk to test (`normal`), `thinker` 2.5 s (a start that names a style always wins; the numbers are **guesses**, tuned from unit 5's numbers). A turn also ends at 120 s, whatever the voice
  is doing. The final decode starts **0.3 s after the last word**, not at the pause: a turn of at most 5 s is decoded in the pause, and
  the pause uses that result when no voice came back (voice that did outdates it, and the whole turn is decoded again).
  Measured on the real engine, `clip-5s`, last word → sent: **3.28 s before, 2.4–2.6 s after** (0.5 s trigger: 2.88 s). The
  floor is the decode itself (about 1.7 s for 5 s), which the offline engine cannot hide the way the browser's
  `beginFinish()` hides a streaming one. **On a busy machine** (the real engine and the stream pinned to 2 CPUs shared with 4
  busy loops, `clip-5s`, 12 runs each): **0 of 12 turns sent before, 12 of 12 after** (before, every run lost the turn as
  `engine_behind`: an interim decode over 2 s counted as unseen audio; since the late-turn change a late turn is sent late, see "A late turn" below); last word → sent was about 3.3 s there. A longer turn is decoded at the pause as before. The message is sent **as soon as it is ready**, as the person's own
  message through Conversation's send, prefixed `(voice) `, with the stable id `<streamId>:<turn>`. A turn is handed over
  once; a refused or failed send is reported, never repeated by the stream.
- **Entering voice mode tells the ferret, once per chat.** A `chat` start MAY carry `session`, a name the page mints when voice
  mode is turned on and keeps across reconnects (8–64 URL-safe characters); **without it the stream is exactly what it was** (no
  entry message), so a client that predates the field still streams. The ferret is told by **one message per chat, whoever is in
  voice mode there**: the machine holds a **claim per chat** (in memory, in the stream registry) that a stream and a phone's own
  engine both enter. The one that finds no live claim sends the message as the owner, `(voice mode on) Before you use any tool, send one short spoken message with real content: what you are about to do and roughly how long, or one clarifying question if my ask is unclear (then stop and wait). Never a bare "Okay" or "Sure". Then do the work and give the answer as its own message. I am listening and not looking at the screen: …` (`VOICE_ENTRY_MESSAGE`; the chat draws it as one quiet row "Voice mode on"), with the stable id `voice-on:<session>`; every other tab, device or engine that enters while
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
  - **Send / Drop.** The phone shows "Not sent: “…” · Send · Drop" (`app/components/kept-words.tsx`, in the `notices` slot beside the composer). `POST /v1/voice/kept/:turn/send` and `…/drop` take `{ferretId, streamId}` (the stream that offered the words: turn numbers restart on every stream, so a `(streamId, turn)` that is not the held entry answers 409 `kept_changed` and sends nothing); they are a person's, behind `voice.use`,
    and Send asks `fleet.use` again at that moment. Send delivers `(voice) <words>` under the turn's **original** id
    `<streamId>:<turn>`, so a double tap or a retry is one message (the Mailbox ledger); the second tap answers `sent` (the entry
    stays, marked sent, until it expires) and does not send or audit again. A refusal (`send_refused`, 502) keeps the words kept.
    Drop is idempotent. Neither route returns the words.
  - **A restart is said.** A stream that closes abnormally (no code, 1001, 1006, 1012…) with a turn open and no outcome loses
    that turn; the Talk button's notice adds "The connection dropped — that turn may not have been sent. If it is offered back as “Not sent”, tap Send; if not, say it again." (it cannot know whether the machine kept the turn, so it never says it was lost) (`lostATurn`, `turn-loss.ts`); the same stream is then reopened under the same session (voice-mode.md › Machine only).
- **Words while you speak.** The sherpa engines have no streaming decode, so the turn so far is re-decoded: the **first at 0.6 s
  of speech, then every 1.2 s** (round 11, slice S2; the first words were at 1.3 s before). **Native** keeps this up for the
  whole turn (it decodes 14 s in about 1 s; before, the words froze from 5 s to the end of the turn: 10 s on a 13 s clip):
  past 12 s the words are **cut by time, never matched by text** (`settleWindow`): a word that ended 5.8 s before the end of
  its decode is settled and never changes again, and each later decode is of about the last 8 s, starting 1 s before where
  the settled words end (on the decoder's 80 ms frame grid) and keeping only the words the engine's own token times put after
  that point, so no word is doubled or erased. An engine that reports no word times decodes the whole turn instead. An
  interim decode that took over 1 s makes the next tick wait. **WebAssembly** (5 s of speech decodes in about 1.9 s, above) keeps the 5 s cap and
  its last words until the final decode. Past that the final decode has 20 s plus half the audio's length. **Interim words and the early decode are best-effort**: while one
  runs the VAD cannot look, so the audio that arrived meanwhile is scanned in full afterwards (no voice is skipped, the
  pause is still heard) and is not counted as unseen; the engine is then left alone for as long as that decode took (a
  busy engine skips interim words, it never queues them); one that runs over its budget is dropped, not a lost turn.
- **A late turn is sent late, whole, and said out loud.** On the WebAssembly engine the pause check and the decode share ONE thread, so a
  live-words decode that is running holds the pause check back; the sound is all in the buffer, only the check is late. The turn waits for it: up to
  **20 s** of sound the VAD has not had (`BEHIND`), and a final decode of **20 s plus half the turn** (`FINAL_BASE_MS`). The buffer's cap is a whole turn
  plus that wait (**140 s**, 9 MB; the buffer grows by doubling to the same 160 s block as before). One 5 s sentence, last word → send, by decode time over sound
  time: 0.36: 3.8 s (as before); 0.6: 4.8 s; 1.0: 10 s; 1.5: 10.8 s; 2.0: 16.2 s; 3.0: 29 s (before: lost, or only its end sent). Two 5 s sentences 2 s apart at 1.2 are both sent, in order.
  - **Never a turn without its beginning.** A turn given up while the person is speaking (`engine_behind`) skips the rest of that sentence until a real pause
    (`headless`): up to the FIRST pause (the pause length) between two stretches of voice in what is looked at, or a gap a mute left, and what follows is a new sentence
    that is looked at at once, even when the look was slow; a mute ends the sentence (what follows it is whole). The old silent 5 s cuts are gone. A final decode that fails
    keeps the sound that came after it: that is a new sentence. Sound dropped at the buffer's cap fails the turn too (never sent with a hole). Long-waiting
    sound that holds only silence is not a lost turn.
  - **Said while it waits.** A page that sent `behind: 1` in its start record (like `timeline: 1`; both are inside the contract hash, so an older page or daemon never opens the stream) gets
    `behind: true` in the snapshot while more than 2 s of the open turn's sound is not looked at yet or its final decode has run more than 2 s; it is absent otherwise
    (a stored page never sees it). The Talk button says "Still working on what you said. It will be sent. No need to repeat it.", the call bar "Catching up", and the link switch does not
    count it as a bad connection.
  - **What happens to a late turn.** The person goes on speaking: the sound waits (two messages in order with a pause between, one without). Mutes: what was said before the mute is still sent, late.
    Two sentences said during ONE long wait (a long final decode) are sent as ONE message after the first: nothing is lost, they are not split at the pause. Ends the call or the page goes: it is NOT sent, as before, and if the last snapshot said `behind` the notice says "Your last words were not sent."
- **Fails out loud.** More than 20 s of audio the VAD itself has not had (`engine_behind`) or a FINAL decode over its
  budget (`engine_timeout`) loses that turn, with a sentence ("That was not sent. Please say it again."); three lost turns in a row end the stream (`engine_overloaded`, 4450). A speech host that cannot load speech
  ends it at once (`voice_not_ready` or `engine_failed`). Audio is never silently skipped inside a turn. Only the engine's
  public API is used: the load generation and the idle unload are the engine's own, and a load superseded by an unload is
  asked again once.
- **Misheard names and files are repaired from the conversation (owner bug V4, 2026-12-17).** Beside the fixed product glossary
  (`glossary.ts`), a turn's words are repaired toward the RARE terms of the ferret's last 8 messages (both sides, ~2000
  characters): identifiers, file and branch names, CamelCase / snake*case / kebab-case words, words with digits, `code` words
  and names capitalised mid-sentence — never an everyday word (`contract/common-words.ts`, the list dictation reads too).
  "parakeet session dot ts" becomes `parakeet-session.ts` and "cocoa row" becomes `Kokoro` when they were just discussed.
  **No model, no network, no fetch in the turn:** `context-feed.ts` keeps one snapshot per ferret (the Conversation port's
  `transcript`, newest 8, scheduled after the first lookup returns and again once the snapshot is 8 s old; a failed read keeps
  the old snapshot; memory only, 16 ferrets, one active refresh per ferret). `context-terms.ts` does pure, bounded work on it
  (≤ 600 heard words, runs of ≤ 8, ≤ 64 terms, candidates of ≤ 120 characters, banded edit distance, and one work budget per turn: past it the rest of the turn is copied as heard, so a turn is less repaired, never slow; design target < 5 ms). A read that never answers is given up on after 10 s.
  Finalized words are repaired once, then sent and displayed unchanged. A stop word (stop, wait, no, pause, cancel) or stop phrase (hold on, shut up) is never rewritten and never inside a repaired run, bare or inside a phrase ("cancel that" stays as heard).
  **The rule is the glossary's: a wrong rewrite of everyday
  speech is worse than a mishearing left alone.** A heard everyday word on its own is never rewritten; a near miss is a few
  letters of \_sound* (at most a quarter of the word, none under 6 sounds), a run of several words must also keep the term's
  consonants ("cocoa row" is Kokoro's k-k-r, "coke of" is not), and a term made only of everyday words is never a target.
  A compound identifier heard as several words needs an explicit code cue: a preceding "class" / "function" / "file", a
  spoken mark, or code punctuation. "Read that reply out loud" stays as heard; "class reply out" can become `ReplyOut`.
  A term with digits ("Train2") is a target only when a digit or number word was heard, and one heard word is judged by its own length, so "train" and "speaker" stay as said. A word that already is a term is left alone. Off with `voice.yaml` › `contextTerms: false` (default `true`);
  off is the glossary alone, exactly. The per-turn log line `voice.stream.context` carries NUMBERS only (`terms`, `repairs`,
  `ms`), never a word.
- **Never stored.** Audio lives in the stream's memory for the turn and is dropped when the turn ends.
- **Declared gaps.** The browser cannot yet see the socket's back-pressure (`PluginSocket` has no credit signal), so it
  does not stop at "2 s of audio it has no credit to send" (the machine side does: above). **Opus on a real iPhone or Android
  phone was not measured** (G): WebCodecs `AudioEncoder`/`AudioDecoder` is the first choice, checked when it is made, within 500 ms (the encoder must
  answer exactly the class's packet size, and the decoder must turn one known packet into 40 ms of sound, or the WebAssembly worker is used), and desktop Chromium 154 was measured to pass
  that check end to end; Safari on iOS before 26 has no WebCodecs Opus and takes the worker. **A decoder that answers at 32 or
  48 kHz is kept** and brought to 16 kHz by keeping every 2nd or 3rd sample (B5-7: Android's own Opus decoder answers at 48 kHz,
  G, read not measured on a device). **The WebAssembly worker cannot run under the app's CSP** (measured in Chromium: opusscript's
  glue builds functions from strings, an `EvalError` without `unsafe-eval`), so a browser with no usable WebCodecs Opus cannot play
  the machine's voice: the player opens its decoder inside the tap and says so (`failed()`), Hear it says it in words and voice mode
  reads replies in the device's own voice. Before, that browser played nothing while Hear it said "Spoken by". The nonce proof is stricter than the design's text (an echo issued after the pause, not any echo within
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

### A refused turn the person can claim (echo), and near-the-reply from the page's marks

- **Echo is a claimable refusal.** A turn dropped as the reply's own words ends `dropped`, code `echo`, as before. The daemon now
  also **keeps its words in memory** (`SpeakerGate.keepEchoed`, the same `DroppedTurns` the lock's drops use, so "That was me"
  sends them once under the turn's usual send id) and the outcome says `claimable: true` (`TurnOutcome.claimable`, optional).
  **Not kept, and no `claimable`, when the lock heard only another voice** (at least one window and every one labelled `other`):
  that is a television, not the person. A short answer the lock calls `unsure`, and a lock that is off, are kept. A kept echo
  teaches the voiceprint nothing (its windows are not stored). A page sees the chip only when `claimable` is set; an `echo`
  without it stays silent, as before.
- **"Near the reply" is read from the page's own `heard` marks** on a page that sent `timeline: 1` (`CaptureClock.heardNear`:
  a heard unit, or one within `ECHO_TAIL_MS` (2 s) after a run of them). The echo guard and the speaker lock both read it, so
  sound the phone lost while the reply played cannot shift it. A page without `timeline: 1` keeps the daemon's own projection.
- **Log numbers (never a word).** `voice.stream.echo_dropped` and `voice.stream.dropped` carry: `sinceReplyEndMs` (from the marks
  when the page has them; 0 or less means during the reply), `over` and `near` (began over the reply, or only near it; echo line
  only), `lock` (`off`, `learning`, `locked`), `windows`, `me`, `other`, `unsure`, `best`, and `onlyCaller` (only while locked:
  true when there is at least one window and every one is `me`). They are cleared at the start of every turn's end, so a held or
  no-words turn never carries the last turn's numbers.
