import { describe, expect, test } from 'bun:test';
import manifest from '../../manifest.ts';

/**
 * THE WORKER GATE IS ONE DECLARATION. Gate admits a registered worker only where a route says `principal: 'worker'`, and
 * refuses everyone else there; a route that drops the word falls back to `minimum: 'authenticated'` and any unlocked
 * paired browser device could open the link. Nothing else in this package would notice, so the declaration is pinned here
 * (and through Gate's real admission in `tests/integration/worker-gate.test.ts`).
 */

const sockets = manifest.actions?.sockets ?? [];
const routes = manifest.actions?.routes ?? [];

describe('what the manifest declares about who may open the link', () => {
  test('GET /v1/remotes/link is a worker-only socket with no capability', () => {
    const link = sockets.find(socket => socket.method === 'GET' && socket.path === '/v1/remotes/link');
    expect(link).toBeDefined();
    expect(link?.principal).toBe('worker');
    expect(link?.capability).toBeUndefined();
  });

  test('GET /v1/remotes, the list, is not a worker route: a worker is refused there', () => {
    const list = routes.find(route => route.method === 'GET' && route.path === '/v1/remotes');
    expect(list).toBeDefined();
    expect(list?.principal).toBeUndefined();
  });

  test('no other socket or route of this plugin admits a worker', () => {
    const workerRoutes = [...routes, ...sockets].filter(route => route.principal === 'worker');
    expect(workerRoutes.map(route => `${route.method} ${route.path}`)).toEqual(['GET /v1/remotes/link']);
  });
});
