/**
 * SPEAK WHILE THE FERRET WORKS: the composition point of voice mode's live lines. It joins the pure reader of finished
 * `<voice>` lines (`lib/voice-mode/live-reader.ts`) to the machine's reply voice, which the voice-mode panel offers through
 * the voice-mode store (`LiveSink`). While voice mode is on, each line the ferret finishes is handed to the machine at once;
 * while it is off this does nothing at all and forgets everything, so a later voice mode starts from the rows of that moment.
 *
 * ONLY THE NEWEST MESSAGE SPEAKS (owner 2026-12-24, replacing the 2026-12-13/20 "every voice block is spoken, once" and the "older
 * turn goes on" rules). The moment the first closed voice line of a NEWER message is there, or the person's own new message is, everything
 * of the older ones stops with a plain hush (sound, the page's and the machine's queue, an end-of-turn reading; the ferret is told
 * nothing): `looked.newer` / `looked.newTurn` call the sink's `quiet()`. A line is said as it closes. Nothing is held for the end of
 * the turn any more.
 *
 * It hands the end-of-turn reading one thing back: `unsaid(pick, again)`, what of the NEWEST message of that reply was not played live (the
 * text itself when nothing of it was, the lines not played when some were, nothing when all were), so a line that failed to play, or
 * was cut off, is still heard.
 */
import { useEffect, useRef } from 'react';
import { createLiveReader, type LiveReader, type LiveRow, type ReplyWords } from '../lib/voice-mode/live-reader.ts';
import { useReadAloudController } from './use-read-aloud.ts';
import { isPersonsRow, type LineKind } from '../../contract/index.ts';
import type { LiveSink } from '../lib/voice-mode/live-lines.ts';

export interface LiveVoiceLinesInput {
  /** Voice mode is on for this ferret. */
  readonly active: boolean;
  readonly rows: readonly LiveRow[];
  /** The daemon's live word on whose turn it is (`turn.live`) and the state itself. */
  readonly live: boolean;
  readonly visible: boolean;
  /**
   * "Speak progress" (device setting, off by default in the app). Off: a line is still said as it closes, and only one thing is left
   * out (never said, never read at the end): a line whose message was already followed by a tool call when the line lands, which
   * is narration, not the answer. The first line of the turn (the opener) is never left out. Absent or on: every line is said.
   * Nothing is HELD any more (owner 2026-12-24: "when the text is already there, the speaking lags quite awhile").
   */
  readonly speakProgress?: boolean;
  /** The ferret is working on a turn (the daemon's `working`): with `turnAt`, what proves the turn ended, so a block left unclosed is the spoken answer. */
  readonly working?: boolean;
  /**
   * The daemon's `turnStateAt` (when the turn state last changed). The turn is over only when the state is not `working` AND was
   * set at or after the person's last message. An earlier state is the PREVIOUS turn's (Chat draws the transcript before it applies
   * the state), so it proves nothing about this one.
   */
  readonly turnAt?: string;
  /** The voice-mode panel's machine voice, or `undefined` while there is none (the panel is not up yet, or it went to the phone). */
  readonly sink: () => LiveSink | undefined;
  /** Hears the person cutting the voice off (talking over it, typing, muting it); returns how to stop hearing. Absent: nothing to hear. */
  readonly onCut?: (listener: (kind?: 'retire') => boolean | undefined) => () => void;
}

