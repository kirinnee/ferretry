# Voice: how dictation turns speech into text

> Part of the voice docs: [index](../voice.md).

Dictation has **three engines**, and each device chooses one in **Settings › Voice**. None is a
fallback for another, and nothing is chosen for you: until a device has chosen, it uses the default (Parakeet 110M), and the mic
asks you to install it.

| Engine                      | What it costs                                                          | Where the audio goes                                                                    |
| --------------------------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| **Parakeet 110M** (default) | A one-time download of about 150 MB; under 1 GB of memory while in use | Nowhere. It is recorded and transcribed inside this browser.                            |
| **Parakeet 0.6B · live**    | A one-time download of about 615 MB; about 3 GB of memory while in use | Nowhere. Words appear while you speak, transcribed inside this browser.                 |
| **Your browser's speech**   | Nothing to download                                                    | To the browser's vendor (Google for Chrome and Android, Apple for Safari) to transcribe |

Either way, **dictation never sends microphone audio to your daemon**. (Voice mode and Talk to test do, on purpose, and only
over the stream below, sealed end to end and never stored.) Optional clean-up (Groq,
Cerebras — `voice.yaml`, [secrets.md](../secrets.md)) receives the transcript _text_ only.

The interface says "audio never leaves this device" **only while an on-device engine is the active one**
(`features/settings/voice-engine-choice.tsx`, `components/dictation-sheet.tsx`). Anywhere else it
would be a promise the active engine does not keep.

## The review box: by default, nothing reaches the draft without Insert

Every engine ends the same way. While you record, the strip above the composer shows the sound wave
(and live words, for the engines that make them) and stays
non-modal: you can keep typing. On **Stop** the strip becomes a compact **review box**
(`components/dictation-review-box.tsx`):

- the transcript — after clean-up, if clean-up is on — as small, editable text;
- **Insert** (primary) puts it at the composer's caret **as it is at that moment** and never replaces
  the draft; **Discard** drops it; **Record again** throws it away and starts a new take;
- if clean-up changed the words, a quiet **Cleaned | Raw** switch shows and inserts either; each side
  keeps its own edits. If clean-up failed there is no switch: the box says so and shows the raw words;
- keys, when focus is in the text: **Enter** or **⌘/Ctrl+Enter** inserts, **Esc** discards,
  **Shift+Enter** is a newline. The box never takes focus by itself — you may be typing in the composer.

A hidden panel reopens when the take lands, so a finished transcript is never stranded. The hook
(`hooks/use-dictation.ts`) holds the take as `review`; `insert(text)` is the only call that reaches
`onDraft` for a take, so by default the draft cannot change without the person pressing Insert.

### After dictating: Review first, or Insert straight away

A per-device choice in Settings › Voice (`afterDictation` in `lib/stt/stt-settings.ts`, shown with the
**This device** badge; the settings palette finds it as "review first", "insert straight away", "preview"
or "inject"). The default is **Review first**, everything above. Settings use the current `format: 1`
envelope; an unknown format uses the defaults.

**Insert straight away** changes only what happens when the cleaned text is ready:

- the hook calls the same internal commit that **Insert** uses — same caret, selection and spacing rules,
  same transcription-log entry — exactly once, and it never sends the message;
- the panel closes and a small **Inserted · Undo** note (`components/dictation-inserted-toast.tsx`) appears
  above the composer for a few seconds; **Undo** restores the draft and caret as they were before. If the
  person has edited the draft since, the note leaves rather than overwrite their typing;
- anything that is not a clean result still parks the take in the review box with its reason: a failed
  clean-up (the raw words are shown), an empty take, a recognition or permission error. Words are never
  inserted silently from a take that went wrong;
- push-to-talk and the mic button follow the same setting.

## Parakeet 110M on this device

The default engine (`parakeet-tdt-110m`): NVIDIA's Parakeet TDT 110M (CC-BY-4.0, English), as the int8 sherpa-onnx export
`punitd/sherpa-onnx-nemo-parakeet_tdt_transducer_110m-en-36000-int8`, run by the sherpa-onnx WebAssembly runtime
(`@sherpaw/asr`) in a worker. Words appear after Stop; there are no live words. About 150 MB to download, and its text arrives
1.7 s after Stop on a phone-speed CPU (M, `lib/stt/research-numbers.ts`: headless Chrome, CPU slowed 4×).

