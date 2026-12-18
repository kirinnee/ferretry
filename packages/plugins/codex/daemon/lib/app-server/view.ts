/**
 * What the app-server has told us about its threads, folded into one immutable value. PURE: `reduce(view, event)`
 * returns a new view; nothing here reads a clock, a socket or a file, so the Tail host (and a test) can replay any
 * event sequence and get the same answer.
 *
 * One view holds EVERY thread the connection has shown (the TUI opens side threads beside the ferret's own), keyed
 * by thread id, plus the account-level rate limits. Per thread it keeps:
 * - the turn state (`status`, `flags`, `activeTurnId`, the last finished turn) and the words the send rules need
 *   ({@link isIdle}, {@link phaseOf});
 * - the reply drafts that are open right now (one per `agentMessage` item), and the last one that ended;
 * - the approvals held until the server resolves them;
 * - the gaps a reconnect left (deltas that were never heard) and a count of deltas that could not be used; how often its message queue changed;
 * - the newest token usage and turn error.
 *
 * What a reconnect does (plan B.6): deltas written while nobody listened are gone, so every open draft is ENDED (its
 * text so far is kept as the last ended draft, reason `gap`) and no draft starts for an item whose start was not
 * seen — its whole text arrives in `item/completed`. The thread's status becomes `unknown` until a snapshot
 * (`thread/resume`'s reply) re-states it, so nothing is sent on a stale idea of "idle". Held approvals are dropped:
 * the server re-sends every pending one on resume, with the same ids.
 */
import type {
  CodexActiveFlag,
  CodexApprovalKind,
  CodexEvent,
  CodexRateLimits,
  CodexRpcId,
  CodexThreadStatus,
  CodexTokenCounts,
  CodexTurnStatus,
} from './events.ts';

/** `unknown`: nothing heard yet, or a reconnect made what we heard stale. */
type CodexViewStatus = CodexThreadStatus | 'unknown';

/** The words the Translator maps to its own turn states. */
export type CodexTurnPhase = 'idle' | 'working' | 'waiting_approval' | 'waiting_input' | 'interrupted' | 'failed';

/** One reply being written. Its `id` is stable per item and per thread, so a resume never reuses one. */
export interface CodexDraft {
  readonly id: string;
  readonly itemId: string;
  readonly turnId: string;
  readonly text: string;
  /** True once the text hit {@link MAX_DRAFT_CHARS}: later deltas were not appended. */
  readonly truncated: boolean;
}

type CodexDraftEnd = 'completed' | 'turn-ended' | 'gap';

/** The newest draft that ended. For `completed` the text is the item's whole text; for `gap` it is what was heard. */
interface CodexEndedDraft {
  readonly id: string;
  readonly itemId: string;
  readonly turnId: string;
  readonly text: string;
  readonly reason: CodexDraftEnd;
}

interface CodexHeldApproval {
  readonly rpcId: CodexRpcId;
  readonly approval: CodexApprovalKind;
  readonly turnId: string;
  readonly itemId: string;
  readonly summary: string;
  readonly decisions?: readonly string[];
}

/** A reconnect: events may be missing from here. `itemIds` are the drafts it cut. */
interface CodexGap {
  readonly reason: 'reconnect';
  readonly turnId?: string;
  readonly itemIds: readonly string[];
}

interface CodexUsage {
  readonly turnId: string;
  readonly total: CodexTokenCounts;
  readonly last: CodexTokenCounts;
  readonly contextWindow: number | null;
}

interface CodexLastTurn {
  readonly turnId: string;
  readonly status: Exclude<CodexTurnStatus, 'inProgress'>;
  readonly error?: string;
}

interface CodexThreadError {
  readonly turnId: string;
  readonly message: string;
  readonly willRetry: boolean;
}

