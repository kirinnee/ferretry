/**
 * THE SERVING END of a rows source: what runs on the worker thread. It holds one read-only connection per KEY (one key per ferret's
 * source, so one thread serves every ferret and a ferret's close lets go of its own file only) and answers three requests: the
 * file's `data_version`, one poll (`readRows`), and close. It is plain code over a `RowsHandle`, so a
 * test runs it on the main thread over a real file and the worker program is three lines around it.
 *
 *   - The MAIN thread proved the path (the fence walk of the Tail host's own file reader) and says which object it is
 *     (`identity`: device and inode, and `generation`: the birth-based one where the host reports it, which tells a database
 *     recreated at the same path under the same device and inode from the old one): this end only compares. A name that now means another object closes the connection, opens the new
 *     file, and answers `replaced` ONCE, so the tap starts its translator afresh. It touches the file system for nothing but SQLite's open.
 *   - Nothing is ever written, and nothing is asked to be: the handle is opened read-only with `query_only`, a short `busy_timeout`,
 *     and no checkpoint or journal pragma is ever issued. A busy file is `busy` (the next look tries again); a missing table or
 *     column, or a file that is not a database, is `unreadable`.
 *   - It never throws to the thread's edge: every failure is an answer.
 */
import type { RowsDescriptor } from '../../../contract/index.ts';
import { readRows, type PollRead, type PollRequest, type SqlReader } from './read.ts';

/** A read-only connection: the reader the poll runs on, the `data_version`, and a way to let go. */
export interface RowsHandle {
  readonly reader: SqlReader;
  dataVersion(): number;
  close(): void;
}

export type RowsRequest =
  | {
      readonly id: number;
      readonly key: string;
      readonly op: 'version';
      readonly file: string;
      readonly identity: string;
      readonly generation?: string;
    }
  | {
      readonly id: number;
      readonly key: string;
      readonly op: 'poll';
      readonly file: string;
      readonly identity: string;
      readonly generation?: string;
      readonly descriptor: RowsDescriptor;
      readonly request: PollRequest;
    }
  | { readonly id: number; readonly key: string; readonly op: 'close' };

export type RowsReply =
  | { readonly id: number; readonly ok: true; readonly value: number | Extract<PollRead, { ok: true }> | null }
  | { readonly id: number; readonly ok: false; readonly error: RowsFailure };

/** Why a source could not answer: no file, a busy file, a deadline, a replaced file, or something it cannot read. */
export type RowsFailure = 'missing' | 'busy' | 'timeout' | 'replaced' | 'unreadable';

export interface RowsServerDeps {
  /** Opens the file read-only, never following a link at its end. Throws when it cannot (the message decides busy or unreadable). */
  open(file: string): RowsHandle;
  /** What the NAME means now (device and inode of the object itself, a link not followed), or `undefined` when it cannot be looked at. */
  identityOf(file: string): string | undefined;
}

export interface RowsServer {
  handle(request: RowsRequest): RowsReply;
}

const busy = (error: unknown): boolean => /locked|busy/iu.test(error instanceof Error ? error.message : String(error));

/** One key's connection: the open file, and what it was when it was opened. */
function createConnection(deps: RowsServerDeps) {
  let handle: RowsHandle | undefined;
  let opened: { readonly file: string; readonly identity: string; readonly generation: string | undefined } | undefined;

  const release = (): void => {
    const held = handle;
    handle = undefined;
    opened = undefined;
    try {
      held?.close();
    } catch {
      // a connection that cannot be closed is already gone
    }
  };

  /** The connection for `file`, or the reason there is none. `replaced` is answered once and the next call has the new file. */
  const connect = (
    file: string,
    identity: string,
    generation: string | undefined,
  ): { readonly ok: true; readonly handle: RowsHandle } | { readonly ok: false; readonly error: RowsFailure } => {
    const replaced =
      opened !== undefined &&
      (opened.file !== file || opened.identity !== identity || opened.generation !== generation);
    if (replaced) release();
    if (handle === undefined) {
      try {
        handle = deps.open(file);
        opened = { file, identity, generation };
      } catch (error) {
        return { ok: false, error: busy(error) ? 'busy' : 'unreadable' };
      }
    }
    // The proof was made on the main thread, before this open: the name must still mean that object, both now that it is open
    // and before every read after it. A mismatch closes the connection and reads nothing (a swap in the instant between this
    // look and SQLite's own open is the one gap that stays, declared in the PR).
    if (deps.identityOf(file) !== identity) {
      release();
      return { ok: false, error: 'unreadable' };
    }
    if (replaced) return { ok: false, error: 'replaced' };
    return { ok: true, handle };
  };

  const answer = (request: Exclude<RowsRequest, { op: 'close' }>): RowsReply => {
    const connected = connect(request.file, request.identity, request.generation);
    if (!connected.ok) return { id: request.id, ok: false, error: connected.error };
    try {
      if (request.op === 'version') return { id: request.id, ok: true, value: connected.handle.dataVersion() };
      const read = readRows(connected.handle.reader, request.descriptor, request.request);
      return read.ok ? { id: request.id, ok: true, value: read } : { id: request.id, ok: false, error: 'unreadable' };
    } catch (error) {
      // A connection that failed is let go: the next answer opens it afresh.
      const kind = busy(error) ? 'busy' : 'unreadable';
      if (kind === 'unreadable') release();
      return { id: request.id, ok: false, error: kind };
    }
  };
  return { answer, release };
}

export function createRowsServer(deps: RowsServerDeps): RowsServer {
  const connections = new Map<string, ReturnType<typeof createConnection>>();
  return {
    handle: request => {
      if (request.op === 'close') {
        connections.get(request.key)?.release();
        connections.delete(request.key);
        return { id: request.id, ok: true, value: null };
      }
      let held = connections.get(request.key);
      if (held === undefined) {
        held = createConnection(deps);
        connections.set(request.key, held);
      }
      return held.answer(request);
    },
  };
}
