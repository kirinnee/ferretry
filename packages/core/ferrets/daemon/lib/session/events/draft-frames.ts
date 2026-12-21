import {
  SESSION_DRAFT_MAX_CHARS,
  SESSION_DRAFT_PIECE_MAX_CHARS,
  type SessionReplyDraft,
} from '../../protocol/session-live.ts';

/**
 * The reply a source reads right now: the whole draft so far under a stable id, already masked and held back
 * (`adapters/session/live/harness-reply-drafts.ts`). `tooLong`: the harness's draft is past the whole-draft cap, so it
 * is not carried at all (its `text` is empty and is never sent).
 */
export interface DraftReading {
  readonly id: string;
  readonly turn?: string;
  readonly after?: SessionReplyDraft['after'];
  readonly text: string;
  readonly tooLong?: boolean;
}

/**
 * What one socket was last told about drafts (`docs/reply-streaming.md`): the id, and the text it holds for it.
 * `over` marks an id the daemon stopped drafting (past the cap): its `end` is already sent and it stays quiet until the id changes.
 */
export interface DraftMemory {
  readonly id: string;
  readonly text: string;
  readonly over: boolean;
}

export interface DraftPlan {
  /** What goes out this tick, in order (empty: nothing changed). */
  readonly frames: readonly SessionReplyDraft[];
  /** What the socket has been told once those frames are sent. */
  readonly memory: DraftMemory | undefined;
}

/** How many leading characters two texts share. */
export const commonPrefixLength = (a: string, b: string): number => {
  const limit = Math.min(a.length, b.length);
  let i = 0;
  while (i < limit && a.charCodeAt(i) === b.charCodeAt(i)) i += 1;
  return i;
};

/** True for the first half of a surrogate pair: a cut right after it would split a character. */
const isHighSurrogate = (code: number): boolean => code >= 0xd800 && code <= 0xdbff;

/**
 * `text` (which starts at `from` in the draft) as consecutive pieces of at most `SESSION_DRAFT_PIECE_MAX_CHARS` UTF-16
 * code units each, with increasing `from`, never cutting a surrogate pair. An empty text is one empty piece (a shrink).
 */
function draftPieces(
  sessionId: string,
  id: string,
  turn: string | undefined,
  at: string,
  from: number,
  text: string,
  after: SessionReplyDraft['after'],
): readonly SessionReplyDraft[] {
  const pieces: SessionReplyDraft[] = [];
  let start = 0;
  do {
    let end = Math.min(text.length, start + SESSION_DRAFT_PIECE_MAX_CHARS);
    if (end < text.length && isHighSurrogate(text.charCodeAt(end - 1))) end -= 1;
    pieces.push({
      sessionId,
      id,
      ...(turn === undefined ? {} : { turn }),
      ...(after === undefined ? {} : { after }),
      at,
      from: from + start,
      text: text.slice(start, end),
    });
    start = end;
  } while (start < text.length);
  return pieces;
}

/**
 * PURE: what to say on one socket now that the source reads `reading`, given what that socket was last told.
 *
 * - the same id, changed text: a piece with `from` = the shared prefix with what was sent (an append sends only the new
 *   tail; a rewrite or a shrink sends a smaller `from`), split into frames of at most `SESSION_DRAFT_PIECE_MAX_CHARS`;
 * - a new id: `end` for the old one, then the whole new text from 0;
 * - no reading (or an empty one) after a draft: `end` for it, once;
 * - past `SESSION_DRAFT_MAX_CHARS`: `end` for the id once, then nothing for it until the id changes.
 */
export function planDraftFrames(
  memory: DraftMemory | undefined,
  reading: DraftReading | undefined,
  sessionId: string,
  at: string,
): DraftPlan {
  const end = (id: string): SessionReplyDraft => ({ sessionId, id, at, end: true });
  const endOld = (): readonly SessionReplyDraft[] => (memory === undefined || memory.over ? [] : [end(memory.id)]);
  if (reading === undefined || (reading.text === '' && reading.tooLong !== true))
    return { frames: endOld(), memory: undefined };
  const same = memory?.id === reading.id;
  if (reading.tooLong === true || reading.text.length > SESSION_DRAFT_MAX_CHARS) {
    if (same && memory?.over === true) return { frames: [], memory };
    // A block that outgrew the cap while shown is ended; one that was never shown has nothing to end.
    return { frames: same ? [end(reading.id)] : endOld(), memory: { id: reading.id, text: '', over: true } };
  }
  if (memory !== undefined && same) {
    if (memory.over || memory.text === reading.text) return { frames: [], memory };
    const from = commonPrefixLength(memory.text, reading.text);
    return {
      frames: draftPieces(sessionId, reading.id, reading.turn, at, from, reading.text.slice(from), reading.after),
      memory: { id: reading.id, text: reading.text, over: false },
    };
  }
  return {
    frames: [...endOld(), ...draftPieces(sessionId, reading.id, reading.turn, at, 0, reading.text, reading.after)],
    memory: { id: reading.id, text: reading.text, over: false },
  };
}
