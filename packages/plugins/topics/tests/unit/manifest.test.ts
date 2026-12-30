import { describe, expect, test } from 'bun:test';
import { TOPIC_ROUTE_KEYS } from '@ferretry/core-asks/contract/v2';
import manifest from '../../manifest.ts';

describe('the Topics manifest', () => {
  test('declares exactly the five routes Asks hands it, at their old paths', () => {
    expect(
      manifest.actions.routes
        .map(route => route.key)
        .filter(key => !key.endsWith('/topics-mode'))
        .sort(),
    ).toEqual([...TOPIC_ROUTE_KEYS].sort());
    // Beside them, the switch of one ferret's topics (the same two routes Agenda and Work have).
    expect(
      manifest.actions.routes
        .map(route => route.key)
        .filter(key => key.endsWith('/topics-mode'))
        .sort(),
    ).toEqual(['GET /v1/ferrets/:ferretId/topics-mode', 'PATCH /v1/ferrets/:ferretId/topics-mode']);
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
  test('is no part of the chat set: simple mode turns it off as it does Board and Agenda', () => {
    expect('chatSet' in manifest).toBe(false);
  });
  test('has a page for one topic and a list by address only: topics belong to their ferret, so no menu entry lists them all', () => {
    expect(manifest.ui.screens.map(({ id, path }) => ({ id, path }))).toEqual([
      { id: 'topics', path: 'topics' },
      { id: 'topic', path: 'topic/:topic' },
    ]);
    expect(manifest.ui.screens.every(screen => !('nav' in screen))).toBe(true);
  });
  test('has one tab beside a ferret’s chat', () => {
    expect(manifest.ui.panels.filter(each => each.slot === 'ferret.side').map(each => each.id)).toEqual(['topic']);
  });
  test('needs Asks and Ferrets and declares the thirteen topic verbs', () => {
    expect(Object.keys(manifest.needs ?? {})).toEqual(['asks', 'ferrets']);
    expect((manifest.actions.cli ?? []).map(entry => entry.verb).sort()).toEqual([
      'topic autonomy <id> <value>',
      'topic close <id>',
      'topic delete <id>',
      'topic items <id>',
      'topic ls',
      'topic merge',
      'topic mode',
      'topic new',
      'topic open <id>',
      'topic pin <id> <text>',
      'topic put <id>',
      'topic show <id>',
      'topic unpin <id> <pin-id>',
    ]);
  });
  test('the two doors that write a topic ask for the grant alone, and reading asks for nothing', () => {
    expect(manifest.actions.routes.filter(route => route.capability !== undefined).map(route => route.key)).toEqual([
      'PATCH /v1/ferrets/:ferretId/topics-mode',
      'POST /v1/topics',
      'PUT /v1/topics/:id',
      'POST /v1/topics/:id/close',
      'POST /v1/topics/:id/open',
      'POST /v1/topics/:id/merge',
      'POST /v1/topics/:id/unmerge',
      'POST /v1/topics/:id/delete',
    ]);
    for (const route of manifest.actions.routes)
      if (route.capability !== undefined)
        expect(route.capability).toMatchObject({ capability: 'fleet', axis: 'configure', grantOnly: true });
  });
});
