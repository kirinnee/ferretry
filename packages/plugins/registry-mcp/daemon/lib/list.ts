/**
 * THE MCP REGISTRY AS ONE FIND LIST. Find calls `page()` from a background read, never from a search, so everything here
 * may take its time and nothing here is ever waited on by a person. Nothing here holds the daemon's thread for long
 * either: a page of the registry is at most 100 rows (more is refused before any row is looked at), and the rows kept are
 * encoded, written, read and handed to Find in parts of at most a thousand.
 *
 * - **Newest version only**: every request says `version=latest`, so one server is one row.
 * - **Incremental**: once a read reached the end, the next asks only for what changed since it began (`updated_since`),
 *   merges that into the rows it kept (a server that is deleted or deprecated leaves) and hands Find the whole set.
 *   The kept rows are a cache that can be thrown away; with none, the list is read in full from its first page. The whole
 *   list is also read again once a week, as a check on what the incremental reads could not see.
 * - **A first read that stops goes on**: on a slow or paid link, or after a refusal, the next read hands Find what was
 *   already read and asks the registry only for the pages after it (within a day), so no page is paid for twice.
 * - **Polite**: a pause between pages, no new read sooner than {@link MIN_READ_GAP_MS} after the last, a `Retry-After`
 *   or a refusal waited out before the next ask, and a user-agent that names the product and nothing else.
 * - **A read belongs to one activation of the list**: taking the list away (or adding it again) ends every read of the
 *   one before. That read is aborted, and neither saves nor publishes anything after, checked right before each write and
 *   each page handed over.
 * - **Late or failed, said plainly**: a read that does not work throws. Find then says the list failed and keeps its
 *   older rows; a list not read for three hours is called late.
 */
import { readCappedText } from '@ferretry/std';
import {
  HIDDEN_IN_LINE,
  type RegistryFindEntry,
  type RegistryFindSource,
  type RegistryFindSourcePage,
} from '@ferretry/plugin-registry/contract';
import {
  MCP_REGISTRY_MAX_ROWS,
  MCP_REGISTRY_OFFERS_SHOWN,
  type McpRegistryCachedRow,
  type McpRegistryOffers,
  type McpRegistryStatus,
} from '../../contract/index.ts';
import { mcpRegistryPageUrl, readMcpRegistryPage } from './api.ts';
import { type CacheMeta, type CacheStore, RowStore } from './rows.ts';
import { mcpRegistryReader } from './public-setup.ts';

export const MIN_READ_GAP_MS = 55 * 60_000;
export const FULL_READ_AGAIN_MS = 7 * 24 * 60 * 60_000;
export const PAGE_GAP_MS = 100;
export const REFUSED_WAIT_MS = 15 * 60_000;
/** After a read that could not reach the registry, it is not asked again for this long. */
export const FAILED_WAIT_MS = 5 * 60_000;
const MAX_RETRY_AFTER_MS = 6 * 60 * 60_000;
const PAGE_TIMEOUT_MS = 20_000;
/** One page is about 90 KB; a page past this is not the registry's. */
const MAX_PAGE_BYTES = 2 * 1024 * 1024;
/** More than this many pages of changes is not "a few changes": read the whole list instead. */
export const MAX_CHANGE_PAGES = 50;
/** An incremental read asks from a little before the last one began, so a change made while it ran is not missed. */
export const OVERLAP_MS = 5 * 60_000;
/** A first read that stopped part way goes on from where it was for this long; after it, it starts again. */
const RESUME_WITHIN_MS = 24 * 60 * 60_000;

const FULL = 'f';
const KEPT = 'k';
const HELD = 'b';

export interface McpRegistryListDeps {
  readonly request: (url: string, init: RequestInit) => Promise<Response>;
  readonly now: () => number;
  readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly cache: CacheStore;
  /** Whether the person added the list. */
  readonly added: () => boolean;
  /** Names the product and nothing else: never a person, a machine, a path or a version. */
  readonly userAgent: string;
  /** The most rows kept; the contract's limit unless a test says less. */
  readonly maxRows?: number;
}

/** A read that did not work, in a sentence Find may show beside the list. */
class McpRegistryReadFailed extends Error {}

/** A read of an activation that is over: not a failure of the list, so it is never shown as one. */
class ReadIsOver extends Error {
  constructor() {
    super('The list was taken away or added again, so this read is over.');
  }
}

const entryOf = ([name, description, version]: McpRegistryCachedRow): RegistryFindEntry => ({
  key: name,
  kind: 'mcp',
  name,
  ...(description === '' ? {} : { summary: description }),
  ...(version === '' ? {} : { version }),
});

