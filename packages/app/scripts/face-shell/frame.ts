/**
 * The visible sealed frame: OUR code only. It starts the face's code in a Worker, draws what comes back through the drawer, measures
 * the holes for our real parts, and passes on taps and six keys. No byte of the face runs in this document: the policy's `script-src` holds
 * one hash, ours, and `worker-src blob:` lets this file start the Worker, which inherits the policy.
 *
 * EVERY MESSAGE OF THE WORKER IS HOSTILE until `readFromFace` has read it, and nothing it can say does more than draw, open a chat, close
 * it, or go to one of our three pages.
 */
import {
  type AppToFrame,
  FACE_WIRE,
  type FacePaint,
  faceKeyOf,
  type FrameToApp,
  problemOf,
  readFromFace,
  type ToFace,
} from '../../src/face/frame/port.ts';
import {
  FACE_LIMITS,
  FACE_PART_NAMES,
  type FaceEnd,
  type FacePart,
  type FaceProblem,
  type FaceWorld,
  faceWorldProblem,
} from '../../src/fy-render/bounds.ts';
import { admittedFyRenderHtmlTokens } from '../../src/fy-render/html-kit.ts';
import { WATCHED } from './css.ts';
import { createDrawer, type Drawer, DrawingRefused } from './drawer.ts';
import { FACE_LOOK, faceTokenName } from './look.ts';

/** `worker-helper.ts`, built and put here as text by `build-face-shell.ts`. */
declare const FACE_HELPER: string;

interface Code {
  send(message: ToFace): void;
  end(): void;
}

/** The face's code stands in a `try`, because Safari tells nobody, not even us, what a script from memory died of. */
const BEFORE = `${FACE_HELPER}\ntry {\n`;
const AFTER = '\n} catch (error) { fyFaceFailed(error); }';
const LINES_BEFORE = BEFORE.split('\n').length - 1;

const startWorker = (
  source: string,
  hear: (data: unknown) => void,
  error: (event: ErrorEvent, started: boolean) => void,
): Code => {
  let started = false;
  // ONE classic file. A module Worker from a blob address does not start in a sealed frame of Chrome or Safari, and an
  // address taken back at once loses the frame's origin in Safari: it is given back at the first answer.
  const address = URL.createObjectURL(new Blob([BEFORE, source, AFTER], { type: 'text/javascript' }));
  const worker = new Worker(address);
  worker.addEventListener('message', event => {
    started = true;
    URL.revokeObjectURL(address);
    hear(event.data);
  });
  worker.addEventListener('error', event => error(event, started));
  return { end: () => worker.terminate(), send: message => worker.postMessage(message) };
};

/** The holes in the drawing: which part of ours belongs there, for which ferret of this world, and where it is now. */
const holesOf = (root: ParentNode, ids: ReadonlySet<number>): FacePart[] =>
  Array.from(root.querySelectorAll('fy-part')).flatMap(hole => {
    const name = FACE_PART_NAMES.find(known => known === hole.getAttribute('name'));
    const ferret = Number(hole.getAttribute('ferret'));
    if (name === undefined || !ids.has(ferret)) return [];
    const { x, y, width, height } = hole.getBoundingClientRect();
    return [{ ferret, h: Math.round(height), name, w: Math.round(width), x: Math.round(x), y: Math.round(y) }];
  });

