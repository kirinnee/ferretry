/**
 * THE REPLY THE FERRET IS WRITING RIGHT NOW, as the chat holds and draws it (`docs/reply-streaming.md`).
 *
 * The daemon sends `draft` frames (`SessionReplyDraftSchema`) for a harness that can stream; the transcript stays the truth.
 * This file is the whole of the chat's rule for them, pure and total, so the stream hook and the screen only wire it:
 *
 *   - `reduceDraft`  — one frame applied to what the chat holds (a piece that cannot apply is ignored until the next
 *                      `from: 0`; an `end` marks the draft over and dated);
 *   - `draftCovers`  — has the transcript's own assistant message caught up with the draft? (the "covered" rule);
 *   - `withDraft`    — the rows to draw: the transcript with the draft as the LAST assistant row while it is not covered,
 *                      and the covering row stamped with `speechId` so Voice never speaks the draft's lines twice.
 *
 * ONE RENDER. The draft and the covering row are decided from the same rows in the same call, so the draft is gone in the very
 * render the real message appears: no duplicate, no flicker, no gap.
 */
import { applyDraftPiece, type SessionReplyDraft } from '@ferretry/core-ferrets/contract';
import { normalizeForCover } from '@ferretry/std';
import type { HeldInTurn } from './held-in-turn.ts';
import { isSpokenInPlace } from './ledger-placement.ts';
import { anchorSendRow, isHeldByHarness, type SendAnchors } from './send-anchors.ts';
import type { TranscriptEntry } from './transcript-entries.ts';

/** What the chat holds of one draft. */
export interface HeldDraft {
  readonly id: string;
  /** The turn this block belongs to (every block of one turn shares it); absent when the harness cannot tell. */
  readonly turn?: string;
  /** The daemon's log head before sampling this block; independent of when either stream reached this device. */
  readonly after?: { readonly epoch: number; readonly seq: number };
  /** The whole draft so far. */
  readonly text: string;
  /** The daemon said the draft is over (landed, interrupted or gone). */
  readonly ended?: true;
  /** When the chat heard it end (ms). */
  readonly endedAt?: number;
  /**
   * The stream dropped while it grew, and no newer stream has named it since: the words stay, and can lack the ones written while it
   * was away. With `ended`, the new stream was silent about it.
   */
  readonly dropped?: true;
}

/** An ended draft the transcript never covered (an interrupted turn) goes this long after it ended. */
export const DRAFT_LINGER_MS = 10_000;

/** How many characters of the draft's start the covering message must match (after normalising). */
export const COVER_PREFIX_CHARS = 60;

/** Two drafts of one turn that share this many normalised characters from the start are one reply, read twice. */
const SAME_REPLY_CHARS = 20;

/** The row id of a draft, and the `speechId` its covering message carries. */
export const draftRowId = (draftId: string): string => `draft:${draftId}`;

/** How many draft-to-row memories a chat keeps: one per reply block, and a turn has few. */
const MEMORY_LIMIT = 64;

/** The turn field of whichever of these carries one (a piece may add it to a draft whose first piece had none). */
const turnOf = (...sources: readonly { readonly turn?: string | undefined }[]): { readonly turn?: string } => {
  const turn = sources.find(source => source.turn !== undefined)?.turn;
  return turn === undefined ? {} : { turn };
};

const afterOf = (held: HeldDraft | null, frame: SessionReplyDraft): Pick<HeldDraft, 'after'> => {
  const after = held?.after ?? frame.after;
  return after === undefined ? {} : { after };
};

/**
 * Applies one `draft` frame to what the chat holds. A piece with the held id applies at its `from`; a piece it cannot
 * apply (past what is held: a frame was missed) leaves the draft as it was; a piece of ANOTHER id replaces the draft only
 * when it starts at `0`. An `end` of the held id marks it ended at `now`; an `end` of any other id is not this draft's.
 */
export const reduceDraft = (held: HeldDraft | null, frame: SessionReplyDraft, now: number): HeldDraft | null => {
  if (frame.end === true)
    return held?.id === frame.id
      ? { id: held.id, ...turnOf(held), ...afterOf(held, frame), text: held.text, ended: true, endedAt: now }
      : held;
  // The schema pairs `from` with `text`; a frame with neither is not a piece.
  if (frame.from === undefined || frame.text === undefined) return held;
  const piece = { from: frame.from, text: frame.text };
  if (held?.id === frame.id) {
    const next = applyDraftPiece(held.text, piece);
    return next === undefined ? held : { id: frame.id, ...turnOf(held, frame), ...afterOf(held, frame), text: next };
  }
  return frame.from === 0 ? { id: frame.id, ...turnOf(frame), ...afterOf(null, frame), text: frame.text } : held;
};

