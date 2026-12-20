/**
 * A CHAT'S HISTORY, AS PAGES LAID END TO END — the pure half of scrolling up past the newest messages.
 *
 * The chat reads a session's tail on every poll: its newest events, from a byte of the transcript the
 * daemon names (`start`). Scrolling up reads the page `before` the oldest one held, and the page before
 * that, until a page starts at byte `0` and the conversation is whole. Every page begins on a record
 * boundary, so pages that meet at a `start` share no record and miss none, and their text is simply
 * joined.
 *
 * THE TAIL MOVES, AND THAT IS THE ONE HARD PART. Each new record pushes the tail's `start` forward, so
 * the older history held stops where the tail USED to begin (`anchor`). When the tail moves past it,
 * the bytes between are read as a gap and joined onto the held history before the new tail is shown —
 * until then the previous tail stays on screen, so nothing between the two is ever missing.
 *
 * A DIFFERENT FILE STARTS AGAIN. Offsets name places in one file; a tail read from another (the session
 * was re-bound) drops everything older and is the whole history again.
 */

/**
 * One page the daemon served: its text, the byte it begins at, the byte after its last WHOLE record, and which file it
 * came from. `end` is the cursor the next read starts at (`from=end`): a record the harness is still writing lies after it.
 */
export interface LogPage {
  readonly log: string;
  readonly start: number;
  readonly end: number;
  readonly file: string;
  /** Where each line of `log` came from, one per event; absent from a daemon that predates search. */
  readonly offsets?: readonly number[];
}

export interface TranscriptHistory {
  /** The newest page — the tail that is joined after the older history. */
  readonly tail: LogPage | null;
  /** Older text, oldest first, covering `[olderStart, anchor)`. Empty until the reader scrolls up. */
  readonly older: string;
  /** Where the older history begins: `null` while none is held. */
  readonly olderStart: number | null;
  /** Where the older history ends, which is where the tail it is joined to begins. */
  readonly anchor: number | null;
  /** `older`'s line offsets, or `null` once a page came without them. */
  readonly olderOffsets: readonly number[] | null;
}

export const EMPTY_HISTORY: TranscriptHistory = {
  tail: null,
  older: '',
  olderStart: null,
  anchor: null,
  olderOffsets: [],
};

/** Two runs of offsets joined, or `null` when either is unknown. */
const joinOffsets = (
  older: readonly number[] | null | undefined,
  newer: readonly number[] | null | undefined,
): readonly number[] | null => (older == null || newer == null ? null : [...older, ...newer]);

/** Where every line of the whole history came from, or nothing when some page did not say. */
export const historyOffsets = (history: TranscriptHistory): readonly number[] | undefined =>
  joinOffsets(history.olderOffsets, history.tail?.offsets ?? null) ?? undefined;

/** What the reader can do at the top of the chat. */
export type TranscriptHistoryStatus =
  /** The daemon cannot page (an older one), or nothing has been read yet: no older history is offered. */
  | 'unavailable'
  /** There is older history to load. */
  | 'more'
  | 'loading'
  /** The first message is on screen. */
  | 'start'
  /** The log retained no earlier rows; this is not a claim to have reached its beginning. */
  | 'gone'
  /** The last older page failed; loading again retries it. */
  | 'error';

export const joinLogs = (older: string, newer: string): string =>
  older === '' ? newer : newer === '' ? older : `${older}\n${newer}`;

/** The whole history as one log: what the chat renders. */
export const historyLog = (history: TranscriptHistory): string => joinLogs(history.older, history.tail?.log ?? '');

/** The byte the oldest page held begins at: where the next older page ends. */
export const oldestStart = (history: TranscriptHistory): number | null =>
  history.olderStart ?? history.tail?.start ?? null;

/** What a tail read asks of the history: nothing, or the gap between the held history and the new tail. */
export type TailOutcome =
  | { readonly kind: 'applied'; readonly history: TranscriptHistory }
  | { readonly kind: 'gap'; readonly from: number; readonly before: number; readonly file: string };

