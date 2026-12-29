import { describe, expect, test } from 'bun:test';
import { type AskedOf, readAsked, waitsOf } from '../../daemon/lib/asked.ts';
import { askRow, at, BUILDER, LEAD, ms } from '../support/world.ts';

const of: AskedOf = {
  task: 'F1',
  family: new Set(['F1', 'F2']),
  ferrets: new Map([[LEAD, [{ from: ms(1), to: ms(5) }]]]),
  whole: { from: ms(0), to: ms(10) },
};
const agenda = (tasks: readonly string[], rounds: readonly unknown[] = []) => ({
  agenda: { links: { tasks }, rounds },
});
const replied = (h: number, by: string) => ({ reply: { at: at(h), by } });
type Item = readonly [ReturnType<typeof askRow>, unknown, unknown];
const asks = (items: readonly Item[], broken: readonly string[] = []) =>
  ({
    find: async ({ in: scope }: { readonly in: string }) => {
      if (broken.includes(scope)) throw new Error('busy');
      return { rows: scope === 'task:F1' ? items.map(([row]) => row) : [], next: null, counts: {} };
    },
    show: async (id: string) => {
      if (broken.includes(id)) throw new Error('busy');
      return items.find(([row]) => row.id === id)?.[1];
    },
    readAgenda: async (id: string) => items.find(([row]) => row.id === id)?.[2],
  }) as never;

describe('what the owner was asked', () => {
  test('a later round waits from the answer before it', () => {
    expect(waitsOf(ms(1), [ms(4), ms(2)], ms(6)).map(({ from, to }) => [from, to])).toEqual([
      [ms(1), ms(2)],
      [ms(2), ms(4)],
      [ms(4), ms(6)],
    ]);
    expect(waitsOf(ms(1), [ms(2)], ms(2))).toHaveLength(1);
  });

  test('an open item waits until now; an answered one is an answer about the task', async () => {
    const read = await readAsked(
      asks([
        [askRow('A1', 6, { state: 'open' }), undefined, agenda(['F1'])],
        [askRow('A2', 2), { closedAt: at(3), answeredBy: 'device:d1' }, agenda(['F2'], [replied(2.5, 'host')])],
      ]),
      of,
    );
    expect(read.waits.map(({ from, to }) => [from, to])).toEqual([
      [ms(6), ms(10)],
      [ms(2), ms(2.5)],
      [ms(2.5), ms(3)],
    ]);
    expect(read.replies.map(reply => reply.at)).toEqual([ms(2.5), ms(3)]);
    expect(read.short).toBe(false);
  });

  test('a ferret’s own item with no task is a wait and never the yes; one about another task is nothing here', async () => {
    const loose = { about: { kind: 'ferret', ref: LEAD } };
    const read = await readAsked(
      asks([
        [askRow('A1', 2, loose), { closedAt: at(3), answeredBy: 'host' }, agenda([])],
        [askRow('A2', 7, loose), { closedAt: at(8), answeredBy: 'host' }, agenda([])],
        [askRow('A3', 2, loose), { closedAt: at(3), answeredBy: 'host' }, agenda(['F9'])],
        [askRow('A4', 2, { ...loose, from: BUILDER }), { closedAt: at(3), answeredBy: 'host' }, undefined],
      ]),
      of,
    );
    expect(read.waits.map(({ from, to }) => [from, to])).toEqual([[ms(2), ms(3)]]);
    expect(read.replies).toEqual([]);
  });

  test('a notice is no wait, a ferret’s answer is no yes, and an end nobody recorded ends at the last answer', async () => {
    const read = await readAsked(
      asks([
        [askRow('A1', 2, { type: 'notice' }), { closedAt: at(3), answeredBy: 'host' }, agenda(['F1'])],
        [askRow('A2', 4), { closedAt: at(5), answeredBy: LEAD }, agenda(['F1'])],
        [askRow('A3', 6), {}, agenda(['F1'])],
        [askRow('A4', 7, { type: 'notice' }), {}, agenda(['F1'], [replied(8, LEAD)])],
      ]),
      of,
    );
    expect(read.waits.map(({ from, to }) => [from, to])).toEqual([[ms(4), ms(5)]]);
    expect(read.replies).toEqual([{ at: ms(3) }]);
  });

  test('what could not be read is said', async () => {
    const one: Item = [askRow('A1', 2), {}, agenda(['F1'])];
    expect((await readAsked(asks([one], [`ferret:${LEAD}`]), of)).short).toBe(true);
    expect(await readAsked(asks([one], ['A1']), of)).toEqual({ waits: [], replies: [], short: true });
    const crowd = Array.from(
      { length: 70 },
      (_, index): Item => [askRow(`A${String(index + 1)}`, 2), {}, agenda(['F1'])],
    );
    expect((await readAsked(asks(crowd), of)).short).toBe(true);
    const ferrets = new Map(Array.from({ length: 12 }, (_, index) => [`f${String(index)}`, []] as const));
    expect((await readAsked(asks([]), { ...of, ferrets })).short).toBe(true);
  });
});
