import { describe, expect, test } from 'bun:test';
import { FEED_ORIGIN } from '../../contract/index.ts';
import manifest from '../../manifest.ts';

describe('feed manifest', () => {
  test('declares the two routes, both on fleet use, and the two verbs', () => {
    expect(manifest.actions.routes.map(route => route.key).sort()).toEqual(['GET /v1/feed', 'POST /v1/feed/refresh']);
    for (const route of manifest.actions.routes)
      expect(route.capability).toMatchObject({ capability: 'fleet', axis: 'use' });
    expect(manifest.actions.cli.map(verb => verb.verb)).toEqual(['feed status', 'feed refresh']);
  });

  test('talks to the compiled origin and nothing else of its own', () => {
    expect(manifest.permissions?.network).toEqual([new URL(FEED_ORIGIN).host, { resolver: 'feed-origin' }]);
  });
});
