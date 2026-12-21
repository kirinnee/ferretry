/**
 * The Talk button in the composer's tools (`composer.tools`): starts hands-free chat with THIS ferret, and while it is on it
 * becomes the whole of voice mode's own drawing (there is no panel: what is heard arrives in the chat as the person's own
 * message, and the reply is read from the transcript):
 *
 *   - a small live WAVEFORM that moves with the sound this device picks up, so the person sees their voice is being recorded
 *     (a level bar under reduced motion; flat when the microphone is muted) — and NO words about listening or speaking;
 *   - MUTE MIC: the stream stays open and every unit that leaves is silence (zero samples, never the room);
 *   - MUTE REPLY VOICE: the reply text still arrives, and nothing is spoken (not the machine's voice, not this device's);
 *   - STOP: ends voice mode, listening and speaking both.
 *
 * Each of the three is a 44 px button with its own accessible name; the two toggles say on/off with `aria-pressed` AND a
 * different icon (never colour alone). Off, it is the one Talk icon. It is an ICON ALONE, drawn at the end of the composer's row (while the mode is on the group is the WHOLE of that side: no Send, no Interrupt & send, no dictation mic; see voice-mode.css and send-files-at-once.ts) (Conversation's `composer-status-panels.ts` places it
 * there), so the text box keeps its width (owner, batch 5). Its accessible name and tooltip say what it does, and the icon
 * carries ONE more cue: a small bubble "Talk to this ferret" over it, drawn in a narrow phone row (voice-mode.css) ONLY while the
 * person hovers it with a mouse or pen, or reaches it with the keyboard (Tab): never at load, and never from a focus a script gave
 * it (an autofocus lands on it as readily as a person does, and the bubble then stayed up over the composer). Gone for good on
 * this device after the first tap (`fy:voice:voice-mode-hint`; a device that refuses storage sees it again on the next load).
 *
 * VOICE MODE LISTENS ON THE MACHINE ONLY (r11 S3, owner decisions D1-D3). What a press does is `begin-talk.ts`: the machine's
 * speech is ready → it starts; not installed → Talk STARTS THE INSTALL (the notice above the composer shows the size and the
 * progress, and voice mode starts by itself when it is ready); the machine cannot be reached → one sentence and Retry. Nothing
 * ever starts this phone's own speech recognition, whatever the link: a slow link opens the machine's stream in its smallest class.
 * Dictation (the mic in the composer) is a different feature and keeps its own engine choices.
 *
 * The sound output is made inside that same press, before anything is awaited: a browser (iOS above all) lets sound start only
 * inside a tap, and the panel that plays the machine's reply voice starts later. It is handed to the panel through the store.
 */
import { AudioLines, Mic, MicOff, Square, Volume2, VolumeX } from 'lucide-react';
import { useLayoutEffect, useState } from 'react';
import { useReadAloudController } from '../hooks/use-read-aloud.ts';
import { TalkWaveform } from './talk-waveform.tsx';
import { hintSeen, rememberHint } from '../lib/voice-mode/talk-hint.ts';
import type { CallBoard } from '../features/call/call-board.ts';
import { EndCallAsk } from '../features/call/end-call-ask.tsx';
import { LockMark } from '../features/speaker-lock/lock-mark.tsx';
import { createVoiceModePlayer } from '../lib/stream/reply-player.ts';
import type { ReplyPlayer } from '../lib/stream/voice-stream.ts';
import { beginVoiceMode } from './begin-talk.ts';
import { useVoiceMode, type VoiceModeStatus, type VoiceModeStore } from '../lib/voice-mode/voice-mode-store.ts';
import { Button, type VoicePluginClient } from '../shell-voice.ts';

export interface VoiceModeButtonProps {
  readonly ferretId: string;
  readonly store: VoiceModeStore;
  readonly client: VoicePluginClient;
  /** The page's call board and the machine this composer is on. */
  readonly call?: { readonly board: CallBoard; readonly daemon: string };
  /** A suite supplies its own sound output; the page uses the browser's. */
  readonly createPlayer?: () => ReplyPlayer;
}

/** What a screen reader is told when the state changes (nothing visible says it: the waveform and the toggles are the picture). */
export type TalkPhase = 'idle' | 'listening' | 'speaking' | 'muted';

function talkPhaseOf(active: boolean, status: VoiceModeStatus, micMuted: boolean): TalkPhase {
  if (!active) return 'idle';
  if (micMuted || status.state === 'muted') return 'muted';
  return status.voice === 'none' ? 'listening' : 'speaking';
}

/** The short word a screen reader hears when the state changes (the tooltip carries the whole sentence). */
const PHASE_WORD: Record<TalkPhase, string> = {
  idle: '',
  listening: 'Listening.',
  speaking: 'Speaking.',
  muted: 'Microphone is off.',
};

