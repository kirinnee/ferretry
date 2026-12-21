/**
 * The address of the Find page and what rides on it: the search, the kind, the list and the "Downloaded" switch, and
 * nothing else. A refresh, Back and a shared link all land on the same search, because the address IS the filter.
 *
 * Reading never throws: a word this page does not know (a kind that is not one, a list id that is not shaped like one, a
 * switch that is not on) is ignored, so a mangled or hand-edited link opens the unfiltered page, never a broken one.
 */

import { REGISTRY_FIND_QUERY_MAX_LENGTH, RegistryFindListIdSchema } from '../../contract/index.ts';
import { EMPTY_FILTER, type FindFilter, KIND_CHIPS, type KindFilter } from '../features/find/find-model.ts';

const KINDS: ReadonlySet<string> = new Set(KIND_CHIPS.map(chip => chip.key));

const isKind = (value: string): value is KindFilter => value !== 'all' && KINDS.has(value);

/** The filter an address names. */
export function readFindAddress(search: string): FindFilter {
  const query = new URLSearchParams(search);
  const q = (query.get('q') ?? '').slice(0, REGISTRY_FIND_QUERY_MAX_LENGTH);
  const kind = query.get('kind') ?? '';
  const list = query.get('list') ?? '';
  return {
    q,
    kind: isKind(kind) ? kind : EMPTY_FILTER.kind,
    list: list !== 'all' && RegistryFindListIdSchema.safeParse(list).success ? list : EMPTY_FILTER.list,
    downloaded: query.get('downloaded') === 'true',
  };
}

/** The address of `filter` on `pathname`: only what narrows the search is written, so an empty filter is the bare path. */
export function findAddressOf(pathname: string, filter: FindFilter): string {
  const query = new URLSearchParams();
  if (filter.q !== '') query.set('q', filter.q);
  if (filter.kind !== 'all') query.set('kind', filter.kind);
  if (filter.list !== 'all') query.set('list', filter.list);
  if (filter.downloaded) query.set('downloaded', 'true');
  const text = query.toString();
  return text === '' ? pathname : `${pathname}?${text}`;
}

/** How a change reaches the address: typing replaces the entry it is on, picking a filter adds one (so Back undoes the pick). */
export type FindAddressChange = 'replace' | 'push';

/** What the Find page holds of its address: the filter it names, and how to write a new one. */
export interface FindAddress {
  readonly filter: FindFilter;
  readonly change: (next: FindFilter, how: FindAddressChange) => void;
}
