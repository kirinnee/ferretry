import { describe, expect, test } from 'bun:test';
import type { RowsDescriptor } from '../../../../contract/index.ts';
import type { PollRequest } from '../../../../daemon/lib/tail-rows/read.ts';
import { createRowsServer, type RowsHandle, type RowsRequest } from '../../../../daemon/lib/tail-rows/serve.ts';

const descriptor: RowsDescriptor = {
  session: { table: 's', key: 'id', columns: ['a'] },
  messages: { table: 'm', session: 'sid', time: 't', key: ['id'], parent: 'id', columns: ['id'] },
  parts: { table: 'p', session: 'sid', time: 't', key: ['mid', 'o'], parent: 'mid', columns: ['mid'] },
};
const request: PollRequest = {
  session: 'x',
  scan: {},
  overlapMs: 5000,
  overlapRows: 100,
  openMessages: [],
  pageRows: 10,
  capRows: 100,
};

function rig(handle: Partial<RowsHandle> = {}) {
  const opened: string[] = [];
  const closed: string[] = [];
  const identities = new Map<string, string>([['f', '1']]);
  /** What the path means when SQLite has opened it, where it differs from what the fence proved. */
  const actual = new Map<string, string>();
  let failOpen: unknown;
  const server = createRowsServer({
    identityOf: file => actual.get(file) ?? identities.get(file),
    open: file => {
      if (failOpen !== undefined) throw failOpen;
      opened.push(file);
      return {
        reader: { all: () => [], exec: () => undefined },
        dataVersion: () => 7,
        close: () => {
          closed.push(file);
        },
        ...handle,
      };
    },
  });
  const version = (id: number, file = 'f', key = 'k'): RowsRequest => ({
    id,
    key,
    op: 'version',
    file,
    identity: identities.get(file) ?? '0',
  });
  const poll = (file = 'f'): RowsRequest => ({
    id: 1,
    key: 'k',
    op: 'poll',
    file,
    identity: identities.get(file) ?? '0',
    descriptor,
    request,
  });
  return {
    server,
    opened,
    closed,
    identities,
    actual,
    version,
    poll,
    failOpen: (value: unknown) => (failOpen = value),
  };
}

