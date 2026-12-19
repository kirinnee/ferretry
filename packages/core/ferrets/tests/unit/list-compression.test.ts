import { expect, test } from 'bun:test';
import manifest from '../../manifest.ts';

const routeOf = (key: string) => manifest.actions?.routes?.find(route => route.key === key);

test('R501 the renamed GET list retains compression opt-in', () => {
  expect(routeOf('GET /v1/ferrets')).toMatchObject({ compress: true });
});

test('R-0134 the ferret list is held on the device: keep, no longer noStore, and no other ferret read is kept', () => {
  expect(routeOf('GET /v1/ferrets')).toMatchObject({ keep: true });
  // held-routes.ts rule 3: a kept read is not `noStore`. Every other ferret read still is, and none is kept.
  expect(routeOf('GET /v1/ferrets')).not.toHaveProperty('noStore', true);
  for (const key of [
    'GET /v1/ferrets/:ferretId',
    'GET /v1/ferrets/:ferretId/live',
    'GET /v1/ferrets/:ferretId/subtree',
  ])
    expect(routeOf(key)).toMatchObject({ noStore: true });
  expect(manifest.actions?.routes?.filter(route => route.keep === true).map(route => route.key)).toEqual([
    'GET /v1/ferrets',
  ]);
});
