/**
 * The designs of the tasks in `designs.sqlite`, and their pages and pictures as files named by their sha-256 (`contract/designs-db.ts`).
 *
 * The order of every write: the bytes first, then the row that says the task has them, then the version that names them. A crash between two of
 * them leaves a part nobody names, which is cleared after a day; never a version with a page that is not there.
 */
import { createHash } from 'node:crypto';
import type { StatePort } from '@ferretry/kernel/contract';
import { type DbResult, requestDigest, SELF_CALLER, type Statement } from '@ferretry/kernel/worker-db';
import {
  type DesignComment,
  type DesignRead,
  DESIGN_LIMITS,
  DesignCommentStateSchema,
  MAX_DESIGN_COMMENTS,
  StoredDesignCommentSchema,
  DesignApproverSchema,
  DesignPictureTypeSchema,
  DesignStateSchema,
  type TaskId,
} from '../../../contract/index.ts';
import { DesignPartsState, StoredDesignSchema } from '../../../contract/designs-db.ts';
import { BOARD_UNAVAILABLE_MESSAGE, BoardUnavailableError } from '../../lib/board/errors.ts';
import type { SerialRun } from '../../lib/projects/serial.ts';
import type {
  CommentChange,
  DesignChange,
  DesignRecord,
  DesignRequest,
  DesignRow,
  DesignStore,
  HeldPart,
} from '../../lib/work/design-ports.ts';
import type { BoardDb } from './lazy-db.ts';
import { refusalOf, writeRefusalOf } from './sqlite-task-store.ts';

/** More versions of one design than anybody reads: the look at a task stays small. */
const VERSIONS_READ = 500;
/** Every page of every version: far more than one design has. */
const READS_READ = 1000;
/** How many shas one statement names. */
const IN_CHUNK = 100;
/** What one read of comments asks for at most, well under what a read may answer; a comment that is larger by itself is read alone. */
const COMMENTS_READ_BYTES = 256 * 1024;
const PARTS = 'board:design-parts';
/** What a task may have sent that no version names: three of the largest versions. The oldest beyond it go at once, the rest after a day. */
const LOOSE_BYTES = 3 * DESIGN_LIMITS.versionBytes;
const LOOSE_PARTS = 3 * (DESIGN_LIMITS.pages + DESIGN_LIMITS.pictures);

interface LoosePart {
  readonly task: string;
  readonly sha: string;
  readonly at: string;
}

interface Row {
  readonly version: number;
  readonly state: string;
  readonly approver: string | null;
  readonly at: string;
}
interface CommentSize {
  readonly number: number;
  readonly size: number;
}
interface PartRow {
  readonly sha: string;
  readonly kind: string;
  readonly type: string | null;
  readonly bytes: number;
}

const shaOf = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const unreadable = (what: string): BoardUnavailableError =>
  new BoardUnavailableError(what, 'the design cannot be read on this computer right now');

const rowOf = (task: TaskId, row: Row): DesignRow => {
  const state = DesignStateSchema.safeParse(row.state);
  const approver = DesignApproverSchema.nullable().safeParse(row.approver);
  if (!state.success || !approver.success)
    throw unreadable(`design ${task} v${String(row.version)} has a state this build does not know`);
  return { version: row.version, state: state.data, approver: approver.data, at: row.at };
};

const partOf = (row: PartRow): HeldPart => {
  if (row.kind === 'page') return { sha: row.sha, bytes: row.bytes, kind: 'page' };
  const type = DesignPictureTypeSchema.safeParse(row.type);
  if (row.kind !== 'picture' || !type.success)
    throw unreadable(`part ${row.sha} is of a kind this build does not know`);
  return { sha: row.sha, bytes: row.bytes, kind: 'picture', type: type.data };
};

export class SqliteDesignStore implements DesignStore {
  constructor(
    private readonly ports: {
      readonly db: BoardDb;
      readonly state: Pick<StatePort, 'read' | 'write' | 'remove'>;
      readonly serial: SerialRun;
      readonly mint: () => string;
    },
  ) {}

  async rows(task: TaskId): Promise<readonly DesignRow[]> {
    const rows = this.unwrap(
      await this.ports.db.page<Row>(
        `SELECT version, state, approver, at FROM designs WHERE task = ? ORDER BY version DESC LIMIT ${String(VERSIONS_READ)}`,
        [task],
      ),
    );
    return rows.map(row => rowOf(task, row));
  }

