import { Database } from 'bun:sqlite';
import { describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ChromeIconStore,
  STORE_MAX_BYTES,
  STORE_RELOAD_MS,
  type OpenRows,
  type StoreFiles,
  withChromeStore,
} from '../../../daemon/worker/adapters/favicon-store.ts';
import { FAVICON_SVG_MAX_BYTES, pickIcon, type SeenIcon } from '../../../daemon/worker/favicon.ts';

const be32 = (value: number): number[] => [
  (value >>> 24) & 255,
  (value >>> 16) & 255,
  (value >>> 8) & 255,
  value & 255,
];
/** The header of a PNG of this edge (the checker reads the header), padded to `size` bytes. */
const png = (edge: number, size = 80): Uint8Array =>
  Uint8Array.from([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    0,
    0,
    0,
    13,
    0x49,
    0x48,
    0x44,
    0x52,
    ...be32(edge),
    ...be32(edge),
    8,
    6,
    0,
    0,
    0,
    ...new Array<number>(Math.max(0, size - 29)).fill(7),
  ]);

/** A Favicons file as Chrome writes it: icons by address, their bitmaps by width. */
function favicons(rows: readonly { url: string; bitmaps: readonly Uint8Array[] }[]): Uint8Array {
  const widthOf = (image: Uint8Array): number => image[19] ?? 0;
  const db = new Database(':memory:');
  db.run('create table favicons(id integer primary key, url longvarchar not null, icon_type integer)');
  db.run(
    'create table favicon_bitmaps(id integer primary key, icon_id integer not null, last_updated integer, image_data blob, width integer, height integer)',
  );
  for (const [index, row] of rows.entries()) {
    db.run('insert into favicons(id, url, icon_type) values (?, ?, 1)', [index + 1, row.url]);
    for (const image of row.bitmaps)
      db.run('insert into favicon_bitmaps(icon_id, image_data, width, height) values (?, ?, ?, ?)', [
        index + 1,
        image,
        widthOf(image),
        widthOf(image),
      ]);
  }
  const bytes = db.serialize();
  db.close();
  return bytes;
}

/** A profile folder in memory a test edits by hand: the file, its journal and the clock; the copy is the file's bytes. */
function world(content?: Uint8Array) {
  const state = {
    content,
    journal: 0,
    now: 10_000,
    changed: 1,
    copies: 0,
    removed: 0,
    size: undefined as number | undefined,
  };
  const copies = new Map<string, Uint8Array>();
  const files: StoreFiles = {
    stat: async path => {
      if (path.endsWith('-journal')) return state.journal === 0 ? undefined : { size: state.journal, changed: 1 };
      return state.content === undefined
        ? undefined
        : { size: state.size ?? state.content.length, changed: state.changed };
    },
    copy: async () => {
      state.copies += 1;
      if (state.content === undefined) throw new Error('gone');
      const path = `/copy/${state.copies}`;
      copies.set(path, state.content);
      return path;
    },
    remove: async path => {
      state.removed += 1;
      copies.delete(path);
    },
  };
  // The real runtime's SQLite over the copy's bytes (a test has the file in memory: opened as a database from there).
  const open: OpenRows = async path => {
    const db = Database.deserialize(copies.get(path) ?? new Uint8Array(0), { readonly: true });
    const query = db.query(
      'select b.image_data as data from favicons f join favicon_bitmaps b on b.icon_id = f.id where f.url = ?1 order by b.width desc limit 1',
    );
    return {
      largest: address => (query.get(address) as { data?: unknown } | null)?.data as Uint8Array | undefined,
      close: () => db.close(),
    };
  };
  const store = new ChromeIconStore('/profile', () => state.now, files, open);
  return { state, store };
}

const SMALL = png(16);
const BIG = png(32, 120);

