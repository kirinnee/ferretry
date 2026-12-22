import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, truncateSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ChromeIconStore,
  rowsOfBun,
  rowsOfNode,
  STORE_MAX_BYTES,
  STORE_RELOAD_MS,
  withChromeStore,
} from '../../../daemon/worker/adapters/favicon-store.ts';
import { FAVICON_SVG_MAX_BYTES, pickIcon, type SeenIcon } from '../../../daemon/worker/favicon.ts';

/**
 * THE ICON STORE ON A REAL PROFILE FOLDER: Chrome's own `Default/Favicons` file on a real disk, read with the runtime's own SQLite
 * (the worker under Node uses `node:sqlite`, which this Bun cannot load, so that opener is proved here with a stand-in of its shape).
 * The real Chrome proof, under Node, is in `first-frame-chrome.test.ts`.
 */
const be32 = (value: number): number[] => [
  (value >>> 24) & 255,
  (value >>> 16) & 255,
  (value >>> 8) & 255,
  value & 255,
];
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

const profiles: string[] = [];
afterEach(() => {
  for (const folder of profiles.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** A profile folder whose `Default/Favicons` holds these icons, as Chrome writes them. */
function profileWith(rows: readonly { url: string; bitmaps: readonly Uint8Array[] }[]): {
  folder: string;
  file: string;
} {
  const folder = mkdtempSync(join(tmpdir(), 'favicon-store-int-'));
  profiles.push(folder);
  mkdirSync(join(folder, 'Default'));
  const file = join(folder, 'Default', 'Favicons');
  const db = new Database(file);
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
        image[19] ?? 0,
        image[19] ?? 0,
      ]);
  }
  db.close();
  return { folder, file };
}

const SMALL = png(16);
const BIG = png(32, 120);
const ADDRESS = 'https://site.test/icon.png';

