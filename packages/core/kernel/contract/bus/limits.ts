import type { ProcessKind } from './identity.ts';

/**
 * What every bus is held to. The host sends the limits in its `welcome` (`./hello.ts`), so both ends judge by the
 * same numbers; these are the defaults and the ceilings (the host may only send numbers at or under them, EXCEPT the beat pair, which a kind may loosen within {@link BUS_HEARTBEAT_RANGE}). Every
 * number is a guess (G) until CORE-30's spike measures it.
 *
 * NEVER BLOCKS: nothing on the bus waits without a bound. Over a cap, the answer is an error value AT ONCE (`busy`,
 * `too-large`), never a queue that grows; a stream slows its producer with credits, never the host's main thread.
 */
export const BUS_LIMITS = {
  /** The most bytes one encoded frame may be. A peer that sends a larger one is closed (`too-large`). */
  maxFrameBytes: 1024 * 1024,
  /** Requests one side has sent and not had answered. The next one answers `busy` at once. */
  maxInFlight: 64,
  /**
   * Of those, the most ONE caller (one plugin, or the process) may hold, so no caller can take the whole bus: its next
   * request answers `busy` while every other caller still gets through.
   */
  maxInFlightPerCaller: 16,
  /** A request's deadline when the caller names none, and the longest one it may name. */
  defaultDeadlineMs: 2_000,
  maxDeadlineMs: 30_000,
  /**
   * How many answers of `effect: 'none'` methods a receiver keeps for a repeat (a ledgered method's answer lives in its
   * store's ledger instead, `./api.ts`), and for how long. Past either, a repeat of a read simply runs again.
   */
  answerMemory: 1024,
  answerMemoryMs: 60_000,
  /** Items a stream may send before the consumer grants more credit (`credit` frame); the opener names ≤ this. */
  maxStreamWindow: 256,
  /** Streams one bus may hold open at once. */
  maxStreams: 512,
  /** Of those, the most one caller may hold. */
  maxStreamsPerCaller: 128,
  /** The bytes one `reset` page may carry (a resume too old gets one page, never a replay of history). */
  maxResetPageBytes: 256 * 1024,
  /**
   * A process beats this often; this many missed beats in a row and the host ends it and counts a crash. These two are
   * the DEFAULT pair: the beat is per kind ({@link BusKindHeartbeat}), and a kind that needs a looser one (a plugin
   * host) gets it in its `welcome` limits, within {@link BUS_HEARTBEAT_RANGE}.
   */
  heartbeatMs: 1_000,
  missedBeats: 5,
  /** How long a `drain` may take before the host ends the process anyway (not counted as a crash). */
  drainMs: 5_000,
  /** How long the host waits for a hello after launch. */
  helloMs: 5_000,
} as const;

/** The limits one bus runs with, as the host sent them (each at or under {@link BUS_LIMITS}). */
export type BusLimits = { readonly [K in keyof typeof BUS_LIMITS]: number };

/**
 * The crash budget: this many crashes (an exit the host did not ask for, or missed beats) inside the window and the
 * host PARKS the process — it rests some minutes before the host tries it again — and every request to it answers
 * `parked`. A drain, an idle stop or an owner stop never counts.
 */
export const CRASH_BUDGET = { crashes: 3, windowMs: 10 * 60 * 1000 } as const;

/** Where a process stands against its budget, sent in `welcome` and in the host's process status. */
export interface CrashBudgetState {
  readonly crashes: number;
  readonly of: number;
  readonly windowMs: number;
}

/** The pair of numbers that make up a beat. */
export interface KindHeartbeat {
  readonly heartbeatMs: number;
  readonly missedBeats: number;
}

/** The bounds any kind's beat stays inside: not so fast it loads the host, not so slow a dead process goes unseen. */
export const BUS_HEARTBEAT_RANGE = {
  heartbeatMs: { min: 250, max: 10_000 },
  missedBeats: { min: 2, max: 10 },
} as const;

/**
 * Heartbeat interval and misses are PER KIND: the host's kind registry provides this port, and the host copies the
 * answer for a process's kind into the `heartbeatMs` and `missedBeats` of that process's `welcome` limits, so both ends
 * judge by the same numbers. A kind that registers none gets the defaults in {@link BUS_LIMITS}; a plugin host may get
 * a looser beat. A kind changes nothing else about the limits.
 */
export interface BusKindHeartbeat {
  heartbeatFor(kind: ProcessKind): KindHeartbeat;
}
