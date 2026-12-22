/** The Retry button of a notice: what pressing Talk does, with the same question first when another call is on. */
import type { CallBoard } from '../features/call/call-board.ts';
import { useOneCall } from '../features/call/use-one-call.tsx';
import type { ReplyPlayer } from '../lib/stream/voice-stream.ts';
import type { VoiceModeStore } from '../lib/voice-mode/voice-mode-state.ts';
import type { VoicePluginClient } from '../shell-voice.ts';
import { beginVoiceMode } from './begin-talk.ts';

export interface RetryTalkButtonProps {
  readonly ferretId: string;
  readonly store: VoiceModeStore;
  readonly client: Pick<VoicePluginClient, 'call' | 'socket'>;
  readonly createPlayer: () => ReplyPlayer;
  readonly board?: CallBoard | undefined;
}

export function RetryTalkButton({ ferretId, store, client, createPlayer, board }: RetryTalkButtonProps) {
  const { start, ask } = useOneCall({
    board,
    ferretId,
    store,
    begin: () => void beginVoiceMode({ store, ferretId, client, createPlayer }),
  });
  return (
    <>
      {ask}
      <button
        className="kt-btn kt-btn--sm"
        data-variant="primary"
        data-voice-mode-retry=""
        onClick={start}
        type="button"
      >
        Retry
      </button>
    </>
  );
}
