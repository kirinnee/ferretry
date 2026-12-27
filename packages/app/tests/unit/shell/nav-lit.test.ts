import { describe, expect, test } from 'bun:test';
import type { NavEntry } from '../../../src/layout/engine.ts';
import { screenEntryLit } from '../../../src/shell/nav-targets.ts';

const place = (plugin: string, id: string, path: string) => ({ plugin, id, path, label: id });
const entry = (screen: ReturnType<typeof place>): NavEntry => ({ kind: 'screen', screen }) as unknown as NavEntry;

const STATUS = place('usage', 'status', 'status');
const INSIGHTS = place('usage', 'insights', 'insights');
const FERRETS = place('ferrets', 'ferrets', 'ferrets');
const ENTRIES = [entry(FERRETS), entry(STATUS), entry(INSIGHTS)];
const lit = (page: { plugin: string; path: string }) =>
  ENTRIES.filter(each => each.kind === 'screen' && screenEntryLit(page, each, ENTRIES)).map(each =>
    each.kind === 'screen' ? each.screen.id : '',
  );

describe('which entry of the menu is lit', () => {
  test('a plugin with two entries lights only the one whose section the page is in', () => {
    expect(lit(STATUS)).toEqual(['status']);
    expect(lit(INSIGHTS)).toEqual(['insights']);
    expect(lit(place('usage', 'query', 'insights/query'))).toEqual(['insights']);
  });

  test('the ferret page still lights Ferrets, and a page of a plugin with no entry of its own section lights the plugin as before', () => {
    expect(lit(place('conversation', 'chat', 'ferrets/:ferret/chat'))).toEqual(['ferrets']);
    expect(lit(place('usage', 'other', 'elsewhere'))).toEqual(['status', 'insights']);
  });
});
