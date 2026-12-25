/**
 * TOPICS SWITCHED OFF ON A MACHINE: the Agenda offers no Topics place, chip, filter or word, asks the machine for no topic, and an old link
 * or a topic's page inside an item says ONE true sentence. The Inbox keeps its answers. On, or on a machine that never heard of the plugin,
 * everything is as it was. The shell here is a stand-in that only says which plugins are listed.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ensureDom, installManualClock, interact, type Mounted, ShellContext } from '@ferretry/app/testing';
import type { ScreenProps } from '@ferretry/kernel/manifest';
import type { ReactNode } from 'react';
import { AskPage } from '../../../app/features/agenda/ask-page.tsx';
import { ItemRound } from '../../../app/features/agenda/item/item-round.tsx';
import { PlacesPage } from '../../../app/features/places/places-page.tsx';
import { TOPICS_OFF_LINE, TOPICS_OFF_PAGE_LINE } from '../../../app/hooks/use-topics-off.ts';
import type { Place } from '../../../app/lib/places.ts';
import { createAgendaTopicScreen } from '../../../app/views/agenda-topic-screen.tsx';
import {
  AGENDA_SCREENS,
  click,
  goTo,
  here,
  mountShell,
  spin,
  tableOf,
  typeInto,
} from '../../support/app/agenda-mount.tsx';
import { full, row } from '../../support/app/ask-world.ts';
import { calledOn, placesWorld } from '../../support/app/places-world.ts';
import { topicRead, topicWorld } from '../../support/app/topic-world.ts';

ensureDom();

let mounted: Mounted | null = null;
beforeEach(() => goTo('/d/x/agenda'));
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

type Says = 'on' | 'off' | 'never heard of it';

/** A shell whose machine has the plugin on, off, or not in its list at all (an older Ferretry); `others` are switched off beside it. */
const shell = (says: Says, others: readonly string[] = []) => {
  const surfaces = ['topics', 'board', 'loops'].map(id => ({ id }));
  return {
    runtime: {
      surfaces,
      listedSurfaces: () => surfaces.filter(({ id }) => !others.includes(id) && !(says === 'off' && id === 'topics')),
      standing: () =>
        says === 'on' ? { state: 'allowed' } : { state: 'blocked', reason: says === 'off' ? 'off' : 'missing' },
      appHook: (): unknown => undefined,
      subscribe: () => () => undefined,
      version: () => 0,
      titleOf: (plugin: string) => plugin,
      blockedLine: () => undefined,
      connection: () => ({ kind: 'connected' }),
      reach: () => ({}),
      place: () => null,
    },
    views: { screens: new Map() },
    routes: { href: () => undefined },
    plan: { named: () => undefined, panels: () => [] },
  } as never;
};

const draw = async (says: Says, view: ReactNode, others: readonly string[] = []): Promise<HTMLElement> => {
  mounted = await mountShell(
    <ShellContext.Provider value={shell(says, others)}>{view}</ShellContext.Provider>,
    AGENDA_SCREENS,
  );
  await spin();
  return mounted.container as HTMLElement;
};

const TOPIC = row(40, { type: 'topic', title: 'Release', from: 'lead' });

const places = async (says: Says, place: Place, page?: unknown, others: readonly string[] = []) => {
  const world = placesWorld({
    open: [row(1, { type: 'agenda', waiting: 'owner', title: 'Ship it' })],
    topics: [TOPIC],
    closed: [row(11, { state: 'answered', title: 'Spec approved', at: '2026-12-09T10:30:00.000Z' })],
    archived: [row(41, { type: 'topic', state: 'archived', title: 'Old topic' })],
  });
  world.daemon.routes = {
    'GET /v1/topics/:id': () => ({
      id: 'A40',
      agendas: [{ id: 'A1', state: 'open', waiting: 'owner', action: 'got-it' }],
    }),
    'GET /v1/audit': () => ({ records: [] }),
  };
  world.daemon.agendas.A1 = {
    id: 'A1',
    etag: 'e1',
    agenda: { title: 'Ship it', premise: 'p', whereWeAre: 'w', links: { tasks: [] }, rounds: [] },
    action: { type: 'got-it' },
    ...(page === undefined ? {} : { page }),
  };
  const root = await draw(
    says,
    <PlacesPage
      onOpen={() => undefined}
      onOpenCard={() => undefined}
      onPlace={() => undefined}
      place={place}
      runtime={tableOf(world).runtime}
    />,
    others,
  );
  return { root, world };
};

