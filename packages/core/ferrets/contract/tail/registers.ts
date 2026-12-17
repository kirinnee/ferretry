import type { Instant } from '@ferretry/std';

/**
 * Registers (FT-0): the small, mutable live objects of a ferret's conversation. Only a register's newest value
 * matters, and a register is versioned apart from the record log. TYPES ONLY here.
 */

/** One prompt-to-result cycle's state. */
export type TurnState = 'idle' | 'working' | 'waiting_approval' | 'compacting' | 'stopped' | 'exited';

/** What a person can answer an approval with. */
export type ApprovalOption = 'accept' | 'accept-session' | 'decline' | 'cancel';

export type ApprovalKind = 'command' | 'file-change' | 'permission' | 'user-input';

/** One question the harness is waiting on. */
export interface ApprovalAsk {
  /** The harness's own id (Codex: the JSON-RPC request id). */
  readonly id: string;
  readonly kind: ApprovalKind;
  /** Masked. */
  readonly summary: string;
  readonly options: readonly ApprovalOption[];
}

export interface TurnValue {
  readonly state: TurnState;
  readonly turnId?: string;
  readonly since: Instant;
}

/** The text being written now, before its record exists. Always the whole text; the tail sends only the suffix. */
export interface PartialValue {
  readonly recordId: string;
  readonly text: string;
}

export interface UsageValue {
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly at: Instant;
}

/** One change a translator asks of one register. */
export type RegisterOp =
  | { readonly register: 'turn'; readonly value: TurnValue }
  | { readonly register: 'partial'; readonly value: PartialValue | null }
  | { readonly register: 'approvals'; readonly upsert?: ApprovalAsk; readonly remove?: string }
  | { readonly register: 'usage'; readonly value: UsageValue };

export type RegisterName = RegisterOp['register'];

/**
 * A register's version: `boot` names the Tail host's start (a new boot makes every older version stale) and `n`
 * counts that register's changes inside it. Two versions of one boot order by `n`.
 */
export interface RegisterVersion {
  readonly boot: string;
  readonly n: number;
}

/** A register's current value with the version that produced it. */
export interface Versioned<T> {
  readonly version: RegisterVersion;
  readonly value: T;
}

/** Every register's newest value; a register nobody has written yet is absent. */
export interface RegisterSnapshot {
  readonly turn?: Versioned<TurnValue>;
  readonly partial?: Versioned<PartialValue | null>;
  readonly approvals?: Versioned<readonly ApprovalAsk[]>;
  readonly usage?: Versioned<UsageValue>;
}