export const startFaceFrame = (): Drawer => {
  const look = new CSSStyleSheet();
  look.replaceSync(FACE_LOOK);
  document.adoptedStyleSheets = [look];
  const root = document.createElement('div');
  root.id = 'face';
  document.body.appendChild(root);
  const drawer = createDrawer(root);

  let app: MessagePort | null = null;
  let code: Code | null = null;
  let css = '';
  let codeLine = 1;
  let ids: ReadonlySet<number> = new Set();
  let shown = true;
  let stands = false;
  let waiting: string | null = null;
  let heard = Date.now();
  let messages = 0;
  let rest = 0;
  let acted = 0;
  let holes = '[]';
  let said = '';

  const tell = (message: FrameToApp): void => app?.postMessage(message);
  const end = (why: FaceEnd, problem?: FaceProblem): void => {
    if (code === null) return;
    code.end();
    code = null;
    waiting = null;
    drawer.clear();
    tell({ kind: 'ended', why, ...(problem === undefined ? {} : { problem }) });
  };
  /** Before the first drawing stands there is nothing to go on with, so the same mistake ends the face. */
  const wrong = (problem: FaceProblem): void => {
    if (!stands) {
      end('failed', problem);
      return;
    }
    const now = JSON.stringify(problem);
    if (now !== said) tell({ kind: 'problem', ...problem });
    said = now;
  };
  /** A line of the Worker's file as a line of the face's file; our own lines have none. */
  const inFile = (line: number | undefined): number | undefined =>
    line === undefined || line <= LINES_BEFORE ? undefined : line - LINES_BEFORE - 1 + codeLine;

  const measure = (): void => {
    const all = holesOf(root, ids);
    if (all.length > FACE_LIMITS.parts)
      wrong(problemOf(`more than ${FACE_LIMITS.parts} places for real parts: only the first ones are filled`));
    const parts = all.slice(0, FACE_LIMITS.parts);
    const now = JSON.stringify(parts);
    if (now === holes) return;
    holes = now;
    tell({ kind: 'parts', parts });
  };

  const paint = (): void => {
    // Hidden, nothing is laid out: the last drawing waits here until the face is shown. Only the first one may stand ready before.
    if (!shown && stands) return;
    const html = waiting;
    waiting = null;
    if (html === null) return;
    const from = performance.now();
    // A heavy drawing sixty times a second would hold the app all the time: after each one the face rests three times as long as it took.
    requestAnimationFrame(() => {
      const now = performance.now();
      const pause = Math.min(FACE_WIRE.longestRestMs, 3 * (now - from - 20));
      rest = now + pause;
      if (pause > 0) setTimeout(() => code?.send({ kind: 'next' }), pause);
      else code?.send({ kind: 'next' });
    });
    try {
      drawer.draw(html, css);
      stands = true;
      tell({ kind: 'drawn' });
      measure();
    } catch (error) {
      wrong(problemOf(error instanceof DrawingRefused ? error.message : 'the drawing could not be read'));
    }
  };

  const tooMany = (): boolean => {
    messages += 1;
    return messages > FACE_WIRE.messagesPerSecond;
  };
  const hear = (data: unknown): void => {
    if (code === null) return;
    heard = Date.now();
    if (tooMany()) {
      end('flood');
      return;
    }
    const message = readFromFace(data);
    if (message === null || message.kind === 'pong') return;
    if (message.kind === 'draw') {
      // Only the last drawing before a picture is drawn, so 60 a second is the most.
      if (waiting === null) {
        const wait = rest - performance.now();
        if (wait > 0) setTimeout(() => requestAnimationFrame(paint), wait);
        else requestAnimationFrame(paint);
      }
      waiting = message.html;
      return;
    }
    if (message.kind === 'failed') {
      wrong(problemOf(message.words, inFile(message.line)));
      return;
    }
    // What the code does by itself, without a finger on it: rarely, and never while something real covers the face.
    const now = Date.now();
    if (!shown || now - acted < FACE_WIRE.actEveryMs || (message.kind === 'open' && !ids.has(message.id))) return;
    acted = now;
    tell(message);
  };

  let looked = Date.now();
  setInterval(() => {
    tell({ kind: 'beat' });
    messages = 0;
    const now = Date.now();
    // What the frame itself slept through (a phone with the app behind another one, a closed laptop) was not the code's silence.
    heard = Math.min(now, heard + Math.max(0, now - looked - FACE_WIRE.pingMs));
    looked = now;
    if (document.visibilityState !== 'visible') heard = now;
    if (now - heard > FACE_LIMITS.silentMs) end('silent');
    code?.send({ kind: 'ping' });
  }, FACE_WIRE.pingMs);

  const again = (): void => fit(drawer.stillFits);
  /** Weighed in the same turn as the change was heard, so before the browser paints it. */
  const fit = (asked: () => boolean): void => {
    if (code === null) return;
    if (asked()) {
      measure();
      return;
    }
    drawer.clear();
    wrong(problemOf('the drawing is too heavy for this window'));
  };
  window.addEventListener('resize', again);
  for (const question of WATCHED) matchMedia(question).addEventListener('change', again);
  // A hole also moves when something is scrolled, and with an animation, which tells nobody.
  document.addEventListener('scroll', measure, { capture: true, passive: true });
  setInterval(() => {
    if (code !== null && shown && holes !== '[]') measure();
  }, 250);

  const press = (at: Element | null, x: number, y: number): boolean => {
    const pressed = at?.closest('[data-open], [data-go], [data-tap]');
    if (!pressed || code === null || !shown) return false;
    const [ferret, place, tapped] = ['data-open', 'data-go', 'data-tap'].map(kind => pressed.getAttribute(kind));
    const open = Number(ferret);
    if (ids.has(open)) tell({ id: open, kind: 'open' });
    // The drawer let only our own places through.
    if (typeof place === 'string') tell({ kind: 'go', place: place as 'home' });
    if (typeof tapped === 'string') {
      const [name = '', ...value] = tapped.split(':');
      code.send({ kind: 'tap', name, value: value.join(':'), x: Math.round(x), y: Math.round(y) });
    }
    return true;
  };
  document.addEventListener('click', event => press(event.target as Element | null, event.clientX, event.clientY));
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      tell({ kind: 'escape' });
      return;
    }
    // Never a letter or a number: a painted password field gets nothing.
    const key = faceKeyOf(event.key);
    if (!shown || key === undefined || event.ctrlKey || event.metaKey || event.altKey) return;
    const at = document.activeElement;
    if ((key === 'enter' || key === 'space') && at !== null && at !== document.body) {
      // A real button presses itself; a drawn one is pressed here. Either way the key was for it, not for the game.
      if (at.localName === 'button') return;
      const { x, y, width, height } = at.getBoundingClientRect();
      if (!event.repeat && press(at, x + width / 2, y + height / 2)) {
        event.preventDefault();
        return;
      }
    }
    code?.send({ key, kind: 'key' });
  });

  const dress = ({ scheme, tokens }: FacePaint): boolean => {
    const { style } = document.documentElement;
    const colours = admittedFyRenderHtmlTokens(tokens);
    style.colorScheme = scheme === 'dark' ? 'dark' : 'light';
    for (const [name, value] of colours) style.setProperty(faceTokenName(name), value);
    return drawer.dress(new Map(colours.map(([name, value]) => [faceTokenName(name), value])));
  };
  const believe = (world: FaceWorld): boolean => {
    const problem = faceWorldProblem(world);
    if (problem !== undefined) {
      wrong(problemOf(problem));
      return false;
    }
    ids = new Set(world.ferrets.map(({ id }) => id));
    return true;
  };
  const start = (message: AppToFrame & { kind: 'start' }): void => {
    heard = Date.now();
    ({ css, codeLine } = message);
    dress(message.paint);
    try {
      code = startWorker(message.code, hear, (event, started) => {
        if (tooMany()) {
          end('flood');
          return;
        }
        const problem = problemOf(event.message, inFile(event.lineno || undefined));
        // Before its first word the script was not read at all: a mistake in how it is written.
        if (started) wrong(problem);
        else end('failed', problem);
      });
    } catch {
      tell({
        kind: 'ended',
        problem: problemOf('this browser does not start the code of a face'),
        why: 'failed',
      });
      return;
    }
    if (believe(message.world)) code.send({ kind: 'world', world: message.world });
  };
  const listen = (message: AppToFrame): void => {
    if (message.kind === 'start' && code === null && app !== null) start(message);
    if (message.kind === 'world' && believe(message.world)) {
      code?.send({ kind: 'world', world: message.world });
      measure();
    }
    if (message.kind === 'paint') fit(() => dress(message.paint));
    if (message.kind === 'shown') {
      ({ shown } = message);
      if (shown && waiting !== null) requestAnimationFrame(paint);
      code?.send(message);
    }
  };

  const announce = setInterval(() => window.parent.postMessage({ kind: 'shell-ready' }, '*'), 50);
  const begin = (event: MessageEvent): void => {
    const [port] = event.ports;
    if (event.source !== window.parent || event.data?.kind !== 'init' || port === undefined) return;
    window.removeEventListener('message', begin);
    clearInterval(announce);
    app = port;
    port.onmessage = ({ data }) => listen(data);
  };
  window.addEventListener('message', begin);
  return drawer;
};
