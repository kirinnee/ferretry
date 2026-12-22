/**
 * A SECTION THAT FOLDS, and the page that remembers which ones are open or hidden.
 *
 * `<FoldPage page="usage-time">` holds the memory of one page on THIS device (not per ferret); every `<Fold id title summary>`
 * inside starts CLOSED and is remembered by its id. Closed, a section shows its title and one short line with its answer, and
 * its children are not mounted at all: nothing is drawn or read for them. `<FoldControls />` is the page's one "Open all /
 * Close all" and its "Show" menu, where a section can be taken off the page and put back. A live refresh of the data never
 * opens or closes anything: the memory is not in the data.
 *
 * Something that jumps into a section (a tapped call, a longest wait) calls `useFoldPage().reveal(id)` first: it is shown and
 * open before the jump looks for it.
 */
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  type FoldMemory,
  everyFoldHidden,
  hiddenFoldCount,
  isFoldHidden,
  isFoldOpen,
  openAllWords,
  showButtonWords,
  withAllFoldsOpen,
  withFoldHidden,
  withFoldOpen,
  withFoldRevealed,
  withNoFoldsHidden,
} from './fold-model.ts';
import { foldStore } from './fold-store.ts';
import { cn } from './lib/class-names.ts';

interface Registered {
  readonly id: string;
  readonly title: string;
}

export interface FoldPageApi {
  readonly memory: FoldMemory;
  /** The sections this page has now, in the order they appeared. */
  readonly sections: readonly Registered[];
  readonly setOpen: (id: string, open: boolean) => void;
  readonly setHidden: (id: string, hidden: boolean) => void;
  /** Shows a section and opens it: what a jump into it does first. */
  readonly reveal: (id: string) => void;
  readonly openAll: (open: boolean) => void;
  readonly showAll: () => void;
  readonly register: (section: Registered) => () => void;
}

const FoldPageContext = createContext<FoldPageApi | undefined>(undefined);

/** The page's folding, for what jumps into a section or draws its own controls. `undefined` outside a `FoldPage`. */
export const useFoldPage = (): FoldPageApi | undefined => useContext(FoldPageContext);

/** The memory of one page and the sections that told it they exist. `page` is kebab-case words, like a storage name. */
export function FoldPage({ page, children }: { readonly page: string; readonly children: ReactNode }) {
  const store = foldStore(page);
  const memory = useSyncExternalStore(store.subscribe, store.read, store.read);
  const [sections, setSections] = useState<readonly Registered[]>([]);
  const register = useCallback((section: Registered): (() => void) => {
    setSections(previous => [...previous.filter(each => each.id !== section.id), section]);
    return () => setSections(previous => previous.filter(each => each.id !== section.id));
  }, []);
  const api = useMemo<FoldPageApi>(() => {
    const ids = sections.map(section => section.id);
    return {
      memory,
      sections,
      setOpen: (id, open) => store.update(current => withFoldOpen(current, id, open)),
      setHidden: (id, hidden) => store.update(current => withFoldHidden(current, id, hidden)),
      reveal: id => store.update(current => withFoldRevealed(current, id)),
      openAll: open => store.update(current => withAllFoldsOpen(current, ids, open)),
      showAll: () => store.update(current => withNoFoldsHidden(current, ids)),
      register,
    };
  }, [memory, sections, store, register]);
  return <FoldPageContext.Provider value={api}>{children}</FoldPageContext.Provider>;
}

function Chevron({ open }: { readonly open: boolean }) {
  return (
    <svg
      aria-hidden="true"
      className={cn('mt-[3px] size-4 shrink-0 text-muted transition-transform', open ? 'rotate-90' : '')}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="2"
      viewBox="0 0 16 16"
    >
      <path d="M6 3.5 10.5 8 6 12.5" />
    </svg>
  );
}

export interface FoldProps {
  /** What the section is remembered by on this page. Stable: renaming it forgets it. */
  readonly id: string;
  readonly title: string;
  /** The ONE short line a closed section shows: its answer ("Idle 93%, model 1%"). */
  readonly summary?: string | undefined;
  readonly className?: string;
  readonly children: ReactNode;
}

