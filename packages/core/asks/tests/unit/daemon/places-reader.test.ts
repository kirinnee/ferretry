import { describe, expect, test } from 'bun:test';
import { queryFrom } from '@ferretry/kernel/contract';
import {
  PLACE_LIMITS,
  type PlaceSource,
  PlaceTagsAnswerSchema,
  type PlaceThing,
  PlacesOfAnswerSchema,
} from '../../../contract/index.ts';
import { PlacesReader } from '../../../daemon/lib/places-reader.ts';
import { placeRoutes } from '../../../daemon/lib/routes/place-routes.ts';

const F12: PlaceThing = { kind: 'task', id: 'F12' };
const A3: PlaceThing = { kind: 'topic', id: 'A3' };
const tea = { text: 'Tea', means: 'Stands on the shelf Tea' };

/** A reader over made-up plugins, with a clock that is moved by hand. */
const reader = (sources: Readonly<Record<string, PlaceSource>>) => {
  const warned: string[] = [];
  const waits: { ms: number; fire: () => void; stopped: boolean }[] = [];
  const places = new PlacesReader({
    sources: () => Object.entries(sources).map(([id, item]) => ({ id, item })),
    after: (ms, fire) => {
      const wait = { ms, fire, stopped: false };
      waits.push(wait);
      return () => {
        wait.stopped = true;
      };
    },
    warn: text => void warned.push(text),
  });
  return { places, warned, waits };
};
/** Every answer that is there already has been taken. */
const settled = (): Promise<void> => new Promise(resolve => setImmediate(resolve));
const never = <T>(): Promise<T> => new Promise<T>(() => undefined);

describe('the reader of the general places', () => {
  test('with no plugin on, every place is empty and nothing is waited for', async () => {
    const { places, waits, warned } = reader({});
    expect((await places.tags([F12])).size).toBe(0);
    expect(await places.segments(F12)).toEqual([]);
    expect(await places.planLines({ task: F12, version: 1, markdown: '' })).toEqual([]);
    expect(await places.border(F12, 'work')).toBeUndefined();
    expect(await places.says({ verb: 'done', stage: 'done', task: F12 })).toEqual([]);
    expect([waits, warned]).toEqual([[], []]);
  });

  test('what two plugins say stands in their order, each with its name', async () => {
    const { places, waits } = reader({
      shelves: {
        tags: async () => new Map([['task:F12', tea]]),
        segment: async () => ({ title: 'Shelf', lines: [{ text: 'Tea' }] }),
        planLines: async () => [{ text: 'Stays on Tea' }, { text: 'Reaches into Coffee', decision: true }],
        border: async (_, who) => (who === 'work' ? 'Stay on Tea.\n' : 'Look for changes off Tea.'),
        says: async () => 'Tea was not left.',
      },
      colours: {
        tags: async () =>
          new Map([
            ['task:F12', { ...tea, text: 'Green' }],
            ['topic:A3', { ...tea, text: 'Red' }],
          ]),
        border: async () => 'Green only.',
        says: async () => undefined,
      },
    });
    const tags = await places.tags([F12, A3]);
    expect(tags.get('task:F12')?.map(tag => [tag.by, tag.text])).toEqual([
      ['shelves', 'Tea'],
      ['colours', 'Green'],
    ]);
    expect(tags.get('topic:A3')?.map(tag => tag.text)).toEqual(['Red']);
    expect(await places.segments(F12)).toEqual([{ by: 'shelves', title: 'Shelf', lines: [{ text: 'Tea' }] }]);
    expect((await places.planLines({ task: F12, version: 1, markdown: '' })).map(line => line.decision)).toEqual([
      undefined,
      true,
    ]);
    expect(await places.border(F12, 'work')).toBe('Stay on Tea.\n\nGreen only.');
    expect(await places.border(F12, 'review')).toBe('Look for changes off Tea.\n\nGreen only.');
    expect(await places.says({ verb: 'built', stage: 'built', task: F12 })).toEqual(['Tea was not left.']);
    expect(waits.every(wait => wait.stopped && wait.ms === PLACE_LIMITS.waitMs)).toBe(true);
  });

  test('a slow plugin costs one wait and only its own words', async () => {
    const { places, waits, warned } = reader({
      slow: { says: () => never(), border: () => never() },
      quick: { says: async () => 'Here.', border: async () => 'Here too.' },
    });
    const said = places.says({ verb: 'spec', stage: 'spec', task: F12 });
    await settled();
    waits[0]?.fire();
    expect(await said).toEqual(['Here.']);
    const border = places.border(F12, 'work');
    await settled();
    waits[1]?.fire();
    expect(await border).toBe('Here too.');
    // Told once in the log, not at every read.
    expect(warned).toEqual(['places: what "slow" adds is left out: it took longer than 200 ms']);
  });

  test('a plugin that throws, rejects or answers a wrong shape has nothing to say', async () => {
    let well = false;
    const { places, warned } = reader({
      throws: {
        says: () => {
          throw new Error('broken');
        },
      },
      rejects: { says: async () => await Promise.reject(new Error('gone')) },
      wrong: { says: async () => (well ? 'Well.' : 'two\nlines'), tags: async () => ({}) as never },
      good: { says: async () => 'Good.' },
    });
    expect(await places.says({ verb: 'done', stage: 'done', task: F12 })).toEqual(['Good.']);
    expect(warned).toHaveLength(3);
    expect((await places.tags([F12])).size).toBe(0);
    well = true;
    expect(await places.says({ verb: 'done', stage: 'done', task: F12 })).toEqual(['Well.', 'Good.']);
    well = false;
    await places.says({ verb: 'done', stage: 'done', task: F12 });
    // It answered well in between, so the new fault is told again; the other two still stand.
    expect(warned).toHaveLength(4);
  });

  test('a plugin that answers at once, with no promise, is heard and breaks nothing', async () => {
    const { places, warned } = reader({ quick: { says: (() => 'At once.') as never } });
    expect(await places.says({ verb: 'done', stage: 'done', task: F12 })).toEqual(['At once.']);
    expect(warned).toEqual([]);
  });

  test('border texts past the total are left out whole, the last ones first', async () => {
    const big = 'x'.repeat(PLACE_LIMITS.borderBytes);
    const border = async () => big;
    const { places } = reader({ a: { border }, b: { border }, c: { border }, d: { border: async () => 'late' } });
    expect(await places.border(F12, 'work')).toBe([big, big, big].join('\n\n'));
  });

  test('a page of rows is one call, and no more things than the limit', async () => {
    const asked: number[] = [];
    const { places } = reader({
      shelves: {
        tags: async things => {
          asked.push(things.length);
          return new Map();
        },
      },
    });
    await places.tags(Array.from({ length: 300 }, (_, at): PlaceThing => ({ kind: 'task', id: `F${String(at + 1)}` })));
    await places.tags([]);
    expect(asked).toEqual([PLACE_LIMITS.things]);
  });
});