export interface CodexThreadView {
  readonly threadId: string;
  readonly status: CodexViewStatus;
  readonly flags: readonly CodexActiveFlag[];
  /** The turn the server is running now, when one is. Set by `turn/started` or a snapshot, cleared by `turn/completed`. */
  readonly activeTurnId?: string;
  readonly lastTurn?: CodexLastTurn;
  readonly drafts: readonly CodexDraft[];
  readonly lastEnded?: CodexEndedDraft;
  readonly approvals: readonly CodexHeldApproval[];
  readonly gaps: readonly CodexGap[];
  /** Deltas heard for an item whose start was not seen on this connection (after a gap): not drafted, only counted. */
  readonly missedDeltas: number;
  /** How many times the server said this thread's next-turn queue changed (its contents are `thread/queue/list`'s). */
  readonly queueChanges: number;
  readonly usage?: CodexUsage;
  readonly lastError?: CodexThreadError;
}

export interface CodexView {
  readonly threads: ReadonlyMap<string, CodexThreadView>;
  /** Account-level, merged from sparse updates. */
  readonly rateLimits: CodexRateLimits;
}

/** A draft longer than this stops growing (the record in the transcript still has every word). */
export const MAX_DRAFT_CHARS = 262_144;

/** The newest gaps kept per thread. */
export const MAX_GAPS = 32;

export const emptyView: CodexView = { threads: new Map(), rateLimits: {} };

const freshThread = (threadId: string): CodexThreadView => ({
  threadId,
  status: 'unknown',
  flags: [],
  drafts: [],
  approvals: [],
  gaps: [],
  missedDeltas: 0,
  queueChanges: 0,
});

/** The view of one thread, when the connection has shown it. */
export const threadView = (view: CodexView, threadId: string): CodexThreadView | undefined =>
  view.threads.get(threadId);

/**
 * True only when the server SAID the thread is idle and no turn is running: the one state in which a message may start
 * a turn. `unknown` (never heard, or stale after a reconnect), `notLoaded` and `systemError` are not idle.
 */
export const isIdle = (thread: CodexThreadView): boolean =>
  thread.status === 'idle' && thread.activeTurnId === undefined;

/** Not idle, and not merely unknown: something is running or waiting. A send must queue, never start a turn. */
export const isBusy = (thread: CodexThreadView): boolean =>
  thread.activeTurnId !== undefined || thread.status === 'active';

/** The reply being written now: the newest open draft. */
export const openDraft = (thread: CodexThreadView): CodexDraft | undefined => thread.drafts.at(-1);

/** What the turn is doing, in the Translator's words. */
export function phaseOf(thread: CodexThreadView): CodexTurnPhase {
  if (thread.status === 'active') {
    if (thread.flags.includes('waitingOnApproval')) return 'waiting_approval';
    if (thread.flags.includes('waitingOnUserInput')) return 'waiting_input';
    return 'working';
  }
  if (thread.activeTurnId !== undefined) return 'working';
  if (thread.status === 'systemError' || thread.lastTurn?.status === 'failed') return 'failed';
  return thread.lastTurn?.status === 'interrupted' ? 'interrupted' : 'idle';
}

const draftId = (threadId: string, itemId: string): string => `${threadId}:${itemId}`;

const ended = (draft: CodexDraft, reason: CodexDraftEnd, text = draft.text): CodexEndedDraft => ({
  id: draft.id,
  itemId: draft.itemId,
  turnId: draft.turnId,
  text,
  reason,
});

/** Merge a sparse rate-limit update: what the server did not say keeps its last value. */
const mergeLimits = (known: CodexRateLimits, update: CodexRateLimits): CodexRateLimits => ({ ...known, ...update });