  async record(task: TaskId, version: number): Promise<DesignRecord | undefined> {
    const [row] = this.unwrap(
      await this.ports.db.read<Row & { readonly body: string }>(
        'SELECT version, state, approver, at, body FROM designs WHERE task = ? AND version = ?',
        [task, version],
      ),
    );
    if (row === undefined) return undefined;
    const body = StoredDesignSchema.safeParse(parsed(row.body));
    if (!body.success) throw unreadable(`design ${task} v${String(version)}: ${body.error.message}`);
    return { ...rowOf(task, row), body: body.data };
  }

  async madeBy(request: DesignRequest): Promise<number | undefined> {
    const [row] = this.unwrap(
      await this.ports.db.read<{ readonly digest: string; readonly result: string }>(
        'SELECT digest, result FROM requests WHERE caller = ? AND request_id = ?',
        [request.caller, request.id],
      ),
    );
    if (row === undefined || row.digest !== requestDigest(request.asked)) return undefined;
    const version = Number(row.result);
    return Number.isInteger(version) ? version : undefined;
  }

  async add(
    task: TaskId,
    made: DesignRecord,
    replaced: readonly DesignChange[],
    request: DesignRequest,
  ): Promise<number> {
    const shas = [...new Set([...made.body.content.pages, ...made.body.content.pictures].map(part => part.sha))];
    const wrote = this.saved(
      await this.ports.db.mutate({
        request: {
          caller: request.caller,
          requestId: request.id,
          digest: requestDigest(request.asked),
          result: String(made.version),
        },
        statements: [
          ...replaced.map(change => changeStatement(task, change, made.at)),
          {
            sql: 'INSERT INTO designs (task, version, state, approver, at, body) VALUES (?, ?, ?, ?, ?, ?)',
            params: [task, made.version, made.state, made.approver, made.at, JSON.stringify(made.body)],
          },
          // Every part has to be there still: a clean-up that ran in between refuses the version, and nothing of it is written.
          ...chunks(shas).map(chunk => ({
            sql: `UPDATE design_parts SET version = COALESCE(version, ?) WHERE task = ? AND sha IN (${chunk.map(() => '?').join(', ')})`,
            params: [made.version, task, ...chunk],
            expectChanges: chunk.length,
          })),
        ],
      }),
    );
    return wrote.replayed ? Number(wrote.result) : made.version;
  }

  async change(task: TaskId, changes: readonly DesignChange[], at: string): Promise<boolean> {
    if (changes.length === 0) return true;
    const wrote = await this.ports.db.mutate({
      request: this.own(`change:${task}`),
      statements: changes.map(change => changeStatement(task, change, at)),
    });
    if (!wrote.ok && wrote.error.kind === 'stale') return false;
    this.saved(wrote);
    return true;
  }

  async reads(task: TaskId): Promise<readonly DesignRead[]> {
    return this.unwrap(
      await this.ports.db.page<DesignRead>(
        `SELECT page, sha, at FROM design_reads WHERE task = ? ORDER BY page LIMIT ${String(READS_READ)}`,
        [task],
      ),
    );
  }

  async noteRead(task: TaskId, read: DesignRead): Promise<void> {
    this.saved(
      await this.ports.db.mutate({
        request: this.own(`read:${task}`),
        statements: [
          {
            sql: 'INSERT INTO design_reads (task, page, sha, at) VALUES (?, ?, ?, ?) ON CONFLICT (task, page) DO UPDATE SET sha = excluded.sha, at = excluded.at',
            params: [task, read.page, read.sha, read.at],
          },
        ],
      }),
    );
  }

  async comments(task: TaskId): Promise<readonly DesignComment[]> {
    // First how large each one is in an answer, then their words in reads that no answer is too small for.
    const sizes = this.unwrap(
      await this.ports.db.page<CommentSize>(
        `SELECT number, length(CAST(json_quote(body) AS BLOB)) AS size FROM design_comments WHERE task = ? ORDER BY number LIMIT ${String(MAX_DESIGN_COMMENTS)}`,
        [task],
      ),
    );
    const rows: { readonly number: number; readonly state: string; readonly body: string }[] = [];
    for (const numbers of commentReads(sizes))
      rows.push(
        ...this.unwrap(
          await this.ports.db.read<(typeof rows)[number]>(
            `SELECT number, state, body FROM design_comments WHERE task = ? AND number IN (${numbers.map(() => '?').join(', ')}) ORDER BY number`,
            [task, ...numbers],
          ),
        ),
      );
    return rows.map(({ number, state, body }) => {
      const stored = StoredDesignCommentSchema.safeParse(parsed(body));
      const known = DesignCommentStateSchema.safeParse(state);
      if (!stored.success || !known.success)
        throw unreadable(`comment ${String(number)} on the design of ${task} is not what this build can read`);
      return { number, ...stored.data, state: known.data };
    });
  }

