import type { VoiceTranscription, VoiceTurn } from '../../../contract/index.ts';
import { OfflineTurn } from '../../../daemon/lib/engine/offline-turn.ts';

/** A fake engine's `openTurn` over a fake whole-take decode: the take so far is decoded at the end, like an engine that cannot stream. */
export const turnsOver =
  (transcribe: (samples: Float32Array) => Promise<VoiceTranscription>, abandon: () => void = () => undefined) =>
  async (): Promise<VoiceTurn> =>
    new OfflineTurn({ transcribe, abandon });
