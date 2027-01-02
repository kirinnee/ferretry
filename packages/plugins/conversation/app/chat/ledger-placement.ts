import {
  type HandoffPointer,
  parseFerretryNotice,
  parseMessageAttachments,
  parsePeerEnvelope,
  withItsLine,
  withoutItsLine,
} from '@ferretry/core-mailbox/contract';
import { readVoiceMessage } from '../../contract/voice-markers.ts';
import { scriptBehind } from './automatic-source.ts';
import { ferretryFeatureOf } from '../composer/ferretry-sender.ts';
import { isNotSent } from '../queue/not-sent.ts';
import { markReplies } from './peer-delivery.ts';
import { type PeerFrom, peerFrom } from './peer-message.ts';
import { EMPTY_SEND_VIEW, type SendViewState } from './send-dismissals.ts';
import { foldLedgerSendRecords, type LedgerSendRecord, RECORD_CLOCK_SLACK_MS } from './send-ledger.ts';
import { anchorSendRow, isHeldByHarness, type SendAnchors } from './send-anchors.ts';
import { withoutTakenBackRows } from './taken-back-rows.ts';
import type { SettledForm, TranscriptEntry } from './transcript-entries.ts';

/**
 * Where a durable send row sits relative to the transcript currently loaded, and the reading of it a
 * row must show so a reader never mistakes a boundary row for a chronological one.
 */
export type LedgerBlockPlacement = 'chronological' | 'before-loaded' | 'after-loaded' | 'unknown-time';

export const ledgerPlacementCopy = (placement: LedgerBlockPlacement): string | undefined => {
  if (placement === 'before-loaded') return 'older than the loaded transcript · shown at the history boundary';
  if (placement === 'after-loaded') return 'newer than the loaded transcript · shown at the history boundary';
  if (placement === 'unknown-time') return 'time position unavailable · shown at the loaded-history boundary';
  return undefined;
};

/** How long a send that settled without arriving keeps its row, before it retires from view. */
export const SETTLED_ROW_LIFETIME_MS = 24 * 60 * 60_000;

/**
 * How long a CANCELLED message keeps a row at all. The reader took it back themselves, so it is not news
 * for a day: a few minutes is long enough to see what the cancel did, and then it leaves. A note the
 * reader opened stays until they close it.
 */
export const CANCELLED_ROW_LIFETIME_MS = 10 * 60_000;

/**
 * How long a send that has just settled is drawn as the whole bubble — with its Retry, Copy and Dismiss —
 * before it folds to a one-line note. Long enough to read what happened, short enough that the note, not
 * the bubble, is what a conversation keeps.
 */
export const SETTLED_FRESH_MS = 10_000;

const instant = (value: string | undefined): number | undefined => {
  const at = Date.parse(value ?? '');
  return Number.isFinite(at) ? at : undefined;
};

/**
 * A TERMINAL send: one the reader took back, or that the daemon gave up on, and that nothing is still
 * trying to deliver. It is not part of the live conversation, so it never rides under it: it is placed
 * where it was SENT and drawn as a one-line note. A tombstone is not a row at all, and a send held for a
 * revive is kept deliberately (a cancelled one is terminal whatever it was held for).
 */
export const isSettledUndelivered = (record: LedgerSendRecord): boolean =>
  record.withdrawn !== true &&
  (record.fate === 'cancelled' ||
    ((record.fate === 'timed_out' || record.fate === 'unaccounted') && record.held !== true));

/** When a terminal send reached its fate: the daemon's word, else when it was sent. */
const settledSince = (record: LedgerSendRecord): number | undefined =>
  instant(record.fateAt) ?? instant(record.acceptedAt);

/**
 * Does this undelivered send still have a row? Sending and queued ones always do. One that settled keeps
 * it for a day; a cancelled one for {@link CANCELLED_ROW_LIFETIME_MS}, unless the reader opened it
 * (`expanded`).
 */
const keepsItsRow = (record: LedgerSendRecord, nowMs: number, expanded: ReadonlySet<string> = new Set()): boolean => {
  if (record.fate === 'delivered') return false;
  if (record.fate === 'accepted' || record.fate === 'queued') return true;
  if (record.fate === 'cancelled') {
    const since = settledSince(record);
    return since === undefined || expanded.has(record.sendId) || nowMs - since < CANCELLED_ROW_LIFETIME_MS;
  }
  const at = instant(record.acceptedAt);
  return at === undefined || nowMs - at < SETTLED_ROW_LIFETIME_MS;
};

