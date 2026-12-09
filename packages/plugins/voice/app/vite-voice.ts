import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

/**
 * What this app half's build needs from the app shell's Vite config: module speech workers, and the
 * resolutions its speech workers import by name. A plugin's `build.ts` is not a thing 5.0 has yet, so the shell's single
 * Vite config spreads {@link voiceBuild} into its own `worker` and `resolve.alias`.
 */

/**
 * `@sherpaw/asr`'s own files the sherpa worker needs and its exports map does not name: the Emscripten loader, which
 * takes the WebAssembly binary as bytes, and the binary itself, emitted under `/assets/` and fetched only by an Install
 * (`lib/stt/sherpa-models.ts`). Both are files of the exact version `package.json` pins; a version bump that renames
 * the loader fails this build. Resolved from THIS package, which owns the dependency.
 */
const SHERPA_DIST = dirname(createRequire(import.meta.url).resolve('@sherpaw/asr'));

/**
 * WHAT THE SHELL'S VITE CONFIG TAKES FROM VOICE (the part of today's PWA `vite.config.ts` that was about speech):
 *
 *   - `worker`: a MODULE worker, which the sherpa and Google speech workers are built as. Workers are bundled by a build
 *     of their own, so a transform one of them needs would be named HERE (`plugins`); none needs one today.
 *   - `alias`: the sherpa pair names the loader and binary {@link SHERPA_DIST} holds.
 */
export const voiceBuild = {
  worker: { format: 'es' as const, plugins: (): never[] => [] },
  alias: [
    { find: /^sherpa-glue$/u, replacement: join(SHERPA_DIST, 'asr-B3QtWJoU.js') },
    { find: /^sherpa-runtime-wasm/u, replacement: join(SHERPA_DIST, 'prebuilt', 'asr.wasm') },
  ],
};
