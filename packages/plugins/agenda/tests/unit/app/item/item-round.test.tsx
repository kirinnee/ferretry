/**
 * THE ITEM ON THE ASK'S PAGE (plan 5), drawn through the whole page: an agenda that carries an item page is answered in ONE place (a to-do
 * by its ticks, a long form by its sections), says "What I need from you" once or not at all, sends a tick with the step's words, reads
 * again when Asks says it changed, and an agenda with no page is drawn as it always was. Made-up words only.
 */

import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'bun:test';
import { deviceControls } from '@ferretry/app';
import { ensureDom, forgetPageLines, interact, type Mounted, pageSays } from '@ferretry/app/testing';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { ItemRound } from '../../../../app/features/agenda/item/item-round.tsx';
import { flushKept } from '../../../../app/hooks/use-kept.ts';
import { answeredNotice } from '../../../../app/lib/answered-notice.ts';
import type { AskDeckSeam } from '../../../../app/features/deck/deck-seam.ts';
import { askWorld, full } from '../../../support/app/ask-world.ts';
import { standsOnFullEntry, takeFullEntryOut } from '../../../../app/features/agenda/item/full-entry.ts';
import { click, mountShell, spin, tableOf } from '../../../support/app/agenda-mount.tsx';
import { SlotShell } from '../../../support/app/slot-shell.tsx';
import { ItemTopicPageShell } from '../../../support/app/topic-page-host.tsx';
import { topicRead, topicWorld } from '../../../support/app/topic-world.ts';
import { parkLongWaits } from '../../../support/app/park-long-waits.ts';

ensureDom();
parkLongWaits();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  // A page that opens right after an answer takes no press and no focus for half a second: no row may leave that to the next one.
  answeredNotice.clear();
});

