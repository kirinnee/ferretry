/** SCRATCH: a ferret's terminal and remote browser page, as the daemon would list them (invented). */
import type { TransportAnswer, TransportRequest } from '../../../src/client/transport.ts';
import { json } from '../../unit/client/fixtures.ts';

const AT = new Date().toISOString();
const NOWMS = Date.now();
const secs = (s: number): string => new Date(NOWMS - s * 1000).toISOString();

export const PAGE = {
  id: 'p1',
  url: 'https://status.harbor.example/orders',
  title: 'Orders API: status and limits',
};

export const paneRoute = (
  ferret: string,
  request: TransportRequest,
  params: URLSearchParams,
): TransportAnswer | undefined => {
  const path = request.path.split('?')[0] ?? request.path;
  const base = `/v1/ferrets/${ferret}`;
  if (path === `${base}/terminals`) {
    const terminals =
      params.get('terms') === '0'
        ? []
        : [
            {
              id: '000000000001',
              sessionId: ferret,
              title: 'dev server',
              state: 'running',
              cols: 100,
              rows: 28,
              viewers: 1,
              createdAt: secs(900),
              lastActivityAt: secs(3),
              inUse: { by: 'ferret', name: 'Mika' },
            },
            {
              id: '000000000002',
              sessionId: ferret,
              title: 'tests',
              state: 'running',
              cols: 100,
              rows: 28,
              viewers: 1,
              createdAt: secs(400),
              lastActivityAt: secs(30),
            },
          ];
    return json({
      sessionId: ferret,
      terminals,
      limits: {
        perSession: 4,
        global: 12,
        runningGlobal: terminals.length,
        idleTimeoutSeconds: 1800,
        scrollbackLines: 5000,
      },
    });
  }
  if (path === `${base}/browser`) {
    const open = params.get('pages') === '1';
    const status = {
      sessionId: ferret,
      state: open ? 'running' : 'stopped',
      url: PAGE.url,
      title: PAGE.title,
      pages: open ? [{ id: PAGE.id, url: PAGE.url, title: PAGE.title }] : [],
      activePageId: PAGE.id,
      canGoBack: false,
      canGoForward: false,
      pageState: 'ready',
      viewport: { width: 340, height: 640 },
      viewers: 1,
      persistentProfile: true,
      idleTimeoutSeconds: 900,
      capacity: { running: 1, maximum: 3 },
    };
    return json(request.method === 'POST' ? { status } : status);
  }
  if (path === '/v1/browser/login' && request.method === 'GET') return json({ state: 'closed', profilePrimed: true });
  if (path === `${base}/processes`) return json({ sessionId: ferret, observedAt: AT, available: true, processes: [] });
  if (path === `${base}/snapshot`) return json('');
  if (path === `${base}/fs/changes`) return json({ repo: true, branch: 'main', changes: [] });
  if (path === `${base}/fs`)
    return json({
      root: '/work/harbor-api',
      path: '',
      entries: [
        { name: 'src', type: 'dir' },
        { name: 'package.json', type: 'file', size: 812 },
      ],
    });
  return undefined;
};

/** One browser frame envelope: magic FYBF, version 1, big-endian page-id length, page id, then the JPEG. */
export const frameEnvelope = (pageId: string, jpeg: Uint8Array): Uint8Array => {
  const id = new TextEncoder().encode(pageId);
  const out = new Uint8Array(8 + id.length + jpeg.length);
  // version 2 (scaled): the picture is drawn at its own size divided by quarters/4 (8 quarters = twice as sharp).
  out.set([0x46, 0x59, 0x42, 0x46, 2], 0);
  new DataView(out.buffer).setUint16(5, id.length, false);
  out[7] = 8;
  out.set(id, 8);
  out.set(jpeg, 8 + id.length);
  return out;
};
