# Voice: how dictation turns speech into text

> Part of the voice docs: [index](../voice.md).

Dictation has **two engines**, and each device chooses one in **Settings › Voice**. Neither is a
fallback for the other, and nothing is chosen for you: until a device has chosen, the mic asks.

| Engine                      | What it costs                                                          | Where the audio goes                                                                    |
| --------------------------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| **Parakeet on this device** | A one-time download of about 683 MB; about 1 GB of memory while in use | Nowhere. It is recorded and transcribed inside this browser.                            |
| **Phone/browser voice**     | Nothing to download                                                    | To the browser's vendor (Google for Chrome and Android, Apple for Safari) to transcribe |

Either way, **dictation never sends microphone audio to your daemon**. (Voice mode and Talk to test do, on purpose, and only
over the stream below, sealed end to end and never stored.) Optional clean-up (Groq,
Cerebras — `voice.yaml`, [secrets.md](../secrets.md)) receives the transcript _text_ only.

The interface says "audio never leaves this device" **only while Parakeet is the active engine**
(`features/settings/voice-engine-choice.tsx`, `components/dictation-sheet.tsx`). Anywhere else it
would be a promise the active engine does not keep.

## The review box: by default, nothing reaches the draft without Insert

Both engines end the same way. While you record, the strip above the composer shows the sound wave
(and live words only if you switched on the experimental toggle in Settings › Voice) and stays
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
or "inject"). The default is **Review first**, everything above. The settings payload is version 2; a
version 1 payload still reads, with the new field defaulting to `review`, and the next save writes
version 2.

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

## Parakeet on this device