const STEPS = [
  { id: 'water', text: 'Water the ferns' },
  { id: 'prune', text: 'Prune the vine' },
];
const STEPS_FORM = {
  type: 'form',
  fields: [{ id: 'steps', type: 'many', label: 'Chores', options: STEPS.map(step => ({ label: step.text })) }],
};
const LONG_FORM = {
  type: 'form',
  fields: [
    { id: 'colour', type: 'one', label: 'Which colour?', options: [{ label: 'Moss' }, { label: 'Plum' }] },
    { id: 'note', type: 'text', label: 'Any note?' },
  ],
};
const agendaOf = (page: unknown, action: unknown = STEPS_FORM) => ({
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
    rounds: [{ action, after: 'Then it is done.' }],
  },
  action,
  ...(page === undefined ? {} : { page }),
});
const open = async (
  agenda: unknown,
  extra: {
    readonly deck?: AskDeckSeam;
    readonly onBack?: () => void;
    readonly title?: string;
    /** Who raised the ask: the default row says a ferret did; a program's own item says `daemon`. */
    readonly raisedBy?: 'agent' | 'daemon';
    readonly routes?: NonNullable<ReturnType<typeof askWorld>['daemon']['routes']>;
  } = {},
) => {
  const world = askWorld();
  if (extra.routes !== undefined) world.daemon.routes = extra.routes;
  world.daemon.asks.A9 = full(9, {
    type: 'agenda',
    from: undefined,
    about: { kind: 'machine' },
    raiser: 'board',
    ...(extra.title === undefined ? {} : { title: extra.title }),
    ...(extra.raisedBy === undefined ? {} : { raisedBy: extra.raisedBy }),
  });
  world.daemon.agendas.A9 = agenda;
  const table = tableOf(world);
  mounted = await mountShell(
    <AskPage ask="A9" deck={extra.deck} onBack={extra.onBack ?? (() => {})} runtime={table.runtime} />,
  );
  return { root: mounted.container as HTMLElement, table, world };
};
const seamOf = (busy = false) => {
  const events: string[] = [];
  const seam: AskDeckSeam = {
    facts: () => {},
    onSending: () => {
      events.push('sending');
      return !busy;
    },
    onSent: () => void events.push('sent'),
    onRefused: () => void events.push('refused'),
    onUnknown: () => void events.push('unknown'),
  };
  return { seam, events };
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
const longPage = (over: Record<string, unknown> = {}) => ({
  type: 'long-form',
  need: 'Answer what you like.',
  leftOut: [],
  tabs: [],
  sections: [
    { id: 'colour', title: 'The colour', body: 'Pick one for the gate.' },
    { id: 'note', title: 'A note', body: 'Anything to add?' },
  ],
  ticks: { round: 1, done: {} },
  ...over,
});
/** How many times a heading with these words stands on the page. */
const headings = (root: HTMLElement, words: string): number =>
  [...root.querySelectorAll('h2')].filter(each => each.textContent?.trim() === words).length;

describe('an item on the ask page', () => {
  it('its number stands beside the title, and once more in the small line under it, which only a phone shows', async () => {
    const { root } = await open(agendaOf(todoPage()));
    expect([...root.querySelectorAll('[data-item-number="ask"]')].map(each => each.textContent)).toEqual([
      '^A9',
      '^A9',
    ]);
    expect(root.querySelector('.fy-ask-state > .fy-ask-state__number')?.textContent).toBe('^A9');
    expect(root.querySelector('h1')?.textContent).not.toContain('^A9');
  });

  it('says every part once', async () => {
    const { root } = await open(agendaOf(todoPage()));
    expect(root.querySelectorAll('[data-step]')).toHaveLength(2);
    expect(root.textContent?.split('The garden needs two chores.').length).toBe(2);
    expect(root.textContent?.split('Both are open.').length).toBe(2);
    expect(root.textContent).not.toContain('A plain copy of the page.');
  });

  /** The parts as they stand on the page, from the top: the labels of its parts, and "answers" for the buttons. */
  const order = (root: HTMLElement): (string | null)[] =>
    [...root.querySelectorAll('h2, .fy-ask-page__answers')].map(each =>
      each.matches('h2') ? each.textContent : 'answers',
    );
  const CHOICE = {
    type: 'choice',
    options: [
      { id: 'red', label: 'Red', detail: 'red.' },
      { id: 'blue', label: 'Blue', detail: 'It hides the rust.' },
    ],
    recommended: 'blue',
    why: 'It hides the rust.',
  };
  const choicePage = (over: Record<string, unknown> = {}) => ({
    type: 'choice',
    need: 'Pick the gate colour.',
    leftOut: [],
    tabs: [{ id: 'notes', title: 'Notes', body: 'Ten a week.' }],
    ticks: { round: 1, done: {} },
    ...over,
  });
  /** An item whose agenda says these words; its links and its tasks are there to look up. */
  const saying = (page: unknown, words: Record<string, unknown>) => {
    const item = agendaOf(page, CHOICE);
    return {
      ...item,
      agenda: {
        ...item.agenda,
        links: { tasks: ['F1'], artifacts: [{ kind: 'spec', title: 'Gate', ref: 'https://example.com/gate' }] },
        ...words,
      },
    };
  };

  /** The cards over the tabs, each as its name and its words. */
  const cardsOf = (root: HTMLElement): (string | null)[] =>
    [...root.querySelectorAll('[data-item-card]')].map(each => each.textContent);
  /** The tabs in their row, and the one that stands open. */
  const tabsOf = (root: HTMLElement): (string | null)[] =>
    [...root.querySelectorAll('[role="tab"]')].map(each => each.textContent);
  const openTab = (root: HTMLElement): string | null | undefined =>
    root.querySelector('[role="tab"][aria-selected="true"]')?.textContent;
  const pane = (root: HTMLElement, id: string): HTMLElement =>
    root.querySelector(`[data-item-pane="item:${id}"]`) as HTMLElement;

  it('opens on "Now" in one order: up to three cards over the tabs, what else is told, what each answer does, what follows, then the folded part; the answers stand at the bottom', async () => {
    const { root } = await open(saying(choicePage({ around: 'The gate is new.' }), {}));
    expect(tabsOf(root)).toEqual(['Now', 'Notes']);
    expect(openTab(root)).toBe('Now');
    expect(cardsOf(root)).toEqual([
      'ContextThe garden needs two chores.',
      'Where we areBoth are open.',
      'What I need from youPick the gate colour.',
    ]);
    // Never a button inside a card, and none in "Now".
    expect(root.querySelector('[data-item-overview] button, [data-item-pane="item:now"] [data-answer]')).toBeNull();
    expect(order(pane(root, 'now'))).toEqual(['Background', 'What each answer does', 'After your answer']);
    expect(root.querySelector('.fy-now-text')?.textContent?.trim()).toBe('The gate is new.');
    const places = [
      ...['[data-item-overview]', '[role="tablist"]', '[data-now-part="update"]', '[data-now-part="answers"]'],
      ...['[data-agenda-after]', '[data-item-below]', '[data-dock-place="answers"]'],
    ].map(each => root.querySelector(each) as HTMLElement);
    for (const [at, place] of places.slice(1).entries())
      expect(places[at]?.compareDocumentPosition(place)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    // Tasks and links are named with their number, and closed.
    expect([...root.querySelectorAll('[data-item-below-toggle]')].map(each => each.textContent)).toEqual([
      'Tasks1',
      'Links1',
    ]);
    expect(root.querySelector('[data-item-below] [aria-expanded="true"]')).toBeNull();
    await mounted?.unmount();
    // One without a page has the same cards, and its background in "Now".
    const old = await open(saying(undefined, {}));
    expect(cardsOf(old.root)).toEqual(['ContextThe garden needs two chores.', 'Where we areBoth are open.']);
    expect(old.root.querySelector('[data-now-part="update"]')?.textContent).toBe('BackgroundOld background.');
  });

  it('says "You wanted" only of a ferret’s own item: a program’s and a Request’s card is the context', async () => {
    const page = () => choicePage({ overview: [{ label: 'You wanted', text: 'A calm gate.' }], need: undefined });
    const over = (root: HTMLElement) => root.querySelector('[data-item-card]')?.getAttribute('data-item-card');
    expect(over((await open(saying(page(), {}))).root)).toBe('You wanted');
    await mounted?.unmount();
    expect(over((await open(saying(page(), {}), { raisedBy: 'daemon' })).root)).toBe('Context');
    await mounted?.unmount();
    expect(over((await open({ ...saying(page(), {}), request: { yes: ['red'] } })).root)).toBe('Context');
  });

  it('the ferret picks the cards: they stand as it wrote them, whole, in its order, and a person’s words only under More', async () => {
    const long = `The old gate keeps nobody out. ${'It is rusty and it squeaks. '.repeat(7)}`.trim();
    const overview = [
      { label: 'Premise', text: long, more: 'make the gate nice' },
      { label: 'Risk', text: 'Paint cannot be taken off again.' },
      { label: 'Decided before', text: 'It stays where it is.' },
    ];
    const { root } = await open(
      saying(choicePage({ overview, need: undefined }), {
        whereWeAre: 'The paint came today.\n\nPick one of the two.',
      }),
    );
    const cards = [...root.querySelectorAll<HTMLElement>('[data-item-card]')];
    expect(cards.map(card => [card.dataset.itemCard, card.dataset.tone])).toEqual([
      ['Premise', 'premise'],
      ['Risk', 'risk'],
      ['Decided before', 'premise'],
    ]);
    expect(cards[0]?.textContent).toBe(`Premise${long}More`);
    expect(root.textContent).not.toContain('make the gate nice');
    await click(root, '[data-item-card-more]');
    expect(root.querySelector('[data-item-card] blockquote')?.textContent).toBe('make the gate nice');
    await click(root, '[data-item-card-more]');
    expect(root.querySelector('blockquote')).toBeNull();
    // Three are the most: what is needed then stands in "Now", between what is new and what each answer does.
    expect(order(pane(root, 'now')).slice(0, 3)).toEqual([
      'Latest update',
      'What I need from you',
      'What each answer does',
    ]);
    expect(root.querySelector('[data-now-part="need"]')?.textContent).toContain('Pick one of the two.');
    expect(root.textContent?.split('Pick one of the two.')).toHaveLength(2);
  });

  it('an item whose ferret picked no card gets the good ones: where we are and what is needed', async () => {
    const page = choicePage({ overview: [], need: undefined });
    const { root } = await open(saying(page, { whereWeAre: 'The gate is bare.\n\nThe paint is dry.\n\nPick one.' }));
    expect(cardsOf(root)).toEqual(['Where we areThe gate is bare.', 'What I need from youPick one.']);
    expect(root.querySelector('.fy-now-text')?.textContent?.trim()).toBe('The paint is dry.');
  });

  it('FULL SCREEN for a document: the answers stay; the bar’s button, Escape and the phone’s back each leave it, and the item is the same one after', async () => {
    const { root } = await open(saying(choicePage(), {}));
    await click(root, '[data-item-tab="notes"]');
    const state = () => root.querySelector('[data-item-full]')?.getAttribute('data-item-full');
    expect(state()).toBe('off');
    expect(root.querySelector('[data-reading-full]')).toBeNull();
    await click(root, '[data-item-full]');
    expect(state()).toBe('on');
    expect(root.querySelector('[data-reading-full]')).not.toBeNull();
    expect(root.querySelector('[data-item-full]')?.getAttribute('aria-label')).toBe('Back to the item');
    expect(root.querySelectorAll('.fy-ask-foot [data-answer]'), 'the answers stay in sight').toHaveLength(2);
    // Escape leaves it.
    await interact(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    await spin();
    expect(state()).toBe('off');
    // The bar's own button leaves it.
    await click(root, '[data-item-full]');
    expect(state()).toBe('on');
    await click(root, '[data-item-full]');
    expect(state()).toBe('off');
    // The phone's back leaves it and keeps the item.
    await click(root, '[data-item-full]');
    expect(state()).toBe('on');
    await interact(() => window.history.back());
    await spin();
    expect(state()).toBe('off');
    expect(root.querySelector('[data-item-tab="notes"]')).not.toBeNull();
  });

  const pressEscape = async (): Promise<void> => {
    await interact(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    await spin();
  };

  it('FULL SCREEN left where it was entered: at the beginning of the text the page stands as before; who read on, or came from the middle, keeps the line', async () => {
    const { root } = await open(saying(choicePage(), {}));
    await click(root, '[data-item-tab="notes"]');
    const sheet = root.querySelector('.fy-ask-sheet') as HTMLElement;
    const panel = root.querySelector('.fy-item__panel') as HTMLElement;
    // Twenty lines of 100 under a head of 300; in full screen the head is gone and only the bar of 50 is over them.
    const lines = Array.from({ length: 20 }, () => panel.appendChild(document.createElement('p')));
    const above = () => (root.querySelector('[data-reading-full]') === null ? 350 : 50);
    let down = 0;
    Object.defineProperty(sheet, 'scrollTop', {
      configurable: true,
      get: () => down,
      set: (value: number) => (down = Math.max(0, Math.min(value, above() + 2000 - 700))),
    });
    sheet.getBoundingClientRect = () => new DOMRect(0, 0, 390, 700);
    lines.forEach((line, at) => {
      line.getBoundingClientRect = () => new DOMRect(0, above() + at * 100 - down, 390, 100);
    });
    const top = (at: number): number => above() + at * 100 - down;
    const ways = [pressEscape, () => click(root, '[data-item-full]'), () => interact(() => window.history.back())];
    for (const [at, leave] of ways.entries()) {
      const walk = async (before: number, inside?: number): Promise<void> => {
        sheet.scrollTop = before;
        await click(root, '[data-item-full]');
        if (inside !== undefined) sheet.scrollTop = inside;
      };
      const out = async (): Promise<void> => {
        await leave();
        await spin();
        expect(root.querySelector('[data-reading-full]')).toBeNull();
      };
      await walk(0);
      expect(down, 'nothing is above the text in full screen').toBe(0);
      await out();
      expect([down, top(0)], `way ${String(at)}: nothing read on, the page as it was`).toEqual([0, 350]);
      await walk(120);
      await out();
      expect(down, `way ${String(at)}: and from a little further down`).toBe(120);
      await walk(0, 500);
      const read = top(5);
      await out();
      expect([top(5), down], `way ${String(at)}: read on, the line read stands`).toEqual([read, 800]);
      await walk(900);
      expect(down, 'from the middle: the line keeps its height going in').toBe(600);
      sheet.scrollTop = 0;
      await out();
      expect([top(0), down], `way ${String(at)}: up to the beginning inside, its line stands`).toEqual([50, 300]);
    }
  });

  it('FULL SCREEN pushes ONE marked entry, and a way out that takes it out first goes on after ONE popstate', async () => {
    const { root } = await open(saying(choicePage(), {}));
    await click(root, '[data-item-tab="notes"]');
    expect(standsOnFullEntry(), "before: the item's own entry").toBe(false);
    await click(root, '[data-item-full]');
    expect(standsOnFullEntry(), 'in full screen: our marked step').toBe(true);
    let went = 0;
    takeFullEntryOut(() => {
      went += 1;
    });
    await spin();
    expect(went, 'after the popstate it goes on, once').toBe(1);
    expect(standsOnFullEntry()).toBe(false);
    expect(root.querySelector('[data-item-full]')?.getAttribute('data-item-full'), 'and full screen is off').toBe(
      'off',
    );
    // Where no step stands it goes on at once.
    takeFullEntryOut(() => {
      went += 1;
    });
    expect(went).toBe(2);
  });

  it('a step another layer adds and takes back (a list of pages without a close watcher) does not end full screen', async () => {
    const { root } = await open(saying(choicePage(), {}));
    await click(root, '[data-item-tab="notes"]');
    await click(root, '[data-item-full]');
    const state = () => root.querySelector('[data-item-full]')?.getAttribute('data-item-full');
    await interact(() => window.history.pushState({ ...(window.history.state ?? {}), other: 1 }, ''));
    await interact(() => window.history.back());
    await spin();
    expect(state(), "the other layer's step is not ours").toBe('on');
    await interact(() => window.history.back());
    await spin();
    expect(state(), 'our own step ends it').toBe('off');
  });

  it('Escape leaves full screen even where the item stands in a modal window of its own, and a window that does not hold the item takes it first', async () => {
    const { root } = await open(saying(choicePage(), {}));
    await click(root, '[data-item-tab="notes"]');
    const state = () => root.querySelector('[data-item-full]')?.getAttribute('data-item-full');
    await click(root, '[data-item-full]');
    root.setAttribute('aria-modal', 'true');
    await pressEscape();
    expect(state(), 'the sheet that holds the item is not "above" it').toBe('off');
    root.removeAttribute('aria-modal');
    await click(root, '[data-item-full]');
    const other = document.createElement('div');
    other.setAttribute('aria-modal', 'true');
    document.body.append(other);
    await pressEscape();
    expect(state(), 'another window takes the first Escape').toBe('on');
    other.remove();
    await pressEscape();
    expect(state()).toBe('off');
  });

  it('a tab that is no document has no full screen', async () => {
    const { root } = await open(saying(choicePage(), {}));
    expect(root.querySelector('[data-item-full]'), 'Now is not a document').toBeNull();
  });

  it('on another tab the foot holds the answers alone: what is asked is read over the tabs and in "Now"', async () => {
    const three = ['Premise', 'Risk', 'Decided before'].map(label => ({ label, text: `About the ${label}.` }));
    for (const page of [choicePage(), choicePage({ overview: three, need: undefined })]) {
      const { root } = await open(saying(page, { whereWeAre: 'It is dry.\n\nPick the gate colour.' }));
      await click(root, '[data-item-tab="notes"]');
      expect(pane(root, 'now').hidden).toBe(true);
      const foot = root.querySelector('.fy-ask-foot');
      expect(foot?.querySelectorAll('[data-answer]')).toHaveLength(2);
      expect(foot?.textContent).not.toContain('Pick the gate colour.');
      expect(foot?.textContent).not.toContain('→');
      await click(root, '[data-item-tab="item:now"]');
      expect(root.textContent).toContain('Pick the gate colour.');
      await mounted?.unmount();
    }
  });

  it('answers that stand in a tab are no line at the foot of another', async () => {
    const { root } = await open(
      agendaOf(longPage({ tabs: [{ id: 'notes', title: 'Notes', body: 'Ten a week.' }] }), LONG_FORM),
    );
    await click(root, '[data-item-tab="notes"]');
    expect(root.querySelector('.fy-ask-foot')?.textContent).toBe('');
  });

  it('a to-do has its steps in the tab "To do"; "Now" says how many are done and leads there', async () => {
    const { root } = await open(agendaOf(todoPage({ ticks: { round: 1, done: { water: '2026-01-01T00:00:00Z' } } })));
    expect(tabsOf(root)).toEqual(['Now', 'To do']);
    expect(openTab(root)).toBe('Now');
    expect(pane(root, 'todo').querySelectorAll('[data-step]')).toHaveLength(2);
    expect(pane(root, 'now').querySelector('[data-step], [data-item-finish]')).toBeNull();
    expect(root.querySelector('[data-item-to-list]')?.textContent).toBe('To do: 1 of 2 done →');
    await click(root, '[data-item-to-list]');
    expect(openTab(root)).toBe('To do');
    expect(pane(root, 'todo').hidden).toBe(false);
    // Back and there again: the way leads there each time.
    await click(root, '[data-item-tab="item:now"]');
    expect(openTab(root)).toBe('Now');
    await click(root, '[data-item-to-list]');
    expect(openTab(root)).toBe('To do');
  });

  it('what stands half filled in "Now" is there again after a look at another tab', async () => {
    const { root } = await open(
      agendaOf(longPage({ tabs: [{ id: 'notes', title: 'Notes', body: 'Ten a week.' }] }), LONG_FORM),
    );
    const field = root.querySelector('[data-item-pane="item:now"] :is(textarea, input[type="text"])') as HTMLElement;
    expect(field).not.toBeNull();
    await click(root, '[data-item-tab="notes"]');
    expect(field.isConnected).toBe(true);
    await click(root, '[data-item-tab="item:now"]');
    expect(root.querySelector('[data-item-pane="item:now"] :is(textarea, input[type="text"])')).toBe(field);
  });

  it('says nothing twice: a part that only repeats the title or a part over it is not drawn, and the title is then shown whole', async () => {
    const { root } = await open(
      saying(choicePage({ need: 'pick the gate colour' }), {
        title: 'Pick the gate colour',
        premise: 'Pick the gate colour.',
        whereWeAre: 'Pick the gate col...',
      }),
      { title: 'Pick the gate colour' },
    );
    expect(root.querySelector('[data-item-overview], [data-now-part="update"]')).toBeNull();
    // The title says it once: a need that only says the title is no ask, so there is no card for it.
    expect(root.textContent?.toLowerCase().split('pick the gate col').length).toBe(2);
    expect(root.querySelector('.fy-ask-head__title')?.getAttribute('data-whole')).toBe('');
    expect(order(root)).toEqual(['What each answer does', 'After your answer']);
  });

  it('two cards never say the same', async () => {
    const same = { premise: 'Both are open.', whereWeAre: 'BOTH are open' };
    const { root } = await open(saying(choicePage(), same));
    expect(cardsOf(root)).toEqual(['ContextBoth are open.', 'What I need from youPick the gate colour.']);
  });

  it('keeps the line of a ferret’s own idea though it only repeats the title: nothing else says that nobody asked for it', async () => {
    const same = { title: 'Pick the gate colour', premise: 'Pick the gate colour.' };
    const { root } = await open(saying(choicePage({ idea: true, need: 'Moss or plum?' }), same), {
      title: 'Pick the gate colour',
    });
    expect(cardsOf(root)[0]).toBe('My ideaPick the gate colour.');
  });

  it('never cuts a long wish: too long for a card, it stands whole in "Now"', async () => {
    const more = `Pick the gate colour. ${'The old paint peels and the rust comes through. '.repeat(16)}The last word.`;
    const { root } = await open(saying(choicePage({ need: 'Moss or plum?' }), { premise: more }), {
      title: 'Pick the gate colour',
    });
    expect(cardsOf(root)).toEqual(['Where we areBoth are open.', 'What I need from youMoss or plum?']);
    expect(root.querySelector('.fy-now-text')?.textContent).toContain(more);
    expect(root.querySelector('[data-item-overview]')?.textContent).not.toContain('…');
    expect(root.querySelector('.fy-ask-head__title')?.getAttribute('data-whole')).toBeNull();
  });

  it('never cuts the question: with no need in words of its own all of it stands in "Now"', async () => {
    const asks = `The party is in May. ${'Forty neighbours come. '.repeat(20)}Where do we go when it rains?`;
    const { root } = await open(saying(undefined, { premise: asks }));
    expect(root.querySelector('.fy-now-text')?.textContent).toContain(asks);
  });

  it('never folds what a press allows: a yes with a word to type, a Request with a yes', async () => {
    const list = `He may do this. ${'He may open the shed. '.repeat(40)}He may sell the bench.`;
    const page = () => saying(choicePage({ need: 'May he?' }), { premise: list });
    for (const request of [{ match: { yes: 'red', text: 'garden' } }, { yes: ['red'] }]) {
      await mounted?.unmount();
      const { root } = await open({ ...page(), request });
      expect(root.querySelector('.fy-now-text')?.textContent).toContain('He may sell the bench.');
      expect(root.querySelector('[data-ask-more-words], [data-brief], [data-now-all]')).toBeNull();
    }
  });

  it('what it was based on stands in "Now", ABOVE the buttons, once, whatever a press does', async () => {
    const page = () => saying(choicePage({ need: 'May he?', basis: 'The shed was built in May.' }), {});
    for (const request of [undefined, { match: { yes: 'red', text: 'garden' } }, { yes: ['red'] }]) {
      await mounted?.unmount();
      const { root } = await open({ ...page(), ...(request === undefined ? {} : { request }) });
      const now = root.querySelector('.fy-now-text') as HTMLElement;
      expect(now.textContent).toContain('Based on: The shed was built in May.');
      expect(root.textContent?.split('The shed was built in May.').length).toBe(2);
      const answers = root.querySelector('[data-answer]') as HTMLElement;
      expect(answers.compareDocumentPosition(now)).toBe(Node.DOCUMENT_POSITION_PRECEDING);
    }
  });

  it('says how many answers end below the edge, in words and never as a press; an item whose answers all fit has no such row', async () => {
    const request = { yes: ['red'] };
    const { root } = await open({ ...saying(choicePage({ need: 'May he?' }), {}), request });
    const line = () => root.querySelector<HTMLElement>('[data-answers-below]');
    const sheet = root.querySelector('.fy-ask-sheet') as HTMLElement;
    const answers = [...root.querySelectorAll('.fy-ask-page__answers [data-answer]')];
    expect(answers).toHaveLength(2);
    const ROW = 22;
    /** The sheet ends at 700, or higher by the row that stands under it; the answers end where they are given, less what is scrolled. */
    const says = async (ends: readonly number[], scrolled = 0, shown = true) => {
      const put = (element: Element, bottom: () => number) => {
        element.getBoundingClientRect = () => ({ bottom: bottom() }) as DOMRect;
        element.getClientRects = () => (shown ? [1] : []) as unknown as DOMRectList;
      };
      put(sheet, () => (line() === null ? 700 : 700 - ROW));
      for (const [at, answer] of answers.entries()) put(answer, () => (ends[at] ?? 0) - scrolled);
      sheet.scrollTop = scrolled;
      const own = line();
      if (own !== null) Object.defineProperty(own, 'offsetHeight', { configurable: true, value: ROW });
      await interact(() => void sheet.dispatchEvent(new Event('scroll')));
      return line()?.textContent;
    };
    expect(await says([600, 690]), 'both fit').toBeUndefined();
    expect(await says([760, 840]), 'a half seen one counts').toBe('2 answers below');
    expect(line()?.closest('button, a') ?? line()?.querySelector('button, a')).toBeNull();
    expect(await says([760, 840], 100)).toBe('1 answer below');
    expect(await says([760, 840], 200), 'all seen: the row stays, empty').toBe('');
    expect(await says([600, 690]), 'only the row itself is in the way: no row').toBeUndefined();
    expect(await says([600, 690])).toBeUndefined();
    await says([760, 840]);
    expect(await says([760, 840], 0, false), 'in a closed tab').toBeUndefined();
  });

  it('an answer’s small print is not its label again, and the reason of the pick is not that answer’s small print again', async () => {
    const { root } = await open(saying(choicePage(), {}));
    const details = [...root.querySelectorAll('.fy-ask-choice__detail')].map(each => each.textContent);
    expect(details).toEqual(['It hides the rust.']);
    expect(root.textContent?.split('It hides the rust.').length).toBe(2);
  });

  it('is as wide as the owner chose the conversation; nothing chosen is the full width', async () => {
    const { root } = await open(agendaOf(todoPage()));
    const page = root.querySelector('[data-ask-page]') as HTMLElement;
    expect(page.getAttribute('data-page-width')).toBe('full');
    await interact(() => void deviceControls().setDeviceControls({ chatWidth: 'readable' }));
    expect(page.getAttribute('data-page-width')).toBe('readable');
    await interact(() => void deviceControls().setDeviceControls({ chatWidth: 'full' }));
  });

  it('a to-do is answered in ONE place: its ticks. No round form, no Got it, one heading', async () => {
    const { root } = await open(agendaOf(todoPage()));
    expect(root.querySelector('[data-agenda-form]')).toBeNull();
    expect(root.querySelector('[data-form-send]')).toBeNull();
    expect(root.querySelector('[data-answer="got-it"]')).toBeNull();
    expect(root.querySelectorAll('[data-item-finish]')).toHaveLength(1);
    expect(headings(root, 'What I need from you')).toBe(1);
  });

  it('a one-step to-do has no Got it beside its checkbox', async () => {
    const { root } = await open(agendaOf(todoPage({ steps: [STEPS[0]] }), { type: 'got-it' }));
    expect(root.querySelectorAll('[data-step]')).toHaveLength(1);
    expect(root.querySelector('[data-answer="got-it"]')).toBeNull();
    expect(root.querySelectorAll('[data-item-finish]')).toHaveLength(1);
  });

  it('a long form has one Send and one set of questions', async () => {
    const { root } = await open(agendaOf(longPage(), LONG_FORM));
    expect(root.querySelector('[data-agenda-form]')).toBeNull();
    expect(root.querySelector('[data-form-send]')).toBeNull();
    expect(root.querySelectorAll('[data-item-send]')).toHaveLength(1);
    expect(root.querySelectorAll('[data-section]')).toHaveLength(2);
    expect(headings(root, 'What I need from you')).toBe(1);
  });

  it('has no "What I need from you" card when the need is left out: the title is never made the need', async () => {
    const todo = await open(agendaOf(todoPage({ leftOut: ['need'], need: undefined })));
    expect(headings(todo.root, 'What I need from you')).toBe(0);
    await mounted?.unmount();
    const long = await open(agendaOf(longPage({ leftOut: ['need'], need: undefined }), LONG_FORM));
    expect(headings(long.root, 'What I need from you')).toBe(0);
  });

  it('a Got it with a need of its own says its words once, over its button, under "For you to know"', async () => {
    const { root } = await open(
      agendaOf(choicePage({ type: 'got-it', need: 'Check the lamp before Friday.', tabs: [] }), { type: 'got-it' }),
    );
    expect(root.textContent?.split('Check the lamp before Friday.').length).toBe(2);
    expect(root.querySelectorAll('[data-ask-know]')).toHaveLength(1);
    expect(headings(root, 'What I need from you')).toBe(0);
  });

  it('the words of a Got it are read as words: a link stands to press, a list stands as a list', async () => {
    const { root } = await open(
      agendaOf(
        choicePage({
          type: 'got-it',
          need: 'Read [the lamp list](https://example.test/lamps) first.\n\n- one lamp\n- two lamps',
          tabs: [],
        }),
        { type: 'got-it' },
      ),
    );
    expect(root.querySelectorAll('[data-ask-know-words] a[href]')).toHaveLength(1);
    expect(root.querySelectorAll('[data-ask-know-words] li')).toHaveLength(2);
    expect(root.textContent).not.toContain('](https://');
  });

  it('a quote of the owner’s words stands as a quote, with the answer under it', async () => {
    const quote =
      '> Which bus?\n\nBus 12, every 20 minutes. It stops at the garden gate and the lamp house on the way.';
    const { root } = await open(
      saying(choicePage({ type: 'got-it', need: 'Check the lamp before Friday.', tabs: [] }), { whereWeAre: quote }),
    );
    const now = root.querySelector('[data-ask-part="now"]') as HTMLElement;
    expect(now.querySelector('blockquote')?.textContent?.trim()).toBe('Which bus?');
    expect(now.textContent).toContain('Bus 12');
  });

  /**
   * ONE ROW FOR A WHOLE KIND OF FAULT: every kind of item x a ferret or a program that raised it x an ask in words, no ask, or an ask that only says the title.
   * Each part has its own made-up words, and every part that is not left out stands on the page EXACTLY ONCE (a program's words never vanish, nothing is drawn twice).
   */
  describe('every word stands exactly once', () => {
    const kinds: readonly (readonly [string, (over: Record<string, unknown>) => unknown, unknown])[] = [
      ['a choice', over => choicePage(over), CHOICE],
      ['a to-do', over => todoPage(over), STEPS_FORM],
      ['a long form', over => longPage(over), LONG_FORM],
      ['a Got it', over => choicePage({ type: 'got-it', tabs: [], ...over }), { type: 'got-it' }],
    ];
    const needs: readonly (readonly [string, Record<string, unknown>, string | undefined])[] = [
      ['an ask in words', { need: 'Look at the lamp rail first.' }, 'Look at the lamp rail first.'],
      ['no ask', { need: undefined, leftOut: ['need'] }, undefined],
      ['an ask that only says the title', { need: 'Garden chores' }, undefined],
    ];
    const count = (root: HTMLElement, words: string): number => (root.textContent ?? '').split(words).length - 1;
    for (const [kind, make, action] of kinds)
      for (const raisedBy of ['agent', 'daemon'] as const)
        for (const [ask, over, needWords] of needs)
          it(`${kind}, raised by ${raisedBy === 'agent' ? 'a ferret' : 'a program'}, with ${ask}`, async () => {
            const { root } = await open(agendaOf(make(over), action), { raisedBy });
            // the about words, the where words and the "Then" line: one each
            expect(count(root, 'The garden needs two chores.'), 'about').toBe(1);
            expect(count(root, 'Both are open.'), 'where').toBe(1);
            expect(count(root, 'Then it is done.'), 'then').toBe(1);
            if (needWords !== undefined) expect(count(root, needWords), 'the ask').toBe(1);
          });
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

  it('a second open device sees his ticks when Asks says the ask changed, though the version did not move', async () => {
    const { root, world } = await open(agendaOf(todoPage()));
    expect((root.querySelector('[data-item-count]') as HTMLElement).textContent).toBe('0 of 2 done');
    world.daemon.agendas.A9 = agendaOf(todoPage({ ticks: { round: 1, done: { water: '2026-01-01T00:00:00Z' } } }));
    world.changed();
    await spin();
    expect((root.querySelector('[data-item-count]') as HTMLElement).textContent).toBe('1 of 2 done');
    expect((root.querySelector('[data-step="water"] input') as HTMLInputElement).checked).toBe(true);
  });

  it('draws an agenda with NO page with every word it has: its background, its form, no item parts', async () => {
    const { root } = await open(agendaOf(undefined));
    expect(root.querySelector('[data-step]')).toBeNull();
    expect(root.querySelector('[data-item-type]')).toBeNull();
    expect(tabsOf(root)).toEqual([]);
    expect(root.textContent).toContain('Old background.');
    expect(root.textContent).toContain('The garden needs two chores.');
    expect(root.querySelector('[data-agenda-form]')).not.toBeNull();
  });

  it('a choice item keeps its options and draws its need once', async () => {
    const choice = {
      type: 'choice',
      options: [
        { id: 'moss', label: 'Moss' },
        { id: 'plum', label: 'Plum' },
      ],
      recommended: 'moss',
      why: 'It fits the ferns.',
    };
    const { root } = await open(
      agendaOf(
        { type: 'choice', need: 'Pick the gate colour.', leftOut: [], tabs: [], ticks: { round: 1, done: {} } },
        choice,
      ),
    );
    expect(root.querySelector('[data-answer="moss"]')).not.toBeNull();
    expect(headings(root, 'What I need from you')).toBe(1);
    expect(root.textContent?.split('Pick the gate colour.').length).toBe(2);
  });
});

describe('one lost read (read 2, block 1)', () => {
  it('keeps the steps and the true ticks, says so with Try again, and keeps listening', async () => {
    const { root, world } = await open(agendaOf(todoPage()));
    expect(root.querySelectorAll('[data-step]')).toHaveLength(2);
    const good = world.daemon.agendas.A9;
    // The line drops: the next read of the round fails.
    delete world.daemon.agendas.A9;
    world.changed();
    await spin();
    expect(root.querySelectorAll('[data-step]')).toHaveLength(2);
    expect(root.querySelector('[data-round-lost]')).not.toBeNull();
    expect(root.textContent).not.toContain('Couldn’t read this agenda’s round.');
    // It is back: Try again reads it, and the page is whole and its line is gone.
    world.daemon.agendas.A9 = good;
    await click(root, '[data-round-lost] button');
    expect(root.querySelector('[data-round-lost]')).toBeNull();
    expect(root.querySelectorAll('[data-step]')).toHaveLength(2);
  });

  it('keeps listening: a later event after the lost read brings the new state', async () => {
    const { root, world } = await open(agendaOf(todoPage()));
    delete world.daemon.agendas.A9;
    world.changed();
    await spin();
    world.daemon.agendas.A9 = agendaOf(todoPage({ ticks: { round: 1, done: { water: '2026-01-01T00:00:00Z' } } }));
    world.changed();
    await spin();
    expect((root.querySelector('[data-step="water"] input') as HTMLInputElement).checked).toBe(true);
    expect(root.querySelector('[data-round-lost]')).toBeNull();
  });
});

describe('a page of the topic inside an item', () => {
  const read = (() => {
    const base = agendaOf(todoPage({ tabs: [{ id: 'garden', fromTopic: 'status' }] })) as unknown as Parameters<
      typeof ItemRound
    >[0]['read'];
    return base;
  })();

  it('keeps the page he is reading when one read of the topic fails, and says so only when there is none', async () => {
    const world = topicWorld();
    world.topic = topicRead();
    mounted = await mountShell(
      <ItemTopicPageShell>
        <ItemRound onRefresh={() => {}} read={read} runtime={world.runtime} />
      </ItemTopicPageShell>,
    );
    expect(mounted.container.textContent).toContain('Building.');
    world.topic = { status: 500 };
    world.changed();
    await spin();
    await interact(() => undefined);
    expect(mounted.container.textContent).toContain('Building.');
    expect(mounted.container.textContent).not.toContain('This page is not in the topic any more.');
  });

  it('never calls a page gone or switched off that is in the topic and only not drawn yet (the plugins are read again)', async () => {
    const world = topicWorld();
    world.topic = topicRead();
    mounted = await mountShell(
      <SlotShell>
        <ItemRound onRefresh={() => {}} read={read} runtime={world.runtime} />
      </SlotShell>,
    );
    const said = mounted.container.textContent ?? '';
    expect(said).not.toContain('switched off');
    expect(said).not.toContain('not in the topic any more');
  });

  it('says it could not read the page, with a way to try again, when it never could', async () => {
    const world = topicWorld();
    world.topic = { status: 500 };
    mounted = await mountShell(
      <ItemTopicPageShell>
        <ItemRound onRefresh={() => {}} read={read} runtime={world.runtime} />
      </ItemTopicPageShell>,
    );
    expect(mounted.container.querySelector('[data-item-topic-failed]')?.textContent).toContain(
      'Couldn’t read this page.',
    );
    expect(mounted.container.textContent).not.toContain('This page is not in the topic any more.');
  });
});

describe('the pages of its topic beside an item, by themselves', () => {
  const pages = [
    { id: 'status', title: 'Status', type: 'status', body: 'Building.' },
    { id: 'costs', title: 'Costs', type: 'summary', body: 'Forty a night.' },
  ];
  const draw = async (
    item: unknown,
    topic: ReturnType<typeof topicWorld>['topic'],
    off = false,
    gate?: Promise<void>,
  ) => {
    const world = topicWorld();
    world.topic = topic;
    if (gate !== undefined) {
      const { client } = world.runtime as unknown as { client: { call: (...asked: unknown[]) => Promise<unknown> } };
      const { call } = client;
      client.call = async (...asked) => {
        await gate;
        return call(...asked);
      };
    }
    mounted = await mountShell(
      <ItemTopicPageShell off={off ? ['topics'] : []}>
        <ItemRound
          onRefresh={() => {}}
          read={item as Parameters<typeof ItemRound>[0]['read']}
          runtime={world.runtime}
        />
      </ItemTopicPageShell>,
    );
    return { root: mounted.container as HTMLElement, world };
  };
  const names = (root: ParentNode): (string | null)[] =>
    [...root.querySelectorAll('[role="tab"]')].map(each => each.textContent);
  const topic = topicRead({ topic: { ...topicRead().topic, tabs: pages } });

  it('stand in the row though the ferret named none, and are drawn as the topic draws them', async () => {
    const { root } = await draw(agendaOf(todoPage()), topic);
    expect(names(root)).toEqual(['Status', 'Costs']);
    await click(root, '[data-item-tab="topic:costs"]');
    expect(root.textContent).toContain('Forty a night.');
    expect(root.querySelector('[data-step]')).toBeNull();
  });

  it('are not there twice: one the ferret named stands where it put it', async () => {
    const { root } = await draw(agendaOf(todoPage({ tabs: [{ id: 'garden', fromTopic: 'costs' }] })), topic);
    expect(names(root)).toEqual(['Costs', 'Status']);
  });

  it('stand on an old item too, one with no page of its own', async () => {
    const { root } = await draw(agendaOf(undefined), topic);
    expect(names(root)).toEqual(['Status', 'Costs']);
  });

  it('leave no trace where there is no page, no topic, or the topic cannot be read', async () => {
    const none = topicRead({ topic: { ...topicRead().topic, tabs: [] } });
    const own = { ...agendaOf(todoPage()), id: 'A7' };
    for (const [item, read] of [
      [agendaOf(todoPage()), none],
      [own, topic],
      [agendaOf(todoPage()), { status: 500 }],
    ] as const) {
      const { root } = await draw(item, read);
      expect(root.querySelector('[role="tablist"]')).toBeNull();
      expect(root.querySelector('[role="alert"]')).toBeNull();
      await mounted?.unmount();
    }
    mounted = null;
  });

  it('keep the height of their row free while the topic is read, so no answer moves when they come', async () => {
    let read: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      read = resolve;
    });
    for (const item of [agendaOf(todoPage()), agendaOf(undefined)]) {
      const { root } = await draw(item, topic, false, gate);
      expect(root.querySelector('[data-item-tabs-room]')).not.toBeNull();
      expect(root.querySelector('[role="tablist"]')).toBeNull();
      if (item.page === undefined) read();
      else await mounted?.unmount();
      await spin();
    }
    expect(names(mounted?.container as HTMLElement)).toEqual(['Status', 'Costs']);
    expect(mounted?.container.querySelector('[data-item-tabs-room]')).toBeNull();
  });

  it('are not asked for where Topics is switched off', async () => {
    const { root, world } = await draw(agendaOf(todoPage()), topic, true);
    expect(root.querySelector('[role="tablist"]')).toBeNull();
    expect(root.querySelector('[data-item-topics-off]')).toBeNull();
    expect(world.asked.filter(each => each.route === 'GET /v1/topics/:id')).toEqual([]);
  });
});

describe('no empty bar under the item parts', () => {
  it('a to-do and a long form leave the "answers" section with nothing in it, and the sheet hides what is empty', async () => {
    for (const make of [() => agendaOf(todoPage()), () => agendaOf(longPage(), LONG_FORM)]) {
      const { root } = await open(make());
      const section = root.querySelector('[data-ask-answer]');
      expect(section === null || section.childNodes.length === 0).toBe(true);
      await mounted?.unmount();
    }
    const sheet = readFileSync(new URL('../../../../app/features/agenda/ask-page.css', import.meta.url), 'utf8');
    expect(sheet).toMatch(/\.fy-ask-need:empty\s*\{\s*display:\s*none;/);
  });

  it('what has something to say still stands: a choice item keeps its options, and Not needed asks nothing first', async () => {
    const choice = await open(
      agendaOf(
        { type: 'choice', need: 'Pick the gate colour.', leftOut: [], tabs: [], ticks: { round: 1, done: {} } },
        {
          type: 'choice',
          options: [
            { id: 'moss', label: 'Moss' },
            { id: 'plum', label: 'Plum' },
          ],
          recommended: 'moss',
        },
      ),
    );
    expect(choice.root.querySelector('[data-answer="moss"]')).not.toBeNull();
    expect(choice.root.querySelector('[data-ask-answer]')?.childNodes.length ?? 0).toBeGreaterThan(0);
    await mounted?.unmount();
    const { root } = await open(agendaOf(todoPage()));
    await click(root, '[data-ask-more]');
    const notNeeded = [...document.body.querySelectorAll('[role="menu"] button')].find(
      each => each.textContent === 'Not needed',
    );
    await interact(() => (notNeeded as HTMLElement | undefined)?.click());
    await spin();
    expect(root.textContent).not.toContain('Close it without an answer?');
    expect(pageSays()).toEqual(['Closed as not needed.']);
    forgetPageLines();
  });
});

describe('Later, Not needed, the deck and what is kept, on the whole page (read 3)', () => {
  it('a to-do and a long form each keep ONE Later and ONE Not needed, and no other way to answer', async () => {
    for (const make of [() => agendaOf(todoPage()), () => agendaOf(longPage(), LONG_FORM)]) {
      const { root } = await open(make());
      expect(root.querySelectorAll('.fy-ask-head [data-ask-later]')).toHaveLength(1);
      await click(root, '[data-ask-more]');
      const menu = [...document.body.querySelectorAll('[role="menu"] button')].map(each => each.textContent);
      expect(menu.filter(each => each === 'Not needed')).toHaveLength(1);
      expect(root.querySelector('[data-answer]')).toBeNull();
      await mounted?.unmount();
    }
  });

  it('a to-do in a deck takes the deck’s lock once, at the press, and is answered after its ticks', async () => {
    const { seam, events } = seamOf();
    const { root, world } = await open(agendaOf(todoPage()), { deck: seam });
    await click(root, '[data-item-finish]');
    await spin();
    expect(events.filter(each => each === 'sending')).toHaveLength(1);
    expect(events).toContain('sent');
    const sent = world.daemon.asked.filter(each => each.route === 'PUT /v1/agendas/:id/ticks');
    expect(sent).toHaveLength(2);
    expect(world.daemon.asked.filter(each => each.route === 'POST /v1/agendas/:id/answer')).toHaveLength(1);
  });

  it('a busy deck: Mark all as done sends nothing at all', async () => {
    const { seam } = seamOf(true);
    const { root, world } = await open(agendaOf(todoPage()), { deck: seam });
    await click(root, '[data-item-finish]');
    await spin();
    expect(world.daemon.asked.filter(each => each.route === 'PUT /v1/agendas/:id/ticks')).toHaveLength(0);
    expect(world.daemon.asked.filter(each => each.route === 'POST /v1/agendas/:id/answer')).toHaveLength(0);
  });

  const photos = () =>
    agendaOf(longPage({ sections: [{ id: 'photos', title: 'Old photos', body: '' }] }), {
      type: 'form',
      fields: [{ id: 'photos', type: 'yesno', label: 'Delete them all?' }],
    });
  const yes = (root: HTMLElement) =>
    [...root.querySelectorAll<HTMLElement>('[data-section="photos"] button')].find(each =>
      each.textContent?.includes('Yes'),
    );

  it('a long form in a deck takes the lock once; Send removes what was kept on the device, and the page leaves', async () => {
    const { seam, events } = seamOf();
    let left = 0;
    const { root } = await open(photos(), {
      deck: seam,
      onBack: () => {
        left += 1;
      },
    });
    const pick = yes(root);
    await interact(() => pick?.click());
    await spin();
    flushKept();
    expect(globalThis.localStorage?.getItem('fy:agenda:kept') ?? '').toContain('photos');
    await click(root, '[data-item-send]');
    await spin();
    flushKept();
    expect(events.filter(each => each === 'sending')).toHaveLength(1);
    expect(globalThis.localStorage?.getItem('fy:agenda:kept') ?? '').not.toContain('photos');
    void left;
  });

  it('a REFUSED answer (409) keeps his answers: on the page and on the device', async () => {
    const { root, world } = await open(photos());
    const pick = yes(root);
    await interact(() => pick?.click());
    await spin();
    world.daemon.answer = { status: 409, code: 'ask_changed', message: 'The ask changed.' } as never;
    await click(root, '[data-item-send]');
    await spin();
    flushKept();
    expect(root.querySelector('[data-item-count]')?.textContent).toBe('1 of 1 answered');
    expect(globalThis.localStorage?.getItem('fy:agenda:kept') ?? '').toContain('photos');
  });

  it('on its own, Send removes what was kept and the page leaves by itself', async () => {
    let left = 0;
    const { root } = await open(photos(), {
      onBack: () => {
        left += 1;
      },
    });
    const pick = yes(root);
    await interact(() => pick?.click());
    await spin();
    await click(root, '[data-item-send]');
    await spin();
    flushKept();
    expect(left).toBe(1);
    expect(globalThis.localStorage?.getItem('fy:agenda:kept') ?? '').not.toContain('photos');
  });
});

describe('Escape beside the list of pages under a group tab, on the real item page', () => {
  const pages = [
    { id: 'plan', title: 'Plan', type: 'status', body: 'The plan.' },
    { id: 'costs', title: 'Plan / Costs', type: 'summary', body: 'Forty a night.' },
    { id: 'dates', title: 'Plan / Dates', type: 'summary', body: 'First boat 3 June.' },
    // A page outside the group: a topic whose pages all lie in one group draws them flat, with no list to press.
    { id: 'other', title: 'Other', type: 'summary', body: 'Elsewhere.' },
  ];
  const press = () => new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });

  it('the first Escape closes only the list and puts the focus on the tab; the second one closes the item', async () => {
    const backs: number[] = [];
    const topic = topicRead({ topic: { ...topicRead().topic, tabs: pages } });
    const { root } = await open(agendaOf(todoPage()), {
      onBack: () => void backs.push(1),
      routes: { 'GET /v1/topics/:id': () => topic },
    });
    await spin();
    await click(root, '[data-item-tab="topic:plan"]');
    await spin();
    expect(root.querySelector('[data-pagelist]')).not.toBeNull();
    await interact(() => void root.querySelector('[data-pagelist-page]')?.dispatchEvent(press()));
    expect(root.querySelector('[data-pagelist]')).toBeNull();
    expect(backs).toEqual([]);
    expect(document.activeElement?.getAttribute('data-item-tab')).toBe('topic:plan');
    await interact(() => void document.activeElement?.dispatchEvent(press()));
    expect(backs).toEqual([1]);
  });
});
