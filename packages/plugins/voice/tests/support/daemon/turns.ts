import type { VoiceTranscription, VoiceTurn } from '../../../contract/index.ts';
import { OfflineTurn, type OfflineRuntime } from '../../../daemon/lib/engine/offline-turn.ts';

/** A fake engine's `openTurn` over a fake whole-take decode: the take so far is decoded at the end, like an engine that cannot stream. */
export const turnsOver =
  (
    transcribe: (samples: Float32Array) => Promise<VoiceTranscription>,
    abandon: () => void = () => undefined,
    runtime?: OfflineRuntime,
  ) =>
  async (): Promise<VoiceTurn> =>
    new OfflineTurn({ transcribe, abandon, ...(runtime === undefined ? {} : { runtime }) });
