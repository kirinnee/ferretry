/**
 * WHICH `<voice>` LINES OF A STREAMING REPLY ARE NEW. Pure and small: a reader over the rows the chat shows, with no clock and
 * no browser object. Each time the rows change it says which spoken lines have just been FINISHED (closing tag written) and
 * were not yet handed on, in order, each with what it is for (the `first` of the turn, or just a `line`), and which lines are by now
 * KNOWN to be progress. A line is known to be progress only when the ferret went on to use a tool after it (a turn's result is
 * never followed by one): the turn state is no evidence, because the last line of a result is read before the turn says it ended.
 * Whatever is not known to be progress is kept.
 *
 * WHAT IT NEVER DOES. It never hands on a line that was already there when it started looking (voice mode switched on in a
 * conversation with history: the FIRST look, whatever copy it is of the rows, is the history mark and is taken once, at switch-on, never
 * again on a reconnect), a line of a tab nobody is looking at, or a line still being written (the grammar's `open` line is drawn,
 * never said). A later look at a copy the daemon has not confirmed (a transcript reconnecting) hands on nothing and consumes
 * nothing: what closed meanwhile is said once the daemon's own word is back, so a block that closed after the switch-on during a
 * reconnect is never lost.
 *
 * ONLY THE NEWEST MESSAGE SPEAKS (owner 2026-12-24: "the moment our voice runs, it SHOULD interrupt and prevent the previous message
 * from being said"). A MESSAGE is one assistant row (followed by its `speechId`, else its id); several voice blocks of the SAME message are
 * all said, in order. The look in which the first closed voice line of a NEWER message appears says `newer`: whatever the voice still
 * had of an older message (sound, queues, held lines, the end-of-turn reading) stops, and an older message's lines are never offered
 * again. The person's own new message (said, sent or typed) says `newTurn` and stops everything older the same way, so a block that
 * closes in the same look as it is NEVER said (it used to be the turn before's last words: that rule is over). A message with no
 * voice line stops nothing. Both stops are a plain hush: the ferret is not told it was cut (only the person cutting in is told).
 *
 * A LINE IS KNOWN BY ITS ID: its row and its place in the row. Its words are not an identity (a result can open with the very
 * sentence a progress line said), so progress, playback and the end-of-turn reading all follow ids.
 *
 * VOICE MODE SPEAKS ONLY THE `<voice>` BLOCKS THAT ARRIVE AFTER IT WAS TURNED ON (owner call 2026-12-20: "voice mode mid-reply shouldn't
 * cause the old reply and onwards to speak"). What a silent look finds already on screen (the first look, or a copy the daemon has
 * not confirmed) is HISTORY: its lines are never said live, and the end-of-turn reading never says them either, nor the plain text
 * of a reply that was already under way (only the `<voice>` blocks that closed after the switch-on are owed from it).
 *
 * `unsaid` answers one question for the end-of-turn reading: which of the reply's spoken lines were not said live? Each line
 * handed on is followed to what became of it: `played`, `hushed` (the tab went to the background) and `dropped` (outdated, or
 * the person cut in) are never read again, `failed` and `unplayed` (a piece
 * failed, the panel went away) are read, and a line still being said counts as said. When the answer is nothing only
 * because lines are still being made or said, the reader keeps the reading waiting: if one of them then FAILS, the reading is
 * handed back to be tried again with what is owed then (a late failure never silences a reply).
 *
 * THE PERSON CUTTING IN (`cut`): talking over the voice, typing, or Mute reply voice ends the turn for the voice. Every line still
 * waiting is dropped for good, no later line of that turn is said, and its end-of-turn reading says nothing. The next turn, which
 * starts with the person's next message, starts clean. A turn that begins with the person's bare stop (`silencesTurn`) starts as
 * cut: its reply ("Waiting.") is shown, and neither a line nor the end-of-turn reading says it.
 */

/**
 * The closed `<voice>` lines of one row's text, in order (an open line, still being written, is not one). `final`: the row is
 * finished (anything came after it, or the turn ended), so a block it left unclosed is the spoken answer and counts as a line. The grammar is
 * Conversation's `splitVoice`; this contract is handed it rather than importing it (a plugin contract does not import another's),
 * and the app's `live-reader.ts` binds it.
 */
export type ClosedLines = (text: string, final: boolean) => readonly string[];
/** What a spoken line is for: the `first` of a turn is never outdated; any other line is outdated only once it is known to be progress. */
export type LineKind = 'first' | 'line';

