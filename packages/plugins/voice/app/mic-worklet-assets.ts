/**
 * WHERE THE BUILD PUT THE MICROPHONE'S AUDIO WORKLET — like `opus-assets.ts`, one of the only modules of the Voice app half that names
 * a bundler query (`?worker&url`), so a suite never imports it. Built to `/assets/mic-worklet-<hash>.js` (`vite.config.ts` › `worker`).
 */
import micWorkletUrl from './worker/mic-worklet.ts?worker&url';

export { micWorkletUrl };
