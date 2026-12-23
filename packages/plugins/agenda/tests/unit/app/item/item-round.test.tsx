/**
 * THE ITEM ON THE ASK'S PAGE (plan 5): an agenda that carries an item page draws its parts once, a tick goes to the ticks route with the step's
 * words, and an agenda with no page is drawn as it always was. Made-up words only.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, type Mounted } from '@ferretry/app/testing';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { askWorld, full } from '../../../support/app/ask-world.ts';
import { click, mountShell, tableOf } from '../../../support/app/agenda-mount.tsx';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const STEPS = [
  { id: 'water', text: 'Water the ferns' },
  { id: 'prune', text: 'Prune the vine' },
];
const FORM = {
  type: 'form',
  fields: [{ id: 'steps', type: 'many', label: 'Chores', options: STEPS.map(step => ({ label: step.text })) }],
};
const agendaOf = (page: unknown) => ({
  id: 'A9',
  etag: 'etag-1',
  state: 'open',
  waiting: 'owner',
  topic: 'A7',
  agenda: {
    title: 'Garden chores',
    topic: 'A7',
    premise: 'The garden needs two chores.',
    context: page === undefined ? 'Old background.' : '## Notes\n\nA plain copy of the page.',
    whereWeAre: 'Both are open.',
    links: { tasks: [], artifacts: [] },
    rounds: [{ action: FORM, after: 'Then it is done.' }],
  },
  action: FORM,
  ...(page === undefined ? {} : { page }),
});
const open = async (agenda: unknown) => {
  const world = askWorld();
  world.daemon.asks.A9 = full(9, { type: 'agenda', from: undefined, about: { kind: 'machine' }, raiser: 'board' });
  world.daemon.agendas.A9 = agenda;
  const table = tableOf(world);
  mounted = await mountShell(<AskPage ask="A9" onBack={() => {}} runtime={table.runtime} />);
  return { root: mounted.container as HTMLElement, table };
};
const todoPage = (over: Record<string, unknown> = {}) => ({
  type: 'todo',
  need: 'Do both chores.',
  leftOut: [],
  tabs: [],
  steps: STEPS,
  ticks: { round: 1, done: {} },
  ...over,
});

describe('an item on the ask page', () => {
  it('draws its steps and says every part once', async () => {
    const { root } = await open(agendaOf(todoPage()));
    expect(root.querySelectorAll('[data-step]')).toHaveLength(2);
    expect(root.textContent?.split('The garden needs two chores.').length).toBe(2);
    expect(root.textContent?.split('Both are open.').length).toBe(2);
    expect(root.textContent).not.toContain('A plain copy of the page.');
  });

  it('draws no about and no where for the parts the item leaves out', async () => {
    const { root } = await open(agendaOf(todoPage({ leftOut: ['about', 'where'] })));
    expect(root.textContent).not.toContain('The garden needs two chores.');
    expect(root.textContent).not.toContain('Both are open.');
    expect(root.querySelector('[data-step]')).not.toBeNull();
  });

  it('sends a tick to the ticks route with the round, the step and its words', async () => {
    const { root, table } = await open(agendaOf(todoPage()));
    await click(root, '[data-step="prune"] input');
    const sent = table.world.daemon.asked.filter(each => each.route === 'PUT /v1/agendas/:id/ticks');
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toEqual({ round: 1, step: 'prune', text: 'Prune the vine', done: true });
  });

  it('draws an agenda with NO page as it always was: its background, no item parts', async () => {
    const { root } = await open(agendaOf(undefined));
    expect(root.querySelector('[data-step]')).toBeNull();
    expect(root.querySelector('.fy-item')).toBeNull();
    expect(root.textContent).toContain('Old background.');
    expect(root.textContent).toContain('The garden needs two chores.');
    expect(root.querySelector('[data-agenda-form]')).not.toBeNull();
  });
});