const tabs = (root: ParentNode) =>
  [...root.querySelectorAll('[data-places-nav] [data-place]')].map(each => each.getAttribute('data-place'));
const topicReads = (world: ReturnType<typeof placesWorld>) =>
  calledOn(world, 'GET /v1/topics/:id').length + world.daemon.asked.filter(each => each.query?.type === 'topic').length;

describe('the places while topics are off', () => {
  it('has no Topics tab, no chip and no topic word, reads no topic, and an old link to the place is the Inbox', async () => {
    const { root, world } = await places('off', 'topics');
    expect(tabs(root)).toEqual(['requests', 'inbox', 'log']);
    expect(root.querySelector('[data-place-body="inbox"]')).not.toBeNull();
    expect(root.querySelector('[data-topic-chip]')).toBeNull();
    expect(root.textContent?.toLowerCase()).not.toContain('topic');
    expect(topicReads(world)).toBe(0);
  });

  it('keeps the answer on an Inbox row', async () => {
    const { root } = await places('off', 'inbox');
    expect(root.querySelector('[data-ask="A1"] [data-row-answer]')?.textContent).toBe('Got it');
  });

  it('opens an item with a page of a topic instead of answering it on its row, where nothing says that a page is hidden', async () => {
    const page = { type: 'got-it', tabs: [{ id: 'garden', fromTopic: 'status' }] };
    const off = (await places('off', 'inbox', page)).root.querySelector('[data-ask="A1"]');
    expect(off?.querySelector('[data-row-answer]')?.getAttribute('data-row-answer')).toBe('open');
    expect(off?.querySelector('[data-row-answer]')?.textContent).toBe('Open');
    await mounted?.unmount();
    const on = (await places('on', 'inbox', page)).root.querySelector('[data-ask="A1"]');
    expect(on?.querySelector('[data-row-answer]')?.textContent).toBe('Got it');
  });

  it('does not tell of topics in the Log or in the search box, and the Log still reads to its end', async () => {
    const { root } = await places('off', 'log');
    expect([...root.querySelectorAll('.fy-ask-row__title')].map(each => each.textContent)).toEqual(['Spec approved']);
    expect(root.querySelector('[data-asks-reading]')).toBeNull();
    const box = root.querySelector('[data-place-search] input') as HTMLInputElement;
    expect(box.placeholder).toBe('Search agendas and tasks');
    await typeInto(box, 'ship');
    expect(root.querySelector('[data-search-filter="kind:ask"]')?.textContent).toBe('Agendas');
    expect(root.querySelector('[data-search-filters]')?.textContent?.toLowerCase()).not.toContain('topic');
  });

  for (const says of ['on', 'never heard of it'] as const)
    it(`has them all on a machine where the plugin is ${says}`, async () => {
      const { root, world } = await places(says, 'topics');
      expect(tabs(root)).toEqual(['requests', 'inbox', 'topics', 'log']);
      expect(root.querySelector('[data-place-body="topics"]')?.textContent).toContain('Release');
      expect(root.querySelector<HTMLInputElement>('[data-place-search] input')?.placeholder).toBe(
        'Search agendas, topics and tasks',
      );
      expect(topicReads(world)).toBeGreaterThan(0);
    });
});

describe('the search box while Tasks are off', () => {
  const searched = async (says: Says, others: readonly string[]) => {
    const { root, world } = await places(says, 'inbox', undefined, others);
    world.daemon.routes = {
      ...world.daemon.routes,
      'GET /v1/search': () => ({ hits: [], total: 0, indexed: { cards: 0, asks: 0 } }),
    };
    const box = root.querySelector('[data-place-search] input') as HTMLInputElement;
    // The box waits until the typing pauses: that pause is a turn of the hand clock, never a real wait.
    const clock = installManualClock();
    try {
      await typeInto(box, 'ship');
      await interact(() => clock.advance(1_000));
    } finally {
      clock.restore();
    }
    await spin();
    const asked = world.daemon.asked.filter(each => each.route === 'GET /v1/search').at(-1)?.query;
    return {
      root,
      box,
      asked,
      kinds: [...root.querySelectorAll('[data-search-filter^="kind:"]')].map(each => each.textContent),
    };
  };

  it('names no task, has no filter for them and asks for none', async () => {
    const { root, box, asked, kinds } = await searched('on', ['board']);
    expect(box.placeholder).toBe('Search agendas and topics');
    expect(kinds).toEqual([]);
    expect(root.querySelector('[data-search-filters]')?.textContent?.toLowerCase()).not.toContain('task');
    expect(asked?.kind).toBe('ask');
  });

  it('speaks of agendas alone with Topics off too', async () => {
    const { box, asked } = await searched('off', ['board']);
    expect(box.placeholder).toBe('Search agendas');
    expect(asked?.kind).toBe('ask');
  });

  it('is as it was with both on: every kind, and no kind asked for', async () => {
    const { box, asked, kinds } = await searched('on', []);
    expect(box.placeholder).toBe('Search agendas, topics and tasks');
    expect(kinds).toEqual(['All', 'Agendas and topics', 'Tasks']);
    expect(asked).toBeDefined();
    expect(asked?.kind).toBeUndefined();
  });
});

