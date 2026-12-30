# Voice: the machine's speech engine and its host

> Part of the voice docs: [index](../voice.md). The machine's own speech models (install, load, the one voice host process) that voice mode and machine dictation run on. Voice mode itself is [voice-mode.md](voice-mode.md); the audio stream into this engine is [stream.md](stream.md).

## Voice mode: the machine's speech engine

**Built (voice mode units 3 to 7):** the machine can install, load and run the speech models voice mode needs, a
device can stream its microphone to them (below), a chat has **Voice mode** controls in its composer ([below](voice-mode.md#voice-works-inline-the-talk-controls-there-is-no-overlay)) that
speaks replies in the machine's reply voice and can be talked over ([Barge-in](voice-mode.md#barge-in-talking-over-a-reply)), and Settings ›
Voice › **Voice mode** installs, shows the state, removes (it asks first, as the reply voice does), and offers **Talk to test**.

- **What runs where.** Owner decision O2: the sherpa-onnx **WebAssembly** runtime first (the same `@sherpaw/asr` the
  app ships), on a worker thread **of the voice host** (`daemon/worker/speech.worker.ts`), never in the daemon. Parakeet TDT 0.6B v3 (int8, multilingual) decodes. **Silero VAD v5** finds the voice, run by
  onnxruntime-web in the same program, because sherpa's WebAssembly build has no voice-detector entry point. Where this machine can run it,
  the **native** sherpa-onnx library (fetched at Install, pinned by size and SHA-256) runs instead.
  Every file is hashed again **before every load**, in the host's bulk lane (below), unless this machine already proved
  that very file at the identity it has now: a file that changed on disk is hashed again, and one that is not its pin is deleted, never loaded.
  The declared gaps are in `docs/design/voice-modes.md` §2.3.1.
- **TinyASR, a light choice** (`machineEngine: tiny` in `voice.yaml`; never the default until the owner says so). Its models (about 35 MB for a
  pack of languages, [`contract/tiny.ts`](../../packages/plugins/voice/contract/tiny.ts)) come from the maker's page, pinned by size and SHA-256. Its
  library is **our own build**, carried in the program: `native/tinyasr/build.sh` builds it from the pinned source, and
  `scripts/ci/tinyasr-again.sh` builds it again in Full Gates and wants the same bytes wherever a change touches it. It is
  written under the state folder and proved by its SHA-256 before every load. It **hears one language at a time**, so the page sends the person's
  language with each call, and a language it has no pack for stays with today's engine. It searches wide, and narrow only where wide wrote nothing
  (one function, `tinyHeard`). It has no stop-word listener and no voice lock of its own: Install fetches the library those two run on, without the big model.
  If it cannot start, the engine there was is offered with its size and **never fetched by itself**. It makes more mistakes than the
  other engines, and with a microphone's hiss it misses many short words; Settings says so beside it.
- **The host starts light.** `fyd --plugin-child` checks the program's name against names the compile wrote into the binary and loads that
  program alone, never the other plugins: about 62 MiB of private memory before any model is loaded, 302 when it still read the plugin
  registry for that one name (measured on Linux x64, 2026-12-29).
- **ONE host process holds every engine** (`daemon/worker/voice-host.ts`, started as `fyd --plugin-child voice-host`): the
  native and WebAssembly speech engines, voice detection, Google's engine and the reply voice each run on a worker thread of it,
  on a **channel** the daemon opens (`host.open`) and closes (`host.close`). The daemon keeps only a thin client
  (`daemon/adapters/voice-host-client.ts`): frames over the pipe, a **deadline on every call** (a decode 120 s, a load 180 s, a
  spoken line 60 s, a Google push 20 s), a **128 MiB cap on a frame**, and nothing else; no audio is handled, no model read and no file hashed on the daemon's thread. A fault inside sherpa-onnx or onnxruntime, or an out-of-memory
  kill of the host, ends **the host and nothing of the daemon**: every engine reports itself stopped in Settings in the same
  plain sentence ("it crashed (SIGSEGV)", "it was ended by the system, probably for lack of memory"), the turn fails cleanly, and the next use
  starts a new host. The 3-crash rule is **per engine**: each engine counts its own channel ending, and three stops in a row
  give the native engine up for WebAssembly. A call that misses its deadline fails that call and ends **its channel only** (the engine starts a new one at its next use);
  **three such misses in a row, across engines, restart the whole host** (an answered call in between starts the count
  again). The host is sealed (environment `{}`), ends when its stdin closes (so it cannot outlive the daemon) and ends by itself with
  no engine open and no bulk work (a use while it is still ending waits for a new host): **at once when its last engine left for want of use, after an Install's own proof or for another pick** (the next call comes right behind it), and with the last download when one was still open then, after 30 s otherwise. At once, because an engine that leaves gives back only a part of its memory: three loads in one host held 2.1, 2.6 and 3.1 GB (Intel, the native engines and the voice lock). **The log says each engine that is let go** (`voice.host.let_go`: which one, why, after how many seconds, how many are still open) **and each host that ends** (`voice.host.ended`); a voice call that is still open keeps hearing and the reply voice loaded, however long nobody speaks. **Two hosts never run at once**: however one ends, the next starts only when it has
  really exited, because it may still hold its models' memory; what is asked meanwhile waits, 10 s at most. **Google's engine is given up when the host stops while it is being installed**: its files are deleted and the Install goes on with the fast native engine on a new host. **Its library is never closed once opened**: it registers a clean-up function for every thread that touches it, so closing it made the end of that thread crash the host (SIGSEGV after every good probe). **Before its thread ends it is asked to free its transcriber** (`release`, 8 s at most; not when a call is stuck in it): a thread that is only ended left about 1.3 GB per load in the host. The next engine is loaded only after that, so two models are never held at once. **The native engine comes first**: Google's is fetched only when `machineEngine` in `voice.yaml` names it, on a machine with no native build of ours, or where its files already are. **An Install that loses the host once is not a machine
  that cannot run the library**: the probe or the proof is tried once more on a new host (after a call that only missed its deadline: a new channel, on the same host unless it was the third miss in a row); a second stop in that Install, or a library that will
  not load, ends on WebAssembly with the reason (`lib/native/install.ts`). **An engine that worked before that Install is not given up for a stopped host**: only its own library refusing, or a damaged file, does that; and an Install deletes only what it fetched itself. `fyd --check` starts it too. The files are hashed immediately before each load, but a
  program of the same user could still swap one between that check and the load (such a program can already read the vault,
  `docs/secrets.md`): the WebAssembly engine closes that gap, because its worker hashes the very bytes it loads.
- **Two lanes inside the host.** The **real-time lane** is the host's main thread (it only relays frames) plus one worker
  thread per engine (voice detection, a decode, a spoken line, and the stream's **Opus codec**: one `opus` channel per stream, 5 s deadline per decode or encode, 15 s to open, run sequentially so a stream's packets are decoded in order), each deadline-bound. The **bulk lane** is a thread of its own
  (`daemon/worker/bulk.worker.ts`) that **hashes** a file 64 KiB at a time and **writes** a download piece by piece (to a
  `.part-*` file, `0600`, renamed onto its name only when its size and SHA-256 are the pin's, **every write tracked until it settles**: a write that fails or comes up short fails the file, so a file with a hole is never renamed or remembered). A host that died mid-download leaves a `<name>.part-<12 hex>` file; the lane **sweeps** the ones older than itself from a folder at its first download there (once per lane, at most 1024 entries looked at). An open download keeps the host from ending as idle while the daemon waits on the network, and while one is open the third late real-time call ends its channel only, not the host. Bulk work never counts as a real-time miss, and a real-time
  call never waits behind it: they share no queue. While an install runs the engine view says "installing".
- **The verified memo** (`state/voice/verified.json`, `0600`, written atomically by the state port) says which files this machine
  already proved are the pinned bytes, so a **restart does not hash 700 MB again**. A row is a file's name under the models folder, its
  identity (**device, inode, size, mtime, ctime**, nanoseconds), the pinned digest and when it was proved. **One row per file, at most 64**, the oldest going first. **A row is about the file that was hashed, never a link**: the lane opens the name without following a link and only a regular file counts, and says the device and inode of the very handle it hashed (or wrote); a row is made only when that is the file the state port saw at the name before and after, so a link (even to a pinned file) is refused and never remembered, and a later rewrite of a link's target has no row to ride on. A row
  is believed only while ALL of that still holds: a file that was written, replaced or touched has another ctime (no program can set it back) and is hashed
  again; a pin that moved is a miss; a row is **never trusted for a different identity**; a proof older than **7 days** is not believed; a file whose
  change time is within the last second is not remembered at all (a later write in the same tick would hide). A memo that cannot be read is an empty one. Declared GAP: the memo is a file of this user, so a program of
  this user that can write the models folder can also write a row for a file it just swapped; only the 7-day age limit bounds how long
  such a row is believed (the forger writes the hostile file's own ctime into the row, so the ctime does not bound it), and such
  a program can already read the vault. The memo is not a signature.
- **The Opus program (V-2).** `daemon/worker/opus.worker.ts` runs the pinned libopus (opusscript 0.1.1, WebAssembly; its `.wasm` is
  embedded with the worker by `with { type: 'file' }` and read with `Bun.file`, because `node:fs` cannot open a compiled binary's own
  files: **M** on bun 1.4.4 an `fs.open` of the embedded path fails with ENOENT under every flag, which is what a first build did) through `contract/opus-core.ts`, the same wrapper the phone's fallback worker uses, so the
  two ends cannot disagree about a packet. Constant bitrate (VBR off), 16 kHz mono, one 40 ms frame at a time. It is started by the first
  call of a stream that has sound to decode or encode, and by nothing else. `fyd --check` probes it by loading the embedded `.wasm` (size and
  SHA-256 checked) and turning one tone frame into a packet and back (`lib/host/opus-selftest.ts`), so a binary without the WebAssembly fails the
  `workers` line on every install instead of at a first voice stream.
- **The speaker program (speaker lock, PR A).** `daemon/worker/speaker.worker.ts` turns 16 kHz speech into a voiceprint: NVIDIA's NeMo
  **TitaNet-small** (192 numbers, L2-normalised, so the cosine of two is their dot product) on the native sherpa-onnx library the speech engine
  installed, so a machine with no native build has no speaker recognition (`available()` says so in one sentence, and voice mode runs without the lock).
  It is a thread of its own beside the speech worker, so a voiceprint is made WHILE Parakeet decodes; one thread of CPU is enough (measured
  on the dev box, sherpa-onnx 2.0.3: 15 ms per second of audio on 1 thread, about 10 ms on 2). It loads at the first use, ends when the
  speech engine does, and lets go of its native handles first (`collectNative`). The daemon's end is `daemon/lib/speaker/embedder.ts`
  (`SpeakerEmbedder` of `contract/speaker.ts`); nothing in voice mode reads it until PR B. An embedding is never written anywhere and an
  error carries no audio. **The model file** (`nemo_en_titanet_small.onnx`, 40,257,283 bytes, SHA-256 `ad4a1802…789e`, a commit-pinned Hugging Face address
  byte-identical to the sherpa-onnx release asset) lives in `state/voice/models/speaker-titanet-small/`, apart from the speech files: the speech engine's own
  "is it installed" is untouched by it, so a machine that installed speech earlier is still ready. It is fetched in the background right after a
  speech Install succeeds, and at the first use on a machine that has the native library and not the file (`available()` says "still downloading"
  until it lands, when a call that waits for it takes it up, and a failed download is not retried for ten minutes, after which the next use says "downloading" again, not the old failure). It is not fetched after a cancelled or failed Install. **The Install's size counts it** (`sizeBytes` of the view, and `speaker.sizeBytes` names its part) whenever the native engine is the plan, and **Remove deletes it** with the speech files (`SpeakerEmbedding.remove`, which also ends its thread and any download of it). A disk error while it loads is "unavailable" (the lock reports it once and voice mode runs without it), never a failed turn. It is re-proved against its pin at every load like every model file.
  **Licence and credit** (the notice is `SPEAKER_NOTICE` in `lib/speaker/catalog.ts`; the speech engine's view carries it as `speaker.notice` and Settings › Voice › Voice mode shows it, whole and with its addresses as links, behind the (i) of the speech row, so it never stands in the middle of an install but stays reachable in the app): TitaNet-small is by NVIDIA,
  covered by the NeMo Toolkit licence (Apache-2.0) per its NGC model page and CC-BY-4.0 per NVIDIA's Hugging Face TitaNet pages; the notice satisfies
  both: creator, both licences with links, the weights' address (https://huggingface.co/csukuangfj/speaker-embedding-models) and the sherpa-onnx ONNX
  export it comes from, and that the export was converted from NeMo to ONNX by that project. `fyd --check` probes the program like the others; a
  loaded-model probe is not added (it would read 40 MB and start an extractor to say what the `voice` line's addon load already says).
- **The keyword spotter (a stop word over a playing reply).** While a reply plays, a small streaming model hears EVERY uplink sample for
  "stop", "wait", "hold on", "pause", "cancel" and "no", independent of the turn machine, so a word the speech detector never opened a turn for
  still cuts the reply. It is the **speech worker program run as a second thread** (`daemon/worker/speech.worker.ts`, loaded with the spotter instead
  of an engine), so its decoding runs beside Parakeet and never on the daemon's event loop; the daemon's end is `daemon/lib/engine/keyword-engine.ts`
  and the stream's is `daemon/lib/stream/keyword-spotter.ts`. It needs the native sherpa-onnx library (the same addon the speaker program uses), so a
  machine on the WebAssembly engine has no spotter. **The model** (the k2-fsa `sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01`: int8 encoder and joiner,
  fp32 decoder, vocabulary and its sample keyword file, 6,038,918 bytes in all, each pinned by size and SHA-256 in `KWS_FILES`) lives in
  `state/voice/models/kws-zipformer-gigaspeech-3.3m/`, apart from the speech files, is fetched from one release of the project's own litert-torch repository on GitHub (`github.com`, answered by `release-assets.githubusercontent.com`, both already declared for the Install, over https only; a step to any other host is refused) in the background right
  after a speech Install, or at the first use on a machine that has the native library and not the files, and is re-proved against its pins at every
  load. **The hit rule**: every hit needs the uplink LOUD (RMS ≥ 0.05, read from the keyword's own units and no later audio) where the keyword began (the reply's own echo, after the page's canceller, is far quieter than a voice), and is dropped when the reply's own audio said the word within the echo window (3454's rule, on the daemon as well as on the page, which still decides every cut). A hit that passes lies inside an open or finishing turn that began over the reply (the keyword inside that turn's own audio): it is that turn's interim words at once, and its final words ONLY when the recogniser wrote no message (nothing, punctuation, a backchannel or a fragment) — a person's words are NEVER replaced. With no turn open it is a bare-stop turn of its own. **Never worse than today**: `voice.yaml` › `keywordSpotter` (default `true`) turns it off, and with it
  off, the model missing, the library absent or the thread failing to load, no port is opened and the stream is byte-for-byte today's. **A model that is missing is said**: Settings › Voice names it beside the speech engine (not here yet, downloading, or why its download did not end: no answer, no room on the disk, or a source that has moved, which only an update cures) with Download or Try again where a press can help (`POST /v1/voice/engine/stop-words`), and the log says once at each start how it stands (`voice.keywords.status`).
  **Licence and credit** (the notice is `KWS_NOTICE` in `lib/engine/catalog.ts`): the weights are Apache-2.0 (source https://github.com/k2-fsa/sherpa-onnx/releases/tag/kws-models; the same files, fetched by Ferretry from https://github.com/kirinnee/litert-torch/releases/tag/sherpa-kws-zipformer-gigaspeech-3.3m-v1), which an AGPL-3.0-only product may redistribute with attribution. They were
  trained on GigaSpeech XL, whose AUDIO is gated to "non-commercial research and educational purposes" (https://huggingface.co/datasets/speechcolab/gigaspeech);
  whether a data term reaches trained weights is unsettled. **The owner ruled the licence fine for Ferretry as it is (2026-12-16); revisit if it is ever sold.**
  **Declared residual**: the spotter's native code runs in the shared voice host beside Opus, so a native abort there ends the host and the Opus channel with it (no isolated worker is built); a feed the host refuses is logged and, after three in a row, ends that stream's spotter.
- **The voice detector (native engine only).** On the native engine Parakeet decodes on the engine's speech thread, so a pause check (Silero, `detectSpeech`) that landed behind an interim decode waited for it (measured: 236 ms median against 44 ms for the same check on a thread of its own, a 3 s decode in flight, load ~25). `daemon/lib/engine/detector-engine.ts` runs Silero alone (the worker's `vad` load, the one Google's engine already uses) on a second speech channel of the host, loaded in the background at the first check and ended with the engine (idle, Remove, stop). **Never worse than before**: a check never waits for that load (while the thread is not loaded, or after its channel ended, the engine's own thread answers it as it did and the load runs beside it), and a thread that will not start or load, a call it refuses (three in a row) or a host that stops three times in a row without answering makes `detectSpeech` run on the engine's own thread as it did, with `voice.detector.*` lines in the log saying why. The cost is a second copy of Silero and its onnxruntime-web instance in the host: measured about 110 MB more RSS per extra Silero-only worker (the 2.2 MB model is the small part; each worker has its own JS heap and WebAssembly runtime), against about 1550 MB for the native engine itself, so roughly +7% while the engine is loaded; no limit moved.
- **Priority, and the slice.** **Linux: the host lowers nothing at its start.** A priority belongs to a THREAD there, so the real-time lane (speaking, hearing,
  voice detection, Opus) keeps the level the host was started with, and only the BULK thread (hashes, downloads) lowers itself:
  **the host decides** (`voice-host.ts` is its own process and may ask for the platform; `bulk.worker.ts` may not), so on Linux alone it posts one
  `bulk.behind` message to the lane before the first request, and the lane lowers only itself, ten behind the level it was started with, at most 19 (a Ferretry started at nice 10 by a unit has its bulk lane at 19, still behind
  speech). Nothing is ever raised again: a normal process cannot. A row reads every thread back from `/proc/<pid>/task/*/stat`
  (`tests/integration/daemon/voice-host-priority.test.ts`). **Why +10 for the whole host was wrong** (measured 2026-12-27, `tests/realworld/voice-breaks`, a
  real stream, real Chrome, the fast engine on 4 processors, 4 busy ferrets): with the ferrets in their slices (docs/ferret-limits.md: fleet slice 50
  against the daemon's 100) the host at +10 and at 0 showed no difference we could measure (3 runs each: first sound 1.1 to 2.6 s and 1.1 to 1.2 s, gaps 0, 2 and 9
  at +10, 0, 2 and 0 at 0; the one run with 9 gaps, 1.4 s in all, did not come back), but where they are NOT (limits off, no user manager, a bare `fy start` whose `systemd-run` fails,
  macOS) a host at +10 against ferret threads at 0 gets about one part in nine of a core beside each busy thread: the reply made 5 seconds of work for
  one second of speech and nothing reached the phone in 240 s (3 runs of 3); with the host level with the ferrets (nice 0) the same computer made 0.82 s of work per second of speech, first sound 2.0 s and gaps of 44 to 89 ms (3 runs of 3). **macOS keeps what it had** (the host lowers itself to +10 at its start): a priority
  belongs to the process there, one lane cannot be lowered alone, and its own cure waits for a real Mac run. **The slice.** On Linux with a user manager the
  host starts in `<product>_fleet-voice.slice`, inside the ferrets' budget: a hard memory edge, no swap, a processor cap that is never below the
  threads hearing uses, and a weight above every ferret's ([ferret-limits.md](../ferret-limits.md#voice)). Terminals makes the slice ready before each
  start and the kernel starts the child in it; a host whose place is refused does not start, and what waited on it is told the sentence.
- **Threads that rest (measured 2026-12-28).** onnxruntime's helper threads wait for work by spinning, and Parakeet has three sessions with helpers of
  their own: while a person spoke, hearing kept most of a 4-processor computer busy between its decodes. sherpa-onnx takes session settings only from a file it is
  named (`provider` = `cpu:<path>`), so the speech and the reply worker write `engine-settings` beside the library at every load
  (`daemon/worker/resting-threads.ts`: `session.intra_op.allow_spinning=0`, the same for `inter_op`) and name it; where it cannot be written the engine runs as it
  comes, and it is never named without being there (sherpa-onnx ends the process over a settings file it cannot open). The same file gives memory back after each
  decode (`EnableCpuMemArena=0`, measured on the same day through the library alone): hearing holds 0.81 instead of 1.06 GB on Intel and AMD, 0.9 instead of 1.24 GB on ARM, and the last
  word is written 0.02 to 0.03 s later; the reply voice holds 0.52 instead of 0.70 GB between lines and needs 0.1 GB more at its peak. And hearing takes **half the processors on
  Intel and AMD** (`nativeThreads`: two of them are mostly one core), one fewer than all on ARM, four at most. Before (three threads that spin) and after,
  through the voice host on GitHub's 4-processor computers (`tests/realworld/threads-rest.realworld.test.ts`, medians of three to nine runs a chip); ten seconds of
  speech at the speed of speech, with the interim words every 1.2 s:

  | Chip             | Hearing: CPU seconds | Last word to words | Speaking: CPU for 1 s of speech | First sound of six words |
  | ---------------- | -------------------- | ------------------ | ------------------------------- | ------------------------ |
  | Intel Xeon 6975P | 37.9 → 6.5           | 0.98 → 0.71 s      | 1.33 → 0.95 s                   | 0.64 → 0.64 s            |
  | Intel Xeon 8573C | 44.2 → 7.6           | 1.53 → 0.86 s      | not measured                    | not measured             |
  | AMD EPYC 7763    | 19.5 → 8.2           | 1.17 → 0.92 s      | 2.13 → 1.66 s                   | 1.14 → 1.09 s            |
  | ARM (4 cores)    | 7.4 → 5.1            | 0.45 → 0.45 s      | 1.88 → 1.72 s                   | 1.01 → 1.03 s            |

  The words heard are the same: 60 made-up sentences kept as sound and written down by both, three times each on six computers, 0 different. (Two sayings of
  one sentence are never the same sound, so words are compared over kept sound only.) Not measured: a Mac, a virtual machine on one, two processors at the speed
  of speech.

- **The newer fields of the engine and reply voice views are asked for.** `runtime.detail`, `failure.detail` (the raw reasons, behind the (i)) and `choice.options[].measured` are in an answer only when the request carries `?detail=1`, on EVERY route that answers with the view (read, install, cancel, remove: `daemon/lib/engine/old-page.ts`). The schemas are strict, so a page opened before an update would refuse an answer with a field it does not know, and Talk would say the machine cannot be reached until a reload. A new page asking of a daemon that does not know the flag just gets no such field (they are optional). `tests/unit/daemon/old-page-answers.test.ts` parses every unflagged answer with the schemas as they were (`tests/support/base-voice-schemas.ts`).
- **Install** (`POST /v1/voice/engine/install`, answers 202; Settings › Voice › Voice mode) downloads seven pinned
  files, **698,905,830 bytes** in all, into `state/voice/models/parakeet-tdt-0.6b-v3/`: Parakeet's three graphs and
  vocabulary and Silero (Hugging Face, by commit), and the two WebAssembly runtimes (jsDelivr, by version). Each file
  is checked against its pinned size and **SHA-256** before it is written, so one that differs by a bit is refused
  (`hash_mismatch`) and nothing of it is kept. A file already on disk at its pinned size is not downloaded again.
  There is no partial-download resume yet: a failure restarts the file it stopped in. Install ends by loading the
  models and decoding a second of silence, so **Ready means it ran**, not only that it is saved; the models are then
  unloaded again, so an install does not leave about 1.8 GB resident. `fy` and the app read
  the state from `GET /v1/voice/engine`; `DELETE /v1/voice/engine` unloads and deletes. Before it downloads anything Install asks the disk under `state/voice/models/`, and refuses with
  `no_disk` (and a sentence that says how much is needed and how much is free) unless the files still MISSING plus
  1 GB are free; a write that fails leaves no temporary file behind. Grants (owner decision O3): the routes belong to
  their own `voice` capability — a read is `voice.use`, install and remove are a person's `voice.configure` — so
  narrowing `fleet` does not govern them.
- **Memory.** The models load on the first call and the engine's worker ends **one minute after a voice call and ten after anything else** (a dictation, a test in Settings), which
  returns its memory. **After a call it is one minute** (`daemon/lib/engine/stay.ts`, one rule for hearing, the reply voice, the speaker lock and the stop words, which hold 1.5 to 2 GB
  together): it begins when the LAST call on any device ends, a call opened inside it keeps all of them, a dictation keeps hearing, and what a call was still loading when
  it ended leaves too. The stop words also leave with hearing (an Install, another pick), unless a stream still listens through them. A call opened later loads again while it opens (about 1.3 s). **Before a load the daemon asks for room** (`daemon/lib/room/room-keeper.ts`, the rule is
  [ferret-limits.md § Voice](../ferret-limits.md#voice)), never by a guess about `os.freemem()`, which ignored a cgroup
  `MemoryMax`. If loading runs out of memory all the same, the system ends the HOST before a ferret and before the daemon
  ([Who is ended first](../ferret-limits.md#who-is-ended-first); the daemon's unit says `OOMPolicy=continue`, else systemd would stop the daemon with it), the
  engines say so in a sentence, and the next use starts a new host. The daemon holds **no model**: a WebAssembly load tells the worker each file's path and pin, and
  the worker reads and hashes it itself; an install streams each download to the bulk lane in 64 KiB chunks (a window of 32 unanswered
  chunks). **A chunk's memory is given back as soon as the host has answered every part of it**, not when the garbage collector comes: the
  collector waits the longer the more a program holds, so a daemon that held 530 MiB grew by 354 MiB during a 600 MiB download and kept that for
  many seconds after its last byte; given back at once it grows by about 40 (`tests/realworld/download-memory/measure.ts`, by hand). A chunk that
  shares its buffer with another one, or that was not answered, is left to the collector. Google's library goes the same way: it is unpacked out of
  its wheel while the wheel arrives, and gets its name only when both the wheel and the library are their pins.
- **Measured (V-1, a loaded 32-core box, `tests/perf/daemon/voice-host-bulk.test.ts`).** While the real host hashes a 700 MB file and writes a 256 MB download, this
  process's loop lag **max is 14–45 ms** and its **longest blocked tick 20–50 ms** (the gate is the max and the longest tick, not p99, because
  one long stall is a single sample that p99 hides), its RSS moves **−2…+41 MB**, and a real-time call on another engine of the same host is
  answered in 14–56 ms. The numbers are a box's, not a promise: what is promised is the gate (max ≤ 50 ms, longest tick ≤ 250 ms, RSS within 50 MB).
- **The port.** Other plugins use `VoiceApi.engine`: `transcribe(samples)` (16 kHz mono, one whole take; returns the
  text and the real-time factor) and `detectSpeech(samples)` (spans in samples). No route takes audio.
