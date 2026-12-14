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
import type { LineKind } from '../../contract/index.ts';
import type { LiveSink } from '../lib/voice-mode/live-lines.ts';

interface LiveTurn {
  readonly state: 'working' | 'your-turn' | 'needs-input' | null;
  readonly at?: string;
}

/**
 * The turn that owns the latest rows is over. The transcript's own word decides first: the harness ended a turn at or after the
 * person's latest message and the ferret wrote nothing after it. That holds even when the daemon never saw the turn working
 * (it ended between two looks), so the state and its date still are the previous turn's. Otherwise the state decides: it is not
 * `working`, and was not set before that turn's person message.
 */
function turnOver(rows: readonly LiveRow[], turn: LiveTurn | undefined): boolean {
  const asked = rows.findLastIndex(row => row.kind === 'user' && row.peer === undefined);
  const ended = rows.findLastIndex(row => row.endsTurn === true);
  if (
    ended >= asked &&
    ended >= 0 &&
    !rows.slice(ended + 1).some(row => row.kind === 'assistant' || row.kind === 'tool')
  )
    return true;
  if (turn === undefined || turn.state === null) return true;
  if (turn.state === 'working') return false;
  const began = rows.findLast(row => row.kind === 'user' && row.peer === undefined)?.at;
  const set = turn.at === undefined ? Number.NaN : Date.parse(turn.at);
  return began === undefined || !Number.isFinite(set) || set >= began;
}

/** The ferret used a tool after the row this line (`<row id>#<n>`, the reader's line id) came from, before the person's latest message. */
function workedAfter(rows: readonly LiveRow[], lineId: string): boolean {
  const from = rows.findIndex(row => row.id === lineId.slice(0, lineId.lastIndexOf('#')));
  const asked = rows.findLastIndex(row => row.kind === 'user' && row.peer === undefined);
  return from !== -1 && rows.slice(from + 1, asked === -1 ? undefined : asked).some(row => row.kind === 'tool');
}

export interface LiveVoiceLinesInput {
  /** Voice mode is on for this ferret. */
  readonly active: boolean;
  readonly rows: readonly LiveRow[];
  /** The daemon's live word on whose turn it is (`turn.live`) and the state itself. */
  readonly live: boolean;
  readonly visible: boolean;
  /**
   * "Speak progress" (device setting, off by default in the app). Off: while the ferret is `working` only the FIRST line of the
   * turn (its opener, or the clarifying question it stops on) is said as it closes; the lines after it are HELD, one that proves
   * to be progress (the ferret used a tool after it) is dropped and never said (whatever turn state the transcript is drawn against:
   * it can be drawn before the state moves), and the lines still held when the turn ends
   * (its answer) are said then. Absent or on: every line is said as it closes, as before.
   */
  readonly speakProgress?: boolean;
  /**
   * The daemon's turn state AND the instant it was set (`turnState`, `turnStateAt`). Only read while `speakProgress` is off, to
   * judge whether the turn that OWNS the held lines is over: a state dated before that turn began (the latest person message in
   * the rows) is the PREVIOUS turn's, and counts as working. Chat draws the transcript before it applies the new state, so the
   * state alone cannot say it. A state that dates nothing, or rows that do, are judged by the state alone.
   */
  readonly turn?: LiveTurn;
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
  /** Speak progress is off: progress is never said, whatever the turn state the transcript is drawn against. */
  const quiet = input.speakProgress === false;
  const holding = quiet && !turnOver(rows, input.turn);
  /** Lines the reader has handed out that are held back until the turn ends (Speak progress off). */
  const held = useRef<{ id: string; text: string; kind: LineKind }[]>([]);

  // The rows and the turn are what say the conversation moved; the sink is read through `latest`.
  useEffect(() => {
    const current = reader.current;
    if (current === null) return;
    if (!active) {
      current.reset();
      held.current = [];
      return;
    }
    const sink = latest.current.sink();
    const looked = current.observe(rows, { live, visible });
    // The person typed or spoke a new message: the voice stops saying the turn before it (before this turn's own lines are handed on).
    if (looked.newTurn === true) latest.current.onNewTurn?.();
    // Progress is known only AFTER the fact (a tool followed): a held line that proves to be progress is never said. A line that
    // arrives in the same update as the tool call after it is progress too, so it is judged here as well (the opener never is).
    const gone = new Set(looked.progress);
    if (gone.size > 0) {
      for (const line of held.current) if (gone.has(line.id)) current.accepted(line.id)('dropped');
      held.current = held.current.filter(line => !gone.has(line.id));
    }
    // A new turn while lines of the turn before are still held. One the ferret used a tool after (before the new message) was
    // progress: the reader starts the new turn afresh and never reports it, so it is judged here and dropped. Any other may be
    // that turn's answer, whose end was never seen: it is said now rather than lost, an extra line being the lesser evil.
    const orphaned = looked.newTurn === true ? held.current.splice(0).filter(line => !workedAfter(rows, line.id)) : [];
    const sameUpdate = (line: { id: string; kind: LineKind }): boolean => line.kind !== 'first' && gone.has(line.id);
    // This holds in ANY turn state: the transcript can be drawn before the turn state moves, so `your-turn` is no proof it is the answer.
    const progressNow = (line: { id: string; kind: LineKind }): boolean => quiet && sameUpdate(line);
    for (const line of looked.lines) if (progressNow(line)) current.accepted(line.id)('dropped');
    // The turn is over (or progress is spoken): whatever was held is the reply, and is said now, oldest first.
    const due = [...orphaned, ...(holding ? [] : held.current.splice(0))];
    const flushed = new Set(due.map(line => line.id));
    // The opener is never held: it is what tells the person the ferret has started, before any tool runs.
    const said = looked.lines.filter(line => !progressNow(line) && (!holding || line.kind === 'first'));
    for (const line of [...due, ...said]) {
      // A voice that cannot take the line leaves it to the reading at the end of the turn. One that can is told what became of it.
      // A HELD line is never started from a hidden tab (the person left while it was held): it is left to that reading too.
      const settled = current.accepted(line.id);
      if ((flushed.has(line.id) && !visible) || sink?.say(line, settled) !== true) settled('unplayed');
    }
    if (holding) held.current.push(...looked.lines.filter(line => line.kind !== 'first' && !gone.has(line.id)));
    if (looked.progress.length > 0) sink?.outdate(looked.progress);
  }, [active, rows, live, visible, quiet, holding]);

  // The person cut the voice off: the rest of this turn is never said (a line still being written is consumed, the end of the turn says nothing).
  useEffect(() => {
    if (!active) return undefined;
    return latest.current.onCut?.(() => {
      held.current = [];
      reader.current?.cut();
    });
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
