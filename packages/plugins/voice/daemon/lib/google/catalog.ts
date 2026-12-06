import type { VoiceGoogleChoice as GoogleChoice } from '../../../contract/index.ts';
import type { EngineFile } from '../engine/catalog.ts';

export type { GoogleChoice };

/**
 * GOOGLE'S SPEECH ENGINE, PINNED (docs/design/voice-modes.md §2.3.3). Two things, both Google's, both fetched by Install and
 * kept in the engine's own folder under `state/voice/models/`; NOTHING OF THEM IS IN THE RELEASE:
 *
 *  - the NATIVE LIBRARY `libmediapipe`: it is not a download of its own, it sits inside the official `mediapipe` wheel on PyPI.
 *    Install fetches the wheel of THIS machine's platform (its published size and SHA-256 are pinned here and checked before a
 *    byte of it is read), takes the one library out of it, and checks THAT file's own size and SHA-256 too (pinned here as
 *    well: what is loaded is the extracted file, hashed again before every load);
 *  - the MODEL, Parakeet TDT 0.6B v3 as Google ships it for this runtime: the immutable `resolve/<commit>` file, pinned by size and
 *    SHA-256 like every model the app installs.
 *
 * A platform with no row here has no Google build we pin (an Intel Mac, for one): the engine says so once and runs today's
 * engine. The hashes are those PyPI publishes for `mediapipe` 1.2.3 and the bytes of the library inside each wheel.
 */

/** The role (and file name) of the extracted library. */
export const GOOGLE_LIB_ROLE = 'libmediapipe';
/** The library decides the model's format from its file name, so the role keeps the `.litertlm` the file is published with. */
export const GOOGLE_MODEL_ROLE = 'parakeet.litertlm';

export interface GoogleLibrary extends EngineFile {
  /** The wheel it is taken from: its URL, size and SHA-256 are what the download is checked against. */
  readonly wheel: { readonly url: string; readonly bytes: number; readonly sha256: string; readonly entry: string };
}

export interface GoogleTarget {
  /** `<platform>-<arch>` as Node spells them. */
  readonly key: string;
  readonly library: GoogleLibrary;
}

const PYPI = 'https://files.pythonhosted.org/packages';

function target(
  key: string,
  wheel: { path: string; bytes: number; sha256: string },
  entry: string,
  library: { bytes: number; sha256: string },
): GoogleTarget {
  return {
    key,
    library: {
      role: GOOGLE_LIB_ROLE,
      label: 'Google speech library',
      url: `${PYPI}/${wheel.path}`,
      bytes: library.bytes,
      sha256: library.sha256,
      wheel: { url: `${PYPI}/${wheel.path}`, bytes: wheel.bytes, sha256: wheel.sha256, entry },
    },
  };
}

export const GOOGLE_TARGETS: readonly GoogleTarget[] = [
  target(
    'linux-x64',
    {
      path: '31/2a/5217e7c5d9984f71fedcc6b33862f6141178ac598d06b0d4b81ea647b9fc/mediapipe-1.2.3-py3-none-manylinux_2_28_x86_64.whl',
      bytes: 43_342_798,
      sha256: '1fcda646cc7b96f73453acc416ce31d0fba287d0f1fc095865272a7ea6986497',
    },
    'mediapipe/tasks/c/libmediapipe.so',
    { bytes: 127_908_512, sha256: '7ce8b23159d3fd4e8b727e35afbfb35f3d45d6bde1ec11cc01c316b3bf469f63' },
  ),
  target(
    'linux-arm64',
    {
      path: 'bf/ec/d29126f33b5c8de9b4ad70b2cf17d06853f3d9c13d8228a1e4c1887e630e/mediapipe-1.2.3-py3-none-manylinux_2_28_aarch64.whl',
      bytes: 40_704_840,
      sha256: '59d55f6395efbda2a053a8db18f598277e63c264f9a6f65a819c23d92b90fed8',
    },
    'mediapipe/tasks/c/libmediapipe.so',
    { bytes: 124_447_816, sha256: '7c86336791c4d73bff5dce15c1ce911469870af136139e8d2a4598aee7f90e7f' },
  ),
  target(
    'darwin-arm64',
    {
      path: '8a/31/5dcba256f3d7c02cabc834628006aa36c7b36752f1df18082e3dae6229fa/mediapipe-1.2.3-py3-none-macosx_11_0_arm64.whl',
      bytes: 38_679_054,
      sha256: '077ef409d79ef274b076d47a744018af5f7487c09a1d237e9d2f707d33e39867',
    },
    'mediapipe/tasks/c/libmediapipe.dylib',
    { bytes: 114_384_144, sha256: '8c72a14446d905d5e3f68f38e9046e2c49964e8fad791f775d6ecf6738a5feaa' },
  ),
  target(
    'win32-x64',
    {
      path: 'a8/b8/e1b66b6adc856a2af7b995d69ddebee73a0368b95f1f2361aed2cd6f9748/mediapipe-1.2.3-py3-none-win_amd64.whl',
      bytes: 25_678_743,
      sha256: '2e2ebc8ae2c11ae032753bc3cafad5142ef0b755448509122bc6c1442bd19676',
    },
    'mediapipe/tasks/c/libmediapipe.dll',
    { bytes: 69_320_704, sha256: 'b5a7c1f2162996f88f947f9fba4930a04dcbced33eece033386064c37602a3de' },
  ),
  target(
    'win32-arm64',
    {
      path: '41/d0/5424adc1594d4951102c460fa9e71f714ba9b4ce38c49f10db39da8f3131/mediapipe-1.2.3-py3-none-win_arm64.whl',
      bytes: 22_307_061,
      sha256: '9b3871f1faeb6eb69c28675ea78cff7e45bb6dd2dc72b0d3d07ee06f73144976',
    },
    'mediapipe/tasks/c/libmediapipe.dll',
    { bytes: 56_138_240, sha256: '835344fcacc3d283cf104b5a898a839289784f69bd183e6db2b0ce2d2b8fa038' },
  ),
];

