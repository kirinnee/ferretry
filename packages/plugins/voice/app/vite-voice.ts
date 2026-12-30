import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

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
 * The TinyASR WebAssembly program this project builds from the maker's pinned source (`lib/stt/tiny-models.ts`), kept as a
 * finished file in this package (`native/tinyasr/web/`, with its build script and licence) and emitted under `/assets/` like the sherpa binary, fetched only by an Install.
 */
const TINYASR_WASM = join(dirname(fileURLToPath(import.meta.url)), '..', 'native', 'tinyasr', 'web', 'tinyasr.wasm');

/** A module id that asks for a `.wasm` file's bytes (`import bytes from 'x.wasm?bytes'`). */
const WASM_BYTES = /\.wasm\?bytes$/u;

/**
 * `<file>.wasm?bytes` is the file's bytes written into the module as base64 and decoded where the module runs. libopus's Emscripten
 * loader makes its instance synchronously from bytes it is given, and the worker may spell no request of its own, so the bytes ride
 * in the worker's script (hashed into the signed release with it) instead of being fetched.
 */
const wasmBytes = {
  name: 'fy-wasm-bytes',
  enforce: 'pre' as const,
  async load(id: string): Promise<string | undefined> {
    if (!WASM_BYTES.test(id)) return undefined;
    const bytes = await readFile(id.slice(0, -'?bytes'.length));
    return `export default Uint8Array.from(atob(${JSON.stringify(bytes.toString('base64'))}), c => c.charCodeAt(0));`;
  },
};

/**
 * WHAT THE SHELL'S VITE CONFIG TAKES FROM VOICE (the part of today's PWA `vite.config.ts` that was about speech):
 *
 *   - `worker`: a MODULE worker, which the sherpa, Google, TinyASR and Opus workers are built as. Workers are bundled by a build
 *     of their own, so a transform one of them needs is named HERE (`plugins`): {@link wasmBytes}, for the Opus worker.
 *   - `alias`: the sherpa pair names the loader and binary {@link SHERPA_DIST} holds; TinyASR's is the one file {@link TINYASR_WASM}.
 */
export const voiceBuild = {
  worker: { format: 'es' as const, plugins: () => [wasmBytes] },
  alias: [
    { find: /^sherpa-glue$/u, replacement: join(SHERPA_DIST, 'asr-B3QtWJoU.js') },
    { find: /^sherpa-runtime-wasm/u, replacement: join(SHERPA_DIST, 'prebuilt', 'asr.wasm') },
    { find: /^tinyasr-runtime-wasm/u, replacement: TINYASR_WASM },
  ],
};
