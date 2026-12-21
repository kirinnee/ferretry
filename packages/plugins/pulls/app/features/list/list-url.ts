/**
 * WHAT THE ADDRESS SAYS ABOUT A PR LIST: the project it is narrowed to (`?project=<id>`) and the filter it shows
 * (`?filter=mine|review|failing|all`). Both are read from the CURRENT address on every draw and written back to it, never
 * seeded once into a screen's own state: the list on the screen is the list in the address, so a link, Back and a reload
 * all agree. Other parameters (the project page's `?tab=prs`) are kept as they are.
 */
import { FILTERS, type Filter } from './model.ts';

export interface ListScope {
  readonly project?: string;
  readonly filter?: Filter;
}

const isFilter = (value: string | null): value is Filter => FILTERS.some(each => each === value);

export const readScope = (search: string): ListScope => {
  const params = new URLSearchParams(search);
  const project = params.get('project');
  const filter = params.get('filter');
  return {
    ...(project === null || project === '' ? {} : { project }),
    ...(isFilter(filter) ? { filter } : {}),
  };
};

/** The address after `changes` (a key set to `undefined` is cleared), on the same path and with every other parameter kept. */
export const withScope = (
  pathname: string,
  search: string,
  changes: { readonly project?: string | undefined; readonly filter?: Filter | undefined },
): string => {
  const params = new URLSearchParams(search);
  for (const key of ['project', 'filter'] as const) {
    if (!(key in changes)) continue;
    const value = changes[key];
    if (value === undefined) params.delete(key);
    else params.set(key, value);
  }
  const text = params.toString();
  return text === '' ? pathname : `${pathname}?${text}`;
};

/** The page address as the browser holds it right now. */
export const currentAddress = (): { readonly pathname: string; readonly search: string } => ({
  pathname: globalThis.location?.pathname ?? '/',
  search: globalThis.location?.search ?? '',
});

/**
 * A SECTION OF THE PRs TAB THE ADDRESS NAMES (`?section=releases|issues`, from More's links): the section scrolls itself into
 * view once, when it first draws. The ref callbacks are made once, so a re-draw of the section never scrolls it again.
 */
const landing = (name: 'releases' | 'issues') => (node: HTMLElement | null) => {
  if (node !== null && new URLSearchParams(currentAddress().search).get('section') === name)
    node.scrollIntoView?.({ block: 'start' });
};
export const landOnReleases = landing('releases');
export const landOnIssues = landing('issues');
