import { describe, expect, test } from 'bun:test';
import { ITEM_JOIN_ROUTE_KEYS } from '@ferretry/core-asks/contract/v2';
import manifest from '../../manifest.ts';

describe('agenda manifest', () => {
  test('declares the owner-facing routes and the three of items (join, take a join back, answer a question back); the other item routes are Asks’ and push subscriptions are Access’; push/seen is Agenda’s', () => {
    const keys = manifest.actions.routes.map(route => route.key);
    expect(keys).toHaveLength(18);
    expect(keys.filter(key => key.includes('/v1/agendas'))).toEqual([...ITEM_JOIN_ROUTE_KEYS]);
    expect(keys.filter(key => key.includes('/push'))).toEqual(['POST /v1/push/seen']);
    expect(keys.some(key => /\/agenda(\/|$)/.test(key) && key.includes(':ferret/agenda'))).toBe(false);
  });
  test('the owner-only routes refuse a ferret', () => {
    for (const route of manifest.actions.routes)
      if (route.path.startsWith('/v1/machine') || `${route.path}/`.startsWith('/v1/agenda/'))
        expect(route.caller).toBe('person');
    // Joining items is a ferret's too: the daemon decides whose they are.
    for (const route of manifest.actions.routes)
      if (route.path.startsWith('/v1/agendas/')) expect(route.caller).toBe('any');
  });
  test('state files start at format 1 and the words are agenda and buzz', () => {
    expect(manifest.data.state.map(file => [file.path, file.format])).toEqual([
      ['seen.json', 1],
      ['buzzes.jsonl', 1],
      ['modes.json', 1],
      ['nudges.json', 1],
      ['rest-nudges.json', 1],
      ['notices.json', 1],
      ['waits.json', 1],
    ]);
    expect(manifest.words.map(word => word.word)).toEqual(['agenda', 'buzz']);
  });
});
