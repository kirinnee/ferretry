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
  readonly #reading = new Map<string, Promise<void>>();
  #own: Promise<void> | undefined;
  /** This machine's own lists have changed since they were last read. */
  #stale = true;
  /** The public lists as they were when last read, so one turned on or off is noticed by the next search. */
  #listed: string | undefined;

  constructor(deps: FindServiceDeps) {
    this.#deps = deps;
  }

  /** A registry or an install changed. */
  changed(): void {
    this.#stale = true;
  }

  /** The index is empty again (its file was damaged and removed): read everything into the new one. */
  async rebuilt(): Promise<void> {
    this.#stale = true;
    await this.refresh();
  }

  /** Reads every list again. One list that is slow or broken holds up no other. */
  async refresh(): Promise<void> {
    this.#listed = this.#publicIds();
    this.#stale = true;
    await this.#readOwn();
    await Promise.all(this.#publicLists().map(async list => await this.#read(list)));
    while (await this.#deps.index.sweep());
  }

  // read-scoped: none — a list's public text and the names this machine already publishes (registries refuse a written-out credential).
  async search(query: RegistryFindQuery, includeYours: boolean): Promise<RegistryFindAnswer> {
    const search: FindSearch = {
      q: fold(cleanLine(query.q, query.q?.length ?? 0) ?? ''),
      ...(query.kind === undefined ? {} : { kind: query.kind }),
      ...(query.list === undefined ? {} : { list: query.list }),
      installedOnly: query.installed === 'true',
      includeYours,
      limit: query.limit,
    };
    const after = query.cursor === undefined ? undefined : decodeFindCursor(search, query.cursor);
    if (query.cursor !== undefined && after === undefined) throw new FindCursorRefused();
    await this.#catchUp();
    const found = await this.#deps.index.search(after === undefined ? search : { ...search, after });
    if (found.stale) throw new FindCursorRefused();
    const last = found.hits.at(-1);
    return {
      // A row the schema refuses is never served: the file is a cache, not a source of truth.
      items: found.hits.map(itemOf).filter(item => RegistryFindItemSchema.safeParse(item).success),
      ...(found.more && last !== undefined
        ? { next: encodeFindCursor(search, { ...last.at, epoch: found.epoch }) }
        : {}),
      lists: found.lists
        .filter(list => includeYours || list.type !== 'yours')
        .slice(0, REGISTRY_FIND_MAX_LISTS)
        .map(list => this.#listOf(list)),
      indexing: !found.built,
    };
  }

  /** One row and where it opens; undefined when the index does not have it, or the caller may not see it. */
  async open(id: string, includeYours: boolean): Promise<RegistryFindOpened | undefined> {
    await this.#catchUp();
    const found = await this.#deps.index.row(id);
    if (found === undefined || (!includeYours && found.hit.list.type === 'yours')) return undefined;
    const item = RegistryFindItemSchema.safeParse(itemOf(found.hit)).data;
    if (item === undefined) return undefined;
    const open = openOf(found);
    return { item, ...(open === undefined ? {} : { open }) };
  }

  /** Starts what is owed behind a search: waits briefly for this machine's own lists, and never for a public one. */
  async #catchUp(): Promise<void> {
    if (this.#listed !== this.#publicIds()) void this.refresh().catch(() => undefined);
    let cancel: Cancel = () => undefined;
    const waited = new Promise<void>(resolve => {
      cancel = this.#deps.after(FIND_OWN_WAIT_MS, resolve);
    });
    await Promise.race([this.#readOwn(), waited]);
    cancel();
  }

  /** One pass over this machine's own lists, shared by everyone who asks while it runs. A failed one is owed again. */
  #readOwn(): Promise<void> {
    if (this.#own !== undefined) return this.#own.then(async () => await (this.#stale ? this.#readOwn() : undefined));
    if (!this.#stale) return Promise.resolve();
    this.#stale = false;
    const pass = async (): Promise<void> => {
      const { sources, installed } = await this.#deps.own();
      const known = [...sources, ...this.#publicLists()].slice(0, REGISTRY_FIND_MAX_LISTS);
      await this.#deps.index.retain(known.map(list => list.id));
      await this.#deps.index.setInstalled(installed);
      for (const source of sources) await readFindList(source, this.#ports(), this.#limits());
      await this.#deps.index.built();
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

  #read(list: FindListSource): Promise<void> {
    const running = this.#reading.get(list.id);
    if (running !== undefined) return running;
    const read = readFindList(list, this.#ports(), this.#limits())
      .catch(() => undefined)
      .finally(() => this.#reading.delete(list.id));
    this.#reading.set(list.id, read);
    return read;
  }

  #publicIds(): string {
    return this.#publicLists()
      .map(list => list.id)
      .join(' ');
  }

  #publicLists(): readonly FindListSource[] {
    return this.#deps.lists().slice(0, REGISTRY_FIND_MAX_LISTS);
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
