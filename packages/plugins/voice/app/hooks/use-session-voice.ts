/**
 * What one voice-mode SESSION remembers across the streams it opens: whose voice reads it (`session-voice.ts`: one voice for the whole call), whether a reading
 * or live line is catching up, and the live lines that waited for a stream while the last one was lost. A reopen runs the panel's
 * stream effect again; none of this is reset by it.
 */
import { useEffect, useMemo, useState } from 'react';
import type { LiveLines, PendingLine } from '../lib/voice-mode/live-lines.ts';
import type { SpeakerPort } from '../lib/voice-chat/ports.ts';
import { chooseLocalVoice } from '../lib/voice-chat/voice-choice.ts';
import { REPLY_NO_ROOM } from '../lib/voice-mode/machine-speaker.ts';
import {
  createSessionVoice,
  createWaitingMeter,
  type DeviceCall,
  findLocalVoice,
} from '../lib/voice-mode/session-voice.ts';

/** The lines that waited for a stream when it was lost, for the next stream's lines to say. */
interface LineCarry {
  /** The stream is going away: what waits for one is kept. */
  readonly keep: (lines: LiveLines | undefined) => void;
  /** The next stream is open: what was kept is said by the machine, in the order it came. */
  readonly give: (lines: LiveLines | undefined) => void;
}

const after = (fn: () => void, ms: number): (() => void) => {
  const timer = setTimeout(fn, ms);
  return () => clearTimeout(timer);
};

/** Whether this device can read by itself: it has a voice that keeps the text on it. */
const hasLocalVoice = (speaker: SpeakerPort): boolean => {
  try {
    return speaker.supported && chooseLocalVoice(speaker.voices(), 'en-US') !== null;
  } catch {
    return false;
  }
};

export function useSessionVoice(machine: string, speaker: SpeakerPort) {
  const [gone, setGone] = useState<false | 'stopped' | 'installing' | 'no-room'>(false);
  const [catchingUp, setCatchingUp] = useState(false);
  /** This device has the call, by the call's own decision. */
  const [deviceCall, setDeviceCall] = useState<DeviceCall | null>(null);
  const voice = useMemo(
    () =>
      createSessionVoice({
        onBroken: (broken, reason) => {
          // The machine's voice stopped: nothing is spoken (the browser's voice never takes over), the text stays in the chat and the next
          // message tries the machine's voice again; it speaking again ends the sentence.
          console.info('[voice-mode] reply voice', { broken, ...(reason === undefined ? {} : { reason }) });
          const why = reason === 'installing' ? 'installing' : reason === REPLY_NO_ROOM ? 'no-room' : 'stopped';
          setGone(broken ? why : false);
        },
        onDevice: call => {
          console.info('[voice-mode] this device reads', call ?? 'no more');
          setDeviceCall(call);
        },
        findVoice: found =>
          speaker.supported ? findLocalVoice(() => hasLocalVoice(speaker), after, found) : found(false),
        after,
      }),
    [speaker],
  );
  useEffect(() => () => voice.end(), [voice]);
  const waiting = useMemo(() => createWaitingMeter(setCatchingUp), []);
  const carry = useMemo(() => {
    let held: readonly PendingLine[] = [];
    /** The panel has left for good: a line kept after that (its stream closes last) is told it was not played at once. */
    let left = false;
    const tellUnplayed = (): void => {
      for (const each of held) each.ended('unplayed');
      held = [];
    };
    return {
      keep: (lines: LiveLines | undefined) => {
        held = [...held, ...(lines?.takePending() ?? [])];
        if (left) tellUnplayed();
      },
      give: (lines: LiveLines | undefined) => {
        lines?.adopt(held);
        held = [];
      },
      open: () => {
        left = false;
      },
      // The panel leaving for good (not a reopen): what still waited for a stream is told it was not played.
      drop: () => {
        left = true;
        tellUnplayed();
      },
    };
  }, []);
  useEffect(() => {
    carry.open();
    return carry.drop;
  }, [carry]);
  return {
    voice,
    deviceCall,
    waiting,
    catchingUp,
    carry: carry as LineCarry,
    goneSentence:
      gone === 'installing'
        ? ' The voice is still installing.'
        : gone === 'no-room'
          ? ` ${machine} has too little free memory for its voice. Nothing is spoken; the words stay in the chat, and the next message tries it again.`
          : gone === 'stopped'
            ? ` ${machine}'s voice stopped. Nothing is spoken; the words stay in the chat, and the next message tries it again.`
            : '',
  };
}
