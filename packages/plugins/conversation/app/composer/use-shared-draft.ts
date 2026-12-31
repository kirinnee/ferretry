/**
 * THE COMPOSER'S SHARED DRAFT: the same words on every one of the owner's devices with this draft open.
 *
 * A ferret has one draft per SLOT (`scope.item`): the chat's, and one for each agenda item's Inbox card. Each
 * is its own text, items, revisions and stream, so what is typed under a card never reaches the chat box.
 *
 * The composer keeps its own `draft` state exactly as before; this hook only keeps that state in step.
 * The files and places riding with the draft live HERE (`items`): the composer adds and removes them, and
 * reads back the set every device agrees on.
 * Every change the person makes is turned into an edit and sent; every edit another device makes is
 * applied here and handed back through `setText`, with the edit itself (`onRemote`) so the composer can
 * keep the caret where the person left it. A send empties the draft everywhere (`sent`).
 *
 * WITHOUT A STREAM IT IS THE COMPOSER IT WAS. No store, no carrier, a daemon that refuses: nothing is
 * shown, nothing is lost, and the draft stays this device's own (still saved locally by the composer)
 * until a stream opens — the first snapshot then reconciles the two (`./shared-draft-sync.ts`).
 *
 * The stream reconnects on its own with a growing wait. GAP(app-shell): a reconnect reads the whole draft, since the
 * client socket cannot say where this copy stood (`./seam-drafts.ts`).
 */
import { forgetLateWords, textBeforeLateWords } from './late-words.ts';
import {
  applyTextOp,
  composeTextOps,
  DRAFT_MAX_CHARS,
  DRAFT_STREAM_RESYNC_CLOSE,
  diffToTextOp,
  type DraftClientFrame,
  type DraftItem,
  type DraftSent,
  type DraftServerFrame,
  type TextOp,
  textOpBaseLength,
  transformTextOps,
} from '../../contract/index.ts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { type DaemonDraftStore, documentRestoreStore } from './drafts.ts';
import { type DaemonFerretScope, daemonFerretKey } from './seam.ts';
import type { DraftStreamClient } from './seam-drafts.ts';
import type { DraftPassed } from './send-outbox.ts';
import { openSharedDraftStream, type SharedDraftStreamLink } from './shared-draft-stream.ts';
import {
  applyDisconnect,
  applyLocalItems,
  applyLocalText,
  applyResync,
  applyServerFrame,
  initialSharedDraftState,
  type SharedDraftIdSource,
  type SharedDraftStep,
  type SharedDraftSyncState,
  textsOnTheWay,
} from './shared-draft-sync.ts';

/** The text of a box that kept words (`keep-words.ts`) added to, with what stood there before them; none when no words were kept. */
const explainedBy = (key: string, all: string): { readonly all: string; readonly before: string } | undefined => {
  const before = textBeforeLateWords(key);
  return before === undefined ? undefined : { all, before };
};

/** How long a device's "typing" lasts after its last report, before the hint lets it go. */
const SHARED_DRAFT_TYPING_SHOWN_MS = 5_000;
/** How long after the last keystroke this device says it has stopped typing. */
const SHARED_DRAFT_TYPING_IDLE_MS = 3_000;
/** At most one "I am typing" report per this long: the daemon drops anything past four a second anyway. */
const SHARED_DRAFT_TYPING_REPORT_MS = 1_000;
/** The least time between two presence reports: under the daemon's four a second, with room for jitter. */
const SHARED_DRAFT_PRESENCE_GAP_MS = 350;
/** The longest wait between reconnect attempts. */
const SHARED_DRAFT_RECONNECT_MAX_MS = 30_000;
/** The close code of a stream the page has no place for (the relay's own; the app answers with it before it dials, too). */
const DRAFT_STREAM_NO_PLACE_CLOSE = 4429;

/** Another of the owner's devices with this composer open. */
export interface SharedDraftPeer {
  readonly peer: string;
  readonly device: string;
  readonly typing: boolean;
  /** Files it is still uploading, by name. */
  readonly uploading: readonly string[];
  /** When it last said anything, in this device's clock. */
  readonly seenAt: number;
}

/** A file another device is still uploading: shown here as a placeholder until it joins the draft. */
export interface SharedDraftRemoteUpload {
  readonly device: string;
  readonly name: string;
}

/** One press of send, as `useSharedDraft` remembers it. Opaque to the composer. */
export interface SharedDraftSendMark {
  readonly scope: string;
  /** What the machine's draft may be left at if this page goes before its last edits are answered; unset when all are. */
  readonly passed?: DraftPassed;
}

/** How long a send waits for this device's last keystroke to be answered, to carry its clear. Never longer. */
const SHARED_DRAFT_SEND_CLEAR_WAIT_MS = 1_000;

