/**
 * WHICH READS MAY BE HELD ON THE DEVICE: opt-in by the manifest (`keep: true`), a GET, never `noStore`, and never under a
 * family that carries or gates a secret. Each denied family is its own test, so removing one from the list fails by name.
 */
import { describe, expect, test } from 'bun:test';
import { keptRoutes, mayKeep, NEVER_HELD } from '../../../src/client/held-routes.ts';
import { surface } from './fixtures.ts';

const keep = (key: string, more: { noStore?: boolean } = {}) => ({ key, keep: true as const, ...more });

describe('mayKeep: allow by the manifest', () => {
  test('a GET under /v1 that asks to be kept, and is not noStore, may', () => {
    expect(mayKeep(keep('GET /v1/ferrets'))).toBe(true);
    expect(mayKeep(keep('GET /v1/agenda/open'))).toBe(true);
    expect(mayKeep(keep('GET /v1/ferrets/:ferretId/sends'))).toBe(true);
  });

  test('a route that does not ask to be kept is not kept', () => {
    expect(mayKeep({ key: 'GET /v1/ferrets' })).toBe(false);
  });

  test.each(['POST', 'PUT', 'PATCH', 'DELETE'])('a %s is never kept, whatever the manifest says', method => {
    expect(mayKeep(keep(`${method} /v1/ferrets`))).toBe(false);
  });

  test('a noStore read is not kept: the route must drop noStore and say why before it may be', () => {
    expect(mayKeep(keep('GET /v1/agenda/open', { noStore: true }))).toBe(false);
  });

  test('a path outside /v1, a bare /v1 and a key that is not a route are not kept', () => {
    expect(mayKeep(keep('GET /health'))).toBe(false);
    expect(mayKeep(keep('GET /v1'))).toBe(false);
    expect(mayKeep(keep('nonsense'))).toBe(false);
  });
});

describe('mayKeep: deny by prefix', () => {
  test.each([...NEVER_HELD])('/v1/%s is never held, even when a manifest asks', family => {
    expect(mayKeep(keep(`GET /v1/${family}`))).toBe(false);
    expect(mayKeep(keep(`GET /v1/${family}/:id/anything`))).toBe(false);
  });

  test('the families the review named are on the list', () => {
    for (const family of [
      'secrets',
      'pair',
      'passkeys',
      'logins',
      'accounts',
      'grants',
      'input-requests',
      'phone-approvals',
    ])
      expect(NEVER_HELD).toContain(family);
  });

  test('a family that merely starts with a denied word is judged by its own name', () => {
    expect(mayKeep(keep('GET /v1/secrets-report-not-a-thing'))).toBe(true);
    expect(mayKeep(keep('GET /v1/paired-things'))).toBe(true);
  });
});

describe('keptRoutes', () => {
  test('collects only the allowed kept routes across every compiled package', () => {
    const entry = surface('conversation');
    (entry.manifest.actions as { routes: unknown[] }).routes = [
      keep('GET /v1/ferrets'),
      keep('GET /v1/secrets'),
      keep('GET /v1/agenda/open', { noStore: true }),
      { key: 'GET /v1/ferrets/:ferretId/sends' },
    ];
    expect([...keptRoutes([entry])]).toEqual(['GET /v1/ferrets']);
  });
});
