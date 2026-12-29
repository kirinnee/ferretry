/** THE PAGE OF AN ITEM, read loosely and as pure rules (plan 5). Made-up words only. */

import { describe, expect, it } from 'bun:test';
import { DaemonResponseError } from '../../../../app/lib/agenda-call.ts';
import {
  doneCount,
  isStaleTick,
  ITEM_TICKS,
  itemPageOf,
  partShown,
  taskOfItem,
  tasksOfItem,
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

  it('puts what an item of before rested on into its words, and loses none: around first, Based on after where we are, the idea in the line', () => {
    const stored = (page: unknown) => ({
      ...read(page),
      agenda: { premise: 'Water the ferns', whereWeAre: 'The soil is dry.', rounds: [{}] },
    });
    const page = itemPageOf(
      stored({ ...todo, leftOut: [], basis: 'Dry soil.', around: 'Rain on Monday.', idea: true }),
    );
    expect(page?.overview).toEqual([{ label: 'My idea', text: 'Water the ferns' }]);
    const now = page?.now ?? '';
    expect(now.indexOf('Rain on Monday.')).toBeGreaterThanOrEqual(0);
    expect(now.indexOf('Rain on Monday.')).toBeLessThan(now.indexOf('The soil is dry.'));
    expect(now.indexOf('The soil is dry.')).toBeLessThan(now.indexOf('Based on: Dry soil.'));
    // An item of before with none of them says none of them.
    const older = itemPageOf(stored({ ...todo, leftOut: [] }));
    expect(older?.overview).toEqual([{ label: 'You wanted', text: 'Water the ferns' }]);
    expect(older?.now).not.toContain('Based on');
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
    expect(partShown(itemPageOf(read(todo)), 'tabs')).toBe(true);
    expect(partShown(itemPageOf(read({ ...todo, leftOut: ['tabs'] })), 'tabs')).toBe(false);
    expect(partShown(undefined, 'tabs')).toBe(true);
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

describe('the one task an item is about', () => {
  const item = (agenda: object, page?: object) => ({
    agenda: {
      title: 'The pump',
      premise: '',
      context: '',
      whereWeAre: '',
      links: { tasks: [] },
      rounds: [],
      ...agenda,
    },
    ...(page === undefined ? {} : { page }),
  });
  const of = (agenda: object, page?: object) => taskOfItem(item(agenda, page), undefined);

  it('is the one its answer is the yes to, else the only one it links, whatever its words name', () => {
    expect(taskOfItem(item({ links: { tasks: ['F1'] } }), 'F9')).toBe('F9');
    expect(of({ links: { tasks: ['F1'] }, title: 'The pump of &F27' })).toBe('F1');
    expect(of({ links: { tasks: ['F1', 'F2'] }, title: 'The pump of &F27' })).toBeUndefined();
  });

  it('is, with no link, the only one its words name: in the title, in what it says or in what it asks now', () => {
    expect(of({ premise: 'The pump of &F27 is planned.' })).toBe('F27');
    expect(of({ title: 'The pump of &F27', whereWeAre: '&F27 waits for you; (&F27) is planned.' })).toBe('F27');
    const action = { type: 'choice', options: [{ id: 'yes', label: 'Buy it', detail: 'It is for &C4.' }] };
    expect(of({ rounds: [{ action: { type: 'got-it', text: '&F1' } }, { action }] })).toBe('C4');
    expect(of({ rounds: [{ action, after: 'Then &F8 goes on.' }] })).toBeUndefined();
    expect(of({}, { need: 'Say yes to &F27.', steps: [{ id: 'a', text: 'Read &F27.' }] })).toBe('F27');
    // What the owner wrote moves no tab under their eyes.
    const reply = { type: 'words', text: 'And &F28?' };
    expect(
      of({
        title: 'The pump of &F27',
        rounds: [
          { action, reply },
          { action: { type: 'got-it' }, reply },
        ],
      }),
    ).toBe('F27');
    // An old item without a page says it in its context; with one, that holds the text of its tabs.
    expect(of({ context: 'About &F27.' })).toBe('F27');
    expect(of({ context: 'About &F27.' }, { need: 'Read it.' })).toBeUndefined();
  });

  it('several are all of them, each once, by the same order of who says it: the yes, the links, the words', () => {
    const all = (agenda: object, asked?: string) => tasksOfItem(item(agenda), asked);
    expect(all({ links: { tasks: ['F1', 'F2', 'F1'] }, title: 'The pump of &F27' })).toEqual(['F1', 'F2']);
    expect(all({ links: { tasks: ['F1', 'F2'] } }, 'F9')).toEqual(['F9']);
    expect(all({ title: '&F27 and &F28', premise: 'First &F28.' })).toEqual(['F27', 'F28']);
    expect(all({})).toEqual([]);
    expect(tasksOfItem(null, undefined)).toEqual([]);
  });

  it('is none when it names two, and code, links and other signs name nothing', () => {
    expect(of({ title: '&F27 and &F28' })).toBeUndefined();
    for (const premise of [
      'Run `fy task show &F27`.',
      '```\nfy task show &F27\n```',
      '~~~~\n~~~\n&F27',
      '[the pump of &F27](https://example.test/pump)',
      'https://example.test/?a=1&F27',
      'F27, ^A27 and AT&T27',
      // Another machine's: this one may hold another task under the same number.
      '&F27@laptop',
    ])
      expect(of({ premise }), premise).toBeUndefined();
    expect(of({ premise: '```\n&F1\n```\nIt is &F27, not `&F2`.' })).toBe('F27');
    for (const read of [null, 'x', {}, { agenda: null }, { agenda: {} }])
      expect(taskOfItem(read, undefined)).toBeUndefined();
  });
});
