import { expect, test } from 'bun:test';
import {
  forgetDeletedFerrets,
  keptInTerminalsFile,
  type KeptPerFerret,
} from '../../../../daemon/adapters/terminal/deleted-ferrets.ts';

/** A place that keeps something of these ferrets. `stuck` ones cannot be removed, `broken` ones throw. */
function placeOf(names: readonly string[], trouble: { stuck?: readonly string[]; broken?: readonly string[] } = {}) {
  const left = new Set(names);
  const place: KeptPerFerret = {
    ferrets: async () => [...left],
    forget: async ferret => {
      if (trouble.broken?.includes(ferret) === true) throw new Error('made-up fault');
      if (trouble.stuck?.includes(ferret) === true) return false;
      left.delete(ferret);
      return true;
    },
  };
  return { place, left };
}

function pass(places: readonly KeptPerFerret[], answers: Record<string, boolean | undefined>) {
  const failed: number[] = [];
  const stop = new AbortController();
  const seen = { pauses: 0 };
  const asked: string[] = [];
  const run = async () =>
    await forgetDeletedFerrets({
      places,
      deleted: async ferret => {
        asked.push(ferret);
        if (ferret === 'unasked') throw new Error('made-up fault');
        return answers[ferret];
      },
      pause: async () => {
        seen.pauses += 1;
      },
      signal: stop.signal,
      failed: count => void failed.push(count),
    });
  return { run, failed, stop, seen, asked };
}

test('only a deletion that is finished takes anything: a ferret that is there and one nobody can speak for stay', async () => {
  const lines = placeOf(['deleted', 'there', 'unknown']);
  const file = placeOf(['deleted', 'there', 'unknown']);
  const w = pass([lines.place, file.place], { deleted: true, there: false, unknown: undefined });

  expect(await w.run()).toBe(2);

  expect([...lines.left]).toEqual(['there', 'unknown']);
  expect([...file.left]).toEqual(['there', 'unknown']);
  expect(w.failed).toEqual([]);
  expect(await w.run()).toBe(0);
});

test('what could not be removed or asked is told once, takes nothing from the others, and is tried again', async () => {
  const lines = placeOf(['stuck', 'broken', 'unasked', 'deleted'], { stuck: ['stuck'], broken: ['broken'] });
  const unreadable: KeptPerFerret = {
    ferrets: async () => {
      throw new Error('made-up fault');
    },
    forget: async () => true,
  };
  const w = pass([unreadable, lines.place], { stuck: true, broken: true, deleted: true });

  expect(await w.run()).toBe(1);

  expect([...lines.left]).toEqual(['stuck', 'broken', 'unasked']);
  expect(w.failed).toEqual([4]);
  await w.run();
  expect(w.failed).toEqual([4, 4]);
});

test('a long list lets other work run, and a stop ends the pass', async () => {
  const names = Array.from({ length: 20 }, (_, n) => `f${String(n)}`);
  const w = pass([placeOf(names).place], {});
  await w.run();
  expect(w.seen.pauses).toBe(2);

  w.stop.abort();
  expect(await w.run()).toBe(0);
  expect(w.asked).toHaveLength(20);
});

test("a launch scope's name goes only when nothing runs in it any more", async () => {
  let members: () => Promise<readonly number[]> = async () => [7];
  let scope: string | undefined = 'made-up.scope';
  const forgotten: unknown[] = [];
  const place = keptInTerminalsFile({
    panes: {
      withoutPane: async (sessionOf: (ferret: string) => string) => [sessionOf('f1')],
      scopeOf: async () => scope,
      forget: async (ferret: string, what: unknown) => void forgotten.push([ferret, what]),
    } as never,
    host: { scopeMembers: async () => (await members()) as never },
    sessionOf: ferret => `s-${ferret}`,
  });
  expect(await place.ferrets()).toEqual(['s-f1']);

  // The history goes at once; the name stays for the helper that still runs, and the next pass asks again.
  expect(await place.forget('f1')).toBe(false);
  members = async () => {
    throw new Error('made-up fault');
  };
  await expect(place.forget('f1')).rejects.toThrow('made-up fault');
  members = async () => [];
  expect(await place.forget('f1')).toBe(true);
  scope = undefined;
  expect(await place.forget('f1')).toBe(true);
  expect(forgotten).toEqual([
    ['f1', { ring: 'drop' }],
    ['f1', { ring: 'drop', scope: 's-f1' }],
    ['f1', { ring: 'drop', scope: 's-f1' }],
  ]);
});