/**
 * One section. The whole heading is the button (an arrow, `aria-expanded`, at least 44 px high); closed it shows the title and
 * the summary, and its children are NOT mounted. Outside a `FoldPage` it still folds, but remembers nothing.
 */
export function Fold({ id, title, summary, className, children }: FoldProps) {
  const page = useFoldPage();
  const [alone, setAlone] = useState(false);
  const register = page?.register;
  useEffect(() => register?.({ id, title }), [register, id, title]);
  const panel = useId();
  const open = page === undefined ? alone : isFoldOpen(page.memory, id);
  if (page !== undefined && isFoldHidden(page.memory, id)) return null;
  const toggle = (): void => (page === undefined ? setAlone(!alone) : page.setOpen(id, !open));
  return (
    <section className={cn('min-w-0', className)} data-fold={id} data-open={open ? '' : undefined}>
      <h2 className="m-0 text-base font-semibold">
        <button
          aria-controls={open ? panel : undefined}
          aria-expanded={open}
          className="flex min-h-[44px] w-full items-start gap-sm py-2 text-left font-semibold text-fg focus-visible:outline-focus focus-visible:outline-offset-focus"
          data-fold-toggle=""
          onClick={toggle}
          type="button"
        >
          <Chevron open={open} />
          <span className="grid min-w-0 gap-0.5">
            <span>{title}</span>
            {open || summary === undefined || summary === '' ? null : (
              <span className="text-meta font-normal text-muted" data-fold-summary="">
                {summary}
              </span>
            )}
          </span>
        </button>
      </h2>
      {open ? (
        <div data-fold-body="" id={panel}>
          {children}
        </div>
      ) : null}
    </section>
  );
}

const controlClass =
  'min-h-[44px] rounded-control border border-border bg-surface-2 px-3 text-ui font-medium text-fg hover:border-border-strong focus-visible:outline-focus focus-visible:outline-offset-focus';

/**
 * The page's own controls: "Open all" / "Close all" and the "Show" menu, with a tick for every section. Put one per page. A page
 * whose sections are all hidden says so here and offers to show them all again.
 */
export function FoldControls({ className }: { readonly className?: string }) {
  const page = useFoldPage();
  const [menu, setMenu] = useState(false);
  const menuId = useId();
  if (page === undefined || page.sections.length === 0) return null;
  const ids = page.sections.map(section => section.id);
  const hidden = hiddenFoldCount(page.memory, ids);
  const all = openAllWords(page.memory, ids);
  return (
    <div className={cn('grid min-w-0 gap-sm', className)} data-fold-controls="">
      <div className="flex flex-wrap items-center gap-sm">
        <button
          className={controlClass}
          data-fold-open-all=""
          disabled={hidden === ids.length}
          onClick={() => page.openAll(all.open)}
          type="button"
        >
          {all.words}
        </button>
        <button
          aria-controls={menu ? menuId : undefined}
          aria-expanded={menu}
          className={controlClass}
          data-fold-show=""
          onClick={() => setMenu(!menu)}
          type="button"
        >
          {showButtonWords(hidden)}
        </button>
      </div>
      {menu ? (
        <ul aria-label="Show on this page" className="m-0 grid list-none gap-0 p-0" data-fold-menu="" id={menuId}>
          {page.sections.map(section => (
            <li key={section.id}>
              <label className="flex min-h-[44px] cursor-pointer items-center gap-sm text-ui text-fg">
                <input
                  checked={!isFoldHidden(page.memory, section.id)}
                  className="size-4"
                  data-fold-tick={section.id}
                  onChange={event => page.setHidden(section.id, !event.target.checked)}
                  type="checkbox"
                />
                {section.title}
              </label>
            </li>
          ))}
        </ul>
      ) : null}
      {everyFoldHidden(page.memory, ids) ? (
        <p className="m-0 text-ui text-muted" data-fold-all-hidden="" role="status">
          Everything on this page is hidden.{' '}
          <button className="min-h-[44px] text-accent underline" onClick={page.showAll} type="button">
            Show all
          </button>
        </p>
      ) : null}
    </div>
  );
}