describe('the serving end, with a fake database', () => {
  test('a path that means another object than the proof when SQLite has opened it is refused, closed, and never read', () => {
    let reads = 0;
    const r = rig({
      reader: {
        all: () => {
          reads += 1;
          return [];
        },
        exec: () => undefined,
      },
    });
    r.actual.set('f', 'swapped-in');
    expect(r.server.handle(r.poll())).toEqual({ id: 1, ok: false, error: 'unreadable' });
    expect(r.closed).toEqual(['f']);
    expect(reads).toBe(0);
  });

  test('and again before each read: a swap after the open is refused on the next look, not read', () => {
    let reads = 0;
    const r = rig({
      reader: {
        all: () => {
          reads += 1;
          return [];
        },
        exec: () => undefined,
      },
    });
    expect(r.server.handle(r.poll()).ok).toBe(true);
    const readsBefore = reads;
    r.actual.set('f', 'swapped-in');
    expect(r.server.handle(r.poll())).toEqual({ id: 1, ok: false, error: 'unreadable' });
    expect(r.server.handle(r.version(2))).toEqual({ id: 2, ok: false, error: 'unreadable' });
    expect(reads).toBe(readsBefore);
    expect(r.closed).toEqual(['f', 'f']);
    // The name proves as it did before: the next request opens it afresh and reads.
    r.actual.delete('f');
    expect(r.server.handle(r.poll()).ok).toBe(true);
  });

  test('a path that cannot be looked at (gone between the proof and the open) is unreadable', () => {
    const r = rig();
    r.identities.delete('f');
    expect(r.server.handle({ id: 1, key: 'k', op: 'version', file: 'f', identity: 'proved' })).toEqual({
      id: 1,
      ok: false,
      error: 'unreadable',
    });
  });

  test('a busy database on open is busy and an unreadable one is unreadable, and the next request opens again', () => {
    const r = rig();
    r.failOpen(new Error('database is locked'));
    expect(r.server.handle(r.version(1, 'f', 'k'))).toEqual({ id: 1, ok: false, error: 'busy' });
    r.failOpen('file is not a database');
    expect(r.server.handle(r.version(2, 'f', 'k'))).toEqual({
      id: 2,
      ok: false,
      error: 'unreadable',
    });
    r.failOpen(undefined);
    expect(r.server.handle(r.version(3, 'f', 'k'))).toEqual({ id: 3, ok: true, value: 7 });
  });

  test('a read that is busy or does not match the schema keeps the connection; a connection that throws is let go and opened afresh', () => {
    let mode: 'busy' | 'broken' | 'fine' = 'busy';
    const r = rig({
      reader: {
        all: () => {
          if (mode === 'busy') throw new Error('database table is busy');
          if (mode === 'broken') throw new Error('no such column');
          return [];
        },
        exec: () => undefined,
      },
    });
    expect(r.server.handle(r.poll())).toMatchObject({ ok: false, error: 'busy' });
    expect(r.opened).toHaveLength(1);
    expect(r.closed).toEqual([]);
    mode = 'broken';
    expect(r.server.handle(r.poll())).toMatchObject({ ok: false, error: 'unreadable' });
    expect(r.closed).toEqual([]);
    mode = 'fine';
    expect(r.server.handle(r.poll()).ok).toBe(true);
    expect(r.opened).toHaveLength(1);
  });

  test('a connection that fails for another reason is let go, and the next request opens it afresh', () => {
    let broken = true;
    const r = rig({
      dataVersion: () => {
        if (broken) throw new Error('disk I/O error');
        return 3;
      },
    });
    expect(r.server.handle(r.version(1, 'f', 'k'))).toEqual({
      id: 1,
      ok: false,
      error: 'unreadable',
    });
    expect(r.closed).toEqual(['f']);
    broken = false;
    expect(r.server.handle(r.version(2, 'f', 'k'))).toEqual({ id: 2, ok: true, value: 3 });
    expect(r.opened).toHaveLength(2);
  });

  test('a throw that is not an Error is still an answer', () => {
    const r = rig({
      dataVersion: () => {
        throw 'locked by another';
      },
    });
    expect(r.server.handle(r.version(1, 'f', 'k'))).toEqual({ id: 1, ok: false, error: 'busy' });
  });

  test('a name that means another file answers replaced once, then the new file', () => {
    const r = rig();
    expect(r.server.handle(r.version(1, 'f', 'k')).ok).toBe(true);
    r.identities.set('f', '2');
    expect(r.server.handle(r.version(2, 'f', 'k'))).toEqual({
      id: 2,
      ok: false,
      error: 'replaced',
    });
    expect(r.closed).toEqual(['f']);
    expect(r.server.handle(r.version(3, 'f', 'k')).ok).toBe(true);
  });

  test('a database recreated at the same path with the same device and inode (another generation) answers replaced once, then the new file', () => {
    const r = rig();
    const asked = (id: number, generation: string): RowsRequest => ({
      id,
      key: 'k',
      op: 'version',
      file: 'f',
      identity: '1',
      generation,
    });
    expect(r.server.handle(asked(1, 'born-1')).ok).toBe(true);
    expect(r.server.handle(asked(2, 'born-1')).ok).toBe(true);
    expect(r.opened).toEqual(['f']);
    expect(r.server.handle(asked(3, 'born-2'))).toEqual({ id: 3, ok: false, error: 'replaced' });
    expect(r.closed).toEqual(['f']);
    expect(r.server.handle(asked(4, 'born-2')).ok).toBe(true);
    expect(r.opened).toEqual(['f', 'f']);
  });

  test('another file name is a replacement too; a replaced file that cannot open says why, not replaced', () => {
    const r = rig();
    r.identities.set('g', '9');
    expect(r.server.handle(r.version(1, 'f', 'k')).ok).toBe(true);
    expect(r.server.handle(r.version(2, 'g', 'k'))).toEqual({
      id: 2,
      ok: false,
      error: 'replaced',
    });
    r.identities.set('g', '10');
    r.failOpen(new Error('is locked'));
    expect(r.server.handle(r.version(3, 'g', 'k'))).toEqual({ id: 3, ok: false, error: 'busy' });
  });

  test('a schema the poll refuses is unreadable; close of a connection that throws is still a close', () => {
    const r = rig({
      reader: {
        all: () => {
          throw new Error('no such table: m');
        },
        exec: () => undefined,
      },
      close: () => {
        throw new Error('already closed');
      },
    });
    expect(r.server.handle(r.poll())).toMatchObject({ ok: false, error: 'unreadable' });
    expect(r.server.handle({ id: 4, key: 'k', op: 'close' })).toEqual({ id: 4, ok: true, value: null });
  });

  test('every key has its own connection: closing one lets go of its file only', () => {
    const r = rig();
    expect(r.server.handle(r.version(1, 'f', 'a')).ok).toBe(true);
    expect(r.server.handle(r.version(2, 'f', 'b')).ok).toBe(true);
    expect(r.opened).toHaveLength(2);
    r.server.handle({ id: 3, key: 'a', op: 'close' });
    expect(r.closed).toHaveLength(1);
    expect(r.server.handle(r.version(4, 'f', 'b')).ok).toBe(true);
    expect(r.opened).toHaveLength(2);
    // Closing a key that was never opened is still a close.
    expect(r.server.handle({ id: 5, key: 'never', op: 'close' })).toEqual({ id: 5, ok: true, value: null });
  });
});
