/** The Retry button of a notice: what pressing Talk does. */
import type { ReplyPlayer } from '../lib/stream/voice-stream.ts';
import type { VoiceModeStore } from '../lib/voice-mode/voice-mode-state.ts';
import type { VoicePluginClient } from '../shell-voice.ts';
import { beginVoiceMode } from './begin-talk.ts';

export interface RetryTalkButtonProps {
  readonly ferretId: string;
  readonly store: VoiceModeStore;
  readonly client: Pick<VoicePluginClient, 'call' | 'socket'>;
  readonly createPlayer: () => ReplyPlayer;
}

export function RetryTalkButton({ ferretId, store, client, createPlayer }: RetryTalkButtonProps) {
  return (
    <button
      className="kt-btn kt-btn--sm"
      data-variant="primary"
      data-voice-mode-retry=""
      onClick={() => void beginVoiceMode({ store, ferretId, client, createPlayer })}
      type="button"
    >
      Retry
    </button>
  );
}
