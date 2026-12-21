import { type FaviconReading, faviconWhyOf, readingOf } from '../favicon.ts';
import { FAVICON_LOCATE, FAVICON_PROBE } from './favicon-probe.ts';

/** The DevTools side of the icon reader: worker-only, since the daemon loads nothing from this folder (the checks it shares are in `../favicon.ts`). */

/** What the worker may ask of a page's DevTools session. */
interface DevToolsPort {
  send(method: string, params: Readonly<Record<string, unknown>>): Promise<unknown>;
}

/**
 * What the reader tells the worker around its one request, so the worker can say the request is the reader's own (and keep it
 * out of the page's network record an agent can read): `expect` just before it, with the address it will ask for, `done` after.
 */
export interface LookupWatch {
  expect(url: string): void;
  done(): void;
}

const FAVICON_WORLD = 'ferretry-favicon';
const FRAME_WAIT_MS = 750;
const PROBE_WAIT_MS = 3500;

type Evaluated = { result?: { value?: unknown }; exceptionDetails?: unknown };

/**
 * Reads the page's own tab icon from a DevTools ISOLATED world of its main frame: the page's scripts share its document but
 * not its JavaScript objects, so they cannot swap what runs. The request is the page's own (its address rules, proxy and
 * network; no cookies, no referrer), and whatever comes back is the page's data, checked in `../favicon.ts` before it is
 * believed. `wait` bounds each DevTools call, so a page that cannot answer cannot hold the worker.
 */
export async function readFaviconVia(
  cdp: DevToolsPort,
  wait: <T>(ms: number, work: Promise<T>) => Promise<T>,
  watch: LookupWatch,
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
  const run = async (expression: string, ms: number): Promise<Evaluated> =>
    (await wait(
      ms,
      cdp.send('Runtime.evaluate', { contextId, expression, awaitPromise: true, returnByValue: true }),
    )) as Evaluated;

  const located = await run(FAVICON_LOCATE, FRAME_WAIT_MS);
  if (located.exceptionDetails !== undefined) return { faviconWhy: 'unavailable' };
  const where = located.result?.value as { href?: unknown; why?: unknown } | undefined;
  const href = where?.href;
  if (typeof href !== 'string') return { faviconWhy: faviconWhyOf(where?.why) ?? 'unavailable' };
  // A data: icon is no network request at all; anything else is the one request the worker must be able to name.
  const requested = !href.startsWith('data:');
  if (requested) watch.expect(href);
  try {
    const answer = await run(FAVICON_PROBE, PROBE_WAIT_MS);
    return answer.exceptionDetails === undefined ? readingOf(answer.result?.value) : { faviconWhy: 'unavailable' };
  } finally {
    if (requested) watch.done();
  }
}
