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

import { useFullscreen, usePanelIntent, useWorkspaceInstanceList } from '@ferretry/app';
import type { PanelIntent } from '@ferretry/kernel/manifest';
import { Button } from '@ferretry/app/ui';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useBrowserControl } from '../../hooks/use-browser-control.ts';
import { useBrowserLogin } from '../../hooks/use-browser-login.ts';
import type { DaemonBrowserLoginStore } from '../../lib/browser-login.ts';
import { awayComputer } from '../../../contract/away.ts';
import { browserPageInstance } from '../../lib/browser-page-instance.ts';
import { useBrowserPageClose } from './use-browser-page-close.tsx';
import { browserPageForKey, useSessionBrowser } from './use-session-browser.ts';
import { type BrowserDaemon, browserSessionScope, browserViewerSlot } from '../../lib/scope.ts';
import { BrowserSurfaceList, browserPageLabel } from './browser-surface-list.tsx';
import { remoteBrowserPage } from './remote-browser-chrome.tsx';
import { type UnifiedBrowserDependencies, UnifiedBrowserSurface } from './unified-browser-surface.tsx';
import './browser.css';

/** The panel as the workspace names it; a page's tab is this and the page's id. */
const PANEL = 'browsers.browser';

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
  /** The page the reader pressed last, here or in the workspace, and the last ask of the host before it: the newer of the two counts. */
  const [focused, setFocused] = useState<{
    readonly request: string;
    readonly pageId: string;
    readonly after: number;
  }>();
  const presses = useRef(0);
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
  const isOutdone = focused !== undefined && (intentPage?.request ?? -1) > focused.after;
  // A press that a newer ask came after is over for good: it is not asked again when that ask has gone too.
  if (isOutdone) setFocused(undefined);
  const showPage = focused === undefined || isOutdone ? intentPage : focused;
  const focus = (pageId: string): void => {
    presses.current += 1;
    setFocused({ request: `pressed-${presses.current}`, pageId, after: intentPage?.request ?? -1 });
  };
  const status = pages.status;
  // The name, the driver and Take over are those of the page the picture and the keys belong to, never of one that was only asked for:
  // an ask can be refused, and the page can close or move on after it.
  const [shownId, setShownId] = useState<string>();
  const activeId = shownId ?? remoteBrowserPage(status)?.activePageId;
  const page = activeId === undefined ? undefined : browserPageForKey(status, activeId);
  const key = page === undefined ? undefined : (page.name ?? page.id);
  const close = useBrowserPageClose(pages, candidate => control.driverFor(candidate.name ?? candidate.id));
  const livePages = (status?.pages ?? []).filter(
    candidate => candidate.ownerSessionId === undefined || candidate.ownerSessionId === sessionId,
  );
  const onShow = remoteBrowserPage(status);
  const workspace = useWorkspaceInstanceList(
    PANEL,
    [
      ...livePages.map(candidate => {
        const pageKey = candidate.name ?? candidate.id;
        return browserPageInstance(candidate, control.driverFor(pageKey), false, {
          asking: control.askFor(pageKey) !== null,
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
        if (!gone) focus(pageId);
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

  const endedOn = endedView === undefined ? undefined : awayComputer(endedView);

  // The page of the marked tab closed under the reader: the tab stays on it and says so. The picture of another page is shown when the
  // reader goes to that page's tab, never under this one's name.
  // The last page of all leaves the browser's own words, which are of this computer: not for a page that stood on another one.
  const markedGone = pages.ended.find(
    item =>
      (livePages.length > 0 || awayComputer(item) !== undefined) &&
      workspace?.active() === `${PANEL}:${item.id}` &&
      !livePages.some(candidate => candidate.id === item.id),
  )?.id;
  useEffect(() => {
    if (markedGone !== undefined) setEndedId(markedGone);
  }, [markedGone]);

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
          {endedOn === undefined ? (
            <span>This page was closed somewhere else. It stays listed until you clear it.</span>
          ) : (
            <>
              <span>This page was on {endedOn} and has closed there.</span>
              <span>
                Its sign-ins go with your yes, and nothing of them is kept. The ferret can open it again or ask again.
              </span>
            </>
          )}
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
                  onOpenPage={candidate => focus(candidate.id)}
                  status={status}
                  takenOver={candidate => control.takenOver(candidate.name ?? candidate.id)}
                  {...(page === undefined ? {} : { selectedPageId: page.id })}
                />
              ),
          }}
          {...(dependencies === undefined ? {} : { dependencies })}
          {...(showPage === undefined ? {} : { showPage })}
          onPageShown={setShownId}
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
