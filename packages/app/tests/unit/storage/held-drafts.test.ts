/**
 * THE DEVICE'S HELD DRAFTS: sealed, one row per file, never evicted, never shown to another daemon or ferret, a row that does
 * not verify is absent, a delete asked for after a write is never undone by it, and what storage refuses never throws.
 * Over the memory backing (the held store's tests do the same): the IndexedDB backing carries no rule of its own.
 */
import { describe, expect, test } from 'bun:test';
import { bindingOf, rowIdOf } from '../../../src/storage/held-crypto.ts';
import {
  DraftStores,
  MAX_DRAFT_BYTES,
  MAX_DRAFTS_PER_FERRET,
  type DraftRow,
  UNAVAILABLE_DRAFT_DOOR,
} from '../../../src/storage/held-drafts.ts';
import type { HeldCap, HeldMeta, HeldRow } from '../../../src/storage/held-store.ts';
import { MemoryHeldBacking } from '../../support/memory-held-backing.ts';

const ROW: DraftRow = { baseVersion: 'v1', baseText: 'one\n', text: 'one\ntwo\n', at: 1_000 };

const world = (backing = new MemoryHeldBacking()) => ({ backing, stores: new DraftStores(backing, () => 5_000) });
const idOf = (daemon: string, ferret: string, path: string) =>
  rowIdOf(bindingOf(daemon, `draft\u0000${ferret}\u0000${path}`));

describe('kept drafts', () => {
  test('a draft comes back as it was kept, and is listed for its ferret', async () => {
    const door = world().stores.door('d1');
    expect(await door.keep('f1', 'src/a.ts', ROW)).toBe(true);
    expect(await door.read('f1', 'src/a.ts')).toEqual(ROW);
    expect(await door.paths('f1')).toEqual(['src/a.ts']);
  });

  test('at rest, neither the text nor the path is in the clear', async () => {
    const { backing, stores } = world();
    await stores.door('d1').keep('f1', 'secret/path.ts', { ...ROW, text: 'PLAINTEXT-MARKER-1234' });
    const dump = JSON.stringify(
      [...backing.rowIds()].map(id => backing.peek(id)),
      (_k, v) => (v instanceof ArrayBuffer || v instanceof Uint8Array ? [...new Uint8Array(v as ArrayBuffer)] : v),
    );
    expect(dump).not.toContain('PLAINTEXT-MARKER-1234');
    expect(dump).not.toContain('secret/path.ts');
    expect([...backing.rowIds()].join()).not.toContain('path');
  });

  test('another ferret, and another daemon, never see it', async () => {
    const { stores } = world();
    await stores.door('d1').keep('f1', 'a.ts', ROW);
    expect(await stores.door('d1').read('f2', 'a.ts')).toBeUndefined();
    expect(await stores.door('d1').paths('f2')).toEqual([]);
    expect(await stores.door('d2').read('f1', 'a.ts')).toBeUndefined();
  });

  test('delete removes the row and its listing', async () => {
    const door = world().stores.door('d1');
    await door.keep('f1', 'a.ts', ROW);
    await door.delete('f1', 'a.ts');
    expect(await door.read('f1', 'a.ts')).toBeUndefined();
    expect(await door.paths('f1')).toEqual([]);
  });

  test('a delete asked for while a write is still sealing is not undone by it', async () => {
    const door = world().stores.door('d1');
    const writing = door.keep('f1', 'a.ts', ROW);
    const deleting = door.delete('f1', 'a.ts');
    await Promise.all([writing, deleting]);
    expect(await door.read('f1', 'a.ts')).toBeUndefined();
  });
});

describe('what the door refuses (and never drops anything to make room)', () => {
  test('a draft over the size limit is refused and its older copy goes', async () => {
    const door = world().stores.door('d1');
    await door.keep('f1', 'a.ts', ROW);
    expect(await door.keep('f1', 'a.ts', { ...ROW, text: 'x'.repeat(MAX_DRAFT_BYTES) })).toBe(false);
    expect(await door.read('f1', 'a.ts')).toBeUndefined();
  });

  test('past the count the new file is refused and every older draft stays', async () => {
    const door = world().stores.door('d1');
    for (let index = 0; index < MAX_DRAFTS_PER_FERRET; index += 1) await door.keep('f1', `f${index}.ts`, ROW);
    expect(await door.keep('f1', 'one-too-many.ts', ROW)).toBe(false);
    expect(await door.read('f1', 'f0.ts')).toEqual(ROW);
    // A file that already has one is still kept up to date.
    expect(await door.keep('f1', 'f0.ts', { ...ROW, text: 'newer' })).toBe(true);
  });

  test('storage that throws is a refused keep and an absent read, never an exception', async () => {
    class Broken extends MemoryHeldBacking {
      override async write(_d: string, _r: HeldRow, _m: HeldMeta, _c: HeldCap): Promise<void> {
        throw new Error('QuotaExceededError');
      }
    }
    const door = world(new Broken()).stores.door('d1');
    expect(await door.keep('f1', 'a.ts', ROW)).toBe(false);
    expect(await door.read('f1', 'a.ts')).toBeUndefined();
    expect(await UNAVAILABLE_DRAFT_DOOR.keep('f1', 'a.ts', ROW)).toBe(false);
  });
});

describe('a row is verified, never trusted', () => {
  test('a row written without the key counts as absent and is dropped', async () => {
    const { backing, stores } = world();
    const door = stores.door('d1');
    await door.keep('f1', 'a.ts', ROW);
    const id = await idOf('d1', 'f1', 'a.ts');
    const held = backing.peek(id);
    if (held === undefined) throw new Error('nothing was written');
    const row = held.row as HeldRow;
    backing.forge(id, { ...row, data: new Uint8Array(row.data).map(byte => byte ^ 1).buffer }, held.meta);
    expect(await door.read('f1', 'a.ts')).toBeUndefined();
    expect(backing.peek(id)).toBeUndefined();
  });

  test('a row copied onto another file’s name does not open there', async () => {
    const { backing, stores } = world();
    const door = stores.door('d1');
    await door.keep('f1', 'a.ts', ROW);
    const held = backing.peek(await idOf('d1', 'f1', 'a.ts'));
    if (held === undefined) throw new Error('nothing was written');
    backing.forge(await idOf('d1', 'f1', 'b.ts'), held.row, held.meta);
    expect(await door.read('f1', 'b.ts')).toBeUndefined();
  });
});

describe('the wipe', () => {
  test('forgetting a daemon deletes its drafts and its key, and a door made before it does nothing more', async () => {
    const { backing, stores } = world();
    const old = stores.door('d1');
    await old.keep('f1', 'a.ts', ROW);
    await stores.door('d2').keep('f1', 'a.ts', ROW);
    await stores.forget('d1');
    expect(await stores.door('d1').read('f1', 'a.ts')).toBeUndefined();
    expect(await old.keep('f1', 'a.ts', ROW)).toBe(false);
    expect(await old.read('f1', 'a.ts')).toBeUndefined();
    // Another machine's draft is untouched.
    expect(await stores.door('d2').read('f1', 'a.ts')).toEqual(ROW);
    expect(backing.size()).toBeGreaterThan(0);
  });

  test('a write that was sealing when the daemon was forgotten does not land', async () => {
    const { stores } = world();
    const door = stores.door('d1');
    const writing = door.keep('f1', 'a.ts', ROW);
    await stores.forget('d1');
    await writing;
    expect(await stores.door('d1').read('f1', 'a.ts')).toBeUndefined();
  });
});
