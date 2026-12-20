import type { Clock } from '@ferretry/kernel/contract';
import {
  type PackageEntry,
  PackageEntrySchema,
  SEARCH_LIMIT_DEFAULT,
  type ToolSearchAnswer,
  type ToolSearchQuery,
} from '../../contract/index.ts';

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);

/** One license as a word: `spdxId`, else `fullName`, else the string itself. */
function licenseWord(value: unknown): string | undefined {
  if (typeof value === 'string') return text(value);
  return isObject(value) ? (text(value['spdxId']) ?? text(value['fullName'])) : undefined;
}

/**
 * The channel's `packages.json` (`{ packages: { <attr>: { pname, version, meta } } }`) as compact entries. An entry that does
 * not check is dropped: one odd package does not hide the other 100 000. An empty list or one without a majority of valid
 * entries is rejected as a damaged catalog, before it can replace the last good copy.
 */
export function parsePackageList(raw: unknown): readonly PackageEntry[] | undefined {
  if (!isObject(raw) || !isObject(raw['packages'])) return undefined;
  const entries: PackageEntry[] = [];
  const packages = Object.entries(raw['packages']);
  for (const [attr, value] of packages) {
    if (!isObject(value)) continue;
    const meta = isObject(value['meta']) ? value['meta'] : {};
    const licenses = (Array.isArray(meta['license']) ? meta['license'] : [meta['license']])
      .map(licenseWord)
      .filter((word): word is string => word !== undefined);
    const platforms = Array.isArray(meta['platforms'])
      ? meta['platforms'].filter((system): system is string => typeof system === 'string')
      : [];
    const parsed = PackageEntrySchema.safeParse({
      attr,
      ...(text(value['version']) === undefined ? {} : { version: text(value['version']) }),
      ...(text(meta['description']) === undefined ? {} : { description: text(meta['description']) }),
      ...(licenses.length === 0 ? {} : { license: licenses.join(', ') }),
      ...(text(meta['homepage']) === undefined ? {} : { homepage: text(meta['homepage']) }),
      ...(platforms.length === 0 ? {} : { platforms }),
    });
    if (parsed.success) entries.push(parsed.data);
  }
  return entries.length * 2 > packages.length ? entries : undefined;
}

/** Lower is better: the attribute is the word, starts with it, holds it, or only the description does. `undefined`: no match. */
function rank(entry: PackageEntry, word: string): number | undefined {
  const attr = entry.attr.toLowerCase();
  if (attr === word) return 0;
  if (attr.startsWith(word)) return 1;
  if (attr.includes(word)) return 2;
  return entry.description?.toLowerCase().includes(word) === true ? 3 : undefined;
}

/** The entries that hold every word of the query, best first (ties: shorter attribute, then alphabetical). Pure. */
// read-scoped: none — public Nix package names and descriptions; no secret value is ever read or shown
export function searchEntries(
  entries: readonly PackageEntry[],
  query: ToolSearchQuery,
): { readonly total: number; readonly results: readonly PackageEntry[] } {
  const words = query.q
    .toLowerCase()
    .split(/\s+/u)
    .filter(word => word !== '');
  const ranked: { readonly entry: PackageEntry; readonly score: number }[] = [];
  for (const entry of entries) {
    if (query.system !== undefined && entry.platforms !== undefined && !entry.platforms.includes(query.system))
      continue;
    let score = 0;
    for (const word of words) {
      const at = rank(entry, word);
      if (at === undefined) {
        score = -1;
        break;
      }
      score += at;
    }
    if (score >= 0) ranked.push({ entry, score });
  }
  ranked.sort(
    (left, right) =>
      left.score - right.score ||
      left.entry.attr.length - right.entry.attr.length ||
      left.entry.attr.localeCompare(right.entry.attr),
  );
  return {
    total: ranked.length,
    results: ranked.slice(0, query.limit ?? SEARCH_LIMIT_DEFAULT).map(item => item.entry),
  };
}

/** Where the channel's current revision and its package list come from. The ONLY network this feature uses. */
export interface PackageListSource {
  /** Resolves one immutable release and reads its revision. Throws when it cannot be read. */
  pin(): Promise<string>;
  /** The package list from the release resolved by pin(), decoded to JSON. Throws when it cannot be read. */
  list(): Promise<unknown>;
}

