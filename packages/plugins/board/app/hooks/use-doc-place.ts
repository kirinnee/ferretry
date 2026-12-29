/**
 * WHICH PAGE OF A DOCUMENT IS OPEN. On a screen of its own the page stands in the address (`?tab=design&page=rain`: which tab the document is,
 * and its page), so a reload, a link and the
 * browser's Back keep it, and the shell puts the scroll back as it does for every page. Beside a chat or inside an item the address names
 * something else: there the page is held here, with the way back that the address would have given (`before`, `back`).
 */
import { useOptionalRouter } from '@ferretry/app';
import { standsOnBackEntry } from '@ferretry/app/ui';
import { useCallback, useState } from 'react';

const PARAM = 'page';
const TAB = 'tab';
/** The tab of a task's page that holds its design. */
const DESIGN_TAB = 'design';

export interface DocPlace {
  /** The open page; undefined: the document's first. */
  readonly page: string | undefined;
  readonly open: (id: string) => void;
  /** The way back to the page before this one, where the address does not remember it. `page` undefined: the document's first. */
  readonly before?: { readonly page: string | undefined; readonly back: () => void };
}

/** An address that opens `page` of the document shown at `path` with `search`. */
const withPage = (path: string, search: string, page: string): string => {
  const query = new URLSearchParams(search);
  query.set(TAB, DESIGN_TAB);
  query.set(PARAM, page);
  return `${path}?${query.toString()}`;
};

/** `inAddress`: the document has the screen to itself. */
export const useDocPlace = (inAddress: boolean): DocPlace => {
  const router = useOptionalRouter();
  const [trail, setTrail] = useState<readonly string[]>([]);
  const addressed = inAddress && router !== null;
  const navigate = router?.navigate;
  const open = useCallback(
    (id: string): void => {
      if (!addressed || navigate === undefined) {
        setTrail(steps => [...steps, id]);
        return;
      }
      const go = (): void => {
        const { pathname, search } = globalThis.location;
        navigate(withPage(pathname, search, id));
      };
      // A page chosen in the list closes the list, and where the list had taken a step of the history that step is taken back first:
      // the new page is then the next step after the one that was read.
      if (standsOnBackEntry()) globalThis.addEventListener('popstate', go, { once: true });
      else go();
    },
    [addressed, navigate],
  );
  const back = useCallback((): void => setTrail(steps => steps.slice(0, -1)), []);
  if (addressed) return { page: new URLSearchParams(globalThis.location.search).get(PARAM) ?? undefined, open };
  return { page: trail.at(-1), open, ...(trail.length === 0 ? {} : { before: { page: trail.at(-2), back } }) };
};

/** The tab the address asks for on the page of a task (`?tab=spec`), and the way out of it when another tab is picked. */
export const useTabAsked = (ownPage: boolean): { readonly asked: string | undefined; readonly leave: () => void } => {
  const router = useOptionalRouter();
  const navigate = router?.navigate;
  const asked =
    ownPage && router !== null ? (new URLSearchParams(globalThis.location.search).get(TAB) ?? undefined) : undefined;
  const leave = useCallback((): void => {
    if (asked === undefined) return;
    const { pathname, search } = globalThis.location;
    const query = new URLSearchParams(search);
    query.delete(TAB);
    query.delete(PARAM);
    const rest = query.toString();
    navigate?.(rest === '' ? pathname : `${pathname}?${rest}`, { replace: true });
  }, [asked, navigate]);
  return { asked, leave };
};
