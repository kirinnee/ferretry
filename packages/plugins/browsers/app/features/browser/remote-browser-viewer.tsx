/**
 * Daemon-scoped remote browser display and its input channel.
 *
 * The display is a §14 stream session the carrier router opens — on the daemon's own address or a
 * rendezvous, whichever reaches it — so it works the same from a phone away from home as on the LAN.
 * Nothing about it is retained here or in a module cache: a PWA page can switch daemons while
 * preserving the same session id, and a stale viewer must never remain live.
 */

import {
  BROWSER_PAGE_CLOSED_REASON,
  type BrowserInputEvent,
  type BrowserStatus,
} from '../../../contract/wire/browser.ts';
import type {
  ClipboardEvent as ReactClipboardEvent,
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
  WheelEvent as ReactWheelEvent,
  Ref,
} from 'react';
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { useDocumentVisible } from '@ferretry/app/ui';
import { type BrowserDaemon, type BrowserSessionScope, sameBrowserDaemon } from '../../lib/scope.ts';
import { type LanePicture, PictureLane } from '../../lib/picture-lane.ts';
import type { PictureLayout } from '../../../contract/wire/picture-layout.ts';
import { useFingerOnPage } from './use-finger-on-page.ts';
import { REMOTE_BROWSER_COVER_BUTTON, RemoteBrowserCover } from './remote-browser-cover.tsx';
import { KEYBOARD_CAPTURE_ATTRIBUTE } from '@ferretry/app/ui';
import {
  decodeRemoteBrowserFrame,
  isLocalPasteChord,
  isRemoteCompositionKey,
  nextRemoteClickRun,
  type RemoteBrowserSocket,
  type RemoteBrowserSocketFactory,
  type RemoteClickRun,
  type RemoteKeyEvent,
  type RemotePointerButton,
  remoteBrowserSocketFactory,
  remoteCanvasPoint,
  remoteContainedRect,
  remoteInputModifiers,
  remoteKeyInput,
  remoteKeyRelease,
  remotePointerButton,
  stoppedRemotePicture,
  streamWantsConfirmation,
} from '../../lib/remote-browser.ts';

export type { RemoteBrowserSocket, RemoteBrowserSocketFactory };

/** The frame's on-screen box; a DOM fact, so it is injectable for tests. */
export interface RemoteFrameRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export type RemoteHumanActivity = 'pointer' | 'keyboard' | 'paste';

/** What the display is doing right now; the host maps it onto its own chrome. */
export type RemoteBrowserDisplayState = 'idle' | 'connecting' | 'live' | 'stopped' | 'disconnected';

/**
 * The narrow imperative seam a host needs to type into the page from OUTSIDE
 * the frame — a clipboard button, or the mobile text field a virtual keyboard
 * can actually reach. Deliberately three named methods on a ref rather than a
 * module-level socket registry: only the component that mounted this viewer can
 * drive it, and it disappears with the viewer.
 *
 * Each method reports whether the live transport accepted the input, so a caller
 * can tell "sent" apart from "silently dropped while disconnected".
 */
export interface RemoteBrowserViewerHandle {
  readonly insertText: (text: string, activity?: RemoteHumanActivity) => boolean;
  readonly sendKey: (event: RemoteKeyEvent, type: 'keyDown' | 'keyUp') => boolean;
  readonly releaseKeys: () => void;
  /** True while any pointer is held down on the picture: the host lays the page out anew only after it is let go, or a drag ends elsewhere. */
  readonly pointerHeld: () => boolean;
  /** The picture of `pageId` that is on screen now; nothing while another page's, or none, is. */
  readonly picture: (pageId: string) => Blob | undefined;
}

export interface RemoteBrowserViewerProps {
  readonly ref?: Ref<RemoteBrowserViewerHandle>;
  readonly daemon: BrowserDaemon;
  readonly scope: BrowserSessionScope;
  readonly status: BrowserStatus | null;
  readonly isActive?: boolean;
  /** Off by default: a read-only viewer must not be able to drive the page. */
  readonly interactive?: boolean;
  /** Fit scales the frame into its box; 1:1 shows its true pixels and scrolls. */
  readonly fit?: boolean;
  /** Standalone viewers label themselves; composed panes can use their own status bar. */
  readonly showHeader?: boolean;
  readonly reconnectAfterMs?: number;
  /** The display's transport; the carrier router's stream session unless a host substitutes one. */
  readonly socketFactory?: RemoteBrowserSocketFactory;
  readonly createObjectUrl?: (frame: Blob) => string;
  readonly revokeObjectUrl?: (url: string) => void;
  /** Has a picture drawn at another scale ready to show at once (see `defaultPreloadFrame`). Resolves when it can; a failure shows the picture anyway. */
  readonly preloadFrame?: (url: string, scale: number) => Promise<void>;
  readonly measureFrame?: () => RemoteFrameRect | null;
  /** Lets the host attribute the page's last actor without this owning HTTP. */
  readonly onHumanActivity?: (kind: RemoteHumanActivity) => void;
  /** Lets a touch surface focus the host-owned, mobile-keyboard-capable text field. */
  readonly onTouchInputFocus?: () => void;
  /** Publishes the transport state so the host's chrome can stay truthful. */
  readonly onDisplayStateChange?: (state: RemoteBrowserDisplayState) => void;
  /** Asks for a picture that stopped again. `false` when the ask did not get there; otherwise a picture, or the word that it stopped again, follows. */
  readonly onReloadPicture?: () => Promise<boolean>;
  /**
   * The layout this screen asked the daemon for a moment ago, until its picture is here (null when none is on its way). A press made
   * over a picture of another shape than that would land on something else in the new layout, so it is dropped, with its release.
   */
  readonly awaitedSize?: () => { readonly width: number; readonly height: number } | null;
  readonly now?: () => number;
}

/**
 * The longest text one input event carries. A text record is one complete frame and never split
 * (§14), so a long paste goes as several `insertText` events in order. 8000 UTF-16 units stays under
 * one record even when JSON escapes every one of them as `\\u00XX`.
 */
const INSERT_TEXT_CHUNK_UNITS = 8_000;

