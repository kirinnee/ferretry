import { expect, test } from 'bun:test';
import manifest from '../../manifest.ts';

test('every post route (a comment, a comment on an issue, a reply, a line comment, a review, a resolve, a merge, a queue join, a re-run, a task from an issue) is applied once per request id, and names a declared read to reconcile with', () => {
  const routes = manifest.actions?.routes ?? [];
  const posts = routes.filter(route => route.method === 'POST' && route.door !== 'public');
  expect(posts.length).toBe(10);
  for (const post of posts) {
    const reconcile = post.idempotent?.reconcile;
    expect(reconcile).toBeDefined();
    expect(routes.some(route => `${route.method} ${route.path}` === reconcile)).toBe(true);
  }
});
