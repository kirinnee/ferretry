/**
 * THE BROWSER PANEL beside a ferret (the `ferret.side` slot): the ferret's own Chrome pages, one bar, and the live
 * display.
 *
 * It composes what the half owns and nothing else: the session's pages (`useSessionBrowser`), who is driving or holds
 * each (`useBrowserControl`), and `UnifiedBrowserSurface` — the bar, the preview reader and the real browser. Every
 * request rides the daemon's own client; a remote device drives the page only as far as the daemon lets its
 * credential (`browser.use`), and a secret typed into a page never reaches this panel: the display carries pixels the
 * daemon already masked, and an input request is raised through the Vault, not here.
 */

import {
  announcePanelReveal,
  useFullscreen,
  usePanelIntent,
  useWorkspaceInstanceList,
  useWorkspaceInstances,
} from '@ferretry/app';
import type { PanelIntent } from '@ferretry/kernel/manifest';
import { Button } from '@ferretry/app/ui';
import { useCallback, useEffect, useId, useMemo, useState, useSyncExternalStore } from 'react';
import { useBrowserControl } from '../../hooks/use-browser-control.ts';
import { useBrowserLogin } from '../../hooks/use-browser-login.ts';
import type { DaemonBrowserLoginStore } from '../../lib/browser-login.ts';
import { browserPageInstance } from '../../lib/browser-page-instance.ts';
import { noteSeen, notePagesListed, useUnseenPages } from '../../lib/unseen-pages.ts';
import { useBrowserPageClose } from './use-browser-page-close.tsx';
import { browserPageForKey, useSessionBrowser } from './use-session-browser.ts';
import { type BrowserDaemon, browserSessionScope, browserViewerSlot } from '../../lib/scope.ts';
import { BrowserSurfaceList, browserPageLabel } from './browser-surface-list.tsx';
import { remoteBrowserPage } from './remote-browser-chrome.tsx';
import { type UnifiedBrowserDependencies, UnifiedBrowserSurface } from './unified-browser-surface.tsx';
import './browser.css';

export interface BrowserPanelProps {
  readonly daemon: BrowserDaemon;
  /** The ferret whose browser this is. */
  readonly sessionId: string;
  /** The two engines, as injectable dependencies (a test substitutes them). */
  readonly dependencies?: UnifiedBrowserDependencies;
  /**
   * This daemon's login-window store (built by the half over the daemon's own client). With it the panel offers the
   * "Open browser login window" button and draws the status banner; without it, neither.
   */
  readonly loginStore?: DaemonBrowserLoginStore;
  /** What the host just asked of this panel: "new-page" opens a page (the phone's "+ New browser"); "show-page" selects `target`. */
  readonly intent?: PanelIntent;
}

/** The workspace key of a page's tab is the panel's key, a colon and the page id. */
const PAGE_TAB_PREFIX = 'browsers.browser:';
const noSubscription = (): (() => void) => () => undefined;
const noSelection = (): string => '';

