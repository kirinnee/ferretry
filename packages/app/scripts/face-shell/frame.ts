/**
 * The visible sealed frame: OUR code only. It starts the face's code in a Worker, draws what comes back through the
 * drawer, and passes on taps and six keys. No byte of the face runs in this document: the policy's `script-src` holds one
 * hash, ours, and `worker-src blob:` lets this file start the Worker, which inherits the policy.
 *
 * THE FALLBACK is for a browser where that Worker does not start or the policy does not hold in it: the app then hands in a
 * second port, and the code runs in another, hidden sealed frame (`code-frame.ts`). What is seen is still this drawer.
 */
import { createDrawer, type Drawer, DrawingRefused } from './drawer.ts';
import { FACE_KEYS, FACE_LIMITS, type FaceEnd, readFromFace, type ToApp, type ToFace } from './protocol.ts';

/** `helper.ts`, built and put here as text by `build-face-shell.ts`. */
declare const FACE_HELPER: string;

interface Code {
  send(message: ToFace): void;
  end(): void;
}

const startWorker = (
  source: string,
  hear: (data: unknown) => void,
  error: (why: string, started: boolean) => void,
): Code => {
  let started = false;
  // ONE classic file. A module Worker from a blob address does not start in a sealed frame of Chrome or Safari, and an
  // address taken back at once loses the frame's origin in Safari: it is given back at the first answer.
  const address = URL.createObjectURL(new Blob([FACE_HELPER, '\n;', source], { type: 'text/javascript' }));
  const worker = new Worker(address);
  worker.addEventListener('message', event => {
    started = true;
    URL.revokeObjectURL(address);
    hear(event.data);
  });
  worker.addEventListener('error', event => error(event.message ?? 'the Worker did not start', started));
  return { end: () => worker.terminate(), send: message => worker.postMessage(message) };
};

const startPort = (port: MessagePort, hear: (data: unknown) => void): Code => {
  port.onmessage = event => hear(event.data);
  return { end: () => port.close(), send: message => port.postMessage(message) };
};

export const startFaceFrame = (): Drawer => {
  const root = document.createElement('div');
  root.id = 'face';
  document.body.appendChild(root);
  const drawer = createDrawer(root);
  let app: MessagePort | null = null;
  let code: Code | null = null;
  let waiting: { html: string; css: string } | null = null;
  let heard = Date.now();
  let messages = 0;
  let rest = 0;

  const tell = (message: ToApp): void => app?.postMessage(message);
  const end = (why: FaceEnd): void => {
    if (code === null) return;
    code.end();
    code = null;
    waiting = null;
    drawer.clear();
    tell({ kind: 'ended', why });
  };

  const paint = (): void => {
    const next = waiting;
    waiting = null;
    if (next === null) return;
    const from = performance.now();
    // A heavy drawing sixty times a second would hold the app all the time: after each one the face rests three times as long as it took.
    requestAnimationFrame(() => {
      const now = performance.now();
      rest = now + Math.min(FACE_LIMITS.longestRestMs, 3 * (now - from - 20));
    });
    try {
      drawer.draw(next.html, next.css);
      tell({ kind: 'drawn' });
    } catch (error) {
      tell({ kind: 'refused', why: error instanceof DrawingRefused ? error.message : 'the drawing could not be read' });
    }
  };

  const hear = (data: unknown): void => {
    if (code === null) return;
    heard = Date.now();
    messages += 1;
    if (messages > FACE_LIMITS.messagesPerSecond) {
      end('flood');
      return;
    }
    const message = readFromFace(data);
    if (message === null || message.kind === 'pong') return;
    if (message.kind !== 'draw') {
      tell(message);
      return;
    }
    // Only the last drawing before a picture is drawn, so 60 a second is the most.
    if (waiting === null) {
      const wait = rest - performance.now();
      if (wait > 0) setTimeout(() => requestAnimationFrame(paint), wait);
      else requestAnimationFrame(paint);
    }
    waiting = { css: message.css, html: message.html };
  };

  setInterval(() => {
    tell({ kind: 'beat' });
    messages = 0;
    if (document.visibilityState !== 'visible') heard = Date.now();
    if (Date.now() - heard > FACE_LIMITS.silenceMs) end('silent');
    code?.send({ kind: 'ping' });
  }, FACE_LIMITS.pingMs);

  const again = (): void => {
    if (code === null || drawer.stillFits()) return;
    drawer.clear();
    tell({ kind: 'refused', why: 'the drawing is too heavy for this window' });
  };
  window.addEventListener('resize', again);
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', again);

  document.addEventListener('click', event => {
    const pressed = (event.target as Element | null)?.closest('[data-open], [data-go], [data-tap]');
    const [ferret, place, name] = ['data-open', 'data-go', 'data-tap'].map(kind => pressed?.getAttribute(kind) ?? null);
    if (typeof ferret === 'string') tell({ ferret: Number(ferret), kind: 'open' });
    if (typeof place === 'string') tell({ kind: 'go', place });
    if (typeof name === 'string') code?.send({ kind: 'tap', name });
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') tell({ kind: 'escape' });
    // Never a letter or a number: a painted password field gets nothing.
    if (!FACE_KEYS.has(event.key) || event.ctrlKey || event.metaKey || event.altKey) return;
    code?.send({ kind: 'key', key: event.key });
  });

  const announce = setInterval(() => window.parent.postMessage({ kind: 'shell-ready' }, '*'), 50);
  const begin = (event: MessageEvent): void => {
    const [port, codePort] = event.ports;
    if (event.source !== window.parent || event.data?.kind !== 'init' || port === undefined) return;
    window.removeEventListener('message', begin);
    clearInterval(announce);
    app = port;
    port.onmessage = ({ data }) => {
      if (data.kind === 'facts') code?.send({ facts: data.facts, kind: 'facts' });
      if (data.kind !== 'start' || code !== null) return;
      heard = Date.now();
      try {
        code =
          codePort === undefined
            ? startWorker(data.source, hear, (why, started) => {
                tell({ kind: 'error', why });
                if (!started) end('start');
              })
            : startPort(codePort, hear);
        code.send({ facts: data.facts, kind: 'facts' });
      } catch {
        tell({ kind: 'ended', why: 'start' });
      }
    };
  };
  window.addEventListener('message', begin);
  return drawer;
};
