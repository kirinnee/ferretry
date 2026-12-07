/**
 * THE N-7 ROWS: where a cold open spends its time, how many sessions it opens, and which routes its bytes belong to.
 *
 * Three sources, one clock (this process's `Date.now()`, because the sandbox daemon runs in it):
 *   - the page's own WebSockets, seen by the browser driver (`observeSockets`): when each was dialled, first heard from, closed;
 *   - the daemon's request meter (`scripts/test/two-release/daemon.ts`, `routeMeter`): each carried request's matched route,
 *     when the daemon answered it and the size of the answer it handed the session;
 *   - the page's own paint entries (`paintedAt`).
 *
 * Declared limits, so a row is never read as more than it measures: a route's time is when the DAEMON answered, not when the
 * phone received it (the session is sealed, so the phone's receipt of one answer cannot be told from outside); the meter sees
 * request routes, not the live streams (events, terminals), which show only as sessions here.
 *
 * Everything in this file below `observeSockets` is pure.
 */
import type { Page } from 'playwright-core';
import type { RouteEntry } from '../../../../../scripts/test/two-release/daemon.ts';

export type { RouteEntry };

/** One WebSocket the page opened to the daemon. */
export interface SocketMark {
  readonly createdAt: number;
  firstFrameAt: number | undefined;
  closedAt: number | undefined;
  /** Frame payload bytes the page received on it. */
  bytes: number;
}

/** What the rig noted about one open, on the epoch clock. */
export interface OpenMarks {
  readonly navigatedAt: number;
  readonly paintedAt?: number;
  readonly readableAt?: number;
}

/** Milliseconds from the navigation; a phase nothing reached is absent. */
export interface Phases {
  /** The first socket to the daemon was dialled. */
  readonly dial?: number;
  /** A socket to the daemon was first heard from (the sealed session answered). */
  readonly session?: number;
  /** The daemon answered the plugin list. */
  readonly inventory?: number;
  /** The daemon answered its first route that is neither the plugin list nor health. */
  readonly firstRoute?: number;
  /** The page's first paint. */
  readonly paint?: number;
  /** The first readable row was on screen. */
  readonly readable?: number;
}

const INVENTORY_ROUTE_KEY = 'GET /v1/plugins';
const HEALTH_ROUTE_KEY = 'GET /v1/health';

const earliest = (values: readonly number[]): number | undefined =>
  values.length === 0 ? undefined : Math.min(...values);

/** Each phase of one cold open, from the evidence; requests that began before the navigation belong to another page and are ignored. */
export const phasesOf = (marks: OpenMarks, sockets: readonly SocketMark[], routes: readonly RouteEntry[]): Phases => {
  const since = (at: number | undefined): number | undefined => (at === undefined ? undefined : at - marks.navigatedAt);
  const mine = routes.filter(entry => entry.startedAt >= marks.navigatedAt);
  const answered = (keep: (entry: RouteEntry) => boolean): number | undefined =>
    since(earliest(mine.filter(keep).map(entry => entry.endedAt)));
  const found: Record<keyof Phases, number | undefined> = {
    dial: since(earliest(sockets.map(socket => socket.createdAt))),
    session: since(
      earliest(sockets.flatMap(socket => (socket.firstFrameAt === undefined ? [] : [socket.firstFrameAt]))),
    ),
    inventory: answered(entry => entry.route === INVENTORY_ROUTE_KEY),
    firstRoute: answered(entry => entry.route !== INVENTORY_ROUTE_KEY && entry.route !== HEALTH_ROUTE_KEY),
    paint: since(marks.paintedAt),
    readable: since(marks.readableAt),
  };
  return Object.fromEntries(Object.entries(found).filter(([, value]) => value !== undefined)) as Phases;
};

/** How many sockets to the daemon had been dialled by `atMs` (each stream is a session of its own). */
export const sessionsAt = (sockets: readonly SocketMark[], atMs: number): number =>
  sockets.filter(socket => socket.createdAt <= atMs).length;

export interface RouteBytes {
  readonly route: string;
  readonly bytes: number;
  readonly count: number;
}

/** Answer bytes by route, biggest first; a window keeps the answers that ended inside it. */
export const routeBytes = (
  routes: readonly RouteEntry[],
  window: { readonly from?: number; readonly to?: number } = {},
): readonly RouteBytes[] => {
  const totals = new Map<string, { bytes: number; count: number }>();
  for (const entry of routes) {
    if (window.from !== undefined && entry.endedAt < window.from) continue;
    if (window.to !== undefined && entry.endedAt > window.to) continue;
    const total = totals.get(entry.route) ?? { bytes: 0, count: 0 };
    totals.set(entry.route, { bytes: total.bytes + entry.bytes, count: total.count + 1 });
  }
  return [...totals]
    .map(([route, total]) => ({ route, ...total }))
    .sort((a, b) => b.bytes - a.bytes || a.route.localeCompare(b.route));
};

/** Every answer byte the daemon handed the session before the page was readable. */
export const firstScreenBytes = (routes: readonly RouteEntry[], readableAt: number): number =>
  routeBytes(routes, { to: readableAt }).reduce((sum, row) => sum + row.bytes, 0);

const kb = (bytes: number): string => `${Math.round(bytes / 1024).toLocaleString('en-US')} KB`;

/** The biggest `limit` routes in one line, and what the rest came to. */
export const describeRoutes = (rows: readonly RouteBytes[], limit: number): string => {
  if (rows.length === 0) return 'no request answered';
  const shown = rows.slice(0, limit).map(row => `${row.route} ${kb(row.bytes)} ×${row.count}`);
  const rest = rows.slice(limit);
  if (rest.length > 0) shown.push(`+${rest.length} more (${kb(rest.reduce((sum, row) => sum + row.bytes, 0))})`);
  return shown.join('; ');
};

/** The page's first paint on the epoch clock, or undefined if it has not painted. */
export const readPaint = (page: Page): Promise<number | undefined> =>
  page
    .evaluate(() => {
      const entry =
        performance.getEntriesByName('first-contentful-paint')[0] ?? performance.getEntriesByName('first-paint')[0];
      return entry === undefined ? undefined : performance.timeOrigin + entry.startTime;
    })
    .catch(() => undefined);

/** WATCHES every WebSocket the page opens to the daemon's (shaped) port. The marks fill in as the page runs. */
export const observeSockets = (page: Page, daemonPort: string): readonly SocketMark[] => {
  const sockets: SocketMark[] = [];
  page.on('websocket', socket => {
    if (new URL(socket.url()).port !== daemonPort) return;
    const mark: SocketMark = { createdAt: Date.now(), firstFrameAt: undefined, closedAt: undefined, bytes: 0 };
    sockets.push(mark);
    socket.on('framereceived', frame => {
      mark.firstFrameAt ??= Date.now();
      mark.bytes += frame.payload.length;
    });
    socket.on('close', () => {
      mark.closedAt = Date.now();
    });
  });
  return sockets;
};
