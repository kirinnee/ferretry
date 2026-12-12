/**
 * SPEAK WHILE THE FERRET WORKS: the composition point of voice mode's live lines. It joins the pure reader of finished
 * `<voice>` lines (`lib/voice-mode/live-reader.ts`) to the machine's reply voice, which the voice-mode panel offers through
 * the voice-mode store (`LiveSink`). While voice mode is on, each line the ferret finishes is handed to the machine at once;
 * while it is off this does nothing at all and forgets everything, so a later voice mode starts from the rows of that moment.
 *
 * It hands the end-of-turn reading one thing back: `unsaid(pick, again)`, what of that reply was not played live (the text itself
 * when nothing of it was, the lines not played when some were, nothing when all were), so Auto-read says every line once and
 * a line that failed to play, or was cut off, is still heard.
 */
import { useEffect, useRef } from 'react';
import { createLiveReader, type LiveReader, type LiveRow, type ReplyWords } from '../lib/voice-mode/live-reader.ts';
import type { LiveSink } from '../lib/voice-mode/live-lines.ts';

export interface LiveVoiceLinesInput {
  /** Voice mode is on for this ferret. */
  readonly active: boolean;
  readonly rows: readonly LiveRow[];
  /** The daemon's live word on whose turn it is (`turn.live`) and the state itself. */
  readonly live: boolean;
  readonly visible: boolean;
  /** The voice-mode panel's machine voice, or `undefined` while there is none (the panel is not up yet, or it went to the phone). */
  readonly sink: () => LiveSink | undefined;
  /** Hears the person cutting the voice off (talking over it, typing, muting it); returns how to stop hearing. Absent: nothing to hear. */
  readonly onCut?: (listener: () => void) => () => void;
  /** A new turn began (the person sent a message) while the voice may still be saying the one before: whatever is playing or waiting is stopped. */
  readonly onNewTurn?: () => void;
}

export function useLiveVoiceLines(input: LiveVoiceLinesInput): {
  readonly unsaid: (pick: ReplyWords, again?: () => void) => string;
} {
  const reader = useRef<LiveReader | null>(null);
  reader.current ??= createLiveReader();
  const latest = useRef(input);
  latest.current = input;
  const { active, rows, live, visible } = input;

  // The rows and the turn are what say the conversation moved; the sink is read through `latest`.
  useEffect(() => {
    const current = reader.current;
    if (current === null) return;
    if (!active) {
      current.reset();
      return;
    }
    const sink = latest.current.sink();
    const looked = current.observe(rows, { live, visible });
    // The person typed or spoke a new message: the voice stops saying the turn before it (before this turn's own lines are handed on).
    if (looked.newTurn === true) latest.current.onNewTurn?.();
    for (const line of looked.lines) {
      // A voice that cannot take the line leaves it to the reading at the end of the turn. One that can is told what became of it.
      const settled = current.accepted(line.id);
      if (sink?.say(line, settled) !== true) settled('unplayed');
    }
    if (looked.progress.length > 0) sink?.outdate(looked.progress);
  }, [active, rows, live, visible]);

  // The person cut the voice off: the rest of this turn is never said (a line still being written is consumed, the end of the turn says nothing).
  useEffect(() => {
    if (!active) return undefined;
    return latest.current.onCut?.(() => reader.current?.cut());
  }, [active]);

  // The tab goes to the background: a line waiting or playing stops the way a reading does (a plain hush, no cut, no note).
  useEffect(() => {
    if (active && !visible) latest.current.sink()?.quiet();
  }, [active, visible]);

  const unsaid = useRef(
    (pick: ReplyWords, again?: () => void): string => reader.current?.unsaid(pick, again) ?? pick.markdown,
  );
  return { unsaid: unsaid.current };
}
