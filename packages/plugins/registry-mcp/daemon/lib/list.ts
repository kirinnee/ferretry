/**
 * THE MCP REGISTRY AS ONE FIND LIST. Find calls `page()` from a background read, never from a search, so everything here
 * may take its time and nothing here is ever waited on by a person.
 *
 * - **Newest version only**: every request says `version=latest`, so one server is one row.
 * - **Incremental**: once a read reached the end, the next asks only for what changed since it began (`updated_since`),
 *   merges that into the rows it kept (a server that is deleted or deprecated leaves) and hands Find the whole set.
 *   The kept rows are a cache file that can be thrown away; with none, the list is read in full from its first page.
 *   The whole list is also read again once a week, as a check on what the incremental reads could not see.
 * - **Polite**: a pause between pages, no new read sooner than {@link MIN_READ_GAP_MS} after the last, a `Retry-After`
 *   or a refusal waited out before the next ask, and a descriptive `user-agent`.
 * - **Late or failed, said plainly**: a read that does not work throws. Find then says the list failed and keeps its
 *   older rows; a list not read for three hours is called late. Nothing here holds up another list.
 */
import { readCappedText } from '@ferretry/std';
import {
  type RegistryFindEntry,
  type RegistryFindSource,
  type RegistryFindSourcePage,
} from '@ferretry/plugin-registry/contract';
import {
  MCP_REGISTRY_MAX_ROWS,
  type McpRegistryCache,
  type McpRegistryCachedRow,
  type McpRegistryStatus,
} from '../../contract/index.ts';
import { mcpRegistryPageUrl, readMcpRegistryPage } from './api.ts';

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
/** Rows handed to Find per call when they come from the kept rows. */
export const SERVE_SLICE = 1_000;
/** An incremental read asks from a little before the last one began, so a change made while it ran is not missed. */
export const OVERLAP_MS = 5 * 60_000;
/** A first read that stopped part way goes on from where it was for this long; after it, it starts again. */
export const RESUME_WITHIN_MS = 24 * 60 * 60_000;

const FULL = 'f:';
const KEPT = 'k:';
const HELD = 'b:';

export interface McpRegistryListDeps {
  readonly request: (url: string, init: RequestInit) => Promise<Response>;
  readonly now: () => number;
  readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly load: () => Promise<McpRegistryCache | undefined>;
  readonly save: (cache: McpRegistryCache) => Promise<void>;
  /** Whether the person added the list. */
  readonly added: () => boolean;
  /** Names the product and nothing else: never a person, a machine, a path or a version. */
  readonly userAgent: string;
  /** The most rows kept; the contract's limit unless a test says less. */
  readonly maxRows?: number;
}

/** A read that did not work, in a sentence Find may show beside the list. */
class McpRegistryReadFailed extends Error {}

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