/**
 * The rows that open a turn: the person's message, or a send of theirs still landing (its ledger row) that the chat
 * already held when it first held the draft (`before`). A send made WHILE the reply grows is not the turn's opener: the
 * reply's own message lands before it, and it must still cover the draft.
 */
const opensTurn = (entry: TranscriptEntry, before: ReadonlySet<string>): boolean =>
  entry.kind === 'user' ||
  (entry.kind === 'ledger' &&
    before.has(entry.id) &&
    (entry.ledger === undefined || entry.ledger.fate === 'delivered' || isSpokenInPlace(entry.ledger)));

/** What the chat knows of ONE draft besides its text: which rows it may never be covered by, and what covered it. */
interface DraftNote {
  readonly after?: { readonly epoch: number; readonly seq: number };
  /** The row ids the chat held when it FIRST held this draft. A row that was already there can never be the draft's message. */
  readonly before: ReadonlySet<string>;
  /** The row that covered this draft. Once set it is never replaced, and no other draft may take that row. */
  readonly covering?: string;
  /** The row ids the chat held when it first drew the draft ended, or dropped: a turn-opening row beyond them means the turn moved on. */
  readonly rowsAtEnd?: ReadonlySet<string>;
  /** The draft proves THIS held send was taken up, even before the independent fate poll arrives. */
  readonly sendId?: string;
  readonly takenAfter?: ReadonlySet<string>;
  /** The draft's turn, when its harness said one: a draft of a NEW turn proves a held send was taken up. */
  readonly turn?: string;
  /** Lets a newly arriving covering row retire the preceding draft in the same read as a new draft. Dropped once covered. */
  readonly text?: string;
  /** When the turn's next block took this uncovered draft's place in the stream (ms): its words stay until their message comes. */
  readonly leftAt?: number;
  /** The row ids on screen when the chat first held this draft: a reply already shown then is an earlier block's. */
  readonly seen?: ReadonlySet<string>;
}

/**
 * Does draft `id` only say again how a reply of its turn begins that the reader already has: a message on screen when the draft
 * began, or an earlier draft of the turn, or the message that took its place? The daemon reads the screen before it reads the
 * transcript, so when replies land in between, the words of an old one arrive as the next draft; no message will ever
 * cover them. A new reply that begins with the same words is drawn from its first word that differs.
 */
const repeatsShownReply = (
  entries: readonly TranscriptEntry[],
  memory: DraftMemory,
  id: string,
  text: string,
  note: DraftNote,
): boolean => {
  const words = normalizeForCover(text).slice(0, COVER_PREFIX_CHARS);
  if (words === '') return false;
  const says = (reply: string): boolean => normalizeForCover(reply).startsWith(words);
  const opening = entries.findLastIndex(entry => opensTurn(entry, note.before));
  if (
    entries.some(
      (entry, index) =>
        index > opening &&
        entry.kind === 'assistant' &&
        (note.before.has(entry.id) || note.seen?.has(entry.id) === true) &&
        says(entry.text),
    )
  )
    return true;
  for (const [earlier, held] of memory) {
    if (earlier === id) return false;
    if (held.turn === undefined || held.turn !== note.turn) continue;
    // The message, once it is here: the draft it covered can be shorter than the words that come again.
    const message = entries.find(entry => entry.id === held.covering)?.text;
    if (says(message ?? held.text ?? '')) return true;
    // Until then the words that come again can be a little longer than the draft that waits.
    const waiting = message === undefined ? normalizeForCover(held.text ?? '').slice(0, COVER_PREFIX_CHARS) : '';
    if (waiting.length >= SAME_REPLY_CHARS && words.startsWith(waiting)) return true;
  }
  return false;
};

/**
 * The turn's earlier blocks whose own message has not come yet: the stream went on to the next block first. They are drawn
 * as ended drafts, above the one that grows, so words a person has read never leave before their message takes their place.
 */
const waitingBlocks = (
  entries: readonly TranscriptEntry[],
  memory: DraftMemory,
  draft: HeldDraft,
  taken: ReadonlySet<string>,
  now: number,
): readonly TranscriptEntry[] =>
  [...memory].flatMap(([id, note]) =>
    id !== draft.id &&
    note.covering === undefined &&
    note.text !== undefined &&
    note.leftAt !== undefined &&
    note.after !== undefined &&
    note.turn !== undefined &&
    note.turn === draft.turn &&
    !repeatsShownReply(entries, memory, id, note.text, note) &&
    drawable(entries, { id, text: note.text, ended: true, endedAt: note.leftAt, after: note.after }, note, taken, now)
      ? [{ id: draftRowId(id), kind: 'assistant' as const, text: note.text, awaitsMessage: true as const }]
      : [],
  );

