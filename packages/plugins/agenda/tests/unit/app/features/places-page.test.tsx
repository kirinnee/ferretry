/**
 * THE FOUR PLACES (docs/agenda.md "The four places"): the tab strip and its counts, Requests opening the shared modal, the Inbox's
 * filters and in-place answers, Topics with counts and a dot, the Log's merge, and the search box.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { requestOpens } from '@ferretry/app';
import { ensureDom, installManualClock, interact, type ManualClock, type Mounted } from '@ferretry/app/testing';
import type { AskRow } from '../../../../contract/index.ts';
import { PlacesPage } from '../../../../app/features/places/places-page.tsx';
import { NOT_SURE } from '../../../../app/lib/answer-words.ts';
import type { Place } from '../../../../app/lib/places.ts';
import { click, mountShell, spin, tableOf, typeInto } from '../../../support/app/agenda-mount.tsx';
import { calledOn, placesWorld, type PlacesLists } from '../../../support/app/places-world.ts';
import { page, row } from '../../../support/app/ask-world.ts';

ensureDom();

const DAEMON = 'fy_daemon_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
let mounted: Mounted | null = null;
// The search waits a debounce after the last keystroke: the page's timers are a clock the test moves, so no real wait is spent.
let clock: ManualClock;
const DEBOUNCE_PASSES_MS = 260;
/** Another suite may have taken the browser storage away (a boot-view suite swaps it): this one keeps a memory one so its seen marks are real. */
beforeEach(() => {
  clock = installManualClock();
  if (typeof globalThis.localStorage === 'undefined') {
    const values = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => void values.set(key, value),
        clear: () => values.clear(),
      },
    });
  }
  localStorage.clear();
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  clock.restore();
});

interface Opened {
  readonly asks: string[];
  readonly cards: string[];
  readonly places: Place[];
}

const draw = async (
  lists: PlacesLists,
  place: Place,
  setup: (world: ReturnType<typeof placesWorld>) => void = () => undefined,
  existing?: ReturnType<typeof placesWorld>,
) => {
  const world = existing ?? placesWorld(lists);
  setup(world);
  const table = tableOf(world, DAEMON);
  const opened: Opened = { asks: [], cards: [], places: [] };
  mounted = await mountShell(
    <PlacesPage
      onOpen={(each, ferret) => void opened.asks.push(`${ferret}/${each.id}`)}
      onOpenCard={id => void opened.cards.push(id)}
      onPlace={next => void opened.places.push(next)}
      place={place}
      runtime={table.runtime}
    />,
  );
  return { root: mounted.container, world, table, opened };
};

const titles = (root: ParentNode, body: string): string[] =>
  [...root.querySelectorAll(`[data-place-body="${body}"] .fy-ask-row__title`)].map(each => each.textContent ?? '');

const OPEN: readonly AskRow[] = [
  row(1, { title: 'Approve the spec', type: 'permission' }),
  row(2, { title: 'Enter the code', type: 'input', urgency: 3 }),
  row(3, { title: 'Build is running', waiting: 'ferret', urgency: 0 }),
  row(4, { title: 'Release went out', type: 'notice', urgency: 0 }),
  row(5, { title: 'Look at it later', waiting: 'snoozed', snoozedUntil: '2026-12-20T10:00:00.000Z' }),
  row(6, { title: 'Pick a colour', type: 'choice' }),
];

