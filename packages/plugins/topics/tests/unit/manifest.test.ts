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
  test('is no part of the chat set: simple mode turns it off as it does Board and Agenda', () => {
    expect('chatSet' in manifest).toBe(false);
  });
  test('has a page for one topic, and a list that is a place in the nav only where the Agenda is off', () => {
    expect(manifest.ui.screens.map(({ id, path }) => ({ id, path }))).toEqual([
      { id: 'topics', path: 'topics' },
      { id: 'topic', path: 'topic/:topic' },
    ]);
    expect(manifest.ui.screens[0]?.nav).toMatchObject({ label: 'Topics', insteadOf: 'agenda.agenda' });
  });
  test('has one tab beside a ferret’s chat', () => {
    expect(manifest.ui.panels.filter(each => each.slot === 'ferret.side').map(each => each.id)).toEqual(['topic']);
  });
  test('needs Asks, declares the eight topic verbs, and has no capability of its own yet', () => {
    expect(Object.keys(manifest.needs ?? {})).toEqual(['asks']);
    expect((manifest.actions.cli ?? []).map(entry => entry.verb).sort()).toEqual([
      'topic autonomy <id> <value>',
      'topic items <id>',
      'topic ls',
      'topic new',
      'topic pin <id> <text>',
      'topic put <id>',
      'topic show <id>',
      'topic unpin <id> <pin-id>',
    ]);
    expect(manifest.actions.routes.every(route => route.capability === undefined)).toBe(true);
  });
});
