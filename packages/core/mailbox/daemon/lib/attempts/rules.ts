import type { AttemptPhase, AttemptRecord, ChannelKind } from '@ferretry/core-ferrets/contract';
import { type Instant, type Result, err, ok } from '@ferretry/std';
import type { ProcessFence } from './process-proof.ts';

/**
 * The attempt ledger's rules (S-1, S-2, S-3, S-4, S-5), pure: no clock, no I/O. A Send is a list of Attempts, one per
 * channel tried, and every move is a function from one entry to the next, so the service that writes them to disk is
 * the only place anything happens.
 */

/** One attempt as the ledger keeps it: the contract's row plus the sentence that explains a doubtful end. */
export interface StoredAttempt extends AttemptRecord {
  /** Chosen while prepared: the actual inline text or turn pointer, independent of a native channel's full prose. */
  readonly typedText?: string;
  readonly typedWords?: string;
  /** Committed before the physical executor runs; an unanswered start is never permission to run again. */
  readonly execution?: { readonly started: true };
  readonly reason?: string;
  /** The one transcript record consumed by this attempt, retained after its words are dropped. */
  readonly recordId?: string;
  readonly handedOrder?: number;
  readonly ackedOrder?: number;
  readonly processId?: string;
  readonly processIdentity?: string;
  readonly handedAt?: Instant;
  readonly idleFences?: readonly ProcessFence[];
  readonly sourceDrained?: true;
  /** A post-hand source loss forbids negative ordering/drain inference for this attempt forever. */
  readonly sourceGap?: true;
  readonly sourceClosedAfter?: number;
  readonly orderedTyped?: boolean;
}

/** One send and every try of it. A word claim keeps its actual outbound text for the positive own-words probe. */
export interface SendEntry {
  readonly sendId: string;
  /** A committed fate still owed to the public ledger and its idempotent effects; compaction must retain it. */
  readonly projectionPending?: true;
  readonly text?: string;
  /** The original masked match survives a refused channel; raw outbound text is never used to replace it. */
  readonly matchWords?: string;
  /** The channels this send may use, in order (S-8). Attempt n uses `order[n - 1]`. */
  readonly order: readonly ChannelKind[];
  readonly attempts: readonly StoredAttempt[];
  /** Fingerprint of unresolved keyless typed words; expiry drops the text, never this ambiguity fence. */
  readonly words?: string;
  /** Records fenced off when an unresolved cohort is closed by later evidence. */
  readonly discardedRecords?: readonly string[];
}

/** What a caller is told about a send. `awaiting-proof` is acked and never sent again (S-5). */
export type SendState = 'held' | 'in-flight' | 'awaiting-proof' | 'proven' | 'unconfirmed' | 'refused';

const NEXT: Readonly<Record<AttemptPhase, readonly AttemptPhase[]>> = {
  prepared: ['handed'],
  handed: ['acked', 'refused', 'unknown'],
  acked: ['proven', 'unconfirmed'],
  unknown: ['acked', 'refused', 'unconfirmed'],
  refused: [],
  proven: [],
  unconfirmed: ['proven'],
};

/** Whether the state diagram has an arrow from `from` to `to`. */
export const canMove = (from: AttemptPhase, to: AttemptPhase): boolean => NEXT[from].includes(to);

/** An attempt that has no result yet (S-1 allows one of these per send). */
export const isOpen = (phase: AttemptPhase): boolean =>
  phase === 'prepared' || phase === 'handed' || phase === 'unknown';

/** An attempt the harness may hold: the send is never put on another channel (S-5). */
export const isClaimed = (phase: AttemptPhase): boolean =>
  phase === 'acked' || phase === 'proven' || phase === 'unconfirmed';

export const lastAttempt = (entry: SendEntry): StoredAttempt | undefined => entry.attempts.at(-1);

export const attemptText = (entry: SendEntry, attempt = lastAttempt(entry)): string =>
  (attempt?.channel === 'typed' ? attempt.typedText : undefined) ?? entry.text ?? '';