describe('the tab strip', () => {
  it('shows the four places, the one named pressed, and the counts of the one open read', async () => {
    const { root, world, opened } = await draw({ open: OPEN }, 'inbox');
    expect([...root.querySelectorAll('[data-places-nav] button')].map(b => b.getAttribute('data-place'))).toEqual([
      'requests',
      'inbox',
      'topics',
      'log',
    ]);
    expect(root.querySelector('[data-places-nav] [data-place="inbox"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(root.querySelector('[data-places-nav] [data-place="requests"]')?.getAttribute('aria-pressed')).toBe('false');
    expect(root.querySelector('[data-places-nav] [data-place="requests"] [data-place-count]')?.textContent).toBe('1');
    expect(root.querySelector('[data-places-nav] [data-place="inbox"] [data-place-count]')?.textContent).toBe('2');
    expect(root.querySelector('[data-places-nav] [data-place="topics"] [data-place-count]')).toBeNull();
    // Requests and Inbox wear different icons, so the two groups are told apart by eye.
    const icon = (place: string) => root.querySelector(`[data-place="${place}"] svg`)?.getAttribute('class');
    expect(icon('requests')).not.toBe(icon('inbox'));
    // One read feeds the page and both counts (the topics read is the only other list).
    expect(
      calledOn(world, 'GET /v1/agenda/asks').filter(
        call => call.query?.type !== 'topic' && call.query?.state === 'open',
      ),
    ).toHaveLength(1);
    await click(root, '[data-places-nav] [data-place="log"]');
    expect(opened.places).toEqual(['log']);
  });
});

describe('the counts on the tabs when the open read was cut', () => {
  const many = (count: number) =>
    Array.from({ length: count }, (_, n) => row(300 + n, { title: `Row ${n}`, type: 'permission' }));

  it('say “n+” while more of the open read waits behind it, never an exact-looking number', async () => {
    const world = placesWorld();
    world.daemon.pagesFor = query =>
      ({
        v: 1,
        entity: 'ask',
        rows: [row(300 + Number(query.cursor?.slice(1) ?? 0), { type: 'permission' })],
        next: `c${Number(query.cursor?.slice(1) ?? 0) + 1}`,
        version: 1,
        indexedAt: 'x',
      }) as never;
    const { root } = await draw({}, 'inbox', () => undefined, world);
    expect(root.querySelector('[data-place="inbox"] [data-place-count]')?.textContent).toMatch(/^\d+\+$/u);
    expect(root.querySelector('[data-inbox-filter="needs"]')?.textContent).toMatch(/Needs an answer \d+\+$/u);
  });

  it('and Requests ends in “Show more” then, which reads one more page', async () => {
    const world = placesWorld();
    const cursors: (string | undefined)[] = [];
    world.daemon.pagesFor = query => {
      const n = Number(query.cursor?.slice(1) ?? 0);
      if (query.type !== 'topic') cursors.push(query.cursor);
      return page([row(300 + n, { urgency: 3 })], n < 4 ? `c${n + 1}` : null) as never;
    };
    const { root } = await draw({}, 'requests', () => undefined, world);
    expect(cursors.at(-1)).toBe('c3');
    expect(titles(root, 'requests')).toHaveLength(4);
    await click(root, '[data-asks-more]');
    expect(cursors.at(-1)).toBe('c4');
    expect(titles(root, 'requests')).toHaveLength(5);
    expect(root.querySelector('[data-asks-more]')).toBeNull();
  });

  it('say “99+” past 99, and an exact number only for a read that reached its end', async () => {
    const { root } = await draw({ open: many(120) }, 'inbox');
    expect(root.querySelector('[data-place="inbox"] [data-place-count]')?.textContent).toBe('99+');
    await mounted?.unmount();
    const exact = await draw({ open: many(3) }, 'inbox');
    expect(exact.root.querySelector('[data-place="inbox"] [data-place-count]')?.textContent).toBe('3');
  });
});

describe('Requests', () => {
  it('lists the open Requests with their clock, and a secure entry opens the one shared modal', async () => {
    const { root, opened } = await draw(
      { open: [...OPEN, row(7, { title: 'Server is down', urgency: 3 })] },
      'requests',
    );
    expect(titles(root, 'requests')).toEqual(['Enter the code', 'Server is down']);
    expect(root.querySelector('[data-request-clock]')?.textContent).toMatch(/^Waiting |^Just raised/u);
    await click(root, '[data-ask="A2"] button');
    expect(requestOpens.take(DAEMON)).toBe('A2');
    expect(opened.asks).toEqual([]);
    // A Request the modal does not take opens its own page.
    await click(root, '[data-ask="A7"] button');
    expect(opened.asks).toEqual(['ferret-1/A7']);
  });

  it('says plainly when nothing is stopped, only after a live read reached the end', async () => {
    const { root } = await draw({ open: [row(1)] }, 'requests');
    expect(root.querySelector('[data-asks-empty]')?.textContent).toBe(
      'No Requests. Nothing is stopped, waiting on you.',
    );
  });
});

describe('the Inbox', () => {
  it('shows the open rows that are not Requests under Needs an answer, and each filter holds its own', async () => {
    const { root } = await draw({ open: OPEN }, 'inbox');
    expect(titles(root, 'inbox')).toEqual(['Approve the spec', 'Pick a colour']);
    await click(root, '[data-inbox-filter="updates"]');
    expect(titles(root, 'inbox')).toEqual(['Build is running', 'Release went out']);
    await click(root, '[data-inbox-filter="later"]');
    expect(titles(root, 'inbox')).toEqual(['Look at it later']);
    expect(root.querySelector('[data-inbox-filter="needs"]')?.textContent).toBe('Needs an answer 2');
  });

  it('reads Done from the closed list, newest first, with no answer on a row', async () => {
    const closed = [
      row(11, { state: 'answered', title: 'Older', at: '2026-12-09T09:00:00.000Z' }),
      row(12, { state: 'dismissed', title: 'Newer', at: '2026-12-09T10:00:00.000Z' }),
    ];
    const { root } = await draw({ open: OPEN, closed }, 'inbox');
    await click(root, '[data-inbox-filter="done"]');
    expect(titles(root, 'inbox')).toEqual(['Newer', 'Older']);
    expect(root.querySelector('[data-row-answer]')).toBeNull();
  });

  it('says “All done” on a clear screen, a different sentence for each empty filter', async () => {
    const { root } = await draw({ open: [] }, 'inbox');
    expect(root.querySelector('[data-asks-empty]')?.textContent).toBe('All done. Nothing needs an answer.');
    expect(root.querySelector('[data-empty-ferret]')?.getAttribute('data-empty-ferret')).toBe('cheer');
    await click(root, '[data-inbox-filter="updates"]');
    expect(root.querySelector('[data-asks-empty]')?.textContent).toBe('All done. No updates.');
    expect(root.querySelector('[data-empty-ferret]')?.getAttribute('data-empty-ferret')).toBe('sit');
    await mounted?.unmount();
    // An open Request waits on the owner beside this empty Inbox: no ferret cheers.
    const waiting = await draw({ open: [row(2, { type: 'input' })] }, 'inbox');
    expect(waiting.root.querySelector('[data-asks-empty]')).not.toBeNull();
    expect(waiting.root.querySelector('[data-empty-ferret]')).toBeNull();
  });

  describe('never says “All done” over a ferret that just asked something', () => {
    const PROMPT = 'GET /v1/ferrets/:ferretId/prompt';
    const line = (root: ParentNode) => root.querySelector('[data-asks-empty]')?.textContent;
    const cheers = (root: ParentNode) => root.querySelector('[data-empty-ferret]') !== null;
    /** An empty Inbox beside one ferret that went idle `ago` ms before now; `turnState` is what its prompt read answers. */
    const beside = async (
      turnState: () => unknown,
      ago = 5_000,
      open: readonly AskRow[] = [],
      setup: (table: ReturnType<typeof tableOf>) => void = () => undefined,
    ) => {
      const world = placesWorld({ open });
      world.daemon.routes = { [PROMPT]: turnState };
      const table = tableOf(world, DAEMON);
      table.ferrets = [{ id: 'ferret-1', state: 'idle', stateAt: new Date(Date.now() - ago).toISOString() }];
      setup(table);
      const nothing = () => undefined;
      mounted = await mountShell(
        <PlacesPage onOpen={nothing} onOpenCard={nothing} onPlace={nothing} place="inbox" runtime={table.runtime} />,
      );
      await spin();
      return { root: mounted.container, world, table };
    };
    const needsInput = () => ({ turnState: 'needs-input' });
    const ASKED = 'A ferret just asked something. If it still needs you in a minute, it shows here.';
    const lists = (table: ReturnType<typeof tableOf>) =>
      table.routes.filter(route => route === 'GET /v1/ferrets').length;
    /** A ferret changed on the machine, and `ms` pass. */
    const changed = async (world: ReturnType<typeof placesWorld>, ms: number) => {
      await interact(() => {
        world.changed();
        clock.advance(ms);
      });
      await spin();
    };

    it('says so instead, with no cheering ferret, and "All done" again once the question is answered', async () => {
      let answered = false;
      const { root } = await beside(() => ({ turnState: answered ? 'your-turn' : 'needs-input' }));
      expect(line(root)).toBe('A ferret just asked something. If it still needs you in a minute, it shows here.');
      expect(cheers(root)).toBe(false);
      answered = true;
      await interact(async () => void document.dispatchEvent(new Event('visibilitychange')));
      await spin();
      expect(line(root)).toBe('All done. Nothing needs an answer.');
      expect(cheers(root)).toBe(true);
    });

    it('hears a ferret that stops on a question while the page is open', async () => {
      const { root, world, table } = await beside(needsInput, 3_600_000);
      expect(line(root)).toBe('All done. Nothing needs an answer.');
      table.ferrets = [{ id: 'ferret-1', state: 'idle', stateAt: new Date(Date.now()).toISOString() }];
      const before = lists(table);
      // A burst of changes is one more read of the list, and not before five seconds have passed since the last one.
      await interact(() => {
        for (let change = 0; change < 20; change += 1) world.changed();
        clock.advance(4_900);
      });
      await spin();
      expect(lists(table)).toBe(before);
      await interact(() => clock.advance(200));
      await spin();
      expect(lists(table)).toBe(before + 1);
      expect(line(root)).toBe(ASKED);
      // Another filter lets go of it all: a change on the machine reads no list any more.
      await click(root, '[data-inbox-filter="updates"]');
      await changed(world, 5_100);
      expect(lists(table)).toBe(before + 1);
    });

    it('reads nothing while the page is hidden, and what was missed when it is shown or the event feed is back', async () => {
      let live: (live: boolean) => void = () => undefined;
      const feed = {
        isLive: () => true,
        subscribeLive: (listener: (live: boolean) => void) => {
          live = listener;
          return () => undefined;
        },
      };
      const own = Object.getOwnPropertyDescriptor(document, 'visibilityState');
      const visible = (value: 'hidden' | 'visible') =>
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value });
      try {
        const { world, table } = await beside(needsInput, 3_600_000, [], each =>
          Object.assign(each.runtime.client, { feed }),
        );
        const before = lists(table);
        visible('hidden');
        await changed(world, 5_100);
        expect(lists(table)).toBe(before);
        visible('visible');
        await interact(() => void document.dispatchEvent(new Event('visibilitychange')));
        await spin();
        expect(lists(table)).toBe(before + 1);
        await interact(() => {
          live(false);
          clock.advance(5_100);
        });
        await spin();
        expect(lists(table)).toBe(before + 1);
        await interact(() => live(true));
        await spin();
        expect(lists(table)).toBe(before + 2);
      } finally {
        if (own === undefined) Reflect.deleteProperty(document, 'visibilityState');
        else Object.defineProperty(document, 'visibilityState', own);
      }
    });

    it('counts a helper like any ferret: no lead can answer its question, so it is yours from the start', async () => {
      const { root, world, table } = await beside(needsInput, 3_600_000);
      table.ferrets = [
        { id: 'ferret-1', state: 'working', stateAt: new Date(Date.now() - 3_600_000).toISOString() },
        { id: 'ferret-2', state: 'idle', stateAt: new Date(Date.now()).toISOString(), parent: 'ferret-1' },
      ];
      await changed(world, 5_100);
      expect(line(root)).toBe(ASKED);
    });

    it('claims nothing while it is not known: a prompt read or the ferret list that failed', async () => {
      const failed = await beside(() => Object.assign(new Error('down'), { status: 500, code: 'down' }));
      expect(line(failed.root)).toBe('Checking what needs you…');
      expect(cheers(failed.root)).toBe(false);
      await mounted?.unmount();
      const unlisted = await beside(needsInput, 5_000, [], table => {
        table.refuseFerrets = 500;
      });
      expect(line(unlisted.root)).toBe('Checking what needs you…');
      // The list is asked for again by itself: nothing changes on a quiet machine, and "Checking" would stay for good.
      unlisted.table.refuseFerrets = undefined;
      await interact(() => clock.advance(5_100));
      await spin();
      expect(line(unlisted.root)).toBe(ASKED);
    });

    it('asks nothing when a row stands or another filter is shown, and the other empty lines stay as they are', async () => {
      const open = [row(1, { title: 'Pick a colour', type: 'choice' })];
      const { root, world, table } = await beside(needsInput, 5_000, open);
      expect(titles(root, 'inbox')).toEqual(['Pick a colour']);
      // One read of the list, for the ferrets' names; none for this.
      expect(lists(table)).toBe(1);
      for (const [filter, words] of [
        ['updates', 'All done. No updates.'],
        ['later', 'Nothing is put away for later.'],
        ['done', 'Nothing is done yet.'],
      ]) {
        await click(root, `[data-inbox-filter="${filter}"]`);
        await changed(world, 5_100);
        expect(line(root)).toBe(words);
      }
      expect(lists(table)).toBe(1);
      expect(calledOn(world, PROMPT)).toHaveLength(0);
    });
  });

  it('offers Review, never Approve, on an approval with a card of its own: the tap opens the page and sends nothing', async () => {
    const { root, world, opened } = await draw(
      {
        open: [
          row(1, {
            title: 'Approve 3 commands in app',
            type: 'permission',
            raiser: 'mcp',
            raisedBy: 'daemon',
            from: 'ferret-1',
          }),
        ],
      },
      'inbox',
    );
    expect(root.querySelector('[data-ask="A1"] [data-row-answer]')?.textContent).toBe('Review');
    await click(root, '[data-ask="A1"] [data-row-answer]');
    expect(opened.asks).toEqual(['ferret-1/A1']);
    expect(world.daemon.asked.filter(each => each.route.startsWith('POST'))).toEqual([]);
    expect(root.querySelector('[data-ask="A1"]')).not.toBeNull();
  });

  it('answers in place with ONE tap: the agenda’s one answer path is called once, however often the button is pressed', async () => {
    const { root, world } = await draw({ open: OPEN }, 'inbox');
    const button = root.querySelector<HTMLElement>('[data-ask="A1"] [data-row-answer]');
    expect(button?.textContent).toBe('Approve');
    await interact(() => {
      button?.click();
      button?.click();
    });
    await spin();
    expect(calledOn(world, 'POST /v1/ferrets/:ferretId/agenda')).toHaveLength(1);
    expect(calledOn(world, 'POST /v1/ferrets/:ferretId/agenda')[0]?.body).toMatchObject({
      action: 'resolve',
      id: 'A1',
    });
    // It leaves the list at once.
    expect(titles(root, 'inbox')).toEqual(['Pick a colour']);
  });

  it('puts the row back with the machine’s own words when the answer is refused', async () => {
    const { root } = await draw({ open: OPEN }, 'inbox', world => {
      world.daemon.answer = { status: 409, message: 'The ask changed.' };
    });
    await click(root, '[data-ask="A1"] [data-row-answer]');
    expect(root.querySelector('[data-row-refused]')?.textContent).toBe('The ask changed.');
    expect(titles(root, 'inbox')).toContain('Approve the spec');
  });

  it('gives no answer on a held row, which is read-only until the machine has answered', async () => {
    const world = placesWorld({ open: OPEN });
    await draw({ open: OPEN }, 'inbox', () => undefined, world);
    await mounted?.unmount();
    world.daemon.hang = true;
    const { root } = await draw({ open: OPEN }, 'inbox', () => undefined, world);
    expect(root.querySelector('[data-asks-held]')).not.toBeNull();
    expect(titles(root, 'inbox')).toContain('Approve the spec');
    expect(root.querySelector('[data-row-answer]')).toBeNull();
  });

  it('shows each row’s topic as a chip that opens the topic, and no chip for a row on no known topic', async () => {
    const topic = row(40, { type: 'topic', title: 'Phone file speed', from: 'lead' });
    const { root, opened } = await draw({ open: OPEN, topics: [topic] }, 'inbox', world => {
      world.daemon.routes = {
        'GET /v1/topics/:id': init => ({
          id: init.params?.id,
          agendas: [
            { id: 'A1', state: 'open' },
            { id: 'A6', state: 'open' },
          ],
        }),
      };
    });
    const chip = root.querySelector('[data-ask="A1"] [data-topic-chip]');
    expect(chip?.textContent).toBe('Phone file speed');
    // A row with a topic and no answer of its own still shows the chip, and no button.
    expect(root.querySelector('[data-ask="A6"] [data-topic-chip]')).not.toBeNull();
    expect(root.querySelector('[data-ask="A6"] [data-row-answer]')).toBeNull();
    await click(root, '[data-inbox-filter="updates"]');
    expect(root.querySelector('[data-ask="A3"] [data-topic-chip]')).toBeNull();
    await click(root, '[data-inbox-filter="needs"]');
    await click(root, '[data-ask="A1"] [data-topic-chip]');
    expect(opened.asks).toEqual(['lead/A40']);
  });
});