/**
 * A STUCK send: one the reader can still see waiting, that nothing has proved arrived, that nobody has
 * taken back and that is not deliberately held for a revive. It is what "Clear stuck messages" takes
 * back, so the count in its question is the number of such rows on screen.
 */
export const isStuckSend = (record: LedgerSendRecord, nowMs: number = Date.now()): boolean =>
  record.withdrawn !== true && record.held !== true && record.fate !== 'cancelled' && keepsItsRow(record, nowMs);

/**
 * The terminal sends the reader can see right now — not dismissed, not yet retired — oldest first. These
 * are what "Dismiss all cancelled" and "Clear stuck messages" put away.
 */
export const visibleSettledSends = (
  records: readonly LedgerSendRecord[],
  nowMs: number,
  view: SendViewState = EMPTY_SEND_VIEW,
): LedgerSendRecord[] =>
  foldLedgerSendRecords(records)
    .filter(
      record =>
        isSettledUndelivered(record) && !view.dismissed.has(record.sendId) && keepsItsRow(record, nowMs, view.expanded),
    )
    .reverse();

/**
 * How a terminal send is drawn: the whole bubble while it is fresh, a one-line note after, and the whole
 * bubble again once the reader opened it.
 */
export const settledForm = (
  record: LedgerSendRecord,
  nowMs: number,
  expanded: ReadonlySet<string> = new Set(),
): SettledForm => {
  if (expanded.has(record.sendId)) return 'expanded';
  // Never sent: it waits for a press, so it stands whole until it is sent again or put away.
  if (isNotSent(record)) return 'fresh';
  // An answer that waits is still on its way: whole, until its next try stands for it.
  if (record.answerWaits !== undefined) return 'fresh';
  const since = settledSince(record);
  return since !== undefined && nowMs - since < SETTLED_FRESH_MS ? 'fresh' : 'slim';
};

/**
 * The next instant the settled rows change on their own: a fresh bubble folds to its note, or a note
 * retires. One scheduled wake-up instead of polling; `undefined` when nothing will.
 */
export const nextSettledChange = (
  records: readonly LedgerSendRecord[],
  nowMs: number,
  view: SendViewState = EMPTY_SEND_VIEW,
): number | undefined => {
  let next = Number.POSITIVE_INFINITY;
  for (const record of visibleSettledSends(records, nowMs, view)) {
    if (view.expanded.has(record.sendId)) continue;
    const since = settledSince(record);
    const sent = instant(record.acceptedAt);
    const candidates: (number | undefined)[] = [
      since === undefined ? undefined : since + SETTLED_FRESH_MS,
      record.fate === 'cancelled'
        ? since === undefined
          ? undefined
          : since + CANCELLED_ROW_LIFETIME_MS
        : sent === undefined
          ? undefined
          : sent + SETTLED_ROW_LIFETIME_MS,
    ];
    for (const at of candidates) if (at !== undefined && at > nowMs && at < next) next = at;
  }
  return Number.isFinite(next) ? next : undefined;
};

/** Whitespace-insensitive, case-sensitive: a soft-wrapped composer is not a different message. */
const norm = (value: string): string => value.normalize('NFC').replace(/\s+/gu, ' ').trim();

/** Every whitespace run removed: how the daemon compares a message the harness JOINED to its neighbours. */
const squeezed = (value: string): string => value.normalize('NFC').replace(/\s+/gu, '');

/**
 * Is this send the one a hand-off row points at? By IDENTITY, not text: the row holds only the pointer,
 * and the turn number or send id it names is the very one the daemon recorded on the send.
 */
const handedOff = (pointer: HandoffPointer, record: LedgerSendRecord): boolean =>
  pointer.kind === 'turn' ? record.turn === pointer.turn : record.sendId === pointer.sendId;

/**
 * The key a send is drawn under WHEREVER it is drawn — its own bubble after the conversation while it
 * travels, and the message it became once the transcript carries it. One key is what makes the hand-over
 * one element changing its mark rather than one bubble vanishing while another appears.
 */
export const sendRowId = (sendId: string): string => `send:${sendId}`;

