/** The Tail host reading a ferret whose tail file is a DATABASE: the rows branch of `tails.attach`, over the bus, with a fake source. */
import { describe, expect, test } from 'bun:test';
import type { BusPeer } from '@ferretry/kernel/contract/bus';
import { err, ok } from '@ferretry/std';
import type { RowsHalf, Translator } from '../../../contract/index.ts';
import type { TailsApi } from '../../../tail/lib/api.ts';
import type { TailHostDeps } from '../../../tail/lib/host.ts';
import type { RowsSource } from '../../../tail/lib/rows-tap.ts';
import { line, lineTranslator, nextId, settle, tailRig } from './support.ts';

const catchUp = async (): Promise<void> => {
  for (let turn = 0; turn < 8; turn += 1) await settle();
};

/** A translator of protocol input: one user record per event, the event being its words. */
const rowsTranslator: Translator<never> = {
  harness: 'dbharness',
  translate: ({ input }) => ({
    records:
      input.source === 'protocol'
        ? (input.events as unknown as readonly string[]).map(text => ({
            recordId: `r-${text}`,
            kind: 'user' as const,
            text,
          }))
        : [],
    registers: [],
    proofs: [],
    gaps: [],
    cursor: `after-${input.source === 'protocol' ? input.events.length : 0}`,
    consumed: 0,
  }),
};

const half: RowsHalf = {
  descriptor: {
    session: { table: 's', key: 'id', columns: ['a'] },
    messages: { table: 'm', session: 'sid', time: 't', key: ['id'], parent: 'id', columns: ['id'] },
    parts: { table: 'p', session: 'sid', time: 't', key: ['mid', 'o'], parent: 'mid', columns: ['mid'] },
  },
  plan: () => ({ openMessages: [] }),
  events: rows => rows.map(row => String(row.columns.id)),
};

/** The databases the host opened, by file, and what each answers. */
function sources() {
  const opened: {
    file: string;
    closed: number;
    session: string[];
    rows: string[];
    version: number;
    /** What its close answers: whether the connection was confirmed let go. */
    released: boolean;
  }[] = [];
  const open = (file: string): RowsSource => {
    const mine = { file, closed: 0, session: [] as string[], rows: [] as string[], version: 1, released: true };
    opened.push(mine);
    return {
      version: async () => ok(mine.version),
      poll: async request => {
        mine.session.push(request.session);
        const rows = mine.rows.splice(0).map(id => ({ table: 'message' as const, columns: { id } }));
        return ok({ ok: true as const, rows, truncated: false, scan: {}, identity: 'obj' });
      },
      close: async () => {
        mine.closed += 1;
        return mine.released;
      },
    };
  };
  return { opened, open };
}

const rigWith = (options: { translators?: TailHostDeps['translators']; noRows?: boolean } = {}) => {
  const db = sources();
  const rig = tailRig({
    translators:
      options.translators ??
      ((harness, format) => (format === 'db-v1' ? rowsTranslator : harness === 'fake' ? lineTranslator : undefined)),
    ...(options.noRows === true
      ? {}
      : {
          rows: { of: (_harness: string, format?: string) => (format === 'db-v1' ? half : undefined), source: db.open },
        }),
  });
  return { rig, db };
};

const connected = async (made = rigWith()) => {
  made.rig.host.start();
  const conn = await made.rig.connect();
  return { ...made, peer: conn.peer as BusPeer<TailsApi> };
};
const attachDb = (peer: BusPeer<TailsApi>, file: string, session: string | undefined, format = 'db-v1') =>
  peer.call(nextId(), 'tails.attach', {
    ferretId: 'oak',
    harness: 'dbharness',
    file,
    format,
    ...(session === undefined ? {} : { session }),
  });
const textsOf = async (peer: BusPeer<TailsApi>) => {
  const read = await peer.call(nextId(), 'tails.read', { ferretId: 'oak', epoch: 1, after: 0 });
  return read.ok ? read.value.records.map(record => record.text) : [];
};

