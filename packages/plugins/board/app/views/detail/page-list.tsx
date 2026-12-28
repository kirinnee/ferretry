/**
 * THE LIST OF A DOCUMENT'S PAGES: a search field, the pages under their groups with what is new or changed, and in place of them, while
 * something is searched, the places it stands in. One list for both widths: the column at the left and the panel behind the menu button.
 */
import { SidePaneSearch } from '@ferretry/app/ui';
import { type ReactNode, useMemo, useState } from 'react';
import { groupPages, MOST_HITS, type PageHit, searchPages } from '../../lib/doc-pages.ts';
import type { WorkDocumentPage } from './work-document.tsx';

/** What is said about a search: how far the pages are read, and how much was found. */
const searchWords = (query: string, hits: readonly PageHit[], read: number, all: number): string => {
  if (read < all) return `Searching ${read} of ${all} pages…`;
  if (hits.length === 0) return `Nothing here says “${query}”.`;
  if (hits.length === MOST_HITS) return `The first ${MOST_HITS} places`;
  return hits.length === 1 ? '1 place' : `${hits.length} places`;
};

export function PageList({
  pages,
  open,
  onOpen,
}: {
  readonly pages: readonly WorkDocumentPage[];
  /** The page on show. */
  readonly open: string | undefined;
  readonly onOpen: (page: string, heading?: { readonly id: string; readonly nth: number }) => void;
}): ReactNode {
  const [query, setQuery] = useState('');
  const asked = query.trim();
  const hits = useMemo(() => searchPages(pages, asked), [pages, asked]);
  const read = pages.filter(page => page.markdown !== undefined).length;
  return (
    <div className="fy-doc-list">
      <SidePaneSearch ariaLabel="Search in these pages" onChange={setQuery} placeholder="Search" value={query} />
      {asked === '' ? (
        groupPages(pages).map(group => (
          <div className="fy-work-doc__group" key={group.name ?? ''}>
            {group.name === undefined ? null : <span className="fy-work-doc__group-name">{group.name}</span>}
            {group.pages.map(page => (
              <button
                aria-current={page.id === open ? 'page' : undefined}
                className="fy-work-doc__page"
                data-page={page.id}
                key={page.id}
                onClick={() => onOpen(page.id)}
                type="button"
              >
                {page.title}
                {page.mark === undefined ? null : <span className="fy-work-doc__mark">{page.mark}</span>}
              </button>
            ))}
          </div>
        ))
      ) : (
        <>
          <p className="fy-doc-list__said" role="status">
            {searchWords(asked, hits, read, pages.length)}
          </p>
          {hits.map((hit, index) => (
            <button
              className="fy-doc-hit"
              data-hit={hit.page}
              // biome-ignore lint/suspicious/noArrayIndexKey: a place has no name of its own, and the list is drawn anew for each search
              key={index}
              onClick={() => onOpen(hit.page, hit.heading)}
              type="button"
            >
              <span className="fy-doc-hit__where">
                {hit.title}
                {hit.heading === undefined ? null : <span className="fy-doc-hit__heading">{hit.heading.id}</span>}
              </span>
              {hit.line === undefined ? null : (
                <span className="fy-doc-hit__line">
                  {hit.line.before}
                  <mark>{hit.line.found}</mark>
                  {hit.line.after}
                </span>
              )}
            </button>
          ))}
        </>
      )}
    </div>
  );
}