/**
 * How long a DELIVERED send keeps its own bubble while the loaded transcript does not show it yet. The
 * daemon reads the transcript on its own clock, so its confirmation can reach this browser a poll before
 * the transcript read that carries the row — and without this the message vanished for that poll.
 */
export const LANDING_GRACE_MS = 30_000;

/** Still on its way. A transcript row that carries it can only be the message landing. */
const travelling = (record: LedgerSendRecord): boolean => record.fate === 'accepted' || record.fate === 'queued';

/** A send a transcript row can stand for: proved there by the daemon, or landing there right now. */
const wearable = (record: LedgerSendRecord): boolean => record.fate === 'delivered' || travelling(record);

/** The send's own words: what a person typed, a teammate's message with its banner lifted, or one nobody typed without its line. */
const bodyOf = (record: LedgerSendRecord): string => peerFrom(record.message).body;

/**
 * How far this row is from where the send's message was written, or `undefined` when the row cannot BE
 * that message.
 *
 * A hand-off is matched by identity, so it beats any text match. Otherwise the row must carry the send's
 * text and — whenever both times are known — have been written no earlier than the send was accepted: an
 * identical OLDER message is an earlier send, never this one, which is what stops a fifth "continue" from
 * landing on the first. A send still travelling is only ever placed on a row it can be timed against; a
 * delivered one the daemon already proved, so an untimed row is a last resort rather than a refusal.
 *
 * Nearest wins, measured from the daemon's own observation of the record when it has one, else from when
 * the send was accepted.
 */
const distance = (entry: TranscriptEntry, record: LedgerSendRecord, texts: ReadonlySet<string>): number | undefined => {
  // A row that shows a notice of Ferretry stands without its tag, so it is a notice alone that it can be.
  if (entry.notice === true && parseFerretryNotice(record.message) === null) return undefined;
  if (entry.handoff !== undefined) return handedOff(entry.handoff, record) ? -1 : undefined;
  if (!texts.has(norm(entry.text))) return undefined;
  const accepted = instant(record.acceptedAt);
  if (entry.at === undefined || accepted === undefined)
    return record.fate === 'delivered' ? Number.POSITIVE_INFINITY : undefined;
  if (entry.at < accepted - RECORD_CLOCK_SLACK_MS) return undefined;
  return Math.abs(entry.at - (instant(record.evidence?.observedAt) ?? accepted));
};

/** The words a row may show for this send. */
const textsOf = (record: LedgerSendRecord): ReadonlySet<string> =>
  new Set([norm(record.message), norm(parseFerretryNotice(record.message) ?? bodyOf(record))]);

/** Sent by Ferretry and by nobody else: a person who types one of its sentences keeps their own bubble. */
const isFerretrysSend = (record: LedgerSendRecord): boolean =>
  record.senderKind === 'daemon' || (record.queue?.by ?? record.by)?.kind === 'ferretry';

/**
 * The row as it is held against a send: a message, a notice, or a sentence of Ferretry's that the chat draws as a line of its own ("Wait elapsed").
 * Such a line shows a few of the words, so it is the words it was made of that count; without it the sentence stood there twice.
 */
const heldAgainst = (entry: TranscriptEntry, record: LedgerSendRecord): TranscriptEntry | undefined => {
  if (entry.kind === 'user' || entry.notice === true) return entry;
  return entry.event !== undefined && isFerretrysSend(record) ? { ...entry, text: entry.event.raw } : undefined;
};

/** Whether this row can be this send's message at all. */
const carries = (entry: TranscriptEntry, record: LedgerSendRecord): boolean =>
  distance(entry, record, textsOf(record)) !== undefined;

/** Which user row wears which send, and which sends are inside a row another send wears. */
interface Wearing {
  readonly worn: ReadonlyMap<number, LedgerSendRecord>;
  readonly inside: ReadonlySet<string>;
  /** A worn row that is SEVERAL messages sent as one turn with the owner's, cut back into one row per message. */
  readonly turns: ReadonlyMap<number, readonly TurnPart[]>;
  /** The owner's own messages that rode in a turn the row could not be cut into: each keeps a bubble of its own, under that row. */
  readonly kept: ReadonlyMap<number, readonly LedgerSendRecord[]>;
}

/** One message of a turn an owner's burst was sent as: the words it said, and the ferret that said them. */
interface TurnPart {
  readonly record: LedgerSendRecord;
  readonly text: string;
  readonly peer?: PeerFrom;
}