/** How long the draft of a ferret just left may still tell the machine that a sent message's words are gone. */
const SHARED_DRAFT_LEAVE_MS = 5_000;

/** Separate copies of words waiting to be restored, per ferret: each one a whole draft at most. */
const RESTORE_COPIES = 5;
const restoreScope = (scope: DaemonFerretScope, index: number): DaemonFerretScope => ({
  ...scope,
  ferretId: `${scope.ferretId}\u0000restore-${index}`,
});
const loadRestore = (store: Pick<DaemonDraftStore, 'load'>, scope: DaemonFerretScope): string[] =>
  Array.from({ length: RESTORE_COPIES }, (_, index) => store.load(restoreScope(scope, index))).filter(
    words => words !== '',
  );
const clearRestore = (store: Pick<DaemonDraftStore, 'clear'>, scope: DaemonFerretScope): void => {
  for (let index = 0; index < RESTORE_COPIES; index += 1) store.clear(restoreScope(scope, index));
};
/**
 * Keeps `words` as one more copy, never by growing an existing one: a copy is bounded like a draft, and a
 * store that drops an oversized entry would drop the words already kept. Past {@link RESTORE_COPIES} the
 * oldest goes.
 */
const keepRestore = (
  store: Pick<DaemonDraftStore, 'load' | 'save' | 'clear'>,
  scope: DaemonFerretScope,
  words: string,
): string[] => {
  const copies = loadRestore(store, scope);
  if (copies.includes(words)) return copies;
  const next = [...copies, words].slice(-RESTORE_COPIES);
  clearRestore(store, scope);
  for (const [index, copy] of next.entries()) store.save(restoreScope(scope, index), copy);
  return next;
};
const joinRestore = (copies: readonly string[]): string | null => (copies.length === 0 ? null : copies.join('\n'));
/** Puts back the copies that fit in one draft beside `text`; the rest stay offered, never dropped. */
const restoreCopies = (
  text: string,
  copies: readonly string[],
): { readonly text: string; readonly kept: readonly string[] } => {
  let box = text;
  const kept: string[] = [];
  for (const copy of copies) {
    // Added to what is there, never in place of it: what is there is somebody's too. One alone goes back however long it is.
    const alone = box.trim() === '';
    const next = alone ? copy : `${box}\n${copy}`;
    if (alone || next.length <= DRAFT_MAX_CHARS) box = next;
    else kept.push(copy);
  }
  return { text: box, kept };
};

/** Timers and the clock, injected so a test drives them. */
export interface SharedDraftTimers {
  readonly now: () => number;
  readonly after: (milliseconds: number, action: () => void) => () => void;
}

const browserTimers: SharedDraftTimers = {
  now: () => Date.now(),
  after: (milliseconds, action) => {
    const timer = setTimeout(action, milliseconds);
    return () => clearTimeout(timer);
  },
};

export interface UseSharedDraftInput {
  /** The half's client: the stream opens through its socket; a client with none keeps the draft on this device. */
  readonly client: Pick<DraftStreamClient, 'socket'>;
  readonly scope: DaemonFerretScope;
  /** The composer's text, as it renders now. */
  readonly text: string;
  /** Puts another device's words into the composer. */
  readonly setText: (text: string) => void;
  /** Another device's edit has just changed the text to `text`, by `op`: move the caret past it. */
  readonly onRemote?: (op: TextOp, text: string) => void;
  /** Off: the composer is its own, on this device only. */
  readonly enabled?: boolean;
  readonly timers?: SharedDraftTimers;
  readonly ids?: SharedDraftIdSource;
  /** Where words waiting to be restored are kept across reloads; the browser's by default. */
  readonly restoreStore?: Pick<DaemonDraftStore, 'load' | 'save' | 'clear'>;
}

