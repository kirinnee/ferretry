# Voice: voice mode

> Part of the voice docs: [index](../voice.md). Hands-free chat with one ferret: the Talk controls, machine-only listening, barge-in, first-run setup, pause detection, and the agent gate. The machine's engine is [host.md](host.md); the stream is [stream.md](stream.md); what is spoken back is [reply-voice.md](reply-voice.md).

### Voice works inline: the Talk controls (there is no overlay)

Hands-free chat with the ferret whose page you are on. **Voice mode** is a button in the composer's tools
(`composer.tools`, beside dictation; **the built-in layouts list `voice-mode-button` by name**, because a layout that lists a slot draws only what it lists); idle it is the one **Talk** icon (44 px target, name "Start voice mode"), and Settings › Voice › Voice mode opens with one line that points to it.

**There is no overlay, no panel and no "tap to wake" screen** (owner, 2026-12-12: "just remove the overlay, the chatting thing looks good without the overlay"). Voice works **in the ordinary chat**: what the machine hears arrives as the person's own message (the machine sends it after the pause), and the reply is read aloud from the transcript. The composer is **never hidden or replaced**: the same box, the same draft. The only thing voice mode draws is in the composer's row, where the Talk icon was (owner, same day: "a waveform that reacts to the user's voice would let them know their voice is being recorded"; "a button that can either mute the LLM speaking, or mute the mic"). While it is on, the one icon becomes four small controls, and **no word about listening or speaking is drawn** (the one sentence for a screen reader is clipped out of sight):

