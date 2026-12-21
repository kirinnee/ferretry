import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WorkerExit, WorkerHandle, WorkersPort, WorkerStartOptions } from '@ferretry/kernel/contract';
import { WORKER_STATE_KEY } from '@ferretry/kernel/worker';
import type { Duration } from '@ferretry/std';
import { RegistryFindIndexState } from '../../../contract/storage.ts';
import { FIND_INDEX_WORKER_URL, findIndexClient } from '../../../daemon/adapters/find/index-client.ts';
import { FindIndexDamaged } from '../../../daemon/adapters/find/index-store.ts';
import { findAnswerer, type FindCall, serveFindIndex } from '../../../daemon/adapters/find/wire.ts';
import { FindIndexUnavailable, type FindStore } from '../../../daemon/lib/find/port.ts';

const SEARCH = { q: '', installedOnly: false, includeYours: true, limit: 1 } as const;
const settled = () => new Promise(resolve => setTimeout(resolve, 0));

/** Worker threads that run in this one: each start answers with the next store. */
function fakeWorkers(open: () => FindStore) {
  const started: {
    readonly options: WorkerStartOptions | undefined;
    exit: (exit: WorkerExit) => void;
    terminated: boolean;
    silent: boolean;
    termination?: Promise<void>;
  }[] = [];
  const workers: Pick<WorkersPort, 'start'> = {
    start: (_url, options): WorkerHandle => {
      let listener: (message: unknown) => void = () => undefined;
      const answer = findAnswerer(open);
      const record = {
        options,
        exit: (_exit: WorkerExit) => undefined,
        terminated: false,
        silent: false,
        termination: undefined as Promise<void> | undefined,
      };
      started.push(record);
      return {
        post: message => {
          if (!record.silent) queueMicrotask(() => listener(answer(message as FindCall)));
        },
        onMessage: heard => {
          listener = heard;
          return () => undefined;
        },
        onExit: heard => {
          record.exit = (exit: WorkerExit) => {
            heard(exit);
            return undefined;
          };
          return () => undefined;
        },
        terminate: async () => {
          await record.termination;
          record.terminated = true;
        },
      };
    },
  };
  return { workers, started };
}

/** A clock whose timers fire only when a test says so. */
function handClock() {
  const timers = new Set<() => void>();
  return {
    after: (_ms: Duration, run: () => void) => {
      timers.add(run);
      return () => {
        timers.delete(run);
      };
    },
    fire: () => {
      for (const run of [...timers]) run();
    },
    pending: () => timers.size,
  };
}

const storeOf = (over: Partial<FindStore> = {}): FindStore =>
  ({
    search: () => ({ stale: true }),
    row: () => undefined,
    begin: () => 1,
    add: () => undefined,
    commit: () => undefined,
    fail: () => undefined,
    retain: () => undefined,
    setInstalled: () => undefined,
    built: () => undefined,
    sweep: () => false,
    ...over,
  }) as FindStore;

const clientFor = (open: () => FindStore) => {
  const fake = fakeWorkers(open);
  const clock = handClock();
  const seen = { removed: 0, rebuilt: 0 };
  const client = findIndexClient({
    workers: fake.workers,
    clock,
    remove: async () => {
      seen.removed += 1;
    },
    rebuild: () => {
      seen.rebuilt += 1;
    },
  });
  return { client, clock, seen, started: fake.started };
};

