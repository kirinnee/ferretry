/**
 * THE MACHINE SPEECH ENGINE'S FILES, pinned by size and SHA-256 like every model file the app installs. Nothing here
 * is embedded in the daemon: Install downloads each file once, checks it against these lines, and keeps it in
 * `state/voice/models/`. A download that is not exactly the pinned file is refused and nothing of it is kept.
 *
 * The two WebAssembly runtimes are the very files the app's browser engine pins (`app/lib/stt/sherpa-models.ts`
 * for sherpa; onnxruntime-web 1.24.1 is the version `package.json` pins), fetched from the npm CDN at the
 * version the lockfile resolves.
 */
export interface EngineFile {
  readonly role: string;
  readonly label: string;
  readonly url: string;
  readonly bytes: number;
  readonly sha256: string;
}

const PARAKEET =
  'https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/ed5d745623472f97cfc2e6c2916ee248798fc5a8';
const SILERO = 'https://huggingface.co/onnx-community/silero-vad/resolve/e71cae966052b992a7eca6b17738916ce0eca4ec';

export const ENGINE_LABEL = 'Parakeet TDT 0.6B v3 (int8) with Silero voice detection';

/** `state/voice/models/<ENGINE_DIR>/<role>`. */
export const ENGINE_DIR = 'parakeet-tdt-0.6b-v3';

export const ENGINE_FILES: readonly EngineFile[] = [
  {
    role: 'encoder',
    label: 'Parakeet encoder',
    url: `${PARAKEET}/encoder.int8.onnx`,
    bytes: 652_282_294,
    sha256: '1afbe69c1ffdabee94755f42e4daf1d93549131a3da11356bda84fcef0f2c479',
  },
  {
    role: 'decoder',
    label: 'Parakeet decoder',
    url: `${PARAKEET}/decoder.int8.onnx`,
    bytes: 11_845_274,
    sha256: '0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5',
  },
  {
    role: 'joiner',
    label: 'Parakeet joiner',
    url: `${PARAKEET}/joiner.int8.onnx`,
    bytes: 6_355_277,
    sha256: 'cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98',
  },
  {
    role: 'tokens',
    label: 'Parakeet vocabulary',
    url: `${PARAKEET}/tokens.txt`,
    bytes: 93_939,
    sha256: 'd58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d',
  },
  {
    role: 'vad',
    label: 'Silero voice detection',
    url: `${SILERO}/onnx/model.onnx`,
    bytes: 2_243_022,
    sha256: 'a4a068cd6cf1ea8355b84327595838ca748ec29a25bc91fc82e6c299ccdc5808',
  },
  {
    role: 'sherpa-wasm',
    label: 'Speech runtime (sherpa-onnx)',
    url: 'https://cdn.jsdelivr.net/npm/@sherpaw/asr@0.3.0/dist/prebuilt/asr.wasm',
    bytes: 13_788_938,
    sha256: 'e0dbc36b03561a45a0e41d9da7f4974ceaf4c550cec5a9b8ea50cef84a2f4f43',
  },
  {
    role: 'ort-wasm',
    label: 'Voice detection runtime (onnxruntime)',
    url: 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.24.1/dist/ort-wasm-simd-threaded.wasm',
    bytes: 12_297_086,
    sha256: 'fd078a39438a65660fc6c9df8d42fc886b5bf2931d6dbdd8dc51a17b1221499f',
  },
];

