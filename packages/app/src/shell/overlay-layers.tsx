/**
 * AN OVERLAY SCREEN (`ScreenDecl.layer: 'overlay'`): the address stays the only truth, and the frame draws two layers from it.
 *
 * - UNDER: the last ordinary page the person was on, kept mounted whatever the address says now, so a chat keeps its scroll place,
 *   its draft, its voice and its terminals while the agenda is open over it. With no such page (a link opened cold, a reload) the
 *   machine's home page stands under it.
 * - OVER: the overlay screen itself, in a panel at the wide width and a sheet over the whole height on a phone. X, Escape and a press
 *   beside the panel close it by taking the history steps back out, so the next Back is the page's own and nothing springs open later.
 *
 * The shell names no plugin: a plugin marks its own screens, and with that plugin off the address is the plain sentence it always was.
 */
import { X } from 'lucide-react';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { daemonHomeHref } from '../router/routes.ts';
import type { Route } from '../router/routes.ts';
import { HeldRoute, useRouter } from '../router/router.tsx';
import { useDialogFocus } from '../ui/hooks/use-dialog-focus.ts';
import { useRuntimeVersion, useShell } from './context.tsx';
import { DeadComputerBar } from './dead-computer.tsx';
import { stopOf } from './machine-stop.ts';
import { MachineStopPage } from './machine-stop-page.tsx';
import { routeDaemon } from './nav-targets.ts';
import { ScreenView } from './views.tsx';

/** The screen routes that are drawn over a page. */
export type OverlayRoute = Extract<Route, { readonly kind: 'screen' }> & { readonly daemon: string };

export const overlayOf = (route: Route): OverlayRoute | undefined =>
  route.kind === 'screen' && route.daemon !== undefined && route.screen.layer === 'overlay'
    ? (route as OverlayRoute)
    : undefined;

/** The ordinary page last on screen: where it was, which entry, and the address and trail place to return to. */
export interface HeldPage {
  readonly route: Route;
  readonly entryKey: string;
  readonly href: string;
  readonly index: number;
}

/** The page under an overlay: whatever page was last on screen, on ANY machine (an item of another computer stands over this one's chat), else that machine's home page. */
const underOf = (over: OverlayRoute, held: HeldPage | undefined): HeldPage =>
  held !== undefined
    ? held
    : {
        route: { kind: 'daemon-home', daemon: over.daemon },
        entryKey: `under:${over.daemon}`,
        href: daemonHomeHref(over.daemon),
        index: -1,
      };

/** Whether the screen drawn in the overlay brings its own head and close button (the frame then draws none, so there is one X). */
const OwnHead = createContext<((own: boolean) => void) | undefined>(undefined);

/** Called by a screen drawn in an overlay that has its own head row and X: the frame's head gives way, so there is ONE head and ONE X. */
export function useOwnOverlayHead(): void {
  const set = useContext(OwnHead);
  useLayoutEffect(() => {
    set?.(true);
    return () => set?.(false);
  }, [set]);
}

/** Closes the overlay it is drawn in (nothing outside one). */
const CloseOverlay = createContext<(() => void) | undefined>(undefined);
/** For a harness that draws an overlay's content without the frame: what close does. */
export const CloseOverlayProvider = CloseOverlay.Provider;
export const useCloseOverlay = (): (() => void) | undefined => useContext(CloseOverlay);

/** Whether an overlay stands over the page this is drawn in (false in the overlay itself, and with none open). */
const PageCovered = createContext(false);
/** For a harness that draws a covered page without the frame. */
export const PageCoveredProvider = PageCovered.Provider;
/**
 * For what a page shows elsewhere once it is out of sight: under an overlay it stays mounted, but nobody can see or press it. A voice
 * call's controls move to the call bar then, as they do on every other page.
 */
export const usePageCovered = (): boolean => useContext(PageCovered);

/**
 * What the frame draws as its page: with an overlay on the address, the held page under it (read by everything in it as the route),
 * else the page itself. `held` is the one place the last ordinary page is kept.
 */
export function useLayers(): {
  readonly under: HeldPage;
  readonly over: OverlayRoute | undefined;
  /** The overlay's own history entry (the page under it reads another). */
  readonly overKey: string;
} {
  const { route, entryKey, index } = useRouter();
  const held = useRef<HeldPage | undefined>(undefined);
  const over = overlayOf(route);
  if (over === undefined) {
    const href = typeof window === 'undefined' ? '/' : `${window.location.pathname}${window.location.search}`;
    held.current = { route, entryKey, href, index };
  }
  const under = over === undefined ? (held.current as HeldPage) : underOf(over, held.current);
  return { under, over, overKey: entryKey };
}

