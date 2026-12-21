import { type FaviconReading, type IconTarget, dataIconReading, faviconWhyOf, iconTargetOf } from '../favicon.ts';
import { FAVICON_LOCATE } from './favicon-locate.ts';

/** The DevTools side of the icon reader: worker-only, since the daemon loads nothing from this folder (the checks it shares are in `../favicon.ts`). */

/** What the worker may ask of a page's DevTools session. */
interface DevToolsPort {
  send(method: string, params: Readonly<Record<string, unknown>>): Promise<unknown>;
}

const FAVICON_WORLD = 'ferretry-favicon';
const FRAME_WAIT_MS = 750;

type Evaluated = { result?: { value?: unknown }; exceptionDetails?: unknown };

/**
 * Reads which address is the page's own tab icon, from a DevTools ISOLATED world of its main frame (the page's scripts share
 * its document but not its JavaScript objects, so they cannot swap what runs), and hands the address to `fetchTarget`, which
 * asks for it OUTSIDE the page (`./favicon-fetch.ts`): the page is only read, and makes no request for the reader. The answer
 * is the page's data, so the address is re-checked here and the picture's bytes in `../favicon.ts` before anything is
 * believed. `wait` bounds each DevTools call, so a page that cannot answer cannot hold the worker.
 */
export async function readFaviconVia(
  cdp: DevToolsPort,
  wait: <T>(ms: number, work: Promise<T>) => Promise<T>,
  fetchTarget: (target: IconTarget) => Promise<FaviconReading>,
): Promise<FaviconReading> {
  const tree = (await wait(FRAME_WAIT_MS, cdp.send('Page.getFrameTree', {}))) as {
    frameTree?: { frame?: { id?: unknown } };
  };
  const frameId = tree.frameTree?.frame?.id;
  if (typeof frameId !== 'string') return { faviconWhy: 'unavailable' };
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
  const answer = located.result?.value;
  const target = iconTargetOf(answer);
  if (target === undefined)
    return { faviconWhy: faviconWhyOf((answer as { why?: unknown } | undefined)?.why) ?? 'unavailable' };
  return target.href.startsWith('data:') ? dataIconReading(target.href) : await fetchTarget(target);
}