describe('the icon Chrome already keeps in its own profile', () => {
  it('reads a real profile folder with the runtime’s own SQLite, and leaves no copy of Chrome’s file behind', async () => {
    const profile = mkdtempSync(join(tmpdir(), 'favicon-store-'));
    try {
      mkdirSync(join(profile, 'Default'));
      writeFileSync(
        join(profile, 'Default', 'Favicons'),
        favicons([{ url: 'https://site.test/icon.png', bitmaps: [SMALL, BIG] }]),
      );
      const store = new ChromeIconStore(profile);
      const found = await store.read('https://site.test/icon.png');
      expect(found?.bytes).toEqual(Uint8Array.from(BIG));
      // The copy is made owner-only in a private folder and unlinked as soon as it is open.
      const folder = readdirSync(tmpdir()).filter(name => name.startsWith('fy-icons-'));
      for (const name of folder) expect(readdirSync(join(tmpdir(), name))).toEqual([]);
      expect(await new ChromeIconStore(join(profile, 'nowhere')).read('https://site.test/icon.png')).toBeUndefined();
    } finally {
      rmSync(profile, { recursive: true, force: true });
    }
  });

  it('gives the largest picture Chrome keeps for an icon address, a fragment aside, and nothing for another address', async () => {
    const { store } = world(favicons([{ url: 'https://site.test/icon.svg', bitmaps: [SMALL, BIG] }]));
    const found = await store.read('https://site.test/icon.svg#frag');
    expect(found).toEqual({ bytes: Uint8Array.from(BIG), tooLarge: false, mime: 'image/png' });
    expect(await store.read('https://site.test/other.svg')).toBeUndefined();
    expect(await store.read('not an address')).toBeUndefined();
  });

  it('is nothing, never an error, with no profile, no file, a broken file, a file being written or a file far too large', async () => {
    expect(await new ChromeIconStore(undefined).read('https://site.test/icon.svg')).toBeUndefined();
    expect(await new ChromeIconStore('').read('https://site.test/icon.svg')).toBeUndefined();
    expect(await world(undefined).store.read('https://site.test/icon.svg')).toBeUndefined();
    const broken = world(Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]));
    expect(await broken.store.read('https://site.test/icon.svg')).toBeUndefined();
    const writing = world(favicons([{ url: 'https://site.test/icon.svg', bitmaps: [BIG] }]));
    writing.state.journal = 512;
    expect(await writing.store.read('https://site.test/icon.svg')).toBeUndefined();
    expect(writing.state.copies).toBe(0);
    // Chrome has committed since: the next read, after the gap, finds it.
    writing.state.journal = 0;
    writing.state.now += STORE_RELOAD_MS;
    expect((await writing.store.read('https://site.test/icon.svg'))?.tooLarge).toBe(false);
    const huge = world(favicons([{ url: 'https://site.test/icon.svg', bitmaps: [BIG] }]));
    huge.state.size = STORE_MAX_BYTES + 1;
    expect(await huge.store.read('https://site.test/icon.svg')).toBeUndefined();
  });

  it('says "too large" for a picture over the SVG limit without handing its bytes on', async () => {
    const { store } = world(
      favicons([{ url: 'https://site.test/icon.png', bitmaps: [png(32, FAVICON_SVG_MAX_BYTES + 1)] }]),
    );
    expect(await store.read('https://site.test/icon.png')).toEqual({
      bytes: new Uint8Array(0),
      tooLarge: true,
      mime: 'image/png',
    });
  });

  it('reads the file again when Chrome has changed it, not more often than the gap, so a changed icon replaces the old one', async () => {
    const { state, store } = world(favicons([{ url: 'https://site.test/icon.png', bitmaps: [SMALL] }]));
    expect((await store.read('https://site.test/icon.png'))?.bytes).toEqual(Uint8Array.from(SMALL));
    state.content = favicons([{ url: 'https://site.test/icon.png', bitmaps: [BIG] }]);
    state.changed += 1;
    state.now += STORE_RELOAD_MS - 1;
    expect((await store.read('https://site.test/icon.png'))?.bytes).toEqual(Uint8Array.from(SMALL));
    state.now += 1;
    expect((await store.read('https://site.test/icon.png'))?.bytes).toEqual(Uint8Array.from(BIG));
    // Unchanged file: no new read of it.
    const reads = state.copies;
    state.now += STORE_RELOAD_MS;
    await store.read('https://site.test/icon.png');
    expect(state.copies).toBe(reads);
    // The file is gone (a profile wiped): the globe again.
    state.content = undefined;
    state.now += STORE_RELOAD_MS;
    expect(await store.read('https://site.test/icon.png')).toBeUndefined();
  });

  it('shows a USED profile’s icon when Chrome fetched nothing this time, and still prefers what it did fetch', async () => {
    const { store } = world(favicons([{ url: 'https://site.test/icon.png', bitmaps: [SMALL, BIG] }]));
    const fetched: SeenIcon = { bytes: png(32, 90), tooLarge: false, mime: 'image/png' };
    const nothing = { read: async () => undefined };
    const links = ['https://site.test/icon.png'];
    // Chrome made no request (its store had the icon): without the store this is the globe's reason.
    expect(await pickIcon(links, async href => await nothing.read())).toEqual({ faviconWhy: 'unavailable' });
    const used = await pickIcon(links, async href => await withChromeStore(nothing, store).read(href, 'L1'));
    expect(used.favicon).toStartWith('data:image/png;base64,');
    // A fetch Chrome did make wins over its store.
    const both = await pickIcon(
      links,
      async href => await withChromeStore({ read: async () => fetched }, store).read(href, 'L1'),
    );
    expect(both.favicon).not.toBe(used.favicon);
  });

  it('uses Chrome’s own scaled picture for an icon that was too large to read as fetched, and keeps the refusal when it has none', async () => {
    const { store } = world(favicons([{ url: 'https://site.test/big.ico', bitmaps: [SMALL, BIG] }]));
    const tooLarge: SeenIcon = { bytes: new Uint8Array(0), tooLarge: true, mime: 'image/x-icon' };
    const source = withChromeStore({ read: async () => tooLarge }, store);
    expect((await source.read('https://site.test/big.ico', 'L1'))?.bytes).toEqual(Uint8Array.from(BIG));
    expect(await source.read('https://site.test/other.ico', 'L1')).toBe(tooLarge);
  });
});