  async putComments(
    task: TaskId,
    changes: readonly CommentChange[],
    at: string,
    request?: DesignRequest,
  ): Promise<void> {
    this.saved(
      await this.ports.db.mutate({
        request:
          request === undefined
            ? this.own(`comments:${task}`)
            : {
                caller: request.caller,
                requestId: request.id,
                digest: requestDigest(request.asked),
                result: String(changes[0]?.number ?? 0),
              },
        statements: changes.map(({ number, comment }) => {
          if (comment === undefined)
            return { sql: 'DELETE FROM design_comments WHERE task = ? AND number = ?', params: [task, number] };
          const { number: _number, state, ...body } = comment;
          return {
            sql: 'INSERT INTO design_comments (task, number, state, at, body) VALUES (?, ?, ?, ?, ?) ON CONFLICT (task, number) DO UPDATE SET state = excluded.state, at = excluded.at, body = excluded.body',
            params: [task, number, state, at, JSON.stringify(body)],
          };
        }),
      }),
    );
  }

  async held(task: TaskId, shas: readonly string[]): Promise<readonly HeldPart[]> {
    const found: HeldPart[] = [];
    for (const chunk of chunks([...new Set(shas)])) {
      const rows = this.unwrap(
        await this.ports.db.read<PartRow>(
          `SELECT sha, kind, type, bytes FROM design_parts WHERE task = ? AND sha IN (${chunk.map(() => '?').join(', ')})`,
          [task, ...chunk],
        ),
      );
      found.push(...rows.map(partOf));
    }
    return found;
  }

  async keep(task: TaskId, part: HeldPart, bytes: Uint8Array, at: string): Promise<void> {
    await this.ports.serial.run(PARTS, async () => {
      const read = await this.ports.state.read(DesignPartsState, part.sha);
      // A file that is damaged is written again: the bytes sent now were just checked.
      const there = read.ok && read.value instanceof Uint8Array && shaOf(read.value) === part.sha;
      if (!there) await this.ports.state.write(DesignPartsState, bytes, part.sha);
      this.saved(
        await this.ports.db.mutate({
          request: this.own(`part:${task}`),
          statements: [
            {
              // A part that is sent again starts its day again, so the clean-up never takes what a version is about to name.
              sql: `INSERT INTO design_parts (task, sha, kind, type, bytes, at, version) VALUES (?, ?, ?, ?, ?, ?, NULL)
                    ON CONFLICT (task, sha) DO UPDATE SET at = excluded.at`,
              params: [task, part.sha, part.kind, part.type ?? null, part.bytes, at],
            },
          ],
        }),
      );
      await this.forget(
        this.unwrap(
          await this.ports.db.page<LoosePart>(
            `SELECT task, sha, at FROM (
               SELECT task, sha, at, SUM(bytes) OVER newest AS size, ROW_NUMBER() OVER newest AS place
               FROM design_parts WHERE task = ? AND version IS NULL WINDOW newest AS (ORDER BY at DESC, sha))
             WHERE size > ? OR place > ? LIMIT ${String(IN_CHUNK)}`,
            [task, LOOSE_BYTES, LOOSE_PARTS],
          ),
        ),
      );
    });
  }

  async part(task: TaskId, sha: string): Promise<{ readonly part: HeldPart; readonly bytes: Uint8Array } | undefined> {
    const [row] = this.unwrap(
      await this.ports.db.read<PartRow>(
        'SELECT sha, kind, type, bytes FROM design_parts WHERE task = ? AND sha = ? AND version IS NOT NULL',
        [task, sha],
      ),
    );
    return row === undefined ? undefined : { part: partOf(row), bytes: await this.bytesOf(sha) };
  }

  async bytes(task: TaskId, sha: string): Promise<Uint8Array> {
    if ((await this.held(task, [sha])).length === 0) throw unreadable(`${task} has no design part ${sha}`);
    return await this.bytesOf(sha);
  }