function reduceThread(thread: CodexThreadView, event: Exclude<CodexEvent, { type: 'rate-limits' }>): CodexThreadView {
  switch (event.type) {
    case 'thread-started':
      return thread;
    case 'thread-snapshot':
      return {
        ...thread,
        status: event.status,
        flags: event.flags,
        activeTurnId: event.activeTurnId,
      };
    case 'thread-status':
      return { ...thread, status: event.status, flags: event.flags };
    case 'turn-started':
      return { ...thread, activeTurnId: event.turnId };
    case 'turn-completed': {
      const finished = thread.drafts.filter(draft => draft.turnId === event.turnId);
      const last = finished.at(-1);
      return {
        ...thread,
        ...(thread.activeTurnId === event.turnId ? { activeTurnId: undefined } : {}),
        ...(event.status === 'inProgress'
          ? {}
          : {
              lastTurn: {
                turnId: event.turnId,
                status: event.status,
                ...(event.error === undefined ? {} : { error: event.error }),
              },
            }),
        drafts: thread.drafts.filter(draft => draft.turnId !== event.turnId),
        approvals: thread.approvals.filter(approval => approval.turnId !== event.turnId),
        ...(last === undefined ? {} : { lastEnded: ended(last, 'turn-ended') }),
      };
    }
    case 'item-started': {
      if (event.itemType !== 'agentMessage') return thread;
      const id = draftId(thread.threadId, event.itemId);
      if (thread.drafts.some(draft => draft.id === id)) return thread;
      const draft: CodexDraft = {
        id,
        itemId: event.itemId,
        turnId: event.turnId,
        text: event.text ?? '',
        truncated: false,
      };
      return { ...thread, drafts: [...thread.drafts, draft] };
    }
    case 'agent-delta': {
      const open = thread.drafts.find(draft => draft.itemId === event.itemId);
      if (open === undefined) return { ...thread, missedDeltas: thread.missedDeltas + 1 };
      const room = MAX_DRAFT_CHARS - open.text.length;
      const grown: CodexDraft =
        event.delta.length <= room
          ? { ...open, text: open.text + event.delta }
          : { ...open, text: open.text + event.delta.slice(0, Math.max(0, room)), truncated: true };
      return { ...thread, drafts: thread.drafts.map(draft => (draft === open ? grown : draft)) };
    }
    case 'item-completed': {
      if (event.itemType !== 'agentMessage') return thread;
      const open = thread.drafts.find(draft => draft.itemId === event.itemId);
      const text = event.text ?? open?.text ?? '';
      const whole: CodexEndedDraft = {
        id: draftId(thread.threadId, event.itemId),
        itemId: event.itemId,
        turnId: event.turnId,
        text,
        reason: 'completed',
      };
      return { ...thread, drafts: thread.drafts.filter(draft => draft !== open), lastEnded: whole };
    }
    case 'token-usage':
      return {
        ...thread,
        usage: { turnId: event.turnId, total: event.total, last: event.last, contextWindow: event.contextWindow },
      };
    case 'approval-requested': {
      const held: CodexHeldApproval = {
        rpcId: event.rpcId,
        approval: event.approval,
        turnId: event.turnId,
        itemId: event.itemId,
        summary: event.summary,
        ...(event.decisions === undefined ? {} : { decisions: event.decisions }),
      };
      return { ...thread, approvals: [...thread.approvals.filter(approval => approval.rpcId !== event.rpcId), held] };
    }
    case 'request-resolved':
      return { ...thread, approvals: thread.approvals.filter(approval => approval.rpcId !== event.rpcId) };
    case 'queue-changed':
      return { ...thread, queueChanges: thread.queueChanges + 1 };
    case 'turn-error':
      return { ...thread, lastError: { turnId: event.turnId, message: event.message, willRetry: event.willRetry } };
    case 'reconnected': {
      const cut = thread.drafts;
      const last = cut.at(-1);
      const gap: CodexGap = {
        reason: 'reconnect',
        ...(thread.activeTurnId === undefined ? {} : { turnId: thread.activeTurnId }),
        itemIds: cut.map(draft => draft.itemId),
      };
      return {
        ...thread,
        status: 'unknown',
        flags: [],
        activeTurnId: undefined,
        drafts: [],
        approvals: [],
        gaps: [...thread.gaps, gap].slice(-MAX_GAPS),
        ...(last === undefined ? {} : { lastEnded: ended(last, 'gap') }),
      };
    }
  }
}

/** Fold one event into the view. Total over {@link CodexEvent}; the input is never changed. */
export function reduce(view: CodexView, event: CodexEvent): CodexView {
  if (event.type === 'rate-limits') return { ...view, rateLimits: mergeLimits(view.rateLimits, event.rateLimits) };
  const known = view.threads.get(event.threadId) ?? freshThread(event.threadId);
  const threads = new Map(view.threads);
  threads.set(event.threadId, reduceThread(known, event));
  return { ...view, threads };
}

/** Fold a run of events in order. */
export const reduceAll = (view: CodexView, events: readonly CodexEvent[]): CodexView => events.reduce(reduce, view);
