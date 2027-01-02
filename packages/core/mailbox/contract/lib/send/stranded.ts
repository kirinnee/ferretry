import { sameTypedText } from '@ferretry/std';
import { parseHandoffPointer } from '../../turn-handoff.ts';
import { composerTransport, isHarnessCommand, lonePasteOf } from './composer.ts';
import type { SendPath, SendRecord } from '../../stores.ts';

/**
 * Recognising a POINTER THE DAEMON ITSELF TYPED, left sitting in the composer because its Enter never
 * took.
 *
 * Ferretry types one short line for a long message — "Read the file …/turns/turn-008.md now, then …" —
 * and when the Enter for it is swallowed (a stalled daemon, a repaint) the line stays in the composer.
 * Every later send then found "unsent text" there and refused, so a person was told to deal with a
 * draft that was never theirs, in a terminal they may not be able to reach.
 *
 * WHAT MAKES IT PROVABLY OURS is the ledger, not the wording. The draft must be the pointer of one
 * still-unsettled send in THIS session's own ledger — so a person's draft, a person who quoted a
 * pointer, an edited pointer and another session's pointer all fail, and the composer is left alone.
 *
 * TOLERANT ONLY WHERE A TUI IS. Whitespace is ignored, because a TUI re-wraps a long line wherever it
 * likes; and a draft the harness clipped with `…` still matches, but only when what is visible runs
 * past the whole turn-file path. The path is the part that differs from one pointer to the next, so a
 * clip inside it ("Read the file /Users/me/.ferretry/stat…") could be any session's pointer and is
 * refused like a person's draft.
 */

/** The transports that type a pointer rather than the message itself. */
const POINTER_PATHS: ReadonlySet<SendPath> = new Set<SendPath>(['turn-file', 'native-file']);

/** Whether a send typed a pointer at its message (a turn file), never the words themselves. */
export const typesPointer = (record: Pick<SendRecord, 'path'>): boolean => POINTER_PATHS.has(record.path);

/** The transports that type the message itself rather than a pointer at it. */
const INLINE_PATHS: ReadonlySet<SendPath> = new Set<SendPath>(['direct', 'native-inline']);

/** Below this many characters (whitespace ignored) a message could be a person's own words, so it is never claimed. */
const OWN_TEXT_MIN = 12;

/** The fates of a send whose pointer may still be sitting typed: open, or settled without proof. */
const UNSETTLED: ReadonlySet<SendRecord['fate']> = new Set<SendRecord['fate']>(['accepted', 'queued', 'unaccounted']);

/** How a TUI may have redrawn a line: wrapped anywhere, never reworded. */
function squeezed(value: string): string {
  return value.normalize('NFC').replace(/\s+/gu, '');
}

/** The pointer a send typed, when it typed one and it could still be stranded in the composer. */
export function strandablePointer(record: SendRecord): string | undefined {
  if (record.passive === true) return undefined;
  if (record.held === true || record.untyped === true || !UNSETTLED.has(record.fate) || !POINTER_PATHS.has(record.path))
    return undefined;
  const pointer = record.matchText;
  return pointer !== undefined && parseHandoffPointer(pointer) !== null ? pointer : undefined;
}

/**
 * &B153 — TEXT THE HARNESS TOOK BACK. On 2026-11-06 a lead's turn-007 pointer was typed, its Enter took,
 * and Claude Code wrote the user record the tracker settles `delivered` on — then, a second later and before
 * any reply, put the text back into the composer (a background agent's permission prompt was still pending;
 * Claude rewinds a prompt cancelled before its first answer into the box). The ledger said `delivered`, so
 * nothing could ever claim the text again: the ferret sat three hours with its own turn in its box.
 *
 * NOT ONLY A POINTER (2026-12-13, the stuck voice send). A message typed AS ITSELF is rewound the same way: the
 * owner's voice turn was submitted and recorded, voice mode's "speech wins" interrupted the turn a second later
 * because the owner kept talking, and Claude put the words back in the box — where every later message, the
 * owner's next words and the "voice mode off" marker included, waited behind them as a person's "draft". So a
 * delivered inline send counts too, under the same floor as an unsettled one ({@link OWN_TEXT_MIN}).
 *
 * This is only the CANDIDATE rule, from the ledger: the NEWEST send this session typed (by when it was last
 * typed), so once anything was typed after it the text seen again is something else and is left alone. It
 * cannot tell a harness's rewind from a person pressing Up to recall the last prompt, so the send path never
 * presses on it without the transcript's proof that its user record was never answered (`retraction.ts`).
 */