/** The owner's own words that rode in a combined turn under another send's id: each has a bubble of its own and a tick. */
const isOwnerRider = (record: LedgerSendRecord): boolean =>
  record.senderKind === 'human' && record.queue?.deliveredAs !== undefined;

/**
 * The end of `text` that is `rider`'s message, or `undefined` when it does not end with exactly that: the record's own
 * words and, for a ferret's, the header line above them naming the very session the record names.
 */
const endingOf = (
  text: string,
  rider: LedgerSendRecord,
): { readonly rest: string; readonly part: TurnPart } | undefined => {
  const words = rider.message.trim();
  // A script's message stands in the turn behind its own line.
  const typed = withItsLine(rider.queue?.by ?? rider.by, words);
  if (!text.endsWith(typed)) return undefined;
  const above = text.slice(0, text.length - typed.length);
  if (rider.from === undefined)
    return above.endsWith('\n\n') ? { rest: above.slice(0, -2), part: { record: rider, text: words } } : undefined;
  const start = above.lastIndexOf('\n\n');
  const header = start === -1 ? null : parsePeerEnvelope(above.slice(start + 2));
  if (header === null || header.body !== '' || header.envelope.sessionId !== rider.from) return undefined;
  return { rest: above.slice(0, start), part: { record: rider, text: words, peer: header.envelope } };
};

/**
 * Cuts a row that is one combined turn back into one part per message, or `undefined` when it cannot be cut. The riders
 * follow the lead's words blank-line joined, in the order they arrived, so each is peeled off the end in turn; what is
 * left is the lead's. BY THE DAEMON'S RECORDS, never by what the text looks like: a turn that is anything else (a
 * redaction, a rewording, a header naming another session) is left whole, so no words ever stand under a wrong name.
 */
const cutTurn = (
  entry: TranscriptEntry,
  lead: LedgerSendRecord,
  riders: readonly LedgerSendRecord[],
): readonly TurnPart[] | undefined => {
  // A turn that went through a file: the row is the pointer, and the send holds what the file says.
  const whole = entry.handoff === undefined ? { from: entry.peer, body: entry.text } : peerFrom(lead.message);
  // A turn of ferrets only numbers its messages, and is a row for each before it comes here.
  if (whole.from?.part !== undefined) return undefined;
  // No name can be read from its text, but the record says a ferret sent it: never the owner's words.
  if (whole.from == null && lead.from !== undefined) return undefined;
  let rest = whole.body;
  const parts: TurnPart[] = [];
  for (const rider of riders.toReversed()) {
    const ending = endingOf(rest, rider);
    if (ending === undefined) return undefined;
    rest = ending.rest;
    parts.unshift(ending.part);
  }
  if (rest.trim() === '') return undefined;
  if (entry.handoff !== undefined)
    // Its own words name its files the way a file does, so they are read that way: by the path the turn took.
    for (const [at, part] of parts.entries())
      if (part.peer === undefined && lead.path !== undefined)
        parts[at] = { ...part, record: { ...part.record, path: lead.path } };
  if (whole.from != null) return [{ record: lead, text: rest, peer: whole.from }, ...parts];
  // The owner's own: its record is the whole turn's, and names the first ferret in it.
  const { from: _from, fromName: _fromName, ...own } = lead;
  return [{ record: { ...own, message: rest }, text: rest }, ...parts];
};

/**
 * Puts each send on the transcript row that IS its message, ONE-TO-ONE: every legal pairing is ranked by
 * `distance`, then the newer send, then the newer row — the order a reader expects five identical
 * messages to line up in — and each pairing taken consumes both sides.
 *
 * Then the rows that are SEVERAL sends: see `joinedSends`.
 */
