/**
 * WHERE THE BUILD PUT THE PHONE'S WEBASSEMBLY OPUS WORKER (V-2) — with `speech-assets.ts`, one of the only modules of the Voice app
 * half that names a bundler query (`?worker&url`), so a suite never imports it. Built to `/assets/opus-worker-<hash>.js`
 * (`vite.config.ts` › `worker`); the worker carries the pinned libopus `.wasm` inside its own script (`wasmBytes` in `vite-voice.ts`).
 */
import opusWorkerUrl from './worker/opus-worker.ts?worker&url';

export { opusWorkerUrl };