describe('Topics', () => {
  const TOPICS = [
    row(40, { type: 'topic', title: 'Phone file speed', from: 'lead', at: '2026-12-09T10:00:00.000Z' }),
    row(41, { type: 'topic', title: 'Release 5.0', from: 'lead', at: '2026-12-09T11:00:00.000Z' }),
  ];
  const routes = (world: ReturnType<typeof placesWorld>) => {
    world.daemon.routes = {
      'GET /v1/topics/:id': init =>
        init.params?.id === 'A40'
          ? {
              id: 'A40',
              agendas: [
                { id: 'A1', state: 'open' },
                { id: 'A2', state: 'open' },
                { id: 'A3', state: 'answered' },
              ],
            }
          : { id: 'A41', agendas: [] },
    };
  };

  it('lists the topics with the agendas open on each and a dot for a page not opened since it changed', async () => {
    const { root } = await draw({ topics: TOPICS }, 'topics', routes);
    expect(titles(root, 'topics')).toEqual(['Phone file speed', 'Release 5.0']);
    const open = [...root.querySelectorAll('[data-topic-open]')].map(each => each.textContent);
    expect(open).toEqual(['2 open agendas', 'No open agendas']);
    expect(root.querySelectorAll('[data-topic-changed]')).toHaveLength(2);
  });

  it('opens a topic’s page, and its dot goes out and stays out on this device', async () => {
    const { root, opened } = await draw({ topics: TOPICS }, 'topics', routes);
    await click(root, '[data-ask="A40"] button');
    expect(opened.asks).toEqual(['lead/A40']);
    expect(root.querySelector('[data-ask="A40"]')?.hasAttribute('data-topic-changed')).toBe(false);
    expect(root.querySelector('[data-ask="A41"]')?.hasAttribute('data-topic-changed')).toBe(true);
    await mounted?.unmount();
    const again = await draw({ topics: TOPICS }, 'topics', routes);
    expect(again.root.querySelector('[data-ask="A40"]')?.hasAttribute('data-topic-changed')).toBe(false);
  });

  it('says it follows none, and draws no count for a topic it could not read', async () => {
    const none = await draw({ topics: [] }, 'topics');
    expect(none.root.querySelector('[data-asks-empty]')?.textContent).toBe('You follow no topics yet.');
    await mounted?.unmount();
    const { root } = await draw({ topics: TOPICS }, 'topics');
    expect(root.querySelector('[data-topic-open]')).toBeNull();
  });
});

