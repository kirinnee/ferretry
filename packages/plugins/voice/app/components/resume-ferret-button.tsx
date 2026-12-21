/**
 * The Resume button of the "This ferret is stopped" notice: it resumes the ferret (Ferrets' own resume), then starts voice mode
 * as if Talk had just been pressed. A refusal keeps the notice and says the ferret could not be resumed.
 */
import type { CallBoard } from '../features/call/call-board.ts';
import { useOneCall } from '../features/call/use-one-call.tsx';
import type { ReplyPlayer } from '../lib/stream/voice-stream.ts';
import { resumeFerret } from '../lib/voice-mode/ferret-stopped.ts';
import type { VoiceModeStore } from '../lib/voice-mode/voice-mode-state.ts';
import type { VoicePluginClient } from '../shell-voice.ts';
import { beginVoiceMode } from './begin-talk.ts';

export interface ResumeFerretButtonProps {
  readonly ferretId: string;
  readonly store: VoiceModeStore;
  readonly client: Pick<VoicePluginClient, 'call' | 'socket'>;
  readonly createPlayer: () => ReplyPlayer;
  readonly board?: CallBoard | undefined;
}

export function ResumeFerretButton({ ferretId, store, client, createPlayer, board }: ResumeFerretButtonProps) {
  const resume = (): void => {
    // A newer press or call while the resume was out: neither answer may touch it.
    const current = store.claim();
    void resumeFerret(client, ferretId).then(
      () => (current() ? beginVoiceMode({ store, ferretId, client, createPlayer }) : undefined),
      () => {
        if (current()) store.end(ferretId, 'This ferret could not be resumed. Try again.', undefined, undefined, true);
      },
    );
  };
  // Another call on: ask before this one is resumed and started.
  const { start, ask } = useOneCall({ board, ferretId, store, begin: resume });
  return (
    <>
      {ask}
      <button
        className="kt-btn kt-btn--sm"
        data-variant="primary"
        data-voice-mode-ferret-resume=""
        onClick={start}
        type="button"
      >
        Resume
      </button>
    </>
  );
}
