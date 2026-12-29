/**
 * AN ADDRESS OF THE OUTSIDE WEB THAT FERRETRY HAS A PAGE OF ITS OWN FOR (a pull request, a CI run, an issue on GitHub).
 *
 * Words a ferret, an item, a topic, a task or a pull request holds link to such addresses all the time. Where such a link is drawn,
 * PRs & CI (the one provider of `app.own-pages`, given by name: the name and the shape are the whole agreement)
 * says whether THIS address has a page here, and a plain press opens that page: as a tab beside the ferret's chat on a wide window, as
 * a page on a phone. Everything else stays the outside link it was: another repository, an address nobody claims, a press with Ctrl or
 * Cmd, a middle press, a copied address. The anchor's own address is always the outside one.
 *
 * WHERE THE LINK STANDS DECIDES WHAT IS OURS ({@link LinkPlace}): a ferret (its project) or a project. A link that stands nowhere has
 * no page here. Text can choose the address and never the place, so a stranger's words reach nothing outside the project they are read
 * in, and what they reach is a page: nothing is sent, posted or changed by following one.
 *
 * NOTHING IS ASKED OF THE OUTSIDE FOR A LINK THAT IS ONLY DRAWN: the provider answers from what this computer already holds.
 */
import {
  createContext,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useSyncExternalStore,
} from 'react';
import { useOptionalRouter } from '../router/router.tsx';
import { useAppHook } from '../shell/app-hooks.ts';
import { useViewPlace } from '../shell/view-place.tsx';

/** The hook's name (`shell.hooks`, `useAppHook`), and the one plugin whose pages are taken: an added plugin cannot turn links to itself. */
export const OWN_PAGES_HOOK = 'pulls.own-pages';
const OWN_PAGES_FROM = 'pulls';

/** Whose words a link stands in: a ferret's (its project is looked up), or a project's own page. */
export type LinkPlace = { readonly ferret: string } | { readonly project: string };

/** The page Ferretry has for one address, in one place. */
export interface OwnPage {
  /** What it is, for the tooltip: "Pull request octo/demo#12". Ours: no word of it is a stranger's. */
  readonly name: string;
  /** What its author called it, for the tooltip, once that is known. */
  readonly title?: string | undefined;
  /** The whole page's address in this app. */
  readonly to: string;
  /** Opens it as a tab beside the chat on screen; `false` where there is no such column (a phone, a page that is no chat): `to` is then the way. */
  readonly here: () => boolean;
  /** What to call it in place of a bare address, once that is known. What is drawn must keep its size. */
  readonly label?: (() => ReactNode) | undefined;
}

export interface OwnPages {
  /** Whether an address is one of the kinds this provider has pages for. Pure: it reads nothing. */
  readonly claims: (href: string) => boolean;
  /** Which answer `find` gives for this place now: the same value until it would give another one. */
  readonly version: (place: LinkPlace) => string | number;
  /** The page of a claimed address for this place, or `undefined`: not of this project, or not known (yet). */
  readonly find: (href: string, place: LinkPlace) => OwnPage | undefined;
  /** Says when an answer for this place may have changed, and keeps what the answers rest on read while somebody listens. */
  readonly watch: (place: LinkPlace, listener: () => void) => () => void;
}

const isOwnPages = (value: unknown): value is OwnPages => {
  const given = value as Partial<OwnPages> | undefined | null;
  return (['claims', 'version', 'find', 'watch'] as const).every(name => typeof given?.[name] === 'function');
};

const Place = createContext<LinkPlace | null>(null);

/** Says whose words the links below stand in. The nearest one counts; `undefined` keeps the one around it. */
export function LinkPlaceProvider({
  ferret,
  project,
  children,
}: {
  readonly ferret?: string | undefined;
  readonly project?: string | undefined;
  readonly children: ReactNode;
}) {
  const outer = useContext(Place);
  const place = useMemo<LinkPlace | null>(
    () => (ferret !== undefined ? { ferret } : project !== undefined ? { project } : outer),
    [ferret, project, outer],
  );
  return <Place.Provider value={place}>{children}</Place.Provider>;
}

/** Whose words this stands in, for a part that needs to know; `null` where nobody says. */
export const useLinkPlace = (): LinkPlace | null => useContext(Place);

const Stay = createContext(false);

/**
 * AROUND A TEXT THAT IS APPROVED (a plan, a request, a question of rights): a link below keeps its address as its words, letter for letter.
 * A title is written by whoever opened the pull request, and in such a text it would stand in the sentence a person says yes to. A reference
 * keeps its token for the same reason. The press still opens the page here. Off unless a surface says so; whether a text is one of these is that surface's to know (`when`, for a place that shows both kinds).
 */
export function AddressesStay({ when = true, children }: { readonly when?: boolean; readonly children: ReactNode }) {
  return <Stay.Provider value={when}>{children}</Stay.Provider>;
}

const Shown = createContext(false);

/** Text of strangers: a link in it says its real address beside its words, on the page, so a phone (no tooltip) shows it before the press. */
export function AddressesShown({ children }: { readonly children: ReactNode }) {
  return <Shown.Provider value>{children}</Shown.Provider>;
}

export const useAddressesShown = (): boolean => useContext(Shown);

/** Whether the links here keep their addresses, and the references their tokens. */
export const useAddressesStay = (): boolean => useContext(Stay);

const never = (): (() => void) => () => undefined;

/** The page this app has for `href` where it is drawn, or `undefined`: an ordinary outside link. */
export function useOwnPage(href: string | undefined): OwnPage | undefined {
  const daemon = useViewPlace()?.daemon;
  const place = useContext(Place);
  // Nobody is asked for a link that stands in no project.
  const provided = useAppHook(place === null ? undefined : daemon, OWN_PAGES_HOOK, OWN_PAGES_FROM);
  const pages = isOwnPages(provided) ? provided : undefined;
  const claimed = pages !== undefined && place !== null && href !== undefined && pages.claims(href);
  const watch = useCallback(
    (listener: () => void) => (claimed ? pages.watch(place, listener) : never()),
    [claimed, pages, place],
  );
  // What is watched is a plain value, never the page itself: however many links stand on a page, a look at one changes nothing for another.
  const read = () => (claimed ? pages.version(place) : undefined);
  const version = useSyncExternalStore(watch, read, read);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` names the answer `find` gives
  return useMemo(() => (claimed ? pages.find(href, place) : undefined), [claimed, pages, href, place, version]);
}

/** Whether a press is the plain one: not a new tab or window asked of the browser, and not taken already. */
const plain = (event: MouseEvent): boolean =>
  !event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

/** What a press on a link to `page` does: it takes the plain press only, and shows the page beside the chat, else as a page of its own. */
export function useOwnPagePress(page: OwnPage): (event: MouseEvent) => void {
  const navigate = useOptionalRouter()?.navigate;
  return event => {
    if (!plain(event) || navigate === undefined) return;
    event.preventDefault();
    if (!page.here()) navigate(page.to);
  };
}