/** When a send was last typed: its current attempt, else its acceptance. */
export function lastTypedMs(record: SendRecord): number {
  return Date.parse(record.attemptAt ?? record.acceptedAt);
}

/** What a delivered send typed that the harness could have put back: its pointer, or its own text when long enough to claim. */
function takenBackCandidate(record: SendRecord): string | undefined {
  const typed = record.matchText ?? (INLINE_PATHS.has(record.path) ? record.message : undefined);
  if (typed === undefined) return undefined;
  if (POINTER_PATHS.has(record.path)) return parseHandoffPointer(typed) !== null ? typed : undefined;
  return INLINE_PATHS.has(record.path) && squeezed(typed).length >= OWN_TEXT_MIN ? typed : undefined;
}

/**
 * How many times the send path re-enters ONE delivered send the harness took back. It was once; a voice conversation
 * proved that too few: "speech wins" interrupts every working turn the owner talks over, so the repaired turn can be
 * rewound again, and a second rewind left the owner's own words blocking the queue for good. Past this the text is
 * flagged and escalated (`input-stuck.ts`), never pressed again. Counted PER SEND (`retractionRepairs`, apart from an
 * attempt's `submitNudges`) BEFORE each key.
 */
export const RETRACTION_REPAIR_LIMIT = 3;

export function retractedText(record: SendRecord, records: readonly SendRecord[]): string | undefined {
  if (record.passive === true) return undefined;
  if (record.fate !== 'delivered' || record.held === true || record.untyped === true) return undefined;
  const text = takenBackCandidate(record);
  if (text === undefined) return undefined;
  // Ordered by when each was last TYPED: a send retried after a later one was delivered is newer than it.
  const typedAt = lastTypedMs(record);
  const newest = newestTypedOf(records, record.sendId);
  return newest !== undefined && newest >= typedAt ? undefined : text;
}

/** When a ledger's sends were last typed, folded once: the newest instant, who holds it, and the one below it. */
interface TypedTop {
  /** The newest instant any counted send was last typed at. */
  readonly first: number;
  /** One send typed at {@link first}. */
  readonly firstId: string;
  /** Whether a send with another id was typed at {@link first} too. */
  readonly shared: boolean;
  /** The newest instant below {@link first}, if any send was typed before it. */
  readonly second: number | undefined;
}

/**
 * The ledgers already folded, by identity. A ledger array is read-only and handed whole to every candidate in
 * it, so the fold is the same for each — and computing it once is what keeps one look at a 20,000-send lead's
 * box linear: asking every candidate "is anything newer than you?" with a fresh scan was quadratic (97 s per
 * look on 2026-12-16, holding the daemon's event loop).
 */
const typedTops = new WeakMap<readonly SendRecord[], TypedTop | null>();

/** The newest instant a counted send of `records` other than `sendId` was last typed at, or `undefined`. */
function newestTypedOf(records: readonly SendRecord[], sendId: string): number | undefined {
  let top = typedTops.get(records);
  if (top === undefined) {
    top = typedTopOf(records);
    typedTops.set(records, top);
  }
  if (top === null) return undefined;
  return top.firstId !== sendId || top.shared ? top.first : top.second;
}