describe('the Log', () => {
  it('merges closed agendas, archived topics and the security log, newest first, and opens an entry', async () => {
    const closed = [row(11, { state: 'answered', title: 'Spec approved', at: '2026-12-09T10:30:00.000Z' })];
    const archived = [
      row(40, { type: 'topic', state: 'archived', title: 'Old topic', at: '2026-12-09T10:10:00.000Z' }),
    ];
    const { root, opened } = await draw({ closed, archived }, 'log', world => {
      world.daemon.routes = {
        'GET /v1/audit': () => ({
          records: [
            { at: '2026-12-09T10:20:00.000Z', event: 'device.paired', actor: { kind: 'host' }, outcome: 'succeeded' },
          ],
          kept: [],
          keptTotal: 0,
          unreadable: 0,
        }),
      };
    });
    expect(titles(root, 'log')).toEqual(['Spec approved', 'device paired', 'Old topic']);
    await click(root, '[data-log="closed"] button');
    expect(opened.asks).toEqual(['ferret-1/A11']);
    expect(root.querySelector('[data-log="audit"] button')).toBeNull();
  });

  describe('task history', () => {
    const entry = (n: number, text: string, at: string) => ({ task: `F${n}`, title: `Task ${n}`, at, text });

    it('is one more source: a line says what happened to a task, in order with the rest, and opens the task', async () => {
      const closed = [row(11, { state: 'answered', title: 'Spec approved', at: '2026-12-09T10:30:00.000Z' })];
      const { root, opened, world } = await draw({ closed }, 'log', setup => {
        setup.daemon.routes = {
          'GET /v1/board/history': () => ({
            v: 1,
            entries: [
              entry(7, 'moved review → done', '2026-12-09T10:40:00.000Z'),
              entry(8, 'created in inbox', '2026-12-09T10:20:00.000Z'),
            ],
            next: null,
          }),
        };
      });
      expect(titles(root, 'log')).toEqual(['Task 7', 'Spec approved', 'Task 8']);
      expect(root.querySelector('[data-log="task"] .fy-ask-row__meta span')?.textContent).toBe('moved review → done');
      await click(root, '[data-log="task"] button');
      expect(opened.cards).toEqual(['F7']);
      expect(calledOn(world, 'GET /v1/board/history')[0]?.query).toEqual({});
    });

    it('reads the next page on “Show more” and shows it after the first', async () => {
      const { root } = await draw({}, 'log', setup => {
        setup.daemon.routes = {
          'GET /v1/board/history': init =>
            init.query?.before === undefined
              ? { v: 1, entries: [entry(1, 'first', '2026-12-09T10:40:00.000Z')], next: 'cursor-2' }
              : { v: 1, entries: [entry(2, 'second', '2026-12-09T10:30:00.000Z')], next: null },
        };
      });
      expect(titles(root, 'log')).toEqual(['Task 1']);
      await click(root, '[data-asks-more]');
      expect(titles(root, 'log')).toEqual(['Task 1', 'Task 2']);
      expect(root.querySelector('[data-asks-more]')).toBeNull();
    });

    it('is absent, silently, on a machine without Board or one that refuses; a failed LATER page keeps “Show more” and the next press reads it again', async () => {
      const { root } = await draw({ closed: [row(11, { state: 'answered', title: 'Spec approved' })] }, 'log');
      expect(titles(root, 'log')).toEqual(['Spec approved']);
      await mounted?.unmount();
      let reads = 0;
      const later = await draw({}, 'log', setup => {
        setup.daemon.routes = {
          'GET /v1/board/history': () => {
            reads += 1;
            if (reads === 1)
              return { v: 1, entries: [entry(1, 'first', '2026-12-09T10:40:00.000Z')], next: 'cursor-2' };
            return reads === 2
              ? Object.assign(new Error('refused'), { status: 500 })
              : { v: 1, entries: [entry(2, 'second', '2026-12-09T10:30:00.000Z')], next: null };
          },
        };
      });
      await click(later.root, '[data-asks-more]');
      // The page was never read: the list keeps what it had, the continuation stays, and the failure is said.
      expect(titles(later.root, 'log')).toEqual(['Task 1']);
      expect(later.root.querySelector('[data-asks-more]')).not.toBeNull();
      expect(later.root.querySelector('[role="alert"]')).not.toBeNull();
      await click(later.root, '[data-asks-more]');
      expect(titles(later.root, 'log')).toEqual(['Task 1', 'Task 2']);
      expect(later.root.querySelector('[data-asks-more]')).toBeNull();
    });
  });

  it('shows the rest when the security log is refused, and says nothing is there when nothing is', async () => {
    const { root } = await draw({ closed: [row(11, { state: 'answered', title: 'Spec approved' })] }, 'log', world => {
      world.daemon.routes = { 'GET /v1/audit': () => Object.assign(new Error('locked'), { status: 403 }) };
    });
    expect(titles(root, 'log')).toEqual(['Spec approved']);
    await mounted?.unmount();
    const empty = await draw({}, 'log');
    expect(empty.root.querySelector('[data-asks-empty]')?.textContent).toBe('Nothing in the Log yet.');
  });

  it('offers “Show more” while a source has another page, and a tap reads one more page of that source', async () => {
    const chain = (cursor: string | undefined) => {
      const n = cursor === undefined ? 0 : Number(cursor.slice(1));
      return {
        v: 1,
        entity: 'ask',
        rows: [
          row(100 + n, {
            state: 'answered',
            title: `Closed ${n}`,
            at: `2026-12-09T10:${String(59 - n).padStart(2, '0')}:00.000Z`,
          }),
        ],
        next: n >= 9 ? null : `c${n + 1}`,
        version: 1,
        indexedAt: 'x',
      } as never;
    };
    const world = placesWorld();
    world.daemon.pagesFor = query =>
      query.type === 'topic' ? chain('c9') : query.state === 'answered,dismissed' ? chain(query.cursor) : chain('c9');
    const { root } = await draw({}, 'log', () => undefined, world);
    const before = calledOn(world, 'GET /v1/agenda/asks').length;
    const shown = titles(root, 'log').length;
    expect(root.querySelector('[data-asks-more]')).not.toBeNull();
    await click(root, '[data-asks-more]');
    expect(calledOn(world, 'GET /v1/agenda/asks').length).toBe(before + 1);
    expect(titles(root, 'log').length).toBeGreaterThan(shown);
  });
});

