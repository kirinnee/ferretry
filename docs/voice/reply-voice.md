# Voice: the reply voice, Read aloud and Auto-read

> Part of the voice docs: [index](../voice.md). What speaks a ferret's reply: the machine's voices (Kokoro, ElevenLabs), the `<voice>` lines a reply marks as spoken, Read aloud on a message, and Auto-read of a finished turn.

### The reply voice (Kokoro, on the machine)

Voice mode's default reply voice is **Kokoro-82M (fp32, Apache 2.0)** on **native sherpa-onnx 2.0.3**, in its own
own worker thread of **the voice host** (`daemon/worker/voice-host.ts`, [host.md](host.md)). The speech engine keeps listening while
a reply is being made. The reply takes **three threads from 4 processors (two on Intel and AMD) and four from 8**, however large the computer is, for voice may use four processors at most; never the last processor; 2 and 3 processors keep two threads, one processor one
(`replyNativeThreads`; 2026-12-25, measured in "First sound" below: on a 4-processor ARM computer two threads made speech only
just as fast as it is spoken). Speech recognition keeps its separate four-thread cap. A reply is made while nobody is usually
speaking; when someone is, hearing lost nothing measurable on Intel (below).

It is installed **apart from speech to text** (`GET|POST|DELETE /v1/voice/reply-voice`, the same two grants and the same
install/measure/unload rules as the engine's routes), in `state/voice/models/kokoro-82m-int8/`. Install chooses native
first: **394 MB** on linux-x64, including the addon and its two neighbouring libraries. Every file is pinned by size and
SHA-256, the model URL pins a Hugging Face commit, and every file (the native libraries and the models) is hashed again before every load (a file this daemon already proved is not hashed again while its device, inode, size and change times stay the same). The fp32
model is **325,560,556 bytes**, below the existing largest speech-model download; no size limit needs raising
(`daemon/lib/reply/catalog.ts`, `daemon/lib/native/catalog.ts`).

**WebAssembly int8 (164 MB, one thread) is the fallback** on an unsupported platform or where native cannot load; the
status line says which engine is running and why. **A build made by Nix names its C++ library** (`__FY_CXX_RUNTIME__`, compiled in by
`nix/ferretry.nix`): such a program looks in no system folder, so before this every engine there refused with
`libstdc++.so.6: cannot open shared object file` and stayed on WebAssembly. The voice worker opens that one file before the
addon (`daemon/worker/native-addon.ts`); the voice host still inherits nothing, and no `LD_LIBRARY_PATH` is set anywhere. A
source run on Nix's own Bun names no library and still falls back. An existing WebAssembly install offers **Switch to the fast
engine** for hearing and for the reply voice; it does not switch by itself, and changing the thread budget downloads nothing.
Without it voice mode still listens, and the device's own voice reads the reply, with a sentence that says so.

- **Who speaks what.** The browser already knows which lines of a reply are `<voice>` lines (the grammar is Conversation's
  `voice-tag.ts`). It asks the machine to speak each one by sending a **`speak` text frame**: JSON
  `{t:'speak', id, text}` padded with spaces to exactly **1,024 bytes**, so a relay sees one size for every line
  (`encodeSpeakFrame`; a longer line is cut at a space into several frames, `fitSpeakText`). The machine answers in the
  stream it already has: nothing new is opened, nothing is stored, and the text is sealed end to end like the audio.
- **Down: the stream's own constant unit every 200 ms** (V-2: one size per link class, [stream.md](stream.md)): the snapshot slot (now also `reply`:
  `loading` / `ready` / `absent`, and `audio`: which line this slot belongs to, how many of its samples are sound, `last`,
  and `failed` with a fixed code, and the packets' count and lengths), then the audio area: **up to five 40 ms Opus packets** of the 200 ms,
  the machine's voice encoded in the Voice host and decoded on the phone, an empty area when nothing is being said. Every
  unit has the same size whether a reply is spoken or not, so a relay never sees how much of it is speech. It does see that a reply BEGINS:
  its first two seconds go down in one burst of at most eleven units (below; one unit out of turn before 2026-12-27). After that it is one unit a tick again. The reply costs no extra bytes:
  the audio area is part of the class's unit (the 115 MB an hour the PCM unit added is gone). Back-pressure: at most 2 s of a
  reply is queued on the socket; synthesis waits beyond it, and a line that has started is never dropped.
- **Finished sound goes ahead of its time** (2026-12-27). The machine makes speech several times faster than it plays, and used to
  hold it back: a connection that stopped for one second made a hole of one second. Now sound goes down as soon as it is made, until
  the phone holds **2 s it has not played** (`SEND_AHEAD_MS`; playing time, whatever the speed of the voice). The first sound comes no later. While the socket still
  holds more than a unit nothing goes ahead, and link class `a` goes ahead by one unit a tick. **What was heard is counted by playing, not
  by arriving:** the machine reckons when each unit plays (the echo check, "said over the reply"), and the page reads its own player (the
  caption shown, the word marked, the cut). **A stop needs no answer from the machine:** the page silences its player in that call, a
  connection that is silent just then included, and never plays what still arrives. **When the stream drops,** what lay ready and was not heard is asked for again from
  the word after the last one heard: nothing twice, nothing left out. A line that failed never overtakes the sound before it.
- **One line of counts at the end of a call** (`voice.stream.counts` in the daemon's log): how many holes inside a line and pauses between
  lines, the longest hole, the first sound, the engine, seconds of work for a second of speech, the fastest pace asked (1 is normal), the way the call arrived (direct,
  WebRTC, tunnel, relay) and the processors. Numbers and fixed words only: no word of the talk, no name, no id of a person or a chat (a row speaks a known sentence and
  looks for any of it in the line). **A hole is what the person HEARS, so the page counts it** (`play-counts.ts`), by the time of playing on its own audio clock, as it
  schedules each piece: the machine sends sound up to two seconds ahead and so cannot see a hole. The page sends its totals in a fixed-size `played` text frame (numbers
  only, `contract/stream-lines.ts`) when a reply is cut, when the stream is closed on purpose and when it is switched to another link; a later frame replaces an earlier one.
  **What it cannot see it says: `not known`, never 0.** That is a call the page never reported on (an older page, a phone that slept or lost the link before it could say, a
  page closed in the call, a connection that broke for good) and a call in which the page's output was not running when some sound was scheduled (a sleeping phone). Sound that goes down after the last report makes the holes not known again until a later report fills them, so an old report never passes as the end. A pause between two lines begins at the later of the last sound's end and the moment the page sent the next line, so the person's own talk and the wait for text not yet written are no pause (and a line heard only after the voice's own making time IS a pause: it is a wait the person hears, also counted in the first sound). Never tried with a real phone and a real relay.
- **How a line is made.** `splitForSpeech` cuts it into sentences, and a sentence of more than 12 words into clauses at its
  commas. **The first piece of a line is cut short** (2026-12-25, owner: "the voice is VERY laggy"): a first piece of more than
  7 words ends at a comma, or just before a conjunction or a phrase ("in", "with", "and", "because"…), between 4 and 7 words and
  nearest to five; with no such place it is cut at 7, never after "the", "a", "to", "of" and the like, and never leaving fewer
  than 3 words behind. The pieces after it are cut as described next. **The first unit with sound goes down at once** when
  nothing is queued and the phone is silent or has less than one tick left (`soundReady`, not at the next 200 ms tick), and the first second of the first piece
  is encoded alone, the rest while it plays. A clause longer than 12 words is bounded at a space, preferring a conjunction such as "because" or "while" and
  keeping at least three words in its tail. A first sentence without commas therefore cannot hold up every word behind it.
  The first finished piece reaches the downlink while the next
  piece is still synthesizing; a slow later sentence never holds the first one back. Each piece is turned into sound (24 kHz, resampled to 16 kHz by
  a windowed-sinc filter, `resample.ts`) and queued; the pieces of one line are packed into consecutive slots so no slot but
  the line's last is part empty. A unit carries one line's sound, **except** that a line's last unit, when it ends part way through, carries the START of the
  next line in the rest of its 200 ms (`audio.next`: its own `{id, samples, last}`, packets after the first part's), because, with nothing sent ahead, the downlink sends one unit per tick and
  a unit left part empty put up to 160 ms of silence between two lines of one reply (measured with the real player: under 150 ms now). A failure rides alone. At most 64 lines wait (`SPEAK_QUEUE_MAX`; one 60 s reading is 24 lines,
  and live lines can wait beside it); a 65th is refused for that line (`queue_full`), and no more than 30 s of sound waits to be sent before the next line is made.
  A line queued behind N seconds of speech is heard about N seconds later; that is the wait, not the synthesis (native Kokoro makes
  speech at a real-time factor of 0.19 to 0.27, first piece about 0.4 s).
- **A voice that loads too slowly is not lost for the call** (2026-12-25). The stream gives the lines waiting back as failed (their words stay in the chat)
  after 20 s (`reply_voice_slow`) but does not abandon the load: if it ends well after that the stream is ready after all (`voice.reply.warm`
  outcome `late`). A line that comes while the stream is absent because a load was too slow or failed starts a new load, one at a time, and
  waits as it does while loading; a line that comes while the late load still runs waits for it with its own 20 s. Only a voice that is
  `not_installed` brings no load. A call opened while the fast voice downloads (`installing`) loads the voice that is on the disk: the load
  takes the fast set only when every one of its files is whole.
- **One voice, always, also on a computer too slow to speak.**
  A call is read by ONE voice from its first word to its last. Whose is decided **once, before the first sound**, in one place (`app/lib/voice-mode/session-voice.ts`), by what the
  machine says on the stream: `reply`, and `replyWhy` beside a state that is not `ready`. It is kept across every stream the call opens, and nothing moves it afterwards.
  - `ready`: the machine reads. So does a voice that is being `installing`: every line is tried again, and it speaks as soon as it is there.
  - `absent`: this device reads the whole call. `replyWhy` says why: `not_installed`, `too_slow` (measured, below) `not_started` (a load that failed) or `no_memory` (no room for it).
  - `loading`: nothing is decided and the first line, or a whole reply, WAITS on the page: `LOAD_LIMIT_MS` (10 s) from that line on at most, then this device reads the call ("took too long to start", never "did not start"; nothing is remembered, and the next call asks again). `loading` with
    `too_slow` is a machine that is being measured again: no line waits for that, the device has the call as soon as there is one to say.
  - A device that cannot play the machine's sound at all (no output, no decoder) reads the call; one that stops playing it **after** some was heard says nothing more, and the page says so.
  - The person's own choice of this device (Settings) stands above all of it.

  **Only a voice that stays on this device** (`localService`) is taken by itself, whatever voice was picked for Read aloud (`chooseLocalVoice`), for a line and for a whole reply, also on a device with no player; a browser that loads its voices late is given a second. With none, nothing is
  spoken and the replies stay text. The page says once, above the composer, why and who reads (`device-voice-note.tsx`), with **Use <machine>'s voice anyway** where the machine is only too slow: pressed before this device has said a
  word the same call opens a new stream (`reply: 'machine_anyway'`) and the machine reads; pressed later it counts from the next call. The choice is this device's, per machine by its id (`anywayOn`), until it is taken back in
  Settings or the machine was measured fast enough. The line goes by itself 15 s after this device's first word (Settings keeps the reason and the choice); with no voice at all it stays. A call this device has asks the next stream for no voice, and what the machine may still say by itself (the lock's question) is not played (`plays`).

  **A tap for iOS.** Speech may begin there only from a tap, and a call may learn only later that this device reads it. A reading that has not begun 3 s after it was handed over (or was refused with `not-allowed`) is kept, and the page
  offers **Hear the reply**: the press says the same words (`silent-voice.ts`). Until the browser says that it began, nothing sounds (`waits`): the microphone goes to the ferret as when nobody speaks, and the echo check begins only with the sound. Not tried on a real iPhone.

  **A machine's voice that breaks in the middle** (the stream says `absent`, a line fails `reply_voice_absent` / `reply_voice_slow`, or `reply_voice_no_room` when it does not fit in memory any more) speaks nothing: the words stay in the chat, one plain
  sentence says the machine's voice stopped (once), and the next message tries the machine's voice again; the first line it sounds ends the sentence. The end-of-turn reading of a reply the broken voice could not make ends
  `failed`, not `unavailable`, so Read aloud's own fallback never hands it to the browser's voice (`deviceMayRead` of `createMachineSpeaker`).

- **Too slow to speak** (`daemon/lib/reply/pace.ts`) is measured, never guessed from the processors: seconds of work for one second of speech **at normal speed** (a person who listens faster is served by `keep-up.ts`, which slows the voice down first).
  | What is measured | Slow from | Measured again |
  | --- | --- | --- |
  | A call: all its work over all its speech, 20 s of speech or more (shorter calls add up to one), without the first piece after a load | 1.0 in one call, or 0.85 in two in a row | at the first call opened an hour later |
  | A line nobody hears: Install's proof (the better of two; 0.85 to 1.0 counts as one call), or the measure at the opening of a call | 1.0 for Install, more than 0.7 for the measure again | after a day |

  Fast again is **0.7 or less**, by such a line or by a call in the machine's voice taken anyway, so it does not go to and fro from call to call. It is remembered in `state/voice/reply-pace.json` (an engine's name and a few numbers) for one engine with one
  model and one number of threads; another one begins unmeasured, and **not measured is not slow**. A machine known to be slow loads no voice for a call. ElevenLabs is not measured: it is not made here. The view of `GET /v1/voice/reply-voice` says
  `tooSlow` to a page that asks (`?pace=1`), for the line in Settings.
  Every way `speechSynthesis` can speak during a call, and its gate: (1) `createDeviceLiveLines` (live lines): only when `wholeVoice()` is `device` (`voiceFor` in `VoiceModeSession`); (2) the end-of-turn reading through the page's
  `ReadAloudController`: the machine speaker is attached for the whole call, and with it the controller hands the browser's speaker nothing unless `deviceMayRead()`; with no machine speaker (no player) or a call decided for the phone, the browser's; (3) the speaker lock's question
  (`speaker-lock.tsx`, once per id) goes through the same live lines, so through the same gate (`voiceFor`): a broken machine voice gets it and says nothing; (4) Hear it and Read aloud outside voice mode: not part of a call. A player that cannot decode is `decoderFailed` at the first look, so the phone has the whole call.
  **Late sound never switches voice** (the status sentence adds "Catching up…" after 1.5 s without a first sound). A reading is handed to the machine
  16 lines at a time (`READING_WINDOW`), so it never fills the queue by itself; a line refused `queue_full` goes back with the later lines of its reading and
  is offered again a second later, in order, on the same voice; a line that fails `reply_voice_failed` is skipped alone and the rest plays. Neither is read by the phone.
  **A reconnect loses nothing**: the session keeps one reading voice across its streams, so a reading or a live line said while no stream is open (or handed to a
  retry that closed before it opened) is said by the next stream, and the line the ears were in goes on from the word after the last one heard. The browser's `createReplySpeaker` (outside voice mode) still reads a failed line with the device's
  voice **only if no sound of it had begun**. `absent` is also what a stream is told when the voice is not installed or did not start.

