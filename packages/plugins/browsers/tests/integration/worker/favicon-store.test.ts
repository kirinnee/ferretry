import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, it } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ChromeIconStore,
  COPY_SUFFIX,
  iconSourceFor,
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

  it('gives the profile’s own page the store and any other page (incognito, secure) only what it fetched', async () => {
    const { folder } = profileWith([{ url: ADDRESS, bitmaps: [SMALL, BIG] }]);
    const store = new ChromeIconStore(folder);
    const nothingFetched = { read: async () => undefined };
    expect((await iconSourceFor(true, nothingFetched, store).read(ADDRESS, 'L1'))?.bytes).toEqual(Uint8Array.from(BIG));
    expect(await iconSourceFor(false, nothingFetched, store).read(ADDRESS, 'L1')).toBeUndefined();
  });

  it('copies to one fixed name beside the file, owner-only, removes it once open, and clears a leftover of a killed worker', async () => {
    const { folder, file } = profileWith([{ url: ADDRESS, bitmaps: [BIG] }]);
    const copy = `${file}${COPY_SUFFIX}`;
    expect(copy).toBe(join(folder, 'Default', 'Favicons-fy-copy'));
    writeFileSync(copy, 'left by a worker that was killed', { mode: 0o644 });
    expect((await new ChromeIconStore(folder).read(ADDRESS))?.bytes).toEqual(Uint8Array.from(BIG));
    expect(existsSync(copy)).toBe(false);
    expect(readdirSync(join(folder, 'Default')).sort()).toEqual(['Favicons']);
    // The copy is owner-only from its creation: the one a store makes while it is open (a pause inside the opener) has no group or other bits.
    let modeWhileOpen = -1;
    const store = new ChromeIconStore(folder, Date.now, undefined, async path => {
      modeWhileOpen = statSync(path).mode & 0o777;
      throw new Error('stop here');
    });
    expect(await store.read(ADDRESS)).toBeUndefined();
    expect(modeWhileOpen).toBe(0o600);
    expect(existsSync(copy)).toBe(false);
  });

  it('is nothing, and leaves no copy, when the file cannot be copied (a folder where Chrome’s file should be)', async () => {
    const { folder, file } = profileWith([]);
    rmSync(file);
    mkdirSync(file);
    expect(await new ChromeIconStore(folder).read(ADDRESS)).toBeUndefined();
    expect(readdirSync(join(folder, 'Default'))).toEqual(['Favicons']);
  });

  it('does not copy again within the gap when no store could be opened, and tries again after it', async () => {
    const { folder } = profileWith([{ url: ADDRESS, bitmaps: [BIG] }]);
    let now = 1_000_000;
    let tries = 0;
    const store = new ChromeIconStore(
      folder,
      () => now,
      undefined,
      async () => {
        tries += 1;
        throw new Error('another table layout');
      },
    );
    for (let question = 0; question < 50; question += 1) expect(await store.read(ADDRESS)).toBeUndefined();
    expect(tries).toBe(1);
    now += STORE_RELOAD_MS;
    expect(await store.read(ADDRESS)).toBeUndefined();
    expect(tries).toBe(2);
  });

  it('closes the database when preparing the question throws, in both runtimes’ shapes', () => {
    let closed = 0;
    class Broken {
      query(): never {
        throw new Error('no such table');
      }
      prepare(): never {
        throw new Error('no such table');
      }
      close(): void {
        closed += 1;
      }
    }
    expect(() => rowsOfBun({ Database: Broken as never }, '/x')).toThrow('no such table');
    expect(() => rowsOfNode({ DatabaseSync: Broken as never }, '/x')).toThrow('no such table');
    expect(closed).toBe(2);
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
