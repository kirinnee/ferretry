import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { WorkerHandle, WorkersPort } from '../contract/ports.ts';
import type { WireReply, WireRequest } from '../worker-db/protocol.ts';
import { type DbScope, type ServeOptions, serveOn, takeServed } from '../worker-db/serve.ts';
import { WORKER_STATE_KEY, type WorkerSqliteGrant } from '../worker.ts';

/**
 * A database worker WITHOUT its thread, for the test host. A thread costs about 100 ms of start-up each, and a ferret's
 * daemon opens four databases: that was most of the time of every test that boots a host.
 *
 * It is the worker's own code over the same file: its module is loaded here once, the one `serveWorkerDb` call in it is
 * taken, and each start opens the granted file and answers messages (copied, as between threads) on a later turn of the
 * loop. What a thread alone can show (it is stuck, it is killed, it loads in a compiled binary) is proven over real
 * threads in `tests/integration/host/worker-*.test.ts`; a test that needs one asks for `testHost({ workerThreads: true })`.
 */
const nextTurn = setImmediate;
const isDatabase = new Map<string, boolean>();
const served = new Map<string, Promise<ServeOptions>>();
/** One module loads at a time, or the call one makes would be taken for another's. */
let loading: Promise<unknown> = Promise.resolve();

/** What each program builds in an empty file, by program: building it anew each time is mostly waiting for the disk. */
const built = new WeakMap<ServeOptions, Uint8Array>();

/** A granted file that is not there yet starts as a copy of what this same program built in an empty one. */
function copyBuilt(options: ServeOptions, data: unknown): void {
  const grants = (data as Record<string, readonly WorkerSqliteGrant[] | undefined> | undefined)?.[WORKER_STATE_KEY];
  const grant = grants?.find(given => given.file.name === options.def.name && given.name === options.name);
  if (grant === undefined || existsSync(grant.path)) return;
  let bytes = built.get(options);
  if (bytes === undefined) {
    const folder = mkdtempSync(join(tmpdir(), 'fy-test-db-'));
    try {
      const path = join(folder, 'built.sqlite');
      const quiet: DbScope = { onmessage: null, postMessage: () => undefined };
      serveOn(quiet, { [WORKER_STATE_KEY]: [{ ...grant, path }] }, options)();
      bytes = readFileSync(path);
    } finally {
      rmSync(folder, { force: true, recursive: true });
    }
    built.set(options, bytes);
  }
  mkdirSync(dirname(grant.path), { mode: 0o700, recursive: true });
  writeFileSync(grant.path, bytes, { flag: 'wx', mode: 0o600 });
}

/** Whether the module is a database worker, read from its source: any other worker must never be loaded on this thread. */
function servesDatabase(url: string): boolean {
  let known = isDatabase.get(url);
  if (known === undefined) {
    known = /^serveWorkerDb\(/mu.test(readFileSync(fileURLToPath(url), 'utf8'));
    isDatabase.set(url, known);
  }
  return known;
}

/** `threads`, with every database worker run in this thread instead. */
export function inThreadDatabases(threads: WorkersPort): WorkersPort {
  return {
    start: (moduleUrl, options) => {
      const url = String(moduleUrl);
      if (!servesDatabase(url)) return threads.start(moduleUrl, options);
      let program = served.get(url);
      if (program === undefined) {
        program = loading.then(() => takeServed(async () => void (await import(url))));
        loading = program.catch(() => undefined);
        served.set(url, program);
      }
      return start(program, (options as { readonly workerData?: unknown } | undefined)?.workerData);
    },
  };
}

function start(program: Promise<ServeOptions>, data: unknown): WorkerHandle {
  const listeners = new Set<(message: unknown) => void>();
  const exits = new Set<(exit: { readonly code: number; readonly reason?: string }) => void>();
  const early: unknown[] = [];
  let ended = false;
  let release: (() => void) | undefined;
  const end = (exit: { readonly code: number; readonly reason?: string }): void => {
    if (ended) return;
    ended = true;
    release?.();
    nextTurn(() => {
      for (const listener of exits) listener(exit);
    });
  };
  const failed = (error: unknown): void =>
    end({ code: 1, reason: error instanceof Error ? error.message : String(error) });
  const scope: DbScope = {
    onmessage: null,
    postMessage: (message: WireReply) => {
      const copy = structuredClone(message);
      nextTurn(() => {
        if (!ended) for (const listener of [...listeners]) listener(copy);
      });
    },
  };
  const deliver = (message: unknown): void => {
    if (ended) return;
    try {
      scope.onmessage?.({ data: message as WireRequest });
    } catch (error) {
      failed(error);
    }
  };
  let ready = false;
  program.then(options => {
    if (ended) return;
    copyBuilt(options, data);
    release = serveOn(scope, data, options);
    ready = true;
    for (const message of early.splice(0)) deliver(message);
  }, failed);
  return {
    post: message => {
      const copy: unknown = structuredClone(message);
      nextTurn(() => (ready ? deliver(copy) : void early.push(copy)));
    },
    onMessage: listener => {
      const own = (message: unknown): void => listener(message);
      listeners.add(own);
      return () => listeners.delete(own);
    },
    onExit: listener => {
      exits.add(listener);
      return () => exits.delete(listener);
    },
    terminate: async () => {
      end({ code: 0 });
    },
  };
}