export function VoiceModeButton({
  ferretId,
  store,
  client,
  call,
  createPlayer = createVoiceModePlayer,
}: VoiceModeButtonProps) {
  const state = useVoiceMode(store, ferretId);
  const [checking, setChecking] = useState(false);
  const [hint, setHint] = useState(() => !hintSeen());
  // The bubble is the person's own hover or keyboard arrival (see the file note), never a state the page starts in.
  const [cue, setCue] = useState(false);
  const reader = useReadAloudController();
  const phase = talkPhaseOf(state.active, state.status, state.muted);
  /** The ferret of the call that is on, while the person is asked whether to end it for this one. */
  const [other, setOther] = useState<string | null>(null);
  useLayoutEffect(() => call?.board.seat(ferretId, { daemon: call.daemon, client }), [call, ferretId, client]);
  const begin = async (): Promise<void> => {
    setChecking(true);
    try {
      await beginVoiceMode({ store, ferretId, client, createPlayer });
    } finally {
      setChecking(false);
    }
  };
  const press = async (): Promise<void> => {
    // STOP: ends the listening AND the speaking, whichever voice is being heard.
    if (state.active) {
      reader.stop('person');
      store.end(ferretId);
      return;
    }
    if (checking) return;
    // The first tap on the icon (or its bubble, which is part of it) is the end of the hint, on this device for good.
    if (hint) {
      setHint(false);
      rememberHint();
    }
    const live = call?.board.live();
    if (live !== undefined && live.ferretId !== ferretId) setOther(live.ferretId);
    else await begin();
  };
  if (state.active) {
    return (
      // biome-ignore lint/a11y/useSemanticElements: a fieldset brings a legend and form styling to a row of four buttons; the group role names the row
      <div aria-label="Voice mode" className="fy-voice-talk-group" data-voice-mode-controls="" role="group">
        <TalkWaveform ferretId={ferretId} store={store} />
        <LockMark ferretId={ferretId} />
        <Button
          aria-label="Mute mic"
          aria-pressed={state.muted}
          className="fy-voice-talk min-h-[44px] min-w-[44px] shrink-0 select-none px-2"
          data-voice-mode-mic-mute=""
          data-on={state.muted ? 'true' : 'false'}
          onClick={() => store.setMuted(ferretId, !state.muted)}
          size="sm"
          title={state.muted ? 'Microphone is off. Tap to turn it on.' : 'Mute mic'}
          type="button"
          variant="ghost"
        >
          {state.muted ? <MicOff aria-hidden="true" size={18} /> : <Mic aria-hidden="true" size={18} />}
        </Button>
        <Button
          aria-label="Mute reply voice"
          aria-pressed={state.replyMuted}
          className="fy-voice-talk min-h-[44px] min-w-[44px] shrink-0 select-none px-2"
          data-voice-mode-reply-mute=""
          data-on={state.replyMuted ? 'true' : 'false'}
          onClick={() => store.setReplyMuted(ferretId, !state.replyMuted)}
          size="sm"
          title={state.replyMuted ? 'Reply voice is off. Tap to hear replies.' : 'Mute reply voice'}
          type="button"
          variant="ghost"
        >
          {state.replyMuted ? <VolumeX aria-hidden="true" size={18} /> : <Volume2 aria-hidden="true" size={18} />}
        </Button>
        <Button
          aria-label="Stop voice mode"
          className="fy-voice-talk min-h-[44px] min-w-[44px] shrink-0 select-none px-2"
          data-voice-mode-start=""
          data-voice-phase={phase}
          onClick={() => void press()}
          size="sm"
          title={`${state.status.sentence} Tap to stop.`}
          type="button"
          variant="ghost"
        >
          <Square aria-hidden="true" fill="currentColor" size={16} />
          <span className="sr-only" data-voice-mode-status="" role="status">
            {PHASE_WORD[phase]}
          </span>
        </Button>
      </div>
    );
  }
  const endOther = (running: string): void => {
    setOther(null);
    reader.stop('person');
    store.end(running);
    void begin();
  };
  return (
    <>
      <EndCallAsk onCancel={() => setOther(null)} onConfirm={endOther} other={other} />
      <Button
        aria-label="Start voice mode"
        className="fy-voice-talk min-h-[44px] min-w-[44px] relative shrink-0 select-none px-2"
        data-voice-mode-start=""
        data-voice-phase="idle"
        disabled={checking}
        onBlur={() => setCue(false)}
        onClick={() => void press()}
        // A touch is a press, not a hover; a Tab keyup lands on the element the focus just moved to, a script's focus() has none.
        onKeyUp={event => event.key === 'Tab' && setCue(true)}
        onPointerEnter={event => setCue(event.pointerType !== 'touch')}
        onPointerLeave={() => setCue(false)}
        size="sm"
        title="Voice mode: talk hands-free"
        type="button"
        variant="ghost"
      >
        <AudioLines aria-hidden="true" className="shrink-0" size={18} />
        {hint && cue ? (
          <span aria-hidden="true" className="fy-voice-hint" data-voice-hint="">
            Talk to this ferret
          </span>
        ) : null}
      </Button>
    </>
  );
}