export class McpRegistryList implements RegistryFindSource {
  readonly name = 'MCP Registry';
  readonly type = 'public' as const;
  readonly #deps: McpRegistryListDeps;
  readonly #max: number;
  #cache: McpRegistryCache | undefined;
  #loaded = false;
  /** The rows being read in full, held until the last page arrives. */
  #building:
    | {
        readonly rows: Map<string, McpRegistryCachedRow>;
        readonly began: number;
        /** Where the registry's own paging stands: the page to ask for next. Absent before the first page. */
        resume?: string;
      }
    | undefined;
  /** The sentence of the last read that did not work; cleared by the next that does. */
  #failure: string | undefined;
  #kept: readonly McpRegistryCachedRow[] = [];
  /** No ask before this instant: the registry said wait, or refused. */
  #notBefore = 0;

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
    const rows = this.#building?.rows.size ?? this.#kept.length;
    const readAt = this.#cache === undefined ? {} : { readAt: new Date(this.#cache.checkedAt).toISOString() };
    if (!this.#deps.added()) return { added: false, state: 'off', rows: 0 };
    if (this.#failure !== undefined) return { added: true, state: 'failed', rows, ...readAt, note: this.#failure };
    // Added, and nothing read yet: the first read is the next thing Find does.
    if (this.#building !== undefined || this.#cache === undefined) return { added: true, state: 'reading', rows };
    return { added: true, state: 'on', rows, ...readAt };
  }

  /** Forgets everything read: a read in progress is dropped and the kept rows go (the caller deletes the file). */
  reset(): void {
    this.#building = undefined;
    this.#cache = undefined;
    this.#kept = [];
    this.#failure = undefined;
    this.#notBefore = 0;
    this.#loaded = true;
  }

  async page(cursor: string | undefined, signal: AbortSignal): Promise<RegistryFindSourcePage> {
    try {
      const page = await this.#page(cursor, signal);
      this.#failure = undefined;
      return page;
    } catch (error) {
      this.#failure = error instanceof McpRegistryReadFailed ? error.message : 'The MCP Registry could not be read.';
      throw error;
    }
  }

  async #page(cursor: string | undefined, signal: AbortSignal): Promise<RegistryFindSourcePage> {
    if (!this.#deps.added()) throw new McpRegistryReadFailed('The MCP Registry has not been added.');
    if (cursor?.startsWith(FULL) === true) return await this.#fullPage(cursor.slice(FULL.length), signal);
    if (cursor?.startsWith(KEPT) === true) return this.#keptSlice(Number(cursor.slice(KEPT.length)));
    if (cursor?.startsWith(HELD) === true) return this.#heldSlice(Number(cursor.slice(HELD.length)));
    if (cursor !== undefined) throw new McpRegistryReadFailed('The list was asked from a place it never gave.');
    await this.#load();
    const now = this.#deps.now();
    const held = this.#cache;
    if (now < this.#notBefore) throw new McpRegistryReadFailed('The MCP Registry asked to be left alone for a while.');
    // A first read that stopped part way goes on from the page it reached; it never starts over while it can go on.
    const partial = this.#building;
    if (partial?.resume !== undefined && now - partial.began < RESUME_WITHIN_MS) return this.#heldSlice(0);
    if (held !== undefined && now - held.checkedAt < MIN_READ_GAP_MS) return this.#serve(held);
    if (held === undefined || now - held.fullAt > FULL_READ_AGAIN_MS) return await this.#fullPage(undefined, signal);
    return (await this.#incremental(held, signal)) ?? (await this.#fullPage(undefined, signal));
  }

  async #load(): Promise<void> {
    if (this.#loaded) return;
    this.#cache = await this.#deps.load().catch(() => undefined);
    this.#kept = this.#cache?.rows ?? [];
    this.#loaded = true;
  }

  /** One page of a read from the first page, or the first of one. The rows are kept only when the last page arrives. */
  async #fullPage(apiCursor: string | undefined, signal: AbortSignal): Promise<RegistryFindSourcePage> {
    if (apiCursor === undefined) this.#building = { rows: new Map(), began: this.#deps.now() };
    else await this.#deps.sleep(PAGE_GAP_MS, signal);
    const building = this.#building;
    if (building === undefined) throw new McpRegistryReadFailed('The read was interrupted; it starts again next time.');
    const page = await this.#fetch(mcpRegistryPageUrl(apiCursor === undefined ? {} : { cursor: apiCursor }), signal);
    const fresh: McpRegistryCachedRow[] = [];
    for (const change of page.changes)
      if (change.kind === 'row' && building.rows.size < this.#max) {
        building.rows.set(change.row[0], change.row);
        fresh.push(change.row);
      } else if (change.kind === 'gone') building.rows.delete(change.name);
    if (page.next !== undefined) {
      building.resume = page.next;
      return { entries: fresh.map(entryOf), next: `${FULL}${page.next}` };
    }
    this.#building = undefined;
    await this.#keep({
      since: new Date(building.began - OVERLAP_MS).toISOString(),
      fullAt: building.began,
      checkedAt: this.#deps.now(),
      rows: [...building.rows.values()],
    });
    return { entries: fresh.map(entryOf) };
  }

  /** What changed since the last read, merged into the kept rows; `undefined` when so much changed that a full read is cheaper. */
  async #incremental(held: McpRegistryCache, signal: AbortSignal): Promise<RegistryFindSourcePage | undefined> {
    const began = this.#deps.now();
    const rows = new Map(held.rows.map(row => [row[0], row] as const));
    let cursor: string | undefined;
    for (let pages = 1; ; pages += 1) {
      if (pages > MAX_CHANGE_PAGES) return undefined;
      if (cursor !== undefined) await this.#deps.sleep(PAGE_GAP_MS, signal);
      const page = await this.#fetch(
        mcpRegistryPageUrl({ since: held.since, ...(cursor === undefined ? {} : { cursor }) }),
        signal,
      );
      for (const change of page.changes)
        if (change.kind === 'gone') rows.delete(change.name);
        else if (rows.has(change.row[0]) || rows.size < this.#max) rows.set(change.row[0], change.row);
      cursor = page.next;
      if (cursor === undefined) break;
    }
    const next: McpRegistryCache = {
      since: new Date(began - OVERLAP_MS).toISOString(),
      fullAt: held.fullAt,
      checkedAt: this.#deps.now(),
      rows: [...rows.values()],
    };
    await this.#keep(next);
    return this.#serve(next);
  }

  async #keep(cache: McpRegistryCache): Promise<void> {
    this.#cache = cache;
    this.#kept = cache.rows;
    // A cache that cannot be written costs the next restart a full read; it never fails this one.
    await this.#deps.save(cache).catch(() => undefined);
  }

  #serve(cache: McpRegistryCache): RegistryFindSourcePage {
    this.#kept = cache.rows;
    return this.#keptSlice(0);
  }

  /** The rows a stopped first read already holds, handed to Find again, and then the read goes on from its page. */
  #heldSlice(from: number): RegistryFindSourcePage {
    const building = this.#building;
    if (building?.resume === undefined || !Number.isInteger(from) || from < 0)
      throw new McpRegistryReadFailed('The read was interrupted; it starts again next time.');
    const rows = [...building.rows.values()];
    const end = from + SERVE_SLICE;
    return {
      entries: rows.slice(from, end).map(entryOf),
      next: end < rows.length ? `${HELD}${String(end)}` : `${FULL}${building.resume}`,
    };
  }

  #keptSlice(from: number): RegistryFindSourcePage {
    if (!Number.isInteger(from) || from < 0)
      throw new McpRegistryReadFailed('The list was asked from a place it never gave.');
    const end = from + SERVE_SLICE;
    return {
      entries: this.#kept.slice(from, end).map(entryOf),
      ...(end < this.#kept.length ? { next: `${KEPT}${String(end)}` } : {}),
    };
  }

  async #fetch(url: string, signal: AbortSignal) {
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
      this.#notBefore = Math.max(this.#notBefore, this.#deps.now() + FAILED_WAIT_MS);
      throw new McpRegistryReadFailed('The MCP Registry could not be reached.');
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      const wait = retryAfterMs(response.headers.get('retry-after'), this.#deps.now());
      if (response.status === 429 || response.status === 503 || wait !== undefined)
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
