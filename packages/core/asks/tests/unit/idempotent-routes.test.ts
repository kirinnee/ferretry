import { expect, test } from 'bun:test';
import manifest from '../../manifest.ts';

const routeOf = (key: string) => manifest.actions?.routes?.find(route => `${route.method} ${route.path}` === key);

test('the owner answer and Send now are applied once per request id (the agenda keeps its receipts a week)', () => {
  expect(routeOf('POST /v1/ferrets/:ferretId/agenda')?.idempotent).toEqual({
    via: 'kernel',
    windowHours: 168,
    reconcile: 'GET /v1/ferrets/:ferretId/agenda',
  });
  expect(routeOf('POST /v1/ferrets/:ferretId/agenda/replies')?.idempotent?.reconcile).toBe(
    'GET /v1/ferrets/:ferretId/agenda',
  );
});

test('every reconcile route an idempotent agenda route names is a declared read', () => {
  for (const route of manifest.actions?.routes ?? []) {
    const reconcile = route.idempotent?.reconcile;
    if (reconcile === undefined) continue;
    expect(reconcile.startsWith('GET ')).toBe(true);
    expect(routeOf(reconcile)).toBeDefined();
  }
});