describe('the routes of the general places', () => {
  const { places } = reader({
    shelves: {
      tags: async () => new Map([['task:F12', tea]]),
      segment: async () => ({ title: 'Shelf', lines: [{ text: 'Tea', opens: '/projects/shop' }] }),
    },
  });
  const routes = placeRoutes(places);
  const call = (path: string, params: Readonly<Record<string, string>> = {}) =>
    ({
      request: { query: queryFrom(new URL(path, 'http://localhost').searchParams) },
      params: new Map(Object.entries(params)),
    }) as never;

  test('the tags of a page of rows', async () => {
    const answer = await routes['GET /v1/places/tags'](call('/v1/places/tags?on=task:F12&on=topic:A3'));
    expect(PlaceTagsAnswerSchema.parse(JSON.parse(answer.body))).toEqual({
      tags: { 'task:F12': [{ ...tea, by: 'shelves' }] },
    });
  });

  test('one thing, whole', async () => {
    const read = async (kind: string, id: string) =>
      PlacesOfAnswerSchema.parse(JSON.parse((await routes['GET /v1/places/:kind/:id'](call('/', { kind, id }))).body));
    expect(await read('task', 'F12')).toEqual({
      tags: [{ ...tea, by: 'shelves' }],
      segments: [{ title: 'Shelf', lines: [{ text: 'Tea', opens: '/projects/shop' }], by: 'shelves' }],
    });
    expect((await read('item', 'A9')).tags).toEqual([]);
  });

  test('a name that is no thing, or too many, is refused', async () => {
    const tags = routes['GET /v1/places/tags'];
    await expect(tags(call('/v1/places/tags?on=ferret:F1'))).rejects.toThrow('a thing is task, topic or item');
    await expect(tags(call('/v1/places/tags?on=task'))).rejects.toThrow('a thing is task, topic or item');
    const many = Array.from({ length: 201 }, (_, at) => `on=task:F${String(at + 1)}`).join('&');
    await expect(tags(call(`/v1/places/tags?${many}`))).rejects.toThrow('at most 200 things');
    await expect(routes['GET /v1/places/:kind/:id'](call('/', { kind: 'task', id: '../x' }))).rejects.toThrow(
      'a thing is',
    );
  });
});