/** What the chat remembers per draft id (oldest first), so a stamp and a snapshot survive every re-read. */
export type DraftMemory = ReadonlyMap<string, DraftNote>;

const idsOf = (entries: readonly TranscriptEntry[]): ReadonlySet<string> => new Set(entries.map(entry => entry.id));

/** A delayed first frame still excludes exactly the rows that existed before the daemon began that draft. */
function beforeDraft(entries: readonly TranscriptEntry[], draft: HeldDraft): ReadonlySet<string> {
  const after = draft.after;
  if (after === undefined) return idsOf(entries);
  return new Set(
    entries
      .filter(entry => {
        const version = entry.version;
        return (
          version === undefined ||
          version.epoch < after.epoch ||
          (version.epoch === after.epoch && version.seq <= after.seq)
        );
      })
      .map(entry => entry.id),
  );
}

/**
 * Does the transcript hold the message this draft was growing into? An assistant row AFTER the turn's last opening row
 * (the person's message, or a send of theirs still landing that the chat held before the draft) whose normalised text starts with the draft's first
 * `min(60, n)` normalised characters — and that is NOT a row the chat already held when it first held the draft
 * (`before`: a draft's first frame is short, so an older answer would match it) and NOT a row another draft took
 * (`taken`). A draft with nothing to match (no letter or digit yet) is covered by nothing.
 */
export const draftCovers = (
  entries: readonly TranscriptEntry[],
  draft: HeldDraft,
  before: ReadonlySet<string> = new Set(),
  taken: ReadonlySet<string> = new Set(),
): TranscriptEntry | undefined => {
  const prefix = normalizeForCover(draft.text).slice(0, COVER_PREFIX_CHARS);
  if (prefix === '') return undefined;
  const openedBeforeDraft = (entry: TranscriptEntry): boolean => {
    const after = draft.after,
      version = entry.version;
    if (after === undefined) return true;
    return version === undefined
      ? before.has(entry.id)
      : version.epoch < after.epoch || (version.epoch === after.epoch && version.seq <= after.seq);
  };
  const lastOpening = entries.findLastIndex(entry => opensTurn(entry, before) && openedBeforeDraft(entry));
  const nextOpening =
    draft.after === undefined
      ? -1
      : entries.findIndex((entry, index) => index > lastOpening && opensTurn(entry, before));
  return entries
    .slice(lastOpening + 1, nextOpening < 0 ? undefined : nextOpening)
    .find(
      entry =>
        entry.kind === 'assistant' &&
        (draft.after === undefined ||
          (entry.version !== undefined &&
            (entry.version.epoch > draft.after.epoch ||
              (entry.version.epoch === draft.after.epoch && entry.version.seq > draft.after.seq)))) &&
        !before.has(entry.id) &&
        !taken.has(entry.id) &&
        normalizeForCover(entry.text).startsWith(prefix),
    );
};

/**
 * Is the draft still worth drawing at `now` (an ended one lingers {@link DRAFT_LINGER_MS}) and has no newer turn opened since it
 * ended? A newer reply that did not match its words is taken for its message, unless it is another draft's (`taken`) or was
 * on screen before this draft was: that one is an earlier block, and the words here still wait for theirs.
 */
const drawable = (
  entries: readonly TranscriptEntry[],
  draft: HeldDraft,
  note: DraftNote,
  taken: ReadonlySet<string>,
  now: number,
): boolean => {
  if (draft.endedAt !== undefined && now - draft.endedAt >= DRAFT_LINGER_MS) return false;
  const after = draft.after;
  if (
    draft.ended === true &&
    after !== undefined &&
    entries.some(
      entry =>
        entry.kind === 'assistant' &&
        !taken.has(entry.id) &&
        note.seen?.has(entry.id) !== true &&
        entry.version !== undefined &&
        (entry.version.epoch > after.epoch || (entry.version.epoch === after.epoch && entry.version.seq > after.seq)),
    )
  )
    return false;
  // An ended draft that no message covered is dropped when a newer turn-opening row appears: the turn moved on. The rows
  // are compared by id against what the chat held when the draft ended — never the daemon's clock against this device's.
  const atEnd = note.rowsAtEnd;
  return (
    atEnd === undefined ||
    !entries.some(
      entry =>
        // A message sent while the stream is away opens no turn until the transcript holds it.
        (entry.kind === 'user' || (entry.kind === 'ledger' && (draft.dropped !== true || draft.ended === true))) &&
        !atEnd.has(entry.id),
    )
  );
};

