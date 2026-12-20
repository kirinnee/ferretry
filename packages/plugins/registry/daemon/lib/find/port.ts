/**
 * The search index as the domain sees it. {@link FindStore} is what the index DOES (synchronous, over SQLite, on its own
 * worker); {@link FindIndex} is the same operations as the daemon's main thread calls them.
 */
import type { RegistryFindEntry, RegistryFindListType } from '../../../contract/find.ts';

export interface FindListHead {
  readonly id: string;
  readonly source?: string;
  readonly name: string;
  readonly type: RegistryFindListType;
  /** The daemon that signed a registry's items. A public list has none. */
  readonly publisher?: string;
}

export interface FindStoredList extends FindListHead {
  /** `reading`: no read has finished yet. `failed`: the last one did not work (older rows stay). */
  readonly state: 'ready' | 'reading' | 'failed';
  readonly readAt?: string;
  readonly note?: string;
}

/** One cleaned row of a list, ready to store. */
export interface FindIndexRow extends RegistryFindEntry {
  readonly screens: boolean;
  /** What an install record is matched by. */
  readonly match: string;
}

/** What is installed here, by the same `match`. */
export interface FindInstalledFact {
  readonly match: string;
  readonly version: string;
}

/** Where a page stopped: downloaded first, then exact name, starts-with, text; inside each, by short name then id. */
export interface FindPosition {
  readonly group: number;
  readonly tier: number;
  readonly sort: string;
  readonly id: string;
}

export interface FindSearch {
  /** Active hook identities, re-applied on every query. Absent only for direct storage callers. */
  readonly sources?: readonly string[];
  /** Folded and cleaned; empty lists everything. */
  readonly q: string;
  readonly kind?: RegistryFindEntry['kind'];
  readonly list?: string;
  readonly installedOnly: boolean;
  /** This machine's own registries are shown only to a caller who may read them. */
  readonly includeYours: boolean;
  readonly limit: number;
  readonly after?: FindPosition & { readonly epoch: string };
}

export interface FindHit {
  readonly id: string;
  readonly kind: RegistryFindEntry['kind'];
  readonly name: string;
  readonly summary?: string;
  readonly version?: string;
  readonly screens: boolean;
  readonly list: FindListHead;
  readonly installed: boolean;
  readonly installedVersion?: string;
  readonly at: FindPosition;
}

/** One row by its id, with what says where it opens. */
export interface FindRowFound {
  readonly hit: Omit<FindHit, 'at'>;
  readonly key: string;
  readonly publisher?: string;
}

type FindResult =
  /** The cursor was issued by an index that has since been rebuilt. */
  | { readonly stale: true }
  | {
      readonly stale: false;
      readonly hits: readonly FindHit[];
      readonly more: boolean;
      readonly lists: readonly FindStoredList[];
      /** Names this copy of the index: a rebuild changes it. */
      readonly epoch: string;
      /** A full pass over every list has finished since this copy was made. */
      readonly built: boolean;
    };

export interface FindStore {
  search(search: FindSearch): FindResult;
  row(id: string, includeYours?: boolean, sources?: readonly string[]): FindRowFound | undefined;
  /** Starts a new copy of a list beside the one being searched; answers its number. */
  begin(list: FindListHead): number;
  add(list: string, generation: number, rows: readonly FindIndexRow[]): void;
  /** The new copy replaces the old one. */
  commit(list: string, generation: number, readAt: string, note?: string): void;
  /** The new copy is dropped; the old one stays. */
  fail(list: string, note: string, generation?: number): void;
  /** Lists not named here are gone, rows and all. */
  retain(lists: readonly string[], ownKnown?: boolean): void;
  setInstalled(facts: readonly FindInstalledFact[]): void;
  /** A full pass has finished. */
  built(includeYours?: boolean): void;
  /** Deletes one bounded batch of replaced rows; `true` while more remain. */
  sweep(): boolean;
}

export type FindIndex = {
  readonly [Op in keyof FindStore]: (...args: Parameters<FindStore[Op]>) => Promise<ReturnType<FindStore[Op]>>;
};

/** The index did not answer: its worker died, was too slow, or its file was damaged and is being rebuilt. */
export class FindIndexUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FindIndexUnavailable';
  }
}