/** What became of a line that was handed to the voice. */
export type LineOutcome = 'played' | 'dropped' | 'hushed' | 'failed' | 'unplayed';

/** The reply the end-of-turn reading picked: its words, and the rows they came from (none for a silent turn or a question). */
export interface ReplyWords {
  readonly markdown: string;
  readonly rows?: readonly { readonly id: string; readonly text: string; readonly speechId?: string }[];
}

export { isPersonsRow } from './not-the-person.ts';
import { parseHandoffPointer } from './cleanup/plumbing.ts';
import { isPersonsRow, notThePersonsWords } from './not-the-person.ts';

export interface LiveRow {
  readonly id: string;
  readonly kind: string;
  readonly text: string;
  /**
   * The id of the growing reply draft this row replaced (`docs/reply-streaming.md`). The reader follows a row by
   * `speechId ?? id`, so a draft and the message that covered it are ONE row: lines the draft already closed are not said again.
   */
  readonly speechId?: string;
  /**
   * The row is the transcript's finished message of a reply that was a draft (it carries a `speechId`): a `<voice>` block it leaves
   * unclosed is its spoken answer and is said NOW, not once something comes after it. Absent on a draft, on a row that may still be
   * growing and on the tail host's growing records.
   */
  readonly landed?: true;
  /** When the row was logged (ms): the voice compares it with the turn state's date. */
  readonly at?: number;
  readonly sent?: unknown;
  readonly pack?: unknown;
  readonly peer?: unknown;
}

interface LiveObservation {
  /** The rows are the daemon's live word, not this device's cached copy. */
  readonly live: boolean;
  /**
   * The turn is over (the daemon's word, dated after the person's last message): every row of it is final, so a `<voice>` block a
   * row left unclosed is its spoken answer and is said now, whether or not anything came after it.
   */
  readonly ended?: boolean;
  /** Somebody is looking at the page. A line that finishes while nobody is, is never said. */
  readonly visible: boolean;
  /**
   * Speak progress is off: a line whose message a tool call already followed is left OUT of `lines` (the opener of the turn never is). It is not
   * lost: it is still owed, and `unsaid` gives it at the end of the turn when no newer message has spoken. A message left out entirely never
   * becomes the one that speaks.
   */
  readonly quiet?: boolean;
  /** The page's clock (ms): what pairs a sent turn with its row (`retire`). */
  readonly now?: number;
}

/** A sent turn and the person's row that comes with it reach the page within this of each other (ms). */
export const SENT_PAIR_MS = 5_000;

interface LiveLooked {
  /** A new turn began with this look (the person's message came, after the first look): whatever the voice was still saying is that of an earlier turn, and stops. */
  readonly newTurn?: true;
  /** The first closed line of a NEWER message is in this look: whatever the voice still had of the older message(s) stops, before `lines` are said. */
  readonly newer?: true;
  /** Lines finished since the last look, oldest first. */
  readonly lines: readonly { id: string; text: string; kind: LineKind }[];
  /** Lines (by id) that are now known to be progress, once each: the ferret went on working after them. */
  readonly progress: readonly string[];
}

export interface LiveReader {
  observe(rows: readonly LiveRow[], observation: LiveObservation): LiveLooked;
  /**
   * The line was taken by the voice. Returns what to tell the reader when it is settled (played, dropped, or not played);
   * a settlement of an earlier turn's line is ignored.
   */
  accepted(id: string): (outcome: LineOutcome) => void;
  /**
   * What the end-of-turn reading still has to say of this reply, which is only its NEWEST message with voice lines: the markdown
   * itself when nothing of it was said live (and the reply is that one message), the lines not yet said (as `<voice>` lines) when
   * some were, and nothing (an empty string) when all of them were, or when a newer message than the picked one has spoken. What it
   * returns is the reading's from now on (those lines count as said). `again` is called, once, when the answer was nothing
   * only because some lines were still being said and one of them then failed: ask `unsaid` again then.
   */
  unsaid(pick: ReplyWords, again?: () => void): string;
  /** The person cut the voice off (talked over the voice, typed, muted it): what stands before the next user row of any kind is never said. */
  cut(): void;
  /**
   * A turn the person SENT ended the answer being said (no cut note goes to the ferret): the same stop as {@link cut}, for the answer that came
   * before the person's message. Each sent turn is told apart from the person's row that comes with it, in either order: with the row already on the
   * page (a new turn began since the last sent turn) the answer in hand is the NEW one's, and nothing is marked (`false`), so the new answer is
   * never touched. Early (the row is not there yet), the old answer is marked (`true`) and the row, when it comes, is not counted again. The two
   * come together or not at all (the machine sends the turn at the moment the ferret is handed it), so a row older than {@link SENT_PAIR_MS} is nobody's
   * (a typed message): `now` is the page's clock, and without it every sent turn is early.
   */
  retire(now?: number): boolean;
  /** Starts over (voice mode went off): the next look is a first look. */
  reset(): void;
}