/** The overlay: closes by going back to the held page, taking the overlay's own history steps out. */
export function OverlayFrame({
  over,
  overKey,
  under,
  children,
}: {
  readonly over: OverlayRoute;
  readonly overKey: string;
  readonly under: HeldPage;
  readonly children?: ReactNode;
}) {
  const { index, go, navigate } = useRouter();
  const panel = useRef<HTMLDivElement | null>(null);
  const [ownHead, setOwnHead] = useState(false);
  const close = useCallback((): void => {
    const steps = under.index < 0 ? 0 : under.index - index;
    if (steps < 0 && steps >= -8) go(steps);
    else navigate(under.href, { replace: true });
  }, [go, index, navigate, under.href, under.index]);
  const { onKeyDown } = useDialogFocus(true, panel, close);
  // The overlay is about ITS computer, which may be another one than the page under it (an item of one computer over another's chat).
  // When that one does not answer, the overlay says so itself: a full stop page when nothing of it was ever drawn or it turned this
  // device away, else a thin bar over what it drew. The head and its X stay above both, so the overlay can always be closed.
  const { runtime } = useShell();
  useRuntimeVersion(runtime);
  const stop = stopOf(runtime, over.daemon);
  const title = over.screen.label;
  const closeAll = useMemo(() => close, [close]);
  return (
    <OwnHead.Provider value={setOwnHead}>
      <CloseOverlay.Provider value={closeAll}>
        <div className="fy-overlay" data-overlay-screen={`${over.screen.plugin}.${over.screen.id}`}>
          <button aria-label="Close" className="fy-overlay__scrim" onClick={close} tabIndex={-1} type="button" />
          <div
            aria-label={title}
            aria-modal="true"
            className="fy-overlay__panel"
            onKeyDown={onKeyDown}
            ref={panel}
            role="dialog"
            tabIndex={-1}
          >
            {ownHead ? null : (
              <div className="fy-overlay__head">
                <h2 className="fy-overlay__title">{title}</h2>
                <button
                  aria-label="Close"
                  className="fy-overlay__close"
                  data-overlay-close=""
                  onClick={close}
                  type="button"
                >
                  <X aria-hidden="true" size={18} />
                </button>
              </div>
            )}
            {/* A row of the panel BEFORE the body (never in it: the item is the body's whole height, so a bar inside would push its message
      box below the edge). Only for ANOTHER computer than the page under: for the same one the status strip says it already. */}
            {stop === undefined && routeDaemon(under.route) !== over.daemon ? (
              <DeadComputerBar daemon={over.daemon} />
            ) : null}
            <div className="fy-overlay__body">
              {/* The overlay is read as the route it is: its own address and entry, not the page under it. */}
              {stop === undefined ? (
                <HeldRoute entryKey={overKey} route={over}>
                  <PageCovered.Provider value={false}>
                    <ScreenView daemon={over.daemon} params={over.params} screen={over.screen} />
                  </PageCovered.Provider>
                </HeldRoute>
              ) : (
                <MachineStopPage daemon={over.daemon} facts={stop} />
              )}
            </div>
            {children}
          </div>
        </div>
      </CloseOverlay.Provider>
    </OwnHead.Provider>
  );
}

const OverlayDaemon = createContext<{ readonly daemon: string; readonly entryKey: string } | undefined>(undefined);
/**
 * The computer the overlay over this page is about (an item of ANOTHER computer stands over this one's page). What asks the person for
 * something on behalf of "the computer on screen" (the passkey prompt, the unlock line) asks for THAT computer while an overlay is open.
 */
export const useOverlayDaemon = (): string | undefined => useContext(OverlayDaemon)?.daemon;
/** The overlay's own history entry while one is open over this page (the page's own entry does not change when an item opens over it). */
export const useOverlayEntry = (): string | undefined => useContext(OverlayDaemon)?.entryKey;

/** The held page's route and entry, whether an overlay covers it and for which computer, handed to everything drawn as the page. */
export const UnderPage = ({
  under,
  covered,
  overDaemon,
  overKey,
  children,
}: {
  readonly under: HeldPage;
  readonly covered: boolean;
  readonly overDaemon?: string | undefined;
  readonly overKey?: string | undefined;
  readonly children: ReactNode;
}) => (
  <HeldRoute entryKey={under.entryKey} route={under.route}>
    <PageCovered.Provider value={covered}>
      <OverlayDaemon.Provider
        value={overDaemon === undefined ? undefined : { daemon: overDaemon, entryKey: overKey ?? '' }}
      >
        {children}
      </OverlayDaemon.Provider>
    </PageCovered.Provider>
  </HeldRoute>
);
