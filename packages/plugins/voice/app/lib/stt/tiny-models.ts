/**
 * THE TINYASR MODELS — a small speech model that runs on a WebAssembly build of its own source, pinned file by
 * file. Listed in the catalog (`model-catalog.ts`); run by the TinyASR worker (`app/worker/tiny-worker.ts`).
 *
 * THREE PACKS, ONE CARD. The maker ships one model file per group of languages (`tiny-packs.ts` names them); each
 * pack is its own catalog entry and its own download, because a device needs only the pack of the language it
 * speaks. Every bundle is that pack's gzipped model plus the small gzipped voice-activity model, both from the
 * maker's Hugging Face repository at one commit (like every other model), pinned by size and SHA-256.
 *
 * THE RUNTIME is the maker's source built to WebAssembly by this project's own build (one file, about 1 MB), never a
 * stranger's binary: it is emitted under `/assets/` beside the app and fetched only by an Install, and it is shared by
 * the three packs. Every browser runs the one file.
 *
 * THE PINS stand in {@link TINYASR_PINS}, from the pinned commit and from the build that makes the WebAssembly; every one is
 * filled, and `validateModelCatalog` holds the catalog to its pinning rules.
 */

import type { OnDeviceModelBase, SpeechRuntime } from './model-catalog.ts';
import { TINY_PACKS, type TinyPack, type TinyPackId } from './tiny-packs.ts';

/** The maker's repository on Hugging Face and the one commit every model file below is pinned at, like every other model. */
export const TINYASR_REPOSITORY = 'TelegramMessenger/TinyASR';
export const TINYASR_REVISION = '0b8ad96c026b90e3d47e20fa2b3d7b0c87a68239';

/** The maker's source repository and the commit the WebAssembly is built from (`native/tinyasr/`). */
export const TINYASR_SOURCE_REPOSITORY = 'dkaraush/tinyasr';
export const TINYASR_SOURCE_REVISION = 'c2e03f26442ab2e4b9e14c3919a85eede2f86d84';

/**
 * EVERY PIN THAT IS NOT A SIZE, in one place: the SHA-256 of each pack and of the voice-activity file (of the gzipped
 * files as they lie at the pinned commit), and the size, SHA-256 and licence of the WebAssembly this project builds
 * (`packages/plugins/voice/native/tinyasr/`, built twice on two machines to the same bytes).
 */
export const TINYASR_PINS = {
  /** The voice-activity model, `models/silero_vad.onnx.gz` (gzipped, as it lies at the pinned commit). */
  vadSha256: '4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13',
  /** Each pack's `models/<file>.tzf.gz` (gzipped, as it lies at the pinned commit). */
  packSha256: {
    'tinyasr-en-ru-uk': '5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53',
    'tinyasr-en-es-it-pt': '7f2dcfcf16abd076769291aff538afa48ae08697c1ec69b90c7b9896f28b2e20',
    'tinyasr-fr-de': 'bad824503ae2250abab9004e36e863746e540209e01200a2294314e185a6b226',
  } satisfies Record<TinyPackId, string>,
  /** The WebAssembly built from the pinned source. */
  wasmBytes: 860_951,
  wasmSha256: '37566eb970751d96d0706271a816bc799459a8a305d5735da23f58f11573d841',
  /** The licence the maker publishes the source and the models under; the training-data credit is `TINYASR_NOTICE`. */
  licence: 'Apache-2.0',
};

/**
 * THE CREDIT AND LICENCES OF TINYASR, behind the card's (i) with its addresses as links. Their README (License section, at the
 * pinned source) says: the source and the model files are Apache 2.0; the models were trained primarily on YODAS v3 (ESPnet,
 * CC BY 3.0), Creative Commons-licensed YouTube audio, whose page names the single sources; voice activity detection is Silero VAD
 * (MIT). "Primarily" is theirs: they do not say what the rest was. They ship no NOTICE file.
 */
export const TINYASR_NOTICE =
  'TinyASR by its authors (https://github.com/dkaraush/tinyasr, models from https://huggingface.co/TelegramMessenger/TinyASR), ' +
  'Apache License 2.0 (https://www.apache.org/licenses/LICENSE-2.0). Trained primarily on YODAS v3 by ESPnet ' +
  '(https://huggingface.co/datasets/espnet/yodas3), CC BY 3.0 (https://creativecommons.org/licenses/by/3.0/), ' +
  'Creative Commons-licensed YouTube audio; its page names the single sources. Finds speech with Silero VAD ' +
  '(https://github.com/snakers4/silero-vad), MIT.';

/** Gzipped sizes at the pinned commit, as they lie there. */
const PACK_BYTES: Readonly<Record<TinyPackId, number>> = {
  'tinyasr-en-ru-uk': 33_400_935,
  'tinyasr-en-es-it-pt': 32_201_841,
  'tinyasr-fr-de': 32_274_593,
};
const VAD_BYTES = 1_936_861;

export const TINYASR_RUNTIME_VERSION = TINYASR_SOURCE_REVISION.slice(0, 7);

/** The one WebAssembly file, built from the pinned source. */
export const TINYASR_RUNTIME: SpeechRuntime = {
  id: 'tinyasr-wasm',
  label: `TinyASR WebAssembly (${TINYASR_RUNTIME_VERSION})`,
  version: TINYASR_RUNTIME_VERSION,
  licence: TINYASR_PINS.licence,
  file: { role: 'runtime', label: 'Speech runtime', bytes: TINYASR_PINS.wasmBytes, sha256: TINYASR_PINS.wasmSha256 },
  shared: { cache: 'fy:voice:runtime-tinyasr', keyRoot: '/fy-stt/runtime/tinyasr' },
};

export interface TinyCatalogModel extends OnDeviceModelBase {
  readonly id: TinyPackId;
  readonly runtime: 'tinyasr-wasm';
  /** The pack: which languages its one model file speaks. */
  readonly pack: TinyPack;
}

const pinned = (path: string): string =>
  `https://huggingface.co/${TINYASR_REPOSITORY}/resolve/${TINYASR_REVISION}/${path}`;

const modelOf = (pack: TinyPack): TinyCatalogModel => ({
  id: pack.id,
  pack,
  label: `TinyASR (${pack.languages.join(', ')})`,
  shortName: 'TinyASR',
  family: 'tinyasr',
  licence: TINYASR_PINS.licence,
  languages: pack.languages,
  runtime: 'tinyasr-wasm',
  streaming: false,
  source: { repository: TINYASR_REPOSITORY, revision: TINYASR_REVISION },
  files: [
    {
      role: 'asr',
      label: 'Speech model',
      url: pinned(`models/${pack.file}.tzf.gz`),
      bytes: PACK_BYTES[pack.id],
      sha256: TINYASR_PINS.packSha256[pack.id],
    },
    {
      role: 'vad',
      label: 'Voice finder',
      url: pinned('models/silero_vad.onnx.gz'),
      bytes: VAD_BYTES,
      sha256: TINYASR_PINS.vadSha256,
    },
  ],
  cache: `fy:voice:${pack.id}`,
  keyRoot: `/fy-stt/${pack.id}`,
  versionLabel: `TinyASR ${pack.file} · ${TINYASR_RUNTIME_VERSION}`,
  notice: TINYASR_NOTICE,
  summary: `Small download, faster on a weak phone. Makes more mistakes and often misses short words. Hears one language at a time (${pack.languages.join(', ')}). Words appear after Stop.`,
});

/** One catalog entry per pack, in pack order. */
export const TINY_MODELS: readonly TinyCatalogModel[] = TINY_PACKS.map(modelOf);
