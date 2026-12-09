import type { AgentIo } from '../../contract/index.ts';

/**
 * JSON-RPC 2.0 over lines, the agent's end of the ACP pipe: read one request/notification/response per line, answer, notify, and
 * ask the runner something (`session/request_permission`) and wait for its answer. Nothing here knows ACP's methods.
 */

export type { AgentIo } from '../../contract/index.ts';

/** A failure the runner is told about as a JSON-RPC error: the message is one sentence, safe to show. */
export class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

export const INVALID_PARAMS = -32602;
export const METHOD_NOT_FOUND = -32601;
export const INTERNAL = -32603;
/** ACP's "resource not found". */
export const NOT_FOUND = -32002;
export const BUSY = -32000;

type Id = string | number;
interface Incoming {
  id?: Id;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code?: number; message?: string };
}

export interface RpcAnswer {
  readonly result?: unknown;
  readonly error?: { readonly code: number; readonly message: string };
}

export interface RpcHandlers {
  request(method: string, params: unknown): Promise<unknown>;
  notification(method: string, params: unknown): void;
  /** The runner closed our input: called once, BEFORE waiting on the requests still running, so nothing keeps working for nobody. */
  inputClosed?(): void;
}

export class RpcPeer {
  readonly #waiting = new Map<Id, (answer: RpcAnswer) => void>();
  #next = 1;

  constructor(private readonly io: AgentIo) {}

  notify(method: string, params: unknown): void {
    this.#send({ method, params });
  }

  /** Asks the runner and waits. Resolves `cancelled` at once when `signal` aborts: the runner answers a held ask itself on cancel. */
  request(method: string, params: unknown, signal?: AbortSignal): Promise<RpcAnswer | 'cancelled'> {
    if (signal?.aborted === true) return Promise.resolve('cancelled');
    const id = `a${this.#next++}`;
    return new Promise(resolve => {
      const done = (answer: RpcAnswer | 'cancelled'): void => {
        this.#waiting.delete(id);
        signal?.removeEventListener('abort', onAbort);
        resolve(answer);
      };
      const onAbort = (): void => done('cancelled');
      signal?.addEventListener('abort', onAbort, { once: true });
      this.#waiting.set(id, done);
      this.#send({ id, method, params });
    });
  }

  /** Reads until the runner closes our stdin. Requests run concurrently (a prompt must not hold up a cancel). */
  async run(handlers: RpcHandlers): Promise<void> {
    const running = new Set<Promise<void>>();
    const line = (text: string): void => {
      if (text.trim() === '') return;
      let message: Incoming;
      try {
        message = JSON.parse(text) as Incoming;
      } catch {
        this.#send({ id: null, error: { code: -32700, message: 'parse error' } });
        return;
      }
      if (typeof message !== 'object' || message === null) return;
      const { id, method } = message;
      if (method === undefined) {
        if (id !== undefined) {
          const answer: RpcAnswer =
            message.error === undefined
              ? { result: message.result }
              : { error: { code: message.error.code ?? INTERNAL, message: message.error.message ?? '' } };
          this.#waiting.get(id)?.(answer);
        }
        return;
      }
      if (id === undefined) {
        try {
          handlers.notification(method, message.params);
        } catch {
          this.io.log(`a ${method} notification could not be handled`);
        }
        return;
      }
      const task = handlers
        .request(method, message.params)
        .then(
          result => this.#send({ id, result: result ?? {} }),
          (error: unknown) => {
            if (error instanceof RpcError) this.#send({ id, error: { code: error.code, message: error.message } });
            else {
              // The text of an unexpected failure is never sent: it may hold a path or a value.
              this.io.log(`a ${method} request failed unexpectedly`);
              this.#send({ id, error: { code: INTERNAL, message: 'the agent failed unexpectedly' } });
            }
          },
        )
        .finally(() => running.delete(task));
      running.add(task);
    };
    for await (const text of this.io.lines) line(text);
    try {
      handlers.inputClosed?.();
    } catch {
      this.io.log('closing the sessions failed');
    }
    // Input is closed: nothing can answer an ask any more.
    for (const resolve of [...this.#waiting.values()]) resolve({ error: { code: INTERNAL, message: 'closed' } });
    await Promise.allSettled([...running]);
  }

  #send(message: Record<string, unknown>): void {
    void this.io.write(JSON.stringify({ jsonrpc: '2.0', ...message }));
  }
}
