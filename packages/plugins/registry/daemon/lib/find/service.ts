/**
 * FIND: one search over many lists. A search reads the index and nothing else, so it never calls a list and no list can
 * hold it up. The lists are read behind it:
 *
 * - this machine's OWN (the person's registries and what they downloaded) is cheap and local, so a search after a change
 *   waits a moment for it, and no longer;
 * - a PUBLIC list is its own plugin, read in the background on its own, one read of it at a time.
 */
import type { Cancel } from '@ferretry/kernel/contract';
import {
  REGISTRY_FIND_MAX_LISTS,
  RegistryFindItemSchema,
  type RegistryFindOpen,
  type RegistryFindOpened,
  RegistryFindOpenSchema,
  type RegistryFindAnswer,
  type RegistryFindItem,
  type RegistryFindList,
  type RegistryFindQuery,
} from '../../../contract/find.ts';
import { decodeFindCursor, encodeFindCursor } from './cursor.ts';
import type { FindIndex, FindInstalledFact, FindRowFound, FindSearch, FindStoredList } from './port.ts';
import { FIND_READ_LIMITS, type FindListSource, type FindReadLimits, readFindList } from './read-list.ts';
import { cleanLine, fold } from './text.ts';

/** This machine's own lists and what is installed here, read together. */
export interface FindOwnLists {
  readonly sources: readonly FindListSource[];
  readonly installed: readonly FindInstalledFact[];
}

export interface FindServiceDeps {
  readonly index: FindIndex;
  readonly own: () => Promise<FindOwnLists>;
  /** The public lists whose plugins are on right now. */
  readonly lists: () => readonly FindListSource[];
  /** Live installation records, independent of list refreshes. */
  readonly installed?: () => Promise<readonly FindInstalledFact[]>;
  readonly now: () => number;
  readonly after: (ms: number, run: () => void) => Cancel;
  readonly limits?: FindReadLimits;
}

/** The longest a search waits for this machine's own lists to be read again. */
export const FIND_OWN_WAIT_MS = 250;
/** A public list last read longer ago than this is called late. */
export const FIND_LATE_AFTER_MS = 3 * 60 * 60_000;

/** The cursor was not issued by this search, or the index has been built again since. */
export class FindCursorRefused extends Error {
  constructor() {
    super('the cursor is not one this search issued; start from the first page');
    this.name = 'FindCursorRefused';
  }
}

/** Whether `offered` is newer than `held`: registry versions are numbers, a public list's are only told apart. */
const newer = (offered: string, held: string): boolean => {
  const [a, b] = [Number(offered), Number(held)];
  return Number.isInteger(a) && Number.isInteger(b) ? a > b : offered !== held;
};

const itemOf = (hit: FindRowFound['hit']): RegistryFindItem => ({
  id: hit.id,
  kind: hit.kind,
  name: hit.name,
  ...(hit.summary === undefined ? {} : { summary: hit.summary }),
  ...(hit.version === undefined ? {} : { version: hit.version }),
  list: hit.list,
  signed: hit.list.type !== 'public',
  installed: hit.installed,
  update: hit.version !== undefined && hit.installedVersion !== undefined && newer(hit.version, hit.installedVersion),
  screens: hit.screens,
});

/** Where a row opens: a public list's by list and key, a registry's by the reference an install is made from. */
const openOf = ({ hit, key, publisher }: FindRowFound): RegistryFindOpen | undefined => {
  const sheet =
    hit.list.type === 'public'
      ? { sheet: 'public-item', list: hit.list.id, key }
      : {
          sheet: 'shared-item',
          publisher,
          registryId: hit.list.id,
          itemId: key,
          ...(hit.version === undefined ? {} : { version: Number(hit.version) }),
        };
  // A reference that is not whole is nothing to open, never half of one.
  return RegistryFindOpenSchema.safeParse(sheet).data;
};

export class RegistryFindService {
  readonly #deps: FindServiceDeps;
  /** The public lists being read: a list still answering is not asked twice. */
  readonly #reading = new Map<string, { readonly read: Promise<void>; readonly stop: AbortController }>();
  /** Includes a cancelled source until its last index operation has settled. */
  readonly #tasks = new Set<Promise<void>>();
  #own: Promise<void> | undefined;
  /** This machine's own lists have changed since they were last read. */
  #stale = true;
  #version = 0;
  #prepared = -1;
  #preparing: Promise<void> | undefined;
  #sources: readonly FindListSource[] = [];
  #ownKnown = false;
  readonly #stop = new AbortController();
  readonly #issued = new Set<string>();
  #public: Promise<void> | undefined;
  /** The public lists as they were when last read, so one turned on or off is noticed by the next search. */
  #listed: string | undefined;

