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
 * It asks the machine whether its speech is installed before it hides anything, so a machine without speech installed
 * leaves the composer where it is and says why in one sentence above it, with a button that installs it (speech-install-offer.tsx).
 * It never installs by itself: the person presses that button.
 *
 * THE PHONE'S OWN ENGINE is only ever the fallback: a machine that cannot be reached on press starts voice mode on the
 * phone with a banner that says so, and so does the person's choice to keep audio on this phone (Settings › Voice › Voice
 * mode), which is the one case the machine is not asked at all. A slow link (high performance mode, read from Connections)
 * is the second: the machine is not asked and its voice stream (~34 kB/s each way) is never opened.
 *
 * The sound output is made HERE, before anything is awaited: a browser (iOS above all) lets sound start only inside a tap,
 * and the panel that plays the machine's reply voice starts later. It is handed to the panel through the store.
 */
import { linkModePort } from '@ferretry/plugin-connections/contract';
import { AudioLines, Mic, MicOff, Square, Volume2, VolumeX } from 'lucide-react';
import { useState } from 'react';
import { useReadAloudController } from '../hooks/use-read-aloud.ts';
import { TalkWaveform } from './talk-waveform.tsx';
import { VOICE_MODE_HINT_STORAGE_KEY } from '../lib/storage-names.ts';
import { readVoiceEngine } from '../features/settings/voice-engine-api.ts';
import { createVoiceModePlayer } from '../lib/stream/reply-player.ts';
import { unlockVoiceOutput } from '../lib/stream/media-output.ts';
import type { ReplyPlayer } from '../lib/stream/voice-stream.ts';
import { keptOnPhoneBanner, slowLinkBanner, unreachableBanner } from '../lib/voice-mode/phone-loop.ts';
import {
  keptNothingSentence,
  noMachineSpeechBanner,
  nothingCanListenSentence,
  slowNothingSentence,
  unreachableNothingSentence,
} from '../lib/voice-mode/phone-listener.ts';
import { useVoiceMode, type VoiceModeStatus, type VoiceModeStore } from '../lib/voice-mode/voice-mode-store.ts';
import { apiClientOver, Button, type VoicePluginClient } from '../shell-voice.ts';

export interface VoiceModeButtonProps {
  readonly ferretId: string;
  readonly store: VoiceModeStore;
  readonly client: VoicePluginClient;
  /** This device's choice to keep audio on the phone: voice mode then never asks the machine. */
  readonly keepOnPhone?: boolean;
  /**
   * What the phone can listen with right now: `none` (nothing: no dictation engine that runs here and no browser speech),
   * `browser` (only the browser's own speech, the default that needs no download) or `own` (the person's chosen engine).
   * Read at the press, never at a render: an install can finish between the two. Left out, the phone is taken to listen with the person's own engine.
   */
  readonly phoneListens?: () => 'none' | 'browser' | 'own';
  /** A suite supplies its own sound output; the page uses the browser's. */
  readonly createPlayer?: () => ReplyPlayer;
}

/** Has this device already dismissed the hint? A denied or absent storage reads as "not yet": the hint then shows once per load. */
function hintSeen(): boolean {
  try {
    return globalThis.localStorage?.getItem(VOICE_MODE_HINT_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function rememberHint(): void {
  try {
    globalThis.localStorage?.setItem(VOICE_MODE_HINT_STORAGE_KEY, '1');
  } catch {
    // Storage denied (private mode, quota): the hint is gone for this page load only.
  }
}

/** A browser without audio has no player: the device's own voice reads and nothing else changes. */
function tryPlayer(create: () => ReplyPlayer): ReplyPlayer | undefined {
  try {
    return create();
  } catch {
    return undefined;
  }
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
  keepOnPhone = false,
  phoneListens = () => 'own',
  createPlayer = createVoiceModePlayer,
}: VoiceModeButtonProps) {
  const state = useVoiceMode(store, ferretId);
  const [checking, setChecking] = useState(false);
  const [hint, setHint] = useState(() => !hintSeen());
  // The bubble is the person's own hover or keyboard arrival (see the file note), never a state the page starts in.
  const [cue, setCue] = useState(false);
  const reader = useReadAloudController();
  const phase = talkPhaseOf(state.active, state.status, state.muted);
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
    // inside the tap: a browser lets sound start only from a gesture; a refused play is logged as a code, never its message
    unlockVoiceOutput(undefined, code => console.warn(`voice: the sound output could not play (${code})`));
    // Read now, not from a render: the mode may have turned on since the last one.
    const listens = phoneListens();
    if (keepOnPhone || linkModePort().linkMode() === 'saver') {
      // Talk never starts something silent: with nothing on the phone to listen, the person is sent to the set-up instead.
      if (listens === 'none')
        store.end(
          ferretId,
          keepOnPhone ? keptNothingSentence : slowNothingSentence,
          undefined,
          keepOnPhone ? 'keep' : 'dictation',
        );
      else store.start(ferretId, '', keepOnPhone ? keptOnPhoneBanner : slowLinkBanner);
      return;
    }
    setChecking(true);
    const player = tryPlayer(createPlayer);
    let taken = false;
    try {
      const view = await readVoiceEngine(apiClientOver(client));
      if (view.state === 'ready') {
        store.start(ferretId, view.machine, undefined, player);
        taken = true;
      } else if (listens !== 'none' && view.state !== 'installing') {
        // The default that works with nothing to download: this phone's own speech, until the machine's is installed.
        store.start(ferretId, view.machine, noMachineSpeechBanner(view.machine));
      } else
        store.end(
          ferretId,
          listens === 'none'
            ? nothingCanListenSentence(view.machine)
            : `Voice mode needs speech installed on ${view.machine}. It is installing now.`,
          { machine: view.machine, sizeBytes: view.sizeBytes, installing: view.state === 'installing' },
          listens === 'none' ? 'speech' : undefined,
        );
    } catch {
      if (listens === 'none') store.end(ferretId, unreachableNothingSentence('Your machine'), undefined, 'dictation');
      else store.start(ferretId, '', unreachableBanner('Your machine'));
    } finally {
      if (!taken) player?.close();
      setChecking(false);
    }
  };
  if (state.active) {
    return (
      // biome-ignore lint/a11y/useSemanticElements: a fieldset brings a legend and form styling to a row of four buttons; the group role names the row
      <div aria-label="Voice mode" className="fy-voice-talk-group" data-voice-mode-controls="" role="group">
        <TalkWaveform ferretId={ferretId} store={store} />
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
  return (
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
  );
}
