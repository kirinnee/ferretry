/**
 * THE CALL BAR: what shows on every page that is not the call's own chat. One row in the frame's status strip, in flow
 * (under the top bar, never over the composer or the page): the ferret's name and what the call is doing, which opens that
 * chat again; Mute; End.
 */
import { useOptionalRouter, useScreenHref } from '@ferretry/app';
import { displayCallsign } from '@ferretry/core-ferrets/contract';
import { AudioLines, Mic, MicOff, PhoneOff } from 'lucide-react';
import { useReadAloudController } from '../../hooks/use-read-aloud.ts';
import { useVoiceMode, type VoiceModeState } from '../../lib/voice-mode/voice-mode-store.ts';
import { Button } from '../../shell-voice.ts';
import { useLockMark } from '../speaker-lock/lock-mark.tsx';
import type { CallBoard, LiveCall } from './call-board.ts';
import './call.css';

/** One short word for what the call is doing. A question or a paused microphone says to come back. */
export function callWord({ muted, status }: Pick<VoiceModeState, 'muted' | 'status'>, asking: boolean): string {
  if (asking) return 'Asks you';
  if (muted) return 'Muted';
  if (status.state === 'muted') return 'Mic paused';
  if (status.voice !== 'none') return 'Speaking';
  if (status.state === 'loading') return 'Connecting';
  return status.state === 'working' ? 'Working' : 'Listening';
}

export function CallBar({ board, call }: { readonly board: CallBoard; readonly call: LiveCall }) {
  const { ferretId, daemon } = call;
  const state = useVoiceMode(board.voiceMode, ferretId);
  const asking = useLockMark(ferretId)?.kind === 'asking';
  const router = useOptionalRouter();
  const to = useScreenHref()(daemon, 'conversation', 'chat', { ferret: ferretId });
  const reader = useReadAloudController();
  const name = displayCallsign(ferretId);
  return (
    <section aria-label={`Voice call with ${name}`} className="fy-call-bar" data-call-bar={ferretId}>
      <button
        aria-label={`Back to the call with ${name}`}
        className="fy-call-bar__back"
        data-call-bar-back=""
        onClick={() => (to === undefined ? undefined : router?.navigate(to))}
        type="button"
      >
        <AudioLines aria-hidden="true" size={18} />
        <span className="fy-call-bar__name">{name}</span>
        <span className="fy-call-bar__state" role="status">
          {callWord(state, asking)}
        </span>
      </button>
      <Button
        aria-label="Mute mic"
        aria-pressed={state.muted}
        className="fy-call-bar__key"
        data-call-bar-mute=""
        onClick={() => board.voiceMode.setMuted(ferretId, !state.muted)}
        size="sm"
        title={state.muted ? 'Microphone is off. Tap to turn it on.' : 'Mute mic'}
        type="button"
        variant="ghost"
      >
        {state.muted ? <MicOff aria-hidden="true" size={18} /> : <Mic aria-hidden="true" size={18} />}
      </Button>
      <Button
        aria-label="End call"
        className="fy-call-bar__key fy-call-bar__end"
        data-call-bar-end=""
        onClick={() => {
          reader.stop('person');
          board.voiceMode.end(ferretId);
        }}
        size="sm"
        title="End call"
        type="button"
        variant="ghost"
      >
        <PhoneOff aria-hidden="true" size={18} />
      </Button>
    </section>
  );
}
