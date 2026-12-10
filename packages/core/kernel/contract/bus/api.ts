import type { Brand, JsonValue } from '@ferretry/std';
import type { PluginId } from '../ids.ts';
import type { Cancel } from '../ports/clock.ts';
import type { BusResult } from './errors.ts';
import type { HostPrincipal, ProcessIdentity } from './identity.ts';
import type { StreamFrom, StreamListener } from './streams.ts';

/** What a request, an answer, an event or a stream item carries: JSON, or bytes (a pipe's or a PTY's output). */
export type BusPayload = JsonValue | Uint8Array;

/**
 * A request's id, chosen by the CALLER and kept by it until the answer arrives, across a reconnect and a restart of
 * the other side. That is what makes a request happen exactly once: a repeat of the same id FROM THE SAME CALLER gets
 * the FIRST answer (`replayed: true`), and the same id with another body answers `conflict`. Ids are per caller: two
 * plugins never collide. Never reuse one for a new request.
 */
export type BusRequestId = Brand<string, 'BusRequestId'>;

/**
 * What a method does to state, declared once per method:
 * - `none`: it changes nothing. A repeat inside the answer memory gets the first answer; after it, it simply runs again.
 * - `ledgered`: it changes state, and its handler records the request id IN THE SAME TRANSACTION as the change (the
 *   CORE-6d model: the id goes into the worker-db `requests` row). A repeat after a crash, a reconnect or a new epoch
 *   finds that row and answers the first result; nothing runs twice. The handler cannot answer without the store's
 *   {@link LedgerReceipt}, so the type refuses a ledgered method that forgot its ledger.
 * There is no third kind: an effect held only in memory is not exactly once, so it cannot be declared.
 */
export type BusEffect = 'none' | 'ledgered';

/**
 * A FENCE: the launch an act was meant for. An act that changes a running thing (input, control, stop, kill) names the
 * `generation` of its `target` the caller last saw — for a ferret, Ferrets' per-ferret launch generation, bumped on
 * every launch and move. The host compares it with the target's current generation BEFORE the request crosses, and
 * refuses a stale one with `stale-fence`; a relaunched or moved ferret never gets keys meant for the one before.
 * It is not a stream's epoch and not a process's epoch: it fences the TARGET, whatever process serves it.
 */
export interface BusFence {
  /** What the act is aimed at, in the owner's own words (a ferret id, a terminal key). The kernel reads it as opaque. */
  readonly target: string;
  readonly generation: number;
}

/** How the host learns a target's current generation: a port its owner provides (Ferrets for a ferret). */
export interface BusFenceReader {
  /** The target's generation now, or `undefined` when it no longer exists (also refused `stale-fence`). */
  current(target: string): number | undefined;
}

export interface BusMethodSpec {
  readonly request: BusPayload;
  readonly response: BusPayload;
  readonly effect: BusEffect;
  /** `true`: the method acts on a running thing, so every call names a {@link BusFence}; there is no call without one. */
  readonly fenced?: true;
}

/**
 * What one side offers the other: methods it answers, events it emits, and streams it serves (`item` is one stream
 * item, `page` is one `reset` page). Each bus has two: the process's and the host's.
 */
export interface BusApi {
  readonly methods: { readonly [method: string]: BusMethodSpec };
  readonly events: { readonly [topic: string]: BusPayload };
  readonly streams: { readonly [topic: string]: { readonly item: BusPayload; readonly page: BusPayload } };
}

declare const unsendable: unique symbol;
/**
 * A value that must NEVER cross a process boundary: a secret's value, a device's private key, a live pairing code, a
 * session key. The owner of such a value marks its type with this brand (Vault, Gate); the bus refuses any API whose
 * request, answer, event or stream item could hold one ({@link SendableApi}). A process gets what a secret DOES, never
 * what it IS: masks arrive as Vault's keyed matcher, and a secret is used only by the host through Vault's `use`.
 */
export type Unsendable<T> = T & { readonly [unsendable]: true };

type Depth = [never, 0, 1, 2, 3, 4, 5, 6, 7, 8];
/** `true` when an `Unsendable` can be found anywhere in `T` (looked for 9 levels deep; a JSON value is cut off there). */
type HoldsUnsendable<T, D extends number = 9> = [D] extends [never]
  ? false
  : T extends { readonly [unsendable]: true }
    ? true
    : T extends Uint8Array
      ? false
      : T extends readonly (infer E)[]
        ? HoldsUnsendable<E, Depth[D]>
        : T extends object
          ? true extends { [K in keyof T]-?: HoldsUnsendable<T[K], Depth[D]> }[keyof T]
            ? true
            : false
          : false;

