/**
 * The remote browser pane: one daemon-scoped composition of the browser hook,
 * the chrome primitives and the display.
 *
 * The pane owns no transport and no daemon identity of its own. It is handed a
 * `BrowserDaemon` and the matching `(daemonId, sessionId)` scope, and every
 * action it can perform is dispatched through `useRemoteBrowser` for exactly
 * that pair. Nothing here reads the page origin or a build-time default: a
 * static PWA bundle that could guess a daemon URL would silently drive whichever
 * daemon happened to answer.
 *
 * The live display is a §14 stream session the carrier router opens, on the
 * daemon's own address or a rendezvous — there is no ticket to obtain. Lifecycle,
 * tabs, navigation and viewport work over requests on the same carrier, so the
 * pane is the same from a phone away from home as on the LAN.
 */

import { awayComputer } from '../../../contract/away.ts';
import type { BrowserAction, BrowserStatus } from '../../../contract/wire/browser.ts';
import type {
  FormEvent,
  ClipboardEvent as ReactClipboardEvent,
  CompositionEvent as ReactCompositionEvent,
  KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';

import {
  type RemoteBrowserScheduler,
  type RemoteBrowserTransport,
  useRemoteBrowser,
} from '../../hooks/use-remote-browser.ts';
import { type BrowserDaemon, type BrowserSessionScope, sameBrowserDaemon } from '../../lib/scope.ts';
import { KEYBOARD_CAPTURE_ATTRIBUTE, useKeyboardOpen } from '@ferretry/app/ui';
import {
  decideSize,
  observeFit,
  observeReport,
  type PageSizing,
  recordAsk,
  viewportKey,
  wantedViewport,
  withTakeBack,
} from '../../lib/remote-viewport-sync.ts';
import {
  isLocalPasteChord,
  isRemoteCompositionKey,
  type RemoteViewportMode,
  remoteScaleForDevice,
  remoteViewportForContainer,
} from '../../lib/remote-browser.ts';
import { BrowserChallengeBanner, shownChallenge } from './browser-challenge-banner.tsx';
import { NoChromeCover } from './no-chrome-cover.tsx';
import { REMOTE_BROWSER_COVER_BUTTON, RemoteBrowserCover } from './remote-browser-cover.tsx';
import {
  type RemoteBrowserConnection,
  RemoteBrowserControls,
  RemoteBrowserGovernor,
  RemoteBrowserNavigation,
  RemoteBrowserPageTabs,
  RemoteBrowserStatusBar,
  remoteBrowserPage,
} from './remote-browser-chrome.tsx';
import {
  type RemoteBrowserDisplayState,
  type RemoteBrowserSocketFactory,
  RemoteBrowserViewer,
  type RemoteBrowserViewerHandle,
  type RemoteHumanActivity,
} from './remote-browser-viewer.tsx';

export interface RemoteContainerSize {
  readonly width: number;
  readonly height: number;
}

/** Watches a container's content box. A DOM fact, so it is injectable. */
export type RemoteBrowserSizeObserver = (element: Element, onResize: (size: RemoteContainerSize) => void) => () => void;

/** A cancellable one-shot delay, injectable so tests drive the debounce. */
export type RemoteBrowserDelay = (callback: () => void, delayMs: number) => () => void;

/**
 * Long enough that a phone's rotation animation and an on-screen keyboard
 * settle before the daemon is asked to re-lay out the real page.
 */
const REMOTE_BROWSER_RESIZE_DEBOUNCE_MS = 250;

/** The hosted pane's phone text field: focusable and in the page, but no row of the bar's (the display's own sink is the same). */
const HIDDEN_TYPE_FIELD = 'pointer-events-none absolute size-px resize-none overflow-hidden border-0 p-0 opacity-0';

const defaultDevicePixelRatio = (): number => (typeof window === 'undefined' ? 1 : window.devicePixelRatio);

const defaultObserveSize: RemoteBrowserSizeObserver = (element, onResize) => {
  // A runtime without ResizeObserver cannot report a container box at all. The
  // daemon then keeps its last negotiated viewport, which is a worse fit but a
  // working pane; crashing the whole surface over it would not be.
  if (typeof ResizeObserver === 'undefined') return () => undefined;
  const observer = new ResizeObserver(entries => {
    const box = entries[0]?.contentRect;
    if (box !== undefined) onResize({ width: box.width, height: box.height });
  });
  observer.observe(element);
  return () => observer.disconnect();
};

const defaultDelay: RemoteBrowserDelay = (callback, delayMs) => {
  const timer = setTimeout(callback, delayMs);
  return () => clearTimeout(timer);
};

/** Rejects on a browser that withholds the permission; the caller says so. */
const defaultReadClipboardText = (): Promise<string> => navigator.clipboard.readText();

/**
 * A quiet page is still a live one: Chrome sends a picture only when the page changes, so the last frame stays on screen
 * and says nothing. Only a lost stream ('disconnected') or a picture the daemon said stopped ('stopped') has words.
 */
const displayConnection = (state: RemoteBrowserDisplayState): RemoteBrowserConnection =>
  state === 'connecting'
    ? 'connecting'
    : state === 'live'
      ? 'connected'
      : state === 'disconnected' || state === 'stopped'
        ? state
        : 'detached';

/** True for a key a virtual keyboard commits as text rather than as a keystroke. */
const printableKey = (event: {
  readonly key: string;
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
}): boolean => event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey;

/**
 * The pane's own engine, published to a host that draws shared chrome around it.
 *
 * `runAction` is the pane's single dispatcher, so a host toolbar drives the SAME
 * `useRemoteBrowser` instance the pane polls with — never a second transport
 * that could race it or start a second Chrome. `status` is `null` while the
 * daemon has not answered yet, including for the frame after a re-scope.
 */
export interface RemoteBrowserPaneState {
  readonly status: BrowserStatus | null;
  readonly busy: boolean;
  readonly error: string | null;
  readonly runAction: (action: BrowserAction) => void;
  /** The display's state, for the host bar's one chip. */
  readonly connection: RemoteBrowserConnection;
  readonly fit: boolean;
  readonly viewportMode: RemoteViewportMode;
  readonly toggleFit: () => void;
  readonly toggleViewportMode: () => void;
  readonly pasteFromClipboard: () => void;
  readonly clearError: () => void;
  /** The picture of that page, when it is the one on screen. */
  readonly picture: (pageId: string) => Blob | undefined;
}

export interface RemoteBrowserPaneProps {
  readonly daemon: BrowserDaemon;
  /** Must name `daemon`; a scope from another daemon is a programming error. */
  readonly scope: BrowserSessionScope;
  /** A hidden retained pane detaches; the daemon-side browser survives. */
  readonly isActive?: boolean;
  /**
   * False only for a host that already owns an address bar for this engine.
   * Standalone remote usage keeps its own navigation row, so nothing can reach
   * a pane with no way to navigate it.
   */
  readonly showNavigation?: boolean;
  /**
   * False only for a host that already lists this session's pages — the session workspace's page
   * strip — so a reader is never shown the same pages twice.
   */
  readonly showPageTabs?: boolean;
  /**
   * True when the host draws the browser's ONE bar (status, pages, address, controls, notices): the pane
   * then draws none of its own rows and publishes what the bar needs. The field that types into the page on a
   * phone stays a real, focusable control but takes no row: it is one pixel and unseen, like the display's own
   * keyboard sink, and a tap on the page focuses it (`onTouchInputFocus`).
   */
  readonly hosted?: boolean;
  /** Publishes this pane's engine so a host can label and drive it. */
  readonly onStateChange?: (state: RemoteBrowserPaneState) => void;
  readonly onHumanActivity?: (kind: RemoteHumanActivity) => void;
  readonly resizeDebounceMs?: number;
  /** The clock the size rule reads (when this screen last asked, when the person last acted); a test hands its own. */
  readonly now?: () => number;
  /** This screen's device pixel ratio (a phone's is 2 or 3); read again whenever the box is judged. */
  readonly devicePixelRatio?: () => number;
  readonly pollIntervalMs?: number;
  readonly transport?: RemoteBrowserTransport;
  readonly schedule?: RemoteBrowserScheduler;
  readonly observeSize?: RemoteBrowserSizeObserver;
  readonly delay?: RemoteBrowserDelay;
  readonly readClipboardText?: () => Promise<string>;
  readonly socketFactory?: RemoteBrowserSocketFactory;
  readonly createObjectUrl?: (frame: Blob) => string;
  readonly revokeObjectUrl?: (url: string) => void;
}

export function RemoteBrowserPane({
  daemon,
  scope,
  isActive = true,
  showNavigation = true,
  showPageTabs = true,
  hosted = false,
  onStateChange,
  onHumanActivity,
  resizeDebounceMs = REMOTE_BROWSER_RESIZE_DEBOUNCE_MS,
  now = Date.now,
  devicePixelRatio = defaultDevicePixelRatio,
  pollIntervalMs,
  transport,
  schedule,
  observeSize = defaultObserveSize,
  delay = defaultDelay,
  readClipboardText = defaultReadClipboardText,
  socketFactory,
  createObjectUrl,
  revokeObjectUrl,
}: RemoteBrowserPaneProps) {
  // Fail here rather than deep inside a request: a mismatched pair would drive
  // one daemon's Chrome under another daemon's name, which is the exact bug the
  // (daemonId, sessionId) scope exists to make impossible.
  if (daemon.daemonId !== scope.daemonId) throw new Error('remote browser scope must belong to the paired daemon');

  // The app's one keyboard signal (`<html data-keyboard>`, written from the visual viewport on a phone-like screen only), so
  // a shorter desktop window is never mistaken for a keyboard, and a keyboard already open when this pane mounts is one.
  const keyboardOpen = useKeyboardOpen();
  const { status, error, busy, needsPasskey, noChrome, runAction, reloadPicture, reportError, clearError } =
    useRemoteBrowser({
      daemon,
      scope,
      isActive,
      pollIntervalMs,
      transport,
      schedule,
    });

  const [displayState, setDisplayState] = useState<RemoteBrowserDisplayState>('idle');
  const [fit, setFit] = useState(true);
  const [viewportMode, setViewportMode] = useState<RemoteViewportMode>('responsive');
  const screenRef = useRef<HTMLDivElement | null>(null);
  const viewerRef = useRef<RemoteBrowserViewerHandle | null>(null);
  const textInputRef = useRef<HTMLTextAreaElement | null>(null);
  const composingRef = useRef(false);
  // What this screen asked of each page, by page id: the daemon keeps a size PER PAGE and others set it too, so one remembered size
  // for "the page" left a tab opened at 1280x800 (or a page another screen had sized) small in a large grey box.
  const sizingRef = useRef(new Map<string, PageSizing>());
  // The daemon's own report for the page on screen: the truth the box is compared with, never only what was sent once.
  const reportedRef = useRef<{ readonly pageId: string; readonly viewport: BrowserStatus['viewport'] } | null>(null);
  const claimedAtRef = useRef<number | null>(null);
  const takeBacksRef = useRef<number[]>([]);
  const askedRef = useRef<{ readonly width: number; readonly height: number; readonly at: number } | null>(null);
  const changedRef = useRef<{ readonly key: string; readonly at: number }>({ key: '', at: 0 });
  const pairingRef = useRef<{ readonly connection: BrowserDaemon; readonly scope: BrowserSessionScope } | null>(null);
  const scopeEpochRef = useRef(0);
  /** The worker computer the page on show stood on; nothing for a page of this one. */
  const computerRef = useRef<string>(undefined);
  const keyboardOpenRef = useRef(keyboardOpen);
  keyboardOpenRef.current = keyboardOpen;
  // The newest container box, kept while a hold drops its resize, so the hold's end can send the LATEST box rather than wait for another.
  const latestSizeRef = useRef<RemoteContainerSize | null>(null);
  const considerRef = useRef<((size: RemoteContainerSize) => void) | null>(null);

  // The identity that decides liveness is the CONNECTION plus the scope. A
  // re-pair keeps `daemonId` and rotates the base URL or the device token, so
  // an id-only key would leave the pane showing the previous pairing's chrome.
  const previousPairing = pairingRef.current;
  const rescoped =
    previousPairing === null ||
    previousPairing.scope.daemonId !== scope.daemonId ||
    previousPairing.scope.sessionId !== scope.sessionId ||
    !sameBrowserDaemon(previousPairing.connection, daemon);
  // Applied during render, exactly as the hook clears its snapshot: the chrome
  // must not still claim "Live" for one frame after the pane is re-scoped or
  // re-paired, and the previous connection's negotiated viewport must not
  // suppress the first resize sent to the new one.
  if (rescoped) {
    pairingRef.current = { connection: daemon, scope };
    scopeEpochRef.current += 1;
    sizingRef.current = new Map();
    reportedRef.current = null;
    computerRef.current = undefined;
    takeBacksRef.current = [];
    if (displayState !== 'idle') setDisplayState('idle');
  }

  const connection = displayConnection(displayState);
  const page = remoteBrowserPage(status);
  const onShow = page?.pages.find(({ id }) => id === page.activePageId);
  if (onShow !== undefined) computerRef.current = awayComputer(onShow);
  const challenge = shownChallenge(status);
  const running = status?.state === 'running';
  const connected = connection === 'connected';
  const loading = page?.pageState === 'loading';
  // What the daemon said it could not do. A browser nobody has heard from (no status yet) is not a STOPPED browser: when
  // the read was refused for want of this device's passkey the person is told so and given the press that asks for it,
  // and any other failure is shown in its own words — never "stopped", which would send them to start what is running.
  const waitingForPasskey = status === null && needsPasskey;
  const unavailableReason =
    status?.state === 'error' ? status.error : status === null && !needsPasskey && error !== null ? error : null;
  const unheard = status === null && !waitingForPasskey && unavailableReason === null;

  // The daemon lays out the real page, so the container's size has to become a
  // validated `resize` action rather than a client-side scale. It is debounced
  // because a drag or a rotation emits a continuous stream of boxes, and each
  // one would otherwise be a Chrome re-layout.
  useEffect(() => {
    const screen = screenRef.current;
    if (!isActive || !running || screen === null) return;
    const scopeEpoch = scopeEpochRef.current;
    let cancelPending: (() => void) | null = null;
    const consider = (size: RemoteContainerSize): void => {
      const viewport = remoteViewportForContainer(size.width, size.height, viewportMode);
      if (viewport === null) return;
      // THE SCREEN IN USE DECIDES: only the active pane sizes the page, and it asks for its own size and sharpness together, so the page is
      // drawn for whoever is using it. The box is compared with what the daemon REPORTS for the page on screen (see `decideSize`):
      // a rotation, a window moved to another display, browser zoom, a page another screen or the ferret sized, a new tab at the default.
      const scale = remoteScaleForDevice(devicePixelRatio());
      const wanted = wantedViewport(viewport.width, viewport.height, scale);
      // A box that is back to the size the page already has (the keyboard went down again) drops a resize still waiting for the shrunken one.
      cancelPending?.();
      cancelPending = null;
      const reported = reportedRef.current;
      if (reported === null) return;
      const { pageId } = reported;
      const fits = observeFit(sizingRef.current.get(pageId), reported.viewport, wanted);
      if (fits !== undefined) sizingRef.current.set(pageId, fits);
      const judge = (): boolean =>
        decideSize({
          wanted,
          reported: reportedRef.current?.pageId === pageId ? reportedRef.current.viewport : null,
          sizing: sizingRef.current.get(pageId),
          now: now(),
          claimedAt: claimedAtRef.current,
          changedAt: changedRef.current.at,
          takeBacks: takeBacksRef.current,
        }) === 'ask';
      if (!judge()) return;
      const fire = (): void => {
        cancelPending = null;
        // Never lay the page out anew under a held pointer: a drag would end somewhere else.
        if (viewerRef.current?.pointerHeld() === true) {
          cancelPending = delay(fire, resizeDebounceMs);
          return;
        }
        if (scopeEpoch !== scopeEpochRef.current) return;
        // The phone's keyboard shortens this box, but the page keeps the size it was laid out at: re-laying it out under every
        // keyboard press made the page jump and flicker. The next box after the keyboard is down is judged as usual.
        if (keyboardOpenRef.current) return;
        // Judged again now: the daemon may have caught up (or another screen moved) while the box settled.
        if (reportedRef.current?.pageId !== pageId || !judge()) return;
        const before = sizingRef.current.get(pageId);
        if (before?.held === true) takeBacksRef.current = [...withTakeBack(takeBacksRef.current, now())];
        sizingRef.current.set(pageId, recordAsk(before, wanted, now()));
        askedRef.current = { width: viewport.width, height: viewport.height, at: now() };
        runAction({
          action: 'resize',
          width: viewport.width,
          height: viewport.height,
          ...(scale > 1 ? { scale } : {}),
        });
      };
      cancelPending = delay(fire, resizeDebounceMs);
    };
    considerRef.current = consider;
    // Coming back to this pane is an act: it takes the page back from a size another screen set BEFORE it (a change first seen after this moment waits for the next act, see `decideSize`).
    claimedAtRef.current = now();
    const stop = observeSize(screen, size => {
      latestSizeRef.current = size;
      consider(size);
    });
    // Coming back (a tab switch, a mode change) the newest box is judged at once, so a hold that ended meanwhile is not waited out.
    if (latestSizeRef.current !== null) consider(latestSizeRef.current);
    return () => {
      stop();
      cancelPending?.();
      considerRef.current = null;
    };
  }, [delay, devicePixelRatio, isActive, now, observeSize, resizeDebounceMs, runAction, running, viewportMode]);

  // EVERY REPORT THE DAEMON MAKES is judged against the box, not only a change of box: the page may have been sized by someone else,
  // or this screen's ask may have been lost. An ask that shows in the report has taken hold; a size that took hold and then changed
  // under this screen is taken back only while the person is acting here (`decideSize`), so two screens never fight in a loop.
  // A running browser with no page open has no page to size.
  const reportedPage =
    status !== null && status.state === 'running' && 'activePageId' in status ? status.activePageId : undefined;
  const reportedViewport = reportedPage === undefined ? undefined : status?.viewport;
  // A browser started again counts its pages from the beginning: what was asked of the old one's pages says nothing about these.
  const browserStarted = status !== null && status.state === 'running' ? status.startedAt : undefined;
  const startedRef = useRef(browserStarted);
  useEffect(() => {
    if (browserStarted === undefined || startedRef.current === browserStarted) return;
    startedRef.current = browserStarted;
    sizingRef.current = new Map();
    takeBacksRef.current = [];
  }, [browserStarted]);
  useEffect(() => {
    if (reportedPage === undefined || reportedViewport === undefined) {
      reportedRef.current = null;
      return;
    }
    reportedRef.current = { pageId: reportedPage, viewport: reportedViewport };
    const changedKey = `${reportedPage} ${viewportKey(reportedViewport)}`;
    if (changedRef.current.key !== changedKey) changedRef.current = { key: changedKey, at: now() };
    const sizing = sizingRef.current.get(reportedPage);
    const seen = observeReport(sizing, reportedViewport);
    if (seen !== undefined && seen !== sizing) sizingRef.current.set(reportedPage, seen);
    const latest = latestSizeRef.current;
    if (latest !== null) considerRef.current?.(latest);
  }, [now, reportedPage, reportedViewport]);

  // The person acting on the page claims it for this screen; the newest box is judged at once, so a page another screen sized is taken back.
  const claim = useCallback(
    (kind: RemoteHumanActivity) => {
      const before = claimedAtRef.current;
      claimedAtRef.current = now();
      if (before === null || before < changedRef.current.at || now() - before > 5_000) {
        const latest = latestSizeRef.current;
        if (latest !== null) considerRef.current?.(latest);
      }
      onHumanActivity?.(kind);
    },
    [now, onHumanActivity],
  );

  // The hold ended (the keyboard went down): judge the newest box, which a dropped resize or a tab switch may have left unsent.
  useEffect(() => {
    const latest = latestSizeRef.current;
    if (!keyboardOpen && latest !== null) considerRef.current?.(latest);
  }, [keyboardOpen]);

  // Published after the render that produced it, so a host toolbar redraws from
  // the same snapshot the pane is showing rather than one frame behind it.
  const toggleFit = useCallback(() => setFit(value => !value), []);
  const toggleViewportMode = useCallback(() => {
    // The negotiated viewport changes with the mode: what was asked of each page is forgotten, so the switch is asked for afresh.
    sizingRef.current = new Map();
    setViewportMode(value => (value === 'responsive' ? 'desktop' : 'responsive'));
  }, []);

  const pasteFromClipboard = useCallback(async () => {
    const scopeEpoch = scopeEpochRef.current;
    let text: string;
    try {
      text = await readClipboardText();
    } catch {
      if (scopeEpoch !== scopeEpochRef.current) return;
      reportError('Clipboard access was blocked. Focus the remote page and use the system paste gesture.');
      return;
    }
    if (scopeEpoch !== scopeEpochRef.current) return;
    if (text === '') return;
    if (viewerRef.current?.insertText(text) !== true)
      reportError('The remote display is not connected, so nothing was pasted into the page.');
  }, [readClipboardText, reportError]);

  useEffect(() => {
    onStateChange?.({
      status,
      busy,
      error,
      runAction,
      connection,
      fit,
      viewportMode,
      toggleFit,
      toggleViewportMode,
      pasteFromClipboard: () => void pasteFromClipboard(),
      clearError,
      picture: pageId => viewerRef.current?.picture(pageId),
    });
  }, [
    busy,
    clearError,
    connection,
    error,
    fit,
    onStateChange,
    pasteFromClipboard,
    runAction,
    status,
    toggleFit,
    toggleViewportMode,
    viewportMode,
  ]);

  const onTextInput = (event: FormEvent<HTMLTextAreaElement>) => {
    if (composingRef.current || (event.nativeEvent as InputEvent).isComposing) return;
    const field = event.currentTarget;
    const text = field.value;
    if (text === '') return;
    field.value = '';
    viewerRef.current?.insertText(text, 'keyboard');
  };

  const onTextCompositionEnd = (event: ReactCompositionEvent<HTMLTextAreaElement>) => {
    composingRef.current = false;
    const field = event.currentTarget;
    const text = event.data || field.value;
    field.value = '';
    if (text !== '') viewerRef.current?.insertText(text, 'keyboard');
  };

  /**
   * Consumes the paste itself so it reaches the page exactly once: letting the
   * field keep the text would commit it again through the `input` path, and
   * letting it bubble would hand the same clipboard to the surrounding shell.
   */
  const onTextPaste = (event: ReactClipboardEvent<HTMLTextAreaElement>) => {
    const text = event.clipboardData.getData('text/plain');
    if (text === '') return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.value = '';
    viewerRef.current?.insertText(text);
  };

  const onTextKey = (event: ReactKeyboardEvent<HTMLTextAreaElement>, type: 'keyDown' | 'keyUp') => {
    if (event.nativeEvent.isComposing || isRemoteCompositionKey(event)) return;
    // The LOCAL paste chord must reach this field's own `paste` handler, not be
    // forwarded as a keystroke: preventDefault would cancel the native paste, and
    // sending the chord would make the remote Chrome paste the REMOTE clipboard.
    // keyUp is held to the same rule so the page never sees a release for a key
    // it never saw go down.
    if (isLocalPasteChord(event)) return;
    // Printable text is committed by the input and composition paths, which are
    // what virtual keyboards and IMEs reliably expose. Forwarding the key event
    // as well would type every character into the page twice. Editing keys,
    // navigation keys and hardware chords have no text path, so they stay here.
    if (printableKey(event)) return;
    event.preventDefault();
    viewerRef.current?.sendKey(
      {
        key: event.key,
        code: event.code,
        keyCode: event.keyCode,
        location: event.location,
        repeat: event.repeat,
        altKey: event.altKey,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        shiftKey: event.shiftKey,
        altGraph: event.getModifierState('AltGraph'),
      },
      type,
    );
  };

  const typeField = (
    <textarea
      ref={textInputRef}
      rows={1}
      disabled={!running || !connected}
      aria-label="Type into remote browser"
      placeholder="Type into page…"
      inputMode="text"
      {...{ [KEYBOARD_CAPTURE_ATTRIBUTE]: '' }}
      autoCapitalize="none"
      autoCorrect="off"
      spellCheck={false}
      className={
        hosted
          ? HIDDEN_TYPE_FIELD
          : 'min-h-[44px] min-w-[10rem] flex-1 resize-none rounded-control border border-border bg-surface px-2 py-2 text-ui text-fg outline-none placeholder:text-muted md:hidden'
      }
      onInput={onTextInput}
      onCompositionStart={() => {
        composingRef.current = true;
      }}
      onCompositionEnd={onTextCompositionEnd}
      onKeyDown={event => onTextKey(event, 'keyDown')}
      onKeyUp={event => onTextKey(event, 'keyUp')}
      onPaste={onTextPaste}
      onBlur={() => viewerRef.current?.releaseKeys()}
    />
  );

  return (
    <section
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-surface"
      aria-label="Shared remote browser"
    >
      {hosted && (
        <div className="md:hidden" data-browser-type-row="">
          {typeField}
        </div>
      )}
      {!hosted && (
        <>
          <RemoteBrowserStatusBar status={status} connection={connection} busy={busy} />
          {showPageTabs && <RemoteBrowserPageTabs status={status} busy={busy} onAction={runAction} />}
          {showNavigation && (
            <RemoteBrowserNavigation status={status} busy={busy} onAction={runAction} onInvalidAddress={reportError} />
          )}
          <RemoteBrowserControls
            status={status}
            connection={connection}
            busy={busy}
            fit={fit}
            viewportMode={viewportMode}
            onAction={runAction}
            onToggleFit={toggleFit}
            onToggleViewportMode={toggleViewportMode}
            onPasteFromClipboard={() => void pasteFromClipboard()}
            trailingControl={typeField}
          />
          {challenge !== null && <BrowserChallengeBanner challenge={challenge} />}
          {page?.pageError !== undefined && (
            <div role="alert" className="shrink-0 border-b border-err/30 bg-err-bg px-3 py-2 text-meta text-err">
              {page.pageError}
            </div>
          )}
          {error !== null && !noChrome && (
            <div
              role="alert"
              className="flex shrink-0 items-center gap-xs border-b border-err/30 bg-err-bg px-3 py-2 text-meta text-err"
            >
              <span className="min-w-0 flex-1 break-words">{error}</span>
              <button type="button" onClick={clearError} className="min-h-[44px] min-w-[44px] shrink-0 text-muted">
                Dismiss
              </button>
            </div>
          )}
        </>
      )}
      <div
        ref={screenRef}
        className="relative flex min-h-[240px] min-w-0 flex-1 flex-col bg-code-bg [&>.fy-remote-browser]:flex-1 [&>.fy-remote-browser]:rounded-none [&>.fy-remote-browser]:border-0 [&_.fy-remote-browser-canvas]:bg-code-bg"
      >
        <RemoteBrowserViewer
          ref={viewerRef}
          daemon={daemon}
          scope={scope}
          status={status}
          isActive={isActive}
          interactive
          fit={fit}
          showHeader={false}
          onDisplayStateChange={setDisplayState}
          onReloadPicture={reloadPicture}
          onHumanActivity={claim}
          awaitedSize={() =>
            askedRef.current !== null && now() - askedRef.current.at < 2_000 ? askedRef.current : null
          }
          onTouchInputFocus={() => textInputRef.current?.focus({ preventScroll: true })}
          socketFactory={socketFactory}
          createObjectUrl={createObjectUrl}
          revokeObjectUrl={revokeObjectUrl}
        />
        {loading && !hosted && (
          <div
            className="pointer-events-none absolute inset-x-0 top-0 z-10 h-0.5 bg-accent"
            role="status"
            aria-live="polite"
          >
            <span className="sr-only">Loading page…</span>
          </div>
        )}
        {!running && (
          <RemoteBrowserCover
            failed={unavailableReason !== null}
            pressable={waitingForPasskey || noChrome}
            data-browser-unavailable={
              waitingForPasskey
                ? 'passkey'
                : unheard
                  ? 'checking'
                  : noChrome
                    ? 'no-chrome'
                    : unavailableReason === null
                      ? 'stopped'
                      : 'error'
            }
          >
            {waitingForPasskey ? (
              <>
                <p className="mb-0 mt-3 text-ui font-medium text-fg">Confirm it’s you to use the browser</p>
                <p className="mb-0 mt-1 text-meta leading-base text-muted">
                  This machine asks for your passkey before this device can show or drive its browser. Nothing is
                  stopped.
                </p>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => runAction({ action: 'start' })}
                  className={REMOTE_BROWSER_COVER_BUTTON}
                >
                  Confirm with passkey
                </button>
              </>
            ) : unheard ? (
              <p className="mb-0 mt-3 text-ui font-medium text-muted">Checking the browser…</p>
            ) : noChrome ? (
              <NoChromeCover daemonId={daemon.daemonId} client={daemon.client} />
            ) : unavailableReason === null && computerRef.current !== undefined ? (
              <>
                <p className="mb-0 mt-3 text-ui font-medium text-fg">
                  This page was on {computerRef.current} and has closed there.
                </p>
                <p className="mb-0 mt-1 text-meta leading-base text-muted">
                  Its sign-ins are taken away there. The ferret can open it again or ask again.
                </p>
              </>
            ) : unavailableReason === null ? (
              <>
                <p className="mb-0 mt-3 text-ui font-medium text-fg">Browser is stopped</p>
                <p className="mb-0 mt-1 text-meta leading-base text-muted">
                  Start it here or run <code>fy browser start --session {scope.sessionId}</code>. Login state remains in
                  the persistent profile.
                </p>
              </>
            ) : (
              <>
                <p className="mb-0 mt-3 text-ui font-medium text-err">Browser unavailable</p>
                <p className="mb-0 mt-1 break-words text-meta leading-base text-err">{unavailableReason}</p>
              </>
            )}
          </RemoteBrowserCover>
        )}
      </div>
      {!hosted && <RemoteBrowserGovernor status={status} />}
    </section>
  );
}