describe('a ferret whose tail file is a database', () => {
  test('is read through the half’s rows: the source is opened for that file, asked for that session, and its events become records', async () => {
    const { db, peer, rig } = await connected();
    const attached = await attachDb(peer, '/h/oak/opencode.db', 'ses_1');
    expect(attached.ok).toBe(true);
    await catchUp();
    expect(db.opened.map(source => source.file)).toEqual(['/h/oak/opencode.db']);
    db.opened[0]?.rows.push('hello', 'again');
    const [first] = db.opened;
    if (first !== undefined) first.version = 2;
    await rig.time.advance(1_000);
    await catchUp();
    expect(db.opened[0]?.session[0]).toBe('ses_1');
    expect(await textsOf(peer)).toEqual(['hello', 'again']);
  });

  test('a session the half has no rows for, or a host with no rows reader, is refused and nothing is opened', async () => {
    const { db, peer } = await connected();
    const refused = await attachDb(peer, '/h/x.db', 'ses_1', 'file-v1');
    expect(refused.ok === false && refused.error.code === 'refused' && refused.error.reason).toBe('unknown-harness');
    expect(db.opened).toEqual([]);
    const none = await connected(rigWith({ noRows: true }));
    const without = await attachDb(none.peer, '/h/x.db', 'ses_1');
    expect(without.ok === false && without.error.code === 'refused' && without.error.reason).toBe('unknown-harness');
    expect(none.db.opened).toEqual([]);
  });

  test('another session of the same database is followed by the same tap; another database by a new source, the old one closed', async () => {
    const { db, peer, rig } = await connected();
    await attachDb(peer, '/h/oak/opencode.db', 'ses_1');
    await catchUp();
    await attachDb(peer, '/h/oak/opencode.db', 'ses_2');
    await catchUp();
    expect(db.opened).toHaveLength(2);
    expect(db.opened[0]?.closed).toBe(1);
    const second = db.opened[1];
    if (second !== undefined) {
      second.rows.push('second');
      second.version = 3;
    }
    await rig.time.advance(1_000);
    await catchUp();
    expect(db.opened[1]?.session.at(-1)).toBe('ses_2');
    expect(await textsOf(peer)).toContain('second');
  });

  test('detach lets go of the database', async () => {
    const { db, peer } = await connected();
    await attachDb(peer, '/h/oak/opencode.db', 'ses_1');
    await catchUp();
    await peer.call(nextId(), 'tails.detach', { ferretId: 'oak' });
    await catchUp();
    expect(db.opened[0]?.closed).toBe(1);
  });

  test('a detach whose database connection was not confirmed let go is reported unread, a confirmed one is not', async () => {
    const clean = await connected();
    await attachDb(clean.peer, '/h/oak/opencode.db', 'ses_1');
    await catchUp();
    const done = await clean.peer.call(nextId(), 'tails.detach', { ferretId: 'oak' });
    expect(done.ok && done.value.unread).toBeUndefined();
    const held = await connected();
    await attachDb(held.peer, '/h/oak/opencode.db', 'ses_1');
    await catchUp();
    const opened = held.db.opened[0];
    if (opened !== undefined) opened.released = false;
    const detached = await held.peer.call(nextId(), 'tails.detach', { ferretId: 'oak' });
    expect(detached.ok && detached.value.unread).toBe(true);
  });

  test('a ferret that was a file and is now a database is drained by the file’s own translator, then read as rows', async () => {
    const { db, peer, rig } = await connected();
    rig.files.append('/h/oak.jsonl', line('a'));
    await peer.call(nextId(), 'tails.attach', { ferretId: 'oak', harness: 'fake', file: '/h/oak.jsonl' });
    await catchUp();
    await attachDb(peer, '/h/oak/opencode.db', 'ses_1');
    await catchUp();
    expect(db.opened).toHaveLength(1);
    expect(rig.host.retained().tails).toBe(1);
    expect(await textsOf(peer)).toContain('text of a');
  });

  test('a database that cannot be read says nothing is read, and the host keeps running', async () => {
    const failing = sources();
    const rig = tailRig({
      translators: (_harness, format) => (format === 'db-v1' ? rowsTranslator : undefined),
      rows: {
        of: (_harness: string, format?: string) => (format === 'db-v1' ? half : undefined),
        source: () => ({
          version: async () => err('busy' as const),
          poll: async () => err('busy' as const),
          close: failing.open('x').close,
        }),
      },
    });
    rig.host.start();
    const conn = await rig.connect();
    const attached = await attachDb(conn.peer as BusPeer<TailsApi>, '/h/oak/opencode.db', 'ses_1');
    expect(attached.ok).toBe(true);
    await rig.time.advance(3_000);
    await catchUp();
    expect(await textsOf(conn.peer as BusPeer<TailsApi>)).toEqual([]);
  });
});