Ported from kteam's browser engine (`parakeet-browser-v3`): NVIDIA's Parakeet TDT 0.6B v3 (CC-BY-4.0,
multilingual), as the int8 ONNX export
[`ysdede/parakeet-tdt-0.6b-v3-onnx`](https://huggingface.co/ysdede/parakeet-tdt-0.6b-v3-onnx), run by
[parakeet.js](https://github.com/ysdede/parakeet.js) 1.4.4 on ONNX Runtime Web 1.24.1.

### Installing it

- **Only on an explicit press.** Settings › Voice shows **Install Parakeet (about 683 MB)**. Dictation
  never downloads: an uninstalled model is an actionable error, not a surprise download on cellular.
- **Pinned and verified.** Every file is fetched from `huggingface.co` at one commit
  (`lib/stt/parakeet-model.ts`) and hashed (SHA-256) as it arrives. A file that does not match is
  deleted and downloaded again. The worker hashes the files again when it loads them, because any script
  on this origin can write Cache Storage.
- **Progress, Cancel, Resume.** Files are stored in 32 MiB parts, each with the hash state so far
  (`lib/stt/parakeet-store.ts`). Cancel keeps every finished part; Resume continues with an HTTP `Range`
  request from the first missing byte.
- **Side by side.** An install downloads at most three files at a time in ALL (`FILE_CONCURRENCY` and `DownloadSlots` in
  `lib/stt/model-store.ts`): a model's runtime and its model files are separate bundles that download together, out of ONE
  budget (`runtime-model-store.ts` for Whisper, `runtimeAndModelInstaller` in `bundle-set.ts` for the sherpa models), so peak
  memory is at most three 32 MiB parts. Progress counts each file's own bytes once, so it only
  moves forward. One failed file stops the others (what they finished is kept) and its error is the one shown; the status check
  reads every file at once.
- **Kept in this browser** in the Cache Storage cache `fy-stt-parakeet-v1`. **Remove** deletes it and
  unloads the model. Browsers may still clear site data when they need room (Safari after about seven
  days without a visit); the status then reads "not installed" and Install starts again.

### The network it adds

The download is the only new network traffic, and only on Install: `https://huggingface.co`, which
answers with a redirect to Hugging Face's own CDN (currently `*.hf.co`). **The page's `connect-src`
needs no change**: it already allows `https:`, because a paired daemon can live at any HTTPS origin.
Naming `huggingface.co` there alone would add nothing, and would not cover the CDN host the redirect
lands on, which Hugging Face may change.

### Running it

- **In a Web Worker** (`src/worker/parakeet-worker.ts`, logic in `lib/stt/parakeet-worker-core.ts`), so a
  multi-second decode never freezes the page. Removing the model terminates the worker, which frees its
  memory whole.
- **WebAssembly, single-threaded.** ONNX Runtime's WebGPU provider cannot run this int8 encoder (the
  fp32 one is a 2.5 GB download), and the app sends no cross-origin-isolation headers, so there is no
  `SharedArrayBuffer` for threads. Measured on a fast desktop: about 1.8 s for 5 s of speech; expect longer
  on a phone. The model loads when the microphone opens, so loading overlaps with speaking. Why not threads,
  what they would give, and what turning them on would cost: [Speed](#speed-which-path-each-engine-runs-on).
- The recording is `MediaRecorder` audio decoded and resampled to 16 kHz mono by `decodeAudioData`
  (`lib/stt/audio-capture.ts`) — no AudioWorklet, so no second script for the page policy to allow.

### The input meter

While the microphone is open the dictation strip draws rolling bars, one per ~50 ms of measured
loudness, so the reader can see that what they say is being captured. Silence is flat, reduced motion
swaps the scrolling bars for one level bar, and the colour is the theme's accent. It is wired for
**both** engines through one port (`lib/stt/level-monitor.ts`):

- **Parakeet** taps the stream its own recorder already holds with a read-only `AnalyserNode` that is
  never connected to a destination. There is no second `getUserMedia`, and the bars move for exactly
  the audio being transcribed.
- **Browser voice** owns its microphone and exposes no level, so there is no stream to tap. The hook
  opens a **meter-only** stream beside it (`audio: true`, nothing recorded), releases it the moment
  dictation ends, and treats any refusal as "no bars" — never as a failed dictation.

If the meter hears nothing for three seconds the strip says so ("No microphone signal yet").

### Live words (near-live, experimental, off by default)

Parakeet is not a streaming model, so live words are **near-live** (`lib/stt/near-live.ts`). They are
**experimental and OFF by default**: the default is batch transcription after Stop. The per-device
**Live words (experimental)** switch (Settings › Voice, shown while Parakeet is the engine) turns them on.

The choice is stored as `liveWordsOptIn`. An earlier build defaulted live words to on and wrote
`liveWords: true` for everyone, which proves no choice; that key is no longer read, so an existing
device starts at off and only a choice made after this shipped can turn it on.

- **While recording**, about every 1.2 s the recording so far is decoded (`AudioRecording.peek`) and
  the audio since the last committed point is transcribed again, with word times. Words two passes
  in a row agree on (LocalAgreement-2) are **committed** and never change; the rest are **interim**,
  shown greyed in the dictation strip where browser voice shows its words.
- **A window only ever starts in a pause.** Parakeet (int8, through parakeet.js) answers _nothing_,
  or stops part-way, for many windows cut at an arbitrary point in speech — measured: cutting at the
  model's own word boundaries, most windows came back empty, and moving a cut by 10 ms flips the
  answer. Windows that open in real silence, 180 ms before the voice resumes, are the reliable ones.
  So agreed words commit only up to a pause in the audio, and the window then moves past them, which
  keeps every pass short however long the dictation runs. Past 6 s uncommitted it cuts at any pause
  that leaves 2.5 s; past 16 s with no pause at all, live words stop for the take.
- **A miss is not silence.** An empty answer for a window that holds speech keeps the words on screen
  and the next pass tries again with more audio.
- **Never two inferences at once.** The next pass is scheduled only after the last one answered. A
  pass that takes most of its interval doubles the interval (up to 4.8 s); one that takes longer
  than that, or longer than the audio it covered, pauses live words for the take and the strip says
  **live words paused — device too slow**.
- **Stop** transcribes only the uncommitted tail and replaces the interim words with it; with nothing
  committed that is exactly the single pass over the whole take. A tail the model misses falls back to
  that single pass, so the final text is never less accurate than it. Clean-up (Groq, Cerebras, local
  word correction) still runs once, on the final text only.
- **Cost:** passes run only while the microphone is open; the worker idles otherwise. Off, the take is
  transcribed once on Stop, as before.

The loudness math behind "pause" (RMS, noise floor, quiet threshold) lives in `lib/stt/energy.ts`, used by
near-live (the turn endpointer that shared it was dropped, see
[Pause detection](voice-mode.md#pause-detection-the-end-of-a-spoken-turn)).

`packages/pwa/harness/parakeet-near-live-smoke.ts` measures it in a real browser (manual, like the
smoke below): it plays LibriSpeech dev-clean clips into the shipped transcriber in real time and
reports pass times, how far live words trail the speech, Stop-to-final time and the word error rate
next to the single pass. `PARAKEET_SMOKE_SLOWDOWN=3` stands in for a phone.

### Self-hosted runtime, and what the page policy allows

- The ONNX Runtime WebAssembly binary (12.3 MB) is **built into the app** under `/assets/` — no CDN.
  parakeet.js would otherwise point ONNX Runtime at jsDelivr; the worker instead hands the runtime its
  verified bytes (`env.wasm.wasmBinary`), so no path is ever resolved. Its SHA-256 is pinned in
  `ORT_RUNTIME_FILE`, and a unit test re-hashes the installed package so a version bump cannot drift.
- The signed release **lists and verifies** that binary like every other file, but the service worker
  does not download it at install (`isDeferredReleaseFile`): only people who install Parakeet ever
  fetch it, verified, on the same Install press.
- `public/_headers` adds **`'wasm-unsafe-eval'`** to `script-src`. It allows WebAssembly to compile and
  nothing else — no `eval`, no `new Function`. Without it Chromium refuses to instantiate the runtime.
  `'unsafe-eval'` stays absent, and `scripts/validate/pages-config.sh` pins both facts.
- **Trusted Types**: the worker is started with a URL the `fy-worker` policy made, which accepts only the
  app's own hashed `/assets/parakeet-worker-<hash>.js` (and the dev server's address for it) besides
  the service worker (`lib/trusted-types.ts`).

### Proving it in a real browser

Unit tests use fakes and never touch the network. `packages/pwa/harness/parakeet-smoke.ts` is the
end-to-end proof: it serves the built app under its real `_headers`, installs the real model from
Hugging Face into a fresh Chrome profile, and transcribes a LibriSpeech sample. It downloads ~683 MB,
so it is **manual and never runs in CI**:

```sh
cd packages/pwa && bunx vite build && bun harness/parakeet-smoke.ts
```

## Which engine a device dictates with by default

Every engine is offered side by side in **Settings › Voice**, each row carrying the numbers the on-device
speech research measured for it (`lib/stt/research-numbers.ts`: headless Chrome with a 4× slower CPU,
20 LibriSpeech clips and 10 synthetic technical dictations). Until a device picks one, it dictates with
(`lib/stt/engine-defaults.ts`):

1. the machine's default from `voice.yaml`, where `parakeet` means the Parakeet that suits this device;
2. otherwise, on a **phone** (touch-first, or at most 4 GB of memory), **Parakeet TDT 110M** on the
   sherpa runtime: 2.0% WER like Parakeet 0.6B, 149 MB, 0.87 GB of memory, text 1.7 s after Stop at 4×;
3. otherwise, on a **computer**, **Parakeet TDT 0.6B v3**: the most accurate measured and multilingual.

A default never downloads anything; until it is installed, the microphone says to install it.

The streaming **Zipformer 20M** is not offered: in the research benchmark, and again through this app's
own worker on the same 30 clips, it dropped the first second of 26 of 33 utterances.

## Whisper tiny.en and base.en on this device

OpenAI's Whisper (MIT), English only, as the q8 ONNX exports
[`onnx-community/whisper-tiny.en`](https://huggingface.co/onnx-community/whisper-tiny.en) and
[`onnx-community/whisper-base.en`](https://huggingface.co/onnx-community/whisper-base.en), run by
[transformers.js](https://github.com/huggingface/transformers.js) 4.3.1 in a worker
(`src/worker/whisper-worker.ts`, logic in `lib/stt/whisper-worker-core.ts`). Words appear after Stop;
there are no live words.

- **Installing** works like Parakeet's: explicit, pinned at one commit, hashed, resumable, removable
  (`lib/stt/whisper-model.ts`). Every file transformers.js reads is pinned — the model and generation
  configs, the feature-extractor config, the tokenizer and its config, and the two graphs.
- **One shared runtime.** Both models run on ONNX Runtime Web's plain WebAssembly build
  (`ort-wasm-simd-threaded.wasm`, ~12 MB) — the same binary Parakeet runs — kept once in
  `fy-stt-transformers-js-v1` (`lib/stt/runtime-model-store.ts`). Installing the second model does not
  download it again; removing one keeps it while the other is installed. It is the same
  `onnxruntime-web` 1.24.1 Parakeet runs: the root `package.json` overrides transformers.js's own pin,
  and Vite aliases both `onnxruntime-web` and transformers.js's `onnxruntime-web/webgpu` to
  `onnxruntime-web/wasm`. Like Parakeet's copy, it is listed in the signed release but only downloaded
  on Install (`isDeferredReleaseFile`).
- **The worker never fetches.** transformers.js is handed the verified bytes as its cache, keyed by the
  pinned URL (the commit is fixed in `env.remotePathTemplate`, because some of its own lookups pass no
  revision); its `fetch` answers `404` for anything not pinned; its browser and WASM caches are off; and
  ONNX Runtime gets its binary as bytes with `wasmPaths` cleared, so it uses the glue embedded in the
  bundle and never jsDelivr.
- **WebAssembly only, no WebGPU** (more in [Speed](#speed-which-path-each-engine-runs-on)). The WebGPU-capable build's binary
  (`ort-wasm-simd-threaded.asyncify.wasm`, 27,084,114 bytes) is over Cloudflare Pages' 25 MiB per-file
  limit: while the app shipped it, every Pages deploy failed (2026-10-23 to 2026-10-24). So the worker's
  `gpu` port answers `false` and the core builds every model on WebAssembly, under the page's CSP and
  Trusted Types; Try it, and the dictation timing, still name the backend
  (`Whisper tiny.en q8 · 2575352 · WebAssembly`). The core's WebGPU-first path
  (`lib/stt/whisper-worker-core.ts`) is kept, tested against fakes, for a WebGPU runtime that fits the
  host. `scripts/ci/build-pwa.sh` fails any build that
  emits a file over 24 MiB, so a runtime that does not fit fails the PR instead of the deploy.
- **Measured** (`harness/whisper-smoke.ts`, desktop Chrome on x64, WebAssembly, one thread, a 10 s
  LibriSpeech clip): tiny.en 2.2 s (4.6 s for the first take, which loads the model), base.en 4.2 s
  (7.5 s); roughly 600 MB and 750 MB of memory while transcribing.
- **Not tested on Safari before 26.** It is the build transformers.js itself picks for Safari < 26 without
  WebGPU, so such a Safari should load it, but no run has proven it.
- **Node-only dependencies are stubbed.** transformers.js declares `onnxruntime-node` (~300 MB) and
  `sharp`, which only its Node build imports. The root `package.json` overrides both to the throwing
  stubs in `packages/pwa/vendor/`, so neither is installed.

## Vosk small English on this device: the light floor

`vosk-small-en` in the on-device catalog (`lib/stt/model-catalog.ts`): Alpha Cephei's
`vosk-model-small-en-us-0.15` (Apache-2.0) on the Vosk/Kaldi WebAssembly runtime. It is the smallest
install (about 44 MB) and the lightest on memory (about 110 MB while it listens), and it is a TRUE
streaming recognizer, so Settings shows it with **Live words** and there is no opt-in: words appear while
you speak, committed at each pause, and the text is ready about 0.1 s after Stop. It is the least
accurate engine here (9.85% WER on LibriSpeech test-clean, as published) and English only.

- **What is pinned.** One file: the OFFICIAL `vosk-model-small-en-us-0.15.zip` (41,205,931 bytes, SHA-256
  `30f26242…0942498`, byte-identical to alphacephei.com's), served from
  `tech-guy-1991-A/vosk-model-small-en-us-0.15` at one Hugging Face commit, plus the runtime binary
  (`@lichess-org/vosk-browser@0.0.3`'s `vosk.wasm`, 3 MB), self-hosted and deferred like ONNX
  Runtime's. Both live in the `fy-stt-vosk-small-en-v1` cache (`lib/stt/vosk-model.ts`).
- **No network in the worker** (`src/worker/vosk-worker.ts`). It reads the verified bytes back from the
  store, hands the runtime its binary as bytes (`wasmBinary`), writes the zip into the runtime's
  in-memory file system, unpacks it with the runtime's own unpacker, and drops both copies once Kaldi
  has read the model (`lib/stt/vosk-runtime.ts`). Nothing is kept in IndexedDB.
- **No eval.** The package's Emscripten glue builds its embind invokers with `new Function`, which the
  page's policy refuses (no `'unsafe-eval'`, Trusted Types). The build rewrites those two places into
  eval-free closures and keeps only the glue, not the package's own downloading worker
  (`voskEvalFreeGlue` in `vite.config.ts`); a package whose glue changed shape fails the build. The
  same build without the rewrite is refused by Chrome with "Evaluating a string as JavaScript violates
  the following Content Security Policy directive".
- **Streaming.** `lib/stt/vosk-session.ts` reads the recording every 0.4 s and feeds the worker only the
  audio it has not had; the worker (`lib/stt/vosk-worker-core.ts`) answers committed and interim words
  through `onLive`. A failure to load ends the dictation at once rather than at Stop.

`packages/pwa/harness/vosk-smoke.ts` is its end-to-end proof under the real `_headers` (manual, never
in CI; it downloads ~41 MB): it installs the model, streams a LibriSpeech sample in recording-sized
pieces, and fails on a policy violation, on no live words, or on any request after the install other
than the worker's own script.

```sh
cd packages/pwa && bunx vite build && bun harness/vosk-smoke.ts
```

## Google live words on this device (AudioTranscriber)

An extra dictation engine, tile **Google live words** in Settings › Voice (`google-audio-transcriber`): Google AI Edge's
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
  after Stop (Parakeet 0.6B on ONNX Runtime: 7.1 s at 4×, a different and gentler throttle) and drew no live words in 5 s. The tile
  says so: Speed 8.2 s, Size 637 MB, "A laptop."
- **Accuracy is not scored on the 33 key terms**: that technical set is not in this repository, so the tile draws no Accuracy bar.
  What is known: the bench clip came out right, word for word, like Parakeet 0.6B on ONNX Runtime; the weights are the same; Google
  reports 5.07–5.15% average WER over a 5-set English streaming test (280 utterances), within 0.17 points of the unquantised model.
- **A phone is not measured.** The one-click page (`tests/realworld/dev/speed-bench/`, `bunx vite` in `packages/app`) lists this engine
  too, for a phone on `adb reverse`; no phone was available for this change. The model needs a 615 MB download and ~3 GB of
  browser memory, so some phones will refuse it — the tile shows its size and measured speed before anything downloads.

Run it yourself (manual, never in CI): build the app, then
`FY_VOICE_APP_DIST=<dist> FY_VOICE_GOOGLE_MODEL=<the .litertlm> CHROME_PATH=<chrome> bun test tests/realworld/google-transcriber.realworld.test.ts`
in `packages/plugins/voice`; prefix it with `FY_VOICE_LIMITED=1 systemd-run --user --scope -p CPUQuota=25%` for the quarter-core column.

## Phone/browser voice

The browser's own `SpeechRecognition` (`lib/stt/browser-recognition.ts`). Nothing to download, live
words while you speak, and on Chrome, Android and Safari the audio goes to the vendor's speech service,
so it needs a connection and the vendor's privacy policy applies. Firefox does not offer it, and an
installed iPhone/iPad Home Screen app cannot use it. **First-run onboarding never records with it**: the
"Test your audio" step (`features/onboarding/voice-test.tsx`) only records with a verified on-device engine, so
choosing Browser voice there sends no audio anywhere and Record says to pick an on-device voice.

## Dictation on the machine

For a device that has **no on-device engine that fits** (owner rule 2026-11-26: "if none loads on a device, that device uses the
machine's transcriber … and says so"). The microphone goes to the paired machine over the same sealed voice stream and the words
come back to the review box like any other engine's. It is the **last resort, never a quiet one**:

- **When.** `shouldDictateOnMachine` (`app/lib/stt/machine-voice.ts`) says yes only when the machine can be reached, the person did
  not pick **browser voice**, and no on-device engine fits this browser: every engine's support check fails (no WebAssembly in a worker,
  no Cache Storage, no microphone capture, no secure page), or the browser reports less memory than twice the lightest engine's
  (~330 MB: a third of 0.6B's ~1 GB, D from the catalog; the 2× headroom is G). An engine that fits but is not installed yet is the
  person's to install; it is never a reason to leave the device. A device with an engine that fits never opens this stream.
- **Says so.** The mic's title reads "Dictating on <machine>" (`dictatingOn` on the dictation handle); nothing about it is
  silent. Audio is sealed end to end on every carrier, is never stored on either side, and a relay sees constant-size units only.
- **Needs `voice.use`** (the stream's own route capability) and speech installed on the machine (`409 voice_not_ready` otherwise, said
  in a sentence). It needs **no** fleet grant and never sends to a ferret.
- **The take.** `{t:'start', v:1, purpose:'dictate'}` (nothing else is accepted on it). Live words come down as the person speaks
  (the same fragments as `test`). A pause is part of the take: it ends when the device **mutes** (Stop) or at the 120 s cap, never on
  silence. The machine then decodes what it has, sends the **final** revision once, and ends the stream itself (close 1000) after the
  last fragment. A take with no voice answers `dropped / no_words` and ends the same way. Stop waits at most 15 s for the text, then
  says the machine did not answer.
- **Declared gaps.** The microphone opens when the stream opens (as Talk to test does), not inside the click, so a browser that
  demands a gesture for the permission may ask again (G). The input meter shows no bars (the stream owns the microphone). A machine
  take is not written to the transcription log, whose engine list has no machine value.

## Speed: which path each engine runs on

**Short version.** On-device speech runs on single-thread WebAssembly today, and the app picks that for
every device. Two faster paths exist in principle — WebGPU and multi-thread WebAssembly — and this section
says what each needs, what was measured, and why neither is switched on. The code that chooses between them
automatically, remembers a failure, and shows the result in Settings **is** shipped; it simply has nothing
faster to choose until the owner decides on the one trade-off below.

### What is true today (read from the code, 2026-11-05)

| Question                                | Answer                                                                                                                                                                                                                                                                                                                             |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What does ONNX Runtime Web 1.24.1 ship? | Two builds. The default entry is **WebGPU + WebAssembly** (`ort-wasm-simd-threaded.asyncify.wasm`, 27,084,114 bytes). `onnxruntime-web/wasm` is **WebAssembly only** (`ort-wasm-simd-threaded.wasm`, ~12 MB). The wasm file is threads-capable; threads need `SharedArrayBuffer`.                                                  |
| Which one does this app ship?           | **WebAssembly only.** `vite.config.ts` aliases the WebGPU entry away because its binary is over Cloudflare Pages' 25 MiB per-file limit (every Pages deploy failed 2026-10-23 → 10-24). `scripts/ci/build-pwa.sh` fails any build that emits a file over 24 MiB.                                                                   |
| What do the workers ask for?            | Parakeet 0.6B: `executionProviders: ['wasm']`; Whisper (transformers.js): `device: 'wasm'`; Parakeet 110M and the other sherpa models: sherpa-onnx's prebuilt `asr.wasm` (no pthreads, no WebGPU); Vosk: Kaldi WebAssembly. Thread count is now the page's request (below).                                                        |
| Is the PWA cross-origin isolated?       | **No.** `public/_headers` has no `Cross-Origin-Opener-Policy` or `Cross-Origin-Embedder-Policy`, so `crossOriginIsolated` is `false` and `SharedArrayBuffer` does not exist.                                                                                                                                                       |
| Can the host set those headers?         | **Yes.** The hosted app is on **Cloudflare Pages**, which applies `public/_headers` (GitHub Pages could not). The signed-release service worker re-applies the same header rules to what it serves. The daemon does not serve the PWA, so there is no second place.                                                                |
| Does WebGPU help the engines we have?   | **Not the pinned files.** The int8 Parakeet encoder cannot run on ONNX Runtime's WebGPU provider (parakeet.js swaps to a 2.5 GB fp32 encoder to use it); the q8 Whisper graphs are quantized the same way and are expected to hit the same limit (not measured — there is no GPU here); sherpa-onnx and Vosk have no WebGPU build. |

So **WebGPU needs three things at once** — a runtime binary that fits the host, fp32/q4 model files (a
bigger download) and a device with an adapter — and none of the three exists in this build. It is wired
(`WhisperWorkerCore` is WebGPU-first and `speed-plan.ts` knows the path) and inert.

### Measured, on this machine

Box: Linux x64, **32 logical cores, 32 GB**, headless Chrome 154, **no GPU adapter** (`navigator.gpu`
answers none, so WebGPU was **not** measured at all). Clip: one fixed **5.000 s synthetic voice** (eSpeak
NG, no real person; `speed-bench/clip-5s.wav`). Each row is a fresh worker (cold load, which includes
re-hashing the installed bytes), one warm-up decode that is dropped, then the median of three. The page is
served with the app's real `_headers` (CSP, Trusted Types); the threaded rows add COOP `same-origin` + COEP
`require-corp` and nothing else. "Last audio → text" is what is left to wait after the last audio arrives;
RTF is decode time over audio time (below 1 is faster than speaking).

| Engine               | Path                      | Load   | Last audio → text                    | RTF  | After early finish (1.5 s pause) |
| -------------------- | ------------------------- | ------ | ------------------------------------ | ---- | -------------------------------- |
| Parakeet 0.6B        | single thread (**today**) | 11.9 s | **1.76 s**                           | 0.35 | **0.22 s**                       |
| Parakeet 0.6B        | 4 threads (isolated)      | 10.4 s | 0.65 s                               | 0.13 | 0 s                              |
| Parakeet 110M        | single thread (**today**) | 3.3 s  | **0.42 s**                           | 0.08 | 0 s                              |
| Whisper base.en (q8) | single thread (**today**) | 2.7 s  | **3.22 s**                           | 0.64 | **1.79 s**                       |
| Whisper base.en (q8) | 4 threads (isolated)      | 2.4 s  | 1.34 s                               | 0.27 | 0 s                              |
| Vosk small           | single thread (**today**) | 1.8 s  | **0.05 s** (streams while you speak) | —    | —                                |

- **Threads are worth ~2.5–2.8×** for the two ONNX Runtime engines on this CPU. Parakeet 110M (sherpa) and
  Vosk cannot use them.
- **"After early finish"** is the benchmark result for the new `beginFinish()` API (below), measured by calling
  it directly; no shipped code calls it yet (the countdown integration lands with the Live loop, slice 4). The
  decode starts when speech stops, so by the time a 1.5 s countdown ends only the remainder is left to wait
  for. Parakeet 0.6B drops from 1.76 s to
  0.22 s after the pause is confirmed (0.22–0.40 s over three runs), Whisper from 3.22 s to 1.79 s, with no
  change to the model, the headers or the audio. Run-to-run noise on this box is about ±5 %.
- **Not measured, and the numbers must not be assumed for them:** phones (the defaults assume a phone-speed
  CPU is several times slower — `research-numbers.ts` measured Parakeet 110M at 1.7 s there), any real GPU or
  WebGPU at all, Safari, Firefox, Windows, macOS, low-memory devices. The harness below measures them in one
  click.

### Why threads did not simply work: two layers, only one of them header-shaped

1. **Isolation.** Without COOP + COEP the page has no `SharedArrayBuffer`, so ONNX Runtime asks for one
   thread whatever the page asks.
2. **Trusted Types.** With isolation on, a threaded run **still fell back to one thread** under the real
   policy — measured: `Failed to construct 'Worker': This document requires 'TrustedScriptURL' assignment`.
   `worker-src 'self'` is **not** the problem (ONNX Runtime starts each sub-worker from the speech worker's
   own `/assets/parakeet-worker-<hash>.js`, which `'self'` allows), and `blob:` is **not** needed (a run
   with `blob:` added fell back identically). The sub-worker constructor is a script sink, and the page
   requires a `TrustedScriptURL` at every one. `lib/stt/pthread-workers.ts` fixes exactly that, inside the
   speech workers: a `Worker` URL that is one of the app's own speech worker scripts on this origin goes
   through the page's existing `fy-worker` policy; every other URL is handed on unchanged and refused as
   before. No policy name is added and the CSP is unchanged. A single-thread run never builds a worker, so
   this changes nothing until threads are asked for.

### What turning isolation on would break

Isolation is two headers on **every** response: `Cross-Origin-Opener-Policy: same-origin` and
`Cross-Origin-Embedder-Policy: require-corp`. Read from the code, not all exercised in a browser:

| Thing                                                                                        | What happens under `require-corp`                                                                                                                                                                                                                                                      | Matters?                                                                            |
| -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| **`fy-render` `video` and `audio` with `src: https://…`** (`components/fy-render-media.tsx`) | A no-CORS cross-origin media load is blocked unless the host sends `Cross-Origin-Resource-Policy: cross-origin`. Most hosts do not. The `<video>`/`<audio>` tags carry no `crossorigin` attribute.                                                                                     | **Yes** — a documented feature stops working for arbitrary https media.             |
| **`fy-render` maps** (OpenStreetMap tiles, `fy-render-map-engine.ts`)                        | **Fixed.** The tile layer loads in anonymous CORS mode (`crossOrigin: ''`), and OSM answers `Access-Control-Allow-Origin: *`, so `require-corp` admits the tiles with no CORP header. Costs nothing without isolation, and the per-image `referrerPolicy` still sends OSM its Referer. | No — maps keep working.                                                             |
| **The `fy-render` sandbox frames** (`/fy-render-sandbox`, `/fy-render-html`, opaque origin)  | Under COEP every framed document must itself send COEP. `_headers` gives those two paths their own rules (with a `!` line to keep `frame-ancestors`), so each would need COEP added, then `fy-render-pages.e2e` and the Safari harness re-run.                                         | **Yes** — Mermaid, Lottie and interactive `html` blocks. Doable, must be re-proved. |
| **Cross-origin popups and OAuth**                                                            | COOP `same-origin` severs `window.opener` for any cross-origin popup. The app's only `window.open` is `noopener` (`composer.tsx`) and the MCP sign-in is a navigation plus a same-origin `BroadcastChannel`, which COOP does not affect.                                               | Low — but a provider that needs `window.opener` would break.                        |
| **Safari / iPhone**                                                                          | Safari supports `require-corp` isolation but, as far as this was checked, **not** `credentialless`, the milder COEP that would spare the media row (Chrome and Firefox have it). The phone is the device that most needs speed and the one that cannot take the shortcut.              | **Yes** for the design.                                                             |
| **Third-party iframes** (in-app browser)                                                     | A framed site must send COEP/CORP. The page's CSP has no `frame-src`, so `default-src 'self'` already refuses third-party frames; COEP is a second reason, not a new loss.                                                                                                             | No (already refused).                                                               |
| **Service worker**                                                                           | It re-applies `_headers` rules, so a header change reaches what it serves — but a copy cached before the change keeps the old headers until the release is re-verified, so the rollout needs a release cycle.                                                                          | Care, not a blocker.                                                                |
| **WebSocket, WebRTC, `fetch` to a daemon or relay at any https origin**                      | Unaffected: they are CORS or non-resource connections, not no-CORS subresource loads. The relay carriers and the hosted-PWA-to-your-daemon path keep working.                                                                                                                          | No.                                                                                 |
| **Fonts, scripts, styles, images from the app itself**                                       | Same origin: always allowed.                                                                                                                                                                                                                                                           | No.                                                                                 |

**`coi-serviceworker`** (the trick that adds the headers from a service worker on hosts that cannot set
them) is **not** the answer here, for three reasons: this deployment CAN set headers; the app already runs
one signed service worker per scope and a second would collide with it, and with the signed-release check;
and it needs a reload on first visit. On a host that cannot set headers (a self-hosted GitHub Pages copy)
the page stays non-isolated and runs single-thread, which is correct and silent.

### Decision for the owner (not made in this change)

**Shipped: single-thread everywhere, and everything needed to switch.** Turning isolation on gets
Parakeet 0.6B from 1.76 s to 0.65 s and Whisper from 3.22 s to 1.34 s on a fast desktop, but it breaks
https media, needs the sandbox frames re-proved, and the phone cannot use the milder variant. Maps no
longer blank under it: the tile layer loads in anonymous CORS mode (the row above is fixed).
The early-finish API (`beginFinish()`) is built to hide most of the wait without any of that — the benchmark
above measured Parakeet 1.76 s → 0.22 s after the pause — but nothing calls it yet: the countdown integration
lands with the Live loop (slice 4).

The work to enable it, if wanted: add the two headers to `/*` in `public/_headers`; add COEP to the two
sandbox-frame rules; decide what `fy-render` does with a video or audio host that sends no CORP (proxy it,
or show a link); re-run `fy-render-pages.e2e` and the Safari harness; then watch that a new release reaches
installed copies. The map tile layer already loads in anonymous CORS mode (`crossOrigin: ''`), so that row
asks for nothing. Until then the chooser reads
`crossOriginIsolated`, sees `false`, and keeps one thread.

### The automatic choice, and the line in Settings

`lib/stt/speed-plan.ts` is a pure, total function: `chooseSpeedPlan(model, signals, memory, now)`. A path is
a candidate only when **the build ships it**, **the model's files can run on it** and **the device offers
it** (`navigator.gpu` adapter, `crossOriginIsolated`, `hardwareConcurrency`, `deviceMemory`); the fastest
candidate wins. Threads are half the cores, between 2 and 4, and not at all at or below 4 GB. `wasm-single`
is always a candidate, so there is no input for which nothing is chosen.

- **A failure is remembered, never shown as an error.** If threads do not start or a threaded decode fails, the worker
  answers `threads-failed`, the engine starts a **fresh** worker on one thread and repeats the audio still
  waiting (ONNX Runtime initialises once per worker, so it cannot retry in place), and the device records
  the failure. The person sees a slightly slower take. The thread count is **pinned per worker** by its first
  message: a worker keeps the audio of every request while it is threaded, whatever the planner says later,
  and a request that cannot be repeated is rejected with an error rather than left waiting.
- **Remembered per device** in `fy-stt-speed-v1` (`lib/stt/speed-memory.ts`): zod-parsed, versioned, at
  most 24 entries, one per model and path, forgotten after a week so a fixed driver or a new header is tried
  again. It holds a model id, a path and a time — no words.
- **Settings › Voice** shows a read-only block under the engine list, in plain words (no technical names on
  screen): **"Speech speed: standard (one core)"** or **"Speech speed: fast (several cores)"**, one sentence
  of what that means ("Your words appear a moment after you stop talking." — or, for the fast mode, "sooner…
  about 2–3 times faster than standard on a desktop we tested", the only number, from the table above), and one
  sentence of why. When a faster mode was left out the sentence names it and says which it is: "A faster mode
  (several cores) is not available on this site yet: it needs a browser setting the site has not switched
  on." (this page is not isolated) or "…is available on this device but turned off for now, because it did
  not work here last time." (a failure is remembered). The words live in `SPEED_PATH_LABEL`,
  `SPEED_CONSEQUENCE_TEXT` and `SPEED_REASON_TEXT`; a test keeps WebAssembly, WebGPU and thread talk out of
  them. There is nothing to press and no link to the speed test page. There is no manual override: with one
  path available it would be a switch that does nothing.

### Starting to transcribe during the send countdown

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
never stops the microphone and never sends anything. Offered by the whole-take engines (Parakeet 0.6B and
110M, the other sherpa batch models, Whisper); not by Vosk (already ~0.05 s), Browser voice, or Parakeet
with near-live words on. Slice 4 (the Live loop) will call it; nothing ships calling it yet, in dictation or elsewhere.

### Measuring your own device

```sh
# one click, any device — the dev server serves a page that prints a JSON result (timings only, no words):
cd packages/pwa && bunx vite              # then open http://localhost:5173/speed-bench/
FY_DEV_ISOLATED=1 bunx vite               # the same, with COOP/COEP, to measure threads (dev server only)
adb reverse tcp:5173 tcp:5173             # a phone then reaches it as localhost, which is a secure context

# headless, under the app's real policy (downloads the models; manual, never in CI):
bunx vite build && bun harness/stt-speed-bench.ts [--isolated] [--blob-workers] [--engines parakeet,whisper-base-en]
```

The result is parsed against a strict schema before it is shown: it can hold timings, a device class
(browser family, cores, memory, isolation, a WebGPU adapter's vendor/architecture) and a failure **code** —
never a transcript, an address or an error message. `FY_DEV_ISOLATED` is read by the dev server only; the
deployed site's headers are `public/_headers`, which this change does not touch.