const wearSends = (entries: readonly TranscriptEntry[], records: readonly LedgerSendRecord[]): Wearing => {
  const candidates = records.filter(wearable);
  const pairs: { readonly index: number; readonly record: LedgerSendRecord; readonly distance: number }[] = [];
  for (const record of candidates) {
    const texts = textsOf(record);
    entries.forEach((entry, index) => {
      const row = heldAgainst(entry, record);
      const away = row === undefined ? undefined : distance(row, record, texts);
      if (away !== undefined) pairs.push({ index, record, distance: away });
    });
  }
  const acceptedOf = (record: LedgerSendRecord): number => instant(record.acceptedAt) ?? 0;
  pairs.sort(
    (left, right) =>
      left.distance - right.distance || acceptedOf(right.record) - acceptedOf(left.record) || right.index - left.index,
  );
  const worn = new Map<number, LedgerSendRecord>();
  const placed = new Set<string>();
  for (const pair of pairs) {
    if (worn.has(pair.index) || placed.has(pair.record.sendId)) continue;
    worn.set(pair.index, pair.record);
    placed.add(pair.record.sendId);
  }
  const inside = new Set(
    joinedSends(
      entries,
      candidates.filter(record => !placed.has(record.sendId)),
      worn,
    ),
  );
  // A message delivered inside a combined turn whose send a row wears but found no row of its own (the
  // turn travelled as a file, so its row is one hand-off) is in the conversation: that row draws it.
  const wornSends = new Set([...worn.values()].map(record => record.sendId));
  // The owner's own messages never vanish into a turn: cut it into their bubbles, or keep each one drawn as it was.
  const turns = new Map<number, readonly TurnPart[]>();
  const kept = new Map<number, readonly LedgerSendRecord[]>();
  for (const [index, lead] of worn) {
    const riders = records
      .filter(record => record.queue?.deliveredAs === lead.sendId && !placed.has(record.sendId))
      .toSorted((left, right) => (instant(left.acceptedAt) ?? 0) - (instant(right.acceptedAt) ?? 0));
    const entry = entries[index];
    if (entry === undefined || riders.length === 0) continue;
    const parts = cutTurn(entry, lead, riders);
    // One that is given up on keeps its note, at the time it was sent.
    if (parts === undefined)
      kept.set(
        index,
        riders.filter(rider => isOwnerRider(rider) && !isSettledUndelivered(rider)),
      );
    else turns.set(index, parts);
  }
  for (const record of candidates) {
    const into = record.queue?.deliveredAs;
    if (!placed.has(record.sendId) && into !== undefined && wornSends.has(into) && !isOwnerRider(record))
      inside.add(record.sendId);
  }
  return { worn, inside, turns, kept };
};

/**
 * Sends the harness JOINED into one message. A TUI submits whatever its composer holds, so a message
 * typed onto one still sitting there unsent reaches the agent with it — "hello" and "hi" arrive as
 * "hellohi" — and neither send can find a row of its own.
 *
 * A row is taken only when it is EXACTLY two or more consecutive sends, in the order they were accepted,
 * each accepted before the row was written: the daemon's own rule for proving them (`judgeMerged`), never
 * a looser containment that would let one message stand for another. The row wears the LAST of the run;
 * the rest are inside it, so they are in the conversation and get no bubble of their own.
 */
const joinedSends = (
  entries: readonly TranscriptEntry[],
  unplaced: readonly LedgerSendRecord[],
  worn: Map<number, LedgerSendRecord>,
): ReadonlySet<string> => {
  const inside = new Set<string>();
  const waiting = [...unplaced].sort(
    (left, right) => (instant(left.acceptedAt) ?? 0) - (instant(right.acceptedAt) ?? 0),
  );
  entries.forEach((entry, index) => {
    const at = entry.at;
    if (entry.kind !== 'user' || entry.handoff !== undefined || worn.has(index) || at === undefined) return;
    const run = joinedRun(waiting, squeezed(entry.text), at);
    if (run === undefined) return;
    worn.set(index, run.at(-1) as LedgerSendRecord);
    for (const record of run.slice(0, -1)) inside.add(record.sendId);
    for (const record of run) waiting.splice(waiting.indexOf(record), 1);
  });
  return inside;
};

const joinedRun = (
  waiting: readonly LedgerSendRecord[],
  target: string,
  writtenAt: number,
): readonly LedgerSendRecord[] | undefined => {
  for (let start = 0; start < waiting.length; start += 1) {
    let joined = '';
    for (let end = start; end < waiting.length; end += 1) {
      const record = waiting[end] as LedgerSendRecord;
      const accepted = instant(record.acceptedAt);
      if (accepted === undefined || writtenAt < accepted - RECORD_CLOCK_SLACK_MS) break;
      joined += squeezed(bodyOf(record));
      if (!target.startsWith(joined)) break;
      if (joined === target && end > start) return waiting.slice(start, end + 1);
    }
  }
  return undefined;
};

