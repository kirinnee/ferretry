/** The topic grant's facts, mapped from Board, Asks and Loops; a plugin that is off answers "nothing". */
import { describe, expect, test } from 'bun:test';
import { mergeGrantFacts } from '../../daemon/lib/merge-grant/facts.ts';

const view = (extra: object = {}) => ({
  work: { kind: 'make', stage: 'work' },
  id: 'F2',
  links: { prs: [{ url: 'https://github.com/acme/app/pull/1' }] },
  effectiveTopic: { ferret: 'lead-1', id: 'A4' },
  owner: 'lead-1',
  assignee: 'helper-1',
  parent: { id: 'F1' },
  ...extra,
});
const off = { board: () => undefined, asks: () => undefined, loops: () => undefined };

describe('the merge grant’s facts', () => {
  test('the unit is the gate’s local tasks; a task of another machine counts as unreadable', async () => {
    const gate = (unit: object[], unreadable: string[] = [], linking: object[] = unit) =>
      mergeGrantFacts({
        ...off,
        board: () => ({ card: async () => undefined, mergeGate: async () => ({ unit, linking, unreadable }) }) as never,
      }).gate('url');
    expect(await gate([{ id: 'F1' }])).toEqual({ unit: ['F1'], linking: ['F1'], unreadable: false });
    expect(await gate([{ id: 'F1' }, { id: 'F2', machineId: 'm' }])).toEqual({
      unit: ['F1'],
      linking: ['F1'],
      unreadable: true,
    });
    expect(await gate([], ['F9'])).toEqual({ unit: [], linking: [], unreadable: true });
    // A closed child rides the unit but is not among the open tasks that link the pull request.
    expect(await gate([{ id: 'F1' }, { id: 'F2' }], [], [{ id: 'F1' }])).toEqual({
      unit: ['F1', 'F2'],
      linking: ['F1'],
      unreadable: false,
    });
  });

  test('a task is its links, its effective topic, who holds it and what is above it', async () => {
    const task = async (card: object | undefined) =>
      await mergeGrantFacts({ ...off, board: () => ({ card: async () => card }) as never }).task('F2');
    expect(await task(view())).toEqual({
      id: 'F2',
      prs: ['https://github.com/acme/app/pull/1'],
      topic: 'A4',
      holders: ['lead-1', 'helper-1'],
      parent: 'F1',
    });
    expect(await task(view({ assignee: null, parent: null, effectiveTopic: null }))).toMatchObject({
      holders: ['lead-1'],
      parent: undefined,
      topic: undefined,
    });
    expect((await task(view({ parent: { id: 'F1', machineId: 'm' } })))?.parent).toBeUndefined();
    expect(await task(undefined)).toBeUndefined();
  });

  test('only the links of the spec that stands count: a replaced spec’s pull request is history', async () => {
    const work = { spec: { version: 2 } };
    const prs = [
      { url: 'https://github.com/acme/app/pull/1', specVersion: 1, mergedAt: null },
      { url: 'https://github.com/acme/app/pull/2', specVersion: 2, mergedAt: null },
    ];
    const found = await mergeGrantFacts({
      ...off,
      board: () => ({ card: async () => view({ work, links: { prs } }) }) as never,
    }).task('F2');
    expect(found?.prs).toEqual(['https://github.com/acme/app/pull/2']);
  });

  test('the topic’s word is Asks’, and the judge’s pass is Loops’', async () => {
    const facts = mergeGrantFacts({
      ...off,
      asks: () => ({ topicFields: async () => ({ autonomy: 'own', pinned: [], title: 't' }) }) as never,
      loops: () => ({ judgePassed: async () => true }),
    });
    expect(await facts.autonomy('A4')).toBe('own');
    expect(await facts.autonomy('nonsense')).toBeUndefined();
    expect(await facts.judgePassed('F2', 'a')).toBe(true);
  });

  test('Topics on for a ferret: an Asks with no switch is on, one that says off is off, one that cannot be read is off', async () => {
    const withAsks = (topicsOnFor?: (ferret: string) => Promise<boolean>) =>
      mergeGrantFacts({ ...off, asks: () => ({ topicFields: async () => undefined, topicsOnFor }) as never });
    expect(await withAsks().topicsOn('lead')).toBe(true);
    expect(await withAsks(async () => false).topicsOn('lead')).toBe(false);
    // A switch that cannot be read rejects: no grant, and not "nothing written" either.
    await expect(
      withAsks(async () => {
        throw new Error('down');
      }).topicsOn('lead'),
    ).rejects.toThrow('down');
  });

  test('with the plugins off there is nothing to grant from', async () => {
    const facts = mergeGrantFacts(off);
    expect(await facts.gate('url')).toBeUndefined();
    expect(await facts.task('F1')).toBeUndefined();
    expect(await facts.autonomy('A1')).toBeUndefined();
    expect(await facts.judgePassed('F1', 'a')).toBe(false);
  });
});
