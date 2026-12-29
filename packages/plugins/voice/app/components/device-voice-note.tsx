/**
 * WHOSE VOICE READS THIS CALL, said once at its start when it is this device's own and not by choice (`session-voice.ts`): why, and, on a
 * computer that is too slow, the one press that takes its voice anyway. Above it, while this device waits for a tap before it may speak
 * (`silent-voice.ts`), the button that lets it.
 *
 * The line goes by itself a while after this device's first word: whoever wonders about the voice finds the answer, and then the call has the
 * room. Settings keeps the reason and the same choice. With no voice at all it stays, or the silence would be without a word.
 */
import { Volume2, X } from 'lucide-react';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { silentVoice } from '../lib/voice-chat/silent-voice.ts';
import { type DeviceCall, deviceCallSentence } from '../lib/voice-mode/session-voice.ts';
import { Button } from '../shell-voice.ts';

/** How long the line stays after this device's first word, and after a press on its choice. */
const STAYS_MS = 15_000;

export interface DeviceVoiceNoteProps {
  readonly machine: string;
  /** This device's call; `null` when the computer reads, or the person chose this device. */
  readonly device: DeviceCall | null;
  /** Takes the computer's voice anyway. Its answer: whether for this call, or (this device has begun) from the next one on. */
  readonly takeAnyway: () => 'now' | 'next';
  /** This device's voice is being heard. */
  readonly reading: boolean;
  /** A suite supplies its own {@link STAYS_MS}. */
  readonly staysMs?: number;
}

export function DeviceVoiceNote({
  machine,
  device,
  takeAnyway,
  reading,
  staysMs = STAYS_MS,
}: DeviceVoiceNoteProps) {
  const again = useSyncExternalStore(silentVoice.subscribe, silentVoice.get, () => null);
  const [closed, setClosed] = useState<DeviceCall | null>(null);
  const [next, setNext] = useState(false);
  const [heard, setHeard] = useState<DeviceCall | null>(null);
  useEffect(() => {
    if (reading && device !== null) setHeard(device);
  }, [reading, device]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a press on the choice changes the words, and they get their own while.
  useEffect(() => {
    if (heard === null || heard !== device) return undefined;
    const timer = setTimeout(() => setClosed(heard), staysMs);
    return () => clearTimeout(timer);
  }, [heard, device, next, staysMs]);
  // None installed is an old state with its own offer to install one: said here only when nobody can read at all.
  const shown = device !== null && closed !== device && (device.why !== 'not_installed' || device.mute);
  return (
    <>
      {again === null ? null : (
        <p className="fy-voice-mode-notice" data-voice-mode-hear="" role="status">
          <span>This device waits for your tap before it reads aloud.</span>
          <Button data-voice-mode-hear-reply="" onClick={again} type="button">
            <Volume2 aria-hidden="true" size={16} /> Hear the reply
          </Button>
        </p>
      )}
      {shown ? (
        <div className="fy-voice-device-note">
          <p
            className="fy-voice-mode-notice fy-voice-mode-notice--device"
            data-voice-mode-device-reads={device.why}
            role="status"
          >
            <span>
              {next ? `${machine}'s voice reads from the next call on.` : deviceCallSentence(machine, device)}
            </span>
            {device.why === 'too_slow' && !next ? (
              <Button
                data-voice-mode-anyway=""
                onClick={() => {
                  if (takeAnyway() === 'next') setNext(true);
                }}
                type="button"
              >
                Use {machine}&apos;s voice anyway
              </Button>
            ) : null}
            <Button aria-label="Dismiss" onClick={() => setClosed(device)} type="button" variant="ghost">
              <X aria-hidden="true" size={16} />
            </Button>
          </p>
        </div>
      ) : null}
    </>
  );
}