### Installing it

- **Only on an explicit press.** Settings › Voice shows **Install** on its tile, with the size. Dictation never downloads: an
  uninstalled model is an actionable error, not a surprise download on cellular.
- **Pinned and verified.** Every file is fetched from `huggingface.co` at one commit (`lib/stt/sherpa-models.ts`) and hashed
  (SHA-256) as it arrives. A file that does not match is deleted and downloaded again. The worker hashes the files again when it
  loads them, because any script on this origin can write Cache Storage.
- **Progress, Cancel, Resume.** Files are stored in 32 MiB parts, each with the hash state so far (`lib/stt/model-store.ts`).
  Cancel keeps every finished part; Resume continues with an HTTP `Range` request from the first missing byte.
- **Side by side.** An install downloads at most three files at a time in ALL (`FILE_CONCURRENCY` and `DownloadSlots` in
  `lib/stt/model-store.ts`): the runtime and the model files are separate bundles that download together out of ONE budget
  (`runtimeAndModelInstaller` in `lib/stt/bundle-set.ts`), so peak memory is at most three 32 MiB parts. Progress counts each
  file's own bytes once, so it only moves forward. One failed file stops the others (what they finished is kept) and its error is
  the one shown.
- **Kept in this browser** in Cache Storage (`fy:voice:parakeet-tdt-110m`, and `fy:voice:runtime-sherpa` for the shared runtime).
  **Remove** deletes it and unloads the model. Browsers may still clear site data when they need room (Safari after about seven
  days without a visit); the status then reads "not installed" and Install starts again.

### The network it adds

The download is the only new network traffic, and only on Install: `https://huggingface.co`, which answers with a redirect to
Hugging Face's own CDN (currently `*.hf.co`). **The page's `connect-src` needs no change**: it already allows `https:`, because a
paired daemon can live at any HTTPS origin.

### Running it

- **In a Web Worker** (`app/worker/sherpa-worker.ts`, logic in `lib/stt/sherpa-worker-core.ts`), so a multi-second decode never
  freezes the page. Removing the model terminates the worker, which frees its memory whole. The model loads when the microphone
  opens, so loading overlaps with speaking.
- **WebAssembly, single-threaded.** The app sends no cross-origin-isolation headers, so there is no `SharedArrayBuffer` for
  threads. (The speed-plan machinery that once asked for threads was removed in 5.0 with the engines that used it.)
- The recording is `MediaRecorder` audio decoded and resampled to 16 kHz mono by `decodeAudioData` (`lib/stt/audio-capture.ts`) —
  no AudioWorklet, so no second script for the page policy to allow.

### The input meter

While the microphone is open the dictation strip draws rolling bars, one per ~50 ms of measured loudness, so the reader can see
that what they say is being captured. Silence is flat, reduced motion swaps the scrolling bars for one level bar, and the colour
is the theme's accent. It is wired for every engine through one port (`lib/stt/level-monitor.ts`):

- **On-device engines** tap the stream their own recorder already holds with a read-only `AnalyserNode` that is never connected
  to a destination. There is no second `getUserMedia`, and the bars move for exactly the audio being transcribed.
- **Your browser's speech** owns its microphone and exposes no level, so there is no stream to tap. The hook opens a **meter-only**
  stream beside it (`audio: true`, nothing recorded), releases it the moment dictation ends, and treats any refusal as "no bars" —
  never as a failed dictation.

If the meter hears nothing for three seconds the strip says so ("No microphone signal yet").

### Self-hosted runtime, and what the page policy allows

- The sherpa-onnx WebAssembly binary (14 MB) is **built into the app** under `/assets/` — no CDN. Its SHA-256 is pinned in
  `SHERPA_RUNTIME` (`lib/stt/sherpa-models.ts`), and a unit test re-hashes the installed package so a version bump cannot drift.
- The signed release **lists and verifies** that binary like every other file, but the service worker does not download it at
  install (`isDeferredReleaseFile`): only people who install Parakeet 110M ever fetch it, verified, on the same Install press. The
  Google engine's MediaPipe binary is deferred the same way.
