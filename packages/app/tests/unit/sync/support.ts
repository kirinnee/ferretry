import type { SocketListeners, TransportSocket } from '../../../src/client/transport.ts';
import type { SyncTransport, TimerPort, WakePort } from '../../../src/sync/resume.ts';

/** A clock a test turns by hand: one-shot timers that run when `advance` passes them. */
export class ManualTimers implements TimerPort {
  now = 0;
  readonly #timers = new Map<number, { at: number; run: () => void }>();
  #next = 0;

  after(ms: number, run: () => void): () => void {
    this.#next += 1;
    const id = this.#next;
    this.#timers.set(id, { at: this.now + ms, run });
    return () => this.#timers.delete(id);
  }

  get pending(): number {
    return this.#timers.size;
  }

  /** Move time forward, running every timer that comes due, in order (a timer may arm another). */
  advance(ms: number): void {
    const until = this.now + ms;
    for (;;) {
      const due = [...this.#timers.entries()]
        .filter(([, timer]) => timer.at <= until)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (due === undefined) break;
      this.#timers.delete(due[0]);
      this.now = due[1].at;
      due[1].run();
    }
    this.now = until;
  }
}

export class ManualWake implements WakePort {
  readonly listeners = new Set<() => void>();
  onWake(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  fire(): void {
    for (const listener of [...this.listeners]) listener();
  }
}

export interface FakeLink {
  readonly sent: string[];
  readonly closed: { code?: number; reason?: string }[];
  listeners: SocketListeners;
  open(): void;
  frame(value: unknown): void;
  drop(reason?: string, code?: number): void;
}

/** A transport whose streams a test drives: every `socket` call is one link in `links`. */
export class FakeTransport implements SyncTransport {
  readonly links: FakeLink[] = [];
  readonly paths: string[] = [];

  socket(path: string, listeners: SocketListeners): TransportSocket {
    this.paths.push(path);
    const sent: string[] = [];
    const closed: { code?: number; reason?: string }[] = [];
    this.links.push({
      sent,
      closed,
      listeners,
      open: () => listeners.onOpen?.(),
      frame: value => listeners.onFrame(typeof value === 'string' ? value : JSON.stringify(value)),
      drop: (reason = 'dropped', code) => listeners.onClose(reason, code),
    });
    return {
      send: frame => sent.push(typeof frame === 'string' ? frame : new TextDecoder().decode(frame)),
      close: (code, reason) =>
        closed.push({ ...(code === undefined ? {} : { code }), ...(reason === undefined ? {} : { reason }) }),
    };
  }

  get last(): FakeLink {
    const link = this.links.at(-1);
    if (link === undefined) throw new Error('no link was dialled');
    return link;
  }
}

/** The part of IndexedDB the sync cache uses: one object store, `getAll`, `getAllKeys`, `put`, `delete`, transactions. */
export function fakeIndexedDb(): {
  factory: IDBFactory;
  rows: Map<string, unknown>;
  failNextCommit: () => void;
  opens: () => number;
} {
  const rows = new Map<string, unknown>();
  let failing = false;
  let opens = 0;
  const request = <T>(result: T): IDBRequest<T> => {
    const req = { result } as unknown as IDBRequest<T>;
    queueMicrotask(() => (req as unknown as { onsuccess?: () => void }).onsuccess?.());
    return req;
  };
  const store = (mutations: (() => void)[]) =>
    ({
      getAll: () => request([...rows.values()]),
      getAllKeys: () => request([...rows.keys()]),
      put: (value: { key: string }) => mutations.push(() => rows.set(value.key, value)),
      delete: (key: string) => mutations.push(() => rows.delete(key)),
    }) as unknown as IDBObjectStore;
  const database = {
    createObjectStore: () => undefined,
    transaction: () => {
      const mutations: (() => void)[] = [];
      const transaction: Record<string, unknown> = { objectStore: () => store(mutations) };
      // A real transaction commits when its requests are done: later than every microtask a test chains onto it.
      setTimeout(() => {
        if (failing) {
          failing = false;
          transaction.error = new Error('quota');
          (transaction as { onerror?: () => void }).onerror?.();
          return;
        }
        for (const mutate of mutations) mutate();
        (transaction as { oncomplete?: () => void }).oncomplete?.();
      }, 0);
      return transaction as unknown as IDBTransaction;
    },
  } as unknown as IDBDatabase;
  const factory = {
    open: () => {
      opens += 1;
      const opening = { result: database } as unknown as IDBOpenDBRequest;
      queueMicrotask(() => {
        (opening as unknown as { onupgradeneeded?: () => void }).onupgradeneeded?.();
        (opening as unknown as { onsuccess?: () => void }).onsuccess?.();
      });
      return opening;
    },
  } as unknown as IDBFactory;
  return { factory, rows, failNextCommit: () => (failing = true), opens: () => opens };
}
