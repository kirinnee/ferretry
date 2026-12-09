import { expect, test } from 'bun:test';
import manifest from '../../manifest.ts';

test('every post route is applied once per request id, and names a declared read to reconcile with', () => {
  const routes = manifest.actions?.routes ?? [];
  const posts = routes.filter(route => route.method === 'POST');
  expect(posts.length).toBe(3);
  for (const post of posts) {
    const reconcile = post.idempotent?.reconcile;
    expect(reconcile).toBeDefined();
    expect(routes.some(route => `${route.method} ${route.path}` === reconcile)).toBe(true);
  }
});