/** Splits text at the chunk size, never between the two halves of a surrogate pair. */
const insertTextChunks = (text: string): readonly string[] => {
  const chunks: string[] = [];
  let current = '';
  for (const character of text) {
    if (current.length + character.length > INSERT_TEXT_CHUNK_UNITS) {
      chunks.push(current);
      current = '';
    }
    current += character;
  }
  chunks.push(current);
  return chunks;
};
const defaultCreateObjectUrl = (frame: Blob): string => URL.createObjectURL(frame);
const defaultRevokeObjectUrl = (url: string): void => URL.revokeObjectURL(url);
/**
 * Decodes a picture whose scale differs from the one on screen BEFORE it replaces it. An image whose `srcset` changes density while its
 * new bytes are still loading is drawn with the OLD bytes at the NEW density, half its size (or twice it) for a moment: the whole box
 * jumps. Once the new picture is in the browser's list of available images the swap of `src` and `srcset` completes in the same
 * task, so the box is the CSS size before and after, and never anything else in between.
 */
const defaultPreloadFrame = async (url: string, scale: number): Promise<void> => {
  if (typeof Image === 'undefined') return;
  const probe = new Image();
  probe.srcset = `${url} ${String(scale)}x`;
  probe.src = url;
  if (typeof probe.decode === 'function') await probe.decode();
};

/**
 * The rectangle the PICTURE covers on screen. In Fit the image element fills its box and the stylesheet draws the picture inside it
 * (`object-fit: contain`, scaled UP as well as down, so a page that has another size than the panel is still large while its new
 * size is on its way); the picture's own shape is read from the image, and an image that has not one yet is its box.
 */
const pictureRect = (
  image: HTMLImageElement,
): DOMRect | { left: number; top: number; width: number; height: number } => {
  const box = image.getBoundingClientRect();
  return remoteContainedRect(box, { width: image.naturalWidth, height: image.naturalHeight });
};

const activePageId = (status: BrowserStatus | null): string | undefined =>
  status !== null && status.state === 'running' && 'activePageId' in status ? status.activePageId : undefined;

/**
 * Everything that decides which socket, and therefore which pixels, are this
 * viewer's. Deliberately NOT `(daemonId, sessionId)`: a re-pair keeps the daemon
 * id while rotating the base URL or the device token, and the frames arriving
 * over the old grant are then a different daemon-side browser's.
 */
interface ViewerTransport {
  readonly connection: BrowserDaemon;
  readonly scopeDaemonId: string;
  readonly sessionId: string;
}

const sameViewerTransport = (left: ViewerTransport, right: ViewerTransport): boolean =>
  left.scopeDaemonId === right.scopeDaemonId &&
  left.sessionId === right.sessionId &&
  sameBrowserDaemon(left.connection, right.connection);

/** A picture that arrived over the socket: which page it is of and which screen (page and transport) the viewer was on. */
interface Arrived extends LanePicture {
  readonly pageId: string;
  /** The layout size the page had when the picture was taken, when the daemon says. */
  readonly layout: PictureLayout | undefined;
  /** The number of the document it shows, when the daemon has told one for its page. */
  readonly document: number | undefined;
  readonly screen: number;
  readonly jpeg: Blob;
}

/** One page of one connection; the same name on another computer, or after a new pairing, is another page. */
interface RemotePageShown {
  readonly identity: number;
  readonly pageId: string | undefined;
}

/** A key that leads somewhere, a key that writes, or one that does neither (an arrow, a held Shift). */
const typed = (input: BrowserInputEvent): 'leads' | 'writes' | undefined => {
  if (input.kind === 'insertText') return 'writes';
  if (input.kind !== 'key' || input.type !== 'keyDown') return undefined;
  if (input.key === 'Enter') return 'leads';
  return input.text === undefined ? undefined : 'writes';
};

/** A picture that comes back later than this finds a person who has turned to something else: it takes no keys. */
const KEYS_BACK_WITHIN = 10_000;

/**
 * Renders only the latest JPEG frame. The daemon already coalesces frames; this
 * extra replacement prevents a slow React paint from turning the PWA into an
 * unbounded client-side queue.
 */