export interface SharedDraft {
  /** The owner's other devices that are typing into this draft right now. */
  readonly typing: readonly SharedDraftPeer[];
  /** Words this device had that could not be merged, waiting for the person to restore or dismiss. */
  readonly conflict: string | null;
  readonly restoreConflict: () => void;
  readonly dismissConflict: () => void;
  /** The person pressed send: remembers what is being sent, against everything typed until it lands. */
  readonly markSend: () => SharedDraftSendMark;
  /**
   * What the send should carry so the daemon takes its words out once it lands. Waits — at most `waitMs`,
   * and never across a ferret switch — for this device's last edit to be answered, since a clear "at
   * revision n" must name exactly the words the person sees; answers nothing when it cannot, and the send
   * goes without it, unblocked.
   */
  readonly sendClear: (
    mark: SharedDraftSendMark,
    waitMs?: number,
  ) => DraftSent | undefined | Promise<DraftSent | undefined>;
  /**
   * The marked send went: takes EXACTLY its words out — not whatever the box holds now, which may be words
   * typed since, here or on another device — and answers the text left. `null` when the composer has moved
   * to another ferret meanwhile: that ferret's draft is not this send's to touch.
   */
  readonly sent: (mark: SharedDraftSendMark, requestId?: string) => string | null;
  /** The marked send did not go: forget the mark. */
  readonly abandonSend: (mark: SharedDraftSendMark) => void;
  /** The words go on in another box as this one leaves: the machine is told that they are gone from here. */
  readonly leaveEmpty: () => void;
  /** Whether a stream is open right now. */
  readonly live: boolean;
  /**
   * Whether the machine has ANSWERED on this stream with its draft (a snapshot, or a caught-up ready) and the box has taken it: before that the
   * box shows only this device's own copy, and the machine's older draft may still replace it. `live` is only the stream being open.
   */
  readonly contact: boolean;
  /** The files and places every device agrees on, this device's unanswered changes included. */
  readonly items: readonly DraftItem[];
  /** Adds and removes items; `remove` goes first, so an id in both replaces the item. */
  readonly changeItems: (change: { readonly add?: readonly DraftItem[]; readonly remove?: readonly string[] }) => void;
  /** Files the owner's other devices are still uploading. */
  readonly uploads: readonly SharedDraftRemoteUpload[];
  /** Tells the other devices which files this one is uploading right now. */
  readonly reportUploading: (names: readonly string[]) => void;
}

const randomId: SharedDraftIdSource = () => crypto.randomUUID();

/**
 * Where each session's copy stood when its composer went, in this tab (F8188). The shell can draw a composer again when
 * a connection drops or comes back; a new copy that started from nothing met the machine's draft as "first contact", and
 * the machine's OLDER words won: words typed in the dark were replaced, and words already SENT came back into the box. The
 * composer drawn again picks this copy up — its position and every edit not yet answered — and reconnects as any stream
 * does: caught up from that position, then the unanswered edits sent again.
 */
const leftCopies = new Map<string, SharedDraftSyncState>();
/**
 * Words that finished after their box went (`keep-words.ts`) become an edit of the copy that box left, when that copy is the text they are put behind: the
 * box drawn again takes the copy up and sends them with what it holds. `applyDisconnect` after the edit marks it orphaned, as 'ready' sends only those
 * again. True when the copy took them.
 */
export const addToLeftCopy = (
  scope: DaemonFerretScope,
  before: string,
  text: string,
  ids: SharedDraftIdSource = randomId,
): boolean => {
  const key = daemonFerretKey(scope);
  const left = leftCopies.get(key);
  if (left === undefined || left.text !== before) return false;
  leftCopies.set(key, applyDisconnect(applyLocalText(left, text, ids).state));
  return true;
};

/** The streams kept open a moment after their composer went ({@link SHARED_DRAFT_LEAVE_MS}), each as how to end it. */
const leavingStreams = new Map<string, () => void>();

