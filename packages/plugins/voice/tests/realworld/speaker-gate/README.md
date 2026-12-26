# Speaker-lock gate

An **opt-in gate** that measures the speaker lock (voice mode locks onto whoever pressed Talk; other voices and a TV are not sent as that
person's turn) on real voices, in real time, with the real engines. It exists so the matcher's constants
(`daemon/lib/speaker/thresholds.ts`) are set from numbers, and so a change to the matcher, the embedder or the stream is judged by the same
table every time. It is **manual** like the [AEC rig](../aec-rig/README.md) (it needs about 1.7 GB of voice models, and the real-sound tier
needs PulseAudio, Xvfb and Chrome); nothing here runs in CI by itself.

## Clips: nothing is committed

No audio is in the repository. The gate reads a **clip folder** named by `FY_SPEAKER_CLIPS` and skips with one sentence when it is absent.
`prepare-clips.sh` makes it:

```sh
packages/plugins/voice/tests/realworld/speaker-gate/prepare-clips.sh /some/folder   # downloads ~125 MB, needs ffmpeg + curl
```

It downloads LibriSpeech `dev-clean-2` (26 speakers, about 2 hours) and decodes every utterance to 16 kHz mono float32le raw files under
`people/<speaker>/`.

**Attribution (CC BY 4.0).** The voices are from LibriSpeech: V. Panayotov, G. Chen, D. Povey, S. Khudanpur, _LibriSpeech: an ASR corpus
based on public domain audio books_, ICASSP 2015 (<https://www.openslr.org/12>, mini set <https://www.openslr.org/31>), licensed
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The decoded files are a derivative (resampled, converted to raw floats, cut and
mixed by the gate); they are made on the machine that runs the gate and are not redistributed. The speaker model is NVIDIA TitaNet-small
(see the speaker catalog's notice).

## Run it

Four test files, all opt-in, all skipping with a sentence when something is missing:

| File                                   | Switch              | Tier                                                         |
| -------------------------------------- | ------------------- | ------------------------------------------------------------ |
| `speaker-gate.realworld.test.ts`       | `FY_SPEAKER_GATE=1` | Stream: real `VoiceStream` + engines, no browser (items 1-5) |
| `speaker-gate-rig.realworld.test.ts`   | `FY_SPEAKER_RIG=1`  | Real sound: Chrome + AEC + the OS loop (items 3-5)           |
| `speaker-gate-barge.realworld.test.ts` | `FY_SPEAKER_RIG=1`  | Real sound: barge-in with the lock (item 6)                  |
| `speaker-gate-pure.realworld.test.ts`  | none (always runs)  | The gate's own arithmetic                                    |

```sh
FY_SPEAKER_GATE=1 FY_SPEAKER_CLIPS=<clip folder> \
FY_NATIVE_LD=<folder holding libstdc++.so.6> \
FY_VOICE_ENGINE_DIR=<a COPY of the speech engine folder> FY_REPLY_VOICE_DIR=<a COPY of the reply voice folder> \
bun test --config=bunfig.realworld.toml packages/plugins/voice/tests/realworld/speaker-gate.realworld.test.ts
```

**Never point the engine folders at an installed machine's `state/voice/models/`.** The engines install and repair their folders: a run that
cannot load the native library (a missing `FY_NATIVE_LD`; `LD_LIBRARY_PATH` does not reach the voice host's child) falls back to WebAssembly and
deletes the native files it could not load. Use copies.

| Variable                         | Default                  | Meaning                                                                                                                                                                 |
| -------------------------------- | ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FY_SPEAKER_CLIPS`               | unset                    | The clip folder (`prepare-clips.sh`)                                                                                                                                    |
| `FY_SPEAKER_MODEL`               | unset                    | A local `nemo_en_titanet_small.onnx` (its hash is still checked); else the embedder fetches it                                                                          |
| `FY_SPEAKER_DIR`                 | a fresh temp folder      | Keeps the model between runs (as `titanet-small`)                                                                                                                       |
| `FY_SPEAKER_GATE_CELLS`          | all                      | `scores,windows,replay,explain,stage2,drops,calls,tv,tvfirst,reply,latency` (rig: `tv,tvfirst,latency`; barge: `aec,other`, add `stop` for gate 6d, `reply` for gate 7) |
| `FY_SPEAKER_GATE_TVFIRST_OWNERS` | `1`                      | Owners the TV-first cell runs for (each with a continuous and a podcast TV)                                                                                             |
| `FY_SPEAKER_PHRASES`             | unset                    | (reply) a JSON file that keeps what the engine heard in each cut phrase between runs, so a phrase is read once                                                          |
| `FY_SPEAKER_REPLY_OWNERS`        | all                      | (reply) how many of the owners the reply cell uses (the 3 synthetic owners always run)                                                                                  |
| `FY_SPEAKER_BARGE_KINDS`         | both                     | (barge) `other-over-reply`, `owner-stop`                                                                                                                                |
| `FY_VOICE_AEC_RUNS`              | `3`                      | (barge) runs per cell and lock mode                                                                                                                                     |
| `FY_SPEAKER_STOP_PAIRS`          | `10`                     | (barge, cell `stop`) interleaved lock ON / OFF pairs for the owner's "Stop." latency (gate 6d)                                                                          |
| `FY_SPEAKER_GATE_OWNERS`         | `6`                      | Owner speakers for the calls (at least 5)                                                                                                                               |
| `FY_SPEAKER_GATE_PARALLEL`       | `3`                      | Calls at once on the stream tier (latency always runs one at a time)                                                                                                    |
| `FY_SPEAKER_GATE_TV_DB`          | `12`                     | How far below the person the TV plays (10-15 dB is "room level")                                                                                                        |
| `FY_SPEAKER_GATE_OUT`            | `<tmp>/speaker-gate/...` | Where `results.md` / `results.json` go                                                                                                                                  |
| `FY_VOICE_AEC_PULSE_DIR`         | PATH                     | (rig) the folder of `pulseaudio`, `paplay`, `parec`                                                                                                                     |

## What is measured

Every call is **one rendered track** built from a seed (`scenario.ts`), so the ground truth (who speaks when) is exact. Each voice goes
through its own room before the mix: the owner close with a little reverb, a second person further away, a TV band-limited by its small
speaker with a long reverb tail, plus room hiss. Levels are active-speech dBFS: owner -23, second person -24, TV owner minus 10-15.

| #   | Cell                                              | Question                                                                                                                                                                                                                                                               | Target                                                                                              |
| --- | ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| 1   | `calls`                                           | The owner (>= 5 speakers, one call each: Talk, a long opening, then 22 utterances of 1-8 s and 10 under a second, a second person in between): how often is the owner's turn dropped by the lock?                                                                      | < 2% of utterances >= 1 s                                                                           |
| 2   | `calls`                                           | The second person (12 utterances per call): how often is it sent as the owner's turn?                                                                                                                                                                                  | < 5%                                                                                                |
| 3   | `tv`                                              | A TV (podcast-like run of other voices, a music bed in one run) at room level for 80 s while the owner speaks now and then: TV turns sent                                                                                                                              | 0 in each of 3 runs                                                                                 |
| 4   | `tvfirst`                                         | The TV is already talking when Talk is pressed; the owner speaks; the question opens; answer `me`: what happens at each step                                                                                                                                           | asked, `me` answered, lock `learning` then `locked`, owner sent after it (TV after it: report only) |
| 5   | `latency`                                         | Speech end to send, lock ON against lock OFF, the same utterances in the same call, paired                                                                                                                                                                             | < 50 ms added (median)                                                                              |
| 7   | `reply` (and barge cell `reply`, real sound)      | The reply is PLAYING while the owner talks over it ("yes do it", "no the other one", a bare "Stop."), a TV or another voice talks over it (continuous and short phrases), or both: owner phrases wrongly dropped, other voice / TV sent as a turn, stop-and-wait count | owner dropped < 2%; other voice sent < 5%; TV turns sent 0                                          |
| -   | `scores`                                          | Cosine of every voice against the voiceprint at 0.6, 1, 1.5, 2.5 and 4 s, enrolled on 3, 4 and 6 s                                                                                                                                                                     | (data for the thresholds)                                                                           |
| -   | `windows`, `replay`, `explain`, `stage2`, `drops` | The product's own matcher, window embedding and stage 2 replayed on the scenarios with candidate thresholds; why each wrong verdict happened; the stage-2 and grace variants                                                                                           | (data for the thresholds)                                                                           |
| 6   | barge (`speaker-gate-barge`)                      | The owner's "Stop." over the reply, and another voice over it, lock ON against OFF; the 3447 cells with the lock on (see below)                                                                                                                                        | another voice never cuts the reply; the owner's stop does                                           |
| 6d  | barge cell `stop`                                 | The owner's "Stop." over the reply, lock ON against OFF, `FY_SPEAKER_STOP_PAIRS` interleaved pairs: median ms to cut                                                                                                                                                   | every ON run cuts; ON minus OFF < 50 ms (median)                                                    |
| -   | `tvfirst` extras                                  | Per window after `me`: cosine to the thrown print, level over the thrown voice, which rule turned an owner window away, a candidate re-learn rule table                                                                                                                | (data for the re-learn rule)                                                                        |

How a turn is scored: the machine says the unit each turn began in (`began`) and how it ended (`last`: `sent`, or `dropped` with a code). A
scenario segment belongs to the turn that was open over it (a turn runs from its first unit to the next turn's). `other_speaker` and
`speaker_unsure` are the lock's drops; `no_words` and the like are not, and are counted apart. A **TV turn sent** is a sent turn in which TV
speech outweighs the owner's and the second person's together; a sent turn with owner speech and 0.4 s of TV or more is a _mixed_ turn (counted
apart: it is the owner's turn with TV words in it).

## What this does NOT measure (declared gaps)

- **LibriSpeech is read speech**, close-microphone, clean, American-English audiobooks. It is a fair proxy for separation between voices, not for
  accents, shouting, a cold, or a phone held away. Kokoro's own voices are used as owners only in the `reply` cell (three synthetic owners), because LibriSpeech has almost no "yes / no" phrases and no bare "Stop.".
- **The `reply` cell on the stream tier has no echo and no page.** The microphone track carries none of the reply (a perfect echo canceller), so the real-sound tier owns the echo; "stops cut" is the verdict the page would have read (`earlyVerdict` not `other`), not a measured cut. Another voice's "Stop." is the Kokoro voice resampled (0.75 and 1.3), and the owner's phrases are the recorded speaker's own pause-cut phrases (a bare "Stop." and "yes / no" answers are rare in LibriSpeech, so the synthetic owners carry them).
- **The room is synthetic** (exponential-decay reverb, a band-limited TV, hiss): not a measured room. The real-sound tier adds Chrome's AEC,
  AGC and noise suppression over a perfect digital loop (no speaker distortion, no acoustic path), exactly as the AEC rig does.
- **The TV is more LibriSpeech**: read speech with short gaps, not a real broadcast with laughter, applause and music under the voice. A tone-pad
  music bed stands in for music.
- **Real-time and wall-clock numbers move with the box**: latency is the paired difference between two calls of the same clips run back to
  back in alternating order, which cancels a drifting box but not a noisy one.
- The `replay` tier makes one turn of each segment; the live stream merges utterances less than its turn-end pause apart.

## Reading a run

- **Run validity.** `results.md` says the load average at the start and end and how many turns the engine could not keep up with
  (`engine_*`). A run with any is **not evidence**: the voice engine decodes in real time and a busy box (other sessions) fails turns that
  have nothing to do with the lock. Run again when the box is quiet, or with fewer calls at once (`FY_SPEAKER_GATE_PARALLEL`).
- **Results are written every 30 s**, so a call that dies late keeps the earlier cells' numbers.
- **The 3447 AEC cells with the lock on** (`FY_SPEAKER_GATE_CELLS=aec` of the barge file) need the rig's two small additions (`streamParts` on
  `RigOptions`, an extra-parts argument on `startBridge`). They are a **weak test** of the lock: those cells have no owner speech before the
  reply, and the reply's echo is never enrolled (a window inside the reply's sound or its 2 s echo tail teaches the lock nothing), so the lock
  stays `learning` until a window clear of the reply, and the cells then measure a lock that has not locked. The scripted cells (the owner's opening, then the reply, then a voice at 5.5 s into it) are the
  fair test and are the default.
- **Through Chrome the paired latency is not trustworthy** (the page's uplink is aligned to the track by loudness; each utterance is aligned on
  its own, but a 40 ms unit of error is still the size of the quantity): read the unpaired medians there. The rig tier therefore reports the paired number and does not fail on it.
## THROWAWAY (the row R measurement; never merged)

This tree is the product tip with the test files of the `reply` cell and three throwaway changes, for ONE measurement of a looser set
of bars ("row R") against today's ("Normal"):

- `FY_SPEAKER_LEVEL` (`loose`, `normal` or `strict`; empty sends none, so the stream judges with the Normal bars) names the level the
  start record asks for (`call-run.ts`).
- `daemon/lib/speaker/levels.ts`: with `FY_SPEAKER_ROW_R=1` the `loose` level is row R (meScore .36, otherScore .26, loneScore .30,
  shortStrongScore .40, stageTwoMidScore .35, stageTwoLongScore .42; every other bar, `bareStopScore` included, stays `normal`'s).
- `daemon/lib/stream/speaker-gate.ts`: the lone bar of the barge-in verdict is the lock's own, and the stream logs the bars its lock began
  with (numbers only).

`rowr.ts` sums what the cells already give (nothing is scored a second time or another way) and prints `[rowr]` lines; run alone
(`bun packages/plugins/voice/tests/realworld/speaker-gate/rowr.ts`) it checks its own sums.

```sh
FY_SPEAKER_GATE=1 FY_SPEAKER_CLIPS=<clip folder> FY_NATIVE_LD=<libstdc++ folder> \
FY_VOICE_ENGINE_DIR=<a COPY of the speech engine folder> FY_REPLY_VOICE_DIR=<a COPY of the reply voice folder> \
FY_SPEAKER_GATE_CELLS=reply FY_SPEAKER_LEVEL=loose FY_SPEAKER_ROW_R=1 \
bun test --config=bunfig.realworld.toml packages/plugins/voice/tests/realworld/speaker-gate.realworld.test.ts
```
