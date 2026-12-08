# Voice rig

One **manual** rig (never in CI: it is not a `*.test.ts`, and no bunfig, workflow or glob names it) that measures the voice lane on today's PCM stream.
Run it BEFORE a voice PR and AFTER it; the rows are the same, so the tables subtract. It is the V-8 row of the voice
plan (`docs/voice/` after V-0). Test-only: no product file is touched.

## Run it

```sh
# the arithmetic only (percentiles, utterance finder, row derivation on a made-up session): seconds, no engine, no browser
bun packages/plugins/voice/tests/realworld/voice-rig/run.ts --self-check

# the rig (loads ~1.7 GB of models, opens Chrome; use nice on a shared box)
nice -n 19 bun packages/plugins/voice/tests/realworld/voice-rig/run.ts
```

It prints one line per step and writes `results.md`, `results.json` and `raw/<profile>-<run>.json` (every stamp the page and
the machine took, so a number can be traced) to `FY_VOICE_RIG_OUT`.

| Variable                           | Default                                        | Meaning                                                                                                                  |
| ---------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `FY_VOICE_RIG_PROFILES`            | `clean,A,B`                                    | Link profiles: clean; A = 800 ms RTT, 256 kbps, 3 % loss; B = 2,000 ms, 64 kbps, 10 % loss                               |
| `FY_VOICE_RIG_RUNS`                | `1`                                            | Runs per profile (the plan's BEFORE is 3, on a quiet box)                                                                |
| `FY_VOICE_RIG_ONLY`                | `session,load,bench`                           | Which parts: `session` = rows 1–5 + 7, `load` = rows 6 + 7, `bench` = row 8                                              |
| `FY_VOICE_RIG_BOX`                 | derived from load per core at start            | `quiet` or `loaded`: the label of every cell (a half-busy core or more = loaded)                                         |
| `FY_VOICE_RIG_OUT`                 | `<tmpdir>/voice-rig/<time>`                    | Where the results go                                                                                                     |
| `FY_VOICE_RIG_CLIP2_AT`            | `17`                                           | Second of the mic timeline where the person talks over the reply                                                         |
| `FY_VOICE_RIG_WINDOW_S`            | `20`                                           | Least length of each row-6 window                                                                                        |
| `FY_VOICE_ENGINE_DIR`              | `/tmp/claude-1000/vc-native-bench/real/speech` | Speech engine files (as `voice-mode.realworld.test.ts`)                                                                  |
| `FY_REPLY_VOICE_DIR`               | `/tmp/claude-1000/vc-native-bench/real/reply`  | Kokoro files (as `reply-voice.realworld.test.ts`)                                                                        |
| `FY_STT_ENGINE`, `FY_REPLY_ENGINE` | native                                         | `wasm` measures the WebAssembly fallbacks (they run inside the rig process, so row 7 shows no host)                      |
| `FY_NATIVE_LD`                     | unset                                          | Folder of a `libstdc++.so.6`, needed to start the native hosts from a bare Nix shell                                     |
| `FY_APP_DIST`                      | unset                                          | A built app (`bunx vite build` in `packages/app`): row 8 runs the speed bench against it, else it is skipped and says so |

## What it builds

- the daemon's **real** `SpeechEngine`, `ReplyVoiceEngine` (Kokoro) and `VoiceStream`, behind a WebSocket bridge (as
  `voice-mode.realworld.test.ts`); both models are loaded before any timing, so a session never times a cold load;
- a **fake agent**: the stream's `send` is a recorder, and the rig appends assistant rows containing `<voice>` lines to a transcript at
  a known host time;
- a real **Chrome** whose fake microphone plays ONE wav: 1 s silence, `clip-5s.wav`, silence, the clip again at 17 s (over the
  reply), silence; the SHIPPED voice mode (`VoiceModeSlot`) runs on the page (`scene.tsx`);
- **two link shapers per profile** from `scripts/test/shaper/` (imported, not copied, not edited): one in front of the stream, one in
  front of the phone's transcript poll. Wire bytes are read from the stream shaper only.

## The rows