describe('the main thread’s end', () => {
  test('starts one worker at the first call, with the index file granted, and answers every operation', async () => {
    const calls: string[] = [];
    const note = (op: string) => () => void calls.push(op);
    const { client, clock, started } = clientFor(() =>
      storeOf({
        add: note('add'),
        commit: note('commit'),
        fail: note('fail'),
        retain: note('retain'),
        setInstalled: note('setInstalled'),
        built: note('built'),
      }),
    );
    expect(started).toHaveLength(0);
    expect(await client.search(SEARCH)).toEqual({ stale: true });
    expect(await client.row('fit_x')).toBeUndefined();
    expect(await client.begin({ id: 'a', name: 'A', type: 'public' })).toBe(1);
    await client.add('a', 1, []);
    await client.commit('a', 1, 'now');
    await client.fail('a', 'no');
    await client.retain([]);
    await client.setInstalled([]);
    await client.built();
    expect(await client.sweep()).toBe(false);
    expect(calls).toEqual(['add', 'commit', 'fail', 'retain', 'setInstalled', 'built']);
    expect(started).toHaveLength(1);
    expect(started[0]?.options?.state).toEqual([RegistryFindIndexState]);
    expect(clock.pending()).toBe(0);
    await client.close();
    expect(started[0]?.terminated).toBe(true);
    await expect(client.search(SEARCH)).rejects.toThrow(FindIndexUnavailable);
  });

  test('refuses a call the index refused, and keeps the worker', async () => {
    const { client, started } = clientFor(() =>
      storeOf({
        search: () => {
          throw new Error('too big');
        },
      }),
    );
    await expect(client.search(SEARCH)).rejects.toThrow('the search index refused the call: too big');
    expect(await client.sweep()).toBe(false);
    expect(started).toHaveLength(1);
    await client.close();
    await client.close();
  });

  test('removes a damaged file and asks for it to be built again', async () => {
    let opens = 0;
    const { client, seen, started } = clientFor(() => {
      opens += 1;
      if (opens === 1) throw new FindIndexDamaged();
      return storeOf();
    });
    const calls = await Promise.allSettled([client.search(SEARCH), client.sweep()]);
    expect(calls.map(call => call.status)).toEqual(['rejected', 'rejected']);
    expect(String((calls[0] as PromiseRejectedResult).reason)).toContain('damaged');
    await settled();
    expect(seen).toEqual({ removed: 1, rebuilt: 1 });
    expect(started[0]?.terminated).toBe(true);
    expect(await client.sweep()).toBe(false);
    expect(started).toHaveLength(2);
    await client.close();
  });

  test('treats SQLite’s own word for a corrupt page as damage, and survives a file it cannot remove', async () => {
    let opens = 0;
    const fake = fakeWorkers(() => {
      opens += 1;
      return storeOf({
        sweep: () => {
          if (opens === 1) throw Object.assign(new Error('malformed'), { code: 'SQLITE_CORRUPT' });
          return false;
        },
      });
    });
    const seen = { rebuilt: 0 };
    const client = findIndexClient({
      workers: fake.workers,
      clock: handClock(),
      remove: async () => {
        throw new Error('read-only disk');
      },
      rebuild: () => {
        seen.rebuilt += 1;
      },
    });
    await expect(client.sweep()).rejects.toThrow('damaged');
    await settled();
    expect(await client.sweep()).toBe(false);
    expect(seen.rebuilt).toBe(0);
    await client.close();
  });

  test('gives up on a worker that does not answer, or dies, and starts another for the next call', async () => {
    const { client, clock, started } = clientFor(() => storeOf());
    await client.sweep();
    (started[0] as { silent: boolean }).silent = true;
    const slow = client.sweep();
    await settled();
    clock.fire();
    await expect(slow).rejects.toThrow('did not answer in time');
    expect(await client.sweep()).toBe(false);
    (started[1] as { silent: boolean }).silent = true;
    const lost = client.sweep();
    await settled();
    started[1]?.exit({ code: 1 });
    await expect(lost).rejects.toThrow('stopped (exit 1)');
    expect(await client.sweep()).toBe(false);
    started[2]?.exit({ code: 1, reason: 'boom' });
    await settled();
    expect(await client.sweep()).toBe(false);
    expect(started).toHaveLength(4);
    await client.close();
  });
});

describe('the worker’s end', () => {
  test('answers a load probe and opens nothing', () => {
    const sent: unknown[] = [];
    const self = {
      onmessage: null as ((event: { data: unknown }) => void) | null,
      postMessage: (m: unknown) => sent.push(m),
    };
    serveFindIndex(self, true, () => {
      throw new Error('opened');
    });
    self.onmessage?.({ data: { op: 'sweep' } });
    self.onmessage?.({ data: { probe: true } });
    expect(sent).toEqual([{ probe: true }]);
  });

  test('answers each call once it is serving', () => {
    const sent: unknown[] = [];
    const self = {
      onmessage: null as ((event: { data: unknown }) => void) | null,
      postMessage: (m: unknown) => sent.push(m),
    };
    serveFindIndex(self, false, () => storeOf());
    self.onmessage?.({ data: { id: 4, op: 'sweep', args: [] } });
    expect(sent).toEqual([{ id: 4, ok: true, value: false }]);
  });

  test('is one program a real worker thread runs against its granted file', async () => {
    const home = await mkdtemp(join(tmpdir(), 'fy-find-worker-'));
    const grant = { file: RegistryFindIndexState, path: join(home, 'find-index.sqlite'), label: 'registry/find-index' };
    const worker = new Worker(FIND_INDEX_WORKER_URL, {
      workerData: { [WORKER_STATE_KEY]: [grant] },
    } as WorkerOptions);
    try {
      const answer = await new Promise((resolve, reject) => {
        worker.onmessage = event => resolve(event.data);
        worker.onerror = event => reject(new Error(event.message));
        worker.postMessage({ id: 1, op: 'search', args: [SEARCH] });
      });
      expect(answer).toMatchObject({ id: 1, ok: true, value: { stale: false, hits: [], built: false } });
    } finally {
      worker.terminate();
      await rm(home, { recursive: true, force: true });
    }
  });

  test('opens nothing but the file it was granted', async () => {
    const slot = globalThis as unknown as { onmessage: unknown; postMessage: unknown };
    const before = { onmessage: slot.onmessage, postMessage: slot.postMessage };
    const sent: unknown[] = [];
    slot.postMessage = (message: unknown) => sent.push(message);
    await import('../../../daemon/adapters/find/find-index.worker.ts');
    (slot.onmessage as (event: { data: unknown }) => void)({ data: { id: 1, op: 'sweep', args: [] } });
    // No grant here, so the open is refused: an answer, never a throw out of the thread.
    expect(sent).toMatchObject([{ id: 1, ok: false, damaged: false }]);
    Object.assign(slot, before);
  });
});

test('close joins a worker whose timeout already began termination', async () => {
  const { client, clock, started } = clientFor(() => storeOf());
  await client.sweep();
  let release!: () => void;
  const worker = started[0]!;
  worker.termination = new Promise<void>(resolve => {
    release = resolve;
  });
  worker.silent = true;
  const unanswered = client.sweep();
  await settled();
  clock.fire();
  await expect(unanswered).rejects.toThrow('did not answer');
  let ended = false;
  const closing = client.close().then(() => {
    ended = true;
  });
  await settled();
  expect(ended).toBe(false);
  release();
  await closing;
  expect(worker.terminated).toBe(true);
});
