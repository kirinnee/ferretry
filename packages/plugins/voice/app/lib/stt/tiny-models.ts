/**
 * THE TINYASR MODELS — a small speech model that runs on a WebAssembly build of its own source, pinned file by
 * file. Listed in the catalog (`model-catalog.ts`); run by the TinyASR worker (`app/worker/tiny-worker.ts`).
 *
 * THREE PACKS, ONE CARD. The maker ships one model file per group of languages (`tiny-packs.ts` names them); each
 * pack is its own catalog entry and its own download, because a device needs only the pack of the language it
 * speaks. Every bundle is that pack's gzipped model plus the small gzipped voice-activity model, both from the
 * maker's repository at one commit, pinned by size and SHA-256 like any other model file.
 *
 * THE RUNTIME is the maker's source built to WebAssembly by this project's own build (one file, about 1 MB), never a
 * stranger's binary: it is emitted under `/assets/` beside the app and fetched only by an Install, and it is shared by
 * the three packs. A second build for browsers with relaxed SIMD can take over by setting {@link TINYASR_RUNTIME_RELAXED}
 * and the build's second URL (`speech-assets.ts`); until then every browser runs the one file.
 *
 * PINS NOT KNOWN YET. A value marked {@link PIN_PENDING} is a placeholder the catalog validator reports
 * (`validateModelCatalog`), so a build with one cannot pass the catalog rows; fill them from the pinned commit and from
 * the build that makes the WebAssembly.
 */

import type { OnDeviceModelBase, SpeechRuntime } from './model-catalog.ts';
import { TINY_PACKS, type TinyPack, type TinyPackId } from './tiny-packs.ts';

/** The maker's repository and the one commit every file below is pinned at. */
export const TINYASR_REPOSITORY = 'dkaraush/tinyasr';
export const TINYASR_REVISION = 'c2e03f26442ab2e4b9e14c3919a85eede2f86d84';

/** A hash that is not known yet: 64 zeros. `validateModelCatalog` reports it unless told a suite may carry one. */
export const PENDING_SHA256 = '0'.repeat(64);

/**
 * EVERY VALUE STILL TO FILL, in one place: the SHA-256 of each pack and of the voice-activity file (from the pinned
 * commit), and the size, SHA-256, file name and licence of the WebAssembly this project builds.
 */
export const PIN_PENDING = {
  /** The voice-activity model, `models/silero_vad.onnx.gz` (size known, hash not). */
  vadSha256: PENDING_SHA256,
  /** Each pack's `models/<file>.tzf.gz` (sizes known, hashes not). */
  packSha256: {
    'tinyasr-en-ru-uk': PENDING_SHA256,
    'tinyasr-en-es-it-pt': PENDING_SHA256,
    'tinyasr-fr-de': PENDING_SHA256,
  } satisfies Record<TinyPackId, string>,
  /** The WebAssembly built from the pinned source. */
  wasmBytes: 1,
  wasmSha256: PENDING_SHA256,
  /** The licence the maker publishes the source and the models under, to be named in the small print. */
  licence: 'to be named',
};

/** Gzipped sizes at the pinned commit, as they lie there. */
const PACK_BYTES: Readonly<Record<TinyPackId, number>> = {
  'tinyasr-en-ru-uk': 33_400_935,
  'tinyasr-en-es-it-pt': 32_201_841,
  'tinyasr-fr-de': 32_274_593,
};
const VAD_BYTES = 1_936_861;

export const TINYASR_RUNTIME_VERSION = TINYASR_REVISION.slice(0, 7);

/** The one WebAssembly file, built from the pinned source. */
export const TINYASR_RUNTIME: SpeechRuntime = {
  id: 'tinyasr-wasm',
  label: `TinyASR WebAssembly (${TINYASR_RUNTIME_VERSION})`,
  version: TINYASR_RUNTIME_VERSION,
  licence: PIN_PENDING.licence,
  file: { role: 'runtime', label: 'Speech runtime', bytes: PIN_PENDING.wasmBytes, sha256: PIN_PENDING.wasmSha256 },
  shared: { cache: 'fy:voice:runtime-tinyasr', keyRoot: '/fy-stt/runtime/tinyasr' },
};

/**
 * The same program built with relaxed SIMD (faster, the same words), for a browser that has it. `null` until that build
 * exists: setting it, and giving `speech-assets.ts` its URL, is the whole switch.
 */
export const TINYASR_RUNTIME_RELAXED: SpeechRuntime | null = null;

/** The runtime a browser installs and runs: the relaxed-SIMD build where it has one and the browser can, else the plain one. */
export const tinyRuntimeFor = (relaxedSimd: boolean): SpeechRuntime =>
  relaxedSimd && TINYASR_RUNTIME_RELAXED !== null ? TINYASR_RUNTIME_RELAXED : TINYASR_RUNTIME;

export interface TinyCatalogModel extends OnDeviceModelBase {
  readonly id: TinyPackId;
  readonly runtime: 'tinyasr-wasm';
  /** The pack: which languages its one model file speaks. */
  readonly pack: TinyPack;
}

const raw = (path: string): string =>
  `https://raw.githubusercontent.com/${TINYASR_REPOSITORY}/${TINYASR_REVISION}/${path}`;

const modelOf = (pack: TinyPack): TinyCatalogModel => ({
  id: pack.id,
  pack,
  label: `TinyASR (${pack.languages.join(', ')})`,
  shortName: 'TinyASR',
  family: 'tinyasr',
  licence: PIN_PENDING.licence,
  languages: pack.languages,
  runtime: 'tinyasr-wasm',
  streaming: false,
  source: { repository: TINYASR_REPOSITORY, revision: TINYASR_REVISION, host: 'github' },
  files: [
    {
      role: 'asr',
      label: 'Speech model',
      url: raw(`models/${pack.file}.tzf.gz`),
      bytes: PACK_BYTES[pack.id],
      sha256: PIN_PENDING.packSha256[pack.id],
    },
    {
      role: 'vad',
      label: 'Voice finder',
      url: raw('models/silero_vad.onnx.gz'),
      bytes: VAD_BYTES,
      sha256: PIN_PENDING.vadSha256,
    },
  ],
  cache: `fy:voice:${pack.id}`,
  keyRoot: `/fy-stt/${pack.id}`,
  versionLabel: `TinyASR ${pack.file} · ${TINYASR_RUNTIME_VERSION}`,
  summary: `A small model: it needs less power and makes more mistakes. It hears one language at a time (${pack.languages.join(', ')}). Words appear after Stop.`,
});

/** One catalog entry per pack, in pack order. */
export const TINY_MODELS: readonly TinyCatalogModel[] = TINY_PACKS.map(modelOf);
