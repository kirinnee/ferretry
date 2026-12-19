# Voice AEC rig

An **opt-in gate** (`FY_VOICE_AEC_RIG=1`, never on by itself) for every change to the reply's playback path, the microphone's
constraints, the page's canceller or the barge-in rule. It plays the **real voice page's reply** out of a real Chrome, through the
operating system's sound loop, back into the same Chrome's microphone, with the browser's echo cancellation **on**, and counts
what the product does about it.

It is a **manual gate**. It needs PulseAudio, Xvfb, Chrome and about 1.7 GB of voice models, so it is not in the Realworld
workflow; see [CI](#ci).

## Run it

```sh
# PulseAudio is not in the dev shell: any shell that has `pulseaudio` and `paplay` on PATH works,
nix shell nixpkgs#pulseaudio -c env FY_VOICE_AEC_RIG=1 \
  bun test --config=bunfig.realworld.toml packages/plugins/voice/tests/realworld/aec-rig.realworld.test.ts -t "OS loop"
# or name the folder of its binaries:
FY_VOICE_AEC_RIG=1 FY_VOICE_AEC_PULSE_DIR=/nix/store/…-pulseaudio-17.0/bin bun test --config=bunfig.realworld.toml \
  packages/plugins/voice/tests/realworld/aec-rig.realworld.test.ts -t "OS loop"
```

Without `FY_VOICE_AEC_RIG=1` only the pure scoring tests run (under a second). With it and no PulseAudio, Xvfb or Chrome the rig
**skips and prints what is missing**. A full run is about 15 minutes (7 cells x 3 runs, real time, plus a control run).

| Variable                                    | Default                                   | Meaning                                                                            |
| ------------------------------------------- | ----------------------------------------- | ---------------------------------------------------------------------------------- |
| `FY_VOICE_AEC_RIG`                          | unset                                     | `1` runs the rig                                                                   |
| `FY_VOICE_AEC_PULSE_DIR`                    | PATH                                      | Folder holding `pulseaudio`, `paplay` and `parec`                                  |
| `FY_VOICE_AEC_RUNS`                         | `3`                                       | Fresh-profile runs per cell                                                        |
| `FY_VOICE_AEC_CELLS`                        | all                                       | Comma list of cell ids (`echo,stop@1s`)                                            |
| `FY_VOICE_AEC_PERSON_GAIN`                  | `0.5`                                     | The person's level against their clip's own (the echo gate of 3423 uses 0.5)       |
| `FY_VOICE_AEC_LOG`                          | unset                                     | A file: one JSON line per machine stream log and page `[voice-mode]` line, per run |
| `FY_VOICE_AEC_LOAD`                         | `8`                                       | Busy-loop children a `load-*` cell runs, clamped to 1..8 (see CPU load rules)      |
| `FY_VOICE_AEC_OUT`                          | `<tmp>/voice-aec-rig/<time>`              | Where `results.json`, `results.md` and `raw.json` (every stamp of every run) go    |
| `FY_VOICE_ENGINE_DIR`, `FY_REPLY_VOICE_DIR` | `/tmp/claude-1000/vc-native-bench/real/…` | Engine files, as the other realworld voice tests                                   |

## What runs

```
Kokoro (real) -> VoiceStream (real) -> WebSocket -> the page: VoiceModeSlot, its player, its <audio>, its canceller, its barge-in rule
                                                                |  (Chrome: headful on a private Xvfb, AEC ON, the product's own mic constraints)
   private PulseAudio: sink "spk" (the speaker)  <----- Chrome's output
                       source "mic" = spk.monitor ----> Chrome's microphone (default source)
   a PERSON: paplay of a clip into "spk" (NOT Chrome's output, so the browser has no reference for it, as for a real voice)
```

- **The page is ours**: the voice rig's scene (`../voice-rig/scene.tsx`: the shipped `VoiceModeSlot` and its recorder) plus `probe.ts`,
  which only stamps when the output context is suspended (the player's PAUSE) and when the page tells the machine the person
  stopped the reply (a `hush` frame that carries a `cut`). Nothing is stubbed.
- **The engines are the daemon's real ones** (speech engine, reply voice, `VoiceStream`), as `voice-rig` and 3423's echo gate use.
- **Private everything, no sudo**: its own PulseAudio (own socket, `autospawn = no`, own `HOME` and `XDG_RUNTIME_DIR`), its own Xvfb
  (started with `-displayfd`: the server picks the display and reports it on a pipe only the rig reads, so the display is always its own
  child's; if that child ends the rig fails loudly and never adopts another server's socket), a fresh Chrome profile per run. The caller's `DISPLAY`, `PULSE_*`, `XDG_RUNTIME_DIR` and D-Bus are not passed on, so the
  real audio server is never touched.

## The cells

The reply is 3423's: "Welcome!" alone, then three sentences (about 17 s). The person's lines are Kokoro's (a synthetic voice, as 3423):
**Stop.**, **Wait.** and **Mario, use staging.** (several words, none of them the reply's, no stop word), each cutting in **1 s** (the
browser's canceller has not settled) and **5.5 s** (well into the reply) after the reply's first sound.

| Cell                                        | Runs | Counts                                                                                                |
| ------------------------------------------- | ---- | ----------------------------------------------------------------------------------------------------- |
| `echo`                                      | N    | the reply on its own: false pauses, false cuts, echo turns sent (target 0)                            |
| `stop@1s`, `stop@5.5s`, `wait@…`, `multi@…` | N    | as above before the person speaks, then missed barge-ins and the times                                |
| `sw-echo`                                   | N    | the **stop-words reply** on its own: its own "stop" and "wait" never pause or cut it                  |
| `sw-stop@5.5s`, `sw-wait@5.5s`              | N    | the same reply, a person's **Stop.** / **Wait.** at 5.5 s over a sentence that says neither: missed 0 |
| `line-stop@5.5s`, `line-sw-stop@9s`         | N    | **Stop.** over a ONE-line reply still playing (none / stop-words): missed 0 (**unjudged**, see below) |
| `line-sw-echo`                              | N    | the one-line stop-words reply alone: its own "stop" never cuts it                                     |
| `load-…`                                    | N    | the three `line-…` cells **under CPU load**                                                           |

The **stop-words reply** is a story whose second and third sentences say "stop" and "wait" ("Mia told her dog to stop at the gate and wait.
The dog would stop, then wait, …"). At 5.5 s the reply is past them: through the loop its "wait," hands over to its next word 0.22-0.35 s
before the person's first sound (three runs, two browsers), so this cell is also the closest a person's word comes to the reply's own. A turn
with a stop word is the reply's own echo only if EVERY word of it but a hesitation is, in order, among the words the reply was audibly
saying from 0.2 s before the turn's start to its last loud unit (the word clock's audible place, stamped at each microphone unit's capture:
`barge-wiring.ts`). A "stop" anywhere else in the reply's text decides nothing. Before that rule the page ignored a person's "Stop."
(2 of 3 runs) and "Wait." (1 of 3) over this reply.

**The reply voice is made before the runs.** On this box Kokoro makes sound about 2.7 times slower than real time, so the page used
to play a reply's first piece ("Welcome!", or a one-line reply's first 12 words) and then wait in silence: at 5.5 s no reply was
playing, and every `stop@…` cell's "Stop." went to the ferret as ordinary words. Every piece of every reply is now made once before
the runs and served from memory, so the reply plays on as it would from a faster machine (each run prints `pieces made late`, 0 when
it does). The `line-…` and `load-…` cells have no baseline entry yet: they are printed and never fail the gate (see the PR that added
them for why).

The **load** cells spin busy-loop children (at most 8, `FY_VOICE_AEC_LOAD`) for the whole run, under the CPU load rules below. On a busy machine the speech engine's interim decodes come late or not at all, so a bare **Stop.** must cut
the reply on the turn's FINAL words. Before the stop-during-reply fix the machine dropped a bare stop over the reply without ever
sending those words, so it was cut only when an interim "Stop" landed in time (the owner's preview: 9 of 10 missed).

**CPU load rules** (`load.ts`; they exist because two rigs once ran 16 loops each, the box reached load 94 on 32 cores, and 14 loops of a
killed rig ran on for hours after its worktree was deleted):

1. **At most 8 loops**, each under `nice -n 19`. `FY_VOICE_AEC_LOAD` defaults to 8 and is clamped to 1..8 (a bigger number, `0` or text is not an error: it
   becomes 8, 1 or 8).
2. **The loops are children of the rig and die with it.** They are never detached. The rig stops them on `exit` (also after an uncaught error), SIGINT, SIGTERM
   and SIGHUP, and each loop also leaves **by itself**: it works in 200 ms slices and exits when its parent is no longer the rig that started it, so a
   rig killed with SIGKILL (which runs no handler) leaves nothing running for more than a slice.
3. **One loaded rig at a time on the box.** Before a `load-*` cell starts its loops the rig takes an exclusive lock file
   (`fy-voice-aec-load.lock` in `$XDG_RUNTIME_DIR`, else the temp directory; created exclusively, holding the rig's pid) and frees it when the cell's loops stop.
   A second loaded cell, in any worktree, prints `load: another loaded rig (pid N) holds …; waiting` and waits instead of adding load. A lock whose
   pid is gone is stale and is taken over. **Quiet cells never touch the lock**, so they are not held up by it (a quiet cell still measures a box that another rig is loading:
   do not compare it with a run made on a quiet one).

Never start a loaded cell by hand to "test" these rules, and never stop loops by name (`pkill`): a loop is stopped by its handle, or it stops itself.

Every run is a **fresh Chrome profile**; the runs go round the cells (run 1 of every cell, then run 2 …), so a drifting box hits every
cell alike. A `control` run (a person alone, no reply) is made once to read the rig's own constant.

## What is counted

| Column                 | Meaning                                                                                                                                                                                                                                                                   |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| False pauses           | the player paused (the output context `suspend()`ed) while the reply played and before the person's first sound: the echo's doing                                                                                                                                         |
| False cuts             | a `hush` carrying a `cut` (the reply stopped for "the person") before the person's first sound                                                                                                                                                                            |
| Echo turns sent        | messages the machine sent the ferret before the person spoke: the reply's own sound heard as a turn                                                                                                                                                                       |
| Reply heard on speaker | seconds the PRIVATE SPEAKER's monitor (`parec`) was audible (100 ms windows at RMS >= 0.005) over the seconds of reply the page scheduled, from the reply's first sound to the person's first sound if there is one: proof the reply was really heard, not only scheduled |
| Echo (dBFS)            | mean level of what the phone sent up (after Chrome's AEC, the page's canceller and Opus) before the person spoke; `echoFirst3sDb` is in `raw.json`                                                                                                                        |
| Missed (no pause)      | the person spoke and no pause came within 4 s                                                                                                                                                                                                                             |
| Missed (no cut)        | the person spoke and the reply was not cut within 6 s                                                                                                                                                                                                                     |
| Time to pause / cut    | ms from the person's first sound to the first pause / the first cut                                                                                                                                                                                                       |

Only the `echo` row's level is comparable across runs: in a person's cell it is the level BEFORE the person spoke, which is the browser's first
second (about -23 dBFS, the canceller has not converged) for a 1 s cut-in and the first 5.5 s (about -30) for the late one.

A pause is the player's `suspend()`, a cut is the cut `hush`; **a stop word that only pauses and resumes shows as "no cut"**, which is the
product's behaviour today for a lone stop word (3423 changes it).

## The rules of the gate

- **The reply alone**: no pause, no cut, no echo turn (flat 0), **and the reply was really heard**: in the `echo` cell the private speaker's
  monitor must be audible for at least half of the reply the page scheduled (`MIN_HEARD_SHARE`), on every run. A muted or silent reply (a muted
  element, a dead sink) is only _scheduled_; it cannot echo, so it **fails** instead of passing on zeros. The gate's own test mutes the
  reply (`runRig({ muteReply: true })`) and expects exactly that failure.
- **A person**: a missed barge-in fails on any run. Time to pause / to cut is judged on the **median of at least 3 timed runs** against the
  **slowest run the baseline saw + 300 ms** (`baseline.json` keeps each cell's median and its `[fastest, slowest]` range): one slow run
  of normal variance never fails a cell, a regression (every run later) does. With fewer than 3 runs the times are printed, named as
  "not judged", and only the misses count.

## What this does NOT measure (declared gaps)

- **A perfect digital loop**: no room, no speaker distortion, no noise, no delay jitter. A real room is worse. This gate catches
  regressions in the digital path, not field echo.
- **Not Android or iOS**: their platform echo cancellers and the output-before-mic ordering need a phone. It is Chrome on Linux.
- **The person is a synthetic voice** (Kokoro), and `paplay`'s start has a small unknown latency: the time to pause is counted from
  the person's **nominal** first sound (`paplay` spawn + the clip's own lead). The `control` line prints how long a lone sound takes to reach
  the phone's uplink (about 120 ms): read pause times as "nominal first sound to the pause", the same offset in every run.
- **Timing is real time on a real box**: a loaded machine moves every number; compare runs made on a quiet one, several times.
- The page's `Opus` and the link are the cold link class's, over loopback.

## CI

**Manual only.** `Realworld` runs `scripts/ci/test.sh realworld` under `scripts/test/swept.sh`, which removes every `FY_*` variable it
does not set itself, so the opt-in cannot be switched on from the workflow without editing that script; the nightly image also
carries no PulseAudio (it would be one line in `nix/env.nix`, no sudo) and downloads no 1.7 GB of models. A runner **could** do it
without sudo (PulseAudio from nix in user mode, Xvfb is already in the shell), but that touches the shared nix env, the workflow and the
sweep script: left for when the gate has earned a nightly slot. Until then run it before and after any change to the paths above, and put
the table in the PR.

## Files

`score.ts` (pure counts, the table, the baseline compare) · `audio-loop.ts` (private PulseAudio, Xvfb, the person) · `probe.ts` + `scene.tsx`
(the page's extra stamps; the scene is the voice rig's) · `rig.ts` (the run loop and results) · `baseline.json` (the committed numbers a
change must not be worse than) · `../aec-rig.realworld.test.ts` (the gate).
