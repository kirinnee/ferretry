import { describe, expect, test } from 'bun:test';
import {
  PLACE_LIMITS,
  PlaceAddressSchema,
  PlaceBorderSchema,
  PlacePlanLineSchema,
  PlaceSegmentSchema,
  PlaceSentenceSchema,
  type PlaceSource,
  PlaceTagSchema,
  PlaceThingSchema,
  Places,
  placeKey,
} from '../../contract/index.ts';
import manifest from '../../manifest.ts';

/** A made-up plugin that knows which shelf of a shop a thing stands on. It uses every place, and Asks knows nothing of shelves. */
const SHELF: ReadonlyMap<string, string> = new Map([
  ['task:F12', 'Tea'],
  ['topic:A3', 'Tea'],
]);
const shelves: PlaceSource = {
  tags: async things =>
    new Map(
      things.flatMap(thing => {
        const shelf = SHELF.get(placeKey(thing));
        return shelf === undefined ? [] : [[placeKey(thing), { text: shelf, means: `Stands on the shelf ${shelf}` }]];
      }),
    ),
  segment: async thing => {
    const shelf = SHELF.get(placeKey(thing));
    return shelf === undefined
      ? undefined
      : {
          title: 'Shelf',
          lines: [{ text: `${shelf}: everything that is brewed`, opens: '/projects/shop/shelves/tea' }],
        };
  },
  planLines: async plan =>
    plan.markdown.includes('Coffee')
      ? [{ text: 'Stays on Tea' }, { text: 'Tea, and reaches into Coffee: needs the free jars', decision: true }]
      : [{ text: 'Stays on Tea' }],
  border: async (thing, reader) =>
    SHELF.has(placeKey(thing))
      ? reader === 'work'
        ? 'Stay on the shelf Tea.'
        : 'A change off Tea is a finding.'
      : undefined,
  says: async said => (said.verb === 'built' ? 'The shelf Tea was not left.' : undefined),
};

const task = { kind: 'task', id: 'F12', project: 'shop' } as const;

describe('the general places', () => {
  test('Asks offers the one hook, and a plugin contributes its source to it', () => {
    expect(manifest.hooks?.offers?.some(offer => offer.hook === Places)).toBe(true);
    expect([Places.name, Places.mode]).toEqual(['places', 'contribute']);
  });

  test('a made-up plugin fills all four places in the shapes', async () => {
    const tags = await shelves.tags?.([task, { kind: 'item', id: 'A3' }, { kind: 'topic', id: 'A3' }]);
    expect([...(tags?.keys() ?? [])]).toEqual(['task:F12', 'topic:A3']);
    for (const tag of tags?.values() ?? []) expect(PlaceTagSchema.parse(tag)).toEqual(tag);
    const segment = await shelves.segment?.(task);
    expect(PlaceSegmentSchema.parse(segment)).toEqual(segment as never);
    const lines = (await shelves.planLines?.({ task, version: 2, markdown: 'Coffee too' })) ?? [];
    expect(lines.map(line => PlacePlanLineSchema.parse(line).decision)).toEqual([undefined, true]);
    for (const reader of ['work', 'review'] as const)
      expect(PlaceBorderSchema.safeParse(await shelves.border?.(task, reader)).success).toBe(true);
    expect(PlaceSentenceSchema.parse(await shelves.says?.({ verb: 'built', stage: 'built', task }))).toBe(
      'The shelf Tea was not left.',
    );
  });

  test('a thing is named by its own id', () => {
    for (const id of ['F12', 'A3']) expect(PlaceThingSchema.safeParse({ kind: 'task', id }).success).toBe(true);
    for (const id of ['', '&F12', 'f12', 'F0', '../x'])
      expect(PlaceThingSchema.safeParse({ kind: 'task', id }).success).toBe(false);
  });

  test('an address stays inside the app', () => {
    for (const to of ['/board', '/projects/shop/parts/tea?at=2#top'])
      expect(PlaceAddressSchema.safeParse(to).success).toBe(true);
    for (const to of [
      '',
      'board',
      '//other.example',
      '/\\other.example',
      'https://other.example',
      'javascript:1',
      '/a b',
      '/a\n',
    ])
      expect(PlaceAddressSchema.safeParse(to).success).toBe(false);
  });

  test('a text is one line of words within its limit, never cut', () => {
    const tag = (text: string) => PlaceTagSchema.safeParse({ text, means: 'Stands on a shelf' }).success;
    expect([tag('Tea'), tag('T'.repeat(PLACE_LIMITS.tagText))]).toEqual([true, true]);
    for (const text of [
      '',
      ' ',
      ' Tea',
      'Tea ',
      'Tea\nCoffee',
      'Tea\u2028Coffee',
      'T'.repeat(PLACE_LIMITS.tagText + 1),
    ])
      expect(tag(text)).toBe(false);
  });

  test('a border text is bounded in bytes, not in characters', () => {
    expect(PlaceBorderSchema.safeParse('é'.repeat(PLACE_LIMITS.borderBytes / 2)).success).toBe(true);
    expect(PlaceBorderSchema.safeParse('é'.repeat(PLACE_LIMITS.borderBytes / 2 + 1)).success).toBe(false);
    for (const text of ['', ' \n', '\ud800']) expect(PlaceBorderSchema.safeParse(text).success).toBe(false);
  });
});
