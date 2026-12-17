/**
 * JSON-RPC bookkeeping for one app-server connection, as a pure state machine (the shape of
 * `CodexModelListExchange`, `../app-server.ts`): it decides, the adapter that owns the pipe does the writing.
 *
 * What it keeps:
 * - Every request we send has an id, a method and a deadline. A reply is matched to its request by id.
 * - A reply that matches nothing in flight — it came after its request timed out, after a reconnect failed it, or
 *   twice — is `late` and is dropped: it can never resolve a different request.
 * - An id is never used twice on one connection. Generated ids only go up; an id a caller picks must be above every id
 *   already used, and not in flight.
 * - Time is an argument (`now`, epoch ms), never read here.
 *
 * Messages are written WITHOUT the `jsonrpc` member, the way the app-server speaks.
 */
import type { CodexRpcId } from './events.ts';

export interface CodexRequestMessage {
  readonly id: number;
  readonly method: string;
  readonly params?: unknown;
}

export type RpcOutcome =
  | { readonly type: 'reply'; readonly id: number; readonly method: string; readonly result: unknown }
  | {
      readonly type: 'failure';
      readonly id: number;
      readonly method: string;
      readonly code?: number;
      readonly message: string;
    }
  /** The id is not in flight: its request timed out, was failed by a reconnect, was already answered, or never existed. */
  | { readonly type: 'late'; readonly id: CodexRpcId };

export interface RpcOverdue {
  readonly id: number;
  readonly method: string;
}

export type RpcIdRefused = 'in-flight' | 'used';

/** How long a request may wait for its reply unless the caller says otherwise. */
export const RPC_DEFAULT_TIMEOUT_MS = 30_000;

interface InFlight {
  readonly method: string;
  readonly deadline: number;
}

export class CodexRpc {
  #next = 1;
  #highWater = 0;
  readonly #inFlight = new Map<number, InFlight>();

  /** Requests waiting for their reply. */
  get pending(): number {
    return this.#inFlight.size;
  }

  /** Ask with the next id. */
  request(
    method: string,
    params: unknown,
    now: number,
    timeoutMs: number = RPC_DEFAULT_TIMEOUT_MS,
  ): CodexRequestMessage {
    const id = Math.max(this.#next, this.#highWater + 1);
    return this.#open(id, method, params, now, timeoutMs);
  }

  /**
   * Ask with an id the caller chose (the handshake uses a fixed one). Refused when the id is in flight (`in-flight`) or
   * not above every id this connection has used (`used`): a late reply to the old request would answer the new one.
   */
  requestWithId(
    id: number,
    method: string,
    params: unknown,
    now: number,
    timeoutMs: number = RPC_DEFAULT_TIMEOUT_MS,
  ):
    | { readonly ok: true; readonly message: CodexRequestMessage }
    | { readonly ok: false; readonly reason: RpcIdRefused } {
    if (this.#inFlight.has(id)) return { ok: false, reason: 'in-flight' };
    if (id <= this.#highWater) return { ok: false, reason: 'used' };
    return { ok: true, message: this.#open(id, method, params, now, timeoutMs) };
  }

  #open(id: number, method: string, params: unknown, now: number, timeoutMs: number): CodexRequestMessage {
    this.#highWater = id;
    this.#next = id + 1;
    this.#inFlight.set(id, { method, deadline: now + timeoutMs });
    return params === undefined ? { id, method } : { id, method, params };
  }

  /** Match a reply or a refusal (as `parseServerMessage` produced it) to the request it answers. */
  receive(
    reply:
      | { readonly type: 'reply'; readonly rpcId: CodexRpcId; readonly result: unknown }
      | { readonly type: 'rpc-error'; readonly rpcId: CodexRpcId; readonly code?: number; readonly message: string },
  ): RpcOutcome {
    const id = reply.rpcId;
    const asked = typeof id === 'number' ? this.#inFlight.get(id) : undefined;
    if (asked === undefined || typeof id !== 'number') return { type: 'late', id: reply.rpcId };
    this.#inFlight.delete(id);
    return reply.type === 'reply'
      ? { type: 'reply', id, method: asked.method, result: reply.result }
      : {
          type: 'failure',
          id,
          method: asked.method,
          message: reply.message,
          ...(reply.code === undefined ? {} : { code: reply.code }),
        };
  }

  /**
   * Take every request whose deadline has passed out of flight and say which they were, so the caller fails THOSE
   * requests and no others. Their replies, if they ever come, are `late`.
   */
  expire(now: number): RpcOverdue[] {
    const overdue: RpcOverdue[] = [];
    for (const [id, asked] of this.#inFlight) {
      if (now >= asked.deadline) overdue.push({ id, method: asked.method });
    }
    for (const { id } of overdue) this.#inFlight.delete(id);
    return overdue;
  }

  /** The connection is gone: every request in flight fails, oldest first. Their replies, if any, are `late`. */
  failAll(): RpcOverdue[] {
    const all = [...this.#inFlight].map(([id, asked]) => ({ id, method: asked.method }));
    this.#inFlight.clear();
    return all;
  }
}

// ── messages that are not requests ──────────────────────────────────────────────────────────────────────────────────

/** A notification: no id, no answer (`initialized`). */
export const notification = (method: string, params?: unknown): { method: string; params?: unknown } =>
  params === undefined ? { method } : { method, params };

/** The answer to a server request, by the id it came with. */
export const answer = (id: CodexRpcId, result: unknown): { id: CodexRpcId; result: unknown } => ({ id, result });

/** A refusal of a server request (for one this client does not read, `-32601` "method not found"). */
export const refuse = (
  id: CodexRpcId,
  code: number,
  message: string,
): { id: CodexRpcId; error: { code: number; message: string } } => ({
  id,
  error: { code, message },
});

/** JSON-RPC's "method not found". */
export const RPC_METHOD_NOT_FOUND = -32601;
