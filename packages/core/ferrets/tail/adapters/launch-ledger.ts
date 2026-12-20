/**
 * The launch ledger of a linked machine's Tail host: its own small database in the state folder, opened through the kernel's
 * store (private, one process at a time), never the Tail log's. Every answer that is not rows is an error, never an empty
 * ledger: an empty one would let a start happen twice. A power cut may lose the last write (the store does not sync each
 * one); the machine's ferrets die with it.
 */
import { randomUUID } from 'node:crypto';
import type { LaunchEntry, LaunchLedger } from '../lib/starts.ts';

export const LAUNCH_LEDGER_FILE = 'launches.sqlite';
/** Append-only, like a worker's schema. `seq` orders the writes, so the oldest ended launches go first. */
export const LAUNCH_SCHEMA: readonly string[] = [
  `CREATE TABLE launches (
     ferret TEXT PRIMARY KEY, seq INTEGER NOT NULL, launch INTEGER NOT NULL, digest TEXT NOT NULL, state TEXT NOT NULL,
     folder TEXT NOT NULL, sentence TEXT) WITHOUT ROWID`,
  'ALTER TABLE launches ADD COLUMN unprompted INTEGER',
];
/** The most ended launches kept. Those that run are always kept. */
export const ENDED_KEPT = 4_096;
/** Rows read at once: well inside one page's byte cap. */
const PAGE = 200;

interface Row {
  readonly seq: number;
  readonly ferret: string;
  readonly launch: number;
  readonly digest: string;
  readonly state: LaunchEntry['state'];
  readonly folder: string;
  readonly sentence: string | null;
  readonly unprompted: number | null;
}

/** What the ledger asks of the kernel's local database, which the program opens and hands in. */
export interface LedgerDb {
  page(sql: string, params: readonly unknown[]): Promise<{ readonly ok: boolean; readonly value?: unknown }>;
  mutate(mutation: {
    readonly request: { caller: string; requestId: string; digest: string; result: string };
    readonly statements: readonly { readonly sql: string; readonly params: readonly unknown[] }[];
  }): Promise<{ readonly ok: boolean }>;
}

/** `caller` is the store's name for its own writes: each has its own id, so none is read as a replay. */
const COLUMNS = 'seq, ferret, launch, digest, state, folder, sentence, unprompted';

export function launchLedger(db: LedgerDb, caller: string): LaunchLedger {
  const rowsOf = async (where: string, params: readonly unknown[]): Promise<readonly Row[]> => {
    const read = await db.page(`SELECT ${COLUMNS} FROM launches WHERE ${where} ORDER BY seq LIMIT ?`, [
      ...params,
      PAGE,
    ]);
    if (!read.ok) throw new Error('the launch ledger could not be read');
    return read.value as readonly Row[];
  };
  const into = (all: Map<string, LaunchEntry>, rows: readonly Row[]): Map<string, LaunchEntry> => {
    for (const { seq: _seq, ferret, sentence, unprompted, ...row } of rows)
      all.set(ferret, {
        ...row,
        ...(sentence === null ? {} : { sentence }),
        ...(unprompted === 1 ? { unprompted: true as const } : {}),
      });
    return all;
  };
  return {
    // Far fewer than a page run at once (the start path admits eight).
    live: async () => into(new Map(), await rowsOf("state IN ('starting', 'running')", [])),
    all: async () => {
      const all = new Map<string, LaunchEntry>();
      for (let after = 0; ; ) {
        const rows = await rowsOf('seq > ?', [after]);
        into(all, rows);
        const last = rows.at(-1);
        if (rows.length < PAGE || last === undefined) return all;
        after = last.seq;
      }
    },
    put: async (ferret, entry) => {
      const written = await db.mutate({
        // Its own id each time: the same words twice are two writes, never a replay of the first.
        request: { caller, requestId: `launch-${randomUUID()}`, digest: '-', result: '{}' },
        statements: [
          {
            sql:
              'INSERT OR REPLACE INTO launches (ferret, seq, launch, digest, state, folder, sentence, unprompted) ' +
              'VALUES (?, (SELECT coalesce(max(seq), 0) + 1 FROM launches), ?, ?, ?, ?, ?, ?)',
            params: [
              ferret,
              entry.launch,
              entry.digest,
              entry.state,
              entry.folder,
              entry.sentence ?? null,
              entry.unprompted === true ? 1 : null,
            ],
          },
          {
            sql:
              "DELETE FROM launches WHERE ferret IN (SELECT ferret FROM launches WHERE state IN ('stopped', 'failed') " +
              'ORDER BY seq DESC LIMIT -1 OFFSET ?)',
            params: [ENDED_KEPT],
          },
        ],
      });
      if (!written.ok) throw new Error('the launch ledger could not be written');
    },
  };
}
