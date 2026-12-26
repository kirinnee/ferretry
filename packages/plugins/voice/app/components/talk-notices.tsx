/**
 * WHAT TALK HAS TO SAY when it could not start or stopped by itself (speech is not installed, try again, resume the ferret): above the
 * composer of the chat. While an agenda item lies over the chat it stands over the ITEM instead, where a running dictation shows its strip:
 * Talk can be pressed there, and a press must never look dead.
 */
import type { CallBoard } from '../features/call/call-board.ts';
import { useCall } from '../features/call/use-call.ts';
import type { ReplyPlayer } from '../lib/stream/voice-stream.ts';
import { useVoiceMode, type VoiceModeStore } from '../lib/voice-mode/voice-mode-store.ts';
import { usePageCovered, usePageStripPlace, type VoicePluginClient } from '../shell-voice.ts';
import { MovingHost } from './moving-host.tsx';
import { ResumeFerretButton } from './resume-ferret-button.tsx';
import { RetryTalkButton } from './retry-talk-button.tsx';
import { SpeechInstallNotice } from './speech-install-offer.tsx';

export interface TalkNoticesProps {
  readonly ferretId: string;
  readonly store: VoiceModeStore;
  readonly client: Pick<VoicePluginClient, 'socket'> & Partial<Pick<VoicePluginClient, 'call'>>;
  readonly createPlayer: () => ReplyPlayer;
  readonly board: CallBoard | undefined;
  /** Ready speech starts voice mode only for the press still wanted, and never over another call. */
  readonly startsItself: () => boolean;
}

export function TalkNotices({ ferretId, store, client, createPlayer, board, startsItself }: TalkNoticesProps) {
  const state = useVoiceMode(store, ferretId);
  const covered = usePageCovered();
  const place = usePageStripPlace();
  const over = covered ? place : null;
  // A call that ended under the item is said by the call's own bar: never twice.
  const inBar = useCall(board, calls => calls?.ended()?.ferretId === ferretId);
  if (state.notice === null || (over !== null && inBar)) return null;
  return (
    <MovingHost to={over}>
      <div className={over === null ? 'contents' : 'fy-voice-notice-over'}>
        {state.offer !== undefined && client.call !== undefined ? (
          <SpeechInstallNotice
            client={{ call: client.call, socket: client.socket }}
            offer={state.offer}
            onDismiss={() => store.dismiss(ferretId)}
            // Speech is ready: voice mode starts by itself (the person pressed Talk to get here), unless they have moved on.
            onReady={() => {
              if (startsItself()) store.start(ferretId, state.offer?.machine ?? state.machine);
            }}
            startsItself={startsItself}
            sentence={state.notice}
          />
        ) : (
          <p className="fy-voice-mode-notice" data-voice-mode-notice="" role="alert">
            <span>{state.notice}</span>
            {state.stopped === true && client.call !== undefined ? (
              <ResumeFerretButton
                client={{ call: client.call, socket: client.socket }}
                createPlayer={createPlayer}
                ferretId={ferretId}
                store={store}
              />
            ) : null}
            {state.retry === true && client.call !== undefined ? (
              <RetryTalkButton
                client={{ call: client.call, socket: client.socket }}
                createPlayer={createPlayer}
                ferretId={ferretId}
                store={store}
              />
            ) : null}
            <button className="kt-btn kt-btn--sm" onClick={() => store.dismiss(ferretId)} type="button">
              Dismiss
            </button>
          </p>
        )}
      </div>
    </MovingHost>
  );
}