describe('the icon Chrome keeps in its own profile, on a real folder', () => {
  it('gives the largest picture for the icon address (a fragment aside) and nothing for another or a bad one', async () => {
    const { folder } = profileWith([{ url: ADDRESS, bitmaps: [SMALL, BIG] }]);
    const store = new ChromeIconStore(folder);
    expect(await store.read(`${ADDRESS}#x`)).toEqual({
      bytes: Uint8Array.from(BIG),
      tooLarge: false,
      mime: 'image/png',
    });
    expect(await store.read('https://site.test/other.png')).toBeUndefined();
    expect(await store.read('not an address')).toBeUndefined();
  });

  it('is nothing for no profile, no file, a broken file, a file Chrome is writing or a file far too large', async () => {
    expect(await new ChromeIconStore(undefined).read(ADDRESS)).toBeUndefined();
    expect(await new ChromeIconStore('').read(ADDRESS)).toBeUndefined();
    expect(await new ChromeIconStore(join(tmpdir(), 'no-such-profile-folder')).read(ADDRESS)).toBeUndefined();
    const broken = profileWith([]);
    writeFileSync(broken.file, 'this is not a database');
    expect(await new ChromeIconStore(broken.folder).read(ADDRESS)).toBeUndefined();
    const writing = profileWith([{ url: ADDRESS, bitmaps: [BIG] }]);
    writeFileSync(`${writing.file}-journal`, 'half a write');
    expect(await new ChromeIconStore(writing.folder).read(ADDRESS)).toBeUndefined();
    const huge = profileWith([{ url: ADDRESS, bitmaps: [BIG] }]);
    truncateSync(huge.file, STORE_MAX_BYTES + 1);
    expect(await new ChromeIconStore(huge.folder).read(ADDRESS)).toBeUndefined();
  });

  it('says "too large" for a picture over the SVG limit, and an empty picture is nothing', async () => {
    const { folder } = profileWith([
      { url: ADDRESS, bitmaps: [png(32, FAVICON_SVG_MAX_BYTES + 1)] },
      { url: 'https://site.test/empty.png', bitmaps: [] },
    ]);
    const store = new ChromeIconStore(folder);
    expect(await store.read(ADDRESS)).toEqual({ bytes: new Uint8Array(0), tooLarge: true, mime: 'image/png' });
    expect(await store.read('https://site.test/empty.png')).toBeUndefined();
  });

  it('reads the file again when Chrome changed it (not before the gap), and shows nothing once the file is gone', async () => {
    const { folder, file } = profileWith([{ url: ADDRESS, bitmaps: [SMALL] }]);
    let now = 1_000_000;
    const store = new ChromeIconStore(folder, () => now);
    expect((await store.read(ADDRESS))?.bytes).toEqual(Uint8Array.from(SMALL));
    const db = new Database(file);
    db.run('update favicon_bitmaps set image_data = ?, width = 32', [BIG]);
    db.close();
    utimesSync(file, new Date(now + 60_000), new Date(now + 60_000));
    now += STORE_RELOAD_MS - 1;
    expect((await store.read(ADDRESS))?.bytes).toEqual(Uint8Array.from(SMALL));
    now += 1;
    expect((await store.read(ADDRESS))?.bytes).toEqual(Uint8Array.from(BIG));
    // Unchanged: no new open.
    now += STORE_RELOAD_MS;
    expect((await store.read(ADDRESS))?.bytes).toEqual(Uint8Array.from(BIG));
    rmSync(file);
    now += STORE_RELOAD_MS;
    expect(await store.read(ADDRESS)).toBeUndefined();
  });

  it('uses the store for an icon Chrome did not fetch, prefers a fetch, and uses Chrome’s picture for a fetch that was too large', async () => {
    const { folder } = profileWith([{ url: ADDRESS, bitmaps: [SMALL, BIG] }]);
    const store = new ChromeIconStore(folder);
    const fetched: SeenIcon = { bytes: png(32, 90), tooLarge: false, mime: 'image/png' };
    const tooLarge: SeenIcon = { bytes: new Uint8Array(0), tooLarge: true, mime: 'image/x-icon' };
    expect((await withChromeStore({ read: async () => undefined }, store).read(ADDRESS, 'L1'))?.bytes).toEqual(
      Uint8Array.from(BIG),
    );
    expect(await withChromeStore({ read: async () => fetched }, store).read(ADDRESS, 'L1')).toBe(fetched);
    expect((await withChromeStore({ read: async () => tooLarge }, store).read(ADDRESS, 'L1'))?.bytes).toEqual(
      Uint8Array.from(BIG),
    );
    expect(await withChromeStore({ read: async () => tooLarge }, store).read('https://site.test/other.png', 'L1')).toBe(
      tooLarge,
    );
  });

  it('shows a USED profile’s icon, as a tab does: Chrome fetched nothing, so without the store the reason is "unavailable"', async () => {
    const { folder } = profileWith([{ url: ADDRESS, bitmaps: [SMALL, BIG] }]);
    const source = withChromeStore({ read: async () => undefined }, new ChromeIconStore(folder));
    expect(await pickIcon([ADDRESS], async () => undefined)).toEqual({ faviconWhy: 'unavailable' });
    expect((await pickIcon([ADDRESS], async href => await source.read(href, 'L1'))).favicon).toStartWith(
      'data:image/png;base64,',
    );
  });

  it('opens with Node’s SQLite shape too (the source worker runs under Node), through the same question', () => {
    const { file } = profileWith([{ url: ADDRESS, bitmaps: [SMALL, BIG] }]);
    const sqlite = {
      DatabaseSync: class {
        readonly #db: Database;
        constructor(path: string, options: { readOnly: boolean }) {
          this.#db = new Database(path, { readonly: options.readOnly });
        }
        prepare(sql: string) {
          return this.#db.query(sql);
        }
        close() {
          this.#db.close();
        }
      },
    };
    const viaNode = rowsOfNode(sqlite as never, file);
    expect(viaNode.largest(ADDRESS)).toEqual(Uint8Array.from(BIG));
    expect(viaNode.largest('https://site.test/other.png')).toBeUndefined();
    viaNode.close();
    const viaBun = rowsOfBun({ Database } as never, file);
    expect(viaBun.largest(ADDRESS)).toEqual(Uint8Array.from(BIG));
    viaBun.close();
  });
});
