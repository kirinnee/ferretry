import {
  type DocumentPolicy,
  type FaviconReading,
  type SeenIcon,
  iconLinksOf,
  implicitIconOf,
  mayDrawIn,
  metaPoliciesOf,
  pickIcon,
} from '../favicon.ts';
import { drawSvgVia } from './favicon-draw.ts';
import { FAVICON_LOCATE } from './favicon-locate.ts';

/** The DevTools side of the icon reader: worker-only, since the daemon loads nothing from this folder (the checks it shares are in `../favicon.ts`). */

/** What the worker may ask of a page's DevTools session. */
interface DevToolsPort {
  send(method: string, params: Readonly<Record<string, unknown>>): Promise<unknown>;
}

const FAVICON_WORLD = 'ferretry-favicon';
const FRAME_WAIT_MS = 750;
const BODY_WAIT_MS = 1500;

/** What was fetched for the document `loaderId` at an icon address (`./favicon-seen.ts`). */
export interface IconSource {
  read(href: string, loaderId: string): Promise<SeenIcon | undefined>;
  /** The policies the document was served with (`./favicon-seen.ts`), or nothing when they were not seen. */
  policy(loaderId: string): DocumentPolicy | undefined;
}

type Evaluated = { result?: { value?: unknown }; exceptionDetails?: unknown };

/**
/**
 * Reads which addresses are the page's own tab icon links, from a DevTools ISOLATED world of its main frame (the page's scripts share
 * its document but not its JavaScript objects, so they cannot swap what runs), and picks the first whose picture Chrome already
 * fetched (`seen`, `./favicon-seen.ts`). The worker asks the network for nothing. The reading is of ONE document: the one whose
 * `loaderId` the caller names, checked before the page is read and again before the answer is given, so a navigation part
 * way discards it. An SVG icon is drawn to a small PNG in this same isolated world only when no raster icon passes (`./favicon-draw.ts`). The page's answer is its own data, so the addresses are re-checked here and the picture's bytes in
 * `../favicon.ts` before anything is believed. `wait` bounds each DevTools call, so a page that cannot answer cannot hold the worker.
 */
export async function readFaviconVia(
  cdp: DevToolsPort,
  wait: <T>(ms: number, work: Promise<T>) => Promise<T>,
  seen: IconSource,
  loaderId: string,
): Promise<FaviconReading> {
  const frameId = await mainFrameOf(cdp, wait, loaderId);
  if (frameId === undefined) return { faviconWhy: 'unavailable' };
  const world = (await wait(
    FRAME_WAIT_MS,
    cdp.send('Page.createIsolatedWorld', { frameId, worldName: FAVICON_WORLD }),
  )) as { executionContextId?: unknown };
  const contextId = world.executionContextId;
  if (typeof contextId !== 'number') return { faviconWhy: 'unavailable' };
  const located = (await wait(
    FRAME_WAIT_MS,
    cdp.send('Runtime.evaluate', { contextId, expression: FAVICON_LOCATE, returnByValue: true }),
  )) as Evaluated;
  if (located.exceptionDetails !== undefined) return { faviconWhy: 'unavailable' };
  const links = iconLinksOf(located.result?.value);
  if (links === undefined) return { faviconWhy: 'unavailable' };
  const reading = await pickIcon(
    links,
    async href => await wait(BODY_WAIT_MS, seen.read(href, loaderId)),
    implicitIconOf(located.result?.value),
    // An SVG is drawn only where the page's own policies let a data: image through: a blocked one would be an event and a report the page can read.
    mayDrawIn(seen.policy(loaderId), metaPoliciesOf(located.result?.value))
      ? async svg => await drawSvgVia(cdp, wait, contextId, loaderId, svg)
      : undefined,
  );
  // Still the document that was read? Else this is another page's answer.
  return (await mainFrameOf(cdp, wait, loaderId)) === frameId ? reading : { faviconWhy: 'unavailable' };
}

/** The main frame's id when its committed document is `loaderId`, else nothing. */
async function mainFrameOf(
  cdp: DevToolsPort,
  wait: <T>(ms: number, work: Promise<T>) => Promise<T>,
  loaderId: string,
): Promise<string | undefined> {
  const tree = (await wait(FRAME_WAIT_MS, cdp.send('Page.getFrameTree', {}))) as {
    frameTree?: { frame?: { id?: unknown; loaderId?: unknown } };
  };
  const frame = tree.frameTree?.frame;
  return typeof frame?.id === 'string' && frame.loaderId === loaderId ? frame.id : undefined;
}