/** The id of a line: its row, and its place among the row's closed lines. */
const lineId = (rowId: string, index: number): string => `${rowId}#${String(index)}`;

/** What the reader follows a row by: the draft it replaced, when it replaced one, else its own id. */
const rowKey = (row: { readonly id: string; readonly speechId?: string }): string => row.speechId ?? row.id;

/** The person's own row (`not-the-person.ts`): Ferretry's notices, hand-off pointers, another ferret's message and a bare cut note do not begin a turn. */
const isPerson = isPersonsRow;
const isAssistantWords = (row: LiveRow): boolean =>
  row.kind === 'assistant' &&
  row.sent === undefined &&
  row.pack === undefined &&
  row.peer === undefined &&
  typeof row.text === 'string' &&
  row.text.trim() !== '';

/** A later tool call in the turn means the ferret went on working: the words before it were not the end of the turn. */
const isWork = (row: LiveRow): boolean => row.kind === 'tool';

type Said = 'pending' | 'played' | 'dropped';

export function createReader(closedLines: ClosedLines, silencesTurn?: (message: string) => boolean): LiveReader {
  /** Per row: how many closed lines of it were already handled. */
  let consumed = new Map<string, number>();
  /** The history mark was taken (the first look after a start); it is never taken again. */
  let marked = false;
  /** The reply rows a silent look found, and how many closed lines each held then: history, never said by anyone. */
  const past = new Map<string, number>();
  const isHistory = (id: string): boolean => {
    const at = id.lastIndexOf('#');
    return Number(id.slice(at + 1)) < (past.get(id.slice(0, at)) ?? 0);
  };
  let turnKey: string | undefined;
  let linesThisTurn = 0;
  /** The newest message (row key) that was handed lines this turn: a message after it that gets its first line is `newer`. */
  let speaker: string | undefined;
  /** The row keys of the last look, oldest first: what tells an older message's pick from a newer one's. */
  let order: string[] = [];
  /**
   * A STOP is on (the person cut in, or a sent turn ended the answer): what stands before the next user row of ANY kind (the person's, a
   * pointer, a notice, a ferret's) is never said. `stopAfter` is the id of the last user row of any kind when it began; a user row after
   * it ends the stop, and every message that stood before that row is then `barred` for good. What stands after it may speak again.
   * Who HUSHES what is being said is another question (only the person's own row, and a newer message).
   */
  let stopped = false;
  let stopAfter = '';
  /** The messages (row keys) an ended stop covered: their lines are never said, now or at the end of the turn. */
  let barred = new Set<string>();
  /** The id of the last user row of any kind, as of the last look. */
  let lastUserId = '';
  /** When (page clock) each person's row that began a turn was seen, while a sent turn may still come for it; and when the last early sent turn was told. */
  /** `pointer`: the row of a message that went by file (it is no turn, so it hushes nothing by itself); absent: the person's own row. */
  let rowStamps: { readonly at: number; readonly pointer?: string }[] = [];
  /** The rows of the last look, to place a pointer among the messages. */
  let lastRows: readonly LiveRow[] = [];
  let lastRetire: number | undefined;
  /** The hand-off pointers already seen: one that is new since the last look is a message that went by file, and is paired like the person's row. */
  const pointers = new Set<string>();
  /** A row of a sent turn comes: it takes the early sent turn that waits for it, else it waits for one. */
  const pairRow = (now: number, pointer?: string): void => {
    if (lastRetire !== undefined && now - lastRetire <= SENT_PAIR_MS) lastRetire = undefined;
    else rowStamps.push(pointer === undefined ? { at: now } : { at: now, pointer });
  };
  /** What became of each line handed to the voice this turn, by id. A line not here was not said. */
  let said = new Map<string, Said>();
  /** The reading that is waiting on lines still being said: told once when one of them fails. */
  let waiting: { readonly ids: Set<string>; readonly again: () => void } | undefined;
  /** Per row, how many of its lines were already reported as progress. */
  let reported = new Map<string, number>();
  /** Bumped when a turn begins or the reader starts over, so a settlement of an earlier line is not taken for this turn's. */
  let epoch = 0;

  return {
    observe(rows, { live, visible, ended, quiet, now }) {
      const held = Array.isArray(rows) ? rows : [];
      order = held.map(rowKey);
      lastRows = held;
      const lastPerson = held.findLastIndex(isPerson);
      const lastAnyUser = held.findLastIndex(row => row.kind === 'user');
      lastUserId = lastAnyUser === -1 ? '' : (held[lastAnyUser]?.id ?? '');
      // A long message goes by file: its row is a pointer, which is no turn and hushes nothing, but it IS the row of a sent turn (the Mailbox's send
      // came back before `sent` was settled, so the pointer can stand on the page first). It pairs exactly like the person's row, whoever's it is:
      // another ferret's costs at most one short word within the pairing window that does not end the answer.
      for (const row of held) {
        if (row.kind !== 'user' || pointers.has(row.id) || parseHandoffPointer(row.text) === null) continue;
        pointers.add(row.id);
        if (marked && live && now !== undefined) pairRow(now, row.id);
      }
      // A user row of any kind after the stop ends it: the messages before that row never speak again, the ones after it may.
      if (stopped && lastUserId !== stopAfter && (!marked || live)) {
        stopped = false;
        held.forEach((row, index) => {
          if (index < lastAnyUser && row.kind === 'assistant') barred.add(rowKey(row));
        });
      }
      const key = lastPerson === -1 ? '' : (held[lastPerson]?.id ?? '');
      const out: { id: string; text: string; kind: LineKind }[] = [];
      const progress: string[] = [];
      // The first look only learns what is already there (the history mark); a later look at a copy the daemon has not confirmed
      // hands on nothing and consumes nothing.
      const first = !marked;
      marked = true;
      const silent = first || !live;
      let newTurn = false;
      // A new turn is noticed on the daemon's word: a copy it has not confirmed waits, so what closed before it is still this turn's.
      if (key !== turnKey && (first || live)) {
        newTurn = !first && turnKey !== undefined;
        // An early sent turn is this row's own: they are paired, and the row waits for nothing.
        if (newTurn && now !== undefined) pairRow(now);
        // A turn the person's bare stop began (its message is the instruction to wait) is shown and never spoken.
        stopped = silencesTurn?.(held[lastPerson]?.text ?? '') === true;
        stopAfter = lastUserId;
        turnKey = key;
        linesThisTurn = 0;
        speaker = undefined;
        said = new Map();
        reported = new Map();
        waiting = undefined;
        epoch += 1;
      }
      /** The lines that closed in this look, per message, oldest message first; only the newest message's are said. */
      const closed: { key: string; index: number; id: string; text: string }[] = [];
      const lastWork = held.findLastIndex(isWork);
      // The opener is a line with NO tool call before it in the turn: a ferret that started with a tool skipped it, and its first
      // tagged line is a status update (progress), not the opener.
      const firstWork = held.findIndex((row, index) => index > lastPerson && isWork(row));
      // A row is finished once the ferret itself went on (more words, a tool, a send) or the person spoke after it: an unclosed
      // block in it is spoken now. A peer's message is no such evidence, so it never finishes a row (the turn's end reads it).
      const lastOwn = held.findLastIndex(row => (row.kind === 'assistant' || isWork(row)) && row.peer === undefined);
      const finishedBefore = Math.max(lastOwn, lastPerson);
      held.forEach((row, index) => {
        if (!isAssistantWords(row)) return;
        const lines = closedLines(row.text, index < finishedBefore || row.landed === true || ended === true);
        const followed = rowKey(row);
        const from = consumed.get(followed) ?? 0;
        if (first || live) consumed.set(followed, Math.max(from, lines.length));
        if (first) past.set(followed, Math.max(past.get(followed) ?? 0, lines.length));
        if (silent || !visible || stopped || barred.has(followed)) return;
        // A row from before the person's last message is an earlier turn's: its lines are never said (the person's message stopped them).
        const carried = index < lastPerson;
        if (!carried)
          lines.slice(from).forEach((text, offset) => {
            const id = lineId(followed, from + offset);
            // A line the end-of-turn reading already took (or the voice already has) is never offered again.
            if (said.has(id)) return;
            closed.push({ key: followed, index, id, text });
          });
        // The ferret used a tool after these words: they were narration, not the end of the turn. (The turn before's are not this turn's.)
        if (!carried && lastWork > index) {
          const before = reported.get(followed) ?? 0;
          progress.push(...lines.slice(before).map((_, offset) => lineId(followed, before + offset)));
          reported.set(followed, lines.length);
        }
      });
      // Only the NEWEST message that closed a line speaks: an older message's lines of this look are consumed and never offered, and
      // a message that comes after the one that spoke is `newer` (the voice drops everything of the older ones before it says a word).
      const newest = closed.at(-1);
      let newer = false;
      if (newest !== undefined) {
        const spokeAt = speaker === undefined ? -1 : held.findLastIndex(row => rowKey(row) === speaker);
        // A message that is not after the one that spoke is an older one's late line: never said.
        if (speaker === undefined || newest.index >= spokeAt) {
          const offered: { id: string; text: string; kind: LineKind }[] = [];
          let count = linesThisTurn;
          for (const line of closed) {
            if (line.key !== newest.key) continue;
            const kind = count === 0 && (firstWork === -1 || line.index < firstWork) ? 'first' : 'line';
            // Speak progress is off: narration a tool call already followed is left out (still owed at the turn's end), the opener never.
            if (quiet === true && kind !== 'first' && progress.includes(line.id)) continue;
            offered.push({ id: line.id, text: line.text, kind });
            count += 1;
          }
          // A message left out entirely is no speaker: the older one that spoke is still the newest that does.
          if (offered.length > 0) {
            newer = speaker !== undefined && newest.key !== speaker;
            speaker = newest.key;
            linesThisTurn = count;
            out.push(...offered);
          }
        }
      }
      return {
        lines: out,
        progress,
        ...(newTurn ? { newTurn: true as const } : {}),
        ...(newer ? { newer: true as const } : {}),
      };
    },
    cut() {
      stopped = true;
      stopAfter = lastUserId;
      waiting = undefined;
    },
    retire(now) {
      // A sent turn ends the answer being said, unless its own row is already on the page: then what is being said is the NEW answer.
      if (now !== undefined) rowStamps = rowStamps.filter(stamp => now - stamp.at <= SENT_PAIR_MS);
      const paired = rowStamps.shift();
      if (paired !== undefined) {
        // His own row is on the page: it hushed the old answer by itself (a new turn), and what is being said is the new one.
        const at = paired.pointer === undefined ? -1 : order.indexOf(paired.pointer);
        if (at === -1) return false;
        // A POINTER (his long message by file) hushed nothing: every message before it is over for good, but nothing after it is stopped.
        lastRows.forEach((row, index) => {
          if (index < at && row.kind === 'assistant') barred.add(rowKey(row));
        });
        const spoke = speaker === undefined ? -1 : order.indexOf(speaker);
        // The message that spoke last stands before the pointer (or none spoke): the old answer is being said, hush it. After it: the new answer.
        return spoke < at;
      }
      lastRetire = now;
      stopped = true;
      stopAfter = lastUserId;
      waiting = undefined;
      return true;
    },
    accepted(id) {
      said.set(id, 'pending');
      const mine = epoch;
      return outcome => {
        if (mine !== epoch) return;
        if (outcome === 'unplayed' || outcome === 'failed') said.delete(id);
        else said.set(id, outcome === 'hushed' ? 'played' : outcome);
        const held = waiting;
        if (held === undefined || !held.ids.has(id)) return;
        held.ids.delete(id);
        if (outcome === 'failed') {
          waiting = undefined;
          held.again();
        } else if (held.ids.size === 0) waiting = undefined;
      };
    },
    unsaid(pick, again) {
      if (stopped) return '';
      // Only the NEWEST message with a voice line is read: a message older than it was never to be said once the newer one spoke.
      const picked = (pick.rows ?? []).filter(row => closedLines(row.text, true).length > 0);
      const row = picked.at(-1);
      if (row === undefined || barred.has(rowKey(row))) return '';
      const at = order.indexOf(rowKey(row));
      if (speaker !== undefined && at !== -1 && at < order.indexOf(speaker)) return '';
      const lines = closedLines(row.text, true).map((text, index) => ({ id: lineId(rowKey(row), index), text }));
      // A reply that was already on screen when voice mode came on: its first lines are history, and its plain text is never read.
      const underway = past.has(rowKey(row));
      // Voice mode speaks NOTHING that is not inside a `<voice>` block: a reply with none says nothing at the turn's end either.
      if (lines.length === 0) return '';
      const owed = lines.filter(line => !said.has(line.id) && !isHistory(line.id));
      const pending = lines.filter(line => said.get(line.id) === 'pending').map(line => line.id);
      waiting = again !== undefined && pending.length > 0 ? { ids: new Set(pending), again } : undefined;
      if (owed.length === 0) return '';
      // What is handed to the reading is the reading's: a failure later must not hand it out a second time.
      for (const line of owed) said.set(line.id, 'played');
      // A reply that began after voice mode came on and had nothing said live is read whole, as before; one under way never is.
      if (owed.length === lines.length && !underway && picked.length === 1 && (pick.rows ?? []).length === 1)
        return pick.markdown;
      // A line's words may hold a literal tag (it was inline code): it goes back in a code span, so reading the lines again
      // neither ends a line early nor drops it (the words never hold a backtick: the grammar takes them out).
      return owed.map(line => `<voice>${line.text.replace(/<\/?voice>/gu, '`$&`')}</voice>`).join('\n\n');
    },
    reset() {
      past.clear();
      consumed = new Map();
      marked = false;
      turnKey = undefined;
      linesThisTurn = 0;
      speaker = undefined;
      order = [];
      stopped = false;
      stopAfter = '';
      lastUserId = '';
      barred = new Set();
      rowStamps = [];
      lastRows = [];
      lastRetire = undefined;
      pointers.clear();
      said = new Map();
      reported = new Map();
      waiting = undefined;
      epoch += 1;
    },
  };
}