export function RemoteBrowserViewer({
  ref,
  daemon,
  scope,
  status,
  isActive = true,
  interactive = false,
  fit = true,
  showHeader = true,
  reconnectAfterMs = 1_200,
  socketFactory: injectedSocketFactory,
  createObjectUrl = defaultCreateObjectUrl,
  revokeObjectUrl = defaultRevokeObjectUrl,
  preloadFrame = defaultPreloadFrame,
  measureFrame,
  onHumanActivity,
  onTouchInputFocus,
  onDisplayStateChange,
  onReloadPicture,
  now = Date.now,
  awaitedSize,
}: RemoteBrowserViewerProps) {
  const [streamState, setDisplayState] = useState<RemoteBrowserDisplayState>('idle');
  /** The page whose live picture the daemon said stopped, until a picture of it comes; and whether it is being asked for again. */
  const [stopped, setStopped] = useState<{
    readonly pageId: string;
    readonly reloading: boolean;
    /** The page holds another document now, and its picture is on its way by itself: nothing went wrong. */
    readonly isNewDocument?: boolean;
  } | null>(null);
  const [frameUrl, setFrameUrl] = useState<string | null>(null);
  // The scale the CURRENT picture was drawn at, kept with it: both change in one render, so the picture is never shown at a size that belongs to another.
  const [frameScale, setFrameScale] = useState(1);
  /** The scale and arrival number of the picture on screen, and the number of the newest picture to have arrived (see `PictureLane`). */
  const shownScaleRef = useRef(1);
  const shownArrivalRef = useRef(0);
  const arrivalRef = useRef(0);
  /** Moves whenever the page or the transport the screen speaks for changes: a picture that arrived before that is of another screen. */
  const screenRef = useRef(0);
  /** Ends every picture still waiting to be decoded or shown (the lane of the attached socket, if any). */
  const dropPendingRef = useRef<(() => void) | null>(null);
  /**
   * The newest picture of a page the status has not named yet (a click can be answered before the status that says so), kept as bytes only. It is
   * shown when the status then names ITS page, and given up when another page is named, on a new connection and when the stream ends; a page that
   * stands still sends no second picture, so a picture thrown away here is a pane that waits for ever.
   */
  const earlyFrameRef = useRef<NonNullable<ReturnType<typeof decodeRemoteBrowserFrame>> | null>(null);
  /** Shows the early picture if it is the active page's (and gives it up either way); set by the attached stream, which owns the lane. */
  const showEarlyRef = useRef<(() => void) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [confirmable, setConfirmable] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const confirmationRef = useRef(false);
  const confirmNextRef = useRef(false);
  const previousUrlRef = useRef<string | null>(null);
  const previousTransportRef = useRef(0);
  const previousPageRef = useRef<string | undefined>(undefined);
  const identityRef = useRef(0);
  const transportRef = useRef<{ readonly identity: ViewerTransport; readonly generation: number } | null>(null);
  const activePageRef = useRef<string | undefined>(undefined);
  /** The page whose frame is painted right now: what every input says it is meant for. None while nothing is painted. */
  const paintedPageRef = useRef<string | undefined>(undefined);
  /** The layout size of the picture that is painted right now: what a press is counted with, and what every pointer input says it was made over. */
  const paintedLayoutRef = useRef<PictureLayout | undefined>(undefined);
  /** The number of the document that picture shows, once the daemon told one: every input names it, so each goes to the document it was made for. */
  const paintedDocumentRef = useRef<number | undefined>(undefined);
  /** The document each page holds, as the daemon last told it. */
  const documentsRef = useRef(new Map<string, number>());
  /** A new document was told and nothing of it is painted yet. */
  const documentComesRef = useRef(false);
  /** What the person sent last: something that leads to another page (Enter, a press), or something they write. */
  const lastSentRef = useRef<'leads' | 'writes' | undefined>(undefined);
  /** The document changed in the middle of what somebody wrote, so the change was not theirs: nothing typed goes in before they press into the new one. */
  const pressFirstRef = useRef(false);
  /** Something typed was turned away for want of that press: a phone's own field keeps the focus, so nothing else would say it. */
  const [pressAsked, setPressAsked] = useState(false);
  /** Each frame that has arrived but may not be painted yet, by its object URL: it counts as painted only once the image has loaded it. */
  const arrivedFramesRef = useRef(new Map<string, Pick<Arrived, 'pageId' | 'layout' | 'document' | 'jpeg'>>());
  const frameContainerRef = useRef<HTMLDivElement | null>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const frameRef = useRef<HTMLCanvasElement | null>(null);
  const sinkRef = useRef<HTMLTextAreaElement | null>(null);
  /** The page the keys' field is drawn for, and of which connection. */
  const sinkForRef = useRef<RemotePageShown | null>(null);
  /** The page somebody was writing into when its picture, and the keys' field with it, was taken away; until it is back, or the person goes elsewhere. */
  const writingRef = useRef<{ readonly page: RemotePageShown; readonly until: number } | null>(null);
  const nowRef = useRef(now);
  nowRef.current = now;
  const socketRef = useRef<RemoteBrowserSocket | null>(null);
  const pressedKeysRef = useRef(new Map<string, BrowserInputEvent>());
  const pressedPointersRef = useRef(new Map<number, RemotePointerButton>());
  const clickRunRef = useRef<RemoteClickRun | null>(null);
  const [inputRect, setInputRect] = useState<RemoteFrameRect | null>(null);
  const socketFactory = injectedSocketFactory ?? remoteBrowserSocketFactory;
  // Read by the attach effect, which is keyed on the transport GENERATION rather than these objects: a
  // host that rebuilds an equal scope every render must not reconnect the display every render.
  const daemonRef = useRef(daemon);
  const scopeRef = useRef(scope);
  daemonRef.current = daemon;
  scopeRef.current = scope;

  const running = status?.state === 'running';
  // A page nobody can see holds no stream: every frame it received would still be metered on a relay.
  const documentVisible = useDocumentVisible();
  const currentPageId = activePageId(status);
  // A MONOTONIC GENERATION, not a key string. This transport's identity includes
  // the device token, and a token belongs in no value that can reach a DOM
  // attribute, a persisted key or a log line — so the fields are compared and
  // only the resulting counter is carried around as the identity.
  const currentTransport: ViewerTransport = {
    connection: daemon,
    scopeDaemonId: scope.daemonId,
    sessionId: scope.sessionId,
  };
  if (transportRef.current === null || !sameViewerTransport(transportRef.current.identity, currentTransport)) {
    transportRef.current = { identity: currentTransport, generation: (transportRef.current?.generation ?? 0) + 1 };
  }
  const transportIdentity = transportRef.current.generation;
  const [renderedIdentity, setRenderedIdentity] = useState(transportIdentity);
  const [renderedPageId, setRenderedPageId] = useState(currentPageId);

  // Applied DURING RENDER, not in an effect. An effect runs after the commit, so
  // clearing there would still paint the previous connection's pixels once under
  // the new one's identity — the precise confusion this generation exists to
  // prevent. Only state is adjusted here; revoking the object URL and detaching
  // the socket are side effects and stay in the effects below.
  if (renderedIdentity !== transportIdentity) {
    setRenderedIdentity(transportIdentity);
    setRenderedPageId(currentPageId);
    setFrameUrl(null);
    setDisplayState('idle');
    setError(null);
    setConfirmable(false);
    setPressAsked(false);
    paintedPageRef.current = undefined;
    paintedLayoutRef.current = undefined;
    screenRef.current += 1;
  } else if (renderedPageId !== currentPageId) {
    // A status commit naming page B must never retain page A's already-painted
    // pixels. Doing this during render prevents that stale frame from reaching
    // even one commit while the one session socket remains attached.
    setRenderedPageId(currentPageId);
    setFrameUrl(null);
    paintedPageRef.current = undefined;
    paintedLayoutRef.current = undefined;
    screenRef.current += 1;
  }
  // Read by the socket listeners: a message, close or error that a superseded
  // transport delivers between this render and its own teardown must not be
  // able to repopulate the frame it was just cleared of.
  identityRef.current = transportIdentity;
  activePageRef.current = currentPageId;

  /**
   * The keys' field goes and comes with the picture (a page change, a new connection, a picture that stopped), and the focus went with it: whoever was
   * writing saw nothing and wrote into the air. The same page gives it back within a few seconds, and only if nobody has the focus. What was written
   * in between is not kept: it could land later where nobody meant it.
   */
  const placeSink = useCallback((field: HTMLTextAreaElement | null): void => {
    if (field === null) {
      // It still stands in the page at this moment.
      if (sinkForRef.current !== null && sinkRef.current !== null && document.activeElement === sinkRef.current)
        writingRef.current = { page: sinkForRef.current, until: nowRef.current() + KEYS_BACK_WITHIN };
      sinkRef.current = null;
      return;
    }
    sinkRef.current = field;
    const shown = { identity: identityRef.current, pageId: activePageRef.current };
    sinkForRef.current = shown;
    const writing = writingRef.current;
    // Another page that stands here ends it too: what comes after that is not what the person was writing into.
    writingRef.current = null;
    if (writing === null || nowRef.current() > writing.until || pressFirstRef.current) return;
    if (writing.page.identity !== shown.identity || writing.page.pageId !== shown.pageId) return;
    if (document.activeElement === document.body && document.hasFocus()) field.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    // A press or a focus outside the picture: the person is elsewhere now, and the page never takes the keys back from there.
    const goes = ({ target }: Event): void => {
      const picture = target instanceof Element ? target.closest('.fy-remote-browser-canvas') : null;
      if (picture === null || picture !== frameContainerRef.current) writingRef.current = null;
    };
    // Letters that go on while nobody has the focus are the very writing that was cut off; these two keys lead away.
    const leaves = ({ key }: KeyboardEvent): void => {
      if (key === 'Tab' || key === 'Escape') writingRef.current = null;
      // Written into the air while a new document comes: the rest of it waits for a press.
      else if (key.length === 1 && documentComesRef.current && document.activeElement === document.body)
        pressFirstRef.current = true;
    };
    document.addEventListener('pointerdown', goes, { capture: true, passive: true });
    document.addEventListener('focusin', goes, { capture: true, passive: true });
    document.addEventListener('keydown', leaves, { capture: true, passive: true });
    return () => {
      document.removeEventListener('keydown', leaves, { capture: true });
      document.removeEventListener('pointerdown', goes, { capture: true });
      document.removeEventListener('focusin', goes, { capture: true });
    };
  }, []);

  // The stream is up while its picture is not: said for the page on screen only, and a lost stream has its own words.
  const pictureGone = stopped !== null && stopped.pageId === currentPageId && streamState === 'live';
  const documentComes = pictureGone && stopped.isNewDocument === true;
  const pictureStopped = pictureGone && !documentComes;
  const displayState: RemoteBrowserDisplayState = pictureStopped ? 'stopped' : streamState;

  const viewport = status?.viewport;
  const canInteract = interactive && running && displayState !== 'idle' && !pictureGone;

  /**
   * Answers whether the live transport actually accepted the input. Every input names the page whose frame it was made over, so
   * the daemon can drop what is for a page the screen has just been moved off (another page, or another identity's Chrome)
   * instead of landing it on the new one; and nothing is sent while no frame is painted, e.g. between a page change and
   * the first frame of the new page.
   */
  /** Nothing typed goes in before a press; a field that is still drawn gives the focus up, or its edge would promise what does not happen. */
  const askForPress = useCallback((): void => {
    pressFirstRef.current = true;
    sinkRef.current?.blur();
  }, []);

  const sendInput = useCallback(
    (input: BrowserInputEvent): boolean => {
      const socket = socketRef.current;
      const page = paintedPageRef.current;
      const kind = typed(input);
      if (kind === 'writes' && documentComesRef.current) askForPress();
      if (socket === null || socket.readyState !== 1 || page === undefined) return false;
      if (kind !== undefined && pressFirstRef.current) {
        setPressAsked(true);
        return false;
      }
      // A pointer input also says the size of the picture it was made over, so the daemon can drop one whose page has another size now.
      const layout = input.kind === 'mouse' ? paintedLayoutRef.current : undefined;
      const shown = paintedDocumentRef.current;
      socket.send(
        JSON.stringify({
          ...input,
          pageId: page,
          ...(layout === undefined ? {} : { layout }),
          ...(shown === undefined ? {} : { document: shown }),
        }),
      );
      const isPress = input.kind === 'mouse' && input.type === 'mousePressed';
      if (isPress) {
        pressFirstRef.current = false;
        setPressAsked(false);
      }
      if (isPress || kind !== undefined) lastSentRef.current = isPress ? 'leads' : kind;
      return true;
    },
    [askForPress],
  );

  /**
   * Releases every key the page still believes is held. A transport loss can
   * happen between a key-down and its key-up, and losing focus mid-chord is
   * routine; without this the remote Chrome stays stuck in a modifier state.
   */
  const releasePressedKeys = useCallback(() => {
    const held = [...pressedKeysRef.current.values()].reverse();
    pressedKeysRef.current.clear();
    for (const pressed of held) {
      const release = remoteKeyRelease(pressed);
      if (release !== null) sendInput(release);
    }
  }, [sendInput]);

  /**
   * The one place a key becomes remote input, shared by the frame's own handlers
   * and by the host's handle. Retaining the key-down here is what lets EVERY
   * release path — blur, transport loss, unmount — unstick the remote Chrome,
   * including for keys that arrived from a host's mobile text field.
   */
  const pressKey = useCallback(
    (event: RemoteKeyEvent, type: 'keyDown' | 'keyUp'): boolean => {
      const input = remoteKeyInput(event, type);
      const id = event.code || event.key;
      if (type === 'keyDown') pressedKeysRef.current.set(id, input);
      else pressedKeysRef.current.delete(id);
      const delivered = sendInput(input);
      if (delivered) onHumanActivity?.('keyboard');
      return delivered;
    },
    [onHumanActivity, sendInput],
  );

  /**
   * Commits whole text instead of synthesized keystrokes. A virtual keyboard, an
   * IME and a clipboard all produce text that has no truthful key sequence, so
   * inventing one would type mojibake into the page.
   */
  const insertText = useCallback(
    (text: string, activity: RemoteHumanActivity = 'paste'): boolean => {
      if (text === '') return false;
      let delivered = false;
      for (const chunk of insertTextChunks(text)) delivered = sendInput({ kind: 'insertText', text: chunk });
      if (delivered) onHumanActivity?.(activity);
      return delivered;
    },
    [onHumanActivity, sendInput],
  );

  /** Pins the transparent surface to the image's actual letterboxed DOM box. */
  const measureInputSurface = useCallback(() => {
    const container = frameContainerRef.current;
    const image = imageRef.current;
    if (container === null || image === null) return;
    const containerRect = container.getBoundingClientRect();
    const imageRect = pictureRect(image);
    if (imageRect.width <= 0 || imageRect.height <= 0) {
      setInputRect(current => (current === null ? current : null));
      return;
    }
    const next: RemoteFrameRect = {
      left: imageRect.left - containerRect.left - container.clientLeft + container.scrollLeft,
      top: imageRect.top - containerRect.top - container.clientTop + container.scrollTop,
      width: imageRect.width,
      height: imageRect.height,
    };
    setInputRect(current =>
      current?.left === next.left &&
      current.top === next.top &&
      current.width === next.width &&
      current.height === next.height
        ? current
        : next,
    );
  }, []);

  const frameVisible = frameUrl !== null;
  useLayoutEffect(() => {
    if (!fit || !frameVisible) return;
    measureInputSurface();
    const container = frameContainerRef.current;
    const image = imageRef.current;
    if (container === null || image === null) return;
    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => {
            measureInputSurface();
          });
    observer?.observe(container);
    observer?.observe(image);
    window.addEventListener('resize', measureInputSurface);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measureInputSurface);
    };
  }, [fit, frameVisible, measureInputSurface]);

  useImperativeHandle(
    ref,
    () => ({
      insertText,
      sendKey: pressKey,
      releaseKeys: releasePressedKeys,
      pointerHeld: () => pressedPointersRef.current.size > 0,
      picture: pageId => {
        const shown = arrivedFramesRef.current.get(imageRef.current?.getAttribute('src') ?? '');
        return shown?.pageId === pageId ? shown.jpeg : undefined;
      },
    }),
    [insertText, pressKey, releasePressedKeys],
  );

  // The surface under the finger is gone (the picture stopped): nobody hears it lifted, and one still counted as down would leave every
  // later finger the second one, which does not scroll.
  useEffect(() => {
    if (!canInteract) pressedPointersRef.current.clear();
  }, [canInteract]);

  useEffect(() => {
    if (!interactive || !isActive || typeof window === 'undefined' || typeof document === 'undefined') return;
    const onWindowBlur = () => releasePressedKeys();
    const onVisibilityChange = () => {
      if (document.visibilityState !== 'visible') releasePressedKeys();
    };
    window.addEventListener('blur', onWindowBlur);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('blur', onWindowBlur);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [interactive, isActive, releasePressedKeys]);

  useEffect(
    () => () => {
      if (previousUrlRef.current !== null) revokeObjectUrl(previousUrlRef.current);
    },
    [revokeObjectUrl],
  );

  // The impure half of the same re-scope: the cleared frame's object URL is
  // released, and the input state that belonged to the previous daemon's page
  // is dropped rather than replayed against the new one.
  useEffect(() => {
    if (previousTransportRef.current === transportIdentity) return;
    previousTransportRef.current = transportIdentity;
    if (previousUrlRef.current !== null) revokeObjectUrl(previousUrlRef.current);
    previousUrlRef.current = null;
    previousPageRef.current = currentPageId;
    earlyFrameRef.current = null;
    documentsRef.current.clear();
    documentComesRef.current = false;
    pressFirstRef.current = false;
    lastSentRef.current = undefined;
    pressedKeysRef.current.clear();
    pressedPointersRef.current.clear();
    clickRunRef.current = null;
  }, [currentPageId, revokeObjectUrl, transportIdentity]);

  // Page changes do not own the transport, so they only retire a frame that
  // still belongs to the old active page. A matching new-page frame can arrive
  // during the commit/effect window; its page marker protects it from cleanup.
  useEffect(() => {
    if (previousPageRef.current === currentPageId) return;
    if (previousUrlRef.current !== null) revokeObjectUrl(previousUrlRef.current);
    previousUrlRef.current = null;
    previousPageRef.current = currentPageId;
    // A picture still being decoded for the old page must not draw under the new one, nor bind input to the old page.
    dropPendingRef.current?.();
    showEarlyRef.current?.();
    pressedKeysRef.current.clear();
    pressedPointersRef.current.clear();
    clickRunRef.current = null;
  }, [currentPageId, revokeObjectUrl]);

  useEffect(() => {
    if (!isActive || !running || !documentVisible) {
      setDisplayState('idle');
      // A browser that does not run is not asked again, so no word may still say that it is.
      if (!running) setError(null);
      return;
    }

    let disposed = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    // `transportIdentity` is captured deliberately: it is the identity THIS
    // socket speaks for, while the ref is whatever the pane is scoped to now.
    // React tears an effect down after the render that superseded it, so an
    // event can still arrive in between, and it must be judged against the live
    // scope rather than the one that attached the listener.
    const superseded = (): boolean => disposed || identityRef.current !== transportIdentity;
    const confirm = confirmNextRef.current;
    confirmNextRef.current = false;
    const socket = socketFactory(daemonRef.current, scopeRef.current, confirm ? { confirm: true } : undefined);
    socket.binaryType = 'arraybuffer';
    socketRef.current = socket;
    setDisplayState('connecting');
    // The picture of a document that is gone stays covered over a reconnect: only a picture ends that.
    setStopped(current => (current?.isNewDocument === true ? current : null));
    setError(retry > 0 ? 'Retrying remote display…' : null);

    // Pictures reach the screen through ONE lane per socket: at most one decode and one waiting picture, whatever the scale. A page switch,
    // this socket closing, a reconnect and an unmount all end what is pending (`drop`), and what finishes later is given up.
    const lane = new PictureLane<Arrived>({
      preload: preloadFrame,
      release: revokeObjectUrl,
      onScreen: () => ({ scale: shownScaleRef.current, arrival: shownArrivalRef.current }),
      current: picture =>
        !superseded() && picture.screen === screenRef.current && picture.pageId === activePageRef.current,
      show: picture => {
        const previousUrl = previousUrlRef.current;
        previousUrlRef.current = picture.url;
        previousPageRef.current = picture.pageId;
        // Not yet painted: the image still shows the frame before this one until it has loaded this, so input keeps naming that one's page.
        arrivedFramesRef.current.set(picture.url, {
          pageId: picture.pageId,
          layout: picture.layout,
          document: picture.document,
          jpeg: picture.jpeg,
        });
        if (picture.document === documentsRef.current.get(picture.pageId)) documentComesRef.current = false;
        shownScaleRef.current = picture.scale;
        shownArrivalRef.current = picture.arrival;
        setFrameUrl(picture.url);
        setFrameScale(picture.scale);
        if (previousUrl !== null) {
          arrivedFramesRef.current.delete(previousUrl);
          revokeObjectUrl(previousUrl);
        }
        setDisplayState('live');
        setStopped(current => (current?.pageId === picture.pageId ? null : current));
        setError(null);
      },
    });
    dropPendingRef.current = () => lane.drop();
    earlyFrameRef.current = null;
    const offerFrame = (frame: NonNullable<ReturnType<typeof decodeRemoteBrowserFrame>>): void => {
      arrivalRef.current += 1;
      const jpeg = new Blob([frame.jpegBytes], { type: 'image/jpeg' });
      lane.offer({
        url: createObjectUrl(jpeg),
        jpeg,
        scale: frame.scale,
        arrival: arrivalRef.current,
        pageId: frame.pageId,
        layout: frame.layout,
        document: documentsRef.current.get(frame.pageId),
        screen: screenRef.current,
      });
    };
    showEarlyRef.current = () => {
      const held = earlyFrameRef.current;
      earlyFrameRef.current = null;
      if (held !== null && held.pageId === activePageRef.current && !superseded()) offerFrame(held);
    };
    socket.addEventListener('open', () => {
      if (!superseded()) {
        confirmationRef.current = false;
        setConfirming(false);
        setConfirmable(false);
        releasePressedKeys();
        setDisplayState('live');
        setError(null);
      }
    });
    socket.addEventListener('message', event => {
      if (superseded() || !(event instanceof MessageEvent)) return;
      if (typeof event.data === 'string') {
        const said = stoppedRemotePicture(event.data);
        if (said === undefined) return;
        const { pageId, document: told } = said;
        const before = documentsRef.current.get(pageId);
        if (told !== undefined) documentsRef.current.set(pageId, told);
        if (earlyFrameRef.current?.pageId === pageId) earlyFrameRef.current = null;
        if (pageId === activePageRef.current) {
          // A picture still being decoded is older than this word and would take it back. What is held down is let go of while input still
          // counts as painted; from here nothing is painted, so nothing is sent to a page nobody can see.
          lane.drop();
          releasePressedKeys();
          paintedPageRef.current = undefined;
          paintedLayoutRef.current = undefined;
          // Said again of the document that stands already (a stream that came back) it is no new one.
          if (told !== undefined && before !== undefined && told !== before) {
            documentComesRef.current = true;
            if (lastSentRef.current === 'writes') askForPress();
          }
        }
        setStopped({ pageId, reloading: false, ...(told === undefined ? {} : { isNewDocument: true }) });
        return;
      }
      if (!(event.data instanceof ArrayBuffer)) return;
      const frame = decodeRemoteBrowserFrame(event.data);
      if (frame === null) return;
      const livePageId = activePageRef.current;
      // A frame is only truthful for the daemon's currently active page.
      if (frame.pageId !== livePageId) {
        // It still says that page's picture runs again.
        setStopped(current => (current?.pageId === frame.pageId ? null : current));
        // The status may be about to name this page: keep the newest such picture and show it then.
        earlyFrameRef.current = frame;
        return;
      }
      earlyFrameRef.current = null;
      offerFrame(frame);
    });
    socket.addEventListener('error', () => {
      if (!superseded()) setError('The authenticated remote display connection failed.');
    });
    socket.addEventListener('close', event => {
      if (superseded()) return;
      // A picture that was still being decoded when the stream ended must not mark it live again, or clear the reason it ended.
      lane.drop();
      earlyFrameRef.current = null;
      confirmationRef.current = false;
      setConfirming(false);
      setDisplayState('disconnected');
      // The page is gone and the browser runs on: a new stream begins on the page that is left, so it is asked for at once. Every other end
      // waits a moment first, the browser's own stop too: it may be up again before the status ever says so. Once the status says that it
      // does not run, this effect is taken down and its timer with it.
      if (event instanceof CloseEvent && event.code === 1000 && event.reason === BROWSER_PAGE_CLOSED_REASON) {
        setRetry(value => value + 1);
        return;
      }
      // A refusal asking again cannot change: say so, and leave the retry to the person.
      if (event instanceof CloseEvent && event.code === 1008) {
        setConfirmable(streamWantsConfirmation(event.reason));
        setError(
          streamWantsConfirmation(event.reason)
            ? 'Confirm it’s you to show the remote display.'
            : event.reason === ''
              ? 'The daemon refused the remote display.'
              : event.reason,
        );
        return;
      }
      setConfirmable(false);
      setError('Remote display disconnected; reconnecting…');
      reconnectTimer = setTimeout(() => {
        if (!disposed) setRetry(value => value + 1);
      }, reconnectAfterMs);
    });
    return () => {
      disposed = true;
      lane.drop();
      if (dropPendingRef.current !== null && socketRef.current === socket) dropPendingRef.current = null;
      if (socketRef.current === socket) showEarlyRef.current = null;
      earlyFrameRef.current = null;
      if (reconnectTimer !== undefined) clearTimeout(reconnectTimer);
      if (socket.readyState === 1) releasePressedKeys();
      pressedPointersRef.current.clear();
      if (socketRef.current === socket) socketRef.current = null;
      socket.close(1000, 'viewer detached');
    };
  }, [
    askForPress,
    createObjectUrl,
    preloadFrame,
    documentVisible,
    isActive,
    reconnectAfterMs,
    releasePressedKeys,
    retry,
    revokeObjectUrl,
    running,
    socketFactory,
    // The generation is the daemon, grant and session this display speaks for,
    // read through the refs above: without it the superseded gate would silently
    // freeze a stream that is still attached but no longer speaks for this pane.
    transportIdentity,
  ]);

  /** One ask at a time: the button comes back with the word that the picture stopped again, or when the ask did not get there. */
  const reloadPicture = async (): Promise<void> => {
    if (stopped === null || stopped.reloading || onReloadPicture === undefined) return;
    const asked = { pageId: stopped.pageId, reloading: true };
    setStopped(asked);
    if (!(await onReloadPicture()))
      setStopped(current => (current === asked ? { pageId: asked.pageId, reloading: false } : current));
  };

  useEffect(() => {
    onDisplayStateChange?.(displayState);
  }, [displayState, onDisplayStateChange]);

  /** Where the picture is on this screen, and the size the page has under it. */
  const pictureOnScreen = () => {
    // The image is authoritative: even if a host stylesheet accidentally grows
    // the transparent surface, letterbox clicks must not be mapped as page
    // pixels. Tests can still inject the same measurement seam as before.
    const rect =
      measureFrame?.() ??
      (imageRef.current === null ? null : pictureRect(imageRef.current)) ??
      frameRef.current?.getBoundingClientRect() ??
      null;
    if (rect === null || viewport === undefined) return null;
    // Counted with the layout of the picture that is painted, which is the one the person pressed over; the page's size in the last status
    // (every 2.5 s) is only for a picture that names none.
    return { rect, layout: paintedLayoutRef.current ?? viewport };
  };

  const framePoint = (event: { clientX: number; clientY: number }): { readonly x: number; readonly y: number } => {
    const picture = pictureOnScreen();
    if (picture === null) return { x: 0, y: 0 };
    const { rect, layout } = picture;
    return remoteCanvasPoint(rect, layout.width, layout.height, event.clientX, event.clientY);
  };

  const sendPointer = (
    event: ReactPointerEvent<HTMLElement>,
    type: 'mouseMoved' | 'mousePressed' | 'mouseReleased',
    releasedButton?: RemotePointerButton,
  ) => {
    const point = framePoint(event);
    // PointerEvent.detail is always 0, so the click run is tracked here from
    // time and distance, and the SAME count is sent on press and release.
    let clickCount = 0;
    if (type === 'mousePressed') {
      const run = nextRemoteClickRun(clickRunRef.current, point, now());
      clickRunRef.current = run;
      clickCount = run.count;
    } else if (type === 'mouseReleased') {
      clickCount = clickRunRef.current?.count ?? 1;
    }
    sendInput({
      kind: 'mouse',
      type,
      ...point,
      button: type === 'mouseMoved' ? 'none' : (releasedButton ?? remotePointerButton(event.button)),
      buttons: event.buttons,
      clickCount,
      modifiers: remoteInputModifiers(event),
    });
    if (type === 'mousePressed') onHumanActivity?.('pointer');
  };

  const droppedPointersRef = useRef(new Set<number>());
  /** This screen asked for another layout and its picture is not here yet: a press over the old picture would land on something else. */
  const layoutOnItsWay = (): boolean => {
    const wanted = awaitedSize?.() ?? null;
    const image = imageRef.current;
    return (
      wanted !== null &&
      image !== null &&
      Math.abs(image.naturalWidth / image.naturalHeight - wanted.width / wanted.height) > 0.01
    );
  };

  const pressTouch = (event: ReactPointerEvent<HTMLElement>): void => {
    onTouchInputFocus?.();
    sendPointer(event, 'mousePressed');
  };
  const sendWheel = (
    event: ReactPointerEvent<HTMLElement> | ReactWheelEvent<HTMLElement>,
    deltaX: number,
    deltaY: number,
  ) =>
    sendInput({
      kind: 'mouse',
      type: 'mouseWheel',
      ...framePoint(event),
      button: 'none',
      buttons: 0,
      deltaX,
      deltaY,
      modifiers: remoteInputModifiers(event),
    });
  const finger = useFingerOnPage({
    // Nothing is shown to a finger whose surface is gone: its press would never be let go of.
    shown: () =>
      canInteract && paintedPageRef.current !== undefined
        ? `${identityRef.current} ${paintedPageRef.current}`
        : undefined,
    press: pressTouch,
    scroll: (start, pixels) => {
      const picture = pictureOnScreen();
      if (picture === null) return;
      sendWheel(start, 0, (pixels * picture.layout.height) / Math.max(1, picture.rect.height));
      onHumanActivity?.('pointer');
    },
  });

  const beginPointer = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    // A press over a picture that is not painted yet goes nowhere, so it takes no focus either: the edge would promise what did not happen, and the
    // letters after it would reach a page in which nothing was chosen.
    if (paintedPageRef.current === undefined || layoutOnItsWay()) {
      droppedPointersRef.current.add(event.pointerId);
      event.preventDefault();
      return;
    }
    const alone = pressedPointersRef.current.size === 0;
    pressedPointersRef.current.set(event.pointerId, remotePointerButton(event.button));
    event.currentTarget.setPointerCapture(event.pointerId);
    if (event.pointerType === 'touch') {
      // Prevent the canvas's default focus from stealing focus back after
      // the pane moves it to its real textarea/IME seam.
      event.preventDefault();
      // At 1:1 the picture is larger than its box and a finger stays the mouse it was.
      if (!(fit && finger.down(event, alone))) pressTouch(event);
      return;
    }
    sendPointer(event, 'mousePressed');
  };

  const movePointer = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!finger.move(event)) sendPointer(event, 'mouseMoved');
  };

  const finishPointer = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const pressedButton = pressedPointersRef.current.get(event.pointerId);
    if (droppedPointersRef.current.delete(event.pointerId)) return;
    pressedPointersRef.current.delete(event.pointerId);
    if (!finger.up(event)) sendPointer(event, 'mouseReleased', pressedButton);
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
  };

  const onWheel = (event: ReactWheelEvent<HTMLElement>) => {
    event.preventDefault();
    sendWheel(event, event.deltaX, event.deltaY);
  };

  const onKey = (event: ReactKeyboardEvent<HTMLElement>, type: 'keyDown' | 'keyUp') => {
    // A composition (IME, dead key, accent menu) is not a key press: let it run in the text sink and
    // commit as `insertText` once the composed text is known.
    if (event.nativeEvent.isComposing || isRemoteCompositionKey(event)) return;
    // The LOCAL paste chord is deliberately not consumed: preventDefault here
    // cancels the page's own paste, so the frame's `paste` event would never
    // fire and the keystroke would instead paste the REMOTE clipboard.
    if (isLocalPasteChord(event)) return;
    event.preventDefault();
    // Held down since before the page had the keys: its press was made somewhere else, or was let go of when the picture went.
    if (type === 'keyDown' && event.repeat && !pressedKeysRef.current.has(event.code || event.key)) return;
    pressKey(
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

  /** Text the keyboard produced without a usable key press: composition, dead keys, a soft keyboard. */
  const commitSinkText = (sink: HTMLTextAreaElement, text: string) => {
    sink.value = '';
    insertText(text, 'keyboard');
  };

  const onPaste = (event: ReactClipboardEvent<HTMLElement>) => {
    const text = event.clipboardData.getData('text/plain');
    if (!text) return;
    event.preventDefault();
    insertText(text);
  };

  const label =
    displayState === 'live'
      ? 'Live display'
      : displayState === 'connecting'
        ? 'Connecting display…'
        : displayState === 'stopped'
          ? 'The live picture stopped.'
          : displayState === 'disconnected'
            ? 'Display disconnected — reconnecting…'
            : running
              ? 'Display idle'
              : 'Browser is not running';

  return (
    <section
      className="fy-remote-browser"
      aria-label="Remote browser display"
      data-display-state={displayState}
      data-interactive={canInteract ? true : undefined}
    >
      {showHeader && (
        <header className="fy-remote-browser-header">
          <span className="fy-eyebrow">Remote browser</span>
          <output aria-live="polite">{label}</output>
        </header>
      )}
      {/* Fit scales the frame down into its box; 1:1 shows the daemon's true
          pixels and lets the box scroll, which is the only way to read a desktop
          viewport on a phone without a lossy downscale.

          The stylesheet caps the frame at `max-width/max-height: 100%`, so 1:1
          has to lift that cap explicitly — without this the mode toggles its
          label and changes nothing on screen. */}
      <div
        ref={frameContainerRef}
        className="fy-remote-browser-canvas"
        data-fit={fit ? true : undefined}
        style={{
          alignItems: fit ? 'center' : 'flex-start',
          display: 'flex',
          justifyContent: fit ? 'center' : 'flex-start',
          overflow: fit ? 'hidden' : 'auto',
        }}
        aria-busy={displayState === 'connecting'}
      >
        {frameUrl ? (
          <img
            ref={imageRef}
            src={frameUrl}
            // A picture drawn sharper than 1 is described as such, so its own size is its CSS size at once, with the frame, never a render later.
            srcSet={frameScale === 1 ? undefined : `${frameUrl} ${String(frameScale)}x`}
            alt="Live remote browser frame"
            onLoad={event => {
              // The frame is on screen now, not when it arrived: only from here does input name its page.
              const painted = arrivedFramesRef.current.get(event.currentTarget.getAttribute('src') ?? '');
              if (painted !== undefined && !pictureGone) {
                paintedPageRef.current = painted.pageId;
                paintedLayoutRef.current = painted.layout;
                paintedDocumentRef.current = painted.document;
              }
              measureInputSurface();
            }}
            style={
              fit
                ? { flex: '0 1 auto', minHeight: 0, minWidth: 0 }
                : { flex: '0 0 auto', maxWidth: 'none', maxHeight: 'none' }
            }
          />
        ) : (
          <p>{running ? 'Waiting for the first frame…' : 'Start the browser to view its display.'}</p>
        )}
        {/* The input surface is a separate transparent layer over the frame.
            A read-only viewer renders none of it, so it exposes no focus stop
            and no handlers rather than an inert element that looks live. */}
        {canInteract && frameUrl !== null && viewport !== undefined && (
          <>
            <textarea
              ref={placeSink}
              className="fy-remote-browser-sink"
              {...{ [KEYBOARD_CAPTURE_ATTRIBUTE]: '' }}
              aria-label="Live remote page; click to send pointer and keyboard input. Shift+Escape returns to Ferretry."
              autoCapitalize="off"
              autoComplete="off"
              autoCorrect="off"
              inputMode="none"
              // Whoever comes here by themselves sees what stands here. The page itself gives the focus back only where nothing is waiting for a press.
              onFocus={() => {
                pressFirstRef.current = false;
                setPressAsked(false);
              }}
              rows={1}
              spellCheck={false}
              // Uncontrolled and always empty: it exists only so the browser will run IME and dead-key
              // composition; the committed text leaves through `insertText`, never through this value.
              onKeyDown={event => onKey(event, 'keyDown')}
              onKeyUp={event => onKey(event, 'keyUp')}
              onPaste={onPaste}
              onBlur={releasePressedKeys}
              onCompositionEnd={event => commitSinkText(event.currentTarget, event.data)}
              onInput={event => {
                if ('isComposing' in event.nativeEvent && event.nativeEvent.isComposing === true) return;
                commitSinkText(event.currentTarget, event.currentTarget.value);
              }}
            />
            <canvas
              ref={frameRef}
              className="fy-remote-browser-input"
              // In Fit, layout measurement pins this surface to the image's exact
              // letterboxed rectangle. At 1:1, both stay at the negotiated pixel
              // size at the scroll box's top-left.
              width={viewport.width}
              height={viewport.height}
              style={
                fit
                  ? inputRect === null
                    ? { height: 0, inset: 'auto', visibility: 'hidden', width: 0 }
                    : {
                        height: inputRect.height,
                        inset: 'auto',
                        left: inputRect.left,
                        maxHeight: 'none',
                        maxWidth: 'none',
                        top: inputRect.top,
                        width: inputRect.width,
                      }
                  : { height: viewport.height, maxHeight: 'none', maxWidth: 'none', width: viewport.width }
              }
              tabIndex={-1}
              {...{ [KEYBOARD_CAPTURE_ATTRIBUTE]: '' }}
              onFocus={() => sinkRef.current?.focus()}
              onPointerDown={beginPointer}
              onPointerMove={movePointer}
              onPointerUp={finishPointer}
              onPointerCancel={finishPointer}
              onWheel={onWheel}
              onKeyDown={event => onKey(event, 'keyDown')}
              onKeyUp={event => onKey(event, 'keyUp')}
              onPaste={onPaste}
              onBlur={releasePressedKeys}
              onContextMenu={event => event.preventDefault()}
            />
          </>
        )}
      </div>
      {pressAsked && canInteract && (
        <p
          role="status"
          data-remote-browser-press-first=""
          className="pointer-events-none absolute inset-x-panel bottom-3 m-0 mx-auto w-fit rounded-control border border-border bg-surface px-3 py-2 text-center text-ui text-fg"
        >
          The page changed while you were typing. Tap into it first.
        </p>
      )}
      {documentComes && frameUrl !== null && (
        <RemoteBrowserCover late data-remote-browser-new-document="">
          <p role="status" className="mb-0 mt-3 text-ui font-medium text-muted">
            A new page is opening…
          </p>
        </RemoteBrowserCover>
      )}
      {pictureStopped && (
        <RemoteBrowserCover failed pressable data-remote-browser-stopped="">
          <p role="status" className="mb-0 mt-3 text-ui font-medium text-fg">
            The live picture stopped.
          </p>
          <p className="mb-0 mt-1 text-ui text-muted">
            The page keeps changing or does not answer, so it could not be checked for passwords.
          </p>
          {onReloadPicture !== undefined && (
            <button
              type="button"
              disabled={stopped?.reloading === true}
              onClick={() => void reloadPicture()}
              className={REMOTE_BROWSER_COVER_BUTTON}
            >
              Reload it
            </button>
          )}
        </RemoteBrowserCover>
      )}
      {error && (
        <div className="fy-remote-browser-error" role="status">
          <span>{error}</span>
          <button
            type="button"
            disabled={confirming}
            onClick={() => {
              if (!confirmationRef.current) setRetry(value => value + 1);
            }}
          >
            Retry display
          </button>
          {confirmable && (
            <button
              type="button"
              data-remote-browser-confirm=""
              disabled={confirming}
              onClick={() => {
                if (confirmationRef.current) return;
                confirmationRef.current = true;
                confirmNextRef.current = true;
                setConfirming(true);
                setRetry(value => value + 1);
              }}
            >
              Confirm with passkey
            </button>
          )}
        </div>
      )}
    </section>
  );
}