describe('the search box', () => {
  const answer = (hits: unknown[], extra: Record<string, unknown> = {}) => ({
    hits,
    total: hits.length,
    indexed: { cards: 1, asks: 1 },
    ...extra,
  });
  const hit = (id: string, over: Record<string, unknown> = {}) => ({
    kind: 'ask',
    id,
    ferret: 'ferret-1',
    title: `Result ${id}`,
    state: 'open',
    standing: 'open',
    match: { line: 'the line' },
    ...over,
  });
  const search = async (root: HTMLElement, text: string) => {
    await typeInto(root.querySelector<HTMLInputElement>('input[type="search"]') as HTMLInputElement, text);
    await interact(() => clock.advance(DEBOUNCE_PASSES_MS));
    await spin();
  };

  it('replaces the list with the daemon’s answer, one debounced request, and opens a result', async () => {
    let calls = 0;
    const { root, opened, world } = await draw({ open: OPEN }, 'inbox', world => {
      world.daemon.routes = {
        'GET /v1/search': () => {
          calls += 1;
          return answer([hit('A9'), hit('F3', { kind: 'card', ferret: null, title: 'A task' })]);
        },
      };
    });
    await typeInto(root.querySelector<HTMLInputElement>('input[type="search"]') as HTMLInputElement, 'sp');
    await typeInto(root.querySelector<HTMLInputElement>('input[type="search"]') as HTMLInputElement, 'spec');
    await interact(() => clock.advance(DEBOUNCE_PASSES_MS));
    await spin();
    expect(calls).toBe(1);
    expect(calledOn(world, 'GET /v1/search')[0]?.query).toMatchObject({ q: 'spec', v: '2' });
    expect(
      [...root.querySelectorAll('[data-search-results] .fy-ask-row__title')].map(each => each.textContent),
    ).toEqual(['Result A9', 'A task']);
    expect(root.querySelector('[data-place-body="inbox"]')).toBeNull();
    await click(root, '[data-hit="ask:A9"] button');
    await click(root, '[data-hit="card:F3"] button');
    expect(opened.asks).toEqual(['ferret-1/A9']);
    expect(opened.cards).toEqual(['F3']);
  });

  it('narrows by kind, state and topic, and brings the list back when the box is emptied', async () => {
    const { root, world } = await draw(
      { open: OPEN, topics: [row(40, { type: 'topic', title: 'Phone file speed' })] },
      'topics',
      world => {
        world.daemon.routes = {
          'GET /v1/topics/:id': () => ({ id: 'A40', agendas: [] }),
          'GET /v1/search': () => answer([hit('A9')]),
        };
      },
    );
    await search(root, 'spec');
    await click(root, '[data-search-filter="kind:card"]');
    await click(root, '[data-search-filter="state:closed"]');
    const trigger = root.querySelector<HTMLElement>('[data-search-filters] [role="combobox"]') as HTMLElement;
    await interact(() => trigger.click());
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
      each => each.querySelector('[data-label]')?.textContent === 'Phone file speed',
    ) as HTMLElement;
    await interact(() => option.click());
    await interact(() => clock.advance(DEBOUNCE_PASSES_MS));
    await spin();
    expect(calledOn(world, 'GET /v1/search').at(-1)?.query).toMatchObject({
      kind: 'card',
      state: 'closed',
      topic: 'A40',
    });
    await typeInto(root.querySelector<HTMLInputElement>('input[type="search"]') as HTMLInputElement, '');
    expect(root.querySelector('[data-search-results]')).toBeNull();
    expect(root.querySelector('[data-place-body="topics"]')).not.toBeNull();
  });

  it('shows “Show more” for the daemon’s `more`, and a machine that cannot search says so', async () => {
    const { root, world } = await draw({ open: OPEN }, 'inbox', world => {
      world.daemon.routes = {
        'GET /v1/search': () => answer([hit('A9')], { more: true, next: '1.2.abc', building: true }),
      };
    });
    await search(root, 'spec');
    expect(root.querySelector('[data-search-incomplete]')).not.toBeNull();
    expect(root.querySelector('[data-search-more]')).not.toBeNull();
    // Pressing it asks for the next page, by the daemon's own cursor, and nothing asked for it before.
    await click(root, '[data-search-more]');
    await spin();
    expect(calledOn(world, 'GET /v1/search').map(call => call.query?.cursor)).toEqual([undefined, '1.2.abc']);
    await mounted?.unmount();
    const old = await draw({ open: OPEN }, 'inbox', world => {
      world.daemon.routes = { 'GET /v1/search': () => Object.assign(new Error('no route'), { status: 404 }) };
    });
    await search(old.root, 'spec');
    expect(old.root.querySelector('[data-search-unavailable]')).not.toBeNull();
  });

  it('holds the box at the daemon’s 200 characters, so a long paste is never a refusal', async () => {
    const { root, world } = await draw({ open: OPEN }, 'inbox', world => {
      world.daemon.routes = { 'GET /v1/search': () => answer([hit('A9')]) };
    });
    const input = root.querySelector<HTMLInputElement>('input[type="search"]') as HTMLInputElement;
    expect(input.maxLength).toBe(200);
    // A device that lets 201 characters through still never sends more than the daemon takes.
    await search(root, 'x'.repeat(201));
    expect(String(calledOn(world, 'GET /v1/search')[0]?.query?.q)).toHaveLength(200);
  });

  it('tells a machine that cannot search to update only for a missing route, and shows any other 400 as the daemon said it', async () => {
    const { root } = await draw({ open: OPEN }, 'inbox', world => {
      world.daemon.routes = {
        'GET /v1/search': () =>
          Object.assign(new Error('the search is not usable: q must be 1 to 200 characters'), { status: 400 }),
      };
    });
    await search(root, 'spec');
    expect(root.querySelector('[data-search-unavailable]')).toBeNull();
    expect(root.querySelector('[data-search-failed]')?.textContent).toBe(
      'the search is not usable: q must be 1 to 200 characters',
    );
    await mounted?.unmount();
    const older = await draw({ open: OPEN }, 'inbox', world => {
      world.daemon.routes = {
        'GET /v1/search': () =>
          Object.assign(new Error('the search is not usable: v is not a known field'), { status: 400 }),
      };
    });
    await search(older.root, 'spec');
    expect(older.root.querySelector('[data-search-unavailable]')).not.toBeNull();
  });
});