/** How long a `Retry-After` header (seconds, or a date) asks for, capped; `undefined` when it says nothing usable. */
export function retryAfterMs(header: string | null, now: number): number | undefined {
  if (header === null) return undefined;
  const seconds = Number(header);
  const wait = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - now;
  return Number.isFinite(wait) && wait > 0 ? Math.min(wait, MAX_RETRY_AFTER_MS) : undefined;
}

/** A cursor as this list issues it: the kind, the activation it belongs to, and the place. */
const cursorOf = (kind: string, epoch: number, place: string): string => `${kind}:${String(epoch)}:${place}`;

function readCursor(cursor: string): { kind: string; epoch: number; place: string } {
  const [kind = '', epoch = '', ...rest] = cursor.split(':');
  const number = Number(epoch);
  if (![FULL, KEPT, HELD].includes(kind) || !Number.isInteger(number))
    throw new McpRegistryReadFailed('The list was asked from a place it never gave.');
  return { kind, epoch: number, place: rest.join(':') };
}

interface Building {
  readonly store: RowStore;
  readonly began: number;
  /** Where the registry's own paging stands: the page to ask for next. Absent before the first page. */
  resume?: string;
}

export class McpRegistryList implements RegistryFindSource {
  readonly read = mcpRegistryReader;
  readonly name = 'MCP Registry';
  readonly type = 'public' as const;
  readonly #deps: McpRegistryListDeps;
  readonly #max: number;
  /** One number per activation: a read of an older one is over. */
  #epoch = 0;
  #stop = new AbortController();
  #store: RowStore | undefined;
  #meta: CacheMeta | undefined;
  /** The one read of the kept rows from disk: every caller waits for it, so none goes on with nothing and reads it all again. */
  #loading: Promise<void> | undefined;
  /** The rows being read in full, held until the last page arrives. */
  #building: Building | undefined;
  /** The sentence of the last read that did not work; cleared by the next that does. */
  #failure: string | undefined;
  /** No ask before this instant: the registry said wait, or refused. */
  #notBefore = 0;
  /** The save that is running, so taking the list away can wait for it before it deletes the files. */
  #saving: Promise<void> | undefined;

  constructor(deps: McpRegistryListDeps) {
    this.#deps = deps;
    this.#max = deps.maxRows ?? MCP_REGISTRY_MAX_ROWS;
  }

  /** Whether Find lists it: only once the person added it. */
  active(): boolean {
    return this.#deps.added();
  }

