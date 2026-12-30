/**
 * WHERE THE BUILD PUT EVERY ON-DEVICE ENGINE'S WORKER AND BINARY — the only module of the Voice app half that
 * names a bundler query (`?worker&url`, `?url`), so a suite never imports it and the rest of the half stays plain
 * TypeScript. Today's PWA bound the same URLs in `src/main.tsx` and passed them down through `App`; 5.0's shell
 * holds no feature, so Voice binds its own here and hands them to its voice store (`index.ts` → `surfaces.tsx`).
 *
 * Each worker is a MODULE worker built to `/assets/<engine>-worker-<hash>.js` (`vite.config.ts` › `worker`; the
 * `fy-worker` Trusted Types policy accepts exactly that shape), and each binary is emitted under `/assets/` and
 * fetched only by an Install.
 */

import googleRuntimeUrl from '@mediapipe/tasks-audio/audio_wasm_module_internal.wasm?url';
import sherpaRuntimeUrl from 'sherpa-runtime-wasm?url';
import tinyRuntimeUrl from 'tinyasr-runtime-wasm?url';
import type { SpeechAssets } from './lib/stt/on-device-voices.ts';
import googleWorkerUrl from './worker/google-worker.ts?worker&url';
import sherpaWorkerUrl from './worker/sherpa-worker.ts?worker&url';
import tinyWorkerUrl from './worker/tiny-worker.ts?worker&url';

/** The URLs the bundler gave this build's speech workers and WebAssembly binaries. */
export const speechAssets: SpeechAssets = {
  sherpa: { workerUrl: sherpaWorkerUrl, runtimeUrl: sherpaRuntimeUrl },
  google: { workerUrl: googleWorkerUrl, runtimeUrl: googleRuntimeUrl },
  tiny: { workerUrl: tinyWorkerUrl, runtimeUrl: tinyRuntimeUrl },
};
