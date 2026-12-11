/**
 * The worker's end. A plugin's own worker module (its own file stem: embedded programs are keyed by stem) is one line:
 *
 *   serveWorkerDb({ def: MyStore, schema: [ 'CREATE TABLE …' ] });
 *
 * It opens the granted file with the kernel's own opener (`workerState`, so the format check, WAL, mode and the damage
 * path are the kernel's, never copied), builds the standard and the plugin's tables in an empty file (with a hash of
 * the schema), runs only the appended tail of an append-only schema in a file that has an older prefix of it, then answers
 * one message at a time. A file in another format or built from another schema (an edited or reordered statement) is
 * reported, once, as `damaged`; nothing here wipes it. The def's format step (CORE-76b) runs here too: its added columns at
 * open in one transaction, and its backfill as separate `upgrade` calls the client sends after `ready{upgrading}`.
 */
import { type SqliteHandle, type StateFileDef, stepOf } from '../contract/index.ts';
import { isProbeStart, workerState } from '../worker.ts';
import { answerRequest, failureOf } from './answer.ts';
import { installSchema, type UpgradeRun, upgradeProgress } from './ops.ts';
import { type WireReply, type WireRequest, sharedClockMs } from './protocol.ts';

export interface ServeOptions {
  readonly def: StateFileDef;
  /** The grant's member name, for a collection file. */
  readonly name?: string;
  /**
   * The plugin's own tables and indexes. APPEND-ONLY: add a table or index by appending its CREATE; never edit or reorder
   * a statement. An existing file runs only the appended tail (CREATE TABLE / INDEX / VIEW / TRIGGER only), once, in the
   * worker at open, so it never holds the daemon's main thread; an edit or a reorder is `damaged`.
   */
  readonly schema?: readonly string[];
}

declare const self: {
  onmessage: ((event: MessageEvent<WireRequest>) => void) | null;
  postMessage(message: WireReply): void;
};

/**
 * Opens the file and starts answering. Posts `ready` first; a damaged file posts `ready` with the failure and stays silent.
 * A thread `fyd --check` started as a load probe opens NOTHING: it answers `{ probe: true }` to the probe and posts
 * nothing else, so the check proves the program loads in this build without touching any state.
 */
export function serveWorkerDb(options: ServeOptions): void {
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
  let db: SqliteHandle;
  let upgrade: UpgradeRun | undefined;
  try {
    db = workerState().sqlite(options.def, options.name);
    // WAL + NORMAL: a commit is atomic and the file never corrupts; only a power cut may lose the newest commits, and a
    // lost commit loses its request row and its outbox row together, so a retry replays cleanly.
    db.run('PRAGMA synchronous = NORMAL');
    const step = stepOf(options.def);
    upgrade = installSchema(
      db,
      options.schema ?? [],
      options.def.path,
      step !== undefined && 'add' in step ? step : undefined,
    );
  } catch (error) {
    self.postMessage({ kind: 'ready', failure: failureOf(error) });
    return;
  }
  self.onmessage = event => self.postMessage(answerRequest(db, event.data, sharedClockMs(), upgrade));
  self.postMessage(
    upgrade?.active === true
      ? { kind: 'ready', upgrading: true, percent: upgradeProgress(db, upgrade) }
      : { kind: 'ready' },
  );
}
