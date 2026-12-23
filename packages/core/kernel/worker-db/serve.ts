/**
 * The worker's end. A plugin's own worker module (its own file stem: embedded programs are keyed by stem) is one line:
 *
 *   serveWorkerDb({ def: MyStore, schema: [ 'CREATE TABLE …' ] });
 *
 * It opens the granted file with the kernel's own opener (`workerState`, so the format check, WAL, mode and the damage
 * path are the kernel's, never copied), builds the standard and the plugin's tables in an empty file (with a hash of
 * the schema), finds the appended tail of an append-only schema in a file that has an older prefix of it, then answers
 * one message at a time. A file in another format or built from another schema (an edited or reordered statement) is
 * reported, once, as `damaged`; nothing here wipes it. The def's format step (CORE-76b) runs here too: its added columns at
 * open in one transaction, and its backfill as separate `upgrade` calls the client sends after `ready{upgrading}`.
 * Appended CREATEs are NOT built at open (CORE-78: a `CREATE INDEX` over a big table outlasts the open deadline): they
 * are the `tail`, built one statement per `tail` call the client sends after `ready{tail}`.
 */
import { type SqliteHandle, type StateFileDef, stepOf } from '../contract/index.ts';
import { isProbeStart, workerState } from '../worker.ts';
import { answerRequest, failureOf } from './answer.ts';
import { type EarlierSchema, openSchema, type TailRun, tailPending, type UpgradeRun, upgradeProgress } from './ops.ts';
import { type WireReply, type WireRequest, sharedClockMs } from './protocol.ts';

export interface ServeOptions {
  readonly def: StateFileDef;
  /** The grant's member name, for a collection file. */
  readonly name?: string;
  /**
   * The plugin's own tables and indexes. APPEND-ONLY: add a table or index by appending its CREATE; never edit or reorder
   * a statement. An existing file builds only the appended tail (CREATE TABLE / INDEX / VIEW / TRIGGER only), once, in the
   * worker AFTER it is open (CORE-78: outside the open deadline, one statement per transaction), so it never holds the
   * daemon's main thread; an edit or a reorder is `damaged`.
   */
  readonly schema?: readonly string[];
  /** Earlier lists of `schema` (a statement was edited, the format stayed): a file built from one is rebuilt at open. See `EarlierSchema`. */
  readonly earlier?: readonly EarlierSchema[];
}

/** Where the messages come and go: the worker thread's own global, or the test host's stand-in for it. */
export interface DbScope {
  onmessage: ((event: { readonly data: WireRequest }) => void) | null;
  postMessage(message: WireReply): void;
}
declare const self: DbScope;

let taking: ((options: ServeOptions) => void) | undefined;
/**
 * The options a worker module serves with, for a host that runs the database in its own thread (the test host): `run`
 * imports the module, and its one `serveWorkerDb` call is answered here instead of opening anything.
 */
export function takeServed(run: () => void): ServeOptions {
  let taken: ServeOptions | undefined;
  taking = options => {
    taken = options;
  };
  try {
    run();
  } finally {
    taking = undefined;
  }
  if (taken === undefined) throw new TypeError('the module made no serveWorkerDb call');
  return taken;
}

/**
 * Opens the file and starts answering. Posts `ready` first; a damaged file posts `ready` with the failure and stays silent.
 * A thread `fyd --check` started as a load probe opens NOTHING: it answers `{ probe: true }` to the probe and posts
 * nothing else, so the check proves the program loads in this build without touching any state.
 */
export function serveWorkerDb(options: ServeOptions): void {
  if (taking !== undefined) {
    taking(options);
    return;
  }
  if (isProbeStart()) {
    const probe = self as unknown as {
      onmessage: ((event: MessageEvent<unknown>) => void) | null;
      postMessage(message: unknown): void;
    };
    probe.onmessage = event => {
      if ((event.data as { probe?: unknown } | null)?.probe === true) probe.postMessage({ probe: true });
    };
    return;
  }
  serveOn(self, undefined, options);
}

/** Opens the file `data` grants and answers on `scope`; the answer lets the file go, for a scope that ends without `close`. */
export function serveOn(scope: DbScope, data: unknown, options: ServeOptions): () => void {
  let db: SqliteHandle;
  let open = false;
  const release = (): void => {
    if (!open) return;
    open = false;
    db.close();
  };
  let upgrade: UpgradeRun | undefined;
  let tail: TailRun;
  try {
    db = workerState(data).sqlite(options.def, options.name);
    open = true;
    // WAL + NORMAL: a commit is atomic and the file never corrupts; only a power cut may lose the newest commits, and a
    // lost commit loses its request row and its outbox row together, so a retry replays cleanly.
    db.run('PRAGMA synchronous = NORMAL');
    const step = stepOf(options.def);
    const opened = openSchema(
      db,
      options.schema ?? [],
      options.def.path,
      step !== undefined && 'add' in step ? step : undefined,
      'creates',
      options.earlier,
    );
    upgrade = opened.run;
    tail = opened.tail;
  } catch (error) {
    scope.postMessage({ kind: 'ready', failure: failureOf(error) });
    return release;
  }
  scope.onmessage = event => {
    if ((event.data as { op?: unknown }).op === 'close') {
      // CORE-80: the file is released HERE, before `closed`, not when the thread is later found gone.
      scope.onmessage = null;
      release(); // a handle that will not close ends this thread by its error; the client then sees the exit
      scope.postMessage({ kind: 'closed' });
      return;
    }
    scope.postMessage(answerRequest(db, event.data, sharedClockMs(), upgrade, tail));
  };
  scope.postMessage({
    kind: 'ready',
    ...(upgrade?.active === true ? { upgrading: true, percent: upgradeProgress(db, upgrade) } : {}),
    ...(tailPending(tail) ? { tail: true } : {}),
  });
  return release;
}