/** One pass over a ledger: the two newest instants its counted sends were typed at. An instant that is not a date counts as none. */
function typedTopOf(records: readonly SendRecord[]): TypedTop | null {
  let first: number | undefined;
  let firstId = '';
  let shared = false;
  let second: number | undefined;
  for (const other of records) {
    if (other.held === true || other.untyped === true || other.fate === 'withdrawn') continue;
    const at = lastTypedMs(other);
    if (Number.isNaN(at)) continue;
    if (first === undefined || at > first) {
      second = first;
      first = at;
      firstId = other.sendId;
      shared = false;
    } else if (at === first) {
      if (other.sendId !== firstId) shared = true;
    } else if (second === undefined || at > second) second = at;
  }
  return first === undefined ? null : { first, firstId, shared, second };
}

/**
 * Whether `draft` is exactly `pointer` as a TUI may draw it: re-wrapped, or clipped with `…` after the
 * whole path.
 */
export function showsOwnPointer(draft: string, pointer: string): boolean {
  const parsed = parseHandoffPointer(pointer);
  if (parsed === null) return false;
  const shown = squeezed(draft);
  const wanted = squeezed(pointer);
  if (shown === wanted) return true;
  if (!shown.endsWith('…')) return false;
  const visible = shown.slice(0, -1);
  // Everything up to and including the path must be on screen: the path is what tells one pointer
  // from another, so a clip that cut into it proves nothing about whose this is.
  const identifying = squeezed(pointer.slice(0, pointer.indexOf(parsed.path) + parsed.path.length));
  return visible.length >= identifying.length && wanted.startsWith(visible);
}

/**
 * The one unsettled send of this session whose pointer the composer is holding, or `undefined` when
 * the draft is anything else — including when, impossibly, two sends would both match it.
 */
export function strandedPointerSend(draft: string, records: readonly SendRecord[]): SendRecord | undefined {
  const matches = records.filter(record => {
    const pointer = strandablePointer(record);
    return pointer !== undefined && showsOwnPointer(draft, pointer);
  });
  return matches.length === 1 ? matches[0] : undefined;
}

/** Whether two readings of the composer are the same text, however the TUI wrapped either. */
export function sameComposerText(left: string, right: string): boolean {
  return squeezed(left) === squeezed(right);
}

/**
 * B144: NOT ONLY A POINTER. A message typed AS ITSELF — a peer's envelope, a Warden notice, the person's own
 * words from the app — is stranded the same way when its Enter is swallowed: on 2026-11-02 a lead's
 * three-paragraph message sat in a ferret's composer as `[Pasted text #40 +3 lines]` for fourteen hours, the
 * ferret idle at its prompt, while every later message waited behind it as a "draft".
 *
 * WHAT MAKES IT OURS is still the ledger: the fill typed it into a composer it had proven EMPTY, so text that
 * is exactly it, still there, is the send's own. A message this short could be a word a person typed, so it
 * is never claimed below {@link OWN_TEXT_MIN} characters; and a paste drawn as a placeholder is claimed only
 * when the placeholder is ALL the composer shows AND its own count agrees with the message (`lonePasteOf`):
 * a person who cleared our paste and pasted their own draft shows a placeholder too.
 */

/**
 * The text a send typed that may still be sitting in the composer: its pointer, or — for a message typed as
 * itself — the message, when it is long enough to be told from a person's word. `undefined` when the send is
 * settled, held for a revive, was never typed, or is too short to claim.
 *
 * Given the session's whole ledger, delivered text the harness took back counts too ({@link retractedText});
 * without it only unsettled sends do, which is what the tracker's own watch wants.
 */
export function strandableText(record: SendRecord, records?: readonly SendRecord[]): string | undefined {
  if (record.passive !== true && records !== undefined && record.fate === 'delivered')
    return retractedText(record, records);
  const text = unsettledText(record);
  if (text === undefined || POINTER_PATHS.has(record.path)) return text;
  return squeezed(text).length >= OWN_TEXT_MIN ? text : undefined;
}

/** What an unsettled send typed, however short: its pointer, or the message itself. */
function unsettledText(record: SendRecord): string | undefined {
  if (record.passive === true) return undefined;
  if (POINTER_PATHS.has(record.path)) return strandablePointer(record);
  if (record.held === true || record.untyped === true || !UNSETTLED.has(record.fate)) return undefined;
  return INLINE_PATHS.has(record.path) ? (record.matchText ?? record.message) : undefined;
}