  constructor(deps: FindServiceDeps) {
    this.#deps = deps;
  }

  /** A registry or an install changed. */
  changed(): void {
    this.#version += 1;
    this.#stale = true;
  }

  /** The index is empty again (its file was damaged and removed): read everything into the new one. */
  async rebuilt(): Promise<void> {
    this.changed();
    this.#listed = undefined;
    await this.refresh();
  }

  /** Reads every list again. One list that is slow or broken holds up no other. */
  async refresh(): Promise<void> {
    if (this.#stop.signal.aborted) return;
    this.changed();
    // Public readiness is independent of every private read.
    await Promise.all([this.#readPublic(), this.#readOwn()]);
    await this.#sweep();
  }

  /** Starts list I/O outside the kernel job lane; shutdown cancels and joins it. */
  start(signal?: AbortSignal, sourcesOnly = false): void {
    if (sourcesOnly && this.#listed === this.#publicIds()) return;
    const abort = () => this.#stop.abort();
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    void (sourcesOnly ? this.#readPublic() : this.refresh())
      .catch(() => undefined)
      .finally(() => signal?.removeEventListener('abort', abort));
  }

  async close(): Promise<void> {
    this.#stop.abort();
    await Promise.allSettled([this.#own, this.#public, this.#preparing, ...this.#tasks]);
  }

  // read-scoped: none — a list's public text and the names this machine already publishes (registries refuse a written-out credential).
  async search(query: RegistryFindQuery, includeYours: boolean): Promise<RegistryFindAnswer> {
    const search: FindSearch = {
      q: fold(cleanLine(query.q, query.q?.length ?? 0) ?? ''),
      ...(query.kind === undefined ? {} : { kind: query.kind }),
      ...(query.list === undefined ? {} : { list: query.list }),
      installedOnly: query.installed === 'true',
      includeYours,
      sources: this.#publicLists().map(list => list.source ?? list.id),
      limit: query.limit,
    };
    const after = query.cursor === undefined ? undefined : decodeFindCursor(search, query.cursor);
    if (query.cursor !== undefined && (after === undefined || !this.#issued.has(query.cursor)))
      throw new FindCursorRefused();
    await this.#catchUp(includeYours);
    const found = await this.#deps.index.search(after === undefined ? search : { ...search, after });
    if (found.stale) throw new FindCursorRefused();
    const last = found.hits.at(-1);
    const next =
      found.more && last !== undefined ? encodeFindCursor(search, { ...last.at, epoch: found.epoch }) : undefined;
    if (next !== undefined) {
      this.#issued.add(next);
      if (this.#issued.size > 1024) this.#issued.delete(this.#issued.values().next().value as string);
    }
    return {
      // A row the schema refuses is never served: the file is a cache, not a source of truth.
      items: found.hits.map(itemOf).filter(item => RegistryFindItemSchema.safeParse(item).success),
      ...(next === undefined ? {} : { next }),
      lists: found.lists
        .filter(list => includeYours || list.type !== 'yours')
        .slice(0, REGISTRY_FIND_MAX_LISTS)
        .map(list => this.#listOf(list)),
      indexing: !found.built,
    };
  }

  /** One row and where it opens; undefined when the index does not have it, or the caller may not see it. */
  async open(id: string, includeYours: boolean): Promise<RegistryFindOpened | undefined> {
    await this.#catchUp(includeYours);
    const found = await this.#deps.index.row(
      id,
      includeYours,
      this.#publicLists().map(list => list.source ?? list.id),
    );
    if (found === undefined || (!includeYours && found.hit.list.type === 'yours')) return undefined;
    const item = RegistryFindItemSchema.safeParse(itemOf(found.hit)).data;
    if (item === undefined) return undefined;
    const open = openOf(found);
    return { item, ...(open === undefined ? {} : { open }) };
  }

  /** Starts what is owed behind a search: waits briefly for this machine's own lists, and never for a public one. */
  async #catchUp(includeYours: boolean): Promise<void> {
    if (this.#listed !== this.#publicIds()) void this.#readPublic().catch(() => undefined);
    // Query-time joins use these facts even when a list is still being replaced.
    if (this.#deps.installed !== undefined) await this.#deps.index.setInstalled(await this.#deps.installed());
    if (!includeYours) return;
    // Discovery and install facts must not queue behind an older list read.
    const work = this.#prepare()
      .then(async () => await this.#readOwn())
      .catch(() => undefined);
    let cancel: Cancel = () => undefined;
    const waited = new Promise<void>(resolve => {
      cancel = this.#deps.after(FIND_OWN_WAIT_MS, resolve);
    });
    try {
      await Promise.race([work, waited]);
    } finally {
      cancel();
    }
  }

  #prepare(): Promise<void> {
    if (this.#preparing !== undefined) return this.#preparing;
    if (this.#prepared === this.#version || this.#stop.signal.aborted) return Promise.resolve();
    const version = this.#version;
    this.#preparing = this.#deps
      .own()
      .then(async ({ sources, installed }) => {
        this.#sources = sources;
        this.#ownKnown = true;
        if (this.#deps.installed === undefined) await this.#deps.index.setInstalled(installed);
        await this.#admit();
        this.#prepared = version;
      })
      .finally(() => {
        this.#preparing = undefined;
      });
    return this.#preparing;
  }

  #readOwn(): Promise<void> {
    if (this.#own !== undefined)
      return this.#own.then(
        async () => await (this.#stale && !this.#stop.signal.aborted ? this.#readOwn() : undefined),
      );
    if (!this.#stale || this.#stop.signal.aborted) return Promise.resolve();
    this.#stale = false;
    const pass = async (): Promise<void> => {
      await this.#prepare();
      await Promise.all(
        this.#admitted()
          .filter(list => list.type !== 'public')
          .map(list => this.#read(list)),
      );
      await this.#deps.index.built();
      await this.#sweep();
    };
    const running = pass()
      .catch(() => {
        this.#stale = true;
      })
      .finally(() => {
        this.#own = undefined;
      });
    this.#own = running;
    return running;
  }

  #readPublic(): Promise<void> {
    this.#listed = this.#publicIds();
    const pass = async () => {
      await this.#admit();
      await Promise.all(this.#publicLists().map(list => this.#read(list)));
      await this.#deps.index.built(false);
      await this.#sweep();
    };
    const running = pass();
    this.#public = running;
    return running;
  }

  #read(list: FindListSource): Promise<void> {
    const id = list.source ?? list.id;
    const running = this.#reading.get(id);
    if (running !== undefined && !running.stop.signal.aborted) return running.read;
    const stop = new AbortController();
    const signal = AbortSignal.any([this.#stop.signal, stop.signal]);
    const read = readFindList(list, this.#ports(), this.#limits(), signal)
      .catch(() => undefined)
      .finally(async () => {
        if (this.#reading.get(id)?.read === read) this.#reading.delete(id);
        try {
          await this.#sweep();
        } finally {
          this.#tasks.delete(read);
        }
      });
    this.#tasks.add(read);
    this.#reading.set(id, { read, stop });
    return read;
  }

  #publicIds(): string {
    return JSON.stringify(this.#publicLists().map(list => list.source ?? list.id));
  }

  #publicLists(): readonly FindListSource[] {
    return this.#deps
      .lists()
      .filter(list => {
        try {
          return list.active?.() ?? true;
        } catch {
          return false;
        }
      })
      .slice(0, REGISTRY_FIND_MAX_LISTS);
  }

  #admitted(): readonly FindListSource[] {
    // Public lists cannot be displaced by private lists a caller cannot see.
    return [...this.#publicLists(), ...this.#sources].slice(0, REGISTRY_FIND_MAX_LISTS);
  }

  async #admit(): Promise<void> {
    const admitted = this.#admitted().map(list => list.source ?? list.id);
    for (const [id, reading] of this.#reading) if (!admitted.includes(id)) reading.stop.abort();
    await this.#deps.index.retain(admitted, this.#ownKnown);
    await this.#sweep();
  }

  async #sweep(): Promise<void> {
    while (!this.#stop.signal.aborted && (await this.#deps.index.sweep()));
  }

  #ports() {
    return { index: this.#deps.index, now: this.#deps.now, after: this.#deps.after };
  }

  #limits(): FindReadLimits {
    return this.#deps.limits ?? FIND_READ_LIMITS;
  }

  #listOf(list: FindStoredList): RegistryFindList {
    const head = { id: list.id, name: list.name, type: list.type };
    const read = list.readAt === undefined ? {} : { readAt: list.readAt };
    const note = list.note === undefined ? {} : { note: list.note };
    if (list.state === 'failed') return { ...head, state: 'failed', ...read, ...note };
    if (list.state === 'reading')
      return { ...head, state: 'late', note: 'It is being read for the first time.', ...note };
    const old =
      list.type === 'public' &&
      list.readAt !== undefined &&
      this.#deps.now() - Date.parse(list.readAt) > FIND_LATE_AFTER_MS;
    return { ...head, state: old ? 'late' : 'ready', ...read, ...note };
  }
}