export function useLiveVoiceLines(input: LiveVoiceLinesInput): {
  readonly unsaid: (pick: ReplyWords, again?: () => void) => string;
} {
  const reader = useRef<LiveReader | null>(null);
  reader.current ??= createLiveReader();
  /** The page's one reading (the end-of-turn reading and its queue): a newer message stops it too. */
  const reading = useReadAloudController();
  const latest = useRef(input);
  latest.current = input;
  const { active, rows, live, visible } = input;
  /** Speak progress is off: a line whose message a tool call already followed is left out. */
  const quiet = input.speakProgress === false;
  const personAt = rows.findLast(isPersonsRow)?.at;
  const stateAt = input.turnAt === undefined ? Number.NaN : Date.parse(input.turnAt);
  /** This turn's end is confirmed: the state is not `working` and is dated no earlier than the person's message. */
  // A notice's row (or a pointer, a ferret's message) may be on the page before the state says `working`: while a user row is dated after the state,
  // the turn's end is not confirmed, and an unfinished block after it is not taken as final.
  const userAt = rows.findLast(row => row.kind === 'user')?.at;
  const ended =
    input.working !== true &&
    personAt !== undefined &&
    stateAt >= personAt &&
    !(userAt !== undefined && userAt > stateAt);

  // The rows and the turn are what say the conversation moved; the sink is read through `latest`.
  useEffect(() => {
    const current = reader.current;
    if (current === null) return;
    if (!active) {
      current.reset();
      return;
    }
    const sink = latest.current.sink();
    const looked = current.observe(rows.map(landedRow), {
      live,
      visible,
      ended: live && ended,
      now: Date.now(),
      ...(quiet ? { quiet } : {}),
    });
    // The person typed or spoke a new message, or a NEWER message has its first closed line: whatever the voice still had of the
    // older ones stops at once, before a word of the new one is said (a plain hush: the ferret is not told it was cut).
    // Speak progress off leaves out the narration a tool call already followed when the line lands; the opener is never left out.
    // The reader does the leaving out (`quiet`): what it leaves out is still owed, and the end of the turn says it when no newer message
    // has spoken. A newer message that is left out entirely is no speaker, so it stops nothing and the older one is still the newest.
    const spoken = looked.lines;
    if (looked.newTurn === true || looked.newer === true) {
      sink?.quiet();
      // The end-of-turn reading of an older message, said or queued, goes with it (plain: the ferret is not told it was cut).
      reading.stop('automatic');
    }
    say(current, sink, spoken);
    if (!quiet && looked.progress.length > 0) sink?.outdate(looked.progress);
  }, [active, rows, live, visible, ended, quiet, reading]);

  // The person cut the voice off: the rest of this turn is never said (a line still being written is consumed, the end of the turn says nothing).
  useEffect(() => {
    if (!active) return undefined;
    return latest.current.onCut?.(kind => {
      // A sent turn (`retire`) ends the OLD answer, sound or no sound, unless its own row is already on the page (then `false`: nothing is
      // marked and nothing hushed). The person cutting in stops what stands before the next user row.
      if (kind === 'retire') return reader.current?.retire(Date.now());
      reader.current?.cut();
      return undefined;
    });
  }, [active]);

  // The tab goes to the background: a line waiting or playing stops the way a reading does (a plain hush, no cut, no note).
  useEffect(() => {
    if (active && !visible) latest.current.sink()?.quiet();
  }, [active, visible]);

  // Voice mode off: this is the person's own Auto-read, which reads the reply whole (a reply with no `<voice>` block included).
  const unsaid = useRef((pick: ReplyWords, again?: () => void): string =>
    latest.current.active ? (reader.current?.unsaid(pick, again) ?? pick.markdown) : pick.markdown,
  );
  return { unsaid: unsaid.current };
}

/**
 * A row of the transcript is the harness's FINISHED message (its files get a message only when it is finished; a reply still
 * growing is a draft, `docs/reply-streaming.md`, whose row id is `draft:<id>`), so an unclosed `<voice>` block in it is its spoken
 * answer and is said NOW, not once something comes after it or the turn's state moves. Only a draft is never taken as final.
 */
const landedRow = (row: LiveRow): LiveRow => (row.id.startsWith('draft:') ? row : { ...row, landed: true });

/**
 * Hands lines to the voice, in order. A voice that cannot take a line leaves it to the reading at the end of the turn; one that can
 * is told what became of it.
 */
function say(
  reader: LiveReader,
  sink: LiveSink | undefined,
  lines: readonly { id: string; text: string; kind: LineKind }[],
): void {
  for (const line of lines) {
    const settled = reader.accepted(line.id);
    if (sink?.say(line, settled) !== true) settled('unplayed');
  }
}
