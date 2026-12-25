/**
 * A LIMITED DEVICE (one that holds no right to change the machine) READS AND CHATS AND ANSWERS NOTHING: on the item page the answer
 * buttons, the round's form, Later and Not needed are not drawn, and one line stands where they were. A full device and a device whose
 * grant could not be read keep every button as before. Made-up content.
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
  globalThis.localStorage.clear();
});

const LINE = 'This device can read and chat. Answer on another one, or at the computer.';
const OPTIONS = [
  { id: 'approve', label: 'Approve' },
  { id: 'change', label: 'Change' },
  { id: 'not-now', label: 'Not now' },
];
const ACTION = { type: 'choice', options: OPTIONS, recommended: 'approve', why: 'Approve starts the work.' };
const round = {
  id: 'A9',
  etag: 'etag-1',
  state: 'open',
  waiting: 'owner',
  topic: 'A7',
  agenda: {
    title: 'Approve the spec of Badge colour',
    topic: 'A7',
    premise: '&F1 has a spec (version 1) that needs your yes.',
    context: '',
    whereWeAre: '',
    links: { tasks: ['F1'], artifacts: [] },
    rounds: [{ action: ACTION, after: 'Approve starts the work.' }],
  },
  action: ACTION,
};
const grants = (configure: boolean | 'unreadable') => ({
  capabilities: [
    {
      capability: 'fleet',
      configure: configure === true,
      configureRefusal: configure === true ? 'granted' : 'device-not-granted',
    },
  ],
  ...(configure === 'unreadable' ? { broken: true } : {}),
});

const TODO_ACTION = {
  type: 'form',
  fields: [{ id: 'steps', type: 'many', label: 'Chores', options: [{ label: 'Read the notes' }] }],
};
const paged = {
  ...round,
  agenda: { ...round.agenda, rounds: [{ action: TODO_ACTION, after: 'Then it is built.' }] },
  action: TODO_ACTION,
  page: {
    type: 'todo',
    need: 'Read the notes and say yes.',
    leftOut: [],
    tabs: [{ id: 'notes', title: 'Notes', body: 'The kettle has a steel lid.' }],
    steps: [{ id: 'read', text: 'Read the notes' }],
    ticks: { round: 1, done: {} },
  },
};

const FORM_ACTION = {
  type: 'form',
  fields: [
    {
      id: 'colour',
      type: 'one',
      label: 'Which colour for the lid?',
      options: [
        { label: 'Teal', description: 'Cool and calm.' },
        { label: 'Amber', description: 'Warm.' },
      ],
      recommended: ['Teal'],
    },
    { id: 'notes', type: 'text', label: 'Anything else to say?' },
    { id: 'ship', type: 'yesno', label: 'Ship it today?' },
  ],
};
const formItem = (type: 'form' | 'long-form') => ({
  ...round,
  agenda: { ...round.agenda, rounds: [{ action: FORM_ACTION, after: 'Then it is built.' }] },
  action: FORM_ACTION,
  page: {
    type,
    need: 'Say what you want.',
    leftOut: [],
    tabs: [],
    ...(type === 'long-form'
      ? {
          sections: [
            { id: 'colour', title: 'Colour', body: 'The lid needs a colour.' },
            { id: 'notes', title: 'Notes', body: 'Free words.' },
          ],
        }
      : {}),
  },
});

const open = async (configure: boolean | 'unreadable' | 'missing', page?: typeof paged) => {
  const world = askWorld();
  world.daemon.asks.A9 = full(9, { type: 'agenda', from: undefined, about: { kind: 'machine' }, raiser: 'board' });
  world.daemon.agendas.A9 = page ?? round;
  if (configure === 'missing') world.daemon.routes = { 'GET /v1/grants': () => new Error('down') };
  else if (configure === 'unreadable') world.daemon.routes = { 'GET /v1/grants': () => ({ nonsense: true }) };
  else world.daemon.routes = { 'GET /v1/grants': () => grants(configure) };
  const table = tableOf(world);
  mounted = await mountShell(<AskPage ask="A9" onBack={() => {}} runtime={table.runtime} />);
  return { root: mounted.container, world };
};
const answerButtons = (root: ParentNode) => root.querySelectorAll('[data-answer]');
const sent = (world: ReturnType<typeof askWorld>) => world.daemon.asked.filter(each => each.route.startsWith('POST'));

describe('the item page on a limited device', () => {
  it('draws no answer button, no Later and no Not needed, and says the one line ONCE; nothing is sent', async () => {
    const { root, world } = await open(false);
    expect(answerButtons(root)).toHaveLength(0);
    expect(root.querySelector('[data-ask-later]')).toBeNull();
    expect(root.querySelector('[data-ask-change], [data-ask-change-send]')).toBeNull();
    const lines = [...root.querySelectorAll('[data-ask-limited]')];
    expect(lines).toHaveLength(1);
    expect(lines[0]?.textContent).toBe(LINE);
    expect(sent(world)).toEqual([]);
    // The question itself is read whole.
    expect(root.textContent).toContain('needs your yes');
  });

  it('reads an item page whole: its needs, its tabs and every step with its tick stay as words; nothing can be pressed', async () => {
    const { root, world } = await open(false, paged);
    expect(root.textContent).toContain('Read the notes and say yes.');
    // The steps are read whole, with their ticks, as plain words: no box, no button, no field.
    expect(root.querySelector('[data-item-steps-read] [data-step="read"]')?.textContent).toContain('Read the notes');
    expect(root.querySelector('[data-item-read-here]')?.textContent).toBe('You can read this here.');
    expect(root.querySelector('[data-item-steps-read] input, [data-item-steps-read] button')).toBeNull();
    expect(
      root.querySelector('[data-item-steps], [data-item-finish], input[type="checkbox"], [data-item-words]'),
    ).toBeNull();
    expect(root.querySelectorAll('[data-ask-limited]')).toHaveLength(1);
    await click(root, '[data-item-tab="notes"]');
    expect(root.textContent).toContain('The kettle has a steel lid.');
    expect(sent(world)).toEqual([]);
  });

  for (const type of ['form', 'long-form'] as const)
    it(`reads every question of a ${type} item and the options it offers, with nothing to press and nothing sent`, async () => {
      const { root, world } = await open(false, formItem(type) as never);
      const text = root.textContent ?? '';
      if (type === 'form') {
        expect(text).toContain('Which colour for the lid?');
        expect(text).toContain('Anything else to say?');
        expect(text).toContain('Ship it today?');
      } else {
        expect(text).toContain('The lid needs a colour.');
      }
      const colour = root.querySelector('[data-field-options="colour"]');
      expect(colour?.textContent).toContain('Teal');
      expect(colour?.textContent).toContain('Cool and calm.');
      expect(colour?.textContent).toContain('Amber');
      if (type === 'form') {
        expect(root.querySelector('[data-field-options="ship"]')?.textContent).toContain('Yes');
        expect(root.querySelector('[data-field="colour"]')?.textContent).toContain('My pick: Teal');
      } else {
        // A long form says the question itself when its words differ from the section's title, and the pick.
        expect(text).toContain('Which colour for the lid?');
        expect(root.querySelector('[data-section="colour"]')?.textContent).toContain('My pick: Teal');
      }
      expect(
        root
          .querySelector('[data-fields-read], [data-item-sections-read]')
          ?.querySelector('input, textarea, select, button'),
      ).toBeNull();
      expect(root.querySelector('[data-ask-form], textarea[name], [data-answer]')).toBeNull();
      expect(sent(world)).toEqual([]);
    });

  it('reads the options of a question with what each means, my pick and why, as plain lines with nothing to press', async () => {
    const withDetails = {
      ...round,
      action: { ...ACTION, options: OPTIONS.map(each => ({ ...each, detail: `${each.label} means this.` })) },
    };
    const { root, world } = await open(false, withDetails as never);
    const read = root.querySelector('[data-ask-options-read]');
    expect(read?.textContent).toContain('Approve (my pick)');
    expect(read?.textContent).toContain('Change means this.');
    expect(read?.textContent).toContain('Why: Approve starts the work.');
    expect(read?.querySelector('button, input, a')).toBeNull();
    expect(answerButtons(root)).toHaveLength(0);
    expect(sent(world)).toEqual([]);
  });

  it('offers no Not needed in the More menu either', async () => {
    const { root } = await open(false);
    await click(root, '[data-ask-more]');
    const items = [...document.body.querySelectorAll('[role="menu"] button')].map(each => each.textContent);
    expect(items).toContain('Copy link');
    expect(items).not.toContain('Not needed');
    expect(items.some(each => each?.startsWith('Later'))).toBe(false);
  });

  for (const [name, configure] of [
    ['a full device', true],
    ['a grant that could not be read', 'missing'],
    ['a grant that is not the shape asked for', 'unreadable'],
  ] as const)
    it(`keeps every answer button for ${name}, and says no line`, async () => {
      const { root } = await open(configure);
      expect([...answerButtons(root)].map(each => each.getAttribute('data-answer'))).toEqual([
        'approve',
        'change',
        'not-now',
      ]);
      expect(root.querySelector('[data-ask-limited]')).toBeNull();
    });
});
