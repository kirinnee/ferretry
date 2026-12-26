# Noise pause measure

Manual, never in CI. Runs two rules on the same clips and prints a table: false pauses per minute for each noise, and time to pause for
speech. **A** is today's loudness rule (`createBargeInDetector`); **B** is "pause only when the machine's own voice detector (Silero)
says speech began", asked every 200 ms tick with the real engine's call time.

```sh
packages/plugins/voice/tests/realworld/voice-noise-pause/prepare.sh <clip folder>   # ESC-50 noises + LibriSpeech voices; needs curl, ffmpeg
FY_NOISE_CLIPS=<clip folder> FY_VOICE_ENGINE_DIR=<a COPY of the speech engine folder> FY_NATIVE_LD=<folder with libstdc++.so.6> \
  bun packages/plugins/voice/tests/realworld/voice-noise-pause/run.ts            # FY_STT_ENGINE=wasm for the slow engine
```

What it is NOT: no room, no speaker, no echo (a reply is not playing, so rule A has no echo estimate); no link (B's numbers have no uplink or
downlink in them, A has none to add); the fan and music are made up (ESC-50 has none), the others are real recordings (ESC-50, CC BY-NC 3.0,
nothing is committed); "creak" (door) stands in for a chair, "vacuum" and "washer" for a fan.