/**
 * A delivered send the loaded transcript does not show YET: confirmed within `LANDING_GRACE_MS`, with no
 * user row written after it that nothing else explains. Such a row is most likely this very message in a
 * shape that could not be matched (a redaction, a harness rewording), and drawing a bubble beside it would
 * be the double this exists to prevent — so then the send is left to the row, as before.
 */
const stillLanding = (
  record: LedgerSendRecord,
  entries: readonly TranscriptEntry[],
  worn: ReadonlyMap<number, LedgerSendRecord>,
  nowMs: number,
): boolean => {
  if (record.fate !== 'delivered') return false;
  const confirmed = instant(record.fateAt) ?? instant(record.evidence?.observedAt);
  // A row this device keeps (`outbox`) waits for the transcript as long as it is kept (the outbox lets go of it), not 30 s.
  if (record.outbox === undefined && (confirmed === undefined || nowMs - confirmed > LANDING_GRACE_MS)) return false;
  const accepted = instant(record.acceptedAt) ?? Number.NEGATIVE_INFINITY;
  return !entries.some(
    (entry, index) =>
      entry.kind === 'user' &&
      entry.images === undefined &&
      !worn.has(index) &&
      (entry.at === undefined || entry.at >= accepted - RECORD_CLOCK_SLACK_MS),
  );
};

/** How long a row that landed through a turn file may wait to be told whose it is. */
const UNNAMED_ROW_MS = 3_000;
/** How far this device's clock may be behind the machine's for such a row to wait at all. */
const UNNAMED_AHEAD_MS = 1_000;

/**
 * Could this send have become a turn the ledger has not told of yet? Not one that says it waits: stuck before the ferret's box, or in the queue for a
 * reason. A queue read that is a moment old still says "queued" of one that was just typed, and names no reason.
 */
const mayHaveLanded = (record: LedgerSendRecord): boolean =>
  travelling(record) &&
  record.turn === undefined &&
  record.path === undefined &&
  record.stuckAt === undefined &&
  record.queue?.waitReason === undefined &&
  isOwnSend(record);

/**
 * Until when a row that has JUST landed through a turn file is kept back, or `undefined`: a message of the reader's is on its way and the ledger has
 * not said yet which turn that one became. The pointer names a turn and no send, so nobody can say yet whether this is that message: drawn now it
 * would stand beside the message's own bubble, twice for a moment. The next ledger read says it. The row's own age bounds it.
 */
const unnamedUntil = (
  entry: TranscriptEntry,
  records: readonly LedgerSendRecord[],
  nowMs: number,
): number | undefined => {
  const at = entry.at;
  if (entry.kind !== 'user' || entry.handoff?.kind !== 'turn' || at === undefined) return undefined;
  if (nowMs < at - UNNAMED_AHEAD_MS || nowMs >= at + UNNAMED_ROW_MS) return undefined;
  const waits = records.some(
    record =>
      mayHaveLanded(record) && (instant(record.acceptedAt) ?? Number.POSITIVE_INFINITY) - RECORD_CLOCK_SLACK_MS <= at,
  );
  return waits ? at + UNNAMED_ROW_MS : undefined;
};

/** The next instant a row that is kept back shows by itself, though nothing new is read: the chat is drawn anew then. */
export const nextUnnamedRow = (
  entries: readonly TranscriptEntry[],
  records: readonly LedgerSendRecord[],
  nowMs: number,
): number | undefined => {
  if (!records.some(mayHaveLanded)) return undefined;
  const times = entries.flatMap(entry => unnamedUntil(entry, records, nowMs) ?? []);
  return times.length === 0 ? undefined : Math.min(...times);
};

/** A send drawn as a bubble of its own. */
const ownBubble = (record: LedgerSendRecord): TranscriptEntry => ({
  id: sendRowId(record.sendId),
  kind: 'ledger',
  text: withoutItsLine(record.message),
  ledger: record,
  placement: 'chronological',
});