- **Playing it.** `createReplyPlayer` schedules each 200 ms piece to start where the last one ends (a gapless queue on one
  WebAudio context created inside the tap that starts voice mode, because iOS lets sound start only from a gesture), and a
  piece that arrives late leaves the gap the machine itself left. The speaker is one voice: **`af_heart`** (speaker 3); a
  second reply voice, ElevenLabs, is [below](#elevenlabs-as-the-reply-voice-unit-10).
- **Hear it.** Settings › Voice › Voice mode › Reply voice has **Hear it**: it opens a real stream with `reply: 'machine'`
  and a **silent** microphone (the room's sound never leaves the page), sends one sentence, plays what comes back, and says
  how long the first sound took. It is the whole path, so what a person hears and what it costs are the same test.
  **It always ends.** Every step has a time limit, a plain sentence and **Try again** (`HEAR_IT_LIMITS`): the machine says
  whether it has a voice within 15 s, the first sound comes within 8 s of the line, the sentence is whole within 15 s of its
  first sound, and it is heard to its end within the sound's length plus 3 s; 30 s stops the whole test. A close with no
  sentence says which (`end-sentence.ts`), and a silent-microphone codec that cannot start says so. Measured (n=6): the
  voice is ready in 1.7 to 3.0 s cold, first sound 0.4 to 0.6 s after the line, the whole test 2.6 to 5.4 s. Voice mode's
  machine voice has no such limit: a late first sound waits and says "Catching up…" (see above).
- **The daemon says what happened.** `ReplyOut.begin` gives the voice **20 s** to load (`WARM_DEADLINE_MS`; cold loads measure
  1.7 to 3 s). A miss sets the reply `absent`, hands the waiting lines back as `reply_voice_slow`, and lets the load go on.
  Every outcome is logged, counts and codes only, never words: `voice.reply.warm {stream, ms, outcome: ready|absent|timeout,
code}`, `voice.stream.line_refused {stream, line, code}`, `voice.stream.hush {stream, cut, dropped}`, `voice.stream.speak_failed {stream, line, piece, code}` and `voice.stream.end {stream, purpose, code, ms, unitsIn,
linesSpoken}`.
- **Kokoro never skips a word.** Its English front end is sherpa-onnx's lexicon: sherpa-onnx 2.x dropped espeak-ng (there is
  no `dataDir` to give it), its native addon ignores sounds passed at generate time, and it splits words at spaces only, so a
  word the lexicon lacks ("opened", "Kubernetes", `(x)`, `it’s`) was skipped, and a line of one such word crashed the voice
  host (`SIGSEGV`). Now the worker writes a second lexicon at every load, `lexicon-extra`, of one made-up word per Kokoro
  sound, and rewrites each line before sherpa sees it: a missing word becomes its sounds as those words joined by hyphens
  (sherpa joins hyphenated parts with no pause). The sounds come from its stem plus the ending ("opened"), then words it is
  made of ("github", "kubectl"), then a letter-to-sound rule set (`letter-sounds.ts`); acronyms ("API") and words with no
  vowel ("npm") are spelled; digits inside a word are said one by one. Measured on 35 tool names the lexicon lacks, Kokoro
  then Parakeet: skipped before 35 of 35; now heard as the exact word 15, close 31, something 35 (spelled letters instead:
  31 exact as letters, slower and unnatural, so they are the fallback when the second file cannot be written). The rules
  match the lexicon's own sounds exactly for 22% of 9,616 plain words, 21% of sounds wrong. Only a word with no letter or
  digit Kokoro can say (日本, an emoji) is left out, logged as `voice.reply.unspoken {words, reason}` (a count, never the
  words), and a line of nothing else is never handed to sherpa. The lexicon is held while the voice is loaded (28 MB,
  100 ms). Numbers are written out first (`spokenNumbers`: "1,204" is "one thousand two hundred four") because the lexicon
  has no digits. Voices other than `af_heart` and speed are not here. The
  browser tells the machine to stop with a **`hush`** frame ([Barge-in](voice-mode.md#barge-in-talking-over-a-reply)); a line already being made is made to its end and thrown away.

**Measured 2026-11-26, Xeon Platinum 8488C, 32 available CPUs, Bun 1.4.4, `nice -n 10`:** a scratch daemon on port 7486,
outside the fleet slice, with a synthetic home and the test guard disabling limits. Native runs use the release compilation
and its existing child host, with no loader environment added. The speech engine stays on WebAssembly in all three runs
to hold that part constant. Each row is the median of three runs after one excluded first synthesis. First audio is a
sound-bearing WebSocket unit after sending the line to a ready stream, including its 200 ms cadence; model loading (about
1.6 s) happens before Ready and is excluded. RTF is total synthesis time, including resampling, divided by audio length.

| Line     | Source fallback: WASM int8, 1 thread | Release before: native fp32, 4 threads | Native fp32, 8 threads + bounded clauses |
| -------- | ------------------------------------ | -------------------------------------- | ---------------------------------------- |
| 6 words  | 4.803 s / RTF 2.883                  | 0.600 s / RTF 0.305                    | **0.400 s / RTF 0.218**                  |
| 14 words | 11.008 s / RTF 2.565                 | 1.201 s / RTF 0.252                    | **0.600 s / RTF 0.183**                  |
| 30 words | 5.604 s / RTF 2.712                  | 0.600 s / RTF 0.259                    | **0.407 s / RTF 0.186**                  |

The long line starts at its first clause; the whole line is not made before sound begins. The 14-word line now starts
before "because", while the remaining clause is being made. **The first-audio target is met for the measured 6–14 word
first sentences.** This is a measured host result, not a deadline guaranteed on an overloaded machine.

Resident memory, loaded / peak, for the **whole daemon tree including the speech engine**: source fallback 2,098 / 2,434 MB;
native before 2,678 / 2,891 MB; native after 2,704 / 2,832 MB. One-minute load average at start → end: 6.70 → 11.87,
9.63 → 12.89, and 7.99 → 6.50 respectively. These include the unchanged speech engine and should not be read as Kokoro-only
memory. Neither macOS nor ARM was benchmarked here.

Proof: `packages/plugins/voice/tests/realworld/reply-voice.realworld.test.ts` (`FY_REPLY_VOICE_REAL=1`, and
`FY_REPLY_VOICE_DIR` to keep the files between runs) refuses a file with a wrong pinned hash, then installs the real files,
loads Kokoro in its worker, speaks a line (audible level, a length a person would take to say it) and asks for the same line
over a real `VoiceStream`, measuring the first sound.

### First sound: from the line's text to the first unit with sound (2026-12-25)

What a person waits for after the machine has the text of a `<voice>` line (the model's own time and the phone's reader are not in it). Measured on a real `VoiceStream` with the native speech engine and reply voice in the voice host, the sound codec in the host too, a headless phone sending quiet units, the engines warm. Rig: `tests/realworld/voice-first-sound/` (manual, never in CI; `run.sh <cores> <label> <tag>`, `summarize.ts`). **Median ms, n = 20 on Intel and 10 on ARM**; Intel is the test servers (Xeon Platinum 8488C, `taskset` to 8, 4 and 2 CPUs, two hyper-threads per core), **ARM is one GitHub `ubuntu-24.04-arm` computer with 4 vCPUs** (`taskset` 0-3). **ARM with more than 4 cores is not measured.** A server is shared, so the numbers move 10 to 20 % between runs.

| First sound, median ms                       | before (2 threads, first piece up to 12 words) | after (3 or 4 threads, first piece of 5 to 6 words, sent at once) |
| -------------------------------------------- | ---------------------------------------------- | ----------------------------------------------------------------- |
| Intel 8 CPU, 6-word line                     | 875                                            | 486                                                               |
| Intel 8 CPU, 12-word first sentence          | 1473                                           | 494                                                               |
| Intel 4 CPU, 6-word line                     | 912                                            | 626                                                               |
| Intel 4 CPU, 12-word first sentence          | 1715                                           | 646                                                               |
| Intel 2 CPU (one thread both times), 6 words | 1466                                           | 1233                                                              |
| Intel 2 CPU, 12-word first sentence          | 2470                                           | 1261                                                              |
| ARM 4 vCPU, 6-word line                      | 1673                                           | 1125                                                              |
| ARM 4 vCPU, 12-word first sentence           | 2993                                           | 1132                                                              |

By part (Intel 4 CPU, 12-word first sentence, before → after): the call to the reply voice 1392 → 530 ms (the first piece is 5 words, not 12); encoding the first piece 167 → 116 ms; waiting for the next 200 ms tick 126 → 0 ms; the line reaching the call 0 ms both times. ARM 4 vCPU: call 2752 → 1045 ms, encode 125 → 82, tick 99 → 0. **The aim of under 1 s is met on Intel at 4 and 8 CPUs; ARM with 4 vCPUs is at 1.0 to 1.1 s (1.0 with 4 threads).**

**What the first piece costs** (host call for ONE piece, median ms, two threads, before): Intel 4 CPU 542, 664, 1021, 1222 ms for 4, 6, 9 and 12 words (about 0.1 s a word), ARM 1143, 1459, 2264, 2740 ms (about 0.2 s a word).

**Threads of the reply voice** (host call for a 6-word first piece, median ms, the voice made as fast as it is spoken at 1.0): Intel 4 CPU 1 / 2 / 3 / 4 threads 1174 / 664 / 508 / 452; Intel 8 CPU 1177 / 701 / 522 / 423; **ARM 4 vCPU 2819 / 1459 / 1024 / 889**, so on ARM with two threads a sentence takes 0.91 of its own length to make (a real-time factor of 0.91; 1.76 with one thread, 0.64 with three, 0.56 with four). Hence `replyNativeThreads`: 3 threads from 4 processors, 4 from 8. **Since 2026-12-28 two on Intel and AMD from 4 to 7 processors**: on GitHub's 4-processor computers, where two processors are one core, two threads made six words in 0.39 to 0.77 s on three chips and three in 0.45 to 0.90. The Intel numbers above are from a server whose four processors were four cores: there the third thread was worth 0.15 s, and the daemon cannot tell the two apart (hearing goes by the same rule). What it buys everywhere is a processor left free.

**What hearing loses while both run** (a 5 s sentence heard while a long reply is being made, last word to message): Intel 8 CPU 1481 alone, 1480 with 4 reply threads (nothing); Intel 4 CPU 1959 alone, 1802 with 3 threads, 2040 with 4 (inside the noise, n = 8). **ARM 4 vCPU 1161 alone, 1400 over the old two threads (+21 %), 1559 over three (+34 %; +11 % against today)**: the words are ready as soon as before (289 against 276 ms), the end of speech is noticed 0.4 s later because hearing's three threads and the reply's three share four cores. It happens only while somebody talks over a reply. Owner decision for lori: three threads from 4 cores.

**The gap between piece 1 and piece 2** (sum of the downlink units of a line that are not full sound, ms; 0 = none): Intel 8 and 4 CPU 0 at every cell; Intel 2 CPU (one thread) 0 for one piece, a median of 160 and p90 of 280 ms for a line of three sentences; ARM 4 vCPU 0 with three threads.

**A busy computer** (every core but one runs a plain counting loop): the voice is made at a real-time factor over 5 whatever the thread count, so **a fully busy 4-core computer stays far too slow (about 9 s for the first piece on ARM, 3.5 to 13 s on Intel) with any thread count**. Against today the shorter first piece helps a long first sentence (Intel 8 CPU 11.9 s → 5.0 s, ARM 4 vCPU 19.2 s → 9.2 s for 12 words) and does not help a line of 6 words (ARM 9.1 → 9.2 s, Intel 8 CPU 6.3 → 6.3 s); with three threads on a busy 4-CPU Intel server the 6-word line took 5.5 s against 3.5 s with two (one run of 10, a shared server: read it as "no better"). A busy computer also leaves gaps (ARM, 12-word first sentence, three sentences: 200 ms before and after).

Not measured: the int8 model on ARM (on Intel it is 1.7 to 3.3 times slower natively; ARM may differ: a measurement needs the int8 model installed beside the fp32 one and the same rig with a different model file), a 13-processor ARM computer, Safari, a real phone and its network.

### ElevenLabs as the reply voice (unit 10)

**Built:** an optional second reply voice. Kokoro stays the default; ElevenLabs is **off until the owner chooses it**, adds
`ELEVENLABS_API_KEY` and picks a voice. Settings › Voice › Voice mode › **Reply voice source** holds the choice (On this
machine | ElevenLabs), the key row (the Speed-ups one: write-only, Test is a free read of `/v1/models`), **Load my voices**,
the voice picker, the day's use, and its own **Hear it**.

- **The key stays in the Vault's outbound holder, and the holder answers only JSON** (owner decision O4: no widening for raw
  audio; [secrets.md](../secrets.md)). So a line is ONE `POST https://api.elevenlabs.io/v1/text-to-speech/<voice>/with-timestamps
?output_format=pcm_16000` through `authorizeFetch` with the `xi-api-key` placement. The answer is JSON whose `audio_base64`
  is 16 kHz PCM16: **already the stream's own sample rate, so there is no decoder and no resampling** (the same endpoint Create's
  `generate_speech` uses, which asks for MP3). A reply that is not JSON (raw audio, or one that echoes the key) is the holder's
  `unreadable`: **no sound, the device's voice reads the line**, and the failure is logged as a code, never the text.
  **The daemon keeps the call** (the Vault's holder is its own) and does one bounded job with the answer: it base64-decodes at most
  **30 s of audio** (`MAX_LINE_BASE64_CHARS`; longer is refused before it is decoded, `malformed`). The audio stays raw 16 kHz PCM16; nothing is
  resampled or encoded on the daemon's thread, and the voice host's real-time lane is where Opus encoding happens once the stream carries Opus (V-2).
- **Where the choice lives.** `voice.yaml` › `replyVoice` (`provider: kokoro | elevenlabs`, `elevenlabs: { voiceId, voiceName,
model, dailyChars }`). It is read **at each line**, so a change is heard from the next one with no stream reopened. **No key
  lives in the file**: a key-shaped field is refused by the schema, and a voice id must be 8–40 letters or digits before it is
  put in a URL path.
- **What loosens is held for the owner** (docs/config-files.md rule 2): moving the lines to ElevenLabs (they leave this machine
  and are billed per character), a different model, and a higher `dailyChars`. The page says what waits (the kernel's `waitingChangeWords`, the
  same words every form says) and keeps speaking in Kokoro (and keeps Kokoro's Hear it) until then. A form reads the file's `pending` state when it opens (so it says so after a reload, with the generic held words, because the file read carries no sentence), on a `kernel.config-changed` frame, and after a save; it judges the save by the PUT alone (a failing read afterwards says so on its own line), says "Your change waits with it" when something else already waited, and leaves the phone's own voice in ONE place, and only on an answer made fresh for THAT press: the save the press made came back `applied`, or a read of voice.yaml made after the press worked, is in effect (not waiting, not invalid) and already says the voice pressed. What the page believes may be out of date (a frame lost, a read that failed) and is never the ground; anything else stays on the phone voice. **The last press wins:** every press of the row (a choice, "Not now", the question opening again, "Use ElevenLabs", also a press on the choice that is already selected) takes a new number, and a press that reads slowly stops at its next turn once a newer one exists (or the row is left): it saves nothing, leaves nothing and says nothing. There is no lock: "Phone's own voice" works at once, and "Checking…" shows while a press reads. **Second rule: the only way to a write that names ElevenLabs is the yes button of the cost question** (the code reaches a save of ElevenLabs only from that button, whatever the page believed): picking the ElevenLabs choice never saves, it opens the question whenever the file is not known or says anything but ElevenLabs in effect. A press is a press on a choice, not a click on the empty edge of the group. A file that is invalid or does not parse, or a first read that failed, is not known: no machine source is shown chosen and the form says so (with "Try again"). Under the free voice, going back to the shipped default limit or model is a stop and is never held. A waiting Voice change is decided in its Request (the page's one line, **Decide**, opens it), in Settings › Files or with `fy config confirm`. The held sentence of the ElevenLabs move (286 characters) arrives whole in the Files panel and `fy config status` (the kernel's line cap is 320).
- **The cost is said before the first paid use, in one sentence with one owner.** `ELEVENLABS_COST_SENTENCE` (voice contract,
  `reply-elevenlabs.ts`) is the held change `voiceLoosens` names for a move to ElevenLabs (what changes, then the cost), so the
  Settings confirmation, the Files panel, `fy config confirm` and a ferret's `config.write` answer show the same words. Settings asks
  for one clear yes with the sentence on screen BEFORE it saves (going back to the free voice asks nothing). The speed-up list says
  the same cost in its own words. A copied setup cannot carry voice.yaml today; whoever wires that merge must show these words
  there first.
- **What leaves the machine:** the text of each `<voice>` line, to ElevenLabs. Never audio, never the chat. Nothing is sent
  unless the provider is `elevenlabs`, a key is in the store and a voice is chosen; otherwise the stream says `absent` and the
  device reads.
- **Spend: a daily character cap.** Characters are **counted before the call** and kept in `state/voice/reply-spend.json`
  (a day and a count, never a word; the machine's own calendar day). Default **20,000 characters** a day; **about 20 minutes of
  speech, roughly $0.7 on the fast model (a guess from ElevenLabs' $0.036/min list price, 2026-11-23)**. Past it a line is refused
  without a call and the device reads it. Characters are given back only when the call **definitely billed nothing** (no key,
  401, 403, 429, any 4xx); a timeout, a dropped connection, a 5xx or an unreadable answer stays counted, as Create's ledger does.
  Lines are made one at a time, so two cannot both pass the same cap. This is a separate counter from Create's $5/day.
- **Routes** (`/v1/voice/reply-voice/elevenlabs`): `GET` (voice.use) answers the chosen voice, the model, whether a key
  **name** exists, and today's count: free, the key is not opened. `GET …/voices` (a **person's** `secrets.use`, audited as
  `secrets.used`, so no ferret or warden can spend the key unattended) reads the account's first 100 voices through the holder and
  keeps only id, name and kind; a row whose id is not a plain id is dropped.
- **Declared gaps.** **No real call has been made** (no key yet): the endpoint, the `pcm_16000` format on `/with-timestamps`
  and the `/v2/voices` shape are read from ElevenLabs' documentation and proved only against a fake server; the owner's first
  real line ("one line spoken, about $0.01") is the proof still owed, and a miss would change only the request or the reply
  parser. The first sound's latency is **not measured** (one round trip per piece, plus ElevenLabs' own time). Only the first
  100 voices are listed. A voice's preview and settings (stability, speed) are not offered. The per-line key use is not written
  to the audit log (a line a minute would drown it): counts and milliseconds only go to the daemon log. The model and the daily
  limit are edited in `voice.yaml`, not on the page.

### The phone's own voice (B5-12)

**Built.** Settings › Voice › Voice mode › **Reply voice source** has a third choice between "On this machine" and
"ElevenLabs": **Phone's own voice** (owner, 2026-12-12: "for voice mode, why not allow the default voice too?"). It is the
voice already on the device (`speechSynthesis`, the same speaker Read aloud uses), so there is **nothing to download** and the
text never leaves the device.

- It is **this device's** choice, kept in this browser's live-voice settings (`replyOnPhone`, off by default), not in the machine's
  `voice.yaml`: a phone can read in its own voice while a laptop on the same machine uses the machine's. Choosing the machine's
  or ElevenLabs turns it off and writes `replyVoice.provider` only when it changes.
- While it is on, voice mode never asks the machine to speak: its reply state is read as absent, exactly as for a device that
  cannot play the machine's sound, so Auto-read, live lines and the end-of-turn reading all go to the device's voice, and no
  "cannot play" note is shown (nothing failed). Turning it on mid-chat moves the next line, with no new stream.
- **Each `<voice>` line is said as it lands (V1).** `app/lib/voice-mode/device-live-lines.ts` hands every closed line to
  `speechSynthesis` at once, one at a time behind the line being said, with the machine voice's queue rule (the first line, a line
  being said and the newest are never dropped; a waiting line known to be progress is dropped when a newer one arrives). The
  end-of-turn reading says only what was not played; a line that failed or was cancelled by another reading is read then. The
  microphone is local only (zero samples upstream, the page still listens) while a line is said, and **Mute reply voice** stops it and
  refuses the next. Talking over it (V3) is described in [voice-mode.md](voice-mode.md). Where it was cut is told to the ferret (V4).
- **Hear it** speaks one sentence in that voice inside the tap (a browser allows speech only from one). A device with no voice
  says so instead of staying silent. Which device voice is used is the Read aloud voice picker's.
- Without the choice, the device's voice still has a **whole call** when the machine has no reply voice, is too slow to speak, does not
  start, or cannot be heard here: decided before the first word ([one voice, always](#the-reply-voice-kokoro-on-the-machine)), never in the middle.

## Read aloud: hearing a reply

The button is **opt-in** (r11 S12): it is hidden until this device turns on **Settings › Voice › Show Read aloud on each reply** (off by default; stored with the other device voice settings, independent of Auto-read). With it on, every assistant message has a **Read aloud** button (icon and words, never an emoji alone). Press it and the device's own voice reads
the reply; the same button becomes **Stop** (it is the same element, so keyboard focus stays on it). It is the first slice of live voice
chat (F137): reading on request now, hands-free turns later. Nothing is read by itself, and the microphone is not
involved.

- **Captions.** While it reads, a block under the message shows the sentences, the one being spoken marked with a tint, an underline and a
  heavier weight (colour is never the only signal) and scrolled into view. With reduced motion the scroll is instant and nothing fades.
- **Words for the state.** A visible note and a polite live region say **Reading**, **Stopped**, **Finished**, **Couldn't read this
  aloud** or **No on-device voice, reading unavailable**. The reply text is never put in the live region: a screen reader would say it twice over the voice.
- **One voice at a time.** Pressing Read aloud on another message moves the reading there; leaving the conversation stops it.
- **Nothing is shown** where the browser has no speech, or where a message has nothing worth saying (markup only).

### What is read, and what is described

`lib/voice-chat/speakable.ts` is pure and total (any text in, a list of sentences out, never an exception). Prose is read; things that
are for the eyes are **described** and left on screen.

**It walks the screen's own tree.** The reply is parsed by `remark-parse` + `remark-gfm` — the same pair `components/markdown.tsx`
draws from — so what the screen shows as code, a table, a quote or a diagram is what the voice describes, **at every depth**: a
part (`~~~graph`) inside a quote is said by its kind and title, and four-space-indented code, or a fence inside a list item, is "Code block, N
lines" — never read. A fence is a diagram exactly when the renderer says so (`opensDrawnFence` in `packages/std/drawn-parts.ts`).

| In the reply                          | Said as                                                                                                                                     |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Paragraphs, headings                  | Read a sentence at a time; a heading ends with a stop                                                                                       |
| Lists                                 | Each item; more than 8 items reads the first 5, then "and 6 more"                                                                           |
| **Bold**, _italic_, links `[text](u)` | The plain words, and the link text                                                                                                          |
| A bare URL                            | "a link to github.com"                                                                                                                      |
| Inline code                           | Short word-like code is read ("use dictation"); a path as its file name; a hash or UUID as "a commit" / "an ID"; otherwise "a code snippet" |
| Code block (fenced or indented)       | "Code block, 14 lines of TypeScript. It's on screen." — never the code                                                                      |
| Table                                 | "A table with 4 rows. Columns: name, status, cost."                                                                                         |
| A part (`graph`, `chart`, `video`, …) | Its kind and its title: "A graph: Who waters what." A part with no title says its kind                                                      |
| Image                                 | "An image: {alt}"                                                                                                                           |
| `@file`, `:agent`, `&F12`, `^A3`      | "file.ts", "ferret dev", "task F12", "agenda item A3" — the one reference grammar, not a second one                                         |
| Commit hashes, UUIDs                  | "a commit", "an ID"; numbers and versions ("4.277.0") are read as they are                                                                  |
| Emoji, HTML, comments                 | Dropped; tags stripped; `<!-- … -->` is silent                                                                                              |
| Blockquote                            | "Quote:" then the words                                                                                                                     |

**One reading is capped at about a minute** (≈ 900 characters at normal speed, scaled with the rate), then it says "There's more on
screen." and stops. Code, tables and pictures count toward the minute, so a code-heavy reply is not a lecture either.

**Hostile text stays cheap.** A reading looks only at the first 12,000 characters and 400 lines of a reply (past that it says there is
more on screen), and before parsing overwrites — one character for one, so every `sourceRange` offset still slices the original — runs of
more than 24 identical `*`, `_`, `.` or `~` and list or quote markers nested past 8 on one line. The parser is linear on prose but not on
those, and no real reply has them. Tens of thousands of unmatched backticks, brackets or tildes are read in tens of milliseconds
(`tests/unit/voice-chat-speakable.test.ts` pins under 100 ms). `sourceRange` is in UTF-16 units, so text after an emoji in a hidden
comment still slices correctly.

### Which voice

Free voices **built into the device** (`speechSynthesis`): no paid or cloud voice, no new secret, no download.

- **Remote voices are NEVER chosen automatically** (owner rule). The browser says which voices are `localService` (they keep the text
  on the device). The order is: **a local voice that matches the reply's language, then any local voice** (the device's own pick first;
  it reads with an accent), **then none**. With none the reading is **unavailable**: nothing is spoken, the row says
  "No on-device voice, reading unavailable" in words, and the reply stays text. Voices a browser lists as remote (Chrome's "Google …",
  Edge's "Microsoft … Online") are skipped even when they are the only ones, and even when they are the browser's default.
- **A remote voice speaks only when the person explicitly picks it in the voice picker** (`ReadAloudDeps.pickedVoice`; the picker itself
  arrives with the settings slice). It is then labelled in words wherever it is shown — "Google US English (sends text to Google)" in the
  list, "… sends text to Google to be spoken." on the row; the vendor is read off the voice's name, and an unknown one says "its maker".
  A picked voice that is no longer on the device is ignored and the automatic order above applies.
  The warning is a boxed notice with a warning icon and full-size text (not a small grey line), shown **next to the button before
  Read aloud is pressed** (`ReadAloudController.previewVoiceNote()`) as well as while reading.
- **Captions** show **whole lines only**: the box grows with the reply to six lines and then scrolls a line at a time, resting on line
  boundaries (`caption-scroll.ts`), with padding outside the scrolling part so no line touches a border. The sentence being said has a
  tinted background, a solid bar on its left, an underline and a heavier weight, and no trailing highlight past its last word.
  Read aloud and Stop are at least 44 px tall (48 px on a phone or touch screen).
- **A voice is always named, never the browser's unset default** (which can be a remote voice, and would send the reply away with no
  warning). If the device lists no voices yet (browsers load them late; the speaker asks as soon as the page makes it, so by a tap they
  are there), the same "unavailable" words show; pressing Read aloud again works once they have loaded.
- **Something else cancelling the speech** (another tab of the page, a browser extension) ends the reading as **Stopped** — the button
  does not stay on Stop forever. A cancel Ferretry itself caused (Stop, or a newer reading replacing this one) is told apart by a
  generation number and never reported twice.
- **Rate** is 1.1 by default and always kept between 0.8 and 2.0. The voice, rate and length are the device's own choices, made in
  [Settings › Voice › Read replies aloud](#auto-read-replies-a-finished-turn-read-aloud); the Read aloud button uses them too.
- **Chrome stops long speech** after about fifteen seconds, so each sentence is spoken as short pieces, one at a time
  (`speech-chunks.ts`); the captions still move one sentence at a time.
- **iOS** only lets speech start from a tap. Read aloud starts inside the tap itself, and `SpeakerPort.unlock()` (a silent, zero-volume
  space, once) lets it begin later without a fresh tap: the Talk button (and its Retry and Resume) calls it inside the tap
  (`unlockDeviceVoice`) when this device was chosen to read the replies, so they are heard. Everybody else's tap says nothing: Safari may
  cut the page's other sound off when speech begins, and the computer's voice is such a sound. Not tried on a real iPhone.

### Privacy

- The text is handed to the browser's speech engine and **nothing else**: it is not sent to the daemon, not logged, not written to
  storage, not put in a test snapshot or a screenshot (committed captures use fake replies).
- The controller (`lib/voice-chat/read-aloud.ts`) keeps only the sentences being read, in memory, until the next reading.
- The microphone stays off: Read aloud never opens it.

### Where it lives

`lib/voice-chat/` — `speakable.ts` (markdown → sentences), `ports.ts` (`SpeakerPort` and its events), `speech-synthesis.ts` (the adapter
over `speechSynthesis`, with the browser objects injected so every path is tested with a fake and no audio), `speech-chunks.ts`,
`voice-choice.ts` (voice and rate, pure), `read-aloud.ts` (which message is being read and which sentence). `hooks/use-read-aloud.ts` is
the composition point and `components/read-aloud.tsx` is the control and captions, drawn by `TranscriptTextRow` for assistant text.

### `<voice>` lines: the words a reply marks as spoken

A reply can mark the words meant to be heard: `<voice>Let me check.</voice>`. The grammar and its parser are Conversation's
(`packages/plugins/conversation/contract/voice-tag.ts`: `splitVoice`, `spokenLines`), so the chat and the voice cannot disagree on what a
spoken line is.

- **Drawn:** the chat shows each line as a **speaker line** (a speaker mark, an accent tint with a soft outline, italic words) and never the tag
  (`app/hypermedia/voice-line.tsx`). A line is plain text, never Markdown or HTML.
- **At the bottom, and read as it is said:** all of a message's spoken lines are drawn BELOW its prose, in the order they were said
  (`voice-pieces.tsx`; owner decision 2026-12-12). While the voice reads one, the words not said yet are drawn at 40% strength (owner 2026-12-13: 0.7 was too high) and the
  words said at full strength, so a reader sees where the voice is (`voice-line.tsx`). The text is never rewritten: the said words are a
  CSS Custom Highlight over the same text node (`read-highlight.ts`; Chrome 105+, Safari 17.2+; where the browser has none the line stays
  plain). It is colour only, so reduced motion changes nothing. The reading controller feeds one store (`app/lib/voice-chat/reading-mark.ts`)
  from the voice's own word position (`SpeakerPort.onWord`): the phone voice from the engine's `onboundary`, else an estimate of 15
  characters a second at the reading speed from `onstart` (`word-clock.ts`); the machine's voice from the word timings of its pieces
  (`machine-speaker.ts`, polled every 100 ms). **Mid-turn lines are marked too:** the machine's live queue reads the same timings
  (`live-lines.ts`, via `line-timings.ts`) and this phone's own voice reports through `onWord` (`device-live-lines.ts`); each publishes to
  that one store, and clears it when its line ends or is hushed. Voice provides it to Conversation as the read-only `conversation.reading-mark` app hook and
  only the sentence being read and how far the voice is cross. A line finds the sentence in its own words (`reading-range.ts`); a sentence
  worded differently on screen (numbers written out, say) leaves the line plain rather than marked wrong. **Declared gap:** two lines
  holding the same sentence are both marked.
- **Said:** when a reply holds at least one **closed** line, Read aloud and Auto-read say **only those lines** (same sentence splitting,
  same one-minute cap) and none of the written work around them. A reply with no closed line is read exactly as before.
- **One block, many paragraphs:** a spoken block may run over several paragraphs and hold markdown (lists, bold, links, inline code). The
  chat shows it as ONE speaker line of plain words (markup gone, code blocks left out of the words, a paragraph or list item with no stop gets
  one). A block that holds any code (a code block or an inline `code span`) is drawn in its speaker line as it was written, markdown and
  code exactly as typed, so no code is ever changed or lost; the plain words are then only what is said (and the voice's place in the line
  is not painted). A literal `<voice>` inside a code span of the block stays in the words. While the opener is the last thing that has arrived,
  nothing of it is drawn: not even the raw tag for the moment before the first word.
- **What is not a line:** a tag inside a code fence, an indented block or an inline `code span` (a reply that _teaches_ the tag); a stray
  closing tag; an empty block (the tags are dropped). Nested opening tags fold into one line that ends at the first closing tag.
- **Unclosed:** an opening tag that starts a line, with no closing tag, runs to the end of the message. While the message is arriving it is
  drawn as an open line (with "…") and never said; in a finished message it is the spoken answer (drawn and read aloud). A raw `<voice>`
  tag is never drawn. An opening tag in the middle of a sentence with no closing tag is just text. The live reader treats a row as finished
  once the ferret went on after it (more words, a tool call, a send) or the person spoke, so its unclosed answer is said then (a peer's
  message finishes nothing, and a line the end-of-turn reading already took is never offered again); the last row stays silent while it arrives, and
  the end-of-turn reading says it once, after the lines already said, never an empty reading.
- **While the reply is still being written:** a harness that can stream shows its reply growing in the chat as a draft row
  (`draft:<id>`), and the live reader treats it like any growing last row, so its closed lines are said as they close. The message that
  later covers the draft carries the draft's id as its `speechId`, and the reader (`contract/voice-reader.ts`) and the reply picker
  (`app/lib/voice-chat/reply-picker.ts`) key every row by `speechId ?? id`: the lines the draft already said are consumed under the
  same key, so nothing is said twice, and the unclosed answer is still said once at the turn's end. This is the phone path (the chat
  open); the machine-side tail speaker is not connected to drafts. See [Reply streaming](../reply-streaming.md).

## Auto-read replies: a finished turn, read aloud

The same reading, started by itself: when a ferret's turn ends, this device reads the reply. It is the second slice of live voice chat
(F137) — "talk by typing, listen to answers". **Off by default**, and a device choice: Settings › This device › Voice › **Read replies
aloud** (badge "This device"; the palette finds it by "read aloud", "voice chat", "hands-free", "auto-read"). Nothing is read unless the
switch is on, and the microphone is never involved.

### What is read

`lib/voice-chat/reply-picker.ts` is pure and total (rows in, one pick out, never an exception).

| The turn ended…                | Read                                                                                                        |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| with text (`your-turn`)        | **Only the last message of the turn** — or every message of it, if "What to read" is "Every message"        |
| with no text                   | "Done. No message." (a silent turn is not mistaken for a broken one)                                        |
| waiting on you (`needs-input`) | The question, and its options numbered ("Options: one, Postgres; two, SQLite"). **Never answered by voice** |

"Waiting on you" is every shape the page can show it in, read from the same read-only data: a **permission prompt** (the tool and its
question, with its options), a **harness dialog** (its title and rows), the agent's own **question**, or the daemon's one-line **reason**,
in that order. Only when none has readable words does it say "The ferret needs your answer. It is on screen."

Never read: the person's own messages, **other ferrets' messages**, agenda and system rows, notices, thinking and tool calls (they are not
assistant text at all), a message the ferret _sent to another ferret_, and Pack commands. The turn is what came after the person's last
message, so a silent turn can never fall back to the previous turn's reply. The reply to a send from this page is **the last
assistant text after THAT SEND'S OWN message** ("Done. No message." when there is none): the row the transcript joined to the send's id, else a
row of the person's with the ledger's words dated no earlier than the daemon accepted the send. While that row is not in the transcript
yet — a slow read — the reading **waits** (up to five seconds, then the usual quiet guard once it shows) and, if it never shows, **stays
silent**: it never falls back to "the last answer in the transcript", which on a transcript that has not caught up is the previous turn's. A turn that was only watched is cut by its start time: the last message of the
person's at or before the start (a later one moves it only when the clock is skewed, it is the first, and the agent has not answered before it).
Code, tables and pictures are described, not read (the
speakable rules above), and one reading stops at the **longest reading** setting with "There's more on screen."

### When a turn has "ended"

`lib/voice-chat/auto-read.ts` is a small pure state machine over what the page can see; it has no clock and no browser object, so every rule is a plain test.

**It works only on the daemon's own word.** Every date it uses is the daemon's `turnStateAt`, on the daemon's clock; nothing is ever compared
with the browser's clock. A machine that sends no `turnState` gives it nothing to work with, so **nothing is auto-read there** — the settings
row says so in plain words ("Auto-read needs a newer Ferretry on your computer") — **only when it applies**: the connected machine has live ferrets and none of them carries a turn (`machineIsOlder` in `hooks/use-machine-dates-turns.ts`); a machine that does date its turns shows no note — and **Read aloud** on a message still works. There is
deliberately no guess for an old daemon: a guess timed by "3 seconds of quiet" read history three reviews in a row.

0. **Only the daemon's live word counts.** The page draws this device's cached copy first (the fleet's seeded view, a transcript from the
   local cache). A cached snapshot is not the daemon's word about the session now: it is not looked at, raises no watermark and arms
   nothing. The page tells the hook so (`authoritative`), and the hook never arms a send off a cached copy either.
1. **The watermark.** The newest turn-state date the page has looked at. The first **live** snapshot seeds it: a session already at
   `your-turn` when the page opens, or when the switch is turned on, reads nothing. A `working` only starts a watch when it is dated
   **after** everything already seen, so a replay of an older working → your-turn pair (a reconnect, a snapshot arriving late) is at or
   below the watermark and arms nothing. Whatever is read, skipped or merely looked at raises it: consumed is consumed.
2. **A watched turn** is one seen `working` after the watermark. It ends at the next `your-turn` or `needs-input` dated after its `working`.
3. **A send is a token taken when the press happens**, before the request is awaited, remembering the watermark (the floor) and whether a
   turn was already running (the newest `working` with no completion after it). When the request comes back the token is **bound to the
   send's own id**, and the daemon's send ledger says when the daemon **accepted** it. A completion is the send's own only if the
   **daemon dated it after that acceptance** — daemon against daemon, never the browser's clock — and either (a) a `working` of the
   new turn was seen and is itself dated at or after the acceptance, with the end after it, or (b) none was seen (a short turn can flip
   faster than the page renders it) and the turn that was running at the press has already ended — that earlier end is the old turn's
   and is consumed, never read. A previous completion that turns up late is dated before the acceptance; a replayed older `working` is
   at or below the floor. Until the ledger shows the send, nothing is read (a turn that was fast enough to finish first is read the moment
   it does). A newer send drops whatever was waiting on the older one, and a send whose request failed drops its token. The press itself
   reads nothing, and the acknowledgement of a press the composer already announced stops nothing — above all not a fast reply already
   being read. A message sent without going through the composer's press (answering a form) stops a reading and is followed like any
   other turn. **The old turn's end is remembered:** once the end of the turn that was running at the press has been consumed, only a
   completion dated **after** it can be the send's own — the same completion looked at again (the last row of the old turn arriving, a
   snapshot replayed) is still the old turn's and reads nothing.
4. **Hidden before the ledger answers.** A completion seen while the tab is hidden is remembered by the send's token even when the
   ledger has not yet shown the send; once it has, that completion (and anything dated at or before it) is consumed silently and the
   token is spent — so coming back and the acknowledgement arriving can never read it.
5. **Text-settled guard:** the last words and the whose-turn flip arrive separately, in either order, so it waits for 500 ms with
   nothing new before it reads.
6. A turn that ends while the tab is **hidden** is never read: it is judged when it is seen (and the moment the tab hides cancels a
   pending reading), not when the timer would have fired, so coming back changes nothing.
7. **History is never a fresh arrival.** The page draws this device's cached transcript first and replaces it with the authoritative log;
   rows are only ever _picked from_, never counted as arrivals, so that hydration reads nothing.

A turn that was only watched, and whose `working` the page never saw (it finished between two looks), is not read — silent rather than
risk the wrong reply. A **send** whose `working` was never rendered is read, because the daemon's own dates prove it.

### What stops it

Outside voice mode (during a call only the person's voice or a Stop button interrupts), a **tap anywhere**, **any key**, a new send from this page, the tab going to the background, leaving the conversation, switching the
setting off, or the **Stop** button on the "Reading the reply" chip above the composer. The mic is off while it reads, so interrupting is
by hand only. A tap or key stops only a reading the auto-reader started: pressing Read aloud on a message is not undone by that tap.
One reading at a time — a new reading replaces any other.

### The settings

Kept in this browser under its own key, `fy-live-voice-v1` (`lib/voice-chat/live-settings.ts`): zod-parsed field by field, versioned,
capped (a voice id is at most 200 characters), a bad field falls back by itself, a payload from another version is discarded, and
refused storage keeps the choice in memory and says so. Nothing in it is a secret and no reply text is stored.

| Setting                           | Choices                                              | Default                  |
| --------------------------------- | ---------------------------------------------------- | ------------------------ |
| Auto-read replies                 | On / Off                                             | **Off**                  |
| Voice                             | the device's voices, or "Best voice for this device" | Best voice               |
| This device's voice (was "Speed") | 0.8× – 4.0×; above 2.0× it says not every voice can  | 1.1×                     |
| Longest reading                   | 30 seconds · 1 · 2 · 5 minutes · No limit            | 1 minute                 |
| What to read                      | Last message of the turn · Every message             | Last message of the turn |

**The computer's voice has its own speed** (Settings › Voice › Voice mode › "Computer's voice", `replyVoice.speed` in `voice.yaml`: 0.8 to 4.0 in steps of 0.1, absent = 1.0 =
the voice exactly as before). The two lines never share a value: "This device's voice" (the table above, kept in this browser, its saved value unchanged by the rename) is the
device's own voice; "Computer's voice" is Kokoro on the machine. The daemon reads it at each line (`ReplyEngineParts.speed`), so a change is heard from the next sentence in a
call that is open, a sentence already made finishes at its old speed, and nothing is cut. **Slower** than normal is Kokoro's own `speed` input (sherpa-onnx `generate({ speed })`: the
predicted sound lengths are divided by it, so the pitch stays). **Faster** is the finished sound made shorter at the same pitch (`reply/stretch.ts`), because the model asked to
hurry leaves words out: measured with the real recogniser on 20 lines, slowed back down before it is read, the model lost 22.6 % of the words at 2× and 80.5 % at 4×, the shortened
sound 2.4 % and 7.4 % (1.3 % at normal speed). **A computer never speaks faster than it keeps up with** (`reply/keep-up.ts`): the work is the same at every speed and the time to do
it is not, so the highest speed without holes is measured over the latest four pieces. One that needs 0.34 s of work for a second of speech holds about 2.5×. When that is less than
what was asked for, the voice speaks at it and the row says so ("This computer keeps up to 2.1× without holes, so it speaks at that", `keepsUpTo` of the reply voice view, only
with `?detail=1`). The first line after a start is spoken as asked: nothing is measured yet. The install's own proof line is always spoken at 1.0 (its "× the time it lasts" is the voice's, not
the setting's). **ElevenLabs is not covered** (its voice is spoken at its own pace; the row says so while it is the voice in use). **Downgrade**: a `voice.yaml` that carries
`replyVoice.speed` is refused by a daemon from before this key (the file is strict), which then keeps its last good version; set the speed back to Normal (the key is deleted) before
going back to an older build.

The voice is chosen from a **picker** (`features/settings/voice-picker.tsx`), not a native `<select>`: a closed select shows one line and cuts what
does not fit, and the words that matter most are the voice's name and who gets the text. The button shows the voice in use — its name, then a
second line saying where it speaks ("Speaks on this device" / "Sends text to Google", with a warning icon and bold words for a remote one). It
opens a list of radio rows grouped **On this device** and **Sends text away** (a voice the browser does not mark `localService`, such as
Chrome's "Google …" ones); a row carries the name and the vendor line separately, **both wrap, neither is ever clipped**, and the chosen row
says **Selected**. A remote voice also warns in a full sentence when chosen. **Preview voice** speaks one sentence with the chosen voice and
speed (a remote voice shows its warning while it is previewed).

**Auto-read replies** is a real switch (`role="switch"`, `aria-checked`) in a full-width row: the name, the state **in words**, and a track
with a thumb that moves. Every control — the switch row, the voice button and its rows, Preview, the speed slider (a 48 px hit area around a
32 px thumb), the Longest-reading select and the What-to-read rows — is at least 44 px tall, and 48 px on a phone or any touch screen. Free voices built into the device only: no paid or cloud voice and no new secret.

### Accessibility

State is always in words: the switch says **On**/**Off**, the chip says **Reading the reply** and how to stop, and a polite live region
says only "Reading the reply" — never the reply itself, which the voice already says. Targets are 44 px (48 px on a phone); nothing moves (there is no
animation to turn off); the settings carry no autofocus.

### Where it lives

`lib/voice-chat/` — `reply-picker.ts`, `auto-read.ts`, `live-settings.ts`. `hooks/use-auto-read.ts` is the composition point (one timer and a few
document events). In 5.0 it is mounted by Voice's `auto-read` panel in Conversation's `conversation.above-composer` slot (`surfaces.tsx`), which is handed the rows, the turn (`live` = the daemon's own word), what the ferret waits on and the daemon's send ledger (ids and accepted times, never the browser's outbox or a send's words). The slot carries no send callbacks, so `beginSend` / `sent` / `failed` are not called from it: a reply to a message typed in this chat is read as a watched turn (cut by the turn's dated start), and a tap or key still stops a reading. The turn's date is the ferret summary's `stateAt` (`chatSessionOf`); `hooks/use-live-voice-settings.ts` binds the store; `hooks/use-live-voice-settings.ts` binds the store; `components/auto-read-chip.tsx` is the chip;
`features/settings/auto-read-settings.tsx` is the settings section inside Settings › Voice, `voice-picker.tsx` its voice list, and the styles are in `components/read-aloud.css` (`.fy-auto-read*`, `.fy-ar*`).

## Which voice is in use while a change waits

`GET /v1/voice/reply-voice/elevenlabs` carries one optional field, `provider`: the reply voice **in effect** now, read from the same version of `voice.yaml` the voice stream speaks with (a change that waits for the owner is not in it). Absent means not known (an older daemon, or a read that failed). The Reply voice row highlights that voice and nothing else: while a read is out ("Checking…"), after a failed read, or from a daemon that does not say it, **no machine voice is highlighted** and the row never names one it has not read as in effect. The file's own choice, when it differs and waits, stands beside it ("Waiting for you: ElevenLabs"); when ElevenLabs is what waits, "Keep this machine's voice" is the same press as "On this machine" (the same save, the same "waits with it" words). The highlight decides nothing: what a press does, and when the phone's own voice is left, are decided from voice.yaml and a fresh read of it, exactly as above. The row reads the status on opening, after a save and on every `voice.yaml` frame.