describe('long lists, failures and a device without storage', () => {
  /** A list of ten pages, whatever it is asked for. */
  const long = (world: ReturnType<typeof placesWorld>) => {
    world.daemon.pagesFor = query => {
      const n = query.cursor === undefined ? 0 : Number(query.cursor.slice(1));
      return {
        v: 1,
        entity: 'ask',
        rows: [row(300 + n, { title: `Row ${n}`, type: query.type === 'topic' ? 'topic' : 'task' })],
        next: n >= 9 ? null : `c${n + 1}`,
        version: 1,
        indexedAt: 'x',
      } as never;
    };
  };

  it('offers “Show more” on the Inbox and on Topics once the idle walk is spent, and a tap reads one more page', async () => {
    for (const place of ['inbox', 'topics'] as const) {
      const world = placesWorld();
      long(world);
      const { root } = await draw({}, place, () => undefined, world);
      const before = calledOn(world, 'GET /v1/agenda/asks').length;
      await click(root, '[data-asks-more]');
      expect(calledOn(world, 'GET /v1/agenda/asks').length).toBe(before + 1);
      await mounted?.unmount();
    }
  });

  it('says it could not reach the machine, on a place that has nothing', async () => {
    const { root } = await draw({ open: OPEN }, 'inbox', world => {
      world.daemon.refuse = 500;
    });
    expect(root.querySelector('[data-asks-failed]')?.textContent).toBe('Couldn’t reach this machine.');
  });

  it('says a search did not go through, or matched nothing', async () => {
    const { root } = await draw({ open: OPEN }, 'inbox', world => {
      world.daemon.routes = { 'GET /v1/search': () => Object.assign(new Error('boom'), { status: 500 }) };
    });
    await typeInto(root.querySelector<HTMLInputElement>('input[type="search"]') as HTMLInputElement, 'spec');
    await interact(() => clock.advance(DEBOUNCE_PASSES_MS));
    await spin();
    expect(root.querySelector('[data-search-failed]')).not.toBeNull();
    await mounted?.unmount();
    const none = await draw({ open: OPEN }, 'inbox', world => {
      world.daemon.routes = { 'GET /v1/search': () => ({ hits: [], total: 0, indexed: { cards: 0, asks: 0 } }) };
    });
    await typeInto(none.root.querySelector<HTMLInputElement>('input[type="search"]') as HTMLInputElement, 'spec');
    await interact(() => clock.advance(DEBOUNCE_PASSES_MS));
    await spin();
    expect(none.root.querySelector('[data-search-empty]')?.textContent).toBe('Nothing matches.');
  });

  it('still draws when the browser refuses its storage: every topic reads as changed', async () => {
    const saved = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get: () => {
        throw new Error('blocked');
      },
    });
    try {
      const { root } = await draw({ topics: [row(40, { type: 'topic', title: 'Phone file speed' })] }, 'topics');
      expect(root.querySelectorAll('[data-topic-changed]')).toHaveLength(1);
    } finally {
      if (saved !== undefined) Object.defineProperty(globalThis, 'localStorage', saved);
    }
  });
});