/**
 * Puts the send ledger INTO the conversation, and draws every message the reader sent exactly ONCE.
 *
 * A SEND IS ONE BUBBLE FOR ITS WHOLE LIFE. While it travels it is its own bubble after the conversation
 * — that is where it truly is, after everything the agent has read. The moment the transcript carries
 * it, that row WEARS the send and the trailing bubble is gone in the same render; the daemon's
 * confirmation then only moves the row's mark. Both are drawn under `sendRowId`, so the hand-over is one
 * element whose mark advances, never a second copy that appears and then vanishes. The bug this closes
 * was exactly that: the trailing bubble stayed until the daemon said "delivered", so for a poll or two
 * the reader saw their message twice and then watched the conversation jump.
 *
 *   * A row WEARS a send it is (`wearSends`): the daemon proved it there (delivered), or it is landing
 *     (the send is still accepted or queued, and the row was written after it with the same words). A
 *     message handed over through a FILE is matched by the turn or send its pointer names instead, since
 *     the row's text is only the pointer. A delivered send whose row is outside the loaded window simply
 *     has nothing to wear, which is right: it is in the conversation, just not on screen.
 *   * Several sends the harness joined into one message are worn by that one row (`joinedSends`).
 *   * A send still on its way is shown after the transcript, oldest first, as its own bubble: sending, held
 *     in the agent's queue, held for a revive — and, briefly, a delivered one whose row the loaded
 *     transcript does not carry yet (`stillLanding`), so a confirmation that outruns the transcript read
 *     does not make the message blink out.
 *   * A TERMINAL send — cancelled, or given up on — is NOT under the conversation: nothing is trying to
 *     deliver it, so pinning it below the live messages made the whole chat feel blocked. It is placed in
 *     the timeline at the moment it was SENT and drawn as a one-line note (`settledForm`), the whole
 *     bubble only while fresh or once the reader opened it. If the daemon later finds it WAS delivered it
 *     is worn by its transcript row like any other, under the same key, so the note becomes the
 *     message in place. A cancelled one retires after ten minutes.
 *   * Any undelivered send the reader dismissed (`view.dismissed`) is not drawn at all. That is a choice
 *     about THIS device's screen: the daemon is never told, and a dismissed send that turns out to be
 *     delivered is still the message it became.
 *
 * This never decides a FATE: a landing row wears the send's own fate until the daemon moves it. Matching
 * only chooses which row shows a message the daemon already has; a row it cannot place stays unworn
 * rather than guessed. A send that settled without arriving retires from view a day after it was sent;
 * the ledger itself keeps it.
 *
 * Once every row wears its send, a message THIS ferret sent that its recipient has since answered reads
 * `replied` (`markReplies`) — the answer is often a hand-off whose sender only its send names.
 */
export const placeLedgerRows = (
  loaded: readonly TranscriptEntry[],
  records: readonly LedgerSendRecord[],
  nowMs: number = Date.now(),
  view: SendViewState = EMPTY_SEND_VIEW,
  anchors: SendAnchors = new Map(),
): readonly TranscriptEntry[] => {
  const folded = foldLedgerSendRecords(records);
  const entries = withoutTakenBackRows(loaded, folded, carries);
  const { worn, inside, turns, kept } = wearSends(entries, folded);
  const shown = new Set([
    ...[...worn.values()].map(record => record.sendId),
    ...[...turns.values()].flatMap(parts => parts.map(part => part.record.sendId)),
    ...[...kept.values()].flatMap(riders => riders.map(rider => rider.sendId)),
  ]);
  const unplaced = folded.filter(
    record =>
      !shown.has(record.sendId) &&
      !inside.has(record.sendId) &&
      (record.fate === 'delivered' || !view.dismissed.has(record.sendId)),
  );
  const settled = unplaced
    .filter(record => isSettledUndelivered(record) && keepsItsRow(record, nowMs, view.expanded))
    .reverse();
  const travelling = unplaced
    .filter(
      record =>
        !isSettledUndelivered(record) && (keepsItsRow(record, nowMs) || stillLanding(record, entries, worn, nowMs)),
    )
    .reverse();
  const conversation = entries.flatMap((entry, index): TranscriptEntry[] => {
    const parts = turns.get(index);
    if (parts !== undefined) {
      const { peer: _peer, handoff: _handoff, automatic: _automatic, ...row } = entry;
      return parts.map(({ record, text, peer }) => ({
        ...row,
        ...(peer === undefined ? {} : { peer }),
        id: sendRowId(record.sendId),
        text,
        send: record,
      }));
    }
    const send = worn.get(index);
    if (send === undefined) return unnamedUntil(entry, unplaced, nowMs) === undefined ? [entry] : [];
    // What could not be cut out was still read here: above the answer to it, never at the end of the conversation.
    return [{ ...entry, id: sendRowId(send.sendId), send }, ...(kept.get(index) ?? []).map(ownBubble)];
  });
  const aliases = new Map(
    [...worn].flatMap(([index, send]) => {
      const source = entries[index];
      return source === undefined ? [] : [[source.id, sendRowId(send.sendId)] as const];
    }),
  );
  const timeline = settled.reduce(
    (rows, record) => withSettledNote(rows, record, settledForm(record, nowMs, view.expanded)),
    conversation,
  );
  const rows = [...timeline, ...travelling.map(ownBubble)];
  // Each taken send owns its boundary. An unrelated pending row cannot push it below its reply.
  return markReplies(
    travelling.reduceRight(
      (drawn, record) => {
        const before = anchors.get(record.sendId);
        return before === undefined
          ? drawn
          : anchorSendRow(drawn, record.sendId, new Set([...before].map(id => aliases.get(id) ?? id)));
      },
      rows as readonly TranscriptEntry[],
    ),
  );
};