export function useSharedDraft({
  client,
  scope,
  text,
  setText,
  onRemote,
  enabled = true,
  timers = browserTimers,
  ids = randomId,
  restoreStore = documentRestoreStore,
}: UseSharedDraftInput): SharedDraft {
  const scopeKey = daemonFerretKey(scope);
  /** The ferret showing NOW: a send completes long after the render that pressed it. */
  const scopeNow = useRef(scopeKey);
  scopeNow.current = scopeKey;
  const scopeObjectNow = useRef(scope);
  scopeObjectNow.current = scope;
  const restoreNow = useRef(restoreStore);
  restoreNow.current = restoreStore;
  const state = useRef<SharedDraftSyncState>(initialSharedDraftState(text));
  /** Whose draft `state` is. Behind `scopeNow` for a moment at a switch: the box is then the next ferret's, `state` is not. */
  const stateScope = useRef(scopeKey);
  const link = useRef<SharedDraftStreamLink | null>(null);
  /**
   * Frames made while a stream is opening but its handle has not been handed back yet — the daemon can
   * answer before the open settles. Sent the moment it is; dropped if the stream dies first (an edit among
   * them is then resent by the next stream, see `applyDisconnect`).
   */
  const queued = useRef<DraftClientFrame[]>([]);
  const textNow = useRef(text);
  textNow.current = text;
  const callbacks = useRef({ setText, onRemote });
  callbacks.current = { setText, onRemote };
  const [peers, setPeers] = useState<ReadonlyMap<string, SharedDraftPeer>>(new Map());
  const [conflict, setConflict] = useState<string | null>(null);
  /** The copies behind `conflict`, as offered: what Restore puts back. */
  const offered = useRef<readonly string[]>([]);
  const offer = useCallback((copies: readonly string[]): void => {
    offered.current = copies;
    setConflict(joinRestore(copies));
  }, []);
  const [live, setLive] = useState(false);
  const [contact, setContact] = useState(false);
  const [items, setItems] = useState<readonly DraftItem[]>(state.current.items);
  /** What this device last told the others, so a report about typing does not drop the uploads. */
  const presence = useRef<{ typing: boolean; uploading: readonly string[] }>({ typing: false, uploading: [] });
  /**
   * At most one report per {@link SHARED_DRAFT_PRESENCE_GAP_MS}, and the LAST word always goes: a change
   * inside the gap waits for its end and is sent as it then stands. The daemon drops reports past four a
   * second, and if the one it dropped were "uploading nothing", another device's placeholder would stay.
   */
  const toldAt = useRef(Number.NEGATIVE_INFINITY);
  const trailing = useRef<(() => void) | undefined>(undefined);
  const tell = useCallback(
    (change: Partial<{ typing: boolean; uploading: readonly string[] }>): void => {
      presence.current = { ...presence.current, ...change };
      const send = (): void => {
        trailing.current = undefined;
        toldAt.current = timers.now();
        const { typing, uploading } = presence.current;
        link.current?.send({ kind: 'presence', typing, ...(uploading.length === 0 ? {} : { uploading }) });
      };
      if (trailing.current !== undefined) return;
      const wait = toldAt.current + SHARED_DRAFT_PRESENCE_GAP_MS - timers.now();
      if (wait <= 0) send();
      else trailing.current = timers.after(wait, send);
    },
    [timers],
  );
  useEffect(() => () => trailing.current?.(), []);
  /** Bumped by the timer that lets a stale "typing" go, so the hint re-renders without it. */
  const [, setTick] = useState(0);

  /**
   * The words of a send in progress, as the edit that removes them, kept in step with every change made
   * since the press — here or on another device — so that when the send lands it removes those words and
   * nothing typed after them.
   */
  const marked = useRef<{
    readonly mark: SharedDraftSendMark;
    /** `undefined` once it could not follow the text (a snapshot replaced it): the words are then not known. */
    readonly op: TextOp | undefined;
    /** The words as they were at the press. */
    readonly text: string;
    /** Whether the send carried its own clear, which the daemon applies. */
    carried: boolean;
    /** The files and places in the draft at the press: they go with this message, ones added after do not. */
    readonly itemIds: readonly string[];
  } | null>(null);
  /** Moves the mark past one change. Total: a change it cannot follow loses the words, never throws. */
  const carry = useCallback((change: TextOp): void => {
    const current = marked.current;
    if (current === null || current.op === undefined) return;
    // Two edits of the same text always transform; anything else means the words can no longer be followed.
    const same = textOpBaseLength(change) === textOpBaseLength(current.op);
    marked.current = { ...current, op: same ? transformTextOps(change, current.op)[1] : undefined };
  }, []);
  /** Edits answered, and everything waiting for that. */
  const settled = useRef(new Set<() => void>());
  /** Sends whose clear is still being worked out, each with what waits for it: the mark is kept until then. */
  const clearing = useRef(new Map<SharedDraftSendMark, (() => void)[]>());
  /** The box the tap emptied while its clear was still being worked out: not an edit of the person's, so never published as one. */
  const emptiedByTap = useRef<string | null>(null);

  /** See `leaveEmpty`. */
  const leavesEmpty = useRef(false);
  const leaveEmpty = useCallback((): void => {
    leavesEmpty.current = true;
  }, []);

  /** The edit that takes the sent words out, while a tap has emptied the box and their clear is still being worked out. */
  const unsent = useCallback((): TextOp | undefined => {
    const op = emptiedByTap.current === null ? undefined : marked.current?.op;
    return op !== undefined && textOpBaseLength(op) === state.current.text.length ? op : undefined;
  }, []);

  /**
   * Puts the draft's text into the box. While a tap's clear is still being worked out, that is the draft WITHOUT the sent
   * words: what another device adds shows at once (a key typed over a box that hid it would take it out), the sent words never.
   */
  const show = useCallback(
    (remote?: TextOp): void => {
      if (stateScope.current !== scopeNow.current) return;
      let next = state.current.text;
      const untouched = textNow.current === emptiedByTap.current;
      const op = unsent();
      if (op !== undefined) {
        next = applyTextOp(next, op);
        if (untouched) emptiedByTap.current = next;
      } else if (untouched) return;
      if (next === textNow.current) return;
      textNow.current = next;
      if (remote !== undefined) callbacks.current.onRemote?.(remote, next);
      callbacks.current.setText(next);
    },
    [unsent],
  );
  const run = useCallback(
    (step: SharedDraftStep, local = false): void => {
      if (step.remote !== undefined) carry(step.remote);
      // The text replaced wholesale (a snapshot): no edit says how the marked words moved, so they are lost.
      else if (!local && step.state.text !== state.current.text && marked.current !== null)
        marked.current = { ...marked.current, op: undefined };
      state.current = step.state;
      for (const frame of step.send) {
        if (link.current === null) queued.current.push(frame);
        else link.current.send(frame);
      }
      if (step.conflict !== undefined) {
        // Kept apart from the draft BEFORE the draft is replaced, and added to anything already waiting —
        // a second conflict never costs the words of the first.
        offer(keepRestore(restoreNow.current, scopeObjectNow.current, step.conflict));
      }
      setItems(step.state.items);
      show(step.remote);
      // A refusal: start again from the whole draft. Closing schedules the reconnect.
      if (step.resync === true) link.current?.close();
      if (step.state.inflight === undefined && step.state.buffer === undefined)
        for (const listener of [...settled.current]) listener();
    },
    [carry, offer, show],
  );

  // The person's own changes, however they were made, become edits.
  const typingReported = useRef(0);
  const stopTyping = useRef<(() => void) | undefined>(undefined);
  /**
   * THE NEWEST TEXT, NEVER THE DRAWN ONE. A frame can land between a drawing and the effect that follows it. Read from
   * that drawing, words another edit (a send's clear, above all) had just taken out looked newly typed, and went back into
   * the draft on every device.
   */
  const publish = useCallback((): void => {
    const next = textNow.current;
    if (!enabled || stateScope.current !== scopeNow.current) return;
    // Words typed over the emptied box are an edit of WHAT IT SHOWS: compared with the sent words still in the draft, a
    // first letter they share would be taken for theirs, and leave with them.
    const out = unsent();
    // Without that edit nobody can say what is new in it. With it, the same text is not always untouched: a letter taken
    // out and typed again is two edits.
    if (out === undefined && next === emptiedByTap.current) return;
    const shown = out === undefined ? state.current.text : applyTextOp(state.current.text, out);
    if (next === shown) return;
    const typed = diffToTextOp(shown, next);
    const change = out === undefined ? typed : composeTextOps(out, typed);
    carry(change);
    run(applyLocalText(state.current, next, ids, false, change), true);
    const now = timers.now();
    if (now - typingReported.current >= SHARED_DRAFT_TYPING_REPORT_MS) {
      typingReported.current = now;
      tell({ typing: true });
    }
    stopTyping.current?.();
    stopTyping.current = timers.after(SHARED_DRAFT_TYPING_IDLE_MS, () => {
      typingReported.current = 0;
      tell({ typing: false });
    });
  }, [enabled, ids, run, tell, timers, carry, unsent]);

  // The stream: opened per ferret, reopened whenever it ends, until this composer goes.
  useEffect(() => {
    if (!enabled) return;
    const copyKey = daemonFerretKey(scope);
    leavingStreams.get(copyKey)?.();
    const left = leftCopies.get(copyKey);
    leftCopies.delete(copyKey);
    stateScope.current = copyKey;
    // Only a copy of the very words in the box: anything else changed it since, and it starts again from those words.
    const takenUp = left !== undefined && left.text === textNow.current;
    // A copy taken up already holds the kept words as an edit: they reach the machine with it, so they are not added again.
    if (takenUp) forgetLateWords(copyKey);
    state.current =
      left !== undefined && takenUp
        ? left
        : initialSharedDraftState(textNow.current, [], explainedBy(copyKey, textNow.current));
    // A send pressed in the ferret before is not this ferret's: its mark goes with it, and a send
    // waiting to name its clear stops waiting now.
    marked.current = null;
    for (const listener of [...settled.current]) listener();
    setItems([]);
    // Words still waiting from an earlier visit, a reload, or another ferret's switch come back with it.
    offer(loadRestore(restoreNow.current, scope));
    let stopped = false;
    let attempt = 0;
    let cancelRetry: (() => void) | undefined;
    /**
     * EVERY CALLBACK OF THIS RUN IS FENCED BY `stopped`. The refs above are shared by every ferret the
     * composer shows, and a stream opened for the ferret the person just LEFT can still answer — even
     * before its open settles. Unfenced, its snapshot would land in the next ferret's composer and be
     * saved as that ferret's draft: one ferret's words sent to another ferret's agent.
     */
    /** What the machine said between the render that switched ferrets and the end of this run. */
    const late: DraftServerFrame[] = [];
    let leaving: ((frame: DraftServerFrame) => void) | undefined;
    const handle = (frame: DraftServerFrame): void => {
      // The render that switches ferrets comes a moment before this run is stopped: the ferret left is not heard then either.
      if (stopped) {
        leaving?.(frame);
        return;
      }
      if (scopeNow.current !== copyKey) {
        late.push(frame);
        return;
      }
      // Defence in depth: a draft that names another ferret or another slot is never this composer's.
      if (
        frame.kind === 'snapshot' &&
        (frame.snapshot.ferret !== scope.ferretId || frame.snapshot.slot !== scope.item)
      ) {
        link.current?.close();
        return;
      }
      if (frame.kind === 'presence') {
        const seen: SharedDraftPeer = {
          peer: frame.peer,
          device: frame.device,
          typing: frame.typing,
          uploading: frame.uploading ?? [],
          seenAt: timers.now(),
        };
        setPeers(current => new Map(current).set(frame.peer, seen));
        if (frame.typing) timers.after(SHARED_DRAFT_TYPING_SHOWN_MS + 50, () => setTick(tick => tick + 1));
        return;
      }
      if (frame.kind === 'left') {
        setPeers(current => {
          const next = new Map(current);
          next.delete(frame.peer);
          return next;
        });
        return;
      }
      if (frame.kind === 'ready' || frame.kind === 'snapshot') attempt = 0;
      // Words of this box not yet made an edit go first, so the frame is merged with them, never drawn over them.
      publish();
      const step = applyServerFrame(state.current, frame, ids);
      // Set in the same batch as the text the frame carries: a box that sees the machine's draft sees the contact with it.
      if (step.state.position !== undefined && (frame.kind === 'snapshot' || frame.kind === 'ready')) setContact(true);
      run(step);
    };
    /**
     * The person sent and left before the machine had answered their last key, so the send could not carry its clear: this
     * ferret's own copy takes the sent words out, and its stream stays until the machine has them. Nothing here touches
     * the composer, which shows another ferret by now.
     */
    const leaveAfterSend = (stream: SharedDraftStreamLink, out: TextOp, itemIds: readonly string[]): void => {
      let copy = state.current;
      const end = (): void => {
        leaving = undefined;
        cancel();
        if (leavingStreams.get(copyKey) === end) leavingStreams.delete(copyKey);
        stream.close();
      };
      const take = (step: SharedDraftStep): void => {
        copy = step.state;
        leftCopies.set(copyKey, applyDisconnect(copy));
        for (const frame of step.send) stream.send(frame);
      };
      const cancel = timers.after(SHARED_DRAFT_LEAVE_MS, end);
      leavingStreams.set(copyKey, end);
      take(applyLocalText(copy, applyTextOp(copy.text, out), ids, true, out));
      take(applyLocalItems(copy, { remove: itemIds }, ids));
      leaving = frame => {
        if (frame.kind === 'presence' || frame.kind === 'left') return;
        const step = applyServerFrame(copy, frame, ids);
        take(step);
        if (step.resync === true || (copy.inflight === undefined && copy.buffer === undefined)) end();
      };
      for (const frame of late.splice(0)) leaving?.(frame);
    };
    const retry = (): void => {
      if (stopped) return;
      const wait = Math.min(1_000 * 2 ** attempt, SHARED_DRAFT_RECONNECT_MAX_MS);
      attempt += 1;
      cancelRetry = timers.after(wait, () => void connect());
    };
    const connect = async (): Promise<void> => {
      const current = state.current;
      try {
        const opened = await openSharedDraftStream(client, scope, current.resyncing ? undefined : current.position, {
          onFrame: handle,
          onClosed: (code: number) => {
            if (stopped) return;
            if (link.current === opened) link.current = null;
            queued.current = [];
            // A frame no record could carry: the next stream starts from the whole draft, in parts.
            state.current =
              code === DRAFT_STREAM_RESYNC_CLOSE ? applyResync(state.current) : applyDisconnect(state.current);
            setLive(false);
            setContact(false);
            setPeers(new Map());
            // No place for this stream now: the app says so without a dial, so asking again soon costs nothing.
            if (code === DRAFT_STREAM_NO_PLACE_CLOSE) attempt = 0;
            retry();
          },
        });
        if (stopped) {
          opened.close();
          return;
        }
        link.current = opened;
        for (const frame of queued.current.splice(0)) opened.send(frame);
        // A new stream starts with nobody knowing what this device is uploading.
        if (presence.current.uploading.length > 0) tell({});
        setLive(true);
      } catch {
        if (stopped) return;
        queued.current = [];
        state.current = applyDisconnect(state.current);
        retry();
      }
    };
    // No socket opens no stream; the draft stays this device's own, as it is whenever no stream is open. An item's own
    // draft streams like the chat's, named in the stream's query.
    if (client.socket !== undefined) void connect();
    return () => {
      stopped = true;
      cancelRetry?.();
      if (state.current.position !== undefined) leftCopies.set(copyKey, applyDisconnect(state.current));
      // Frames this ferret's composer queued are this ferret's, never the next one's.
      queued.current = [];
      const stream = link.current;
      link.current = null;
      // Only a send that has emptied the box already: one that still holds its words here keeps them until it has landed.
      const emptied = marked.current === null ? [] : (clearing.current.get(marked.current.mark) ?? []);
      const send = emptied.length > 0 ? marked.current : null;
      const goes = leavesEmpty.current ? diffToTextOp(state.current.text, '') : undefined;
      leavesEmpty.current = false;
      if (goes !== undefined) {
        marked.current = null;
        if (stream !== null) leaveAfterSend(stream, goes, []);
        // No stream to tell it on: the copy takes the words out, and says so when this box is drawn again.
        else if (state.current.position !== undefined)
          leftCopies.set(copyKey, applyDisconnect(applyLocalText(state.current, '', ids).state));
      } else if (stream !== null && send?.op !== undefined && textOpBaseLength(send.op) === state.current.text.length) {
        marked.current = null;
        leaveAfterSend(stream, send.op, send.itemIds);
      } else stream?.close();
      setLive(false);
      setContact(false);
      setPeers(new Map());
    };
    // `scope` is memoised by the composer, and `timers` and `ids` are fixed for its life, so this runs
    // once per ferret the composer shows.
  }, [client, enabled, ids, offer, publish, run, scope, tell, timers]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new text is what this answers; `publish` reads the newest itself
  useEffect(publish, [publish, text]);
  useEffect(() => () => stopTyping.current?.(), []);

  const markSend = useCallback((): SharedDraftSendMark => {
    const current = state.current;
    const itemIds = current.items.map(item => item.id);
    const texts = enabled && stateScope.current === scopeNow.current ? textsOnTheWay(current) : undefined;
    const { item } = scopeObjectNow.current;
    const mark: SharedDraftSendMark = {
      scope: scopeNow.current,
      ...(texts === undefined || current.position === undefined
        ? {}
        : {
            passed: {
              ...(item === undefined ? {} : { slot: item }),
              generation: current.position.generation,
              epoch: current.position.epoch,
              texts,
              ...(itemIds.length === 0 ? {} : { remove: itemIds }),
            },
          }),
    };
    marked.current = { mark, op: diffToTextOp(current.text, ''), text: current.text, carried: false, itemIds };
    return mark;
  }, [enabled]);

  const sendClear = useCallback(
    (
      mark: SharedDraftSendMark,
      waitMs: number = SHARED_DRAFT_SEND_CLEAR_WAIT_MS,
    ): DraftSent | undefined | Promise<DraftSent | undefined> => {
      /** The clear, if it can be named exactly now: same ferret, mark still followed, nothing unanswered. */
      const exact = (): DraftSent | undefined => {
        const ours = marked.current;
        const current = state.current;
        if (!enabled || ours?.mark !== mark || ours.op === undefined || mark.scope !== scopeNow.current)
          return undefined;
        if (current.position === undefined || current.inflight !== undefined || current.buffer !== undefined)
          return undefined;
        if (current.resyncing) return undefined;
        ours.carried = true;
        return {
          ...(scopeObjectNow.current.item === undefined ? {} : { slot: scopeObjectNow.current.item }),
          generation: current.position.generation,
          epoch: current.position.epoch,
          base: current.position.rev,
          text: ours.op,
          ...(ours.itemIds.length === 0 ? {} : { remove: ours.itemIds }),
        };
      };
      const now = exact();
      if (now !== undefined || !enabled) return now;
      // Answered at once, not on a later tick, whenever there is nothing to wait for.
      // Worth waiting for only an answer that is on its way: an edit in flight on a live stream. With no
      // stream, or nothing sent, there is nothing to wait for and the send goes now.
      const current = state.current;
      const answering =
        link.current !== null &&
        current.position !== undefined &&
        !current.resyncing &&
        // An edit waiting with none in flight is a text too long for the machine: no answer is coming for it.
        current.inflight !== undefined;
      if (!answering) return undefined;
      clearing.current.set(mark, []);
      return new Promise<DraftSent | undefined>(resolve => {
        let cancel: (() => void) | undefined;
        const done = (value: DraftSent | undefined): void => {
          settled.current.delete(listener);
          cancel?.();
          resolve(value);
          const after = clearing.current.get(mark) ?? [];
          clearing.current.delete(mark);
          for (const run of after) run();
        };
        const listener = (): void => {
          // A ferret switch, or the mark gone, ends the wait at once: it is not this ferret's to clear.
          if (marked.current?.mark !== mark || mark.scope !== scopeNow.current) done(undefined);
          else {
            const ready = exact();
            if (ready !== undefined) done(ready);
          }
        };
        settled.current.add(listener);
        cancel = timers.after(waitMs, () => done(undefined));
      });
    },
    [enabled, timers],
  );

  const abandonSend = useCallback((mark: SharedDraftSendMark): void => {
    if (marked.current?.mark === mark) marked.current = null;
  }, []);

  const sent = useCallback(
    (mark: SharedDraftSendMark, requestId?: string): string | null => {
      const current = marked.current;
      let ours = current?.mark === mark ? current : undefined;
      // The clear this send carries may still be on its way: the mark stays until it is computed, and the shared
      // draft's own edit waits for it, so the clear is named against the draft as the person left it.
      const waiting = ours === undefined ? undefined : clearing.current.get(mark);
      if (ours !== undefined && waiting === undefined) marked.current = null;
      // The composer moved on: this send's ferret is not the one showing, and neither is its draft.
      if (mark.scope !== scopeNow.current) {
        waiting?.push(() => {
          if (marked.current?.mark === mark) marked.current = null;
        });
        return null;
      }
      // Exactly the sent words, when they are still known. When they are not — the text was replaced
      // wholesale since — nothing is invented: a send that carried its clear has the daemon remove them, and
      // otherwise only a box still holding exactly what was sent is emptied.
      const leave = (): string => {
        const now = state.current.text;
        const known = ours?.op !== undefined && textOpBaseLength(ours.op) === now.length ? ours.op : undefined;
        const exactlySent = ours !== undefined && !ours.carried && now === ours.text;
        return known !== undefined ? applyTextOp(now, known) : exactlySent ? '' : now;
      };
      const apply = (): void => {
        const left = leave();
        // The files and places that went with it leave too — not ones added since, and none for a lost mark.
        const gone = ours?.itemIds ?? [];
        if (gone.length > 0) run(applyLocalItems(state.current, { remove: gone }, ids));
        if (left === state.current.text) return;
        stopTyping.current?.();
        // Under the send's own id when it goes at once, so the daemon takes it for the same edit the send carried.
        run(applyLocalText(state.current, left, requestId === undefined ? ids : () => requestId, true), true);
        tell({ typing: false });
      };
      const left = leave();
      if (!enabled) return left;
      if (waiting === undefined) apply();
      else {
        // The box shows `left` from now, but the draft's own edit is the clear's, later: the box's change is not its own edit.
        emptiedByTap.current = left;
        textNow.current = left;
        waiting.push(() => {
          // Words entered since the tap and not yet an edit go first: the clear is drawn over the box.
          publish();
          // Another send that still waits owns the emptied box now.
          if (clearing.current.size === 0) emptiedByTap.current = null;
          // A send that failed meanwhile gave its words back (`abandonSend`): nothing is taken out of the draft.
          if (marked.current?.mark === mark) {
            // As it stands NOW: what another device added during the wait has moved the sent words.
            ours = marked.current;
            marked.current = null;
            apply();
          }
          show();
        });
      }
      return left;
    },
    [enabled, ids, publish, run, show, tell],
  );

  const changeItems = useCallback(
    (change: { readonly add?: readonly DraftItem[]; readonly remove?: readonly string[] }): void => {
      if (!enabled) return;
      publish();
      run(applyLocalItems(state.current, change, ids));
    },
    [enabled, ids, publish, run],
  );
  const reportUploading = useCallback(
    (names: readonly string[]): void => {
      const before = presence.current.uploading;
      if (!enabled) return;
      if (before.length === names.length && before.every((name, index) => name === names[index])) return;
      tell({ uploading: [...names] });
    },
    [enabled, tell],
  );

  const restoreConflict = useCallback((): void => {
    if (offered.current.length === 0) return;
    const store = restoreNow.current;
    const scope = scopeObjectNow.current;
    // Only what fits in one draft goes back: the daemon refuses more, and the rest would be lost on reload.
    const { text: restored, kept } = restoreCopies(textNow.current, offered.current);
    clearRestore(store, scope);
    for (const [index, copy] of kept.entries()) store.save(restoreScope(scope, index), copy);
    offer(kept);
    if (restored !== textNow.current) callbacks.current.setText(restored);
  }, [offer]);
  const dismissConflict = useCallback((): void => {
    clearRestore(restoreNow.current, scopeObjectNow.current);
    offer([]);
  }, [offer]);

  // Read fresh each render: the tick above re-renders once a report has gone stale.
  const now = timers.now();
  const typing = [...peers.values()].filter(peer => peer.typing && now - peer.seenAt < SHARED_DRAFT_TYPING_SHOWN_MS);

  const uploads = [...peers.values()].flatMap(peer => peer.uploading.map(name => ({ device: peer.device, name })));

  return {
    typing,
    conflict,
    restoreConflict,
    dismissConflict,
    markSend,
    sendClear,
    sent,
    abandonSend,
    leaveEmpty,
    live,
    contact,
    items,
    changeItems,
    uploads,
    reportUploading,
  };
}

/** "also typing on Sam's iPhone", "… on Sam's iPhone and Desktop": the hint's words, or nothing. */
export const sharedDraftTypingHint = (typing: readonly SharedDraftPeer[]): string | null => {
  const devices = [...new Set(typing.map(peer => peer.device))];
  if (devices.length === 0) return null;
  if (devices.length === 1) return `also typing on ${devices[0]}`;
  return `also typing on ${devices.slice(0, -1).join(', ')} and ${devices.at(-1)}`;
};