describe('an agenda answered on its row', () => {
  const AGENDAS = [
    row(1, { type: 'agenda', title: 'Approve the spec' }),
    row(2, { type: 'agenda', title: 'Pick a login' }),
    row(3, { type: 'agenda', title: 'Fill the form' }),
  ];
  const TOPIC = row(40, { type: 'topic', title: 'Phone file speed', from: 'lead' });
  /** The round each agenda is at NOW, by id: a test rewrites one after the row was drawn, as a writer can. */
  type Round = { etag: string; action: { type: string; recommended?: string }; page?: { type: string } };
  const rounds = (): Record<string, Round> => ({
    A1: { etag: 'A1.v1', action: { type: 'got-it' } },
    A2: { etag: 'A2.v1', action: { type: 'choice', recommended: 'first' } },
    A3: { etag: 'A3.v1', action: { type: 'form' } },
  });
  const serve = (world: ReturnType<typeof placesWorld>, now: Record<string, Round> = rounds()) => {
    world.daemon.routes = {
      'GET /v1/topics/:id': () => ({
        id: 'A40',
        agendas: [
          { id: 'A1', state: 'open', waiting: 'owner', action: 'got-it' },
          { id: 'A2', state: 'open', waiting: 'owner', action: 'choice' },
          { id: 'A3', state: 'open', waiting: 'owner', action: 'form' },
        ],
      }),
      'GET /v1/agendas/:id': init => now[init.params?.id ?? ''],
      // As the machine does: an answer to a round that was rewritten since is refused.
      'POST /v1/agendas/:id/answer': init =>
        (init as { body?: { etag?: string } }).body?.etag === now[init.params?.id ?? '']?.etag
          ? { answered: true }
          : Object.assign(new Error('read it again'), { status: 409, code: 'ask_changed' }),
    };
  };

  it('offers Got it for a got-it and Use default for a choice, and nothing for a form', async () => {
    const { root } = await draw({ open: AGENDAS, topics: [TOPIC] }, 'inbox', serve);
    expect(root.querySelector('[data-ask="A1"] [data-row-answer]')?.textContent).toBe('Got it');
    expect(root.querySelector('[data-ask="A2"] [data-row-answer]')?.textContent).toBe('Use default');
    expect(root.querySelector('[data-ask="A3"] [data-row-answer]')).toBeNull();
  });

  it('says Review on a plan of the Board: the tap opens the item and sends no answer', async () => {
    const plan = row(2, { type: 'agenda', title: 'Approve the plan: Seed list', raiser: 'board', raisedBy: 'daemon' });
    const { root, world, opened } = await draw({ open: [plan], topics: [TOPIC] }, 'inbox', serve);
    expect(root.querySelector('[data-ask="A2"] [data-row-answer]')?.textContent).toBe('Review');
    await click(root, '[data-ask="A2"] [data-row-answer]');
    expect(opened.asks).toEqual(['ferret-1/A2']);
    expect(calledOn(world, 'POST /v1/agendas/:id/answer')).toHaveLength(0);
    expect(root.querySelector('[data-ask="A2"]')).not.toBeNull();
  });

  it('says Open on a to-do and on a form: the tap opens the item and sends no answer; a Got it item keeps its tap', async () => {
    const now = {
      A1: { etag: 'A1.v1', action: { type: 'got-it' }, page: { type: 'todo' } },
      A2: { etag: 'A2.v1', action: { type: 'got-it' }, page: { type: 'got-it' } },
      A3: { etag: 'A3.v1', action: { type: 'form' }, page: { type: 'form' } },
    };
    const { root, world, opened } = await draw({ open: AGENDAS, topics: [TOPIC] }, 'inbox', world => serve(world, now));
    expect(root.querySelector('[data-ask="A1"] [data-row-answer]')?.textContent).toBe('Open');
    expect(root.querySelector('[data-ask="A2"] [data-row-answer]')?.textContent).toBe('Got it');
    expect(root.querySelector('[data-ask="A3"] [data-row-answer]')?.textContent).toBe('Open');
    await click(root, '[data-ask="A1"] [data-row-answer]');
    await click(root, '[data-ask="A3"] [data-row-answer]');
    expect(opened.asks).toEqual(['ferret-1/A1', 'ferret-1/A3']);
    expect(calledOn(world, 'POST /v1/agendas/:id/answer')).toHaveLength(0);
    expect(root.querySelector('[data-ask="A1"]')).not.toBeNull();
  });

  it('holds the button’s slot on every agenda on the owner’s turn, drawn or not, so the row never grows when the read lands', async () => {
    const { root } = await draw(
      { open: [...AGENDAS, row(4, { type: 'agenda', title: 'On no topic' })], topics: [TOPIC] },
      'inbox',
      serve,
    );
    // A1 and A2 have their button inside the slot; A3 (a form) and A4 (no known topic, no round read) keep an empty slot.
    expect(root.querySelector('[data-ask="A1"] [data-row-slot] [data-row-answer]')).not.toBeNull();
    expect(root.querySelector('[data-ask="A3"] [data-row-slot]')).not.toBeNull();
    expect(root.querySelector('[data-ask="A3"] [data-row-answer]')).toBeNull();
    expect(root.querySelector('[data-ask="A4"] [data-row-slot]')).not.toBeNull();
    expect(root.querySelector('[data-ask="A4"] [data-row-answer]')).toBeNull();
  });

  it('holds no slot on a Done row, where nothing can be answered', async () => {
    const { root } = await draw(
      { closed: [row(6, { type: 'agenda', title: 'Old', state: 'answered' })] },
      'inbox',
      serve,
    );
    await click(root, '[data-inbox-filter="done"]');
    expect(titles(root, 'inbox')).toEqual(['Old']);
    expect(root.querySelector('[data-ask="A6"] [data-row-slot]')).toBeNull();
  });

  it('replies once on a tap, with the etag of the read that drew the button, and the row leaves', async () => {
    const lists = { open: [...AGENDAS] as AskRow[], topics: [TOPIC] };
    const { root, world } = await draw(lists, 'inbox', serve);
    const answer = world.daemon.routes?.['POST /v1/agendas/:id/answer'];
    world.daemon.routes = {
      ...world.daemon.routes,
      'POST /v1/agendas/:id/answer': init => {
        lists.open = lists.open.filter(each => each.id !== init.params?.id);
        return answer?.(init);
      },
    };
    const button = root.querySelector<HTMLElement>('[data-ask="A2"] [data-row-answer]');
    await interact(() => {
      button?.click();
      button?.click();
    });
    await spin();
    const posts = calledOn(world, 'POST /v1/agendas/:id/answer');
    expect(posts).toHaveLength(1);
    expect(posts[0]?.body).toMatchObject({ etag: 'A2.v1', reply: { type: 'choice', choice: 'first' } });
    expect(titles(root, 'inbox')).not.toContain('Pick a login');
  });

  it('is gone in the frame of the tap, while the machine still thinks, and stays gone', async () => {
    let open!: () => void;
    const held = new Promise<void>(resolve => {
      open = resolve;
    });
    const { root } = await draw({ open: AGENDAS, topics: [TOPIC] }, 'inbox', world => {
      serve(world);
      world.daemon.routes = { ...world.daemon.routes, 'POST /v1/agendas/:id/answer': () => held.then(() => ({})) };
    });
    await interact(() => root.querySelector<HTMLElement>('[data-ask="A1"] [data-row-answer]')?.click());
    expect(titles(root, 'inbox')).toEqual(['Pick a login', 'Fill the form']);
    // The row that slid under the thumb takes no touch yet: a double tap answers one item.
    expect(root.querySelector('.fy-asks__rows')?.hasAttribute('inert')).toBe(true);
    await spin();
    expect(titles(root, 'inbox')).toEqual(['Pick a login', 'Fill the form']);
    open();
    await spin();
  });

  it.each([
    ['refused', { status: 403, code: 'forbidden', message: 'Not from this device.' }, 'Not from this device.'],
    ['nobody can vouch for', { status: 409, code: 'outcome_unknown', message: 'unknown' }, NOT_SURE],
  ])('a Later from the menu that is %s says it once on its row', async (_, answer, sentence) => {
    const { root, world } = await draw(
      { open: [row(1, { type: 'permission' }), row(2, { type: 'permission' })] },
      'inbox',
    );
    world.daemon.answer = answer;
    await click(root, '[data-ask="A1"] [data-row-more]');
    await click(document, '[data-menu-key="hour"]');
    await spin();
    const words = root.querySelector('[data-ask="A1"]')?.textContent ?? '';
    expect(words.split(sentence)).toHaveLength(2);
    expect(root.querySelector('[data-ask="A1"] [data-row-refused]')?.textContent).toBe(sentence);
    // What is no kept answer (the item could not be read before closing it) is still said by the menu.
    world.daemon.routes = {
      ...world.daemon.routes,
      'GET /v1/agenda/asks/:ask': () => Object.assign(new Error('Could not read it.'), { status: 500 }),
    };
    await click(root, '[data-ask="A2"] [data-row-more]');
    await click(document, '[data-menu-key="not-needed"]');
    await spin();
    expect(root.querySelector('[data-ask="A2"] [data-row-said]')?.textContent).toBe('Could not read it.');
  });

  it('says after a few seconds that answers still wait to be sent, and stops when they went', async () => {
    let open!: () => void;
    const held = new Promise<void>(resolve => {
      open = resolve;
    });
    const clock = installManualClock();
    try {
      const { root } = await draw({ open: AGENDAS, topics: [TOPIC] }, 'inbox', world => {
        serve(world);
        world.daemon.routes = { ...world.daemon.routes, 'POST /v1/agendas/:id/answer': () => held.then(() => ({})) };
      });
      const says = () => root.querySelector('[data-waiting-answers]')?.textContent;
      await click(root, '[data-ask="A1"] [data-row-answer]');
      await interact(() => clock.advance(3_900));
      expect(says()).toBeUndefined();
      await interact(() => clock.advance(200));
      expect(says()).toBe('1 answer waits to be sent.');
      await click(root, '[data-ask="A2"] [data-row-answer]');
      expect(says()).toBe('2 answers wait to be sent.');
      open();
      await spin();
      expect(says()).toBeUndefined();
    } finally {
      clock.restore();
    }
  });

  it('stands first, with the reason, when it was refused; an item in no list any more says it on a line until OK', async () => {
    const { root, table } = await draw({ open: AGENDAS, topics: [TOPIC] }, 'inbox', world => {
      serve(world);
      world.daemon.routes = {
        ...world.daemon.routes,
        'POST /v1/agendas/:id/answer': () => Object.assign(new Error('No.'), { status: 403 }),
      };
    });
    await click(root, '[data-ask="A2"] [data-row-answer]');
    expect(titles(root, 'inbox')[0]).toBe('Pick a login');
    expect(root.querySelector('[data-ask="A2"] [data-row-refused]')?.textContent).toBe('No.');
    expect(root.querySelector('[data-refused-answer]')).toBeNull();
    const gone = row(9, { type: 'agenda', title: 'Paint the lid' });
    await interact(async () => {
      const posted = await table.answers.reply(
        table.runtime.connection.daemonId,
        gone,
        { etag: 'A9.v1' },
        { type: 'got-it' },
      );
      await posted.outcome.catch(() => undefined);
      table.store.settle(table.runtime.connection.daemonId, 'A9');
    });
    await spin();
    expect(root.querySelector('[data-refused-answer="A9"]')?.textContent).toBe(
      'Your answer to “Paint the lid” was not taken. No. OK',
    );
    await click(root, '[data-refused-answer="A9"] button');
    expect(root.querySelector('[data-refused-answer]')).toBeNull();
    expect(await table.backend.all()).toHaveLength(1);
  });

  it('changes nothing, and says so, when a Got it row’s round became a choice before the tap', async () => {
    const now = rounds();
    const { root, world } = await draw({ open: AGENDAS, topics: [TOPIC] }, 'inbox', world => serve(world, now));
    expect(root.querySelector('[data-ask="A1"] [data-row-answer]')?.textContent).toBe('Got it');
    // The writer rewrote the round after the row was drawn: now a choice whose default is to merge.
    now.A1 = { etag: 'A1.v2', action: { type: 'choice', recommended: 'merge-now' } };
    await click(root, '[data-ask="A1"] [data-row-answer]');
    // Sent under the etag of the round he saw, so the machine refuses it.
    expect(calledOn(world, 'POST /v1/agendas/:id/answer')[0]?.body).toMatchObject({ etag: 'A1.v1' });
    expect(root.querySelector('[data-ask="A1"] [data-row-refused]')?.textContent).toBe(
      'Your answer did not count: this changed in the meantime. Look at it again.',
    );
    // The row is back, and its button is drawn again from the round it is at now: "Use default" for merge-now, not "Got it".
    expect(titles(root, 'inbox')).toContain('Approve the spec');
    expect(root.querySelector('[data-ask="A1"] [data-row-answer]')?.textContent).toBe('Use default');
    // A row whose round did not change still answers in one tap.
    await click(root, '[data-ask="A2"] [data-row-answer]');
    expect(calledOn(world, 'POST /v1/agendas/:id/answer')).toHaveLength(2);
    // And the redrawn button answers the round it NOW shows, with that read's etag.
    await click(root, '[data-ask="A1"] [data-row-answer]');
    expect(calledOn(world, 'POST /v1/agendas/:id/answer')[2]?.body).toMatchObject({
      etag: 'A1.v2',
      reply: { type: 'choice', choice: 'merge-now' },
    });
  });

  it('never picks another option when the default changed after Use default was drawn', async () => {
    const now = rounds();
    const { root, world } = await draw({ open: AGENDAS, topics: [TOPIC] }, 'inbox', world => serve(world, now));
    now.A2 = { etag: 'A2.v2', action: { type: 'choice', recommended: 'second' } };
    await click(root, '[data-ask="A2"] [data-row-answer]');
    expect(calledOn(world, 'POST /v1/agendas/:id/answer').map(each => each.body)).toEqual([
      { etag: 'A2.v1', reply: { type: 'choice', choice: 'first' } },
    ]);
    expect(root.querySelector('[data-ask="A2"] [data-row-refused]')?.textContent).toBe(
      'Your answer did not count: this changed in the meantime. Look at it again.',
    );
  });

  it('puts the row back with the machine’s words when the reply is refused', async () => {
    const { root } = await draw({ open: AGENDAS, topics: [TOPIC] }, 'inbox', world => {
      serve(world);
      world.daemon.routes = {
        ...world.daemon.routes,
        'POST /v1/agendas/:id/answer': () => Object.assign(new Error('That round changed.'), { status: 409 }),
      };
    });
    await click(root, '[data-ask="A1"] [data-row-answer]');
    expect(root.querySelector('[data-row-refused]')?.textContent).toBe('That round changed.');
    expect(titles(root, 'inbox')).toContain('Approve the spec');
    // A refusal that is not "the round changed" keeps its button.
    expect(root.querySelector('[data-ask="A1"] [data-row-answer]')).not.toBeNull();
  });
});
