import { describe, expect, test } from 'bun:test';
import { TOPIC_ROUTE_KEYS } from '@ferretry/core-asks/contract/v2';
import manifest from '../../manifest.ts';

describe('the Topics manifest', () => {
  test('declares exactly the five routes Asks hands it, at their old paths', () => {
    expect(manifest.actions.routes.map(route => route.key).sort()).toEqual([...TOPIC_ROUTE_KEYS].sort());
  });
  test('a write is applied once per request id and reconciles by reading the topic, as before', () => {
    const byKey = new Map<string, (typeof manifest.actions.routes)[number]>(
      manifest.actions.routes.map(route => [route.key, route]),
    );
    expect(byKey.get('POST /v1/topics')?.idempotent).toMatchObject({
      via: 'kernel',
      windowHours: 168,
      reconcile: 'GET /v1/topics',
    });
    expect(byKey.get('PUT /v1/topics/:id')?.idempotent).toMatchObject({
      via: 'kernel',
      windowHours: 168,
      reconcile: 'GET /v1/topics/:id',
    });
    for (const key of ['GET /v1/topics', 'GET /v1/topics/:id', 'GET /v1/topics/:id/previous'])
      expect(byKey.get(key)?.idempotent).toBeUndefined();
  });
  test('is not in the simple-mode chat set: it can be turned off, so simple mode keeps only the chat', () => {
    expect(manifest.chatSet).toBeUndefined();
  });
  test('needs Asks and has no verb or capability of its own yet', () => {
    expect(Object.keys(manifest.needs ?? {})).toEqual(['asks']);
    expect('cli' in manifest.actions).toBe(false);
    expect(manifest.actions.routes.every(route => route.capability === undefined)).toBe(true);
  });
});
