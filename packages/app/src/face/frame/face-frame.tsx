import { useCallback, useEffect, useRef, useState } from 'react';
import {
  FACE_LIMITS,
  type FaceEnd,
  type FaceFile,
  type FacePart,
  type FacePlace,
  type FaceProblem,
  type FaceWorld,
  faceWorldProblem,
} from '../../fy-render/bounds.ts';
import { FY_RENDER_HTML_PAGE_TOKENS, FY_RENDER_HTML_TOKENS } from '../../fy-render/html-kit.ts';
import { type AppToFrame, type FacePaint, problemOf, readFromFrame } from './port.ts';

/**
 * A FACE ON THE SCREEN (docs/fy-face.md): one React part around the sealed frame `/fy-face.html`. The ferret's code runs in a Worker inside it
 * (`scripts/face-shell/`), and this part is all the rest of the app ever sees of it: a file, a world and colours go in; places for our
 * real parts, presses and an end come out.
 *
 * IT HOLDS NOTHING PRIVATE. Its props are the file, a level 1 world (checked again here and in the frame) and values already on the
 * screen. No connection, no session id, no word somebody typed.
 *
 * TRUST IS `event.source`, never the origin: one `shell-ready` from this frame's own window buys a private port, every later global
 * message is ignored, and what comes over the port is read field by field (`readFromFrame`).
 *
 * IT ENDS ONCE. A face that stopped is taken out of the page, and `onEnded` says why; what a person then reads is the app's.
 */
export interface FaceFrameProps {
  /** A new file is a new `key`: a running face never changes its code. */
  readonly file: FaceFile;
  /** At most `FACE_LIMITS.worldsPerSecond` are sent on; the last one always arrives. */
  readonly world: FaceWorld;
  readonly paint: FacePaint;
  /** The accessible name of the frame. */
  readonly title: string;
  /** Not shown: no pixel, no focus, no press, nothing is laid out, and our own words for its code (`every`, `face`) stand still. It stays
   * alive, and code that starts a timer by itself goes on. */
  readonly shown: boolean;
  /** The first drawing stands. */
  readonly onReady?: () => void;
  /** Every hole for a real part, in pixels of the frame, whenever one came, went or moved. */
  readonly onParts?: (parts: readonly FacePart[]) => void;
  readonly onOpen: (id: number) => void;
  readonly onClose: () => void;
  readonly onGo: (place: FacePlace) => void;
  /** Escape was pressed inside the frame, where the app cannot hear it. */
  readonly onEscape?: () => void;
  /** Something is wrong and the face goes on. */
  readonly onProblem?: (problem: FaceProblem) => void;
  readonly onEnded: (why: FaceEnd, problem?: FaceProblem) => void;
}

/** Not exported: nothing else may frame it. */
const FACE_SHELL_URL = '/fy-face.html';
/** The shell is one small file of ours; a phone that has not read it by then will not. */
const SHELL_MS = 15_000;
/**
 * The app looks at itself this often. Every pause over `LATE_MS` is added up, and more than `MOST_LATE_MS` of them within `LATELY_MS` end the
 * face: a drawing that holds the app, rests, and holds it again is ended too. It is the net under every other limit, so it also looks
 * while the face is hidden. The time an app was behind another one, or a computer slept, is nobody's pause: the browser says so, or the
 * page's own clock stood. Where neither is so, a pause of a minute is a computer that slept, once in ten minutes.
 */
const LOOK_MS = 500;
const LATE_MS = 250;
const LATELY_MS = 15_000;
const MOST_LATE_MS = 3_000;
const SLEPT_MS = 60_000;
const SLEEP_AGAIN_MS = 600_000;

const PAGE_TOKENS: ReadonlySet<string> = new Set(FY_RENDER_HTML_PAGE_TOKENS);

