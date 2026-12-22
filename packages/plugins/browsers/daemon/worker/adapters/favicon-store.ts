import { chmod, copyFile, open as openFile, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { FAVICON_SVG_MAX_BYTES, type SeenIcon } from '../favicon.ts';
import type { IconSource } from './favicon-read.ts';

/**
 * WHAT CHROME ALREADY KEEPS OF A PAGE'S ICON IN ITS OWN PROFILE. Worker-only, like its neighbours.
 *
 * Chrome keeps every icon it fetched in the profile's `Default/Favicons` (a SQLite file: icon address → PNG pictures it already scaled to 16 and
 * 32 px) and then does NOT fetch it again, for a page it has seen before or after a restart. So {@link SeenIcons} (`./favicon-seen.ts`), which only
 * knows what it saw fetched, has nothing for such a site and its tab stayed a globe (measured: 0 requests and nothing seen on every revisit that was
 * not a reload, in the same run and after a restart). This reads the picture from Chrome's own file instead of waiting to see a fetch:
 *
 * - **No request, nothing the page can notice.** It reads one local file; nothing is sent anywhere and nothing is run in a page.
 * - **Read from a copy, never opened in place.** Chrome holds the file locked ("database is locked" for any other opener, measured), so
 *   it is copied to one fixed name beside it in the profile (`Favicons-fy-copy`, owner-only from the moment it exists, so it has the profile's own
 *   protection and goes with the profile), opened read-only and unlinked at once. A worker killed in between leaves that one file, and the next
 *   read removes it before it makes a new one. Chrome commits a new icon about 10 s after it fetched it; until then the first
 *   visit is `SeenIcons`' and the daemon's icon memory's. A file Chrome is in the middle of writing (a journal beside it) or one that is
 *   larger than {@link STORE_MAX_BYTES} is not read; a read that fails is nothing (the globe), never an error and never a wait.
 * - **Only the page's own icon addresses, and only for a page of the profile.** The caller asks for an address the page's document named (or its
 *   `/favicon.ico`), by that exact address; this worker serves one identity's Chrome, so one identity's icon is never shown for another's page.
 *   A page of the profile's own context gets this source; an incognito or a secure ferret's page is watched like any other but gets only what it
 *   fetched ({@link iconSourceFor}), because the store tells which sites the shared profile has visited. Nothing is ever written to the store.
 * - **Every byte is still checked.** What comes out is a {@link SeenIcon} and goes through the same checks as a fetched one (`../favicon.ts`).
 * - **A changed icon replaces the old one:** Chrome rewrites its own rows; this reads them again once the file changes (at most every
 *   {@link STORE_RELOAD_MS}; that gap also holds when no store could be opened, so a damaged file is copied once per gap, not once per question).
 */

/** The file is not read above this size (a profile's icon store is far smaller). */
export const STORE_MAX_BYTES = 16 * 1024 * 1024;
/** The least time between two reads of the file. */
export const STORE_RELOAD_MS = 2_000;

/** The file system, as this needs it. */
export interface StoreFiles {
  /** Size and change time of a file, or nothing when there is none. */
  stat(path: string): Promise<{ readonly size: number; readonly changed: number } | undefined>;
  /** Copies the file to its one fixed copy name (a leftover removed first) and gives the copy's path; the caller removes it with {@link StoreFiles.remove}. */
  copy(path: string): Promise<string>;
  remove(path: string): Promise<void>;
}

/** One question of the opened store: the picture bytes kept for an icon address, the largest. */
interface Rows {
  largest(address: string): Uint8Array | undefined;
  close(): void;
}
export type OpenRows = (path: string) => Promise<Rows>;

const SQL =
  'select b.image_data as data from favicons f join favicon_bitmaps b on b.icon_id = f.id where f.url = ?1 order by b.width desc limit 1';

type Statement = { get(address: string): { data?: unknown } | undefined };
/** The part of `bun:sqlite` and of `node:sqlite` this uses (the two differ in how a database is opened and a statement made). */
export interface BunSqlite {
  Database: new (file: string, options: { readonly: boolean }) => { query(sql: string): Statement; close(): void };
}
export interface NodeSqlite {
  DatabaseSync: new (
    file: string,
    options: { readOnly: boolean },
  ) => { prepare(sql: string): Statement; close(): void };
}

/** Opens `path` read-only with Bun's SQLite. */
export function rowsOfBun(sqlite: BunSqlite, path: string): Rows {
  const db = new sqlite.Database(path, { readonly: true });
  let query: ReturnType<typeof db.query>;
  try {
    query = db.query(SQL);
  } catch (error) {
    db.close();
    throw error;
  }
  return { largest: address => bytesOf(query.get(address)?.data), close: () => db.close() };
}

/** Opens `path` read-only with Node's SQLite. */
export function rowsOfNode(sqlite: NodeSqlite, path: string): Rows {
  const db = new sqlite.DatabaseSync(path, { readOnly: true });
  let statement: ReturnType<typeof db.prepare>;
  try {
    statement = db.prepare(SQL);
  } catch (error) {
    db.close();
    throw error;
  }
  return { largest: address => bytesOf(statement.get(address)?.data), close: () => db.close() };
}

/** The runtime's own SQLite: `bun:sqlite` in the compiled worker, `node:sqlite` in the source worker (which runs under Node). Either missing is no store. */
const openRows: OpenRows = async path => {
  const bun = process.versions.bun !== undefined;
  const sqlite = bun ? await import('bun:sqlite') : await import('node:sqlite');
  return (bun ? rowsOfBun : rowsOfNode)(sqlite as never, path);
};

const bytesOf = (value: unknown): Uint8Array | undefined => (value instanceof Uint8Array ? value : undefined);

/** The one name the copy has, beside Chrome's file. */
export const COPY_SUFFIX = '-fy-copy';

const realFiles: StoreFiles = {
  stat: async path => {
    try {
      const found = await stat(path);
      return { size: found.size, changed: found.mtimeMs };
    } catch {
      return undefined;
    }
  },
  copy: async path => {
    const copy = `${path}${COPY_SUFFIX}`;
    // A leftover of a worker that was killed between the copy and its removal goes first; the new file is owner-only from its creation.
    await unlink(copy).catch(() => undefined);
    await (await openFile(copy, 'wx', 0o600)).close();
    try {
      await copyFile(path, copy);
      await chmod(copy, 0o600);
    } catch (error) {
      await unlink(copy).catch(() => undefined);
      throw error;
    }
    return copy;
  },
  remove: async path => await unlink(path).catch(() => undefined),
};

const withoutFragment = (address: string): string | undefined => {
  try {
    const parsed = new URL(address);
    parsed.hash = '';
    return parsed.href;
  } catch {
    return undefined;
  }
};

export class ChromeIconStore {
  readonly #file: string | undefined;
  #db: Rows | undefined;
  #signature = '';
  #loadedAt = Number.NEGATIVE_INFINITY;
  #loading: Promise<void> | undefined;

  /** `profile` is Chrome's user data directory; absent, there is no store and nothing is found. */
  constructor(
    profile: string | undefined,
    private readonly now: () => number = Date.now,
    private readonly files: StoreFiles = realFiles,
    private readonly open: OpenRows = openRows,
  ) {
    this.#file = profile === undefined || profile === '' ? undefined : join(profile, 'Default', 'Favicons');
  }

  /** The largest picture Chrome keeps for the icon at `address`, or nothing. Never throws. */
  async read(address: string): Promise<SeenIcon | undefined> {
    const key = withoutFragment(address);
    if (this.#file === undefined || key === undefined) return undefined;
    try {
      await this.#refresh(this.#file);
      const data = this.#db?.largest(key);
      if (data === undefined || data.length === 0) return undefined;
      return data.length > FAVICON_SVG_MAX_BYTES
        ? { bytes: new Uint8Array(0), tooLarge: true, mime: 'image/png' }
        : { bytes: Uint8Array.from(data), tooLarge: false, mime: 'image/png' };
    } catch {
      return undefined;
    }
  }

  async #refresh(file: string): Promise<void> {
    if (this.#loading !== undefined) return await this.#loading;
    if (this.now() - this.#loadedAt < STORE_RELOAD_MS) return;
    this.#loading = this.#load(file).finally(() => {
      this.#loading = undefined;
    });
    await this.#loading;
  }

  async #load(file: string): Promise<void> {
    this.#loadedAt = this.now();
    const found = await this.files.stat(file);
    if (found === undefined || found.size > STORE_MAX_BYTES) return this.#drop();
    const signature = `${found.size}:${found.changed}`;
    if (signature === this.#signature && this.#db !== undefined) return;
    // Chrome is writing: its rollback journal is beside the file and not empty. Read it next time.
    const journal = await this.files.stat(`${file}-journal`);
    if (journal !== undefined && journal.size > 0) return;
    const copy = await this.files.copy(file);
    let next: Rows;
    try {
      next = await this.open(copy);
    } finally {
      // Opened (or failed): the copy is not needed on disk any more.
      await this.files.remove(copy);
    }
    this.#db?.close();
    this.#db = next;
    this.#signature = signature;
  }

  #drop(): void {
    this.#db?.close();
    this.#db = undefined;
    this.#signature = '';
  }
}

/**
 * The icon source of one page: the page of the profile's own context (`own`) also reads what Chrome keeps of icons it has seen before; any other
 * page (incognito, a secure ferret's) gets only what it fetched, because the store tells which sites the shared profile has visited.
 */
export function iconSourceFor(own: boolean, seen: IconSource, store: ChromeIconStore): IconSource {
  return own ? withChromeStore(seen, store) : seen;
}

/**
 * What Chrome fetched (`seen`) and, for an icon it did not fetch this time, what its own store keeps. A fetched picture wins. A fetch that was
 * too large to read (python.org's `favicon.ico`) is the one exception: Chrome keeps a 16 and a 32 px picture of it, and that one is used when
 * the store has it (Chrome writes it about 10 s later; the page is looked at again then), else the refusal stands.
 */
export function withChromeStore(seen: IconSource, store: ChromeIconStore): IconSource {
  return {
    read: async (href, loaderId) => {
      const fetched = await seen.read(href, loaderId);
      if (fetched !== undefined && !fetched.tooLarge) return fetched;
      return (await store.read(href)) ?? fetched;
    },
  };
}