export interface DrawnRows {
  readonly entries: readonly TranscriptEntry[];
  readonly memory: DraftMemory;
}

/**
 * The index to put the draft at: after the last row that is not an undelivered send's ledger row, after the send this draft
 * answers (`sendId`) — and after the SPOKEN
 * turns the ferret is taking up (`isSpokenInPlace`) that follow it, which are part of the conversation: the reply to
 * one is always below it, a draft included. A spoken turn the harness HOLDS is a trailing send like a typed one, and the
 * walk stops at the first trailing send, so no turn sent after an earlier typed one is drawn above it.
 */
const draftSlot = (entries: readonly TranscriptEntry[], sendId?: string): number => {
  let slot =
    entries.findLastIndex(
      entry => entry.kind !== 'ledger' || (sendId !== undefined && entry.ledger?.sendId === sendId),
    ) + 1;
  while (slot < entries.length) {
    const { ledger } = entries[slot] ?? {};
    if (ledger === undefined || !isSpokenInPlace(ledger)) break;
    slot += 1;
  }
  return slot;
};

/**
 * The rows to draw. `entries` are the transcript's (with the send ledger placed in them); `draft` is what the chat holds;
 * `memory` is what it already knew. The covering row — now or remembered — carries `speechId: 'draft:<id>'`; the draft is
 * a last assistant row (`draft:<id>`) while nothing covers it.
 *
 * A row covers at most ONE draft and its stamp is never overwritten, and a row the chat already held when it first held
 * the draft never covers it: otherwise, in a turn of several reply blocks, an earlier block would match the next draft's
 * short first frame and Voice would speak that block again.
 */