- `public/_headers` adds **`'wasm-unsafe-eval'`** to `script-src`. It allows WebAssembly to compile and nothing else — no `eval`,
  no `new Function`. `'unsafe-eval'` stays absent, and `scripts/validate/pages-config.sh` pins both facts.
- **Trusted Types**: the worker is started with a URL the `fy-worker` policy made, which accepts only the app's own hashed
  `/assets/sherpa-worker-<hash>.js` and `/assets/google-worker-<hash>.js` (and the dev server's address for them) besides the
  service worker (`packages/app/src/security/trusted-types.ts`).

## Which engine a device dictates with by default

**Three engines** are offered side by side in **Settings › Voice**, each tile carrying the numbers the on-device speech research
measured for it (`lib/stt/research-numbers.ts`). Until a device picks one, it dictates with (`lib/stt/engine-defaults.ts`):

1. the machine's default from `voice.yaml`, where `parakeet` means Parakeet on this device (110M);
2. otherwise **Parakeet TDT 110M**, on a phone and on a computer alike.

A default never downloads anything; until it is installed, the microphone says to install it. A device whose stored pick names an
engine this build no longer has (removed in 5.0: Whisper, Vosk, Parakeet 0.6B on ONNX Runtime, Zipformer, Moonshine) reads as
having chosen nothing, and so dictates with the default; nothing is migrated or rewritten.

## Parakeet 0.6B · live on this device (AudioTranscriber)

Each tile names the model, then one quiet line: who made it, which engine runs it, and where (`NVIDIA model, Google MediaPipe engine, on this device`). The tile was called "Google live words" until the owner asked whether that was a model or an engine.

The second on-device engine, tile **Parakeet 0.6B · live** in Settings › Voice (`google-audio-transcriber`): Google AI Edge's
[AudioTranscriber](https://developers.google.com/edge/mediapipe/solutions/audio/audio_transcriber) running **NVIDIA Parakeet
TDT 0.6B v3** as one `.litertlm` file, on MediaPipe's WebAssembly runtime, in a worker. Words appear **while you speak**
(settled phrases first, the phrase being heard greyed, corrected as you go), with punctuation and capitals from the model, in 25
European languages. Audio stays on the device; nothing but the model download uses the network.

- **Where it comes from (official upstream only, each pinned and hashed like every other model here;
  `lib/stt/google-transcriber-model.ts`).**
  - The model: `litert-community/parakeet-tdt-0.6b-v3` on Hugging Face (Google's `litert-community` organisation), file
    `parakeet_tdt_0.6b_v3_5s_i8_stateful.litertlm`, at commit `cd95f7bb97fd`: **614,588,752 bytes**, SHA-256
    `66c5a74c…eeb3504` (Hugging Face's own `x-linked-size` / `x-linked-etag`, re-computed from the bytes).
  - The runtime: `@mediapipe/tasks-audio` **1.2.3** on npm (Google, Apache-2.0), its `audio_wasm_module_internal.wasm`: **21,979,681
    bytes**, SHA-256 `49effd46…c850a`. Self-hosted: the build emits it under `/assets/`, the signed release lists it and **defers**
    it (`isDeferredReleaseFile`), and only this engine's Install downloads it. Its JavaScript loader is part of the app's build.
  - A unit test re-hashes the installed package, so a version bump that forgets the pin fails.
- **Licence.** The model is **CC-BY-4.0** (the Hugging Face model page's `license: cc-by-4.0`; base `nvidia/parakeet-tdt-0.6b-v3`): credit
  to NVIDIA for the model and to Google AI Edge for the conversion, said on the tile (behind the "i"). The runtime is Apache-2.0.
- **Install, hashing and Remove** are the shared on-device ones (`bundle-set.ts`): the runtime and the model download side by
  side, 636.6 MB in all; every byte is hashed as it arrives and again on every read; a flipped bit is refused (`integrity`) and
  nothing of it stays; Remove deletes both caches (the runtime stays only while another MediaPipe model needs it — none does).
- **The worker never fetches.** `app/worker/google-worker.ts` hands Emscripten the verified runtime bytes through its own
  `Module.instantiateWasm` hook (MediaPipe's loader keeps a `Module` set before the task is created) — a `blob:` URL would be
  refused by `connect-src` — and hands the task the verified model bytes. It runs the **CPU delegate** the model page
  recommends; the GPU delegate is not offered until it has been measured. The page's policy needed one change: the worker
  script name (`google-worker-<hash>.js`) joins the speech workers Trusted Types accepts.
- **How words arrive** (`lib/stt/google-worker-core.ts`): the transcriber works in 5 s windows that advance 2.5 s. Each advance
  answers the oldest 2.5 s as a **final** segment (never changes) and the 5 s ahead as an **interim** one (replaced by the next
  answer). The page side is the sherpa engine's protocol and streaming session, unchanged.

### Measured, and what that says (2026-11-24)

`tests/realworld/google-transcriber.realworld.test.ts` (real Chrome, the **built** app's real `_headers` policy, a fake microphone
playing `clip-5s.wav`, the shipped voice's own Install and dictation session). 32-core Linux x64, load average ~8.

| What                                                    | Full speed            | Browser held to a quarter of one core |
| ------------------------------------------------------- | --------------------- | ------------------------------------- |
| Install (636.6 MB, hashed)                              | 8 s                   | 36–39 s                               |
| First take: Stop → text, **includes loading the model** | 9 s                   | 41–43 s                               |
| Warm take, 5 s clip: Stop → text                        | **1.2 s**             | **8.2 s**                             |
| First live words                                        | 3.9 s into the take   | none within the 5 s take              |
| Clip transcribed                                        | word for word, 0% WER | word for word, 0% WER                 |
| Memory, whole browser, model loaded                     | 3.0 GB                | 3.0 GB                                |

- **The load is slow because the bytes are hashed again on every read** (the doctrine: nothing stored is trusted): about 7 s
  of the 9 s (the model alone builds in 1.9 s when handed its bytes, in a plain page). The worker lives until the engine is unloaded, so only the first take of a session pays.
- **It is a laptop engine.** At a quarter of one core, the nearest this box has to the research's 4× CPU slowdown (Chrome's
  `Emulation.setCPUThrottlingRate` is refused for workers — "only supported for pages" — and this engine runs in one), it needed 8.2 s
  after Stop and drew no live words in 5 s. The tile
  says so: Speed 8.2 s, Size 637 MB, "A laptop."
- **Accuracy is not scored on the 33 key terms**: that technical set is not in this repository, so the tile draws no Accuracy bar.
  What is known: the bench clip came out right, word for word; the model is NVIDIA's Parakeet 0.6B; Google
  reports 5.07–5.15% average WER over a 5-set English streaming test (280 utterances), within 0.17 points of the unquantised model.
- **A phone is not measured.** No phone was available for this change. The model needs a 615 MB download and ~3 GB of
  browser memory, so some phones will refuse it — the tile shows its size and measured speed before anything downloads.

Run it yourself (manual, never in CI): build the app, then
`FY_VOICE_APP_DIST=<dist> FY_VOICE_GOOGLE_MODEL=<the .litertlm> CHROME_PATH=<chrome> bun test tests/realworld/google-transcriber.realworld.test.ts`
in `packages/plugins/voice`; prefix it with `FY_VOICE_LIMITED=1 systemd-run --user --scope -p CPUQuota=25%` for the quarter-core column.

## Your browser's speech

The browser's own `SpeechRecognition` (`lib/stt/browser-recognition.ts`). Nothing to download, live
words while you speak, and on Chrome, Android and Safari the audio goes to the vendor's speech service,
so it needs a connection and the vendor's privacy policy applies. Firefox does not offer it, and an
installed iPhone/iPad Home Screen app cannot use it. **First-run onboarding never records with it**: the
"Test your audio" step (`features/onboarding/voice-test.tsx`) only records with a verified on-device engine, so
choosing Your browser's speech there sends no audio anywhere and Record says to pick an on-device voice.

## Dictation on the machine

For a device that has **no on-device engine that fits** (owner rule 2026-11-26: "if none loads on a device, that device uses the
machine's transcriber … and says so"). The microphone goes to the paired machine over the same sealed voice stream and the words
come back to the review box like any other engine's. It is the **last resort, never a quiet one**:

- **When.** `shouldDictateOnMachine` (`app/lib/stt/machine-voice.ts`) says yes only when the machine can be reached, the person did
  not pick **browser voice**, and no on-device engine fits this browser: every engine's support check fails (no WebAssembly in a worker,
  no Cache Storage, no microphone capture, no secure page), or the browser reports less memory than twice the lightest engine's
  (~330 MB: a third of 0.6B's ~1 GB, D from the catalog; the 2× headroom is G). An engine that fits but is not installed yet is the
  person's to install; it is never a reason to leave the device. A device with an engine that fits never opens this stream.
- **Asks first, once for each computer.** The first press on such a device opens no microphone: the panel says "No speech engine fits this device.
  Your voice goes to <computer> only, encrypted, and is never stored." with **Dictate on <computer>** and **Not now**. The yes is
  for that ONE computer, kept on this device by its daemon id (`dictateOnComputers` in `fy:voice:stt-settings`): another computer asks
  for itself, a page that does not know the id asks every time, and unpairing a computer takes its yes away (the app half's `forget`).
  Choosing an engine empties the list, because the choice may have been made for the promise that nothing leaves the device. Push-to-talk takes the same road.
- **Says so, everywhere, from one place.** The mic's tip, the panel (in sight from the moment the microphone opens and while words
  arrive, and read aloud), "Transcribing on <computer>", and Settings › Voice under the chosen engine and in the help of Dictation all
  take their sentences from `app/lib/stt/where-sound-goes.ts`, which is given WHO LISTENS and never the engine alone. Its test holds
  every other file of the app to not saying that audio stays here.
- **"Never stored", read to its end.** The sound is sealed end to end on every carrier, and a relay sees constant-size units only. On
  the computer it is held in memory by the stream (`daemon/lib/stream/samples.ts`) and by the voice program, and let go when the take
  ends, fails or is cancelled. The voice daemon writes model files and their proofs, spend and key tests, a word list and a fixed file
  for quiet threads: never sound. The log has numbers only, a dictation makes no voiceprint, and core dumps are closed at the start
  ([secrets.md](../secrets.md)). It is said of the SOUND: a person who turned on Groq or Cerebras clean-up sends the written words there.
- **Needs `voice.use`** (the stream's own route capability) and speech installed on the machine (`409 voice_not_ready` otherwise, said
  in a sentence). It needs **no** fleet grant and never sends to a ferret.
- **The take.** `{t:'start', v:1, purpose:'dictate'}` (nothing else is accepted on it). Live words come down as the person speaks
  (the same fragments as `test`). A pause is part of the take: it ends when the device **mutes** (Stop) or at the 120 s cap, never on
  silence. A pause of more than a second is not given to the fast engine, which would lose a short word after it or write words nobody
  said: each spoken part is decoded alone, while the person is quiet, and the texts are put together (`engine/parted-turn.ts`).
  Google's engine hears as it goes and is given the pause. The machine then decodes what it has, sends the **final** revision once, and ends the stream itself (close 1000) after the
  last fragment. A take with no voice answers `dropped / no_words` and ends the same way. Stop waits at most 15 s for the text, then
  says the machine did not answer.
- **Declared gaps.** With Google's engine a single short word after a long pause can still be lost. The microphone opens when the stream opens (as Talk to test does), not inside the click, so a browser that
  demands a gesture for the permission may ask again (G). The input meter shows no bars (the stream owns the microphone). A machine
  take is not written to the transcription log, whose engine list has no machine value.

## Starting to transcribe during the send countdown

Live voice sends a message 1.5 s after the last word, with a visible countdown. `beginFinish()`
(`lib/stt/tentative-take.ts`, an optional method on the session contract) lets the caller start decoding
**while the pause is still being confirmed**:

```ts
const take = session.beginFinish(); // null when this engine cannot, or the mic is not open
// speech resumed:  take?.discard()          // instant; the recording is still open
// the pause held:  await session.finish()   // reuses the decode when only quiet followed it
```

`finish()` reuses the early answer only when **every 20 ms frame** of the audio since the snapshot is quiet
(RMS under 0.01) — a short burst of resumed speech followed by a long pause is not averaged away — and the
attempt was not discarded, replaced or cleared meanwhile; otherwise it decodes the whole take afresh, so the words are always those of the audio that was said. It
never stops the microphone and never sends anything. Offered by the whole-take engine (Parakeet 110M); not by Parakeet 0.6B · live
(they stream) or Your browser's speech. Slice 4 (the Live loop) will call it; nothing ships calling it yet, in dictation or elsewhere.
