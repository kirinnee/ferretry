/** THE N-7 RIG'S ARITHMETIC: phase times, sessions per open, and bytes by route are computed here, so a table is always the data under it. */
import { describe, expect, test } from 'bun:test';
import {
  describeRoutes,
  firstScreenBytes,
  phasesOf,
  routeBytes,
  sessionsAt,
  type RouteEntry,
  type SocketMark,
} from '../../realworld/bad-network/phases.ts';

const route = (name: string, startedAt: number, endedAt: number, bytes: number): RouteEntry => ({
  route: name,
  startedAt,
  endedAt,
  status: 200,
  bytes,
});

const INVENTORY = 'GET /v1/plugins';
const HEALTH = 'GET /v1/health';
const AGENDA = 'GET /v1/agenda/open';

describe('phase times of a cold open', () => {
  const sockets: SocketMark[] = [
    { createdAt: 1_200, firstFrameAt: 1_900, closedAt: undefined, bytes: 900 },
    { createdAt: 1_100, firstFrameAt: 1_700, closedAt: 5_000, bytes: 40 },
  ];
  const routes = [
    route(INVENTORY, 2_000, 2_100, 8_000),
    route(HEALTH, 2_100, 2_150, 300),
    route(AGENDA, 2_200, 2_900, 955_000),
  ];

  test('each phase is milliseconds from the navigation, taken from the earliest evidence of it', () => {
    const phases = phasesOf({ navigatedAt: 1_000, paintedAt: 1_450, readableAt: 3_100 }, sockets, routes);
    expect(phases).toEqual({
      dial: 100,
      session: 700,
      inventory: 1_100,
      firstRoute: 1_900,
      paint: 450,
      readable: 2_100,
    });
  });

  test('a phase nothing reached is absent, never zero', () => {
    const phases = phasesOf({ navigatedAt: 1_000 }, [], []);
    expect(phases).toEqual({});
  });

  test('the first route is the first answer that is neither the plugin list nor health', () => {
    const phases = phasesOf(
      { navigatedAt: 1_000 },
      [],
      [route(HEALTH, 1_100, 1_200, 1), route(INVENTORY, 1_100, 1_300, 1)],
    );
    expect(phases.firstRoute).toBeUndefined();
    expect(phases.inventory).toBe(300);
  });

  test('a request that began before the navigation is another page’s and is not counted', () => {
    const phases = phasesOf({ navigatedAt: 5_000 }, [], [route(INVENTORY, 4_000, 5_100, 1)]);
    expect(phases.inventory).toBeUndefined();
  });
});

describe('sessions per open', () => {
  const sockets: SocketMark[] = [
    { createdAt: 10, firstFrameAt: 20, closedAt: undefined, bytes: 1 },
    { createdAt: 30, firstFrameAt: 80, closedAt: 90, bytes: 1 },
    { createdAt: 200, firstFrameAt: undefined, closedAt: undefined, bytes: 0 },
  ];

  test('counts every socket dialled by the moment asked, whether or not it was heard from', () => {
    expect(sessionsAt(sockets, 100)).toBe(2);
    expect(sessionsAt(sockets, 250)).toBe(3);
    expect(sessionsAt(sockets, 5)).toBe(0);
  });
});

describe('bytes by route', () => {
  const routes = [
    route(AGENDA, 10, 20, 900_000),
    route(AGENDA, 30, 40, 55_000),
    route(INVENTORY, 10, 15, 8_000),
    route('GET /v1/board', 50, 60, 1_000_000),
  ];

  test('sums by route, biggest first, with how many answers each', () => {
    expect(routeBytes(routes)).toEqual([
      { route: 'GET /v1/board', bytes: 1_000_000, count: 1 },
      { route: AGENDA, bytes: 955_000, count: 2 },
      { route: INVENTORY, bytes: 8_000, count: 1 },
    ]);
  });

  test('a window keeps only the answers that ended inside it', () => {
    expect(routeBytes(routes, { to: 40 }).map(row => row.route)).toEqual([AGENDA, INVENTORY]);
    expect(routeBytes(routes, { from: 45 })).toEqual([{ route: 'GET /v1/board', bytes: 1_000_000, count: 1 }]);
  });

  test('the first screen is every byte answered before the page was readable', () => {
    expect(firstScreenBytes(routes, 45)).toBe(963_000);
    expect(firstScreenBytes(routes, 5)).toBe(0);
  });

  test('describes the biggest routes in a sentence, and says how many it left out', () => {
    expect(describeRoutes(routeBytes(routes), 2)).toBe(
      'GET /v1/board 977 KB ×1; GET /v1/agenda/open 933 KB ×2; +1 more (8 KB)',
    );
    expect(describeRoutes([], 2)).toBe('no request answered');
  });
});