describe('an old link to a topic', () => {
  const screen = async (says: Says) => {
    goTo('/d/x/topic/A1');
    const world = topicWorld();
    const Screen = createAgendaTopicScreen(world.runtime);
    return { world, root: await draw(says, <Screen {...({ params: { topic: 'A1' } } as unknown as ScreenProps)} />) };
  };

  it('says one sentence, with the way back, and asks the machine nothing', async () => {
    const { root, world } = await screen('off');
    expect(root.querySelector('[data-topics-off] [role="status"]')?.textContent).toBe(TOPICS_OFF_LINE);
    expect(world.asked).toEqual([]);
    await click(root, { text: 'Back' });
    expect(here()).toContain('/agenda');
  });

  it('is the topic when they are on', async () => {
    const { root } = await screen('on');
    expect(root.querySelector('[data-topics-off]')).toBeNull();
    expect(root.querySelector('[data-topic="A1"]')?.textContent).toContain('Ship the topic page');
  });

  it('says the same where a topic opens as an ask, and shows nothing of the topic', async () => {
    const world = placesWorld({});
    world.daemon.asks.A40 = full(40, { type: 'topic', title: 'Release', why: 'The words of the topic' });
    const root = await draw('off', <AskPage ask="A40" onBack={() => undefined} runtime={tableOf(world).runtime} />);
    expect(root.querySelector('[data-topics-off]')?.textContent).toBe(TOPICS_OFF_LINE);
    expect(root.textContent).not.toContain('The words of the topic');
  });
});

describe('a topic page while Tasks or Loops are off', () => {
  const page = async (others: readonly string[], tab: string) => {
    goTo(`/d/x/topic/A1?tab=${tab}`);
    const Screen = createAgendaTopicScreen(topicWorld().runtime);
    return draw('on', <Screen {...({ params: { topic: 'A1' } } as unknown as ScreenProps)} />, others);
  };
  const shown = (root: ParentNode) =>
    [...root.querySelectorAll('[role="tab"][data-tab]')]
      .map(each => each.getAttribute('data-tab'))
      .filter(each => each !== 'pages');
  const open = (root: ParentNode) => root.querySelector('[role="tab"][aria-selected="true"]')?.getAttribute('data-tab');

  for (const [plugin, tab, word] of [
    ['board', 'tasks', 'Tasks'],
    ['loops', 'watches', 'Watches'],
  ] as const)
    it(`has no ${word} tab with ${plugin} off, and an old link to it opens Now`, async () => {
      const root = await page([plugin], tab);
      expect(shown(root)).toEqual(['now', 'tasks', 'decisions', 'watches', 'log'].filter(each => each !== tab));
      expect(open(root)).toBe('now');
      expect(root.querySelector('[role="tabpanel"]')?.id).toBe('fy-topic-panel-now');
      expect(root.querySelector('[data-empty]')).toBeNull();
      expect(root.querySelector('[role="tablist"]')?.textContent).not.toContain(word);
    });

  it('has neither with both off, and each link still opens its own tab with both on', async () => {
    const none = await page(['board', 'loops'], 'log');
    expect(shown(none)).toEqual(['now', 'decisions', 'log']);
    expect(open(none)).toBe('log');
    await mounted?.unmount();
    for (const tab of ['tasks', 'watches']) {
      const root = await page([], tab);
      expect(shown(root)).toEqual(['now', 'tasks', 'decisions', 'watches', 'log']);
      expect(open(root)).toBe(tab);
      await mounted?.unmount();
    }
    mounted = null;
  });
});

