/**
 * "Phone's own voice": the reply voice that is already on this device, so there is nothing to download and nothing leaves it.
 * It is a choice in Settings › Voice mode › Reply voice source, and it is THIS DEVICE's (kept in this browser, not in the
 * machine's voice.yaml), so a phone can read in its own voice while a laptop on the same machine uses the machine's.
 *
 * "Hear it" speaks one sentence through the same speaker voice mode and Read aloud use (`browserSpeaker`), in the voice this
 * device would pick, so what the person hears is what a reply will sound like.
 */
import { Volume2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { SpeakerPort } from '../../lib/voice-chat/ports.ts';
import { browserSpeaker } from '../../lib/voice-chat/speech-synthesis.ts';

/** The sentence "Hear it" speaks, the same one the machine's reply voice speaks. */
export const PHONE_SAMPLE_LINE = 'Let me check the failing test.';

/** The name the choice goes by, everywhere it is shown. */
export const PHONE_VOICE_NAME = "Phone's own voice";

export function PhoneVoiceHearIt({ speaker }: { readonly speaker?: SpeakerPort | undefined }) {
  const own = useRef<SpeakerPort | null>(speaker ?? null);
  const [state, setState] = useState<'idle' | 'speaking' | 'failed'>('idle');
  useEffect(
    () => () => {
      own.current?.stop('automatic');
    },
    [],
  );
  const hear = (): void => {
    own.current ??= browserSpeaker();
    const device = own.current;
    if (!device.supported) {
      setState('failed');
      return;
    }
    // Inside the tap: a browser lets speech start only from one.
    device.unlock();
    setState('speaking');
    device.speak({ segments: [PHONE_SAMPLE_LINE], rate: 1 }, event => {
      if (event.type === 'end' || event.type === 'stopped') setState('idle');
      else if (event.type === 'error') setState('failed');
    });
  };
  return (
    <div className="fy-vs-field" data-voice-phone-hear="">
      <button
        type="button"
        className="kt-btn"
        disabled={state === 'speaking'}
        onClick={hear}
        data-voice-phone-hear-it=""
      >
        <Volume2 size={14} aria-hidden="true" /> {state === 'speaking' ? 'Speaking…' : 'Hear it'}
      </button>
      {state === 'failed' && (
        <p role="alert" className="fy-vs-note" data-tone="warn" data-voice-phone-failed="">
          This device has no voice to read with. Pick the machine&apos;s voice instead.
        </p>
      )}
    </div>
  );
}
