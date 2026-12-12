/**
 * THE PART OF VOICE MODE THAT SAYS THE ACK (V5): a component with no output, hung on the panel's `banner` slot like the
 * earcons, so the panel itself is not edited. While a stream is open it watches three things — the machine saying a turn was
 * SENT, the first sound of any line, and the person talking again — and gives them to {@link createAck}.
 *
 * WHO SAYS IT. With the machine's reply voice, the word goes down the stream as one line of its own (never through the live
 * lines or the rows, so it is never read again at the end of the turn). With "Phone's own voice" it is said by the browser's
 * speech, and only when the browser is not speaking: the browser's queue would otherwise put "Okay." AFTER a reading.
 */
import { useEffect, useRef } from 'react';
import { useDeviceVoiceSettingsStore, useLiveVoiceSettings } from '../../hooks/use-live-voice-settings.ts';
import type { ReplyState } from '../../../contract/index.ts';
import type { SpeakerPort } from '../voice-chat/ports.ts';
import { browserSpeaker } from '../voice-chat/speech-synthesis.ts';
import { createAck, type AckDeps } from './ack.ts';
import { type PanelSlotProps, voiceModeSlots } from './slots.tsx';
import type { VoiceModeStore } from './voice-mode-store.ts';

/** The phone's own voice, as the ack needs it. */
interface PhoneAckVoice {
  /** Is the browser saying (or about to say) something? */
  readonly busy: () => boolean;
  /** Says the word; `false` when this device has no voice. */
  readonly say: (word: string) => boolean;
}

/** The real browser's voice: its own `speechSynthesis`, spoken through the same speaker voice mode and Read aloud use. */
export function browserAckVoice(): PhoneAckVoice {
  let speaker: SpeakerPort | null = null;
  return {
    busy: () => {
      const synth = globalThis.speechSynthesis as { speaking?: boolean; pending?: boolean } | undefined;
      // Cannot tell: say nothing rather than talk over a reading.
      return synth === undefined || synth.speaking === true || synth.pending === true;
    },
    say: word => {
      speaker ??= browserSpeaker();
      if (!speaker.supported) return false;
      speaker.speak({ segments: [word], rate: 1 }, () => undefined);
      return true;
    },
  };
}

export interface AckListenerOptions {
  /** Where "Mute reply voice" is kept: with the reply voice muted the ack says nothing, on either voice. */
  readonly store?: VoiceModeStore;
  /** The phone's own voice. Default: the browser's. */
  readonly phone?: () => PhoneAckVoice;
  /** The clock. Default: `setTimeout`. */
  readonly after?: AckDeps['after'];
}

export const timeoutClock: AckDeps['after'] = (fn, ms) => {
  const timer = setTimeout(fn, ms);
  return () => clearTimeout(timer);
};

function AckListener({ ferretId, stream, options }: PanelSlotProps & { readonly options: AckListenerOptions }) {
  const onPhone = useLiveVoiceSettings(useDeviceVoiceSettingsStore()).settings.replyOnPhone;
  // Read at the moment of the word, not at the render that set the listener up.
  const live = useRef(onPhone);
  live.current = onPhone;
  useEffect(() => {
    if (stream === null) return;
    let reply: ReplyState | undefined;
    /** A line of the machine's voice is arriving (its last unit has not come). */
    let arriving = false;
    let phone: PhoneAckVoice | undefined;
    const phoneVoice = (): PhoneAckVoice => (phone ??= (options.phone ?? browserAckVoice)());
    const ack = createAck({
      after: options.after ?? timeoutClock,
      busy: () => (live.current ? phoneVoice().busy() : arriving),
      say: word => {
        if (options.store?.get(ferretId).replyMuted === true) return undefined;
        if (live.current) return phoneVoice().say(word) ? {} : undefined;
        if (reply !== 'ready') return undefined;
        const lines = stream.speak(word);
        const first = lines[0];
        return first === undefined ? undefined : { lineId: first.id };
      },
    });
    // The send a stream already shows when it opens is an old one: only a NEW send starts a wait.
    let seen: string | undefined;
    let first = true;
    const offSnapshot = stream.onSnapshot(snapshot => {
      if (snapshot.reply !== undefined) reply = snapshot.reply;
      if (snapshot.audio !== undefined) arriving = !snapshot.audio.last;
      const sendId = snapshot.last?.outcome === 'sent' ? snapshot.last.sendId : undefined;
      if (first) {
        first = false;
        seen = sendId;
      } else if (sendId !== undefined && sendId !== seen) {
        seen = sendId;
        ack.sent(sendId);
      }
      if (snapshot.state === 'hearing') ack.personSpeaking();
    });
    // A line HANDED to the machine ends the wait, not its sound: the machine says lines in the order it is handed them, so an
    // ack sent while the ferret's first line is still being made would be said after it.
    const offLine = stream.onFirstLine(ack.lineStarted);
    const offSent = stream.onLineSent(ack.lineStarted);
    return () => {
      offSnapshot();
      offLine();
      offSent();
      ack.dispose();
    };
  }, [ferretId, stream, options]);
  return null;
}

/** Puts the listener in the voice-mode panel. Returns the call that takes it out again. */
export function registerAck(options: AckListenerOptions = {}): () => void {
  return voiceModeSlots.banner.register('ack', props => <AckListener {...props} options={options} />, 110);
}
