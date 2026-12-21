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

export interface LiveVoiceLinesInput {
  /** Voice mode is on for this ferret. */
  readonly active: boolean;
  readonly rows: readonly LiveRow[];
  /** The daemon's live word on whose turn it is (`turn.live`) and the state itself. */
  readonly live: boolean;
  readonly visible: boolean;
  /**
   * "Speak progress" (device setting, off by default in the app). Off: while the ferret is `working` only the FIRST line of the
   * turn (its opener, or the clarifying question it stops on) is said as it closes; the lines after it are HELD, and a tool the
   * ferret uses after one drops NOTHING (every block is spoken once): the lines still held when the turn ends (the narration and
   * its answer, in order) are said then — or, when the state never proves the end, once the rows stay still for `settleMs`.
   * Absent or on: every line is said as it closes, as before.
   */
  readonly speakProgress?: boolean;
  /** The ferret is working on a turn (the daemon's `working`). Only read while `speakProgress` is off. */
  readonly working?: boolean;
  /**
   * The daemon's `turnStateAt` (when the turn state last changed). Only read while `speakProgress` is off: the turn is over only
   * when the state is not `working` AND was set at or after the person's last message. An earlier state is the PREVIOUS turn's
   * (Chat draws the transcript before it applies the state), so it proves nothing about this one.
   */
  readonly turnAt?: string;
  /**
   * How long the rows must stay still before lines held against an UNDATED state are said anyway (Speak progress off). The
   * daemon can miss a whole short turn between two looks and never record `working`, so `turnAt` stays the previous turn's;
   * holding may only DEFER a line, never drop the turn's answer. Default {@link HELD_SETTLE_MS}.
   */
  readonly settleMs?: number;
  /** The voice-mode panel's machine voice, or `undefined` while there is none (the panel is not up yet, or it went to the phone). */
  readonly sink: () => LiveSink | undefined;
  /** Hears the person cutting the voice off (talking over it, typing, muting it); returns how to stop hearing. Absent: nothing to hear. */
  readonly onCut?: (listener: () => void) => () => void;
}

/**
 * Longer than the daemon's look after a delivery (2 s) plus the state's trip to the page: by then a turn still running has
 * been seen `working` (and its lines stay held), so a state still not dated after the message is a turn the daemon missed.
 */
const HELD_SETTLE_MS = 5_000;

export function useLiveVoiceLines(input: LiveVoiceLinesInput): {
  readonly unsaid: (pick: ReplyWords, again?: () => void) => string;
} {
  const reader = useRef<LiveReader | null>(null);
  reader.current ??= createLiveReader();
  const latest = useRef(input);
  latest.current = input;
  const { active, rows, live, visible } = input;
  /** Speak progress is off: only the opener is said while the ferret works; the rest is held and said when the turn ends, never dropped. */
  const quiet = input.speakProgress === false;
  const personAt = rows.findLast(row => row.kind === 'user' && row.peer === undefined)?.at;
  const stateAt = input.turnAt === undefined ? Number.NaN : Date.parse(input.turnAt);
  /** This turn's end is confirmed: the state is not `working` and is dated no earlier than the person's message. */
  const ended = input.working !== true && personAt !== undefined && stateAt >= personAt;
  const holding = quiet && !ended;
  /** The state proves neither way (not `working`, dated before the message): held lines are said once the rows go still. */
  const undated = holding && input.working !== true;
  const settleMs = input.settleMs ?? HELD_SETTLE_MS;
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
    const looked = current.observe(rows.map(landedRow), { live, visible, ended: live && ended });
    // The person typed or spoke a new message. The voice of the turn before it is NOT stopped (only the person cutting in stops it:
    // `onCut`, a stop or the tab going away): what that turn still said is spoken, and this turn's lines follow it, in order. The
    // last words of that turn that closed in the same look as the message are said with them, at once.
    const carried = new Set(looked.earlier);
    const before = looked.newTurn === true ? held.current.splice(0) : [];
    // A tool call never drops a block: Speak progress off only HOLDS what is not the opener until the turn ends, and a held line is
    // said then, in order, whether or not the ferret used a tool after it (owner 2026-12-20: every `<voice>` block is spoken, once).
    // The turn is over (or progress is spoken): whatever was held is the reply, and is said now, oldest first.
    const due = [
      ...before,
      ...looked.lines.filter(line => carried.has(line.id)),
      ...(holding ? [] : held.current.splice(0)),
    ];
    // The opener is never held: it is what tells the person the ferret has started, before any tool runs.
    const now = looked.lines.filter(line => !carried.has(line.id));
    const said = now.filter(line => !holding || line.kind === 'first');
    say(current, sink, due, said, visible);
    if (holding) held.current.push(...now.filter(line => line.kind !== 'first'));
    // Speak progress off never takes a closed block out of the machine's queue: what was held is said whole, tool or no tool after it.
    if (!quiet && looked.progress.length > 0) sink?.outdate(looked.progress);
  }, [active, rows, live, visible, holding, ended, quiet]);

  // No proof either way: once the transcript stays still for the settle, what is held is the reply of a turn the daemon missed. The
  // wait restarts only when the transcript CHANGES (a new row, a row that grew), never on a new array of equal rows: the chat
  // republishes the same rows on every refresh, and a wait those reset would hold the answer for as long as the page keeps polling.
  const stillness = transcriptSignature(rows);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the transcript's signature is the trigger that restarts the wait
  useEffect(() => {
    if (!active || !undated) return undefined;
    const timer = setTimeout(() => {
      const current = reader.current;
      if (current === null) return;
      const now = latest.current;
      say(current, now.sink(), held.current.splice(0), [], now.visible);
    }, settleMs);
    return () => clearTimeout(timer);
  }, [active, undated, stillness, settleMs]);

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

/** What the transcript says, not which array carries it: the row count, the last row and how much of it is written. */
function transcriptSignature(rows: readonly LiveRow[]): string {
  const last = rows.at(-1);
  return `${rows.length}|${last?.id ?? ''}|${last?.text.length ?? 0}`;
}

/**
 * Hands lines to the voice, the released held ones (`due`) first. A voice that cannot take a line leaves it to the reading at the
 * end of the turn; one that can is told what became of it. A HELD line is never started from a hidden tab (the person left while
 * it was held): it is left to that reading too.
 */
function say(
  reader: LiveReader,
  sink: LiveSink | undefined,
  due: readonly { id: string; text: string; kind: LineKind }[],
  fresh: readonly { id: string; text: string; kind: LineKind }[],
  visible: boolean,
): void {
  const flushed = new Set(due.map(line => line.id));
  for (const line of [...due, ...fresh]) {
    const settled = reader.accepted(line.id);
    if ((flushed.has(line.id) && !visible) || sink?.say(line, settled) !== true) settled('unplayed');
  }
}