  async clearLoose(before: string): Promise<void> {
    await this.ports.serial.run(PARTS, async () => {
      const loose = this.unwrap(
        await this.ports.db.page<LoosePart>(
          `SELECT task, sha, at FROM design_parts WHERE version IS NULL AND at < ? ORDER BY at LIMIT ${String(IN_CHUNK)}`,
          [before],
        ),
      );
      await this.forget(loose);
    });
  }

  /** Takes away parts no version names, and their files when no other task has them. Only in the turn of the parts. */
  private async forget(loose: readonly LoosePart[]): Promise<void> {
    for (const { task, sha, at } of loose) {
      const wrote = this.saved(
        await this.ports.db.mutate({
          request: this.own(`clear:${task}`),
          statements: [
            {
              // Named or sent again since: it stays.
              sql: 'DELETE FROM design_parts WHERE task = ? AND sha = ? AND version IS NULL AND at = ?',
              params: [task, sha, at],
            },
          ],
        }),
      );
      if (wrote.statements[0]?.changes !== 1) continue;
      const others = this.unwrap(
        await this.ports.db.read<{ readonly task: string }>('SELECT task FROM design_parts WHERE sha = ? LIMIT 1', [
          sha,
        ]),
      );
      if (others.length === 0) await this.ports.state.remove(DesignPartsState, sha);
    }
  }

  private async bytesOf(sha: string): Promise<Uint8Array> {
    const read = await this.ports.state.read(DesignPartsState, sha);
    if (!read.ok) throw unreadable(read.error.sentence);
    if (!(read.value instanceof Uint8Array)) throw unreadable(`the file of design part ${sha} is gone`);
    if (shaOf(read.value) !== sha) throw unreadable(`the file of design part ${sha} was changed`);
    return read.value;
  }

  /** A write nobody asks for twice: it is guarded by the state it changes, so it needs no name of its own. */
  private own(what: string): { caller: string; requestId: string; digest: string; result: string } {
    return { caller: SELF_CALLER, requestId: `${what}:${this.ports.mint()}`, digest: requestDigest(what), result: '' };
  }

  /** A write's answer: one that never came leaves open whether it was made. */
  private saved<V>(result: DbResult<V>): V {
    if (!result.ok && result.error.kind === 'timeout') throw writeRefusalOf(result.error);
    return this.unwrap(result);
  }

  private unwrap<V>(result: DbResult<V>): V {
    if (result.ok) return result.value;
    const refused = refusalOf(result.error);
    // The Board itself is there: only its designs are not. A file of a newer Ferretry keeps its own words.
    throw refused instanceof BoardUnavailableError && refused.message === BOARD_UNAVAILABLE_MESSAGE
      ? unreadable(refused.detail)
      : refused;
  }
}

const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const chunks = (shas: readonly string[]): readonly (readonly string[])[] =>
  Array.from({ length: Math.ceil(shas.length / IN_CHUNK) }, (_, at) => shas.slice(at * IN_CHUNK, (at + 1) * IN_CHUNK));

/** The numbers of the comments, in groups that one read can answer. */
const commentReads = (sizes: readonly CommentSize[]): readonly (readonly number[])[] => {
  const reads: number[][] = [];
  let room = 0;
  for (const { number, size } of sizes) {
    const last = reads.at(-1);
    if (last === undefined || size > room || last.length >= IN_CHUNK) {
      reads.push([number]);
      room = COMMENTS_READ_BYTES - size;
    } else {
      last.push(number);
      room -= size;
    }
  }
  return reads;
};

/** One version from one state to another, or nothing at all when it is not in that state any more. */
/** The body keeps what is said with a change: the owner's words, and since when a version counts. */
const changeStatement = (task: TaskId, change: DesignChange, at: string): Statement => {
  const said = [
    ...(change.words === undefined ? [] : ['$.words', change.words]),
    ...(change.to === 'approved' ? ['$.since', at] : []),
  ];
  const { judged } = change;
  const because = judged === undefined ? '' : `, '$.reasons', json(?)`;
  const body =
    said.length === 0 && judged === undefined ? '' : `, body = json_set(body${', ?'.repeat(said.length)}${because})`;
  const whose = judged === undefined ? '' : ', approver = ?';
  return {
    sql: `UPDATE designs SET state = ?, at = ?${body}${whose} WHERE task = ? AND version = ? AND state = ?`,
    params: [
      ...[change.to, at, ...said],
      ...(judged === undefined ? [] : [JSON.stringify(judged.reasons), judged.approver]),
      ...[task, change.version, change.from],
    ],
    expectChanges: 1,
  };
};
