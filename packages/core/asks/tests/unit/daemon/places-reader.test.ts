import { describe, expect, test } from 'bun:test';
import { PLACE_LIMITS, type PlaceSource, type PlaceThing } from '../../../contract/index.ts';
import { PlacesReader } from '../../../daemon/lib/places-reader.ts';

const F12: PlaceThing = { kind: 'task', id: 'F12' };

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
    expect(await places.planLines({ task: F12, version: 1, markdown: '' })).toEqual([]);
    expect(await places.border(F12, 'work')).toBeUndefined();
    expect(await places.says({ verb: 'done', stage: 'done', task: F12 })).toEqual([]);
    expect([waits, warned]).toEqual([[], []]);
  });

  test('what two plugins say stands in their order, each with its name', async () => {
    const { places, waits } = reader({
      shelves: {
        planLines: async () => [{ text: 'Stays on Tea' }, { text: 'Reaches into Coffee', decision: true }],
        border: async (_, who) => (who === 'work' ? 'Stay on Tea.\n' : 'Look for changes off Tea.'),
        says: async () => 'Tea was not left.',
      },
      colours: {
        border: async () => 'Green only.',
        says: async () => undefined,
      },
    });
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
      wrong: { says: async () => (well ? 'Well.' : 'two\nlines') },
      good: { says: async () => 'Good.' },
    });
    expect(await places.says({ verb: 'done', stage: 'done', task: F12 })).toEqual(['Good.']);
    expect(warned).toHaveLength(3);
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
});
