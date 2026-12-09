# Voice: the machine's speech engine and its host

> Part of the voice docs: [index](../voice.md). The machine's own speech models (install, load, memory, the native host process) that voice mode and machine dictation run on. Voice mode itself is [voice-mode.md](voice-mode.md); the audio stream into this engine is [stream.md](stream.md).

## Voice mode: the machine's speech engine

**Built (voice mode units 3 to 7):** the machine can install, load and run the speech models voice mode needs, a
device can stream its microphone to them (below), a chat has a **Voice mode** panel ([below](voice-mode.md#the-voice-mode-panel)) that
speaks replies in the machine's reply voice and can be talked over ([Barge-in](voice-mode.md#barge-in-talking-over-a-reply)), and Settings ›
Voice › **Voice mode** installs, shows the state, removes, and offers **Talk to test**.

- **What runs where.** Owner decision O2: the sherpa-onnx **WebAssembly** runtime first (the same `@sherpaw/asr` the
  app ships), in one **worker thread** of the daemon (`daemon/worker/speech.worker.ts`), never in the daemon's own
  event loop. Parakeet TDT 0.6B v3 (int8, multilingual) decodes. **Silero VAD v5** finds the voice, run by
  onnxruntime-web in the same thread, because sherpa's WebAssembly build has no voice-detector entry point. Where this machine can run it,
  the **native** sherpa-onnx library (fetched at Install, pinned by size and SHA-256; it AND the models are hashed again before every load unless this daemon already proved that very file and its device, inode, size and change times have not moved since, and a file that changed on disk is deleted, not loaded) runs
  instead; see the next bullet and the declared gaps in `docs/design/voice-modes.md` §2.3.1.
- **The native engine runs in a child process of the daemon, one per loaded engine** (`daemon/worker/speech-host.ts`), so a native
  crash (a fault in sherpa-onnx or onnxruntime) ends that engine and not `fyd`: it reports itself stopped in Settings, the turn
  fails cleanly, the next use starts a new child, and three stops in a row fall back to WebAssembly. The child is sealed with an
  environment of `{}`, speaks in bounded frames with a deadline on every call, and is ended on unload, idle and daemon stop;
  `fyd --check` loads the library in a throwaway child as well. The files are verified immediately before each spawn, but a
  program of the same user could still swap one between that check and the load (such a program can already read the vault,
  `docs/secrets.md`). The design and the declared gaps are `docs/design/voice-modes.md` §2.3.1.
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
- **Memory.** The models load on the first call and the thread ends **10 idle minutes** after the last one, which
  returns its memory. A load is refused (`no_memory`) when the machine's available memory is under the files plus
  1.5 GB.
  The WebAssembly worker is a thread **inside the daemon process**: a process-level out-of-memory kill takes the daemon
  down with it (the native engine is a child, so one takes only that child), and the free-memory check reads the machine's free memory (`os.freemem()`), which ignores a cgroup
  `MemoryMax` the daemon may be running under.
- **The port.** Other plugins use `VoiceApi.engine`: `transcribe(samples)` (16 kHz mono, one whole take; returns the
  text and the real-time factor) and `detectSpeech(samples)` (spans in samples). No route takes audio.
