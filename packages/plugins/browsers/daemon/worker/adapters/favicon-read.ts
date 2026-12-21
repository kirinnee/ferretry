import { type FaviconReading, readingOf } from '../favicon.ts';
import { FAVICON_PROBE } from './favicon-probe.ts';

/** The DevTools side of the icon reader: worker-only, since the daemon loads nothing from this folder (the checks it shares are in `../favicon.ts`). */
/** What the worker may ask of a page's DevTools session. */
interface DevToolsPort {
  send(method: string, params: Readonly<Record<string, unknown>>): Promise<unknown>;
}

const FAVICON_WORLD = 'ferretry-favicon';
const FRAME_WAIT_MS = 750;
const PROBE_WAIT_MS = 3500;

/**
 * Reads the page's own tab icon from a DevTools ISOLATED world of its main frame: the page's scripts share its document but
 * not its JavaScript objects, so they cannot swap what runs. The request is the page's own (its address rules, proxy and
 * network; no cookies, no referrer), and whatever comes back is the page's data, checked above before it is believed.
 * `wait` bounds each DevTools call, so a page that cannot answer cannot hold the worker.
 */
export async function readFaviconVia(
  cdp: DevToolsPort,
  wait: <T>(ms: number, work: Promise<T>) => Promise<T>,
): Promise<FaviconReading> {
  const tree = (await wait(FRAME_WAIT_MS, cdp.send('Page.getFrameTree', {}))) as {
    frameTree?: { frame?: { id?: unknown } };
  };
  const frameId = tree.frameTree?.frame?.id;
  if (typeof frameId !== 'string') return { faviconWhy: 'unavailable' };
  const world = (await wait(
    FRAME_WAIT_MS,
    cdp.send('Page.createIsolatedWorld', { frameId, worldName: FAVICON_WORLD }),
  )) as {
    executionContextId?: unknown;
  };
  if (typeof world.executionContextId !== 'number') return { faviconWhy: 'unavailable' };
  const answer = (await wait(
    PROBE_WAIT_MS,
    cdp.send('Runtime.evaluate', {
      contextId: world.executionContextId,
      expression: FAVICON_PROBE,
      awaitPromise: true,
      returnByValue: true,
    }),
  )) as { result?: { value?: unknown }; exceptionDetails?: unknown };
  return answer.exceptionDetails === undefined ? readingOf(answer.result?.value) : { faviconWhy: 'unavailable' };
}
