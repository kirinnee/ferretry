/**
 * What one voice-mode SESSION remembers across the streams it opens: whose voice reads it (`session-voice.ts`), whether a reading
 * or live line is catching up, and the live lines that waited for a stream while the last one was lost. A reopen runs the panel's
 * stream effect again; none of this is reset by it.
 */
import { useEffect, useMemo, useState } from 'react';
import type { LiveLines, PendingLine } from '../lib/voice-mode/live-lines.ts';
import { createSessionVoice, createWaitingMeter } from '../lib/voice-mode/session-voice.ts';

/** The lines that waited for a stream when it was lost, for the next stream's lines to say. */
interface LineCarry {
  /** The stream is going away: what waits for one is kept. */
  readonly keep: (lines: LiveLines | undefined) => void;
  /** The next stream is open: what was kept is said by the machine, in the order it came; with the reply voice muted, none of it is. */
  readonly give: (lines: LiveLines | undefined, replyMuted: boolean) => void;
}

export function useSessionVoice(machine: string) {
  const [gone, setGone] = useState(false);
  const [catchingUp, setCatchingUp] = useState(false);
  const voice = useMemo(
    () =>
      createSessionVoice((reason, say) => {
        console.info('[voice-mode] reply voice', { from: 'machine', to: 'device', reason });
        if (say) setGone(true);
      }),
    [],
  );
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
      give: (lines: LiveLines | undefined, replyMuted: boolean) => {
        if (replyMuted) for (const each of held) each.ended('hushed');
        else lines?.adopt(held);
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
    waiting,
    catchingUp,
    carry: carry as LineCarry,
    goneSentence: gone ? ` ${machine}'s voice stopped working, so this phone's voice reads the rest.` : '',
  };
}
