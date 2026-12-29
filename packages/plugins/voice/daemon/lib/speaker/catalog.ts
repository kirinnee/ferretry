import type { EngineFile } from '../engine/catalog.ts';

/**
 * THE SPEAKER MODEL, pinned by size and SHA-256 like every model file the app installs: NVIDIA's NeMo TitaNet-small (a 192-number
 * voiceprint of a stretch of speech), as the ONNX export the sherpa-onnx project publishes, `nemo_en_titanet_small.onnx`.
 * Fetched from a Hugging Face COMMIT of `csukuangfj/speaker-embedding-models`; the same bytes are the release asset
 * https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/nemo_en_titanet_small.onnx
 * (checked: identical size and SHA-256). A file that is not exactly this is refused and nothing of it is kept.
 *
 * It lives in a folder of its own beside the speech engine's (`state/voice/models/<SPEAKER_DIR>/`), so the speech engine's own
 * "is it installed" question is untouched by it: a machine that installed speech before this file existed is still ready, and
 * gets this one by itself ({@link SpeakerEmbedding.prefetch}).
 */
const SOURCE =
  'https://huggingface.co/csukuangfj/speaker-embedding-models/resolve/7829dca2f727a909e19d85983779c16db91a8f98';

/** `state/voice/models/<SPEAKER_DIR>/<role>`. */
export const SPEAKER_DIR = 'speaker-titanet-small';

export const SPEAKER_MODEL: EngineFile = {
  role: 'titanet-small',
  label: 'Speaker recognition model (TitaNet-small)',
  url: `${SOURCE}/nemo_en_titanet_small.onnx`,
  bytes: 40_257_283,
  sha256: 'ad4a1802485d8b34c722d2a9d04249662f2ece5d28a7a039063ca22f515a789e',
};

/**
 * The credit and licence of the weights, worded to satisfy both places NVIDIA states one: the NGC model page for `titanet_small`
 * (covered by the NeMo Toolkit licence, Apache-2.0) and NVIDIA's Hugging Face TitaNet pages (CC-BY-4.0). CC-BY-4.0 asks for the
 * creator, the licence, a link to it, and a note of any change: the ONNX export is a format conversion by the sherpa-onnx
 * project, with no change to the weights' behaviour that we know of beyond that conversion.
 */
export const SPEAKER_NOTICE =
  'Speaker recognition uses TitaNet-small by NVIDIA (NeMo), licensed under the NeMo Toolkit licence (Apache-2.0, https://github.com/NVIDIA/NeMo/blob/main/LICENSE) and under CC-BY-4.0 (https://creativecommons.org/licenses/by/4.0/), as the ONNX export published by the sherpa-onnx project (https://github.com/k2-fsa/sherpa-onnx/releases/tag/speaker-recongition-models); converted from NeMo to ONNX by that project. Weights: https://huggingface.co/csukuangfj/speaker-embedding-models (nemo_en_titanet_small.onnx). Model page: https://catalog.ngc.nvidia.com/orgs/nvidia/teams/nemo/models/titanet_small. Not endorsed by NVIDIA.';

/** The one sentence voice mode says when speaker recognition cannot run here, by the reason. */
export const SPEAKER_SENTENCES = {
  native: 'Speaker recognition needs the fast native speech engine, which is not installed on this machine.',
  platform: 'Speaker recognition is not available on this kind of machine.',
  downloading: 'Speaker recognition is still downloading its model. It is used as soon as it is here.',
  model: 'Speaker recognition could not download its model. It tries again later.',
  refused: 'The saved speaker recognition model is not the one this version expects, so it was deleted.',
  load: 'Speaker recognition could not start on this machine.',
  room: 'There is not enough memory free for speaker recognition.',
} as const;
