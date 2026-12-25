/**
 * SCRATCH (throwaway): a ferret's terminals and remote browser page, as a machine would list them (invented). The pane around
 * them is the app's own; only what the machine says is made up here.
 */
import type { TransportAnswer, TransportRequest } from '../../../src/client/transport.ts';
import { json } from '../../unit/client/fixtures.ts';

const NOWMS = Date.now();
const secs = (s: number): string => new Date(NOWMS - s * 1000).toISOString();

export const DEV_SERVER_ID = '000000000001';
export const TESTS_ID = '000000000002';
export const PAGE = {
  id: 'p1',
  url: 'https://docs.harbor.example/rate-limits',
  title: 'Rate limits · Harbor API docs',
};
const MIKA = 'mika';
const HUMAN = { by: 'human', deviceId: 'dev' } as const;

/** The size the viewer last asked for its page (a machine keeps one size per page). It starts at the size the page was opened with. */
let viewport: { readonly width: number; readonly height: number; readonly scale?: number } = { width: 720, height: 900 };
export const pageViewport = (): { readonly width: number; readonly height: number; readonly scale?: number } => viewport;

export const paneRoute = (ferret: string, request: TransportRequest, params: URLSearchParams): TransportAnswer | undefined => {
  const path = request.path.split('?')[0] ?? request.path;
  const base = `/v1/ferrets/${ferret}`;
  if (path === `${base}/terminals`) {
    // mika's two shells: the dev server it started (a job is running in it) and its test watch. Another ferret has none.
    const dev = {
      id: DEV_SERVER_ID,
      sessionId: ferret,
      title: 'dev server',
      state: 'running',
      cols: 100,
      rows: 28,
      viewers: 1,
      createdAt: secs(900),
      lastActivityAt: secs(3),
      inUse: { by: 'job', name: 'bun run dev' },
      openedBy: HUMAN,
    };
    const tests = {
      id: TESTS_ID,
      sessionId: ferret,
      title: 'tests',
      state: 'running',
      cols: 100,
      rows: 28,
      viewers: 0,
      createdAt: secs(400),
      lastActivityAt: secs(30),
      idleDeadline: secs(-1_700),
      openedBy: HUMAN,
    };
    // `?terms=0` lists none; `?terms=1` only the dev server.
    const terminals = ferret !== MIKA || params.get('terms') === '0' ? [] : params.get('terms') === '1' ? [dev] : [dev, tests];
    return json({
      sessionId: ferret,
      terminals,
      limits: { perSession: 4, global: 12, runningGlobal: terminals.length, idleTimeoutSeconds: 1800, scrollbackLines: 5000 },
    });
  }
  if (path === `${base}/browser`) {
    // A resize act is how the screen says the size it wants: the machine keeps it, as a real one does.
    const body = request.body;
    if (
      request.method === 'POST' &&
      typeof body === 'object' &&
      body !== null &&
      (body as { action?: unknown }).action === 'resize'
    ) {
      const { width, height, scale } = body as { width: number; height: number; scale?: number };
      viewport = { width, height, ...(scale === undefined ? {} : { scale }) };
    }
    // Only mika's page is open: another ferret's browser is stopped and empty.
    const open = params.get('pages') === '1' && ferret === MIKA;
    const status = {
      sessionId: ferret,
      state: open ? 'running' : 'stopped',
      url: PAGE.url,
      title: PAGE.title,
      pages: open
        ? [
            {
              id: PAGE.id,
              url: PAGE.url,
              title: PAGE.title,
              openedBy: { by: 'agent', sessionId: MIKA },
              ownerSessionId: MIKA,
              ownerName: 'Mika',
            },
          ]
        : [],
      activePageId: PAGE.id,
      canGoBack: false,
      canGoForward: false,
      pageState: 'ready',
      viewport,
      viewers: 1,
      persistentProfile: true,
      idleTimeoutSeconds: 900,
      capacity: { running: 1, maximum: 3 },
    };
    return json(request.method === 'POST' ? { status } : status);
  }
  if (path === '/v1/browser/login' && request.method === 'GET') return json({ state: 'closed', profilePrimed: true });
  if (path === `${base}/processes`)
    return json({ sessionId: ferret, observedAt: new Date().toISOString(), available: true, processes: [] });
  if (path === `${base}/snapshot`) return json('');
  if (path === `${base}/fs/changes`) return json({ repo: true, branch: 'main', changes: [] });
  if (path === `${base}/fs`)
    return json({
      root: '/work/harbor-api',
      path: '',
      entries: [{ name: 'src', type: 'dir' }, { name: 'package.json', type: 'file', size: 812 }],
    });
  return undefined;
};

/**
 * One browser frame envelope, as the machine's encoder writes it: magic FYBF, version 2 (scaled), the page-id length, the
 * scale in quarters (8 = twice as sharp), the page id, then the JPEG.
 */
export const frameEnvelope = (pageId: string, jpeg: Uint8Array, quarters = 8): Uint8Array => {
  const id = new TextEncoder().encode(pageId);
  const out = new Uint8Array(8 + id.length + jpeg.length);
  out.set([0x46, 0x59, 0x42, 0x46, 2], 0);
  new DataView(out.buffer).setUint16(5, id.length, false);
  out[7] = quarters;
  out.set(id, 8);
  out.set(jpeg, 8 + id.length);
  return out;
};