/**
 * The bound every API is held to: an API that could carry an {@link Unsendable} anywhere is `never`, so a peer, a
 * handler set or an emitter for it does not type. This is the contract rule "no frame carries a secret or a key".
 */
export type SendableApi<A> = true extends HoldsUnsendable<A> ? never : BusApi;

declare const ledgerReceipt: unique symbol;
/**
 * Proof that a request id was written with its change, in one transaction. ONLY the store makes one (CORE-6d hands
 * the request id into the worker-db mutation and returns this); nothing else can, so a ledgered handler's answer
 * always comes from its ledger.
 */
export type LedgerReceipt = { readonly [ledgerReceipt]: true };

/** A ledgered method's answer: the value the ledger stored, and the store's receipt for it. */
export interface LedgeredAnswer<T extends BusPayload> {
  readonly value: T;
  readonly receipt: LedgerReceipt;
}

/** What a handler is told about one request. */
export interface BusRequestContext {
  readonly id: BusRequestId;
  /** Who asked: the plugin the host asked for, or the process's owner. Ids, answers and caps are kept per caller. */
  readonly caller: PluginId;
  /** `host` when the daemon asked; otherwise the process that asked. */
  readonly from: 'host' | ProcessIdentity;
  /** Who the host is acting for: present on every request FROM the host (it stamps it), absent on a process's own. */
  readonly principal?: HostPrincipal;
  /** The fence the host already checked, on a fenced method. */
  readonly fence?: BusFence;
  /** Aborted on `cancel`, on the deadline and when the bus closes. A cancel is a hint: a write already made stands. */
  readonly signal: AbortSignal;
  /** When the deadline falls, on the caller's clock read through the bus (epoch milliseconds). */
  readonly deadlineAt: number;
}

/** One method's handler. It answers a value (never throws across the wire: a throw answers `failed`). */
export type BusHandler<S extends BusMethodSpec> = S['effect'] extends 'ledgered'
  ? (body: S['request'], context: BusRequestContext) => Promise<BusResult<LedgeredAnswer<S['response']>>>
  : (body: S['request'], context: BusRequestContext) => Promise<BusResult<S['response']>>;

/** A handler for every method of an API: none missing, none extra. */
export type BusHandlers<A extends SendableApi<A>> = {
  readonly [K in keyof A['methods']]: BusHandler<A['methods'][K]>;
};

export interface BusCallOptions {
  /** This call's own deadline: at most `maxDeadlineMs`; absent, `defaultDeadlineMs`. */
  readonly deadlineMs?: number;
}

/** A fenced method's options: the fence is required. */
export interface BusFencedCallOptions extends BusCallOptions {
  readonly fence: BusFence;
}

/** The options a call to `S` takes: a fenced method cannot be called without its fence. */
export type BusCallRest<S extends BusMethodSpec> = S['fenced'] extends true
  ? [options: BusFencedCallOptions]
  : [options?: BusCallOptions];

/**
 * How one side reaches the other. Every call resolves to a {@link BusResult} and NEVER rejects. The request id is the
 * first argument and is required: there is no call without one. The caller is fixed when the peer is made (the host
 * hands each plugin its own peer), so a plugin cannot speak for another.
 */
export interface BusPeer<Remote extends SendableApi<Remote>> {
  call<K extends keyof Remote['methods'] & string>(
    id: BusRequestId,
    method: K,
    body: Remote['methods'][K]['request'],
    ...rest: BusCallRest<Remote['methods'][K]>
  ): Promise<BusResult<Remote['methods'][K]['response']>>;
  /** Asks the other side to stop working on `id`; the one answer is then the result or `cancelled`, and a repeat gets that. */
  cancel(id: BusRequestId): void;
  onEvent<K extends keyof Remote['events'] & string>(topic: K, listener: (body: Remote['events'][K]) => void): Cancel;
  /** Opens (or resumes, with `from`) one stream; the engine mints its id. The returned cancel sends `stream-close`. */
  open<K extends keyof Remote['streams'] & string>(
    topic: K,
    from: StreamFrom,
    listener: StreamListener<Remote['streams'][K]['item'], Remote['streams'][K]['page']>,
  ): Cancel;
}

/** How a side announces events to the other: only the topics its own API declares. */
export interface BusEmitter<Own extends SendableApi<Own>> {
  emit<K extends keyof Own['events'] & string>(topic: K, body: Own['events'][K]): void;
}
