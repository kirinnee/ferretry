/** THE PAGE OF AN ITEM, read loosely and as pure rules (plan 5). Made-up words only. */

import { describe, expect, it } from 'bun:test';
import { DaemonResponseError } from '../../../../app/lib/agenda-call.ts';
import {
  doneCount,
  isStaleTick,
  ITEM_TICKS,
  itemPageOf,
  partShown,
  tickItem,
  tickRefusal,
  todoReply,
  topicOf,
} from '../../../../app/lib/item-page.ts';

const read = (page: unknown, rounds = 1) => ({
  id: 'A9',
  page,
  agenda: { rounds: Array.from({ length: rounds }, () => ({})) },
});
const todo = {
  type: 'todo',
  need: 'Water the ferns. Then rest.',
  leftOut: ['where'],
  tabs: [
    { id: 'notes', title: 'Notes', body: 'Fern notes.' },
    { id: 'plants', fromTopic: 'garden' },
    { id: 'spec', fromWork: 'spec', task: 'F12' },
  ],
  steps: [
    { id: 'water', text: 'Water the ferns' },
    { id: 'rest', text: 'Rest', detail: 'Ten minutes.' },
  ],
  ticks: { round: 1, done: { water: '2026-01-01T00:00:00Z', gone: '2026-01-01T00:00:00Z' } },
};

describe('itemPageOf', () => {
  it('has no page for an agenda that carries none, or one it cannot read', () => {
    expect(itemPageOf(undefined)).toBeUndefined();
    expect(itemPageOf({ id: 'A1' })).toBeUndefined();
    expect(itemPageOf(read({ type: 'poem' }))).toBeUndefined();
    expect(itemPageOf(read('nope'))).toBeUndefined();
  });

  it('reads the parts, tabs of three kinds, and only the ticks of steps that are there', () => {
    const page = itemPageOf(read(todo));
    expect(page?.type).toBe('todo');
    expect(page?.leftOut.has('where')).toBe(true);
    expect(page?.tabs.map(tab => tab.kind)).toEqual(['own', 'topic', 'work']);
    expect([...(page?.done ?? [])]).toEqual(['water']);
  });

  it('reads what the item is based on, what is around it and that it is the ferret’s own idea; an older item has none', () => {
    const page = itemPageOf(read({ ...todo, basis: 'Dry soil.', around: 'Rain on Monday.', idea: true }));
    expect([page?.basis, page?.around, page?.idea]).toEqual(['Dry soil.', 'Rain on Monday.', true]);
    const older = itemPageOf(read(todo));
    expect([older?.basis, older?.around, older?.idea]).toEqual([undefined, undefined, undefined]);
  });

  it('ignores a key it does not know (an older page, a newer daemon) instead of refusing the page', () => {
    const page = itemPageOf(
      read({ ...todo, future: { a: 1 }, tabs: [{ id: 'n', title: 'N', body: 'b', colour: 'red' }] }),
    );
    expect(page?.tabs).toHaveLength(1);
  });

  it('names a tab it cannot read by its id (and its title when it has one), and drops what has no id', () => {
    const page = itemPageOf(
      read({
        ...todo,
        tabs: [
          { id: 'odd', title: 'Seeds', body: 7 },
          { id: 'odder', title: 5 },
          { title: 'No id at all' },
          'plain words',
          null,
        ],
      }),
    );
    expect(page?.tabs).toEqual([
      { kind: 'unknown', id: 'odd', title: 'Seeds' },
      { kind: 'unknown', id: 'odder' },
    ]);
  });

  it('draws his ticks as the read gives them: they carry into the next round when the step and its words are the same', () => {
    expect([...(itemPageOf(read(todo, 2))?.done ?? [])]).toEqual(['water']);
  });
});

describe('what is left out, and the count', () => {
  it('hides a part the page names, in one function, and hides nothing for an agenda with no page', () => {
    const page = itemPageOf(read(todo));
    expect(partShown(page, 'where')).toBe(false);
    expect(partShown(page, 'about')).toBe(true);
    expect(partShown(page, 'need')).toBe(true);
    expect(partShown(undefined, 'where')).toBe(true);
  });

  it('reads the topic an agenda is on', () => {
    expect(topicOf({ agenda: { topic: 'A12' } })).toBe('A12');
    expect(topicOf({ agenda: {} })).toBeUndefined();
    expect(topicOf(null)).toBeUndefined();
  });

  it('counts the steps that are done', () => {
    const steps = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    expect(doneCount(steps, id => id === 'a')).toBe('1 of 3 done');
  });
});

describe('finishing a to-do', () => {
  const steps = [
    { id: 'a', text: 'Water the ferns' },
    { id: 'b', text: 'Rest' },
  ];
  it('is a got-it when the round is one (a single step)', () => {
    expect(todoReply({ type: 'got-it' }, steps.slice(0, 1), new Set(['a']))).toEqual({ type: 'got-it' });
  });
  it('is the pick-many field `steps`, by the words of the steps that are done', () => {
    const action = { type: 'form', fields: [] } as never;
    expect(todoReply(action, steps, new Set(['a', 'b']))).toEqual({
      type: 'form',
      values: { steps: ['Water the ferns', 'Rest'] },
    });
  });
});

describe('a tick', () => {
  it('goes to the ticks route under its own request id', async () => {
    const calls: { route: string; init: unknown }[] = [];
    const client = { call: async (route: string, init: unknown) => void calls.push({ route, init }) } as never;
    await tickItem(client, 'A9', { round: 2, step: 'water', text: 'Water the ferns', done: true });
    await tickItem(client, 'A9', { round: 2, step: 'water', text: 'Water the ferns', done: false });
    expect(calls[0]?.route).toBe(ITEM_TICKS);
    const first = calls[0]?.init as { params: unknown; body: unknown; headers: Record<string, string> };
    expect(first.params).toEqual({ id: 'A9' });
    expect(first.body).toEqual({ round: 2, step: 'water', text: 'Water the ferns', done: true });
    const second = calls[1]?.init as { headers: Record<string, string> };
    expect(first.headers['x-fy-request-id']).not.toBe(second.headers['x-fy-request-id']);
  });

  it('says the machine’s own sentence when it is refused', () => {
    expect(tickRefusal(new DaemonResponseError(409, 'This round was rewritten.'))).toBe(
      'That tick was not kept: This round was rewritten.',
    );
    expect(tickRefusal('boom')).toContain('No answer from the machine');
    expect(tickRefusal(new DaemonResponseError(0, 'The line dropped.'))).toContain('No answer from the machine');
  });

  it('knows a tick for a step whose words changed (409 stale) and says so', () => {
    const stale = new DaemonResponseError(409, 'The step changed.', 'stale');
    expect(isStaleTick(stale)).toBe(true);
    expect(isStaleTick(new DaemonResponseError(409, 'Answered already.', 'ask_closed'))).toBe(false);
    expect(tickRefusal(stale)).toContain('This step has changed');
  });
});
