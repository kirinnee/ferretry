/** AN ITEM THAT WAS JOINED WITH ANOTHER says so on its own page: where it went, with a press there and an Undo, or which one it goes together with. */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, RouterProvider } from '@ferretry/app/testing';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { askWorld, full } from '../../../support/app/ask-world.ts';
import { click, spin, tableOf } from '../../../support/app/agenda-mount.tsx';
import { parkLongWaits } from '../../../support/app/park-long-waits.ts';

ensureDom();
parkLongWaits();
let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  globalThis.localStorage.clear();
});

const open = async (over: Record<string, unknown>, state = 'archived') => {
  const world = askWorld();
  world.daemon.asks.A7 = full(7, { type: 'agenda', state } as never);
  world.daemon.agendas.A7 = {
    id: 'A7',
    etag: 'A7.v3',
    state,
    waiting: 'owner',
    agenda: {
      title: 'Which bed first?',
      premise: 'Two beds are dry.',
      context: '',
      whereWeAre: 'Nothing is watered.',
      links: { tasks: [], artifacts: [] },
      rounds: [{ action: { type: 'got-it' }, after: 'Then.' }],
    },
    action: { type: 'got-it' },
    page: {
      v: 1,
      type: 'got-it',
      overview: [],
      leftOut: [],
      tabs: [{ id: 'from-a5', title: '^A5 · Old', body: 'Old words.' }],
      ticks: { round: 1, done: {} },
    },
    ...(state === 'open' ? {} : { closedAs: 'dismissed' }),
    ...over,
  };
  const table = tableOf(world);
  const went: string[] = [];
  mounted = await mount(
    <RouterProvider>
      <AskPage ask="A7" onBack={() => {}} onItem={row => void went.push(row.id)} runtime={table.runtime} />
    </RouterProvider>,
  );
  await spin();
  const root = mounted.container;
  return { world, root, went, calls: world.daemon.asked, line: () => root.querySelector('[data-ask-joined]') };
};

describe('an item that was joined with another', () => {
  it('says where it went, that words go there too, and opens the other', async () => {
    const page = await open({ joinedInto: 'A3' });
    expect(page.line()?.textContent).toContain('Joined into ^A3. What you write here goes there.');
    await click(page.root, '[data-ask-joined-open="A3"]');
    expect(page.went).toEqual(['A3']);
  });

  it('says it on a page that was open before the join, with no reload', async () => {
    const page = await open({}, 'open');
    expect(page.line()).toBeNull();
    const { daemon } = page.world;
    daemon.asks.A7 = full(7, { type: 'agenda', state: 'archived' } as never);
    daemon.agendas.A7 = {
      ...(daemon.agendas.A7 as Record<string, unknown>),
      etag: 'A7.v4',
      state: 'archived',
      closedAs: 'dismissed',
      joinedInto: 'A3',
    } as never;
    await interact(() => page.world.changed());
    await spin(30);
    expect(page.line()?.textContent).toContain('Joined into ^A3. What you write here goes there.');
  });

  it('takes the join back with one press', async () => {
    const page = await open({ joinedInto: 'A3' });
    await click(page.root, '[data-ask-joined-undo]');
    await spin();
    const sent = page.calls.filter(call => call.route === 'POST /v1/agendas/:id/unmerge');
    expect(sent).toHaveLength(1);
    expect(sent[0]?.params).toEqual({ id: 'A7' });
  });

  it('names the item it goes together with, and one that closed into it and has no tab; no Undo stands there', async () => {
    const page = await open({ beside: ['A9'], joinedHere: ['A5', 'A6'] }, 'open');
    expect(page.line()?.textContent).toContain('Goes together with ^A9, ^A6');
    expect(page.root.querySelector('[data-ask-joined-undo]')).toBeNull();
  });

  it('draws nothing on an item that was never joined', async () => {
    expect((await open({}, 'open')).line()).toBeNull();
  });
});

describe('what another ferret brought, over the answers', () => {
  const LONG = 'Which chairs do we put round the long table under the old apple trees at the garden party?';
  const tab = (id: string, title: string, body = 'Its words.') => ({ id, title, body });
  const TABS = [
    tab('prices', 'Prices'),
    tab('from-a5', '^A5 · Which light for the pond?'),
    // The computer cuts a tab's name at 80 letters, and then says the whole title in the first line of its text.
    tab(
      'from-a12',
      `^A12 · ${LONG.slice(0, 72)}…`,
      `From ^A12 «${LONG}», joined here on Dec 30, 2026, 8:00 AM by nova: the same. It stays whole under ^A12.`,
    ),
  ];
  const CHOICE = {
    type: 'choice',
    options: [
      { id: 'o1', label: 'Lanterns' },
      { id: 'o2', label: 'Bulbs' },
    ],
    recommended: 'o1',
    why: 'They need no cable.',
  };
  const FORM = { type: 'form', fields: [{ id: 'many', label: 'How many?', type: 'text' }] };
  const item = (type: string, action: Record<string, unknown>, tabs: readonly object[] = TABS) => ({
    agenda: {
      title: 'Which bed first?',
      premise: 'Two beds are dry.',
      context: '',
      whereWeAre: 'Nothing is watered.',
      links: { tasks: [], artifacts: [] },
      rounds: [{ action, after: 'Then.' }],
    },
    action,
    page: { v: 1, type, overview: [], leftOut: [], tabs, ticks: { round: 1, done: {} } },
  });
  const lines = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>('[data-also-here]')];
  const words = (root: HTMLElement) => lines(root).map(line => line.textContent);
  // The number of the others is drawn on a low screen alone (also-here.css).
  const SAID = ['Also here: Which light for the pond? and 1 more', `Also here: ${LONG}`];

  for (const [name, over, answer] of [
    ['a choice', item('choice', CHOICE), '[data-answer]'],
    ['a Got it', item('got-it', { type: 'got-it' }), '[data-answer]'],
    ['a form', item('form', FORM), 'textarea, input'],
  ] as const)
    it(`${name}: one line each, its title whole, before the answers; a tab of its own ferret has none`, async () => {
      const { root } = await open(over, 'open');
      expect(words(root)).toEqual(SAID);
      const first = root.querySelector(answer);
      expect(first).not.toBeNull();
      for (const line of lines(root))
        expect(line.compareDocumentPosition(first as Node) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

  it('a press opens that tab, and the next one the other', async () => {
    const { root } = await open(item('choice', CHOICE), 'open');
    const stands = () => root.querySelector('[role="tab"][aria-selected="true"]')?.textContent;
    expect(stands()).toBe('Now');
    await click(root, '[data-also-here="from-a5"]');
    expect(stands()).toContain('Which light for the pond?');
    expect(root.querySelector('[role="tabpanel"]')?.textContent).toContain('Its words.');
    await click(root, '[data-also-here="from-a12"]');
    expect(stands()).toContain('^A12');
    expect(words(root)).toEqual(SAID);
  });

  it('says nothing on an item that is answered, and nothing where nobody brought anything', async () => {
    const answered = item('got-it', { type: 'got-it' });
    expect(words((await open(answered)).root)).toEqual([]);
    await mounted?.unmount();
    mounted = null;
    expect(words((await open(item('choice', CHOICE, TABS.slice(0, 1)), 'open')).root)).toEqual([]);
    await mounted?.unmount();
    mounted = null;
    // One alone counts nothing.
    const one = await open(item('choice', CHOICE, TABS.slice(0, 2)), 'open');
    expect(words(one.root)).toEqual(['Also here: Which light for the pond?']);
  });
});