/** The list as this machine keeps it, one copy per pin. */
export interface PackageListStore {
  read(pin: string): Promise<readonly PackageEntry[] | undefined>;
  /** Keeps this pin's list and drops every other pin's. */
  write(pin: string, entries: readonly PackageEntry[]): Promise<void>;
  /** The pin of the copy kept, when one is. */
  held(): Promise<string | undefined>;
}

export interface PackageSearchDeps {
  readonly source: PackageListSource;
  readonly store: PackageListStore;
  readonly clock: Pick<Clock, 'nowMs'>;
  /** How long the pin is trusted before the channel is asked again, in milliseconds. */
  readonly pinTtlMs: number;
}

/**
 * The search. The list is read ONCE PER PIN: asked of the channel when the pin moved (never more often than `pinTtlMs`), else
 * from this machine's copy, else — offline — the copy that is kept, with the pin it stands for. Concurrent searches share one read.
 */
export class PackageSearch {
  #index: { readonly pin: string; readonly entries: readonly PackageEntry[] } | undefined;
  #checkedAt = Number.NEGATIVE_INFINITY;
  #loading:
    | Promise<
        | { readonly pin: string; readonly entries: readonly PackageEntry[]; readonly from: 'fetched' | 'stored' }
        | string
      >
    | undefined;

  constructor(private readonly deps: PackageSearchDeps) {}

  // read-scoped: none — public Nix package names and descriptions; no secret value is ever read or shown
  async search(query: ToolSearchQuery): Promise<ToolSearchAnswer> {
    const loaded = await this.#load();
    if (typeof loaded === 'string') return { unavailable: loaded };
    const { total, results } = searchEntries(loaded.entries, query);
    return { pin: loaded.pin, total, results: [...results], from: loaded.from };
  }

  /** The one entry with exactly this attribute in the pinned list, and the revision the list stands for. */
  // read-scoped: none — public Nix package names and descriptions; no secret value is ever read or shown
  async entry(
    attr: string,
  ): Promise<{ readonly pin: string; readonly entry?: PackageEntry } | { readonly unavailable: string }> {
    const loaded = await this.#load();
    if (typeof loaded === 'string') return { unavailable: loaded };
    const entry = loaded.entries.find(candidate => candidate.attr === attr);
    return { pin: loaded.pin, ...(entry === undefined ? {} : { entry }) };
  }

  async #load() {
    if (this.#index !== undefined && this.deps.clock.nowMs() - this.#checkedAt < this.deps.pinTtlMs)
      return { ...this.#index, from: 'stored' as const };
    this.#loading ??= this.#read().finally(() => {
      this.#loading = undefined;
    });
    return await this.#loading;
  }

  async #read() {
    let pin: string | undefined;
    try {
      pin = await this.deps.source.pin();
    } catch {
      pin = undefined;
    }
    if (pin === undefined) return await this.#offline();
    this.#checkedAt = this.deps.clock.nowMs();
    if (this.#index?.pin === pin) return { ...this.#index, from: 'stored' as const };
    const kept = await this.deps.store.read(pin);
    if (kept !== undefined) return this.#remember(pin, kept, 'stored');
    try {
      const entries = parsePackageList(await this.deps.source.list());
      if (entries === undefined)
        return await this.#offline('the Nix channel’s package list was not in the form this version reads');
      await this.deps.store.write(pin, entries);
      return this.#remember(pin, entries, 'fetched');
    } catch {
      return await this.#offline();
    }
  }

  async #offline(
    reason = 'could not reach the Nix channel and no package list is kept on this machine; try again when online',
  ) {
    if (this.#index !== undefined) return { ...this.#index, from: 'stored' as const };
    const held = await this.deps.store.held();
    const kept = held === undefined ? undefined : await this.deps.store.read(held);
    if (held !== undefined && kept !== undefined) return this.#remember(held, kept, 'stored');
    return reason;
  }

  #remember(pin: string, entries: readonly PackageEntry[], from: 'fetched' | 'stored') {
    this.#index = { pin, entries };
    return { pin, entries, from };
  }
}