Times are epoch milliseconds from `performance.timeOrigin + performance.now()` on both sides (same box), so a phone stamp and a
machine stamp subtract. "Last word" is **when the last loud unit left the phone** (read from the uplink units' level, not from the
clip's length): the mic's own capture buffering (tens of ms, G) is not in the rows.

| Row     | From                                                 | To                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------- | ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| voice-1 | last word leaves the phone                           | the recorder is sent the message (`<stream>:1`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| voice-2 | last word leaves the phone                           | the first snapshot with `state: working` reaches the phone. Steps: machine emit, link                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| voice-3 | the fake agent writes the first `<voice>` row        | the first non-zero reply sample reaches the phone (and the moment it is scheduled to be HEARD). Steps: the phone's 500 ms poll sees it, the `speak` frame reaches the machine, the first reply sound leaves the machine                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| voice-4 | the first loud unit of speech over the playing reply | the phone's `AudioBufferSourceNode.stop()`; refused ("barge-in not exercised") if no reply was playing then. Starts at the first loud unit, so it is not exactly the detector's window: the detector counts 300 ms of UNIT durations (7 unit gaps = 280 ms), and mic units arrive in bursts, so wall time can be under 280 ms (measured 251 ms)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| voice-5 | steady window (2–24 s after the first unit)          | bytes on the stream link per hour, up and down, **delivered** (written) and **offered** (handed to the link)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| voice-6 |                                                      | event-loop delay p50/p99/max and process CPU with 2 real streams fed in real time: idle; while the engine's own verify path (`unverified`) hashes the 652 MB encoder; while a 20 MB tool result is appended and a stand-in tail reader (last 512 KiB read and parsed line by line, as the claude-code turn watch does; not the product reader: another package's, G) reads it. Also the worst gap between one stream's 200 ms ticks, and per window the **time blocked** (the sum of the delays over 50 ms, ms and % of the window), the longest tick of the rig's own 10 ms timer, and the frames each stream got (a stream that ended or starved is named, not read as a quiet loop). **p99 cannot see one long block** (one sample per timer firing: a 0.8 s block is 1 in ~2,000 and p99 reads 0 while max reads 809 ms), so gate on **max, longest tick and blocked time, never on p99** |
| voice-7 |                                                      | RSS of the rig process (stands in for `fyd`) and of each native speech/reply host, read from `/proc`, while loaded                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| voice-8 |                                                      | the existing `dev/harness/stt-speed-bench.ts`, run as a subprocess if `FY_APP_DIST` is set; else skipped with the reason                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

Each cell is `p50 / p95 (n runs)`; a run that fails stays in the table with its reason, never dropped. `results.md` and `results.json` are
written after every finished part and again in a `finally`, so a throw later never drops a measured row. A cell labelled
`M (1 run, loaded box, load <start> at start, <end> at end)` is one run on a busy machine: it proves the rig works and gives a rough BEFORE, no more.

## What these numbers are NOT (declared gaps)

- **Wire bytes are WebSocket frames over TCP**, not the sealed carrier: the real session adds a per-record seal and framing
  (plan G: +0.5–1 KB/s at 25 records/s). The unit bytes (33.6 KB/s up, 37.1 KB/s down) show up as they are.
- **The rig process stands in for `fyd`**: it also runs the bridge, the recorder and the shaper, so voice-6 loop delay and CPU are
  an upper bound on the stream code's own cost; the native hosts are separate processes, as in production. The meter reads
  `process.cpuUsage` (Bun does not implement `eventLoopUtilization`), which includes Bun's helper threads.
- **The phone's reader is modelled, not run**: today's chat feed (transcript sampled at 500 ms, a page fetch) is stood in for by
  the scene polling the rig's transcript every 500 ms over a shaped link and handing each finished `<voice>` line to the panel's
  live sink, which sends the real `speak` frame. The poll's answer is a few hundred bytes, not the chat page.
- **Profile A/B and the handoff**: the stream needs about 70 KB/s and A gives 32 KB/s, so the stream saturates. The page CAN hand
  off here, and what it needs to do so is declared:
  - `VoiceModeSlot` gets a `renderPhone` stub (it only records that the panel LEFT for the phone's engine; no engine runs), so
    the panel's `canFallBack` is true for both the slow-link handoff and the lost-machine fallback.
  - The panel hands off ONLY on the link mode (`useLinkMode() === 'saver'`), never on bytes. The rig has no Connections, so
    `scene.tsx` publishes a STAND-IN detector: the transcript poll's round trip over the shaped link, over 600 ms for 30 s (or a
    failed poll counted as bad) = `saver` (the shape of `connections/app/features/link-quality/detector.ts`, D). The detector's
    other triggers (2 drops in 5 min, browser hints) are not modelled (G). Each edge is in `raw/*.json` as `link`, and a row that
    never saw a handoff says whether the link mode ever went `saver`.
  - After `saver` the panel waits up to 30 s for the turn in flight to settle (`HANDOFF_WAIT_MS`, D) before it leaves.
  - The daemon's 64 KB overload close reads the bridge socket's buffered amount (`getBufferedAmount`, passed through), but the shaper
    reads its upstream eagerly, so it stays near 0 behind the shaper and that close **cannot fire in this rig** (declared; it is not
    a product result).
  - So "no handoff" now means the stand-in detector did not trip in the time given, not that handoff is impossible. A low-RTT,
    low-bandwidth link (throughput-bound, RTT under 600 ms) never trips an RTT detector at all: that is a product gap the rig can now
    show (it needs a throughput trigger, D), not a rig fault. If a handoff happens the rows say `handed to the phone's engine … at +Xs`
    or `stream closed …`. The phone engine's voice-1 is **not measurable here**: it needs the on-device model installed in the rig's
    browser profile (the rig installs none), so on a handoff the rig records the handoff and the machine rows stop.
- Chrome's fake microphone is not a person: no echo, no room. Row 4 times the detector, not an echo-cancelled speaker.
- One AudioContext in a headless Chrome: "scheduled to be heard" adds the context's `outputLatency` (0 in headless), not a real speaker's.

## Files

`run.ts` (orchestration, report, self-check; the self-check is `bun run.ts --self-check`, there is no test-runner wrapper) · `world.ts` (engines, bridge, agent, links, Chrome) · `scene.tsx` (the page and its
recorder) · `rows.ts` (rows 1–5 from stamps, pure) · `loads.ts` (rows 6–8) · `clip.ts`, `stats.ts`, `loop-meter.ts` (pure helpers).