/** Sends of ours the box holds joined, in the order they were typed, and their words as they stand there. */
export interface StrandedRow {
  readonly sends: readonly SendRecord[];
  readonly text: string;
}

/**
 * TWO MESSAGES OF OURS GLUED IN ONE BOX. A harness that gets no processor draws nothing, so a box that already had a message
 * typed into it looked empty and took the next one too; when the harness woke, both stood there as one line that was no single
 * send's text, and everything behind it waited for a person.
 *
 * It is ours when two or more unsettled sends, one typed right after the other, ARE the whole box: nothing before, between or
 * after them. A short word counts inside such a row, since the row is claimed by all of its words; the row as a whole still
 * has to reach {@link OWN_TEXT_MIN}. A row with a command in it (`/compact`) is a person's. A clipped box or a paste's placeholder proves no row. Of several that read alike the
 * newest is taken: the older ones would have stood in front of it.
 */
export function strandedRow(draft: string, records: readonly SendRecord[]): StrandedRow | undefined {
  const shown = squeezed(draft);
  if (shown.length < OWN_TEXT_MIN) return undefined;
  const typed = records
    .flatMap(record => {
      const text = unsettledText(record);
      return text === undefined || squeezed(text) === '' ? [] : [{ record, text, words: squeezed(text) }];
    })
    .sort((left, right) => lastTypedMs(left.record) - lastTypedMs(right.record));
  for (let start = typed.length - 2; start >= 0; start -= 1) {
    let joined = '';
    for (let end = start; end < typed.length; end += 1) {
      joined += typed[end]?.words ?? '';
      if (!shown.startsWith(joined)) break;
      if (joined !== shown || end === start) continue;
      const row = typed.slice(start, end + 1);
      // Sent as one line a command is not run, or is another one, and both would be called read: a person's to sort out.
      if (row.some(each => isHarnessCommand(each.text))) return undefined;
      return { sends: row.map(each => each.record), text: row.map(each => each.text).join('') };
    }
  }
  return undefined;
}

/**
 * Whether `draft` is exactly what this send typed, as a TUI may draw it: the pointer re-wrapped or clipped
 * after its path; the message re-wrapped, or clipped with `…` past {@link OWN_TEXT_MIN} characters; or, for a
 * message that travelled as a paste, one collapsed placeholder alone whose count agrees with it.
 */
export function showsOwnText(draft: string, text: string): boolean {
  if (parseHandoffPointer(text) !== null) return showsOwnPointer(draft, text);
  const shown = squeezed(draft);
  const wanted = squeezed(text);
  if (wanted.length < OWN_TEXT_MIN || shown === '') return false;
  if (shown === wanted) return true;
  if (composerTransport(text) === 'paste' && lonePasteOf(draft, text)) return true;
  if (!shown.endsWith('…')) return false;
  const visible = shown.slice(0, -1);
  return visible.length >= OWN_TEXT_MIN && wanted.startsWith(visible);
}

/**
 * The one unsettled send of this session whose own text the composer is holding, or `undefined` when the
 * draft is anything else — or when two sends would both match it (two pastes drawn as the same kind of
 * placeholder), because then neither is provably the one in the box.
 */
export function strandedSend(draft: string, records: readonly SendRecord[]): SendRecord | undefined {
  const matches = records.filter(record => {
    const text = strandableText(record, records);
    if (text === undefined) return false;
    // &B153: DELIVERED text is claimed only exactly as typed, re-wrapped at most (`sameTypedText`: a whitespace edit is a
    // person's edit too, review of PR 3357). The clip tolerance below is for a send whose Enter never took; for one the
    // harness took back it would claim a person's clipped or edited copy, which no transcript proof covers.
    return record.fate === 'delivered' ? sameTypedText(draft, text) : showsOwnText(draft, text);
  });
  return matches.length === 1 ? matches[0] : undefined;
}
