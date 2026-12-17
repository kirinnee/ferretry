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
import type { TranscriptEntry } from './transcript-entries.ts';

/** What the chat holds of one draft. */
export interface HeldDraft {
  readonly id: string;
  /** The whole draft so far. */
  readonly text: string;
  /** The daemon said the draft is over (landed, interrupted or gone). */
  readonly ended?: true;
  /** When the chat heard it end (ms). */
  readonly endedAt?: number;
}

/** An ended draft the transcript never covered (an interrupted turn) goes this long after it ended. */
export const DRAFT_LINGER_MS = 10_000;

/** How many characters of the draft's start the covering message must match (after normalising). */
export const COVER_PREFIX_CHARS = 60;

/** The row id of a draft, and the `speechId` its covering message carries. */
export const draftRowId = (draftId: string): string => `draft:${draftId}`;

/** How many draft-to-row memories a chat keeps: one per reply block, and a turn has few. */
const MEMORY_LIMIT = 64;

/**
 * Applies one `draft` frame to what the chat holds. A piece with the held id applies at its `from`; a piece it cannot
 * apply (past what is held: a frame was missed) leaves the draft as it was; a piece of ANOTHER id replaces the draft only
 * when it starts at `0`. An `end` of the held id marks it ended at `now`; an `end` of any other id is not this draft's.
 */
export const reduceDraft = (held: HeldDraft | null, frame: SessionReplyDraft, now: number): HeldDraft | null => {
  if (frame.end === true)
    return held?.id === frame.id ? { id: held.id, text: held.text, ended: true, endedAt: now } : held;
  // The schema pairs `from` with `text`; a frame with neither is not a piece.
  if (frame.from === undefined || frame.text === undefined) return held;
  const piece = { from: frame.from, text: frame.text };
  if (held?.id === frame.id) {
    const next = applyDraftPiece(held.text, piece);
    return next === undefined ? held : { id: frame.id, text: next };
  }
  return frame.from === 0 ? { id: frame.id, text: frame.text } : held;
};

/** Lowercase letters and digits only: what two renderings of one message have in common (markdown marks, wraps, spacing go). */
export const normalizeForCover = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]/gu, '');

/**
 * Does the transcript hold the message this draft was growing into? An assistant row AFTER the turn's last user row whose
 * normalised text starts with the draft's first `min(60, n)` normalised characters. A draft with nothing to match (no
 * letter or digit yet) is covered by nothing.
 */
export const draftCovers = (entries: readonly TranscriptEntry[], draft: HeldDraft): TranscriptEntry | undefined => {
  const prefix = normalizeForCover(draft.text).slice(0, COVER_PREFIX_CHARS);
  if (prefix === '') return undefined;
  const lastUser = entries.findLastIndex(entry => entry.kind === 'user');
  return entries
    .slice(lastUser + 1)
    .find(entry => entry.kind === 'assistant' && normalizeForCover(entry.text).startsWith(prefix));
};

/** Is the draft still worth drawing at `now` (an ended one lingers {@link DRAFT_LINGER_MS}) and has no newer user row followed it? */
const drawable = (entries: readonly TranscriptEntry[], draft: HeldDraft, now: number): boolean => {
  if (draft.endedAt !== undefined && now - draft.endedAt >= DRAFT_LINGER_MS) return false;
  // An ended draft that no message covered is dropped when a newer user row appears: the turn moved on.
  if (draft.ended === true) {
    const userAfter = entries.findLastIndex(entry => entry.kind === 'user' && entry.at !== undefined);
    const endedAt = draft.endedAt ?? 0;
    return userAfter === -1 || (entries[userAfter]?.at ?? 0) <= endedAt;
  }
  return true;
};

/** Which message covered which draft, kept by the chat so the stamp survives every re-read (draft id → row id). */
export type DraftMemory = ReadonlyMap<string, string>;

export interface DrawnRows {
  readonly entries: readonly TranscriptEntry[];
  readonly memory: DraftMemory;
}

/** The index to put the draft at: after the last row that is not an undelivered send's ledger row. */
const draftSlot = (entries: readonly TranscriptEntry[]): number =>
  entries.findLastIndex(entry => entry.kind !== 'ledger') + 1;

/**
 * The rows to draw. `entries` are the transcript's (with the send ledger placed in them); `draft` is what the chat holds;
 * `memory` is what it already knew of which row covered which draft. The covering row — now or remembered — carries
 * `speechId: 'draft:<id>'`; the draft is a last assistant row (`draft:<id>`) while nothing covers it.
 */
export const withDraft = (
  entries: readonly TranscriptEntry[],
  draft: HeldDraft | null,
  memory: DraftMemory,
  now: number,
): DrawnRows => {
  const remembered = new Map(memory);
  const covering = draft === null ? undefined : draftCovers(entries, draft);
  if (draft !== null && covering !== undefined) remembered.set(draft.id, covering.id);
  while (remembered.size > MEMORY_LIMIT) {
    const oldest = remembered.keys().next().value;
    if (oldest === undefined) break;
    remembered.delete(oldest);
  }
  const speech = new Map<string, string>();
  for (const [draftId, rowId] of remembered) speech.set(rowId, draftRowId(draftId));
  const stamped =
    speech.size === 0
      ? entries
      : entries.map(entry => {
          const speechId = speech.get(entry.id);
          return speechId === undefined ? entry : { ...entry, speechId };
        });
  if (draft === null || covering !== undefined || !drawable(entries, draft, now))
    return { entries: stamped, memory: remembered };
  const row: TranscriptEntry = { id: draftRowId(draft.id), kind: 'assistant', text: draft.text };
  const slot = draftSlot(stamped);
  return { entries: [...stamped.slice(0, slot), row, ...stamped.slice(slot)], memory: remembered };
};