describe('a page of a topic inside an item', () => {
  const read = {
    id: 'A9',
    etag: 'etag-1',
    state: 'open',
    waiting: 'owner',
    topic: 'A7',
    agenda: {
      title: 'Garden chores',
      topic: 'A7',
      premise: 'The garden needs a chore.',
      context: '',
      whereWeAre: 'It is open.',
      links: { tasks: [], artifacts: [] },
      rounds: [{ action: { type: 'got-it' }, after: 'Then it is done.' }],
    },
    action: { type: 'got-it' },
    page: { type: 'got-it', need: 'Look at the garden.', leftOut: [], tabs: [{ id: 'garden', fromTopic: 'status' }] },
  } as unknown as Parameters<typeof ItemRound>[0]['read'];

  const item = async (says: Says) => {
    const world = topicWorld();
    world.topic = topicRead();
    const root = await draw(
      says,
      <ItemRound
        disabled={false}
        onAnswer={() => undefined}
        onRefresh={() => undefined}
        pressed={null}
        read={read}
        runtime={world.runtime}
        wordsStay={false}
      />,
    );
    await click(root, '[data-item-tab="garden"]');
    return { root, world };
  };

  it('says topics are switched off, never that the topic is gone, and does not ask for it', async () => {
    const { root, world } = await item('off');
    expect(root.querySelector('[data-item-topics-off]')?.textContent).toBe(TOPICS_OFF_PAGE_LINE);
    expect(TOPICS_OFF_PAGE_LINE).toBe(
      'A page of this item belongs to Topics, and Topics are off on this computer. Turn them on to see it again.',
    );
    expect(root.querySelectorAll('[data-item-topics-off]')).toHaveLength(1);
    expect(root.textContent).not.toContain('any more');
    expect(world.asked.filter(each => each.route === 'GET /v1/topics/:id')).toEqual([]);
  });

  it('is the topic’s page when they are on', async () => {
    const { root } = await item('on');
    expect(root.querySelector('[data-item-topics-off]')).toBeNull();
    expect(root.textContent).toContain('Building.');
  });

  const NOTES = { id: 'notes', title: 'Notes', body: 'Bring gloves.' };
  const GARDEN = { id: 'garden', fromTopic: 'status' };

  /** The whole page of the item, or its card in Sort quickly, with nothing pressed yet. */
  const whole = async (says: Says, tabs: readonly unknown[], where: 'page' | 'deck') => {
    const world = placesWorld({});
    world.daemon.asks.A9 = full(9, { type: 'agenda', title: 'Garden chores' });
    world.daemon.agendas.A9 = { ...read, page: { type: 'got-it', need: 'Look at the garden.', leftOut: [], tabs } };
    const deck = {
      facts: () => undefined,
      onSending: () => true,
      onSent: () => undefined,
      onRefused: () => undefined,
      onUnknown: () => undefined,
    };
    return await draw(
      says,
      <AskPage
        ask="A9"
        onBack={() => undefined}
        runtime={tableOf(world).runtime}
        {...(where === 'deck' ? { deck } : {})}
      />,
    );
  };
  const lines = (root: HTMLElement) => [...root.querySelectorAll('[data-item-topics-off]')];

  for (const where of ['page', 'deck'] as const) {
    it(`says it once above the answer before any tab is opened, and on every tab (${where})`, async () => {
      const root = await whole('off', [NOTES, GARDEN], where);
      const answer = [...root.querySelectorAll('button')].find(each => each.textContent === 'Got it');
      if (answer === undefined) throw new Error('the item offers no answer');
      const line = lines(root)[0];
      expect(line?.textContent).toBe(TOPICS_OFF_PAGE_LINE);
      expect((line as Element).compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
      for (const tab of ['notes', 'garden', ':now']) {
        await click(root, `[data-item-tab="${tab}"]`);
        expect(root.querySelector(`[data-item-tab="${tab}"]`)?.getAttribute('aria-selected')).toBe('true');
        expect(lines(root)).toHaveLength(1);
      }
    });

    it(`says nothing with topics on, on a machine that never heard of them, or for an item without such a tab (${where})`, async () => {
      for (const [says, tabs] of [
        ['on', [NOTES, GARDEN]],
        ['never heard of it', [NOTES, GARDEN]],
        ['off', [NOTES]],
      ] as const) {
        const root = await whole(says, tabs, where);
        expect(root.querySelector('[data-item-tab="notes"]')).not.toBeNull();
        expect(lines(root)).toEqual([]);
        await mounted?.unmount();
        mounted = null;
      }
    });
  }
});