/** Parakeet TDT 0.6B v3, int8, stateful, 5 s windows: `litert-community/parakeet-tdt-0.6b-v3` at the commit below (CC-BY-4.0, NVIDIA and Google). */
export const GOOGLE_MODEL: EngineFile = {
  role: GOOGLE_MODEL_ROLE,
  label: 'Parakeet speech model (Google build)',
  url: 'https://huggingface.co/litert-community/parakeet-tdt-0.6b-v3/resolve/cd95f7bb97fd0757ab1bd6d5eff513cfcd7a2a10/parakeet_tdt_0.6b_v3_5s_i8_stateful.litertlm',
  bytes: 614_588_752,
  sha256: '66c5a74cf6c2c1d2b990901f6cece5bb53e3214dbceafa0989900a6f0eeb3504',
};

/** The small model keeps its own file name (and the `.litertlm` the library reads the format from), so both models can sit on disk. */
export const GOOGLE_SMALL_MODEL_ROLE = 'parakeet-small.litertlm';

/**
 * Parakeet TDT-CTC 110M, int8, stateful, 5 s windows, converted to `.litertlm` by our fork of litert-torch (`kirinnee/litert-torch`,
 * release `parakeet-tdt-110m-litertlm-v1`, published). UNOFFICIAL BUILD: not from Google or NVIDIA and not endorsed by either.
 * Licence CC-BY-4.0, model `parakeet-tdt_ctc-110m` by NVIDIA (NeMo); changes made: converted from NeMo to LiteRT, dynamic int8 weight
 * quantization, encoder output zero-padded 512 to 1024 features, repackaged with speech2text metadata (the release notes list them).
 * It is not byte-reproducible, so THIS published file's size and SHA-256 are the pin.
 */
export const GOOGLE_SMALL_MODEL: EngineFile = {
  role: GOOGLE_SMALL_MODEL_ROLE,
  label: 'Parakeet small speech model (unofficial Google-format build)',
  url: 'https://github.com/kirinnee/litert-torch/releases/download/parakeet-tdt-110m-litertlm-v1/parakeet-tdt-ctc-110m-5s-i8-stateful.litertlm',
  bytes: 116_006_768,
  sha256: 'ff6946306e5425e2525421abd30b134563047683c3972f0c3fec33da6fb8bd89',
};

/**
 * What the small model needs free to load: its measured peak resident memory, 405 to 440 MiB (native MediaPipe 1.2.3, 30 clips, measured
 * on the build box), rounded up to the top of that range. The larger model's check (`LOAD_HEADROOM_BYTES` plus its files) is not used for it.
 */
export const GOOGLE_SMALL_MEMORY_BYTES = 440 * 1024 * 1024;

/**
 * The one line each choice shows in Settings. Every number is one measured on the build box (the release notes, same 30-clip bench):
 * the downloads are the pinned sizes; the word errors on technical speech are 27.9% for the small model and 12.6% for the larger one.
 */
export const GOOGLE_CHOICES: Record<
  GoogleChoice,
  { readonly label: string; readonly description: string; readonly credit: string }
> = {
  google: {
    label: 'Google',
    description:
      'The larger model, 615 MB to download: the most accurate (12.6% word errors on technical speech, measured on this box).',
    credit:
      "Parakeet TDT 0.6B v3 by NVIDIA (CC-BY-4.0), in the form Google AI Edge publishes for Google's speech engine.",
  },
  'google-small': {
    label: 'Google, small',
    description:
      'Smaller download (116 MB) and less memory (its transcriber alone measured about 440 MiB, voice detection not counted), but a bit less accurate (27.9% word errors on technical speech against 12.6%; measured on this box).',
    credit:
      'Parakeet TDT-CTC 110M by NVIDIA (CC-BY-4.0), converted to the LiteRT-LM format (int8, encoder output padded) by an unofficial build: not from Google or NVIDIA, and not endorsed by either.',
  },
};

/** The pinned library of a machine, or `undefined` when there is no Google build we pin for it. */
export function googleTargetFor(platform: string, arch: string): GoogleTarget | undefined {
  return GOOGLE_TARGETS.find(candidate => candidate.key === `${platform}-${arch}`);
}

/** What the Google engine needs from the machine: this platform's pinned library (if any). */
export interface GoogleParts {
  readonly target: GoogleTarget | undefined;
  /** The model it reads (the shipped one; a suite names a tiny one). */
  readonly model: EngineFile;
  /** The smaller model a person can choose, and what loading it needs free. Absent: this engine has the one model only. */
  readonly small?: { readonly model: EngineFile; readonly memoryBytes: number };
  /** This machine's `<platform>-<arch>`, for the sentence that says why there is no Google engine. */
  readonly platform: string;
}