// ─── the same rules over the Tail host's records (V-3) ───────────────────────────────────────────────────────────────────────

export interface WaitingLine {
  readonly kind: LineKind;
  /** The reader said the ferret went on working after this line, so it is not the end of the turn. */
  readonly progress: boolean;
  /** Whether any of its sound has been heard. */
  readonly started: boolean;
}

/**
 * Which of the waiting lines a newer one outdates (by index into `waiting`, oldest first): lines KNOWN to be progress, that are
 * not the first of the turn, that nobody has started to hear, and that have another line behind them.
 */
export const staleProgress = (waiting: readonly WaitingLine[]): readonly number[] =>
  waiting.flatMap((line, index) =>
    line.progress && line.kind !== 'first' && !line.started && index < waiting.length - 1 ? [index] : [],
  );

/** A record's text is read up to this many bytes; the rest of it is shown, never spoken. */
export const RECORD_TEXT_MAX_BYTES = 16 * 1024;
/** The most rows a tail reader keeps: a reply is a few records, so the oldest are forgotten past this. */
const TAIL_ROWS_MAX = 256;

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: false });

/**
 * A record's text as far as the reader looks at it: at most {@link RECORD_TEXT_MAX_BYTES}, cut at the end of a sentence (or at the
 * byte limit when it has none). A cut can leave a `<voice>` line open, and an open line is never said. Pure and total.
 */