export const withDraft = (
  entries: readonly TranscriptEntry[],
  draft: HeldDraft | null,
  memory: DraftMemory,
  now: number,
  anchors: SendAnchors = new Map(),
  heldIn: HeldInTurn = new Map(),
): DrawnRows => {
  const remembered = new Map(memory);
  // A transcript poll can cover A in the same render the stream starts B. Retire A before deciding
  // whether B is the oldest held send's reply; an actually uncovered A keeps ownership of its draft.
  for (const [id, old] of remembered) {
    if (old.covering !== undefined || old.text === undefined) continue;
    const taken = new Set(
      [...remembered.values()].flatMap(note => (note.covering === undefined ? [] : [note.covering])),
    );
    const covered = draftCovers(
      entries,
      { id, text: old.text, ...(old.after === undefined ? {} : { after: old.after }) },
      old.before,
      taken,
    );
    if (covered !== undefined) remembered.set(id, { ...old, covering: covered.id });
  }
  for (const old of remembered.values())
    if (old.sendId !== undefined && old.takenAfter !== undefined && !anchors.has(old.sendId))
      entries = anchorSendRow(entries, old.sendId, old.takenAfter);
  let note: DraftNote | undefined;
  let covering: TranscriptEntry | undefined;
  if (draft !== null) {
    let known = remembered.get(draft.id);
    if (known === undefined) {
      // The next block took the stream over: the one before it now waits for its message.
      for (const [id, old] of remembered)
        if (old.text !== undefined && old.leftAt === undefined) remembered.set(id, { ...old, leftAt: now });
      // Only a SENDING or QUEUED send can be taken up: a settled note (cancelled, timed out) is never what a draft proves.
      const travelling = (entry: TranscriptEntry): boolean =>
        entry.ledger !== undefined &&
        entry.settled === undefined &&
        (entry.ledger.fate === 'accepted' || entry.ledger.fate === 'queued');
      // The next block of the turn already drawn is not a take-up: the harness took the held send up at a turn boundary,
      // so only a draft of a turn AFTER the one the send was held in proves it. A send whose held-in turn is unknown (a
      // reload, a turn that opened with a tool) is taken up by no draft. A draft that names no turn keeps the older rule.
      const newTurn = (sendId: string): boolean => {
        const heldInTurn = heldIn.get(sendId);
        return (
          draft.turn === undefined || (heldInTurn !== undefined && heldInTurn !== null && heldInTurn !== draft.turn)
        );
      };
      const previous = [...remembered.values()].at(-1);
      const sameTurn = draft.turn !== undefined && previous?.turn === draft.turn;
      const earlierOpen = [...remembered.values()].some(
        old => old.covering === undefined && old.rowsAtEnd === undefined,
      );
      const takenSends = new Set(
        [...remembered.values()].flatMap(old => (old.sendId === undefined ? [] : [old.sendId])),
      );
      // A message proved in the transcript that no reply was seen for yet is what this reply answers, spoken or typed: the
      // proof can reach this device before the transcript row does.
      const active = entries.findLast(
        (entry, index) =>
          entry.ledger !== undefined &&
          entry.settled === undefined &&
          (isSpokenInPlace(entry.ledger) || entry.ledger.fate === 'delivered') &&
          !takenSends.has(entry.ledger.sendId) &&
          !entries
            .slice(0, index)
            .some(prior => travelling(prior) && prior.ledger !== undefined && isHeldByHarness(prior.ledger)),
      );
      const held =
        earlierOpen || sameTurn
          ? undefined
          : (active ??
            entries.find(
              entry =>
                travelling(entry) &&
                entry.ledger !== undefined &&
                isHeldByHarness(entry.ledger) &&
                !takenSends.has(entry.ledger.sendId) &&
                newTurn(entry.ledger.sendId),
            ));
      known = {
        before: beforeDraft(entries, draft),
        // One first heard as ended may already have its message on screen.
        ...(draft.ended === true ? {} : { seen: idsOf(entries) }),
        ...(draft.after === undefined ? {} : { after: draft.after }),
        ...(held?.ledger === undefined
          ? // The next block of a turn answers the same message as the block before it.
            sameTurn && previous?.sendId !== undefined && previous.takenAfter !== undefined
            ? { sendId: previous.sendId, takenAfter: previous.takenAfter }
            : {}
          : {
              sendId: held.ledger.sendId,
              takenAfter:
                anchors.get(held.ledger.sendId) ??
                (held === active
                  ? idsOf(entries.slice(0, entries.indexOf(held)))
                  : idsOf(entries.filter(entry => entry.kind !== 'ledger'))),
            }),
      };
    }
    if (known.sendId !== undefined && known.takenAfter !== undefined && !anchors.has(known.sendId))
      entries = anchorSendRow(entries, known.sendId, known.takenAfter);
    if (known.covering === undefined) {
      const taken = new Set<string>();
      for (const other of remembered.values()) if (other.covering !== undefined) taken.add(other.covering);
      covering = draftCovers(entries, draft, known.before, taken);
    } else {
      covering = entries.find(entry => entry.id === known.covering);
    }
    // A stamp once set is kept even while its row is not in this read.
    const coveringId = covering?.id ?? known.covering;
    note = {
      before: known.before,
      ...(known.seen === undefined || coveringId !== undefined ? {} : { seen: known.seen }),
      // The newest: a late reading of the screen can have used this id before the reply that now has it.
      ...((draft.after ?? known.after) === undefined ? {} : { after: draft.after ?? known.after }),
      ...(draft.turn === undefined ? {} : { turn: draft.turn }),
      ...(coveringId === undefined ? { text: draft.text } : {}),
      ...(known.sendId === undefined ? {} : { sendId: known.sendId }),
      ...(known.takenAfter === undefined ? {} : { takenAfter: known.takenAfter }),
      ...(coveringId === undefined ? {} : { covering: coveringId }),
      ...(draft.ended === true || draft.dropped === true ? { rowsAtEnd: known.rowsAtEnd ?? idsOf(entries) } : {}),
      ...(draft.endedAt === undefined ? {} : { leftAt: draft.endedAt }),
    };
    remembered.delete(draft.id);
    remembered.set(draft.id, note);
  }
  while (remembered.size > MEMORY_LIMIT) {
    const oldest = remembered.keys().next().value;
    if (oldest === undefined) break;
    remembered.delete(oldest);
  }
  const speech = new Map<string, string>();
  for (const [draftId, held] of remembered)
    if (held.covering !== undefined) speech.set(held.covering, draftRowId(draftId));
  const stamped =
    speech.size === 0
      ? entries
      : entries.map(entry => {
          const speechId = speech.get(entry.id);
          return speechId === undefined ? entry : { ...entry, speechId };
        });
  if (draft === null || note === undefined) return { entries: stamped, memory: remembered };
  const taken = new Set(speech.keys());
  const rows: TranscriptEntry[] = [...waitingBlocks(entries, remembered, draft, taken, now)];
  if (
    covering === undefined &&
    drawable(entries, draft, note, taken, now) &&
    !repeatsShownReply(entries, remembered, draft.id, draft.text, note)
  )
    rows.push({
      id: draftRowId(draft.id),
      kind: 'assistant',
      text: draft.text,
      ...(draft.dropped === true ? { awaitsMessage: true as const } : {}),
    });
  if (rows.length === 0) return { entries: stamped, memory: remembered };
  const slot = draftSlot(stamped, note.sendId);
  return { entries: [...stamped.slice(0, slot), ...rows, ...stamped.slice(slot)], memory: remembered };
};