  /** How the list stands, for the person: off, reading (with how far), on, or failed (with why). */
  async status(): Promise<McpRegistryStatus> {
    await this.#load();
    const rows = this.#building?.store.size ?? this.#store?.size ?? 0;
    const readAt = this.#meta === undefined ? {} : { readAt: new Date(this.#meta.checkedAt).toISOString() };
    if (!this.#deps.added()) return { added: false, state: 'off', rows: 0 };
    if (this.#failure !== undefined) return { added: true, state: 'failed', rows, ...readAt, note: this.#failure };
    // Added, and nothing read yet: the first read is the next thing Find does.
    if (this.#building !== undefined || this.#meta === undefined) return { added: true, state: 'reading', rows };
    return { added: true, state: 'on', rows, ...readAt };
  }

  /**
   * What the list offers today, from one small first page, before the person adds it. It reads through the same guarded
   * request as a real read but keeps nothing and changes nothing: a look that fails is not a failed read, and it never
   * makes the next real read wait. While the registry has asked to be left alone it asks nothing.
   */
  async offers(signal?: AbortSignal): Promise<McpRegistryOffers> {
    const unavailable = (sentence: string): McpRegistryOffers => ({ state: 'unavailable', sentence });
    if (this.#deps.now() < this.#notBefore) return unavailable('The MCP Registry asked to be left alone for a while.');
    try {
      const page = await this.#fetch(
        mcpRegistryPageUrl({ limit: MCP_REGISTRY_OFFERS_SHOWN }),
        signal === undefined ? this.#stop.signal : AbortSignal.any([signal, this.#stop.signal]),
        false,
      );
      const named = page.changes.flatMap(change =>
        change.kind === 'row' && !HIDDEN_IN_LINE.test(change.row[0]) ? [change.row] : [],
      );
      return {
        state: 'read',
        offers: named.slice(0, MCP_REGISTRY_OFFERS_SHOWN).map(([name, , version]) => ({
          name,
          ...(version === '' ? {} : { version }),
        })),
        more: page.next !== undefined,
      };
    } catch (error) {
      return unavailable(
        error instanceof McpRegistryReadFailed ? error.message : 'The MCP Registry could not be read just now.',
      );
    }
  }

  /** A new activation (the person added the list): every read of the one before is over. Nothing of it survives. */
  activate(): void {
    this.#epoch += 1;
    this.#stop.abort();
    this.#stop = new AbortController();
    this.#building = undefined;
    this.#store = undefined;
    this.#meta = undefined;
    this.#failure = undefined;
    this.#notBefore = 0;
    // What is on disk belongs to the activation before; the next read starts from nothing.
    this.#loading = Promise.resolve();
  }

  /** The person took the list away: its reads are over, and what was kept is deleted once no save of it is running. */
  async reset(): Promise<void> {
    this.activate();
    await this.#saving?.catch(() => undefined);
    await this.#deps.cache.clear();
  }

  async page(cursor: string | undefined, signal: AbortSignal): Promise<RegistryFindSourcePage> {
    const epoch = cursor === undefined ? this.#epoch : readCursor(cursor).epoch;
    try {
      const page = await this.#page(cursor, epoch, AbortSignal.any([signal, this.#stop.signal]));
      this.#live(epoch);
      this.#failure = undefined;
      return page;
    } catch (error) {
      if (error instanceof ReadIsOver) throw error;
      // A read stopped because its activation ended is over, whatever it threw on the way out.
      if (this.#epoch !== epoch) throw new ReadIsOver();
      this.#failure = error instanceof McpRegistryReadFailed ? error.message : 'The MCP Registry could not be read.';
      throw error;
    }
  }

  /** Throws when `epoch` is not the activation now: asked right before every write and every page handed over. */
  #live(epoch: number): void {
    if (this.#epoch !== epoch) throw new ReadIsOver();
  }

  async #page(cursor: string | undefined, epoch: number, signal: AbortSignal): Promise<RegistryFindSourcePage> {
    if (!this.#deps.added()) throw new McpRegistryReadFailed('The MCP Registry has not been added.');
    if (cursor !== undefined) {
      const at = readCursor(cursor);
      this.#live(epoch);
      if (at.kind === FULL) return await this.#fullPage(at.place === '' ? undefined : at.place, epoch, signal);
      const index = Number(at.place);
      if (!Number.isInteger(index) || index < 0)
        throw new McpRegistryReadFailed('The list was asked from a place it never gave.');
      const store = at.kind === HELD ? this.#building?.store : this.#store;
      if (store === undefined) throw new McpRegistryReadFailed('The read was interrupted; it starts again next time.');
      return this.#slice(store, at.kind, epoch, index);
    }
    await this.#load();
    this.#live(epoch);
    const now = this.#deps.now();
    if (now < this.#notBefore) throw new McpRegistryReadFailed('The MCP Registry asked to be left alone for a while.');
    // A first read that stopped part way goes on from the page it reached; it never starts over while it can go on.
    const partial = this.#building;
    if (partial?.resume !== undefined && now - partial.began < RESUME_WITHIN_MS)
      return this.#slice(partial.store, HELD, epoch, 0);
    const meta = this.#meta;
    if (meta !== undefined && now - meta.checkedAt < MIN_READ_GAP_MS) return this.#slice(this.#store, KEPT, epoch, 0);
    if (meta === undefined || this.#store === undefined || now - meta.fullAt > FULL_READ_AGAIN_MS)
      return await this.#fullPage(undefined, epoch, signal);
    return (
      (await this.#incremental(meta, this.#store, epoch, signal)) ?? (await this.#fullPage(undefined, epoch, signal))
    );
  }

  #load(): Promise<void> {
    this.#loading ??= this.#loadOnce();
    return this.#loading;
  }

  async #loadOnce(): Promise<void> {
    const epoch = this.#epoch;
    const kept = await this.#deps.cache.load().catch(() => undefined);
    // Added again (or taken away) while it loaded: what was on disk is not this activation's.
    if (kept === undefined || this.#epoch !== epoch) return;
    this.#meta = kept.meta;
    this.#store = kept.store;
  }

  /** One page of a read from the first page, or the first of one. The rows are kept only when the last page arrives. */
  async #fullPage(apiCursor: string | undefined, epoch: number, signal: AbortSignal): Promise<RegistryFindSourcePage> {
    if (apiCursor === undefined) this.#building = { store: new RowStore(), began: this.#deps.now() };
    else await this.#deps.sleep(PAGE_GAP_MS, signal);
    const building = this.#building;
    if (building === undefined) throw new McpRegistryReadFailed('The read was interrupted; it starts again next time.');
    const page = await this.#fetch(mcpRegistryPageUrl(apiCursor === undefined ? {} : { cursor: apiCursor }), signal);
    this.#live(epoch);
    const fresh: McpRegistryCachedRow[] = [];
    for (const change of page.changes)
      if (change.kind === 'gone') building.store.remove(change.name);
      else if (building.store.upsert(change.row, this.#max)) fresh.push(change.row);
    if (page.next !== undefined) {
      building.resume = page.next;
      return { entries: fresh.map(entryOf), next: cursorOf(FULL, epoch, page.next) };
    }
    this.#building = undefined;
    await this.#keep(
      {
        since: new Date(building.began - OVERLAP_MS).toISOString(),
        fullAt: building.began,
        checkedAt: this.#deps.now(),
      },
      building.store,
      epoch,
    );
    return { entries: fresh.map(entryOf) };
  }

  /** What changed since the last read, merged into the kept rows; `undefined` when so much changed that a full read is cheaper. */
  async #incremental(
    held: CacheMeta,
    store: RowStore,
    epoch: number,
    signal: AbortSignal,
  ): Promise<RegistryFindSourcePage | undefined> {
    const began = this.#deps.now();
    let cursor: string | undefined;
    for (let pages = 1; ; pages += 1) {
      if (pages > MAX_CHANGE_PAGES) return undefined;
      if (cursor !== undefined) await this.#deps.sleep(PAGE_GAP_MS, signal);
      const page = await this.#fetch(
        mcpRegistryPageUrl({ since: held.since, ...(cursor === undefined ? {} : { cursor }) }),
        signal,
      );
      this.#live(epoch);
      for (const change of page.changes)
        if (change.kind === 'gone') store.remove(change.name);
        else store.upsert(change.row, this.#max);
      cursor = page.next;
      if (cursor === undefined) break;
    }
    await this.#keep(
      { since: new Date(began - OVERLAP_MS).toISOString(), fullAt: held.fullAt, checkedAt: this.#deps.now() },
      store,
      epoch,
    );
    return this.#slice(store, KEPT, epoch, 0);
  }

  /** Keeps the rows and says when they were read, then saves them: parts that changed first, the head last. */
  async #keep(meta: CacheMeta, store: RowStore, epoch: number): Promise<void> {
    this.#live(epoch);
    this.#meta = meta;
    this.#store = store;
    const saving = this.#deps.cache.save(store, meta, () => this.#live(epoch));
    this.#saving = saving.catch(() => undefined);
    try {
      await saving;
    } catch (error) {
      // A cache that cannot be written costs the next restart a full read; it never fails this one.
      if (error instanceof ReadIsOver) throw error;
    }
  }

  /** One part of a store as the page Find reads, with the cursor of the next part. */
  #slice(store: RowStore | undefined, kind: string, epoch: number, index: number): RegistryFindSourcePage {
    const rows = store?.part(index);
    if (store === undefined || rows === undefined) {
      // Nothing at all is a list with no rows; a place past the parts is a read that lost its way.
      if (index === 0 && (store === undefined || store.size === 0)) return { entries: [] };
      throw new McpRegistryReadFailed('The read was interrupted; it starts again next time.');
    }
    const more = store.part(index + 1) !== undefined;
    const partial = kind === HELD ? this.#building : undefined;
    const next = more
      ? cursorOf(kind, epoch, String(index + 1))
      : partial?.resume === undefined
        ? undefined
        : cursorOf(FULL, epoch, partial.resume);
    return { entries: rows.map(entryOf), ...(next === undefined ? {} : { next }) };
  }

  /** One page from the registry. A real read (`remember`) also notes when the registry asked to be left alone. */
  async #fetch(url: string, signal: AbortSignal, remember = true) {
    let response: Response;
    try {
      response = await this.#deps.request(url, {
        method: 'GET',
        headers: { accept: 'application/json', 'user-agent': this.#deps.userAgent },
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(PAGE_TIMEOUT_MS)]),
      });
    } catch {
      if (remember) this.#notBefore = Math.max(this.#notBefore, this.#deps.now() + FAILED_WAIT_MS);
      throw new McpRegistryReadFailed('The MCP Registry could not be reached.');
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      const wait = retryAfterMs(response.headers.get('retry-after'), this.#deps.now());
      if (remember && (response.status === 429 || response.status === 503 || wait !== undefined))
        this.#notBefore = this.#deps.now() + (wait ?? REFUSED_WAIT_MS);
      throw new McpRegistryReadFailed(`The MCP Registry answered ${String(response.status)}.`);
    }
    let text: string | undefined;
    try {
      text = await readCappedText(response, MAX_PAGE_BYTES);
    } catch {
      throw new McpRegistryReadFailed('The MCP Registry answer could not be read.');
    }
    let body: unknown;
    try {
      body = text === undefined ? undefined : JSON.parse(text);
    } catch {
      body = undefined;
    }
    const page = readMcpRegistryPage(body);
    if (page === undefined) throw new McpRegistryReadFailed('The MCP Registry answered something else than its list.');
    return page;
  }
}
