/**
 * THE SHERPA-ONNX MODELS — next-gen Kaldi (k2) speech models that run on the sherpa-onnx WebAssembly
 * runtime, pinned file by file. Listed in the catalog (`model-catalog.ts`); run by the sherpa worker
 * (`src/worker/sherpa-worker.ts`).
 *
 * THE RUNTIME is `@sherpaw/asr` (Apache-2.0), a WebAssembly build of sherpa-onnx with its ONNX Runtime
 * linked in, plus the JavaScript bindings for its recognizers. Its 14 MB binary is self-hosted — the
 * build emits it under `/assets/` and the signed release lists it but defers it
 * (`release-manifest.ts`), so only a device that installs a sherpa model ever downloads it — and it is
 * pinned here by size and SHA-256 like any model file. `tests/unit/stt/sherpa-models.test.ts` re-hashes
 * the installed package, so a version bump that forgets these lines fails there. It is downloaded once
 * and shared by every sherpa model (`bundle-set.ts`).
 *
 * ONE MODEL SHIPS: Parakeet TDT 110M, which decodes a whole take on Stop (V-6b cut the others).
 */

import { RESEARCH } from './research-numbers.ts';
import type { OnDeviceModelBase, SpeechRuntime } from './model-catalog.ts';

/** `@sherpaw/asr` — pinned exactly in `package.json`. */
export const SHERPA_RUNTIME_VERSION = '0.3.0';

export const SHERPA_RUNTIME: SpeechRuntime = {
  id: 'sherpa-onnx',
  label: `sherpa-onnx WebAssembly (@sherpaw/asr ${SHERPA_RUNTIME_VERSION})`,
  version: SHERPA_RUNTIME_VERSION,
  licence: 'Apache-2.0',
  file: {
    role: 'runtime',
    label: 'Speech runtime',
    bytes: 13_788_938,
    sha256: 'e0dbc36b03561a45a0e41d9da7f4974ceaf4c550cec5a9b8ea50cef84a2f4f43',
  },
  shared: { cache: 'fy:voice:runtime-sherpa', keyRoot: '/fy-stt/runtime/sherpa' },
};

/** How the worker builds a recognizer from the model's files, by role. */
type SherpaRecognizerSpec = {
  /**
   * `online-transducer` — a streaming transducer: roles `encoder`, `decoder`, `joiner`, `tokens`.
   * `offline-moonshine` — Moonshine, decoding a whole take: `preprocessor`, `encoder`,
   * `uncached-decoder`, `cached-decoder`, `tokens`.
   * `offline-nemo-transducer` — a NeMo TDT transducer decoding a whole take: `encoder`, `decoder`,
   * `joiner`, `tokens`.
   */
  readonly kind: 'online-transducer' | 'offline-moonshine' | 'offline-nemo-transducer';
};

export interface SherpaCatalogModel extends OnDeviceModelBase {
  readonly runtime: 'sherpa-onnx';
  readonly recognizer: SherpaRecognizerSpec;
  /** `upper` for a model that prints only capitals; the worker sentence-cases it. */
  readonly textCase: 'upper' | 'as-is';
}

const hf = (repository: string, revision: string) => (path: string) =>
  `https://huggingface.co/${repository}/resolve/${revision}/${path}`;

const PARAKEET_TDT_REPOSITORY = 'punitd/sherpa-onnx-nemo-parakeet_tdt_transducer_110m-en-36000-int8';
const PARAKEET_TDT_REVISION = '66a4fa70643dc7ce25c9b38b2f87e1b35ddad33d';
const parakeetTdt = hf(PARAKEET_TDT_REPOSITORY, PARAKEET_TDT_REVISION);

/**
 * PARAKEET SMALL — the phone default (`engine-defaults.ts`). NVIDIA's parakeet-tdt_ctc-110m through its
 * TDT (transducer) head: k2-fsa's sherpa-onnx int8 export, which k2-fsa publishes only inside a release
 * tarball a browser cannot install file by file. These four files are a Hugging Face copy of that
 * tarball's files, BYTE-IDENTICAL to them (checked against the copy the research benchmark measured), and
 * pinned by SHA-256 like every other file, so a republished copy cannot change under us.
 *
 * The TDT head replaced the CTC head this entry first shipped with: on the research clips it is more
 * accurate on general speech (2.0% against 3.4% WER) and about 1.5× faster, for the same download.
 */
export const PARAKEET_TDT_110M_MODEL: SherpaCatalogModel = {
  id: 'parakeet-tdt-110m',
  label: 'Parakeet TDT 110M (English)',
  shortName: 'Parakeet 110M',
  family: 'parakeet',
  licence: 'CC-BY-4.0',
  languages: ['en'],
  runtime: 'sherpa-onnx',
  streaming: false,
  source: { repository: PARAKEET_TDT_REPOSITORY, revision: PARAKEET_TDT_REVISION },
  files: [
    {
      role: 'encoder',
      label: 'Encoder',
      url: parakeetTdt('encoder.int8.onnx'),
      bytes: 131_113_202,
      sha256: '0f35509ddeb9b39002fb077d979a9fe74f06eb0bc4dd5c34f512f82e5111d657',
    },
    {
      role: 'decoder',
      label: 'Decoder',
      url: parakeetTdt('decoder.int8.onnx'),
      bytes: 3_955_863,
      sha256: 'f7c331c5504c2e593c76ed22b728e3f554af6c4a383dde862e719ced08b1da19',
    },
    {
      role: 'joiner',
      label: 'Joiner',
      url: parakeetTdt('joiner.int8.onnx'),
      bytes: 1_411_403,
      sha256: 'bf7dff69e9f2cdbe9943d70da358f38b361c115ba0105bae7e908e0d6ec782f6',
    },
    {
      role: 'tokens',
      label: 'Vocabulary',
      url: parakeetTdt('tokens.txt'),
      bytes: 9_953,
      sha256: '450e56bd2f036fe5b6aa821865838cc5aa9d8b0106134ce9a9ba0664abe6cd10',
    },
  ],
  cache: 'fy:voice:parakeet-tdt-110m',
  keyRoot: '/fy-stt/parakeet-tdt-110m',
  versionLabel: `Parakeet TDT 110M int8 · ${PARAKEET_TDT_REVISION.slice(0, 7)}`,
  recognizer: { kind: 'offline-nemo-transducer' },
  textCase: 'as-is',
  summary:
    'The phone default: as accurate as Parakeet 0.6B on everyday speech at a fifth of the download and a third of the memory, with punctuation. A little weaker on technical terms. Words appear after Stop. English only.',
  measured: RESEARCH.parakeetTdt110m,
};

/** The one sherpa model the catalog ships. */
export const SHERPA_MODELS: readonly SherpaCatalogModel[] = [PARAKEET_TDT_110M_MODEL];
