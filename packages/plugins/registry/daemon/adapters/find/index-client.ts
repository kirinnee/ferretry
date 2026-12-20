/**
 * The main thread's end of the search index: it posts a call and waits for the answer, never opening the file or running
 * a statement itself. The worker starts at the first call. One that dies is started again by the next call; one that says
 * the file is damaged is stopped, the file is removed, and `rebuild` is told to fill a new one.
 */
import type { Cancel, Clock, WorkerHandle, WorkersPort } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import { RegistryFindIndexState } from '../../../contract/storage.ts';
import { type FindIndex, FindIndexUnavailable, type FindStore } from '../../lib/find/port.ts';
import type { FindCall, FindReply } from './wire.ts';

/** The worker program, a module of this package: a compiled binary embeds it and resolves it by its file stem. */
export const FIND_INDEX_WORKER_URL = new URL('./find-index.worker.ts', import.meta.url);

/** A call unanswered this long has failed, and so has its worker: the calls behind it would wait on the same thread. */
const DEADLINE_MS = 10_000;

export interface FindIndexClientPorts {
  readonly workers: Pick<WorkersPort, 'start'>;
  readonly clock: Pick<Clock, 'after'>;
  /** Removes the index file (and its side files): the damaged copy. */
  readonly remove: () => Promise<void>;
  /** A new, empty index is in place: read the lists into it again. */
  readonly rebuild: () => void;
  readonly deadlineMs?: number;
}

export interface FindIndexClient extends FindIndex {
  close(): Promise<void>;
}

interface Waiting {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly cancel: Cancel;
}

interface Running {
  readonly handle: WorkerHandle;
  readonly waiting: Map<number, Waiting>;
}

export function findIndexClient(ports: FindIndexClientPorts): FindIndexClient {
  let running: Running | undefined;
  /** A damaged file being removed: calls wait for it rather than open what is going away. */
  let removing: Promise<void> | undefined;
  let next = 0;
  let closed = false;
  const stopping = new Set<Promise<void>>();
  const stopped = new WeakMap<Running, Promise<void>>();

  /** Ends one worker: every call it holds fails. The next call starts another. */
  const stop = (which: Running, why: string): Promise<void> => {
    const ended = stopped.get(which);
    if (ended !== undefined) return ended;
    if (running === which) running = undefined;
    for (const wait of which.waiting.values()) {
      wait.cancel();
      wait.reject(new FindIndexUnavailable(why));
    }
    which.waiting.clear();
    const ending = Promise.resolve().then(async () => await which.handle.terminate());
    stopped.set(which, ending);
    stopping.add(ending);
    void ending.finally(() => stopping.delete(ending));
    return ending;
  };

  const replace = async (which: Running): Promise<void> => {
    await stop(which, 'the search index was damaged and is being built again');
    await ports.remove();
  };

  const receive = (which: Running, reply: FindReply): void => {
    const wait = which.waiting.get(reply.id);
    if (wait === undefined) return;
    if (!reply.ok && reply.damaged) {
      removing ??= replace(which).then(
        () => {
          removing = undefined;
          ports.rebuild();
        },
        () => {
          removing = undefined;
        },
      );
      return;
    }
    which.waiting.delete(reply.id);
    wait.cancel();
    if (reply.ok) wait.resolve(reply.value);
    else wait.reject(new FindIndexUnavailable(`the search index refused the call: ${reply.message}`));
  };

  const start = (): Running => {
    const handle = ports.workers.start(FIND_INDEX_WORKER_URL, {
      name: 'find-index',
      state: [RegistryFindIndexState],
    });
    const started: Running = { handle, waiting: new Map() };
    handle.onMessage(message => receive(started, message as FindReply));
    handle.onExit(exit => {
      void stop(started, `the search index stopped (${exit.reason ?? `exit ${exit.code}`})`);
    });
    return started;
  };

  const call = async (op: keyof FindStore, args: readonly unknown[]): Promise<unknown> => {
    await removing;
    if (closed) throw new FindIndexUnavailable('the search index is closed');
    running ??= start();
    const current = running;
    const id = next++;
    return await new Promise((resolve, reject) => {
      const cancel = ports.clock.after(milliseconds(ports.deadlineMs ?? DEADLINE_MS), () => {
        void stop(current, 'the search index did not answer in time');
      });
      current.waiting.set(id, { resolve, reject, cancel });
      current.handle.post({ id, op, args } satisfies FindCall);
    });
  };

  const operation = <Op extends keyof FindStore>(op: Op): FindIndex[Op] =>
    (async (...args: readonly unknown[]) => await call(op, args)) as FindIndex[Op];

  return {
    search: operation('search'),
    row: operation('row'),
    begin: operation('begin'),
    add: operation('add'),
    commit: operation('commit'),
    fail: operation('fail'),
    retain: operation('retain'),
    setInstalled: operation('setInstalled'),
    built: operation('built'),
    sweep: operation('sweep'),
    close: async () => {
      closed = true;
      if (running !== undefined) await stop(running, 'the search index is closed');
      await removing;
      await Promise.all(stopping);
    },
  };
}