/** A spoken turn the ferret is taking up now (not held): the one kind drawn where it was said, before the reply it gets. */
export const isSpokenInPlace = (record: LedgerSendRecord): boolean =>
  (record.fate === 'accepted' || record.fate === 'delivered') && isSpokenSend(record) && !isHeldByHarness(record);

/**
 * Puts a terminal send's note into the timeline at the moment it was sent: before the first row written
 * after it. Rows with no time stay where they are, and notes arrive oldest first, so two notes keep their
 * order. A send older than everything loaded sits at the top and says so; one with no readable time goes
 * last and says that.
 */
const withSettledNote = (
  rows: readonly TranscriptEntry[],
  record: LedgerSendRecord,
  settled: SettledForm,
): TranscriptEntry[] => {
  const sentAt = instant(record.acceptedAt);
  const after = sentAt === undefined ? -1 : rows.findIndex(row => row.at !== undefined && row.at > sentAt);
  const index = after === -1 ? rows.length : after;
  const placement: LedgerBlockPlacement =
    sentAt === undefined ? 'unknown-time' : index === 0 && rows.length > 0 ? 'before-loaded' : 'chronological';
  const note: TranscriptEntry = {
    id: sendRowId(record.sendId),
    kind: 'ledger',
    text: withoutItsLine(record.message),
    ledger: record,
    placement,
    settled,
  };
  return [...rows.slice(0, index), note, ...rows.slice(index)];
};

/**
 * Is this the reader's OWN send — typed by a person here, not a teammate's message and not Ferretry's
 * own notice? Only an own send is drawn as the reader's bubble while it travels, so that it is the same
 * bubble the transcript row draws once it lands.
 */
export const isOwnSend = (record: LedgerSendRecord): boolean =>
  record.from === undefined &&
  record.fromName === undefined &&
  !isFerretryNoticeSend(record) &&
  scriptBehind(record) === undefined &&
  ferretryFeatureOf(record) === undefined &&
  peerFrom(record.message).from === null;

/** Is this the reader's own SPOKEN turn (voice mode sent it: `(voice) words`, with or without a cut note or the ON marker)? */
export const isSpokenSend = (record: LedgerSendRecord): boolean =>
  readVoiceMessage(record.message) !== null && isOwnSend(record);

/** Ferretry's own notice, never the reader's words: a daemon sender, or text that reads as a notice. */
export const isFerretryNoticeSend = (record: LedgerSendRecord): boolean =>
  record.senderKind === 'daemon' || parseFerretryNotice(record.message) !== null;

/**
 * What the document of a send handed over through a FILE holds, or `undefined` for a send typed into the
 * agent directly. The send's stored message is exactly what the daemon wrote there, so the bubble can
 * draw the document's message — and name its files — before the document is ever read. A row whose pointer names this very
 * send says it went through a file sooner than the ledger's next read does: without that the row had no words for a frame or two.
 */
export const handedOverDraft = (
  record: LedgerSendRecord,
  pointer?: HandoffPointer,
): ReturnType<typeof parseMessageAttachments> | undefined =>
  record.path === 'turn-file' ||
  record.path === 'native-file' ||
  (pointer?.kind === 'queued' && pointer.sendId === record.sendId)
    ? parseMessageAttachments(record.message)
    : undefined;
