import type { CauseRecord } from '../../../contract/causes.ts';
import type {
  FerretLiveRead,
  FerretResultRead,
  FerretSummary,
  StartOptions,
  WaitedAnswer,
} from '../../../contract/index.ts';
import type { SpendRead } from './spend.ts';

/**
 * Presentation port for the ferret verbs. `success`/`report`/`warn` are stdout, `error` is stderr — which is why every
 * advisory note a `--json` caller must not see goes through `error`. The CLI half's `VerbIo` satisfies it over the
 * shell's terminal, and keeps the exit code the verb answers.
 */
export interface ISessionIo {
  success(message: string): void;
  /** stdout exactly as given, for a rendering that carries its own colour. */
  report(message: string): void;
  warn(message: string): void;
  error(message: string): void;
  setExitCode(code: number): void;
}

/**
 * The one cell-level colour a report carries: amber, for the cell a reader must notice. The shell's terminal carries
 * no colour, so the CLI half wires the identity; the table measures widths on the plain text either way.
 */
export interface ICellColour {
  amber(cell: string): string;
}

/**
 * `POST /v1/ferrets`'s body: who to start, on what, where, with which prompt (Ferrets' start, §2.2), and today's start
 * fields flat beside them (the contract's `StartOptions`: the model, the supervision timers, the label, …).
 */
export interface StartBody extends Omit<StartOptions, 'card'> {
  /** The existing task the new ferret takes over (`--task`); the daemon files it under the stored option `card`. */
  readonly task?: string;
  readonly name?: string;
  readonly parent?: string;
  readonly topLevel?: true;
  readonly pack?: string;
  readonly role?: 'lead' | 'helper';
  readonly harness?: string;
  readonly runtime?: string;
  readonly login?: string;
  readonly folder: string;
  readonly prompt?: string;
  /** `--detach`: the daemon answers once the ferret is recorded, not launched. */
  readonly detach?: boolean;
}

/** What `fy rename` changes: a new first name, a new task title, or both. */
export interface RenameChange {
  readonly name?: string;
  readonly title?: string;
}

/** A lifecycle signal (`fy signal`): what the ferret says of its own work. */
export type SignalKind = 'done' | 'help' | 'waiting' | 'working';
export const SIGNAL_KINDS: readonly SignalKind[] = ['done', 'help', 'waiting', 'working'];

export interface SignalOptions {
  readonly until?: string;
  readonly condition?: string;
  readonly peer?: string;
  readonly for?: string;
  readonly why?: string;
}

/** What `POST /v1/ferrets/:ferretId/signal` answers about a declared wait. */
export interface SignalAnswer {
  readonly waiting?: {
    readonly until?: string;
    readonly condition?: string;
    readonly peer?: string;
    readonly peerName?: string;
  };
  readonly working?: { readonly until: string; readonly why?: string };
}

/**
 * The daemon operations the ferret verbs need, and nothing else: each is one Ferrets route (`/v1/ferrets/…`). The
 * controllers stay independent of the shell's client and testable with a hand-written double.
 */
/** What a start answers: the ferret, and a sentence when it went on without something it asked for (fast mode). */
export interface AutoPreviewAnswer {
  readonly ready: boolean;
  readonly sentence: string;
  /** Nobody could say: the start goes on and decides for itself. */
  readonly unknown?: true;
}

export interface StartAnswer {
  readonly id: string;
  readonly notice?: string;
}

/** The part of a ferret's stored prompt `fy status` reads: whether its turn waits on input, and since when. */
export interface FerretPromptRead {
  readonly turnState?: string | undefined;
  readonly turnStateAt?: string | undefined;
}

/** Tags to add and to remove, as they were typed. */
export interface TagChange {
  readonly add?: readonly string[];
  readonly remove?: readonly string[];
}

/** What `fy tag` asks of the daemon. */
export interface ITagApi {
  list(): Promise<readonly FerretSummary[]>;
  get(reference: string): Promise<FerretSummary>;
  /** Puts tags on one ferret and takes them off, answering it as it is then. */
  tag(reference: string, change: TagChange): Promise<FerretSummary>;
}

export interface ISessionApi {
  list(): Promise<readonly FerretSummary[]>;
  /** One ferret, by id or name; the daemon resolves the name. */
  get(reference: string): Promise<FerretSummary>;
  /** What the finished ferret reported with `signal done` (masked, bounded); rejects when the daemon cannot say. */
  result?(reference: string, signal?: AbortSignal): Promise<FerretResultRead>;
  /** Renews a wait's lease and reads "over without done". */
  waited(reference: string, forSeconds: number, signal?: AbortSignal): Promise<WaitedAnswer>;
  /** The ferret's stored last screen (the gated, re-masked read), or `undefined` when none can be read. */
  lastScreen?(reference: string): Promise<string | undefined>;
  /** The latest causes of the ferret's starts, stops and revives, oldest first, or `undefined` when they cannot be read. */
  causes?(reference: string): Promise<readonly CauseRecord[] | undefined>;
  /** The ferret's turn count and context fill as its state document stands now, or `undefined` when it cannot be read. */
  live?(reference: string): Promise<FerretLiveRead | undefined>;
  /** The ferret's stored prompt (the same read the chat's card is filled from), or `undefined` when it cannot be read. */
  prompt?(reference: string): Promise<FerretPromptRead | undefined>;
  /** What the ferret and everything below it spent lately (Usage's estimate), or `undefined` when it cannot be read. */
  spend?(reference: string): Promise<SpendRead | undefined>;
  suggestNames(count: number): Promise<string[]>;
  /** `requestId` is the caller's idempotency key (`--request-id`); omitted, the start mints its own. */
  start(body: StartBody, requestId?: string): Promise<StartAnswer>;
  /** Asks the owner for the very call that was refused under `code`; answers the sentence the ferret is told. */
  askOwner?(code: string, why: string): Promise<string>;
  /** What `fy new --auto` would use, said before it starts anything (reads only). Absent on a double or an older daemon. */
  autoPreview?(body: {
    readonly model?: string;
    readonly harness?: string;
    readonly effort?: string;
  }): Promise<AutoPreviewAnswer>;
  /** Stops one ferret; `reason` is recorded in its history. */
  stop(
    reference: string,
    reason?: string,
    how?: 'now' | 'polite',
  ): Promise<{ readonly id: string; readonly state?: string }>;
  /** Revives one ferret; `message` is recorded with the revival. */
  resume(reference: string, message?: string): Promise<StartAnswer>;
  /** A new first name, a new task title, or both. */
  rename(reference: string, change: RenameChange): Promise<FerretSummary>;
  signal(reference: string, kind: SignalKind, message?: string, options?: SignalOptions): Promise<SignalAnswer>;
}

/** Wall-clock port — ages are rendered against it when the shell supplies one. */
export interface IClock {
  nowMs(): number;
}

/**
 * Ambient facts the shell supplies once. `callerSessionId` is the ferret this `fy` runs inside; `cwd` the folder a
 * start defaults to. Either may be unknown to a CLI half, and every verb that needs one says how to name it instead.
 */
export interface SessionEnvironment {
  readonly callerSessionId?: string;
  readonly cwd?: string;
}