/**
 * A freshly read tail, joined to the history held.
 *
 * With no older history, or one that ends exactly where this tail begins, the tail is simply the new
 * end. A tail that has moved past the held history needs the bytes between first (`gap`). A tail of
 * another file — or one that begins BEFORE where the held history ends, which no append can produce —
 * starts the history again.
 */
export const withTail = (history: TranscriptHistory, tail: LogPage): TailOutcome => {
  if (history.olderStart === null || history.anchor === null || history.tail?.file !== tail.file)
    return { kind: 'applied', history: { ...EMPTY_HISTORY, tail } };
  if (tail.start === history.anchor) return { kind: 'applied', history: { ...history, tail } };
  if (tail.start > history.anchor) return { kind: 'gap', from: history.anchor, before: tail.start, file: tail.file };
  return { kind: 'applied', history: { ...EMPTY_HISTORY, tail } };
};

/** What a forward read asks of the history: nothing, the bytes it skipped first, or a fresh start. */
export type AppendOutcome = TailOutcome | { readonly kind: 'restart' };

/**
 * The records read FORWARD from the tail's `end`, joined onto the tail.
 *
 * The page must begin exactly where the tail ends. One that begins later was cut to the newest `limit` events
 * (`start` > `from`): the bytes between are read as a gap first, by the same backward reads a moved tail uses. One
 * that begins before it, or comes from another file, names nothing this history holds, so the tail is read afresh.
 */
export const withAppend = (history: TranscriptHistory, page: LogPage): AppendOutcome => {
  const tail = history.tail;
  if (tail === null || page.file !== tail.file || page.start < tail.end) return { kind: 'restart' };
  if (page.start > tail.end) return { kind: 'gap', from: tail.end, before: page.start, file: tail.file };
  const offsets = joinOffsets(tail.offsets, page.offsets);
  return {
    kind: 'applied',
    history: {
      ...history,
      tail: {
        log: joinLogs(tail.log, page.log),
        start: tail.start,
        end: page.end,
        file: tail.file,
        ...(offsets === null ? {} : { offsets }),
      },
    },
  };
};

/**
 * The gap between the held history and a tail that moved on, read as `[from, tail.start)` and joined
 * in — or the history started again when the gap could not be read whole (it began past `from`).
 */
export const withGap = (history: TranscriptHistory, gap: LogPage, tail: LogPage): TranscriptHistory => {
  if (history.anchor === null || gap.start !== history.anchor || gap.file !== tail.file)
    return { ...EMPTY_HISTORY, tail };
  return {
    ...history,
    older: joinLogs(history.older, gap.log),
    olderOffsets: joinOffsets(history.olderOffsets, gap.offsets),
    anchor: tail.start,
    tail,
  };
};

/**
 * An older page, read `before` the oldest byte held, put in front of the history.
 *
 * `before` is the byte the page was asked for, because the tail may have moved while it was in flight:
 * the history then ends at `before`, and the next tail read fills the gap from there
 * ({@link historyMeetsTail}). A page of another file than the one held, or for a place the history no
 * longer begins at, is not joined at all.
 */
export const withOlder = (history: TranscriptHistory, page: LogPage, before: number): TranscriptHistory => {
  const tail = history.tail;
  if (tail === null || page.file !== tail.file) return history;
  if (history.olderStart === null ? before > tail.start : before !== history.olderStart) return history;
  return {
    ...history,
    older: joinLogs(page.log, history.older),
    olderOffsets: joinOffsets(page.offsets, history.olderOffsets),
    olderStart: page.start,
    anchor: history.anchor ?? before,
  };
};

/** Whether the held history and its tail meet, so the tail needs no gap before it is shown in place. */
export const historyMeetsTail = (history: TranscriptHistory): boolean =>
  history.anchor === null || history.tail?.start === history.anchor;