/**
 * THE KEYWORD SPOTTER'S FILES (`daemon/lib/stream/keyword-spotter.ts`): the k2-fsa `sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01`
 * streaming zipformer (English, BPE-500, chunk 16 / left 64), the int8 encoder and joiner and the fp32 decoder, fetched one file at a
 * time from ONE release of the project's own litert-torch repository on GitHub (https://github.com/kirinnee/litert-torch/releases/tag/sherpa-kws-zipformer-gigaspeech-3.3m-v1;
 * the same bytes, under their own names, are inside the `kws-models` release tarball at https://github.com/k2-fsa/sherpa-onnx/releases/tag/kws-models). ModelScope
 * was the first source and never worked: it sends the file from a CDN host the manifest does not name, so every fetch was refused. The release's own
 * host (github.com, answered by release-assets.githubusercontent.com) is one Install already declares; a download that is refused, or an address that
 * answers nothing, is a spotter that is not there and today's way to stop, with no error. They live in a folder of their own, so a machine that installed
 * speech before they existed is still ready, and the stream never needs them (no file, no spotter: today's path runs alone).
 * `keywords` is the model's own sample keyword file: the library insists on a keyword file that exists, and ours are given per stream.
 *
 * LICENCE (the owner ruled it fine for Ferretry as it is; revisit if it is ever sold): the weights are Apache-2.0 (the model’s page says `license: Apache License
 * 2.0`), which an AGPL-3.0-only product may redistribute with attribution. They were trained on GigaSpeech XL, whose AUDIO is gated to
 * "non-commercial research and educational purposes" (https://huggingface.co/datasets/speechcolab/gigaspeech; the GigaSpeech code is
 * Apache-2.0). Whether a data term reaches weights trained on the data is unsettled; the weights' own stated licence is Apache-2.0.
 */
const KWS = 'https://github.com/kirinnee/litert-torch/releases/download/sherpa-kws-zipformer-gigaspeech-3.3m-v1';

/** `state/voice/models/<KWS_DIR>/<role>`. */
export const KWS_DIR = 'kws-zipformer-gigaspeech-3.3m';

export const KWS_FILES: readonly EngineFile[] = [
  {
    role: 'kws-encoder',
    label: 'Keyword spotter encoder',
    url: `${KWS}/encoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx`,
    bytes: 4_807_159,
    sha256: '1e721676515bcd42a186979733981213c66c80db680e1cc582dfedf3be76e678',
  },
  {
    role: 'kws-decoder',
    label: 'Keyword spotter decoder',
    url: `${KWS}/decoder-epoch-12-avg-2-chunk-16-left-64.onnx`,
    bytes: 1_063_189,
    sha256: 'f61ebd3eed3773a44d088d53dfae92dbb6aec4839f4dcaee2d402414741663a3',
  },
  {
    role: 'kws-joiner',
    label: 'Keyword spotter joiner',
    url: `${KWS}/joiner-epoch-12-avg-2-chunk-16-left-64.int8.onnx`,
    bytes: 163_380,
    sha256: 'eae9da0c7e1e6c6a3f4cc42d167899c388f6c6701b94cb96320e4f55df79624c',
  },
  {
    role: 'kws-tokens',
    label: 'Keyword spotter vocabulary',
    url: `${KWS}/tokens.txt`,
    bytes: 5_006,
    sha256: 'fd2ded4050a55d2b1578870ba8697d02371980217806b7558bd0a5cc60f3ba53',
  },
  {
    role: 'kws-keywords',
    label: 'Keyword spotter sample keywords',
    url: `${KWS}/keywords.txt`,
    bytes: 184,
    sha256: 'b1740c4925d7c83337de2cffa04e8d35450fab2af8f583e65c54aad6257c4bd6',
  },
];

/** The credit and licence of the keyword model, said wherever the model is named (docs/voice/host.md carries the same words). */
export const KWS_NOTICE =
  'Keyword spotting uses k2-fsa sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01 (https://github.com/k2-fsa/sherpa-onnx/releases/tag/kws-models; the same files, fetched by Ferretry from https://github.com/kirinnee/litert-torch/releases/tag/sherpa-kws-zipformer-gigaspeech-3.3m-v1), weights licensed Apache-2.0. It was trained on GigaSpeech, whose audio is gated to non-commercial research and educational use (https://huggingface.co/datasets/speechcolab/gigaspeech); whether that term reaches the weights is unsettled; the owner ruled the licence fine for Ferretry as it is, to be revisited if it is ever sold.';
