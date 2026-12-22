import { createHash } from 'node:crypto';
import { type FaviconReading, FAVICON_DRAWN_EDGE, drawnReading } from '../favicon.ts';

/**
 * THE PAGE-SIDE DRAW: an SVG icon becomes a small PNG, and only the PNG leaves (see `../favicon.ts` for the checks it then meets).
 *
 * The SVG is drawn by the page's own Chrome, the way Chrome already drew it for the tab, in the DevTools ISOLATED world the icon
 * reader already uses (the page's scripts share its document but not its JavaScript objects, so overwriting `Image`,
 * `HTMLCanvasElement` or `toDataURL` in the page changes nothing here). It happens off the DOM: an `Image` that is never
 * attached, a `data:image/svg+xml` source, a fixed {@link FAVICON_DRAWN_EDGE} px canvas, `toDataURL('image/png')`. An SVG in an
 * `<img>` runs no script and loads nothing outside itself (measured: `tests/integration/host/favicon-real-chrome.test.ts`). No
 * SVG markup is ever put into a document, navigated to, or handed to the daemon or the app, and the bytes travel as a call
 * ARGUMENT (`Runtime.callFunctionOn`), never spliced into source text.
 *
 * Bounds: one hard time limit ({@link FAVICON_DRAW_LIMIT_MS}, inside the page and again here), at most one draw at a time per
 * page, and no retry: what a document's draw answered is kept for that document (the memory is keyed by the page's port, which
 * `cdpOf` keeps ONE of per page). The caller never asks where the page's own policy would refuse a `data:` image (Chrome's own answer, `drawAllowedByStatus`):
 * a draw there would be a `securitypolicyviolation` event and a report the page can read.
 */

/** The one time limit for a draw. */
export const FAVICON_DRAW_LIMIT_MS = 1000;
/** How long the worker waits for the page's own answer past its limit, so a page that cannot answer cannot hold the worker. */
const BACKSTOP_MS = 250;

/** What the worker may ask of a page's DevTools session. */
interface DevToolsPort {
  send(method: string, params: Readonly<Record<string, unknown>>): Promise<unknown>;
}

/**
 * The function run in the isolated world: (base64 SVG, limit in ms, edge in px). A fixed text; nothing the page says reaches it.
 * It answers `{ url }` (a PNG data URL) or `{ why }`. A blocked or slow draw is "unavailable"; an SVG Chrome cannot draw is "unsupported".
 */
export const FAVICON_DRAW = `function (base64, limit, edge) {
  return new Promise(resolve => {
    let settled = false;
    let violated = false;
    const image = new Image();
    const onViolation = () => { violated = true; };
    document.addEventListener('securitypolicyviolation', onViolation);
    const finish = answer => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      document.removeEventListener('securitypolicyviolation', onViolation);
      image.onload = null;
      image.onerror = null;
      image.removeAttribute('src');
      resolve(answer);
    };
    const timer = setTimeout(() => finish({ why: 'unavailable' }), limit);
    image.onerror = () => setTimeout(() => finish({ why: violated ? 'unavailable' : 'unsupported' }), 0);
    image.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = edge;
        canvas.height = edge;
        const width = image.naturalWidth > 0 ? image.naturalWidth : edge;
        const height = image.naturalHeight > 0 ? image.naturalHeight : edge;
        const scale = Math.min(edge / width, edge / height);
        canvas.getContext('2d').drawImage(image, (edge - width * scale) / 2, (edge - height * scale) / 2, width * scale, height * scale);
        finish({ url: canvas.toDataURL('image/png') });
      } catch { finish({ why: 'unavailable' }); }
    };
    image.src = 'data:image/svg+xml;base64,' + base64;
  });
}`;

interface DrawState {
  /** A draw is on its way for this page and has not answered (its time limit may have passed: only its answer ends it). */
  busy: boolean;
  /** The document the answers belong to. */
  loaderId: string;
  /** What each SVG of that document drew, by the SVG's own digest. */
  readonly answers: Map<string, FaviconReading>;
}

const states = new WeakMap<object, DrawState>();
const ANSWERS_MAX = 8;

/**
 * Draws `svg` (already known to be an SVG, at most 32 KiB) in the isolated world `contextId` of the page `cdp` speaks for, for the
 * document `loaderId`. Never throws and never retries: a document's answer for one SVG is kept, a second draw while the first has
 * not answered is refused, and anything but a PNG that passes `drawnReading` is a reason.
 */
export async function drawSvgVia(
  cdp: DevToolsPort,
  wait: <T>(ms: number, work: Promise<T>) => Promise<T>,
  contextId: number,
  loaderId: string,
  svg: Uint8Array,
): Promise<FaviconReading> {
  let own = states.get(cdp);
  if (own === undefined) {
    own = { busy: false, loaderId, answers: new Map() };
    states.set(cdp, own);
  } else if (own.loaderId !== loaderId) {
    own.loaderId = loaderId;
    own.answers.clear();
  }
  const state = own;
  const digest = createHash('sha256').update(svg).digest('hex');
  const known = state.answers.get(digest);
  if (known !== undefined) return known;
  if (state.busy) return { faviconWhy: 'unavailable' };
  state.busy = true;
  let reading: FaviconReading;
  try {
    const call = cdp
      .send('Runtime.callFunctionOn', {
        executionContextId: contextId,
        functionDeclaration: FAVICON_DRAW,
        arguments: [
          { value: Buffer.from(svg).toString('base64') },
          { value: FAVICON_DRAW_LIMIT_MS },
          { value: FAVICON_DRAWN_EDGE },
        ],
        awaitPromise: true,
        returnByValue: true,
        userGesture: false,
      })
      .finally(() => {
        state.busy = false;
      });
    const answered = (await wait(FAVICON_DRAW_LIMIT_MS + BACKSTOP_MS, call)) as {
      result?: { value?: unknown };
      exceptionDetails?: unknown;
    };
    reading =
      answered.exceptionDetails === undefined ? drawnReading(answered.result?.value) : { faviconWhy: 'unavailable' };
  } catch {
    reading = { faviconWhy: 'unavailable' };
  }
  if (state.answers.size >= ANSWERS_MAX) state.answers.clear();
  if (state.loaderId === loaderId) state.answers.set(digest, reading);
  return reading;
}