1. **A live waveform** (`app/components/talk-waveform.tsx`, `aria-hidden`) that moves with the loudness of the sound this device is picking up, so the person _sees_ they are being recorded. The level is measured from the very samples that leave (`lib/voice-mode/mic-level.ts`: the runner calls `setLevel` on the store for each microphone unit), with the noise gate the dictation meter uses, so silence is flat and nothing moves it but the microphone. **Reduced motion** swaps the moving bars for one level bar (`paintInputLevel`'s own rule).
2. **Mute microphone** (toggle, `aria-pressed`, name "Mute microphone"). The stream stays open and every unit that leaves is **silence: zero samples, never the room** (the microphone makes the silence where it captures; see [The stream](stream.md)); the waveform goes flat. The stream keeps its constant shape, so the track stays open and unmuting is instant. On = a different icon (the mic with a bar), a filled warn ring and `aria-pressed="true"`: never colour alone.
3. **Mute reply voice** (toggle, `aria-pressed`, name "Mute reply voice"). The reply **text still arrives** in the chat and **nothing is spoken**, by the machine's voice or the device's: `ReadAloudController.setSilent` finishes a reading at once with no sound (so nothing reads it later), turning it on stops one under way with no word to the ferret, and the live-lines sink refuses a line at the door so nothing is sent to the machine's voice. The microphone is untouched. On = a speaker with an X, the same ring.
4. **Reply speed** ("1.5×", `app/features/reply-speed/`). One press goes to the next of 1, 1.2, 1.5, 2, 2.5, 3, 3.5 and 4×, and from 4× back to 1×. It changes the voice that is heard: the computer's (`replyVoice.speed` in `voice.yaml`, from the next sentence) or, when this device speaks, this device's. **Said aloud**, a turn that is only that wish does the same and is no message: "speak faster", "talk a bit slower", "back to normal speed", with a "please" or "can you" around it. A bare "faster", "slower" or "normal speed" is that wish only when it is said over the reply: after it, it may be the answer to what the ferret asked, and is sent. Each time one line says so: "Reply speed 1.2×. Not sent to the ferret." The call's own computer is changed, whichever other one is open (`contract/speed-words.ts`; codes `speed_faster`, `speed_slower`, `speed_normal`). "Make the build faster" is sent as always. When the computer cannot keep up at the speed asked for, one line under the controls says which speed it speaks at. No button with ElevenLabs: its speed is not set here.
5. **Stop** (name "Stop voice mode"). Ends the listening **and** the speaking: tells the machine, closes the stream, stops the microphone, stops a reading.

Both toggles belong to the person and live in the voice-mode store with the session (`muted`, `replyMuted`), so a stream reopened under the same session keeps them (every new stream has a new microphone, so it is told the Mute on screen before its first unit; a chat stream that is not told starts **muted**), the lock screen's Pause/Play are the microphone toggle, and a new voice mode starts with both off. Each control is the composer's own button size (44 px under a finger, 36 px for a mouse, like every other control in its row). On the **drawer-width (phone) composer** the four would leave the field about 40 px, so they take their own line inside the same box, under the field (`voice-mode.css`).

Voice's own code is `app/components/voice-mode-button.tsx` (the controls), `talk-waveform.tsx`, the runner `voice-mode-panel.tsx` (the file keeps its name; it is not a panel: it renders nothing of its own beyond the notices below), and `app/lib/voice-mode/voice-mode-store.ts`. The runner is mounted through Conversation's **`conversation.composer`** slot (it draws the chat's composer exactly as it was, plus the notices; the chat offers the slot only on a ferret's own page, never under an agenda item's reply box). It tells the store what it is doing (`setStatus`: the state, whose voice is heard, one sentence) and the Talk controls show it: the sentence is the Stop button's tooltip and a short word in its screen-reader live region.

What is still drawn beside the composer, and only when it is needed: **a notice** when voice mode could not start or stopped by itself (with its buttons), **a Resume notice** while the microphone is paused and only a tap brings it back, and **the words the machine kept** ("Not sent: “…” · Send · Drop"). None of these is a status bar: they are absent in the normal course of a chat.

- **The call goes on when you leave the chat for a page that is not another ferret's chat** (owner, 2026-12-21: "can it be moved to the background and the convo is always there now?"; since 2026-12-25 it does NOT go on to another ferret, see "Voice mode belongs to one ferret" below). A call belongs to the ferret it started with, like a phone call: Home, Settings, Agenda and Board leave it running with the call bar. It is run by a **call host** (`app/features/call/`), Voice's background view (`shell.background`), mounted once per machine outside every page: the stream, the microphone, the speaker lock, barge-in and the reply reading all live there, and the chat's composer is only a view of them. The host reads the ferret's replies through Conversation's `conversation.follow-ferret` action (the chat's own reads and live stream with no page), so a reply is spoken whatever page is open. During a call a tap or a key never stops what is being said (on the call's own chat either): only the person's voice or a Stop button does.
- **Under an overlay** (an agenda item over the chat) the call's chat stays mounted but cannot be seen or pressed, so it does not count as on screen (`usePageCovered`, `call-view.tsx`): the call bar with Mute and End comes, the call goes on, and closing the overlay gives the chat its controls back.
- **The call bar** shows on every page that is not the call's chat: one row under the top bar, in the page's flow (it covers nothing), with the ferret's name and one word for what the call is doing (Starting, Listening, Speaking, Working, Muted, Mic paused, Asks you, Connecting), which opens that chat again; **Mute mic**; **End call**.
- **Voice mode belongs to one ferret** (owner, 2026-12-25: "when switching to other ferrets, voice mode should NOT be allowed"; this REPLACES the 2026-12-21 decision that a call goes on when you leave the chat, for a move to another ferret's chat only, and the question "End it and start one here?"). The moment another ferret's chat is OPENED, the call with the first ends there and then: the stream is closed, the microphone released, what the device was saying is stopped, and the new page says one plain sentence, "Voice mode ended, because you opened another ferret." (a dismissable notice above its composer, gone when another ferret is opened; with " Your last words were not sent." added when words the person had said were not yet a message: the machine was late with them, holds them, or had not finished the sentence; " Your last words may not have been sent." when they were final and being sent at that moment; nothing when they have a send id. The rule is the store's `end()` (`lastWordsNotice`), so the End button says it too, not only this page; a call that ends with a sentence of its own (the machine closed it, the ferret stopped, the microphone was refused) says that sentence first and the last words after it). It is not carried along and does not start on the new ferret by itself; **Talk** there starts it with one press and no question (there is no other call any more). Going back to the first ferret does not start it again. Home, Settings, Agenda and Board do **not** end it. **What "opened" means:** the voice-mode slot of a ferret's own chat page MOUNTS (`VoiceModeSlot`, which calls `CallBoard.opened`). Conversation mounts that slot only in a ferret's chat page and never under an agenda item's reply box (`session-chat-page.tsx`: `askId` set draws the plain composer), so a chat of another ferret drawn small (an agenda reply box, a preview) is NOT "opened"; a re-seat or a re-render never counts, only a mount. On a switch React unmounts the old page before the new one's layout effects run, so the call (kept by the host, not by the old page) is still there when the new page asks. A page reload ends every call, so nothing is carried over it. Pressing Talk does a speech install in the background only for the press that is still wanted: opening another ferret makes an older waiting press stale, so it never starts by itself later.
- **One press to the fast voice** (lori's order from lizzette, 2026-12-25; `app/features/settings/fast-voice.tsx`). A computer that fell to the slow engine (`view.runtime.kind` is `wasm` and `upgradeBytes` is there, in `GET /v1/voice/engine` for hearing and `GET /v1/voice/reply-voice` for the reply voice) stayed slow until "Switch to the fast voice" was pressed in Settings once for each. Now ONE press does both: a row on top of Settings › Voice › Voice mode ("This computer uses the slow voice. The fast one is much faster (N MB)." and **Switch to the fast voice**; one progress for both; a part that did not switch says ONE short sentence, "Could not switch. The slow voice keeps working.", and the button says Try again; in the notice the two buttons stand side by side), and, while a call is on, ONE notice above the composer with the same press and **Not now** (put away for this computer under `fy:voice:fast-voice-offer`, the machine and the size, so another size or machine shows it again). The two single buttons stay only for the other engines ("Switch to the picked voice"). No contract field, both install routes already existed, and nothing is downloaded without the press. **What an install does to a running call** (read in `daemon/lib/engine/engine.ts`, `unloadWhenFree`): the files download while the call goes on, and at the end the loaded engine is let go once no turn holds it, so the next turn loads the fast one; the notice therefore says "Your call goes on. Hearing pauses for a moment when it switches." (not measured on a real machine: the daemon's unload is read, not timed).
- **One call at a time.** A call also ends when its machine is unpaired or voice is no longer allowed on it, and when its ferret is removed (the machine answers "not found" for it twice; a lost connection or an old machine's missing route ends nothing): the microphone is released and the bar says why. Any call that ends by itself with a notice keeps that notice in the bar until it is dismissed. A page reload ends it.
- **Pressing it** is `app/components/begin-talk.ts`, the same function the notice's **Retry** runs. It reads `GET /v1/voice/engine`:
  speech **ready** → voice mode starts, and the call tells the machine once to load its models (`POST /v1/voice/warm`, voice.use, answers
  202 and never an error the person sees; it ends with the call): the stream opens only after the browser has its answer about the microphone, and the load must not
  wait for that; unused, the models leave memory a minute later (`host.md`, "Memory"); **not installed** → **Talk starts the install** (`POST /v1/voice/engine/install`, owner decision
  D2, 2026-12-12) and the notice above the composer (`app/components/speech-install-offer.tsx`) shows the size (about 700 MB) and the machine's
  progress, then **starts voice mode by itself** the moment speech is ready; an install that **failed** says why and offers Try again; the
  machine **cannot be reached** → one sentence ("<machine> cannot be reached. Voice mode listens on your machine only, so nothing was
  started.") with **Retry**. In every case the composer stays where it is, and nothing is started on this phone.
- **The composer is never hidden or dropped.** The runner draws the chat's composer in the same place, shown, so the draft,
  caret and attachments are exactly as the person left them. Nothing is sent from the draft.
- **One `chat` stream** (`purpose: 'chat'`, this ferret) opens as soon as voice mode is on, and every stream rule above holds:
  the **machine** sends each utterance once, right after the pause (owner decision O1), as the person's own `(voice) `
  message; a device that stops answering sends nothing; muted time is zero samples; the chat needs `voice.use` AND
  `fleet.use`. The runner only reports what the machine reports, as one sentence (the Stop button's tooltip): **Loading speech on <machine>…**, **Listening**, **Hearing
  you…**, **Muted**, and **Working…** while the ferret's turn runs. The live words are drawn as a **grey draft bubble** at the bottom of the chat, just above the composer (round 11, S1; `app/components/live-draft.tsx`, state in `app/lib/voice-mode/draft.ts`): "…" when the machine hears speech, each revision of the words REPLACING the last, the final text at the pause, and gone the moment the chat has the real message (the row whose send id is `<streamId>-<turn>`). It is screen-only: the ferret only ever gets the final text. A turn that is dropped, failed or cancelled, or Mute, leaves no bubble. Reduced motion: no fade. A turn that ended badly adds its sentence ("The machine could not turn that into words. Try again."). The ferret's turn is the chat's own live reading, handed to the slot, so an unread or cached turn is
  never claimed as working.
- **Replies are spoken, by the machine's voice when it has one.** Voice mode turns **Auto-read** on for that ferret whatever the
  device's switch says (the switch itself is untouched); a `<voice>` reply is what it reads (unit 1). While voice mode is on, the
  page's read-aloud controller speaks through the machine's reply voice over the same stream (`createMachineSpeaker`,
  attached with `ReadAloudController.attach`), and the stream is opened with `reply: 'machine'`. A machine that does not
  speak (`absent`: no reply voice, too slow, not started) leaves the WHOLE call to **the device's own voice**, decided before the
  first word and said on the page ([one voice, always](reply-voice.md#the-reply-voice-kokoro-on-the-machine)); a voice that fails later is
  never replaced by another. While a reply voice is still **loading** the first line waits on the page, 10 s at most. The sound
  output is made inside the tap on the Voice mode button and handed to the runner (iOS lets sound start only from a tap).
  **The microphone stays open under the machine's voice** (echo cancellation is on in the capture) **and is muted under the
  device's voice**: a speech-synthesis voice is not part of the page's audio graph, so nothing proves the browser removes it
  from the microphone, and the machine would send the reply back as the person's own words. The Talk button's sentence says which is on.
- **It ends, and says why.** **Stop** tells the machine, closes the stream, stops the microphone and the reply voice. A refused permission (the machine's own sentence, or one for its close code: 4401 voice, 4403 fleet), a
  refused microphone, or a browser that cannot open a stream also give the composer back and leave one sentence above it until
  dismissed. A stream that is lost any other way does not end it: it is reopened (see below). Leaving the
  chat, or a question taking the composer's place, ends it; it never restarts by itself on return.
- **Measured here (2026-11-24, real Chrome, real engine).** Chrome's fake microphone plays `clip-5s.wav` ("Please fix the
  login redirect and run the tests again", with 1 s of silence before it) into the shipped `browserMic`; the stream
  runs over a WebSocket to the daemon's real `VoiceStream` and the real Parakeet + Silero (`tests/realworld/voice-mode.realworld.test.ts`,
  `FY_VOICE_MODE_REAL=1`). (Before the overlay was removed the panel showed interim and firm words; the machine's own sends are unchanged.) The machine sent
  **one** message, `(voice) Please fix the login redirect, and run the tests again.`, id `<stream>-1`, and nothing more over
  3 s of trailing silence and End. **From the last word to the send: 3.1–3.2 s** in four runs (the 1.5 s pause, then the
  final decode, then the nonce echo). The ferret was a recorder, not a live one: a real ferret needs a harness login and spends a
  turn, and the send is the same function the daemon hands the stream.
  **A finding about the stream, not the interface (answered):** on a busy box (load average 7–10) **6 of 12 runs lost the turn** with
  `engine_behind`: an interim decode that took over 2 s tripped the stream's "more than 2 s of unseen audio" rule. The stream now waits for the decode:
  a turn is given up only after 20 s of unchecked sound or a final decode over 20 s plus half the turn, a late turn is sent late and whole (the Talk button
  says "Still working on what you said. It will be sent. No need to repeat it."; the call bar "Catching up"), and a turn that is given up says "That was not sent. Please say it again."
  (`docs/voice/stream.md`, "A late turn is sent late").
- **Declared gaps.** A keyboard shortcut and a palette entry for it are not built.

### Machine only: no phone engine (r11 S3)

**Built (voice round 11, slice S3; owner decision 2026-12-12: "…we dont need phone side transcription at all").** Voice mode listens
on the machine and nowhere else. The phone's own recognition (the browser's `SpeechRecognition`, the on-device dictation engines) is
**dictation's** (the mic in the composer, which keeps its own engine choices, decision D1) and **no code path reaches it from voice
mode** (`tests/unit/app/voice-mode-machine-only.test.ts` reads the source). What the phone keeps in voice mode is its **reply voice**
(`speechSynthesis`, [reply-voice.md](reply-voice.md#the-phones-own-voice-b5-12)) and the microphone it captures. The phone loop, the
phone's own send, the "Keep audio on this phone" setting and the one-line phone banner are deleted.

| What happens                                                                                                | What voice mode does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The machine cannot be reached on press                                                                      | A notice that says so, with **Retry** (`data-voice-mode-retry`). No browser recognition is started.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| The machine has no speech installed                                                                         | **Talk starts the install**, shows its size and progress, and starts listening when it is ready (D2).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| The stream is lost (a close with no code, `1006`, `1011`, `4408`, `4429`, `4450`, a restart)                | The **same session** is reopened (`lib/voice-mode/turn-loss.ts`): the Talk button says "Reconnecting…" until the new stream's first snapshot; the tries come after 0.5 s, 2 s, 5 s, 10 s, 15 s, 20 s and 25 s more (77.5 s in all: a connection limit lasts up to 60 s; six tries at most in any minute), and a wait of 5 s or more, or one because there are too many connections, is said above the composer with its seconds (`app/components/retry-note.tsx`); a turn that was open when it dropped says so (`RESTART_SENTENCE`). Before each try the machine is asked about its speech: no speech → the install offer, not a loop of refused streams. After **7** tries in a row the notice says it could not reconnect, or that there are too many connections, with **Retry**. A refusal of permission is not tried again: `4401`, `4403`, or a `403` before the stream opened end the call in the machine's words, and a `401` (the machine wants an unlock) ends it with **Retry**, which asks for the unlock. `4429` is two things: the machine's own close (`STREAM_CLOSES.busy`, its reason) is about voice chats, any other is a full link. |
| A refused permission (`4401` voice, `4403` fleet), no room in memory (`4413`) or the machine's own sentence | Voice mode ends with that sentence. Not reopened: the machine would refuse again.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| A slow link (high performance mode, or a link that reads as B)                                              | The machine is still asked and its stream is still opened, in the **smallest class (A)**. Never a hand-off.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

**A call opens in one class and stays in it (V-2; owner call 2026-12-20: "the voice keeps changing").** A class change reopens the
stream, and the reply's sound in class A (16 kbps) is a different-sounding voice from clean (32 kbps), so the runner opens the machine
stream **clean** (the detector's reading at that instant is a flap, not a verdict, and its "saver" is the detector's own call, never a choice of the
person's: Connections has no switch that forces it, so no call opens in A today) and keeps it there (`app/lib/voice-mode/link-switch.ts`; the thresholds are Connections', read through `currentLinkClass`, never copied here).
It re-asks on a **fixed 10 s timer** and steps down to A **once**, only when the link has **failed to carry the stream for 60 s without a
break** (EVERY boundary in that time the detector read worse than clean, or the backlog trigger said the stream was not being carried; one
good boundary starts the wait over, and so does one where the stream is not ready yet, a turn, the reading or a live line is active, the ferret's own turn is working, or the timer missed a boundary (a gap past 1.5 intervals: a hidden or frozen page),
so two bad samples a minute apart across a busy stretch never add up; the count starts at the first boundary of a ready stream; the 2 s backlog alone is never enough). It **never steps back up** during the call, and when it
has stepped down the Talk button's status line says "Slow connection: lower sound quality." for the rest of the call. The step itself drains first: the old stream is closed only once the machine has looked at every unit
already sent and **no line of its voice is playing, waiting or reading** (never mid-reply; bounded by `SWITCH_WAIT_MS`, 30 s; past the bound it is given up, never forced, and the
60 s wait starts over). The stream is reopened under the same session, so the ferret is not told again. The backlog trigger is more than
2 s of audio sent and not yet looked at for 5 s, while the machine is idle. Talk to test and the reply voice's "Hear it" open in the class the link reads as (B opens as A).

**Open (2026-12-26): the row could say "this is the answer".** With Speak progress off a narration line is skipped only when its tool call is already there when it lands (a line is never held). Every text record of Claude carries `stop_reason` (`tool_use` or `end_turn`; seen in 26,000 records, never empty), so the transcript row itself could say "this is the answer" or "a tool call follows" with no wait. It needs a field on the transcript row, so it is not built. Measured on this box: of 113 voice-tagged text records in real transcripts, 40 were followed by a tool call and only 2 of those were not the first line of their turn (about 2 % of tagged lines): the ferret's instruction tags only the opener and the answer.

**Declared gaps.** A stream that dropped takes its open turn with it (the machine's memory held it): the notice says the turn may not have
been sent, and the words the machine kept are offered back as "Not sent". Reconnecting is judged by the first snapshot, so a machine that
accepts the socket and says nothing reads as "Reconnecting…" until the silent-phone rule closes it. Real-device proof is the owner's.

**Measured here (2026-12-12, real Chrome).** `tests/integration/app/voice-mode-inline.visual.test.ts`: the machine's stream is
dropped 600 ms into a chat (`1006`); the panel reopens it under the same session and the controls carry on, with no line above
the composer. A machine unreachable on press leaves a notice with Retry and starts nothing; a slow link opens the stream in class A. At 390 and 1280 px, light and dark: no sideways scroll, controls at the composer's own size, the composer never hidden; the waveform moves with a loud microphone and is flat when it is muted (no loud unit leaves a muted microphone); reduced motion draws a level bar; a muted reply voice speaks nothing and sends the machine's voice no line.

### Hands-free on the phone (V-7)

Voice mode is for a phone that is put down. What is left of V-7 is **the Screen Wake Lock (D)**: held while voice mode is on
(`navigator.wakeLock.request('screen')`, by either engine's runner; `app/lib/voice-mode/wake.ts`), asked for again when the page
is visible again (a browser lets go of it whenever the page is hidden), released on Stop or when the runner goes. A browser
without a wake lock, or one that refuses, gets nothing: the conversation works the same and the screen may sleep.

**Removed with the overlay (2026-12-12):** the **pocket view** (the black "tap anywhere to wake" screen after ten quiet seconds) and
**"Data used"** (the stream's byte counters under the status line) were parts of the old panel and are deleted, with their idle watcher,
tests and baselines; nothing is kept behind a flag. The waveform in the composer is what tells the person they are being recorded.
**Keep Ferretry open: gone (V-11).** The banner that said "Keep Ferretry open while talking" is replaced by the real state, see
[Voice mode in the background](#voice-mode-in-the-background-v-11).

**Measured here.** `tests/unit/app/wake.test.ts` and the runner's own test cover the lock being asked for again, no stacked lock, a
lock granted after Stop being released, and an unsupported or refusing browser.

### Voice mode in the background (V-11)

The owner asked (9 Dec): "can the voice mode exist in background (like we switch out)?" V-11 does what a web page can do about it and
**says plainly what it cannot know**. Labels: **D** read in code, **G** guess, **M** measured (nothing here is M: no real phone yet; T-2).

- **One sound output (D).** `app/lib/stream/media-output.ts`: an AudioContext writes to a `MediaStreamAudioDestinationNode`, and ONE
  `<audio playsInline>` plays that stream (`srcObject`). The reply voice (`reply-player.ts`) and the earcons share it, so iOS sees media,
  not "ambient" WebAudio. It is made and started inside the Voice button's tap (`unlockVoiceOutput`), paused when the LAST voice mode ends (`holdVoiceOutput`: two chats in voice mode share the element, and one ending never silences the other). Only voice mode's own player borrows it (`createVoiceModePlayer`); any other player (Settings › Voice › Hear it) keeps a context of its own, so it never writes into a paused element. The player's
  scheduling, barge-in, hush and "what was heard" are unchanged. **Not known (G):** whether iOS keeps a `srcObject` stream alive in the
  background; the research note's evidence is for `<audio src>`. T-2 settles it; the fallback (decoder to a blob/MediaSource `<audio>`) is not built.
  **A refused or OS-paused `play()` is not swallowed:** the sound goes to the real destination so it is never lost (logged as a code, e.g. `NotAllowedError`, never a message), and the element is played again at the start of each reply, when the page is visible again, and on the lock screen's Play.
- **Audio session (D).** `app/lib/voice-mode/background.ts`: while voice mode is on, `navigator.audioSession.type` is `play-and-record`
  (iOS 17+ Safari) and what it was is put back on End. A browser without the API gets nothing.
- **Lock-screen controls (D).** Media Session: title "Voice mode", artist = the ferret's name (the chat's id shown as a callsign), album
  "Ferretry"; Pause = Mute microphone, Play = Unmute, Stop = Stop; the playback state follows the microphone mute; all cleared on End. Held for either engine.
- **Mic paused, not ended (D).** `mic-source.ts` tells the runner when the capture pauses: the track goes `mute` or `ended`, or the page is
  hidden and no sample has come for 1.5 s. Voice mode does **not** end: the runner mutes the stream **the way Mute microphone does** (zero samples on
  the wire, the machine told; the waveform goes flat), the reply voice keeps playing, and the status sentence says "Mic paused". When the page is visible again (or the
  track unmutes) the capture is reopened by itself with no tap and the sentence says "Mic back" for 3 s; if the reopen fails the sentence gives
  the reason and a **Resume** button (the one notice drawn above the composer for this) reopens it from a tap. A pause on a page that is already visible (another app took the mic, an interruption whose unmute never came) shows **Resume** too, because nothing else would bring it back. No synthetic audio is sent while paused. **The machine still ends a stream that
  sends no unit at all for 5 s** (`SILENT_PHONE_MS`): a paused capture whose audio callbacks still run keeps it open (the units are the
  mute's zeros), but a page iOS has truly suspended cannot send anything, and that stream is lost like any other (it is reopened
  under the same session, "Reconnecting…").

Not testable without a real phone, and so not claimed (PR section `## Not testable without a real phone`): whether iOS keeps the mic,
keeps the `<audio>` playing, honours `audioSession`, shows lock-screen controls; whether echo cancellation and latency still hold through a MediaStream `<audio>`; whether Android Chrome 139+ freezes the page after 1 min.

### The machine speaks from the ferret's tail (V-3, daemon half)

A `chat` stream that asked for `reply: 'machine'` can follow its ferret's **Tail records** (`TailFeed`, Ferrets' port) from the
**end** and speak each `<voice>` line as the ferret finishes it, with no help from the phone: `daemon/lib/stream/tail-speak.ts`,
one `for await` over `subscribe(ferretId, 'end')`, started once the stream has claimed its ferret and aborted when the stream ends
(event driven: nothing is paged or drained; the step per record costs the turn so far, bounded at 256 rows of 16 KiB).

- **One reader.** The rules live once, in `contract/voice-reader.ts` (`createTailReader`, over the same `createReader` the phone's
  fallback uses): at the end of a turn (the tail's `end` label, and only that one) the daemon reads the tagged lines that were not
  said live. **An untagged reply is not read by the daemon**: reading markdown aloud is the app's rule
  (`app/lib/voice-chat/speakable.ts`, which a contract cannot import), so until V-3b it is read at the end of the turn by the phone
  path, and the daemon path leaves it as text. A line is progress only once a tool call follows it; lines that finished while nobody was looking, or that existed at
  entry, are consumed in silence. A line is `recordId#index` (a record keeps its id as its text grows).
- **A fresh cursor never replays.** It starts at the end, and a cursor that joins in the middle of a turn (a daemon restart, a new
  stream) reads the rest of that turn in silence until it witnesses a turn begin (a person's message or a turn-start record): no
  line is said twice, and what was missed is **shown as text, not sound**. A `reset` (the tail was rebuilt) re-anchors at the end
  with a fresh reader, after one tick so a feed that keeps resetting cannot spin.
- **A line that was talked over or failed is shown as text, not read again** on the daemon path: every line handed to the voice
  counts as said, unlike the phone reader, which reads an `unplayed` or `failed` line again at the end of the turn.
- **Size.** Only assistant text and tool-call markers reach the reader; a `tool-result` is ignored whole (its body is never read). A
  record's text over **16 KiB** is cut at a sentence and the rest is shown, not spoken.
- **Queue policy** (moved from the phone): a newer line takes back an older one that is known to be progress, is not the first of
  the turn and has not begun to go down (`ReplyOut.say` / `dropLine` / `hasStarted`). A line stays "begun" after it finishes, until a
  hush or drop, so a line the person fully heard is never taken back and the barge-in note still quotes it.
- **What is built, and what is not.** `StreamParts.tail` is wired `undefined` today (no port gives plugins a `TailFeed` until core's
  Wave C), so a machine speaks only what the phone sends as `speak` frames. The daemon path is proved against a fake feed
  (`tests/unit/daemon/stream-tail-speak.test.ts`); the phone stops sending `speak` in voice mode, `live-lines.ts` goes and a `speak`
  on a `chat` stream becomes a protocol error in **V-3b**, the PR that wires the real feed. Until then **no line is spoken by both**.
- **Measured (M, unit level).** Record in, first sound out: the voice is asked about 30 ms after the record (real clock, `tests/perf/daemon/stream-tail-speak.test.ts`: 29.9 ms on this box under load), and
  the first unit carrying sound leaves within one 200 ms downlink tick, against the 0.8 s bar. Fake voice and codec: this excludes
  the real Kokoro first-piece time and the network, which the V-8 rig measures on a live feed.

### The markers are typed parts, and speech always wins (round 8)

- **Markers.** The three notes voice mode puts in front of a person's words — the entry message `(voice mode on) …`, the cut note
  `[cut after: "…"]` and `(voice) ` on a spoken turn — are one grammar, `contract/voice-markers.ts` in Conversation's contract (written by
  Voice, read by every surface). The agent still gets the same words. The chat draws a spoken turn as quiet chips ("Spoken", "You cut in after: '…'")
  above the words (Voice's `conversation.row-body` panel) and the entry message as one quiet row ("Voice mode on"); conversation lists and previews show the
  words alone (the entry says nothing about a conversation); search matches and quotes the words. No notification carries a person's message text.
- **Speech always wins — on WORDS only (noise plan N1).** While the ferret is WORKING, **three real words** (not backchannel) or **one stop word** in the machine's
  words for a turn that opened while it worked ask `conversation.interrupt-turn` (the route behind "Interrupt turn": Claude Code interrupted, Codex's turn
  interrupted), once per working turn, and stop the spoken reply with it (`speech-wins.ts`). With the speaker lock `locked`, the page never stops the work for a BARE stop word (it still cuts the reply's audio at once): the work stop is the machine's judge for the person's own vouched stop, sent as a send-now that ends the active turn at once, so another voice never stops the work; a sentence with a stop word in it is speech and still wins on the page. One spoken turn is at most one work interrupt: the page tells the machine when it interrupts (the machine then sends that turn's stop plain), and the machine tells the page when it already sent the stop as a send-now (the page then leaves that turn alone; `stream.md`). **No sound can do it**: a cough, typing or a fan never interrupts work,
  because the ferret would redo it. The final words of the message that SENT the work (a turn that opened before it) are never an interruption. Under the phone's own
  voice the machine hears zeros, so nothing fires until talking over it has released the microphone. The phone's own engine (the fallback) does not
  interrupt work: it records only while nothing is spoken.
- **After a cut, nothing of that turn is said.** Talking over the voice, speech while the ferret works, or Mute reply voice drops every line still waiting for good
  (`dropped`, on the machine's voice and the phone's own), no later line of that turn is said (the page's reader and the machine's tail reader both stop), and the
  end-of-turn reading of it is silent.
- **Only the newest message speaks (owner 2026-12-24; replaces "every voice block is spoken, once" of 2026-12-13/20 and "the turn before keeps its place").** A
  MESSAGE is one assistant row (followed by its `speechId`, else its id); several voice blocks of the SAME message are all said, in order. The moment the first
  closed voice line of a NEWER message is there, everything of the older ones stops with a plain hush (`contract/voice-reader.ts`: `looked.newer`; the page's
  `use-live-voice-lines.ts` calls the sink's `quiet()` and stops the page's reading): the sound playing, the page's queue and the machine's, the end-of-turn
  reading and what it had queued. The person's own new message (spoken, sent or typed) does the same at once (`looked.newTurn`), so a block that closes in the same
  look as it is never said. A new message with no voice line stops nothing. A stop by a newer message is a hush only: the ferret is told nothing (the "cut after"
  note is only for the person cutting in). The daemon's tail reader (`daemon/lib/stream/tail-speak.ts`) follows the same rule: it takes back every line of the older
  message the machine still holds; a line whose first sound already went down cannot be recalled from the phone's player and stays heard (the cut note reports it).
  The end-of-turn reading then covers only the newest message, and only what of it was not said live.

### Barge-in: talking over a reply

While the **machine's** voice speaks, the microphone stays open and the page listens for the person. **Sound pauses, words stop, silence resumes**
(noise plan N1, `app/lib/voice-mode/barge-confirm.ts`):

1. **Sound → PAUSE.** **300 ms of sound** (`BARGE_IN_MS`) freezes the reply in place (`ReplyPlayer.pause()`: `AudioContext.suspend()`, so what was
   scheduled holds its place and `position()` stays put). The person still hears it go quiet at ~0.32 s. **The machine is told nothing**: no hush, no cut note.
2. **Words → STOP.** The machine already streams the words of the open turn (the live draft). At **two real words** (not backchannel) or **one stop word**
   (`contract/backchannel.ts`: `stop, wait, hold on, no, pause, cancel, shut up`; a stop word **the reply itself is saying** never counts while reply sound can still be heard (some played in the last 2 s; a queued, still silent line does not count), review 3423: it is taken out and the rest is judged as any words are, `barge-wiring.ts`) the reply is stopped for good: hush with the cut, the cut note, the rest of the turn dropped, and the
   status sentence says **Stopped. Go ahead, I am listening.** **Words stop a playing reply on their own**: no pause is needed first, because soft or short speech can be recognized without ever reaching the 300 ms of sound. Only words of a turn whose **speech began after the reply was first heard** count, decided **on the audio timeline, never by when the news of the turn arrives** (review 3358 fix2): both ends count the microphone's 40 ms uplink units from the stream's first; the page notes the unit it was capturing when the reply's first sound was in its player ("heard" is sound actually in the player, `remainingMs() > 0` or paused, not the reader being active, which starts while the machine is still making the first sound), and the machine says in which unit each turn's speech began (`began` in the snapshot, from its own speech spans). A turn whose speech began before that unit was said before the reply, so its late words, however they read and however late its news comes, are not an interruption; a turn the machine has not placed never cuts the reply; a pause likewise waits for that first sound. The machine sends the person's words after the pause as usual, so the person just carries on.
3. **Nothing → RESUME, unless the machine has a turn open over the reply (owner 2026-12-24: "the moment our voice runs, it SHOULD interrupt"; on a slow computer the words came later than 1.5 s and the old answer went on while the person talked).** While the machine has a turn OPEN (heard or being finished: the snapshot's in-flight turn, `turnInFlight`) whose speech began over the reply (placed, at or after the reply's first sound), **the pause HOLDS**, past 1.5 s and past 6 s (`barge-confirm.ts`, `turn()`). It ends one of two ways: the turn is **sent** (`last.outcome: 'sent'`, also a one-word turn) or has real words, and the reply is stopped for good (for **real words** a hush with the cut, which rides on that very message; for a **sent** turn a plain hush, `retire`: no cut and no note, because the message has already gone and a note now would be a second turn for one "Yes." whose row cuts the new answer again — castiel 2026-12-26; everything old dropped); or the machine **drops** the turn (backchannel, no words, echo, another voice, a failure), and the pause is given back at once. The last limit, for a turn that never ends (a TV keeps one open): **`HOLD_MAX_MS` 20 s**, then the reply is given back and that turn pauses it no more (the machine itself cuts a turn at 120 s). A lost stream or a mute still gives the pause back at once (`release`). The echo rule is unchanged: the reply's own words coming back never stop it, and the machine drops those turns. With NO turn open (a cough): if no qualifying words arrive within **1.5 s after the last loud unit** (`RESUME_AFTER_MS`), the player resumes from the same word. No hush was sent, so
   the machine dropped nothing and the ferret is never told. A noise that never stops gives the reply back after **6 s** (`MAX_PAUSE_MS`); a reply that ends under a pause,
   a muted or paused microphone, or the stream ending also gives it back. A stop (or any `player.stop()`) un-suspends the output so the next reply is heard.
4. **A backchannel over the reply is dropped by the machine.** A turn whose **speech started while the reply was certainly being heard** (`ReplyOut.playingAt(onset)`: a page on the audio timeline says so itself: the machine reads the `heard` mark of the uplink unit the turn's speech began in, set by the phone when that unit was captured while its reply was in the player (or paused there), so both facts are on the phone's own clock and no uplink delay, constant or varying, can move a "yes" said before the reply into it (review 3361); for an older page, the onset is WHEN THE PHONE CAPTURED the turn's first speech sample, from its place in the uplink's unbroken 40 ms units tied to the stream clock by the earliest any unit arrived (`daemon/lib/stream/capture.ts`), never when it arrived or when a scan got to it, so a stalled uplink or a scan held behind a busy engine cannot move a "yes" said before the reply into it; the machine projects the run of sound the phone plays from what went down, each unit extending it by its own length; a hush ends the run where it is; and the first 500 ms and last 300 ms of a run are uncertain, so they never count — evidence of playback only, so a "yes" before any reply sound, right after a hush or once the sound played out is an answer) whose final words are only backchannel (`mm-hm, yeah, okay, got it, right, …`) is dropped (`code: 'backchannel'`, like `no_words`):
   it is not sent, and the page says nothing about it. The same words said once the reply is over ("yes" to a question) are sent as always.
   **A turn that is only a stop word** (`Stop.`, `wait`, `hold on`: `isStopWordOnly`) said over the reply is the cut itself, so it is dropped the same way (`code: 'stop_word'`) and never sent as words. The whole utterance "Stop it." (`isStopItOnly`, hesitations aside) counts the same, but only over a playing reply: in silence it stays an ordinary message, and "stop it from printing" is an instruction and is sent. The ferret still hears it once as the stop-and-wait message: through the page's cut note when the page cuts for it, or, when the page cuts nothing (the stop fell in the tail of a line, or the line was over), from the machine itself `STOP_ALONE_MS` (1.2 s) after the drop, under one stable send id; a cut that lands while that send is in flight adds no second one. Cutting the reply AUDIO is always safe (the page cuts on its own words; a stop word heard while the turn is judged another voice's is HELD, not dropped, and the DAEMON ties it to the caller BY TIME, since it holds both clocks: it moves the turn's published verdict from `other` to `me` only where a window labelled `me` (the caller, at least `bareStopScore`) overlaps, by at least 200 ms (all of it, for a shorter word), the audio where a stop word was said. Where the word was said comes from the engine's own word times when it gives them (the native engine's whole-turn decodes: `TurnDecode.words`), else from the audio the decode that first held the word was the first to hear (`TurnDecode.fromMs..toMs`: WebAssembly, and a native turn past 12 s, where a decode covers only a window of the end). The page, seeing that move while the turn is still heard, cuts the reply audio AT ONCE for the stop word it held (whichever revision held it, before the move or after it) and for any stop word after, so how soon the caller says "Stop." after a TV opened the turn no longer decides it. A window that scores as the caller anywhere else (her "yeah" over a TV) moves nothing, unless a TV stop word falls inside her ~1.5 s window (audio only, see the mixed-window gap), so the TV's own "no" and "wait" are taken for hers only in the declared gaps below; a turn that stays `other` never cuts, and no field is added to the snapshot. A turn another voice opened, with the caller saying "Stop." over it, is cut and its sound pauses. Such a turn (ever `other`) never feeds speech-wins, so the page never interrupts the work for it: the page never stops the WORK for it; the machine's judge does, once (below). Its two real words stay dropped, and the final judge's `me` alone, which for a short turn outside the reply can be the 8 s grace at 0.30, ties nothing, so a continuous TV does not cut the reply or interrupt the work on the caller's one "yeah" alone. After the move the other voice's own sound can pause and give back the reply again, never cut it. Declared GAP, open: an engine that gives no word times (WebAssembly, Google; a native turn past 12 s whose final decode has none) cannot place a stop word in time well enough to vouch for the work, so there a caller's "Stop." inside a turn another voice opened still cuts the reply AUDIO and sends a plain cut note, and the WORK is not stopped. Declared GAP, open: a stop word held whole by a window of hers is not told apart from the other voice's own stop word anywhere inside the RUN of her `me` windows (about 2.25 s for a short word such as "yeah": two windows, 0.75 s apart; only a word straddling the outer edge of the run is excluded): the daemon has no voice evidence at word grain, so that rare mix, over or just after the reply, stops the work once (a false stop costs little; a lost one lets the work run on). The same holds when a TV's window is misscored `me` (at least 0.40) and holds a TV stop word over the reply: that is inherent to the window label being the voucher. Declared GAP, open: a "That was me" claim of that dropped turn made before `STOP_ALONE_MS` (1.2 s) settles the stop sends the turn's words (the TV's among them) and no stop-and-wait (rare: it needs a tap that fast). Declared GAP, open: a caller whose window inside such a turn scores under 0.40 (mixed with the other voice) is not heard as `me`, so the page does not cut for it. Declared GAP, open: the window is 1.5 s long, so a caller's window that scores as her and also covers a TV's stop word (her "yeah" within about a window of the TV's "no") ties that word: the reply audio is cut (never the work). Declared GAP, open (timing): a caller's "Stop." said in the last ~0.75 s of a turn another voice opened gets no page AUDIO cut, since the window that holds it is made after the turn ends. The WORK stop goes once, through the same path (below).) **The caller's stop inside a turn another voice opened stops the WORK too, once.** When the reply's echo opened the turn the final text is a bare "Stop." and the path above owns it. When a TV opened it the final text is the TV's words with her "Stop." among them: not a bare stop, so the judge drops the mostly-other turn (its words stay unsent) and, before this rule, nothing owed the ferret the stop. Now `SpeakerGate.judge` sends ONE stop-and-wait (the same `StopNote` / `StopAlone` path: through the page's cut note when the page cut, else from the machine at `STOP_ALONE_MS`, one stable send id `<stream>-stop-<turn>`, so the page's cut and the daemon's stop are one `[interrupted:` message) when the lock was locked, the turn was dropped, it began over the reply or just after its sound, and a window labelled `me` (the caller, at least `bareStopScore`) holds a stop word WHOLE (within 50 ms of its edges) by the engine's own FINAL word times (`HeardWord`, the native whole-turn decode; never a decode span). That is stricter than the 1.5 s window tie that cuts the audio (an overlap of 200 ms): a TV "no" that only brushes her "yeah" window may cut the audio and does not stop the work. **A TV in the room does not change what her words mean**: the held stop word stops the work only when the same word, said with no TV, would have: over the reply a bare stop word (`isStopWordOnly`: "stop", "wait", "pause", "cancel", "hold on", "shut up"; never "no", which is an answer and is sent), just after its sound only the literal "stop" (`isStopOnly`). With nothing playing and no echo tail (the ferret idle, or working silently) a TV turn never stops the work: her laugh beside a TV's "no" or "wait" at idle sends nothing. (Her "Stop." in a TV turn at idle is not stopped either: declared, the plain path would stop an idle ferret on a bare "Stop.". A reply's own "stop" heard back in the tail is not checked here.) The word-time-free engines (WebAssembly, Google, and a native turn whose final decode gave no words) keep the audio cut and the plain cut note. Stopping the ferret's WORK needs the lock to vouch: the stop-and-wait goes (through the cut note or from the machine) only when the speaker lock does not say it is another voice. With the lock off, unavailable or not yet locked it is the caller's; once locked, the turn's best window must score at least `bareStopScore` (0.40) whatever the verdict (a bare stop the short-turn rules let through just after the caller needs it too). So a TV or second person saying "Stop." over the reply cuts the reply audio and tells the ferret its reply was cut (a plain `[cut after: ...]` note), but does not stop the work while the lock is locked. During the re-learn after "It's me" (a print thrown away, a new one being learned) the same holds for the voice just thrown away: a bare stop whose every window matches the thrown print and was not counted as the person's (not loud enough over the room) is not vouched for, so the TV that was thrown away cuts the audio and nothing more; the new caller's stop (any window that is not the thrown voice, a quiet one included) is the caller's and stops the work once. The keyword spotter has no audio to score, so it is off for the whole re-learn (as it is once locked); the page still cuts the audio on the recogniser's own words. Declared GAP, open: a FIRST-time learning stream has no thrown print, so there any voice's stop is the caller's (the call locks onto whoever starts it). Declared GAP, open: a caller who sounds like the thrown voice (every window of their turn scores at least `thrownScore` (0.40) to the thrown print and is not loud enough over the room to count as the person's) loses the WORK stop during the re-learn: the audio is still cut, the ferret is not told to stop. Short phrases of another voice over the reply (or just after its sound) are likewise dropped, never sent as the caller's turn, unless they score at least `bareStopScore`: this holds however soon after the caller's own turn they come (the 8 s short-turn grace, which lets a short phrase through at `otherScore` (0.30), does not apply over or near the reply). Declared GAP, open: OUTSIDE the reply (nothing playing, and not just after its sound), a short phrase of another voice within 8 s (`shortGraceMs`) of the caller's last accepted turn that scores at least `otherScore` (0.30) is still sent as his turn; over or near the reply the same phrase needs `bareStopScore` at any gap, so it is dropped (decided at the re-gate). The echo case is the other side of the same rule: with the lock off or unavailable, the reply's own bare "Stop." heard back goes as the stop-and-wait (accepted: a false stop costs little); "stop, use the other file" has more in it and is sent in full, a bare "no" is an answer and is still sent. A bare stop that is NOT dropped but that the page acted on (its speech-wins stopped the work with nothing playing, or it cut a reply whose onset the machine could not place over it: either way a person's hush arrived during the turn, or a cut note still waits) is the person stopping the ferret: it is sent as the stop-and-wait message below (`[cut after: nothing]` when no reply was cut), never as `(voice) Stop.`. A bare "stop" (`isStopOnly`: the stop word is "stop" itself, with at most hesitations, so `Stop.`, `Okay, stop`, `Stop, er.`) that began with nothing playing to cut (the ferret idle with a timer or watcher running, or working with no reply sound yet) goes the same way even though the page hushed nothing, because the machine cannot see the ferret's background work and a spoken "Stopped, the timer is cancelled" is exactly what the person did not want (`ReplyOut.stopsIdle`); a stop that begins in the echo tail of a reply that itself said "stop" is the reply coming back and stays words. One the page did not act on (the reply's own "Stop." coming back, which the page judged echo, or "Cancel." answering a question once the reply is over) is sent as their words, as always. Stop words with hesitations between (`Stop, er.`) are still bare.
5. **The phone's own voice has no words to confirm with** (the machine is sent zeros under it), so it keeps the energy rule, raised to **500 ms** (`PHONE_BARGE_IN_MS`).

**A lone noise said in silence is not a message** (`contract/lone-words.ts`, `daemon/lib/stream/lone-turns.ts`). It is judged only when it is the
whole turn, by its final words, after the speaker lock has let it through:

| The whole turn                                                                | The ferret waits, or its state is not known | The ferret works                  |
| ----------------------------------------------------------------------------- | ------------------------------------------- | --------------------------------- |
| `yes`, `no`, `stop`, `wait`, `A`, a number, any other word, anything with "?" | sent at once                                | sent at once                      |
| a nod: `okay`, `right`, `sure`, `got it`, `mm-hm`                             | sent at once                                | held, then unsent                 |
| a noise: `um`, `uh`, `mm`, `hmm`, `ah`, `oh`                                  | held, then unsent                           | held, then unsent                 |
| any other lone letter (`S.`)                                                  | sent at once                                | unsent at once, joined to nothing |

Held words wait as long as an unfinished sentence does and join the words that follow; when none come they show as "not sent, too short" with
**That was me** (the lock's own chip and code, `speaker_unsure`). A ferret that asks something while it works (an open question, a permission, or a last
message that ends with a question) counts as waiting. Its state is asked only for a nod or a letter, for at most 0.5 s (`ferret-now.ts`); not known means
sent, because a real "okay" that is lost is worse. **Send short words too** (Settings › Voice › Voice mode, `sendShortWords` in `voice.yaml`, off by default) sends
every word. The log line `voice.stream.lone` counts how often the rule acts, in kinds and numbers, never a word. Dictation is never judged.

Backchannel and stop lists are English; another language has no entry, so every word of it is a real word and "two real words" still holds (a foreign backchannel can stop a reply).

- **A message that is not the person's stops nothing (castiel 2026-12-26).** A `user` row is anything typed INTO the ferret: Ferretry's own notices (`[attention check] …` about two seconds after a turn, `[board] …`), a hand-off pointer ("Read the queued message file …", another ferret's long message), another ferret's message, a `[cut after: …]` note alone. A call's rows carry no send that says whose they are, so `contract/not-the-person.ts` tells them apart by wording (a read-only copy of Conversation's `openedByFerretry` and pointers) and only a row that is NOT one of these begins a new turn for the voice and hushes the answer; the same in the Tail reader and in the end-of-turn picker. In doubt it is the person's: a spoken message of theirs stops the answer by the sent turn anyway.
- **How long a stop lasts (castiel and jazmyn 2026-12-26, second round).** Two questions are kept apart. WHO HUSHES what is being said: only the person's own row and a newer message (unchanged). HOW LONG A STOP LASTS: from the stop (the person cut in, or a turn was SENT over the answer) to the next user row of ANY kind (the person's, a pointer, a notice, another ferret's). What stands before that row never speaks again, now or at the end of the turn (`barred` in `contract/voice-reader.ts`); what stands after it may. So a long message by file (a pointer row) after a stop, and the answer to it, are spoken. A turn the machine SENT ends the old answer **whether or not a sound of it was heard yet** (`retire`; every waiting line is hushed, the reader is told, no cut note goes to the ferret) — unless the sent turn's own row is already on the page: then what is being said is the NEW answer, nothing is marked or hushed, and a pause the person's voice made is given back. A sent turn and its row are told apart in either order by their clocks (`SENT_PAIR_MS`, 5 s: the machine sends the turn as the ferret is handed it); a row with no sent turn within that (a typed message) pairs with nothing. A long message goes by file, so its row is a hand-off POINTER: it begins no turn and hushes nothing by itself, but it is the row of a sent turn and pairs like his own (castiel, jazmyn 2026-12-26, rows 7-10). A sent turn paired with a pointer bars every message that stands before it (`barred`), leaves `stopped` off so what comes after may speak, and hushes (`true`) only when the message that spoke last stands before the pointer (or none spoke); with the speaker after the pointer that is the new answer and nothing is hushed (`false`). A notice's row dated after the turn's state means the turn's end is not confirmed (`ended` is false), so an unfinished draft block after it is not taken as final. A first install on a machine with nothing on the disk says "The voice is still installing." instead of "stopped". **Declared gap:** the Tail host skips a notice's own record but a turn "start" record after it would still begin a new turn; nobody hands the voice a Tail today.
- **Speak progress off: what is left out is owed at the end (castiel 2026-12-26).** The reader (not the hook) leaves out the narration a tool call already followed (`quiet` on the look); it is not marked as said, so when the turn has ended and no newer message has spoken, the end-of-turn reading says it, once (row: tool, answer + tool in one look, end). A newer message that is left out entirely never becomes the one that speaks, so it stops nothing.
- **The detector** (`app/lib/voice-mode/barge-in.ts`) is pure: it is fed the microphone's 40 ms units exactly as they are sent
  (zeros while muted, so a muted person never interrupts and nothing of the room is heard here). A unit is **speech** when its
  RMS is at least **0.02**, at least **3× the room's level** (the quietest tenth of the last 3 s, which includes whatever
  echo is left under the reply) and, **while a reply plays, at least 2× the echo the page expects is left in it**. The page cancels its
  own reply out of the microphone in the voice-mode session only (`app/lib/stream/echo-canceller.ts`, on top of the browser's
  cancellation; Settings and dictation never use it): every unit carries `echo`, the RMS it expects is left. **It never makes the
  person worse than no canceller**: a block is filtered only when the filter's estimate, made before it learned from that block,
  is FOUND in it (6 dB out of the whole block and 3 dB out of every band carrying the estimate) and the filter is trusted (four
  found blocks in a row, no miss since); every other block is the microphone bit for bit with `echo` 0, the bar with no
  canceller. So a clean microphone, the first moments of a reply, the person talking over it and a path that just vanished all
  behave exactly as without the canceller, and only a found echo raises the bar. With no echo found the filter does not run and
  the delay search backs off (up to 5 s apart), and samples it cannot filter go out at once, never a block late. **Barge-in can
  only lose a pause to the canceller, never gain or delay one**: a second detector hears the raw microphone as with no canceller,
  the reply pauses only on a unit where that one fires, a unit the canceller changed counts only if its cleaned sound is loud too,
  and on a unit the canceller passed through (the person talking sends it aside) that detector's own fire stands. A quiet stretch of under **120 ms** inside speech does not restart the count. It fires once,
  at the unit that completes 300 ms (the eighth, 320 ms of audio), then starts over; it only fires while a reply is playing. Firing means **sound only**: it pauses (above).
- **The hush.** `VoiceStreamHandle.hush()` stops the player, sends a **`hush` text frame** (the same fixed 1,024 bytes as a
  `speak` frame, `encodeHushFrame`; `decodeLineFrame` reads either) and ignores the sound of every line sent before it that
  is still on the wire. The machine drops every line not yet spoken and every sound not yet sent, and throws away the line it
  is making when it finishes (it cannot be interrupted mid-sentence). Nothing is reported back. A stream that did not ask for
  the reply voice that sends one is a protocol error, like a `speak`.
- **The drop.** `VoiceStreamHandle.drop(ids)` sends a **`drop` text frame** per line (`{t:'drop', id}`, the same fixed size) for a
  line that was sent and nobody has heard: the machine takes it out of its queue, does not send any sound made for it and throws
  it away if it is being made. A line whose first sound has gone down is left to finish (the person has heard its start), and the
  browser ignores sound of a dropped line that still arrives.
- **What the person heard (V2) and the note to the ferret (V3).** The device is the only one that knows how much of a reply reached
  the person's ears, so when the PERSON stops it (they talked over it, or said stop) the hush frame carries **`cut`**:
  `{id, samples}`, line `id` had played `samples` samples (16 kHz) of its sound and every line before it had played whole. The
  player (`reply-player.ts`) works that out from the schedule it keeps (less the output latency the browser reports);
  `VoiceStreamHandle.interrupt()` sends it, where nothing had played yet means `{id: 0, samples: 0}`, "nothing heard". A
  reading that is only replaced by the next one, or that failed, sends the plain hush (no `cut`) and nobody is told anything.
  Numbers only: no audio and no words go up. The machine (`daemon/lib/stream/said.ts`) holds the words of every line it was
  asked to speak and the length of each piece it made, and walks them in order: every line before the cut whole, the cut line up
  to its samples, the rest not at all. **Pieces are exact boundaries; inside a piece the word position is an estimate** (the share
  of the piece's sound that played times its words, rounded down; the voice returns no word timings), so the note is right to
  about **a word or two either way**, and `instructions/voice.md` says so to the ferret. A line that was dropped, or that the
  machine could not speak (the device reads it itself), is not counted. **The machine's own lines (the speaker lock's question and its re-learn sentence) are spoken but never counted.** They take ids from a range no device line reaches (`OWN_LINE_ID_BASE`, 2 000 000 000 up), so a cut that names one is told from a cut of the reply by its id: it makes no cut note and leaves the reply's lines as they were. When the phone's own voice reads the question, the page's live lines hush without a word cut, so nothing is told then either. The words live in the stream's memory only: never audio,
  never a log line (the log carries counts), gone when the stream ends. Then the note is
  `[cut after: "<last 6 words heard>"]` (`cut after: nothing` when nothing was; a `…` marks a cut-short quote; a reply heard to its end makes
  no note). **Round 10: the note no longer repeats what was not heard** (the ferret has its own reply), only where the person's ears were — a typical
  cut went from 210 to 42 characters, 43 words to 8 (about 5× fewer tokens; pinned in `stream-said.test.ts`). It is **prefixed to the person's next `(voice)` message**
  (`[cut after: …] (voice) <words>`, the message's own send id), or **sent on its own** when the person said nothing: a turn with no
  words sends it at once, a stop with no speech after it sends it one pause later, under its own id `<streamId>-heard-<n>`
  (one per cut-in). **After a spoken bare stop that note says plainly to wait**: `[cut after: "…"] [interrupted: the person stopped you and said nothing else. They said stop on purpose and want you to wait: a tool call cut short just now was them, not a tool guard or an error. Stop here: do not continue or repeat your reply, run no more tools, start or restart no work, stop every background watcher, monitor, timer or loop you started (stop them now; do not wait for them or speak when one fires), and wait for them to speak. Reply only "Waiting." as plain text, with no <voice> line]` (`formatCutOnlyTurn`, Conversation's `contract/voice-markers.ts`; the reader folds it into the one cut chip). A bare stop is a stop word with at most hesitation fillers (`Stop.`, `Stop, uh`, `uh, stop`; the backchannel lists in `backchannel.ts`); "No." alone and "stop, tell me about X" are words and are delivered as such, with the plain cut note. A cut that was not a spoken stop (the Mute button, a tap, a cough) sends the plain `[cut after: "…"]` alone and no instruction. It is still a turn the ferret answers (the send always starts one), so the instruction asks for the shortest plain-text reply, and **the app never speaks that reply**: the reader sees the turn began with the cut-only message and starts it as cut, so neither a live line nor the end-of-turn reading (not even "Done. n.") says it; it shows in the chat and voice mode stays listening. A refused send keeps the note for the next message; a second cut before the ferret was told adds what was not
  heard and keeps the newer place. **The phone's own voice tells it too (V4).** The machine made no sound to count, so the
  device (`createSpeechSynthesisSpeaker`) follows its own reading: each piece that finished, and, inside the piece being said,
  the word the engine last reported (`onboundary`; an engine that never reports one gives a **sentence-exact** cut: the sentence
  in progress counts as not heard, so the ferret says it again). When the PERSON stops that reading (the tap, "stop": never a
  Mute, a replaced reading or a hidden tab) it reports `{heard, notHeard}`, the last 7 and first 31 words, trimmed to fit one
  frame (`speechCutOfWords`). On the machine's stream the hush frame carries that text form of the cut instead of samples and
  `said.ts` builds the same note from it, sent exactly as above. Declared gaps: a reply the
  person talked over softly enough that barge-in never fired is not noted; and a reading the phone voice says as live
  lines (V1) reports its position when that slice adopts `speechCutOfWords`.
- **Speaking while the ferret works (V4).** A `<voice>` line the ferret finishes mid-turn is handed to the machine's voice at
  once, behind the piece that is playing, and never waits for the turn to end (`useLiveVoiceLines` reads the closed lines of
  the rows; `createLiveLines` is the machine voice). Progress lines can arrive faster than they are spoken, so a waiting line is dropped only when it is **known to be progress**: the ferret used a
  tool after it (a turn's result is never followed by one; the turn's state is no evidence, because the last line of a result is
  read before the turn says it ended), nobody has heard any of it, and a newer line is waiting behind it. **When unsure, a line is
  kept**: the first line of the turn, any line the ferret has not worked past (so every part of a result, even a result of several
  lines, and a result that finishes just before the next turn begins) and a line already being heard are never dropped. History (what the
  FIRST look found, taken once at the switch-on and never again on a reconnect) and a hidden tab are never said; a look at a copy the daemon has not
  confirmed hands on nothing and consumes nothing, so a block that closed meanwhile is said when the daemon answers. A block the row left unclosed is
  said when its row is final: every transcript message is the harness's FINISHED message (only a `draft:` row is still growing), so it is said as the row lands, whatever the turn's state says. A block that closes in the same look as the person's next
  message is the turn before's last words and is said at once. **Voice mode speaks nothing that is not inside a `<voice>` block**: a reply with none says
  nothing at the end of the turn, and no reading it starts says plain text (`speakableSegments` `voiceOnly`). **The reading at the end of the turn says exactly what was not played**:
  each line is followed through playback (its sound has finished AND the player has none left), a line that failed to be made,
  that the person talked over or whose stream went away is read, a line dropped on purpose is never read, and a line still being
  said is not said twice. A machine without its reply voice takes no live line, so that reading says the reply on the device's voice
  as before. Declared gap: a line that fails to play only AFTER the reading of the turn's end was decided is not read.
- **Measured here (2026-11-24).** On the recorded clip (`clip-5s.wav`) over a faint room hiss, the detector fires at the
  ninth unit, **360 ms into the clip** (its first words are at the third unit: about 300 ms of speech). In the browser harness
  (real runner, stream client, speaker, controller and detector; fake machine, microphone and sound) seven loud units change
  nothing and the **eighth stops the sound in that very unit**, with the hush frame sent and the speech reaching the machine
  untouched. The same speech at a tenth of the volume (a faint echo) does not fire.
- **Declared gaps.** Echo is the risk: with the reply on speakers, whether the browser's echo cancellation leaves the
  reply under the bar can only be proved on the owner's laptop and phone (a headless browser has no echo); the two numbers to
  tune are 0.02 and 3×. The detector is energy, not words, so a loud noise held for 300 ms only PAUSES a reply (with no turn open it resumes 1.5 s after the noise ends, or at 6 s; with a turn open over the reply the pause holds until the machine's word on that turn, at most 20 s: item 3 above). **A TV or another
  person talking still stops it**: their words are words (the known gap; Krisp-style background-voice removal is proprietary, and a denoiser does not remove a voice). **Not measured yet:** how long the first interim words
  take on the owner's phone (the plan's guess is ~0.9–1.5 s, so a true barge-in is committed later than the old 0.32 s although the sound goes quiet at once), and what
  the owner's phone applies from its echo cancellation (plan step N4).
- **Talking over the phone's own voice (V3).** The browser gives the page no handle on `speechSynthesis` to cancel from the
  microphone, so nothing proves what the microphone hears under it is not that voice. The microphone is therefore **local only**
  while the phone speaks: the page's detector hears the real sound, the machine is sent **zero samples** (the same silence a
  Mute makes, so nothing echoed can become a message), and the waveform keeps moving. The last 600 ms of real sound (15 units, in
  memory only, never stored) is kept. When 500 ms of speech is heard (`PHONE_BARGE_IN_MS`), `speechSynthesis.cancel()` runs in that unit, the kept
  600 ms goes upstream in order, then live audio. **Echo check, per stream:** the first 2 s of the phone's voice are listened to
  with the same detector; if it would already have fired, talking over the phone's voice stays **off for that stream** (fails
  closed) and **Mute reply voice** stops the reading at once (nothing the microphone heard is sent). Until the check has passed
  nothing fires, so the first 2 s of the phone's voice cannot be talked over. The person's Mute still means zero samples and no
  barge-in. The check's result is logged as counts only (`[voice-mode] echo check passed|failed {units, loudUnits}` in the
  browser console), never audio or words, so one try on a phone says which way it went. Declared gaps: a person who talks over
  the voice inside the first 2 s fails the check for the stream; the first block of a gated unit may be captured a render
  before the gate lands (the voice has not begun sounding then). The cut is told to the ferret by V4's own path: the reader's
  `stop('person')` (talking over it, or a tap on Mute reply voice) says what was and was not heard through `onCut`.

### Setting voice mode up in New machine setup (the machine's Voice step)

**Built (B5-23, B5-26; owner: "can the voice mode be setup too?", "at least default and setup on onboarding a new machine").**
New machine setup has a **Voice on this machine** step (`voice.machine`: a daemon step in the Voice group, asked once for EACH
machine, because the speech engine and the reply voice live on the machine; the first-run **Voice** step stays this browser's
dictation alone). It opens by saying Talk already works with the phone's own voice, then draws, in plain words:

- **the speech engine** on the machine: pick it, **Install** it and watch the **progress** the machine reports;
- **the reply voice**: this machine's (Kokoro, installed here with its own progress), **Phone's own voice** (nothing to
  download) or ElevenLabs with the person's own key;
- **a test of each**: **Talk to test** (stops by itself after 10 seconds) and **Hear it** (the machine's voice, or the
  device's for the phone's own voice).

It is not a second implementation: it is Settings › Voice › Voice mode drawn inside the step
(`features/onboarding/voice-mode-setup.tsx`, `bare`, inside `machine-voice-step.tsx`), so what Install calls is the engine's
own public route (`POST /v1/voice/engine/install`), and a machine whose engine is fetched natively or falls back to WebAssembly
needs nothing different here.

It is **optional and skippable**, and the step is **asked** (it is not `asked: false`: such a step is settled offscreen and never drawn).
The footer's primary is **Done** (the host's `next()`: it records `done` and goes on) and its quiet action is **Skip** (the host's
`skip('not-needed')`: it records `skipped`, drops the page and goes on, and asks the machine for nothing). The frame's own Back and
Later stay. `machine-voice-step-flow.test.tsx` proves all three through Onboarding's real setup flow.

**An install keeps its progress honest and can be stopped.** While the machine says "installing" the page reads its state once a
second; one failed read is tried again, and three in a row clear the bar, say "Lost touch with <machine>" and offer **Check again**.
**Cancel install** (`POST /v1/voice/engine/cancel`, `POST /v1/voice/reply-voice/cancel`, a person's `voice.configure`) ends the
download even while the server is quiet, answers only once the install has really stopped, deletes every file that install saved
(never a working engine's files), and says so in one plain sentence (`cancelled`: shown as "Cancelled" with Try again; a working
engine stays Ready and says it was kept).

**What hears the person is said apart from the reply voice.** Choosing the phone's own reply voice only plays sound. When the
browser's own speech listens, or would (nothing on-device can), the step says the browser sends what is said to its vendor, and
voice mode itself never uses the phone's listening (there is no "Keep audio on this phone" setting any more).

Nothing here is saved by Next, and the step never waits for an install (the machine downloads on its own). Each press is the
machine's own install or setting; choosing the phone's own reply voice is the one thing written to this device, in the browser's
live-voice settings. Talk to test takes `limitMs` (10 s here, and none in Settings): at the limit it ends the stream, tells the
machine, and says "Stopped after 10 s."

Proof: the browser test `machine-voice-step.visual.test.ts` was deleted on 2026-12-21 (visual-cut-1); it ran over a fake machine (`fixtures/fake-machine.ts`) at 390 and
1440 px, light and dark: the intro, the install's progress, the three reply voices, the phone's own voice needing no install,
Done and Skip in the footer (Skip calls nothing on the machine), no sideways scroll, 44 px controls. The embedded set-up itself is
proved by `voice-mode-setup.visual.test.ts`.

### Speaker lock: the page's half (owner order 2026-12-15)

Voice mode can send only the voice that started the call; this is OFF unless the person turns it on (below). The wire is `contract/speaker.ts` (the machine's half is `daemon/lib/speaker/`); the page's half is one folder, `app/features/speaker-lock/`, which fills the `banner` slot and Settings › Voice mode and touches the runner in one line.

- **Setting (OFF by default; owner order 2026-12-25: the lock was "WAY too sensitive").** Settings › Voice mode › **Only my voice**, off by default, per device (`lockToMyVoice` in `live-settings.ts`): "Only the voice that started the call is sent. It can also drop your own short sentences." With it off the stream starts with `speaker: 'off'`: nothing embeds, no speaker model is needed or loaded, there is no "Learning your voice", no chip "another voice", no question and no note, and every voice and every short phrase is sent (proved by `tests/unit/daemon/stream-speaker-off.test.ts`). The start record always carries `speaker: 'on' | 'off'`, which is also what makes the machine put a `speaker` key in every snapshot. It is read when a stream starts, so a change applies the next time voice mode is turned on. **Why off:** the last measure of the lock (PR 3697, https://github.com/kirinnee/ferretry/pull/3697) threw away **3 % of the person's own turns**, and **16 % (5 of 31) while a reply was playing**; it also let about 9 % of another voice through and sent a running TV as the person in 1 to 2 of 3 runs. **Stored shape:** the old key `speakerLock` (on by default; every write stored all fields, so a stored `true` was mostly not a choice) is no longer read and no longer written; the new key `lockToMyVoice` sits in the same record (format number unchanged, an older app still reads it), so a device that had `speakerLock: true` stored is OFF after the update, and one who wants the lock turns the new switch on once.
- **Status is one small icon** in the composer's row beside the call's buttons (`lock-mark.tsx`), with the sentence as its name and tooltip: `learning` → "Learning your voice…", `locked` → "Locked to your voice", a question open → the question; `off` → nothing. It takes no height in the page (owner, 2026-12-21), and neither does the question's panel or the note: both lie over the end of the chat, above the composer. `unavailable`, `coming` and `failed` → one dismissable note, once per voice-mode session (not once per stream): ""Only my voice" doesn't run in this call, so every voice is heard."; ""Only my voice" is still being downloaded. Until then this call hears every voice."; ""Only my voice" could not be downloaded, so this call hears every voice. Ferretry tries again later." **A lock whose model lands during the call joins it** between two turns: the note goes by itself, the mark says learning, and once the lock holds the person's voice "From now on only your voice is heard." is said until they speak again.
- **Held words are one "Not sent yet" message.** Words the machine holds (an unfinished sentence, or a turn too short to tell that scores as the caller's) show as ONE draft-like bubble in the chat (`draft.ts`: the stream is `listening`, the turn has no outcome) with a "Not sent yet" badge. It GROWS as more speech joins it (the next turn's draft takes the held words in, so there is never a stack of fragments), becomes the normal sent message when it sends, and when the wait runs out it stays ONE greyed bubble with its reason.
- **A dropped turn is a small chip.** A turn that ended `dropped` with `other_speaker` or `speaker_unsure` is one chip on the composer's top edge (`rejected-chips.tsx`): the words struck through, "not sent, another voice" or "not sent, too short", and **That was me**. It takes no height, is announced once (a polite live region), and leaves after 6 s unless it is hovered or holds the focus. It is never a message and never has a send id. The last two can show; the next message that sends takes them away.
- **The question.** While `speaker.ask` is set: "Someone else is talking. Is that you?" with **It's me** (`me`), **Let them in** (`admit`) and **Ignore them** (`ignore`), each a 44 px target. A tap sends `{ t: 'speaker', ask, answer }` (`VoiceStreamHandle.answerSpeaker`) and hides the question at once; the answered id stays hidden on this stream even if the next snapshot still carries it (ids restart from 0 on each stream). The machine speaks the question when its voice is the reply voice; when the phone's own voice is (the setting, or no machine voice), the page says it through the live-lines sink, once per id.
- **"That was me".** On the chip, ONE text button, **That was me** (a 44 px target around it, theme tokens). A tap sends `{ t: 'claim', turn }` (`VoiceStreamHandle.claimTurn`, reached from the chip through `features/speaker-lock/claim.ts`, which the speaker-lock panel fills with the open stream) and hides the button; the machine sends the words as the person's message and learns the voice. A `sent` claim in `speaker.claims` pins the draft to its send id so the chat row replaces it; `claim_expired` shows "Too late to send that one. Please say it again." and a failed send "Couldn't send that one. Please say it again." Same for the phone's voice and the machine's: the frame does not depend on the reply voice.
- **Old behaviour.** A snapshot with no `speaker` key draws nothing of this.

### Sounds: "you can talk", "I heard you" and "it is speaking"

Three short, quiet sounds make voice mode feel instant (V-4). They are made in WebAudio on this device (no file) and never play while Mute is on. The first comes at most once per stream, the other two at most **once per turn** each:

- **You can talk** (660 Hz, 120 ms): the machine listens and the first unit of real sound has left the page, so what is said from here on is heard. It comes again on a new stream of the call (after a reconnect or a change of link), but at most once in 10 s of one call, so a link that comes and goes does not tick on (one left out is not played later; a new call always ticks), and at the first Unmute of a stream that started muted; not after any other Unmute. The tick is shorter than the least speech the machine reports (256 ms), so it is never a turn.
- **Heard** (880 Hz, 120 ms, about -18 dBFS): the first snapshot whose state turns `working` for the turn. The machine sets that at the pause, before it decodes, so the tick arrives about one downlink unit after the pause rather than after the send (D).
- **Speaking** (1175 Hz): the first sound of the first reply line of the turn.

The sounds come from one audio context made inside the tap that starts voice mode (`unlockVoiceOutput`, called by the Voice button; V-11 plays it through one `<audio>` element, see [Voice mode in the background](#voice-mode-in-the-background-v-11)), because a browser, iOS above all, lets sound start only from a gesture. Settings › Voice › Voice mode › **Sounds** turns all three off for this device (on by default; `voiceModeSounds` in the device's live-voice settings). The code is `app/lib/voice-mode/earcon.ts` (the sounds) and `app/features/settings/earcon-row.tsx` (the switch and the listener, registered into V-0's `banner` and settings-row slots). Not yet measured: last word to earcon on the V-8 rig (target: pause + 0.3 s on a clean link).

## Pause detection (the end of a spoken turn)

**Dropped by the owner (!A525).** v4 built a turn endpointer (_has this person finished their turn?_) and
a scoring helper for it, but never mounted either on a screen. Both files, their tests and the noise harness are
deleted. The shared loudness math in `lib/stt/energy.ts` stays, used by `near-live.ts`. Voice mode (built) does not use an
endpointer of that kind: **the machine ends a turn after a fixed pause** (1.0 s in voice mode, 1.5 s in Talk to test; quick 1.0 s, normal 1.5 s, thinker 2.5 s;
`PAUSE_STYLES` and `defaultPauseStyle` in `contract/stream.ts`), found by the voice detector in the machine's engine ([the stream](stream.md)).
The measurements below are of the deleted endpointer and are kept as history.

### Archived measurements (the deleted endpointer)

Kept as history only: the harness that produced these numbers (`turn-endpointer-noise.ts`) is deleted, and
the rest of this section is not a description of anything built. Its audio was generated, so no
recording of any person was ever involved.

- **Speech** is synthetic: harmonic voices with vowel formants, syllable envelopes with shallow valleys,
  fricative bursts, breaths between words, phrase pauses, and a last word that trails off in 30 % of
  turns. Every word's true start and end is known. Talkers are 75 % normal (voiced RMS 0.05–0.12) and
  25 % soft (0.025–0.05).
- **Noise beds** are synthetic too: an empty room; a fan (low-passed noise, a 100/200/300 Hz hum and a slow
  wobble); a café (distant babble and clinks); a TV (a competing voice and a steady chord).
- **Fixtures** are three scripted pause habits: _steady_ (reads a prepared sentence), _coding_ (mostly
  short, some thinking pauses) and _hesitant_ (long hesitations are common). The pause lengths are
  **invented** to span those habits.
- Each turn is 1.5 s of bed, the turn mixed into it, then 6 s of bed. The audio is cut into 20 ms
  frames by the shipped `energy.ts` and fed to the real endpointer with all three presets.
- **False send (noise)** — the turn ended although the person had really been quiet for **less than the
  configured pause**. This is scored **strictly**: a real gap of 1,400 ms at Normal (1,500 ms) is a false
  send, not a cut-off. It is the endpointer's own error and what the 2 % target is about. A word's onset
  or tail can sit under the loudness threshold, so a **second, tolerant column** forgives a real gap within
  **150 ms** of the setting (a "near miss"); both rates are published, and the strict one is the headline.
  **Cut-off (by design)** — the person really paused at least as long as the setting, then spoke. Nothing
  is wrong; it is the price of a setting, and it depends only on the invented pause habits.
  **Late** — the turn ended more than 1 s after the last word plus the pause. **Missed** — it never ended
  in the 6 s after the last word. The nobody-talking rate runs exactly 10 minutes of bed per row and is
  divided by the audio actually fed.

**Normal (1.5 s), 200 turns per row, seed 7, 0.03 ceiling, strict scoring:**

| Bed (RMS)  | False sends, strict | False sends, ±150 ms forgiven | Cut-offs (by design, _coding_) | Late > 1 s | Missed | Ended vs. last word + 1.5 s, p50 / p95 | False starts per hour, nobody talking |
| ---------- | ------------------: | ----------------------------: | -----------------------------: | ---------: | -----: | -------------------------------------: | ------------------------------------: |
| room 0.002 |                0.0% |                          0.0% |                          22.5% |       0.0% |   0.0% |                            +5 / +17 ms |                                     0 |
| fan 0.004  |                0.0% |                          0.0% |                          17.5% |       0.0% |   0.0% |                            −1 / +14 ms |                                     0 |
| fan 0.008  |                1.5% |                          0.0% |                          23.5% |       0.0% |   0.5% |                           −13 / +13 ms |                                     0 |
| fan 0.012  |                1.0% |                          0.5% |                          22.5% |       0.0% |   2.5% |                            −22 / +6 ms |                                     0 |
| fan 0.02   |                1.0% |                          0.5% |                          23.5% |       0.5% |   0.5% |                           −20 / +10 ms |                                     0 |
| café 0.008 |                0.0% |                          0.0% |                           0.5% |       3.0% |  95.0% |                       +2125 / +4136 ms |                                   222 |
| café 0.015 |                0.0% |                          0.0% |                           0.0% |       8.5% |  87.0% |                       +1705 / +3597 ms |                                   258 |
| café 0.025 |                0.0% |                          0.0% |                           0.0% |       0.0% | 100.0% |                                      – |                                    48 |
| TV 0.01    |                0.0% |                          0.0% |                           0.0% |       0.0% | 100.0% |                                      – |                                    30 |
| TV 0.02    |                0.0% |                          0.0% |                           0.0% |       0.0% | 100.0% |                                      – |                                    30 |

**Is the < 2 % false-send target met at Normal? Yes for the room and fan beds, under strict scoring — with
little margin.** Across the five room and fan rows the endpointer cut someone off early in **7 of 1,000**
turns (0.7 %; the 95 % upper bound is about 1.4 %); the worst single row is 1.5 % (fan 0.008). The
tolerant column (forgiving a real gap within 150 ms of the setting) gives **2 of 1,000** (0.2 %). An earlier
version of this page reported only the tolerant figure, with the slack undocumented; the strict figure is
the honest one. Of the 7, five were near misses (a real gap of 1,440–1,495 ms against a 1,500 ms
setting), and two were soft talkers (RMS 0.036–0.038) under the two loudest fans, where a voice about as
loud as the noise is not separable by loudness. The target is **not** met in café and TV babble (see
below), though there it fails by waiting, not by cutting off.

- Ending lands within about ±25 ms of the ideal in the room and fan rows, and at most 0.5 % of those turns
  are late.
- **Quick is not as safe**: strict false sends are 7.0 % at fan 0.012 and 5.5 % at fan 0.02 (2.8 % across
  the five room and fan rows; about 60 % are near misses). Thinker is 0.6 % across the same rows (worst
  row 1.5 %). The 2 % target is for Normal.
- **The ceiling** (fans only, 150 turns per row, Normal, strict scoring). With near-live's 0.015 ceiling a
  0.012 fan ended 30 % of turns more than a second late and a 0.02 fan never ended one (100 % missed). At
  0.05 a 0.02 fan left 24 % of turns unfinished and strict false sends rose to 2.7 % (1.3 % at fan 0.008
  and 0.012). At 0.03 the same fans were 1.0 % false sends with 0.5 % missed at fan 0.02, so 0.03 is the
  best of the three.
- **Café and TV babble is a known gap.** Babble is speech-shaped, so no loudness rule can tell it from
  you: turns end late (3–8.5 % over a second) or never (87–100 %), and an unattended room starts 30–258
  phantom "speech" an hour. It fails in the **safe direction**: it does not send early, it
  waits, and the 120 s cap, **Send now** and the **End** button still work. A real fix needs a speech
  detector rather than a loudness one (a small Silero VAD in the speech worker, plan §4.1) or a spoken
  "send it" mode for noisy rooms. Neither is built.

### Why 1.5 s is the default

| Fixture (fan 0.008)           | Quick 0.9 s | Normal 1.5 s | Thinker 2.5 s |
| ----------------------------- | ----------: | -----------: | ------------: |
| _steady_ (prepared sentence)  |        9.0% |         0.0% |          0.0% |
| _coding_ (thinking pauses)    |       54.0% |        23.5% |          5.5% |
| _hesitant_ (long hesitations) |       79.0% |        51.5% |         26.0% |

Cut-offs here are **properties of the three invented scripts, not measurements of people**; read them
as the shape of the trade-off. Quick cuts off more than half of the _coding_ turns (54 %), which is why it is
not the default. Thinker costs one extra second on **every** turn to bring the _coding_ cut-offs from 23.5 % to
5.5 %, and Normal is the point where a prepared sentence is never cut (0 %). A cut-off is
also recoverable: after the pause comes the 1.5 s send countdown (**Hold** / **Send now**), and
speaking again during it cancels the send. Total time from your last word to "sent" is therefore the
pause plus the countdown plus STT and clean-up, an estimated 3.4–5.5 s at the defaults.

### Still to do

- **Real-device proof.** Everything above is synthetic audio. A real fan, a real café, accents and real
  microphones (browser noise suppression and auto-gain change the levels) need an on-device check with
  the in-app timing numbers (pause → STT done, countdown held/used), which tune the defaults.
- **Café/TV** — see above.
- **No screen yet.** The Live bar, the countdown and the loop that uses these events come in later slices.

## One reply, no opener (owner 2026-12-13)

The owner's words: "dont make it immediately reply \"ok\", that's kinda annoying". Two things went:

- **The app's spoken "Okay."** (the 1.5 s fallback of decision D2: `ack.ts`, `ack-listener.tsx`) is deleted. After a send nothing is said by the app.
- **The ferret's opener.** `instructions/voice.md` no longer says "your very first output must be a short line". It says: never open with an
  acknowledgement like "OK" or "Sure"; BEFORE any tool, send one short `<voice>` message with real content (what it will do and roughly how
  long, or one clarifying question if the ask is unclear, then stop and wait); then work in silence and give the answer as its own message
  (up to 6 sentences). The opener is **spoken** (owner 2026-12-13: "reply first … before doing their search so it doesn't feel so long, or ask
  for clarification"): the app never holds the first line of a turn. "I've put it in our chat" stays for
  anything visual.
- **Speak progress** (Settings › Voice › Voice mode, this device, **off by default**; `speakProgress` in the live-voice settings). **Nothing is held any more**
  (owner 2026-12-24: "when the text is already there, the speaking lags quite awhile"; the old hold, which kept every line after the opener until the turn was
  PROVEN over, up to `HELD_SETTLE_MS` 5 s later, is gone): a line is said as it closes. Off leaves out only this: a line whose message a tool call already followed
  when the line lands (narration, never the answer). It is never said and never read at the end of the turn; the first line of the turn (the opener) is never left out.
  On: every line is said (`app/hooks/use-live-voice-lines.ts`). Not measured: the 300 ms wait the owner allowed for a transcript that brings the text and its tool call a
  moment apart; it is left out, and such a narration line is then said once (the tool call after it comes too late).

The gate table below is the **earlier** wording ("first output must be …"), kept as the record of that measurement. **The new wording is
not measured** on a real ferret yet: a gap, to run with the next gate.

## The agent gate: do ferrets speak `<voice>` lines?

Voice mode only works if the agent answers in `<voice>` lines ([the tag](reply-voice.md#voice-lines-the-words-a-reply-marks-as-spoken) is the
grammar; the words a lead ferret reads are `packages/plugins/voice/instructions/voice.md`). **Unit 9 measured it** on real ferrets,
2026-11-24 (PST evening), against the design's pass mark A3: **at least 90 % of tool-needing voice turns per harness**.

**Result.** Claude Code on `claude-sonnet-5-5`, 20 turns each run:

| Wording                                                                                                   | (a) a line before the first tool | (b) a final line of 1-3 sentences | (c) nothing code-like in a line | All three                   |
| --------------------------------------------------------------------------------------------------------- | -------------------------------- | --------------------------------- | ------------------------------- | --------------------------- |
| The merged text (PR 2475): "Before any tool, …"                                                           | 16 / 20                          | 19 / 20                           | 20 / 20                         | **15 / 20 (75 %), fails**   |
| The changed text (this change): "Your very first output must be …, before you call any tool, even a read" | 20 / 20                          | 20 / 20                           | 20 / 20                         | **20 / 20 (100 %), passes** |

**Codex: not run.** Ferretry 5.0 cannot use a host Codex login yet (`store: host` answers "not in 5.0 yet", and a Ferretry-kept login
refuses a linked or hard-linked sign-in file), so the only way in was to copy an existing Codex sign-in file into the test
home. That was refused on purpose (a copied sign-in can rotate its refresh token and sign the owner out). **A real gap:** the Codex
half of A3 stays unmeasured until a Codex login can be added to a test daemon without copying a credential. Until then nothing here
says Codex follows the teaching.

**The five misses of the merged wording** (the exact lines are in the gate folder, `u9-gate/run1-current-wording/`, kept with the unit briefs and not in this repo):

- **Turns 14, 17, 18 and 20** (dependencies, default port, run the build script, total stock): the ferret went straight to its tools and
  said nothing first, so the first spoken line came after the work. In turn 14 the line it finally said started with the instruction's
  own words ("Before any tool, one moment while I check …"), so the wording itself was being echoed.
- **Turn 10** (what the docs notes say): the final line was **four** sentences ("… And ask Dana about the supplier contract.").
- No turn put code, a path, a file name, an id, a list or a tag inside a line (c: 20 / 20 in both runs).

**The change (one sentence in the instruction, no code):** "Before any tool, reply with `<voice>one short line</voice>`" became "Your very
first output must be `<voice>one short line</voice>`, before you call any tool, even a read", and "`1-3 plain sentences`" gained
", never more than three". Same size class (447 characters, under the 450 the unit test allows). One re-run, as the plan allows: 20 / 20.
**The numbers are small (20 turns a run) and one model:** 20 / 20 says the wording works on Sonnet 5.5 on these tasks, not that it
always will; the fall-back for a reply with no closed line is still Read aloud of the whole reply (see [the tag](reply-voice.md#voice-lines-the-words-a-reply-marks-as-spoken)).

**How it was run.** A throwaway 5.0 daemon on port 7480 (its own `FY_HOME`, limits off, outside `ferretry_fleet.slice`), built from this
branch so the ferret got the real `voice` instruction section; one fresh lead ferret per turn on `claude-acorn`, working in a tiny
synthetic project (a CSV, a small TypeScript service, a log, notes, a two-commit git repo). Each ferret first answered a plain "reply
ready" opener, then `fy send` typed `(voice) <words>` into it verbatim, exactly as the voice stream sends it
(`daemon/lib/stream/session.ts`). The harness transcript was then read and each turn scored with the merged grammar, `splitVoice`
(`conversation/contract/voice-tag.ts`):

- **(a)** a **closed** line in a text block before the first tool call of the turn;
- **(b)** the turn's last message, after the last tool, ends in a closed line of **1-3 sentences**;
- **(c)** no line holds a backtick, angle bracket or brace, a path, a file name with an extension, a hex id or uuid, a snake or camel
  case name, a call or flag, or a list marker.

A turn passes only if all three hold. Two of the first twenty prompts (the last commit, today's date) were answered from the context the
ferret was handed, with no tool, so they were not tool-needing; they were replaced by "how many bytes is the stock csv" and "which version of
bun is installed here" and the first pass is kept apart in `u9-gate/pass0-excluded-first-pass/`. The scorer and the prompts are in
`u9-gate/` (`score.ts`, `utterances.txt`); the raw spoken lines for every turn are `u9-gate/<run>/raw/NN-claude.voice.txt`. **Not covered:** a
voice turn to a ferret deep in a long typed conversation, a second voice turn in the same ferret, a helper ferret (it never talks to the
person and is not given the section), and any model other than Sonnet 5.5.

## Not built yet

Voice mode itself **is built**: the machine's speech engine ([host.md](host.md)), the audio stream to it ([stream.md](stream.md)),
the Talk controls, machine-only listening and barge-in (above), the machine's reply voices ([reply-voice.md](reply-voice.md)) and the
first-run Voice step. What is still open:

- **Codex and the voice teaching:** unmeasured. 5.0 cannot yet use a host Codex login in a test daemon, so the agent gate
  ([above](#the-agent-gate-do-ferrets-speak-voice-lines)) ran on Claude only.
- **Real-device numbers** (the owner's phone and iPad: battery, iOS background behaviour, the microphone with the screen
  off) are not measured; the numbers in these docs are from a desktop browser and the machine.
- **Declared for the next voice round** (design: the voice plan of 2026-12-08): one voice host process for every engine
  (the WebAssembly fallbacks still run as threads inside the daemon, see [host.md](host.md)), ~~Opus audio sized by link class~~ (done: V-2, [stream.md](stream.md)), the machine speaking from the transcript itself (the daemon half is built, V-3; the phone half and the live feed are V-3b),
  and machine dictation for a device whose own engines do not fit.
- ~~A machine-wide default chosen during onboarding~~ — done: New machine setup's Voice step renders
  `VoiceEngineChoice` and saves the choice as `voice.yaml`'s `defaultEngine`; a device that has not picked an
  engine dictates with it until it picks its own. Settings › Dictation still shows the device's own choice
  (none) rather than the machine default it is using.

### The call bar says what did not go (refused turns, "Not sent", a dropped connection)

Wherever the person is after a move, the call bar (`features/call/call-notes.tsx`) shows, as well as the call's own chat:

- **a refused turn** (another voice, too short, or the reply's own words with `claimable`): the words, why ("not sent, another
  voice" / "not sent, too short" / "not sent, sounded like the reply") and **That was me**, which sends them to the **call's**
  ferret, never the one on screen. Its 6 s start when it can be seen (a visible page, not hovered or focused); the chat's chip
  counts from the same rule. A turn that was claimed and sent stays sent (the machine shows a claim's result for 2 s only);
  a late or failed claim says so in the bar. A refusal that has a chip never also says "I did not catch that."
- **how the last turn ended** (a failed or cancelled turn) with a dismiss; a dismissal is forgotten when the outcome goes.
- **the machine's kept words ("Not sent")** with Send and Drop, shared with the chat through the voice-mode store.
- **"Listening" is never said before the person can be heard.** The machine is ready before the microphone is (the browser may ask for it, then the sound
  route and the encoder open), and nothing said in between is kept. So the Stop button, the call bar, the screen reader word and **Talk to test** say
  "Starting the microphone. Allow it if your browser asks." (bar: "Starting") until the first unit of real sound has left the page, on **every** stream the call
  opens (`VoiceStreamHandle.onHearing`); after Unmute "Muted" stays until real sound leaves. While the browser still has to ask, the stream is **not opened**
  (`MicSource.ask`): a machine ends a stream with no sound for 5 s, and a question can stay open longer. Where the microphone is already allowed the order is as before.
- **Mute and what was said before it**: nothing captured after the press leaves the page. Sound captured BEFORE it may still arrive a moment later: up to 32 units
  (1.28 s) can be on their way unanswered (the session's credit window), and on a line that stalls more waits behind them until the stream ends; a new
  stream after a cut carries none of it. The first unit after the press says `muted`, so the order tells the two apart, not the clock.
- **Unmute and what was said before it**: while the person is muted the microphone's track is off (`track.enabled`), so the browser itself hands out silence, also for
  what waits behind the track on a busy computer. At the Unmute the page drops its microphone reader with every block it still holds (a busy page reads its
  sound late) and makes a new one, and the first 150 ms of the new one go out as silence (or what the browser says of the track's latency plus 50 ms, where that
  is more), for sound still on its way to the track. So the first 150 ms after an Unmute are lost. A call or a connection that begins muted, and a microphone that
  comes back after a pause, follow the same rule. Known limit: a wireless headset may add its own delay, which no browser tells; sound later than that is not
  covered. A Mute and an Unmute pressed while nothing can be sent are both told to the machine, in order.
- **a dropped connection**: the bar says "Reconnecting" (status `reconnecting`), not "Listening". A close with a turn open
  says what was lost: `4408` (the page went silent) and `1008` (audio faster than real time) say "The connection dropped.
  Please say that again." (`DROPPED_SENTENCE`; `lostATurn` now counts both); the abrupt closes (no code, `1006`, `1012`) keep
  `RESTART_SENTENCE` ("that turn may not have been sent ...").

## One reader per ferret, whatever is mounted

From the agenda overlay on, a chat stays mounted under an opened agenda item and the item draws a second chat of the SAME ferret for its message box, so "Read replies aloud" (`app/features/call/reading-panel.tsx`, slot `conversation.above-composer`) is mounted twice. `app/features/call/one-reader.ts` keeps a line per ferret: **the first chat mounted reads and draws the "Reading the reply" chip; the others read nothing and draw no control that would fight it.** That covers Auto-read and voice mode's live lines alike (both come from the same hook inside the panel), so one reply is read once and its voice lines are handed to the machine once.
When the first chat goes, the next in line becomes the reader **from the rows of that moment**: it mounts its reader then, so the reply the first one read (or was in the middle of saying: its own reading stops when it leaves) is not read again, and the next reply is. The chip is drawn by the reader only, so with the first chat hidden under the overlay the stop chip sits in the hidden chat (the call bar and the call's own Stop are unchanged). A chat of ANOTHER ferret has its own line and takes no seat here; what was found there: its panel starts or stops only a reading it started itself (`useAutoRead` halts only its own key), so its box being mounted, sending or tapping does not cut off the chat below; only its own reply, finishing with Auto-read on, replaces the one reading the page has (one reading at a time is the controller's rule). The unit rows are `tests/unit/app/one-reader.test.tsx`.

**The Stop button of the one reading shows in every chat of the ferret (2026-12-26, allysa's wish).** With an agenda item open over the chat, the reader's own Stop can lie under the item, and any tap stops the reading but nobody sees that. The silent chats of the same ferret (the item's message box) now draw the same "Reading the reply" Stop **while the reader reads**, and a press there stops THE ONE reading (the reader's own stop, published through `showReading` / `useShownReading` in `app/features/call/one-reader.ts`). They read nothing, start nothing and show nothing when the reader is not reading; a chat of another ferret shows nothing of it. In a call (a hosted reading) nothing changes. Changed: the "one reply, ONE chip" row of `one-reader.test.tsx` now counts two chips (one reading, two Stop buttons).