/** The channel the next attempt would use: only when every attempt so far was refused (S-1, S-4, S-5). */
export function nextChannel(entry: SendEntry): ChannelKind | undefined {
  return entry.attempts.every(attempt => attempt.phase === 'refused') ? entry.order[entry.attempts.length] : undefined;
}

/** Where the send stands, from its attempts alone. */
export function stateOf(entry: SendEntry): SendState {
  const phases = entry.attempts.map(attempt => attempt.phase);
  if (phases.includes('proven')) return 'proven';
  if (phases.includes('unconfirmed')) return 'unconfirmed';
  if (phases.includes('acked')) return 'awaiting-proof';
  const last = lastAttempt(entry);
  if (last !== undefined && last.phase === 'prepared') return 'held';
  return last?.phase === 'refused' && nextChannel(entry) === undefined ? 'refused' : 'in-flight';
}

/** Nothing more will happen to this send: no text is needed any longer. */
export const isFinished = (entry: SendEntry): boolean => {
  const state = stateOf(entry);
  return state === 'proven' || state === 'unconfirmed' || state === 'refused';
};

/** A new send, before its first attempt. */
export const newEntry = (sendId: string, text: string, order: readonly ChannelKind[]): SendEntry => ({
  sendId,
  text,
  order,
  attempts: [],
});

/** Starts the next attempt as `prepared` (S-2 says the caller writes it to disk before anything is handed over). */
export function startAttempt(entry: SendEntry, at: Instant): Result<SendEntry, string> {
  const channel = nextChannel(entry);
  if (channel === undefined) return err('no attempt may start: one is open or taken, or no channel is left');
  return ok({
    ...entry,
    attempts: [...entry.attempts, { n: entry.attempts.length + 1, channel, phase: 'prepared', at }],
  });
}

export interface Move {
  readonly key?: string;
  readonly reason?: string;
  readonly recordId?: string;
  readonly handedOrder?: number;
  readonly ackedOrder?: number;
  readonly processId?: string;
  readonly processIdentity?: string;
  readonly handedAt?: Instant;
  readonly orderedTyped?: boolean;
  readonly words?: string | null;
}

/** Moves attempt `n` along one arrow of the diagram. Only the newest attempt may move (S-1). */
export function moveAttempt(
  entry: SendEntry,
  n: number,
  to: AttemptPhase,
  at: Instant,
  move: Move = {},
): Result<SendEntry, string> {
  const last = lastAttempt(entry);
  if (last === undefined || last.n !== n) return err(`attempt ${n} is not the newest attempt`);
  if (!canMove(last.phase, to)) return err(`an attempt cannot go from ${last.phase} to ${to}`);
  const moved: StoredAttempt = {
    ...last,
    phase: to,
    at,
    ...(move.key === undefined ? {} : { key: move.key }),
    ...(move.reason === undefined ? {} : { reason: move.reason }),
    ...(move.recordId === undefined ? {} : { recordId: move.recordId }),
    ...(move.handedOrder === undefined ? {} : { handedOrder: move.handedOrder }),
    ...(move.ackedOrder === undefined ? {} : { ackedOrder: move.ackedOrder }),
    ...(move.processId === undefined ? {} : { processId: move.processId }),
    ...(move.processIdentity === undefined ? {} : { processIdentity: move.processIdentity }),
    ...(move.handedAt === undefined ? {} : { handedAt: move.handedAt }),
    ...(move.orderedTyped === undefined ? {} : { orderedTyped: move.orderedTyped }),
  };
  const next = { ...entry, attempts: [...entry.attempts.slice(0, -1), moved] };
  if (move.words !== undefined) {
    if (move.words === null) delete next.words;
    else next.words = move.words;
  }
  if (to === 'proven' || to === 'refused' || moved.key !== undefined) delete next.words;
  return ok(isFinished(next) ? withoutText(next) : next);
}

const withoutText = (entry: SendEntry): SendEntry => {
  if (entry.words !== undefined) return entry;
  const { text: _text, matchWords: _matchWords, ...rest } = entry;
  return { ...rest, attempts: rest.attempts.map(({ typedText: _typedText, ...attempt }) => attempt) };
};