export function capRecordText(text: string): string {
  if (typeof text !== 'string') return '';
  // Three bytes cover any UTF-16 unit: a text this short cannot be over the limit.
  if (text.length * 3 <= RECORD_TEXT_MAX_BYTES) return text;
  // Every UTF-16 unit is at least one byte, so the first RECORD_TEXT_MAX_BYTES units hold the whole head: only that is encoded.
  const bytes = encoder.encode(text.slice(0, RECORD_TEXT_MAX_BYTES));
  if (text.length <= RECORD_TEXT_MAX_BYTES && bytes.byteLength <= RECORD_TEXT_MAX_BYTES) return text;
  // The decoder turns a character cut in half into U+FFFD at the end; that is dropped.
  const head = decoder.decode(bytes.subarray(0, RECORD_TEXT_MAX_BYTES)).replace(/�+$/u, '');
  let cut = -1;
  for (const match of head.matchAll(/[.!?…]["')\]]*(?=\s)/gu)) cut = (match.index ?? 0) + match[0].length;
  return cut === -1 ? head : head.slice(0, cut);
}

/** One record, as far as the reader needs it (a `TailRecord` of Ferrets' tail port satisfies it). `tool-result` bodies are never read. */
export interface TailInput {
  readonly recordId: string;
  readonly kind: 'assistant-text' | 'tool-call' | 'tool-result' | 'user' | 'turn' | 'error' | 'note';
  readonly text?: string;
}

export interface TailLooked extends LiveLooked {
  /** At the end of a turn the reader watched from its start: what is still to be said of the reply ('' when all of it was said live). */
  readonly reading?: string;
}

export interface TailReader {
  /** One record of the ferret's tail, in order. A record seen again (same id) is the same one grown. */
  record(input: TailInput): TailLooked;
  /** The line was handed to the voice: it counts as said from now on (a piece that fails is shown as text, never retried). */
  accepted(id: string): void;
  /** The person cut the voice off: the rest of this turn is never said, and its end says nothing. The next turn starts clean. */
  cut(): void;
  /** The tail was rebuilt or the reader is starting over: forget everything and wait for the next turn to begin. */
  reset(): void;
}

/**
 * THE SAME READING RULES OVER A FERRET'S TAIL RECORDS (V-3). A line is `recordId#index`; a record seen again is the same one
 * grown, so its text replaces the old. A cursor that starts in the middle of a turn (a restart, a new stream) has not SEEN
 * what came before, so it reads the rest of that turn in silence: nothing is said twice, and what was missed is shown as text.
 * Sound starts with the first turn whose start it witnesses (a person's message or a turn-start record). `tool-result`
 * records are ignored altogether: a result's body never reaches the reader.
 */
export function createTailReader(closedLines: ClosedLines): TailReader {
  const reader = createReader(closedLines);
  let rows: LiveRow[] = [];
  let witnessed = false;
  /** A turn began on this cursor and its end was not yet seen. */
  let open = false;

  const upsert = (row: LiveRow): void => {
    const at = rows.findIndex(each => each.id === row.id);
    if (at === -1) rows.push(row);
    else rows[at] = row;
    if (rows.length > TAIL_ROWS_MAX) rows = rows.slice(rows.length - TAIL_ROWS_MAX);
  };
  const look = (): LiveLooked => reader.observe(rows, { live: witnessed, visible: true });
  /** The reply's own words: the rows after the last tool call of the turn. */
  const reply = (): ReplyWords => {
    const person = rows.findLastIndex(isPerson);
    const work = rows.findLastIndex(isWork);
    const mine = rows.slice(Math.max(person, work) + 1).filter(isAssistantWords);
    return { markdown: mine.map(row => row.text).join('\n\n'), rows: mine.map(({ id, text }) => ({ id, text })) };
  };

  return {
    record(input) {
      // A tool result's body and a harness's failure words are never read aloud.
      if (input.kind === 'tool-result' || input.kind === 'error' || input.kind === 'note')
        return { lines: [], progress: [] };
      // Ferretry's own notice, a hand-off pointer, another ferret's message or a bare cut note typed into the ferret is not the person's: it
      // begins no turn and stops nothing (the answer being said goes on to its end).
      if (input.kind === 'user' && notThePersonsWords(input.text ?? '')) return { lines: [], progress: [] };
      if (input.kind === 'user' || (input.kind === 'turn' && input.text === 'start')) {
        // A new turn: what came before is done with (the reader follows the person's row to know it).
        rows = [];
        upsert({
          id: `${input.kind}:${input.recordId}`,
          kind: 'user',
          text: input.kind === 'user' ? (input.text ?? '') : '',
        });
        witnessed = true;
        open = true;
        return look();
      }
      if (input.kind === 'turn') {
        const looked = look();
        // Core's tail names two labels, `start` and `end` (`contract/tail/feed.ts`): only `end` is the end of a turn.
        if (input.text !== 'end') return looked;
        if (!open) return looked;
        open = false;
        return { ...looked, reading: reader.unsaid(reply()) };
      }
      if (input.kind === 'tool-call') upsert({ id: input.recordId, kind: 'tool', text: '' });
      else upsert({ id: input.recordId, kind: 'assistant', text: capRecordText(input.text ?? '') });
      return look();
    },
    accepted(id) {
      reader.accepted(id)('played');
    },
    cut() {
      reader.cut();
    },
    reset() {
      reader.reset();
      rows = [];
      witnessed = false;
      open = false;
    },
  };
}