/** The app's colours where `element` stands, for {@link FaceFrameProps.paint}. */
export const facePaint = (element: Element, scheme: FacePaint['scheme']): FacePaint => {
  const computed = getComputedStyle(element);
  const tokens: Record<string, string> = {};
  for (const name of FY_RENDER_HTML_TOKENS) {
    const value = PAGE_TOKENS.has(name) ? '' : computed.getPropertyValue(`--${name}`).trim();
    if (value !== '') tokens[name] = value;
  }
  return { scheme, tokens };
};

export function FaceFrame(props: FaceFrameProps) {
  const { file, world, paint, title, shown } = props;
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const portRef = useRef<MessagePort | null>(null);
  const [over, setOver] = useState(false);
  /** By ref, so a new callback or a new world never starts the face again. */
  const latest = useRef(props);
  useEffect(() => {
    latest.current = props;
  });

  const say = useCallback((message: AppToFrame): void => portRef.current?.postMessage(message), []);
  const worldTimer = useRef<number | undefined>(undefined);
  const worldAt = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the world is read from `latest` when it is sent
  useEffect(() => {
    if (worldTimer.current !== undefined) return;
    const send = (): void => {
      worldTimer.current = undefined;
      const now = latest.current.world;
      if (portRef.current === null) return;
      const problem = faceWorldProblem(now);
      if (problem !== undefined) {
        latest.current.onProblem?.(problemOf(problem));
        return;
      }
      worldAt.current = Date.now();
      say({ kind: 'world', world: now });
    };
    const wait = worldAt.current + 1_000 / FACE_LIMITS.worldsPerSecond - Date.now();
    worldTimer.current = window.setTimeout(send, Math.max(0, wait));
  }, [world, say]);
  useEffect(() => () => window.clearTimeout(worldTimer.current), []);
  useEffect(() => say({ kind: 'paint', paint }), [paint, say]);
  useEffect(() => {
    say({ kind: 'shown', shown });
    // Some browsers leave the focus in a frame that is hidden, and the keys would go on to it.
    if (!shown && document.activeElement === frameRef.current) frameRef.current?.blur();
  }, [shown, say]);

  const { code, codeLine, css } = file;
  useEffect(() => {
    const frame = frameRef.current;
    if (frame === null || over) return;
    let port: MessagePort | null = null;
    let done = false;
    let ready = false;
    let beat = Date.now();
    let look = Date.now();
    let ticked = performance.now();
    let away = document.visibilityState !== 'visible';
    let late: { readonly at: number; readonly ms: number }[] = [];
    let slept = Number.NEGATIVE_INFINITY;

    const end = (why: FaceEnd, problem?: FaceProblem): void => {
      if (done) return;
      done = true;
      setOver(true);
      latest.current.onEnded(why, problem);
    };
    const hear = (event: MessageEvent): void => {
      const message = readFromFrame(event.data);
      if (message === null || done) return;
      beat = Date.now();
      const { current } = latest;
      if (message.kind === 'drawn' && !ready) {
        ready = true;
        current.onReady?.();
      }
      if (message.kind === 'parts') current.onParts?.(message.parts);
      if (message.kind === 'problem') current.onProblem?.(problemOf(message.words, message.line));
      if (message.kind === 'ended') end(message.why, message.problem);
      if (!current.shown) return;
      if (message.kind === 'open' && current.world.ferrets.some(({ id }) => id === message.id))
        current.onOpen(message.id);
      if (message.kind === 'close') current.onClose();
      if (message.kind === 'go') current.onGo(message.place);
      if (message.kind === 'escape') current.onEscape?.();
    };
    const meet = (event: MessageEvent): void => {
      if (port !== null || event.source === null || event.source !== frame.contentWindow) return;
      if (event.data?.kind !== 'shell-ready') return;
      window.removeEventListener('message', meet);
      const channel = new MessageChannel();
      port = channel.port1;
      port.onmessage = hear;
      portRef.current = port;
      beat = Date.now();
      // What the app lost while it started itself is not the face's.
      late = [];
      worldAt.current = Date.now();
      frame.contentWindow?.postMessage({ kind: 'init' }, '*', [channel.port2]);
      const { current } = latest;
      say({ code, codeLine, css, kind: 'start', paint: current.paint, world: current.world });
      if (!current.shown) say({ kind: 'shown', shown: false });
    };
    /** How long the app stood still since the last look, and that look is now. */
    const lost = (now: number): { readonly asleep: number; readonly behind: number } => {
      const tick = performance.now();
      const asleep = now - look - LOOK_MS;
      const behind = Math.min(asleep, tick - ticked - LOOK_MS);
      look = now;
      ticked = tick;
      return { asleep, behind };
    };
    // A phone stops an app that goes behind another one at once, so no look falls into that time. What stood still BEFORE it went counts.
    const wentAway = (): void => {
      const now = Date.now();
      const { behind } = lost(now);
      // More than a minute is not a drawing: a phone stopped a busy app and could only tell it afterwards.
      if (!away && behind > LATE_MS && behind <= SLEPT_MS) late.push({ at: now, ms: behind });
      away = true;
    };
    const cameBack = (): void => {
      beat = Date.now();
      lost(beat);
      away = document.visibilityState !== 'visible';
    };
    const turned = (): void => (document.visibilityState === 'visible' ? cameBack() : wentAway());
    const comings = [
      [document, 'visibilitychange', turned],
      [document, 'freeze', wentAway],
      [document, 'resume', cameBack],
      [window, 'pagehide', wentAway],
      [window, 'pageshow', cameBack],
    ] as const;
    /** Two watches in one: the frame that says nothing any more, and an app that stands still itself while a face is on the screen. */
    const watch = window.setInterval(() => {
      const now = Date.now();
      const { asleep, behind } = lost(now);
      if (away || document.visibilityState !== 'visible') {
        // This look is forgiven also where the browser tells the coming back a moment later, or never. The next one counts.
        away = document.visibilityState !== 'visible';
        beat = now;
        return;
      }
      if (behind > SLEPT_MS && now - slept > SLEEP_AGAIN_MS) {
        beat = now;
        slept = now;
        return;
      }
      if (behind > LATE_MS) late.push({ at: now, ms: behind });
      late = late.filter(({ at }) => now - at < LATELY_MS);
      if (late.reduce((sum, { ms }) => sum + ms, 0) > MOST_LATE_MS) {
        end('slow');
        return;
      }
      // What the app itself slept through was not the frame's silence.
      if (asleep > LATE_MS) beat = Math.min(now, beat + asleep);
      if (now - beat > (port === null ? SHELL_MS : FACE_LIMITS.silentMs + 1_000)) end('closed');
    }, LOOK_MS);
    // The first `load` after `src` is our shell. A second one is the frame having been sent somewhere else.
    let loads = 0;
    const loaded = (): void => {
      loads += 1;
      if (loads > 1) end('left');
    };
    window.addEventListener('message', meet);
    for (const [where, what, then] of comings) where.addEventListener(what, then);
    frame.addEventListener('load', loaded);
    frame.src = FACE_SHELL_URL;
    return () => {
      done = true;
      window.clearInterval(watch);
      for (const [where, what, then] of comings) where.removeEventListener(what, then);
      window.removeEventListener('message', meet);
      frame.removeEventListener('load', loaded);
      port?.close();
      portRef.current = null;
    };
  }, [code, codeLine, css, over, say]);

  if (over) return null;
  return (
    <iframe
      aria-hidden={!shown}
      className="fy-face-frame"
      inert={!shown}
      ref={frameRef}
      referrerPolicy="no-referrer"
      /** NO `allow-same-origin`, and nothing else either. */
      sandbox="allow-scripts"
      style={{
        border: 0,
        colorScheme: paint.scheme,
        display: 'block',
        height: '100%',
        // Not `display: none`: the frame would lose its size, and every hole with it. Never `visible`: that would win over a hidden layer.
        ...(shown ? {} : { visibility: 'hidden' }),
        width: '100%',
      }}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a face is what a person presses and plays with
      tabIndex={0}
      title={title}
    />
  );
}