/** The panel for one ferret. Without a ferret there is no browser to show. */
export function BrowserPanel({ daemon, sessionId, dependencies, loginStore, intent }: BrowserPanelProps) {
  const login = useBrowserLogin(daemon, loginStore);
  // This panel is ONE viewer: its display stream is told its id by the daemon, so another pane or device on the same ferret
  // shows its own page.
  const [viewer] = useState(browserViewerSlot);
  const scope = useMemo(() => browserSessionScope(daemon, sessionId, viewer), [daemon, sessionId, viewer]);
  const titleId = useId();
  const pages = useSessionBrowser(scope, daemon);
  const control = useBrowserControl(scope, daemon);
  const fullscreen = useFullscreen<HTMLDivElement>();
  const owner = useWorkspaceInstances();
  // Looking at a page is having its tab selected: read off the workspace's own selection, so the tab a reveal passes through on its
  // way to the page it wants is not a look (only the one that stays selected is).
  const selectedTab = useSyncExternalStore(owner?.subscribe ?? noSubscription, owner?.active ?? noSelection);
  const [focused, setFocused] = useState<{ readonly request: number; readonly pageId: string }>();
  // The ended tab the reader selected: a page that no longer exists is never activated, it is read here (see `endedView`).
  const [endedId, setEndedId] = useState<string>();
  // The agent opened a page and the workspace brought this panel on screen: the surface goes to the real browser and selects
  // that page for this viewer. Read from the intent itself, so a panel that mounts WITH the request (the column was never
  // opened) still acts on it.
  const intentPage = useMemo(
    () =>
      intent?.action === 'show-page' && intent.target !== undefined
        ? { request: intent.id, pageId: intent.target }
        : undefined,
    [intent],
  );
  // Selecting an instance must enter the live browser, including from the preview reader's home.
  const showPage = focused !== undefined && focused.request > (intentPage?.request ?? -1) ? focused : intentPage;
  const status = pages.status;
  const activeId = showPage?.pageId ?? remoteBrowserPage(status)?.activePageId;
  const page = activeId === undefined ? undefined : browserPageForKey(status, activeId);
  const key = page === undefined ? undefined : (page.name ?? page.id);
  const close = useBrowserPageClose(pages, candidate => control.driverFor(candidate.name ?? candidate.id));
  const livePages = useMemo(
    () =>
      (status?.pages ?? []).filter(
        candidate => candidate.ownerSessionId === undefined || candidate.ownerSessionId === sessionId,
      ),
    [status, sessionId],
  );
  const onShow = remoteBrowserPage(status);
  // A page a ferret opened stays behind with a "new" mark until its tab is selected (`unseen-pages.ts`).
  const unseen = useUnseenPages(daemon.daemonId, sessionId);
  // What the last read listed decides which pages are new (`unseen-pages.ts`); when it took away the last one, the ferret's row and the
  // closed column say so no more. `askedAt` changes with every read, so an identical list still settles an event that came before it.
  useEffect(() => {
    if (status === null) return;
    if (notePagesListed(daemon.daemonId, sessionId, livePages, pages.askedAt))
      announcePanelReveal({ daemon: daemon.daemonId, ferret: sessionId, panel: 'browsers.browser', clear: true });
  }, [daemon.daemonId, sessionId, status, livePages, pages.askedAt]);
  // The tab that STAYS selected is the one being looked at, so it is never new, whichever of the event, the list and the
  // selection arrived first: this runs again when the new-set changes, not only when the selection does.
  useEffect(() => {
    if (!selectedTab.startsWith(PAGE_TAB_PREFIX)) return;
    const looked = selectedTab.slice(PAGE_TAB_PREFIX.length);
    if (unseen.has(looked)) noteSeen(daemon.daemonId, sessionId, looked);
  }, [daemon.daemonId, sessionId, selectedTab, unseen]);
  const workspace = useWorkspaceInstanceList(
    'browsers.browser',
    [
      ...livePages.map(candidate => {
        const pageKey = candidate.name ?? candidate.id;
        return browserPageInstance(candidate, control.driverFor(pageKey), false, {
          asking: control.askFor(pageKey) !== null,
          fresh: unseen.has(candidate.id),
          // The daemon reports a load error for the page on show only; no other page is called broken on a guess.
          failed: onShow?.pageState === 'error' && onShow.activePageId === candidate.id,
        });
      }),
      // A page that closed elsewhere stays as an "ended" tab until the reader clears it (its × is only a clear).
      ...pages.ended
        .filter(gone => !livePages.some(candidate => candidate.id === gone.id))
        .map(gone => browserPageInstance(gone, null, true)),
    ],
    {
      select: pageId => {
        // An ended page is gone on the daemon: selecting it must not send an activation for it, and it must not leave
        // the live viewer showing another page under its label. It is handled here, read only.
        const gone = pages.ended.some(item => item.id === pageId) && !livePages.some(item => item.id === pageId);
        setEndedId(gone ? pageId : undefined);
        if (!gone) setFocused({ request: owner?.nextRequest() ?? 0, pageId });
      },
      // The tab's × is the page list's ✕: one ask, only when a ferret opened or drives the page. A declined ask or a
      // refused close returns false, so the tab and the page both stay.
      close: async (id, options) => {
        const candidate = [...livePages, ...pages.ended].find(item => item.id === id);
        if (candidate === undefined) return;
        return await close.requestClose(candidate, options?.asked === true);
      },
    },
    status !== null,
  );

  // Read off the ended list, so clearing it (or the page coming back) ends the ended view with no state to reconcile.
  const endedView =
    endedId === undefined || livePages.some(item => item.id === endedId)
      ? undefined
      : pages.ended.find(item => item.id === endedId);

  const newPage = useCallback((): void => void pages.act({ action: 'new-page' }), [pages]);
  usePanelIntent(intent, 'new-page', newPage);

  return (
    <div
      className="fy-ws-frame relative flex min-h-0 flex-1 flex-col"
      data-fullscreen={fullscreen.active ? '' : undefined}
      data-browser-panel={sessionId}
      ref={fullscreen.ref}
    >
      {endedView === undefined ? null : (
        <div
          className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-panel text-center text-meta text-muted"
          data-browser-ended={endedView.id}
          role="status"
        >
          <strong className="text-fg">{browserPageLabel(endedView)}</strong>
          <span>This page was closed somewhere else. It stays listed until you clear it.</span>
          <Button onClick={() => void close.requestClose(endedView)} size="sm" type="button" variant="ghost">
            Clear
          </Button>
        </div>
      )}
      {/* Kept mounted while an ended page is read (no stream re-attach on the way back), but out of that view. */}
      <div
        className={endedView === undefined ? 'contents' : 'hidden'}
        data-browser-live={endedView === undefined ? '' : 'hidden'}
      >
        <UnifiedBrowserSurface
          daemon={daemon}
          scope={scope}
          presentation="pane"
          titleId={`${titleId}-browser`}
          onClose={() => undefined}
          host={{
            name: page === undefined ? 'Browser' : browserPageLabel(page),
            fullscreen: { active: fullscreen.active, toggle: fullscreen.toggle },
            control: {
              driver: key === undefined ? null : control.driverFor(key),
              ask: key === undefined ? null : control.askFor(key),
              takenOver: key === undefined ? false : control.takenOver(key),
              onTakeOver: () => key !== undefined && control.takeOver(key),
              onHandBack: () => key !== undefined && control.handBack(key),
              onDismissAsk: () => key !== undefined && control.dismissAsk(key),
            },
            pages:
              workspace !== null ? null : (
                <BrowserSurfaceList
                  driverFor={candidate => control.driverFor(candidate.name ?? candidate.id)}
                  endedPages={pages.ended}
                  onClearEnded={candidate => pages.clearEnded(candidate.id)}
                  onClosePage={candidate => void close.requestClose(candidate)}
                  onNewPage={newPage}
                  onOpenPage={candidate => pages.activatePage(candidate.id)}
                  status={status}
                  takenOver={candidate => control.takenOver(candidate.name ?? candidate.id)}
                  {...(page === undefined ? {} : { selectedPageId: page.id })}
                />
              ),
          }}
          {...(dependencies === undefined ? {} : { dependencies })}
          {...(showPage === undefined ? {} : { showPage })}
          loginStatus={login.status}
          {...(login.open === undefined ? {} : { onOpenLoginWindow: login.open })}
          {...(login.close === undefined ? {} : { onCloseLoginWindow: login.close })}
          {...(login.confirm === undefined ? {} : { onConfirmLoginWindow: login.confirm })}
        />
      </div>
      {close.element}
      {control.failure === null ? null : (
        <p role="status" className="m-0 px-panel py-1 text-meta text-err" data-browser-control-failure="">
          {control.failure}
        </p>
      )}
    </div>
  );
}
