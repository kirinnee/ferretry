/**
 * The wire between the daemon's main thread and the search index's worker: one message per call, one per answer, and the
 * worker's end of it. The file is opened at the first call, so a file that cannot be used is that call's answer.
 */
import type { FindStore } from '../../lib/find/port.ts';
import { FindIndexDamaged } from './index-store.ts';

export interface FindCall {
  readonly id: number;
  readonly op: keyof FindStore;
  readonly args: readonly unknown[];
}

export type FindReply =
  | { readonly id: number; readonly ok: true; readonly value: unknown }
  /** `damaged`: the file itself cannot be used, so the main thread removes it and starts again. */
  | { readonly id: number; readonly ok: false; readonly damaged: boolean; readonly message: string };

const isDamage = (error: unknown): boolean => {
  if (error instanceof FindIndexDamaged) return true;
  const code = (error as { readonly code?: unknown } | null)?.code;
  return typeof code === 'string' && (code.startsWith('SQLITE_CORRUPT') || code === 'SQLITE_NOTADB');
};

/** The worker's answering function: opens once, then runs each call against the open index. */
export function findAnswerer(open: () => FindStore): (call: FindCall) => FindReply {
  let store: FindStore | undefined;
  return call => {
    try {
      store ??= open();
      const operation = store[call.op] as (...args: readonly unknown[]) => unknown;
      return { id: call.id, ok: true, value: operation(...call.args) };
    } catch (error) {
      return {
        id: call.id,
        ok: false,
        damaged: isDamage(error),
        message: error instanceof Error ? error.message : String(error),
      };
    }
  };
}

/** A worker thread's own end of its message channel. */
export interface FindWorkerSelf {
  onmessage: ((event: { readonly data: unknown }) => void) | null;
  postMessage(message: unknown): void;
}

/**
 * Starts answering. A thread `fyd --check` started as a load probe opens nothing: it answers the probe and no more, so
 * the check proves the program is in this build without touching any state.
 */
export function serveFindIndex(self: FindWorkerSelf, probe: boolean, open: () => FindStore): void {
  if (probe) {
    self.onmessage = event => {
      if ((event.data as { probe?: unknown } | null)?.probe === true) self.postMessage({ probe: true });
    };
    return;
  }
  const answer = findAnswerer(open);
  self.onmessage = event => self.postMessage(answer(event.data as FindCall));
}
