/**
 * THE LIST'S SEARCH AND FILTERS (W3-1 part 2), after the sidebar of the password managers this is modelled on (1Password:
 * a search bar on top; All items, Favorites, Tags, Archive): a search box, a view (All, Favourites, Archived) and the
 * tags in use. The search reads names, labels, tags, kinds and hosts only, never a value.
 */
import { ContextFilterChips } from '@ferretry/app/ui';
import { type ReactNode } from 'react';
import { type ListFilter, type ListView, listCounts } from '../../lib/account-organise.ts';
import type { AccountList } from '../../../contract/routes/index.ts';
import { Search } from '../../shell.tsx';
import { INPUT } from './accounts-parts.tsx';

export function AccountsToolbar({
  list,
  filter,
  onChange,
}: {
  readonly list: AccountList;
  readonly filter: ListFilter;
  readonly onChange: (next: ListFilter) => void;
}): ReactNode {
  const counts = listCounts(list);
  return (
    <div className="flex min-w-0 flex-col gap-2" data-accounts-toolbar="">
      <label className="relative flex min-w-0 items-center">
        <span className="sr-only">Search accounts</span>
        <Search aria-hidden="true" className="pointer-events-none absolute left-2 text-faint" size={16} />
        <input
          autoComplete="off"
          className={`${INPUT} !pl-8`}
          data-accounts-search=""
          onChange={event => onChange({ ...filter, query: event.target.value })}
          placeholder="Search names, tags and sites"
          spellCheck={false}
          type="search"
          value={filter.query}
        />
      </label>
      <ContextFilterChips<ListView>
        chips={[
          { key: 'all', label: 'All', count: counts.all },
          { key: 'favourites', label: 'Favourites', count: counts.favourites },
          { key: 'archived', label: 'Archived', count: counts.archived },
        ]}
        label="Show accounts"
        onChange={view => onChange({ ...filter, view })}
        value={filter.view}
      />
      {counts.tags.length === 0 ? null : (
        <ContextFilterChips<string>
          chips={[
            { key: '', label: 'Any tag', count: counts.all },
            ...counts.tags.map(each => ({ key: each.tag, label: each.tag, count: each.count })),
          ]}
          label="Filter by tag"
          onChange={tag => onChange({ ...filter, tag: tag === '' ? undefined : tag })}
          value={filter.tag ?? ''}
        />
      )}
    </div>
  );
}
