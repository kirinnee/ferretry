/**
 * THE ONE INBOX PAGE: one list with the Requests as its first group (a list of their own; the ones with a card open it), the agenda under its own
 * heading, the filters and in-place answers, and the search box behind its icon.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { publishRequestCards, requestOpens } from '@ferretry/app';
import { ensureDom, installManualClock, interact, type ManualClock, type Mounted } from '@ferretry/app/testing';
import type { AskRow } from '../../../../contract/index.ts';
import { PlacesPage } from '../../../../app/features/places/places-page.tsx';
import { NOT_SURE } from '../../../../app/lib/answer-words.ts';
import { click, here, mountShell, spin, tableOf, typeInto } from '../../../support/app/agenda-mount.tsx';
import { calledOn, placesWorld, type PlacesLists } from '../../../support/app/places-world.ts';
import { full, page, row } from '../../../support/app/ask-world.ts';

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
}

const draw = async (
  lists: PlacesLists,
  setup: (world: ReturnType<typeof placesWorld>) => void = () => undefined,
  existing?: ReturnType<typeof placesWorld>,
  ferrets: readonly { readonly id: string; readonly name: string }[] = [],
) => {
  const world = existing ?? placesWorld(lists);
  setup(world);
  const table = tableOf(world, DAEMON);
  table.ferrets = [...ferrets];
  const opened: Opened = { asks: [], cards: [] };
  mounted = await mountShell(
    <PlacesPage
      onOpen={(each, ferret) => void opened.asks.push(`${ferret}/${each.id}`)}
      onOpenCard={id => void opened.cards.push(id)}
      runtime={table.runtime}
    />,
  );
  return { root: mounted.container, world, table, opened };
};

const titles = (root: ParentNode, body: string): string[] =>
  [
    ...root.querySelectorAll(
      `[data-place-body="${body}"] .fy-ask-row__title, [data-place-group="${body}"] .fy-ask-row__title`,
    ),
  ].map(each => each.textContent ?? '');

/** The search box is behind its icon: open it (once), then hand back the input. */
const searchBox = async (root: ParentNode): Promise<HTMLInputElement> => {
  if (root.querySelector('input[type="search"]') === null) await click(root, '[data-search-toggle]');
  return root.querySelector<HTMLInputElement>('input[type="search"]') as HTMLInputElement;
};

const OPEN: readonly AskRow[] = [
  row(1, { title: 'Approve the spec', type: 'permission' }),
  row(2, { title: 'Enter the code', type: 'input', urgency: 3, request: 'own' }),
  row(3, { title: 'Build is running', waiting: 'ferret', urgency: 0 }),
  row(4, { title: 'Release went out', type: 'notice', urgency: 0 }),
  row(5, { title: 'Look at it later', waiting: 'snoozed', snoozedUntil: '2026-12-20T10:00:00.000Z' }),
  row(6, { title: 'Pick a colour', type: 'choice' }),
];

describe('the one list', () => {
  it('has no tab strip and no place: Requests first as a group with their count, then the agenda under its own heading', async () => {
    const { root } = await draw({ open: OPEN });
    expect(root.querySelector('[data-places-nav]')).toBeNull();
    expect(root.querySelector('.fy-asks__title')?.textContent).toBe('Inbox');
    expect(root.querySelector('[data-place-group="requests"] .fy-requests-group__count')?.textContent).toBe('1');
    expect(root.querySelector('.fy-places__heading')?.textContent).toBe('Agenda');
    const group = root.querySelector('[data-place-group="requests"]');
    const heading = root.querySelector('.fy-places__heading');
    expect(group !== null && heading !== null && Boolean(group.compareDocumentPosition(heading) & 4)).toBe(true);
    // Requests are never mixed into the agenda items below
    expect(titles(root, 'inbox')).not.toContain('Enter the code');
  });

  it('draws the Requests group under Needs you only (its number counts them), never above Updates, Later or Done', async () => {
    const { root } = await draw({ open: OPEN });
    expect(root.querySelector('[data-place-group="requests"]')).not.toBeNull();
    for (const filter of ['updates', 'later', 'done']) {
      await click(root, `[data-inbox-filter="${filter}"]`);
      expect(root.querySelector('[data-place-group="requests"]'), `no Requests group under ${filter}`).toBeNull();
      expect(root.querySelector('.fy-places__heading'), `no Agenda line under ${filter}`).toBeNull();
    }
    await click(root, '[data-inbox-filter="needs"]');
    expect(root.querySelector('[data-place-group="requests"]')).not.toBeNull();
    expect(root.querySelector('[data-inbox-filter="needs"]')?.textContent).toBe('Needs you 3');
  });

  it('has every option in ONE line: the filters with their counts, the search icon and "…"', async () => {
    const { root } = await draw({ open: OPEN });
    const line = root.querySelector('.fy-inbox-head');
    expect([...(line?.querySelectorAll('[data-inbox-filter]') ?? [])].map(each => each.textContent)).toEqual([
      'Needs you 3',
      'Updates 2',
      'Later 1',
      'Done',
    ]);
    expect(line?.querySelector('[data-search-toggle]')).not.toBeNull();
    expect(line?.querySelector('[data-agenda-more]')).toBeNull();
    expect(root.querySelectorAll('[data-inbox-filter]')).toHaveLength(4);
    await click(root, '[data-inbox-filter="later"]');
    expect(titles(root, 'inbox')).toEqual(['Look at it later']);
  });

  it('has "Answer quickly" in the head and as the first line of the list, both with the number of rows the deck really opens, under every tab', async () => {
    const { root } = await draw({ open: OPEN });
    const count = (which: string): string | undefined =>
      root.querySelector(`[data-answer-quickly="${which}"] .fy-inbox-head__n`)?.textContent ?? undefined;
    expect(root.querySelector('[data-answer-quickly="line"]')).not.toBeNull();
    expect(root.querySelector('[data-answer-quickly="head"]')).not.toBeNull();
    for (const filter of ['needs', 'updates']) {
      await click(root, `[data-inbox-filter="${filter}"]`);
      expect(count('head'), `the head and the line say one number under ${filter}`).toBe(count('line'));
      expect(count('head'), 'a number, and not the Requests-inclusive one of Needs you').toMatch(/^[1-9]\d*$/u);
      expect(count('head')).not.toBe('3');
    }
  });

  it('is the frame of the deck exactly while the deck is open: fy-page-fill and the deck as its direct child (the style rules hang on this, with no :has)', async () => {
    const { root } = await draw({ open: OPEN });
    const frame = (): Element | null => root.querySelector('[data-asks-page]');
    expect(frame()?.classList.contains('fy-page-fill')).toBe(false);
    await click(root, '[data-answer-quickly="head"]');
    expect(frame()?.classList.contains('fy-page-fill')).toBe(true);
    expect(frame()?.querySelector(':scope > .fy-deck')).not.toBeNull();
  });

  /** Opens the deck over the one question, waits out the half second a card is inert, and skips it: the end of the deck. */
  const skipTheOnlyCard = async (root: ParentNode): Promise<void> => {
    await click(root, '[data-answer-quickly="head"]');
    await spin();
    await interact(() => clock.advance(520));
    await click(root, '[data-ask-more]');
    await click(document.body, { text: 'Skip' });
  };
  const QUESTION = row(1, { type: 'choice', title: 'Pick a colour' });
  const deckWorld = (rows: readonly AskRow[]) => {
    const world = placesWorld({ open: rows });
    world.daemon.asks.A1 = full(1, { type: 'choice', options: [{ label: 'Blue' }, { label: 'Red' }] });
    return world;
  };

  it('the end of its deck says what is open outside the deck, and a Request that was put off is not open', async () => {
    const world = deckWorld([
      QUESTION,
      row(2, { title: 'Enter the code', type: 'input', urgency: 3, request: 'own' }),
      row(3, { title: 'Release went out', type: 'notice', urgency: 0 }),
      row(4, {
        title: 'Put-off code',
        type: 'input',
        request: 'own',
        waiting: 'snoozed',
        snoozedUntil: '2026-12-20T10:00:00.000Z',
      }),
    ]);
    const { root } = await draw({}, () => undefined, world);
    await skipTheOnlyCard(root);
    expect(root.querySelector('[data-deck-done] h2')?.textContent).toBe('You skipped 1. Look at it again?');
    expect(root.querySelector('[data-deck-elsewhere]')?.textContent).toBe('Still open: 1 request and 1 update.');
  });

  it('the end of its deck says that a move the owner picked is still being made, never that nothing is left', async () => {
    const world = deckWorld([QUESTION]);
    world.daemon.routes = {
      ...world.daemon.routes,
      'POST /v1/ferrets/:ferretId/agenda': () => new Promise(() => undefined),
    };
    const { root, table } = await draw({}, () => undefined, world);
    const where = row(4, {
      title: 'Where should Fern go?',
      type: 'choice',
      raisedBy: 'daemon',
      raiser: 'warden',
      from: undefined,
      about: { kind: 'ferret', ref: 'f1' },
    });
    const response = { kind: 'multiple-choice', choice: 'spare-login' } as const;
    await table.answers.post(DAEMON as never, where, { route: 'act', body: { action: 'resolve', id: 'A4', response } });
    await spin();
    await skipTheOnlyCard(root);
    expect(root.querySelector('[data-deck-elsewhere]')?.textContent).toBe('1 move is still being made.');
    // Without the machine nobody knows that it is being made: the same words as its row in the list.
    world.daemon.refuse = 500;
    await interact(() => world.changed());
    await interact(() => clock.advance(1_000));
    await spin();
    expect(root.querySelector('[data-deck-elsewhere]')?.textContent).toBe(
      '1 move is not sent yet. There may be more in the list.',
    );
  });

  it('with nothing open outside the deck and a whole read the end says nothing about other lists', async () => {
    const { root } = await draw({}, () => undefined, deckWorld([QUESTION]));
    await skipTheOnlyCard(root);
    expect(root.querySelector('[data-deck-elsewhere]')).toBeNull();
  });

  it('a cut read of the Requests says there may be more in the list', async () => {
    const world = deckWorld([QUESTION]);
    world.daemon.pagesFor = query => {
      if (query.type === 'topic' || query.state === 'answered,dismissed') return page([]) as never;
      if (query.requests !== 'only') return page([QUESTION]) as never;
      const n = Number(query.cursor?.slice(1) ?? 0);
      return page([row(300 + n, { urgency: 3, request: 'own' })], n < 4 ? `c${n + 1}` : null) as never;
    };
    const { root } = await draw({}, () => undefined, world);
    await skipTheOnlyCard(root);
    expect(root.querySelector('[data-deck-elsewhere]')?.textContent).toMatch(/There may be more in the list\.$/u);
  });

  it('a read of the Requests that failed says there may be more, and never that the inbox is empty', async () => {
    const world = deckWorld([QUESTION]);
    const served = world.daemon.pagesFor;
    world.daemon.pagesFor = query => {
      if (query.requests === 'only') throw new Error('down');
      return served?.(query);
    };
    const { root } = await draw({}, () => undefined, world);
    await skipTheOnlyCard(root);
    expect(root.querySelector('[data-deck-elsewhere]')?.textContent).toBe('There may be more in the list.');
    expect(root.textContent).not.toContain('inbox is empty');
  });

  it('is fed by one read of the items and one of the Requests, never mixed (the topics read is the only other list)', async () => {
    const { world } = await draw({ open: OPEN });
    expect(
      calledOn(world, 'GET /v1/agenda/asks')
        .filter(call => call.query?.type !== 'topic' && call.query?.state === 'open')
        .map(call => call.query?.requests)
        .sort(),
    ).toEqual(['none', 'only']);
  });

  it('says no second heading when no Request is open', async () => {
    const { root } = await draw({ open: [row(3, { title: 'Build is running', waiting: 'ferret', urgency: 0 })] });
    expect(root.querySelector('[data-place-group="requests"]')).toBeNull();
    expect(root.querySelector('.fy-places__heading')).toBeNull();
  });

  it('leaves the old topics and log places out: no tab, no chip count, and the search is behind an icon', async () => {
    const { root } = await draw({ open: OPEN });
    expect(root.querySelector('[data-place="topics"], [data-place="log"]')).toBeNull();
    expect(root.querySelector('[data-place-search]')).toBeNull();
    await click(root, '[data-search-toggle]');
    expect(root.querySelector('[data-place-search] input')?.getAttribute('placeholder')).toBe('Search the inbox');
  });
});

describe('the counts on the filters when the open read was cut', () => {
  const many = (count: number) =>
    Array.from({ length: count }, (_, n) => row(300 + n, { title: `Row ${n}`, type: 'choice' }));

  it('say “n+” while more of the open read waits behind it, never an exact-looking number', async () => {
    const world = placesWorld();
    world.daemon.pagesFor = query =>
      ({
        v: 1,
        entity: 'ask',
        rows: [row(300 + Number(query.cursor?.slice(1) ?? 0), { type: 'choice' })],
        next: `c${Number(query.cursor?.slice(1) ?? 0) + 1}`,
        version: 1,
        indexedAt: 'x',
      }) as never;
    const { root } = await draw({}, () => undefined, world);
    expect(root.querySelector('[data-inbox-filter="needs"]')?.textContent).toMatch(/Needs you \d+\+$/u);
  });

  it('and Requests ends in “Show more” then, which reads one more page', async () => {
    const world = placesWorld();
    const cursors: (string | undefined)[] = [];
    world.daemon.pagesFor = query => {
      const n = Number(query.cursor?.slice(1) ?? 0);
      if (query.requests !== 'only') return page([], null) as never;
      cursors.push(query.cursor);
      return page([row(300 + n, { urgency: 3, request: 'own' })], n < 4 ? `c${n + 1}` : null) as never;
    };
    const { root } = await draw({}, () => undefined, world);
    expect(cursors.at(-1)).toBe('c3');
    expect(titles(root, 'requests')).toHaveLength(4);
    expect(root.querySelector('[data-inbox-filter="needs"]')?.textContent, 'more may wait').toBe('Needs you 4+');
    await click(root, '[data-asks-more]');
    expect(cursors.at(-1)).toBe('c4');
    expect(titles(root, 'requests')).toHaveLength(5);
    expect(root.querySelector('[data-asks-more]')).toBeNull();
  });

  it('say “99+” past 99, and an exact number only for a read that reached its end', async () => {
    const { root } = await draw({ open: many(120) });
    expect(root.querySelector('[data-inbox-filter="needs"]')?.textContent).toMatch(/Needs you 99\+$/u);
    await mounted?.unmount();
    const exact = await draw({ open: many(3) });
    expect(exact.root.querySelector('[data-inbox-filter="needs"]')?.textContent).toMatch(/Needs you 3$/u);
  });
});

describe('who answered, under Done', () => {
  it('names the ferret or the Warden that answered for him, after the time, says so with no name too, and says nothing when it was him', async () => {
    const over = (n: number, answeredBy: string | undefined, more: Partial<AskRow> = {}) =>
      row(n, {
        state: 'answered',
        title: `Item ${String(n)}`,
        ...(answeredBy === undefined ? {} : { answeredBy }),
        ...more,
      });
    const world = placesWorld({
      closed: [
        over(1, 'ferret-2'),
        over(2, 'device:phone'),
        over(3, 'my0zzzzz-0000dead'),
        over(4, 'warden-00002a'),
        over(5, undefined, { state: 'dismissed' }),
      ],
    });
    const table = tableOf(world, DAEMON);
    table.ferrets = [
      { id: 'ferret-1', name: 'nova' },
      { id: 'ferret-2', name: 'mira' },
    ];
    const nothing = () => undefined;
    mounted = await mountShell(<PlacesPage onOpen={nothing} onOpenCard={nothing} runtime={table.runtime} />);
    const root = mounted.container;
    await click(root, '[data-inbox-filter="done"]');
    await spin();
    const line = (n: number) => root.querySelector(`[data-ask="A${String(n)}"] .fy-inbox-row__meta`);
    const parts = (n: number) => [...(line(n)?.children ?? [])].map(each => each.textContent ?? '');
    expect(parts(1).at(-1)).toMatch(/^answered by mira$/iu);
    expect(parts(1).at(-2)).toMatch(/^(now|\d+[smhd])$/u);
    expect(parts(1)).not.toContain('Answered');
    // Under Done nothing stands before the row: no badge, and what became of the row is the LAST word of its quiet line.
    expect(root.querySelectorAll('[data-row-state]')).toHaveLength(0);
    expect(line(2)?.querySelector('[data-answered-by]')).toBeNull();
    expect(parts(2).at(-1)).toBe('answered');
    expect(line(3)?.querySelector('[data-answered-by]')?.textContent).toBe('answered for you');
    expect(line(3)?.textContent, 'never an id').not.toContain('0zzzzz');
    expect(line(4)?.querySelector('[data-answered-by]')?.textContent).toBe('answered by Warden');
    expect(line(5)?.querySelector('[data-answered-by]')).toBeNull();
    expect(parts(5).at(-1)).toBe('not needed');
  });
});

describe('Requests', () => {
  it('lists the open Requests with their clock, and a row’s button goes straight to the one shared modal or to its page', async () => {
    const { root, opened, world } = await draw({
      open: [
        ...OPEN,
        row(7, { title: 'Server is down', urgency: 3, request: 'own' }),
        row(8, { title: 'Sign in Work again', type: 'notice', urgency: 2, request: 'own', from: undefined }),
        row(10, {
          title: 'Approve on your phone',
          type: 'notice',
          urgency: 3,
          request: 'own',
          requestKey: 'a'.repeat(16),
        }),
      ],
    });
    expect(titles(root, 'requests')).toEqual([
      'Enter the code',
      'Server is down',
      'Sign in Work again',
      'Approve on your phone',
    ]);
    // Never mixed into the items, and each once: the small agenda an older build made beside one is not a second row.
    expect(titles(root, 'inbox')).toEqual(['Approve the spec', 'Pick a colour']);
    expect(root.querySelector('[data-request-clock]')?.textContent).toMatch(/ · (now|\d+[smhd])$/u);
    expect(
      root.querySelector('[data-ask="A8"] [data-request-clock]')?.textContent,
      'the machine asks: only the time',
    ).toMatch(/^(now|\d+[smhd])$/u);
    expect([...root.querySelectorAll('[data-request-act]')].map(b => b.textContent)).toEqual([
      'Enter',
      'Open',
      'Open',
      'Open',
    ]);
    await click(root, '[data-ask="A2"] [data-request-act]');
    expect(requestOpens.take(DAEMON)).toBe('A2');
    expect(opened.asks).toEqual([]);
    // What the modal said has a card opens it; a Request with none opens its own page.
    await interact(() => publishRequestCards(DAEMON, ['A10']));
    await click(root, '[data-ask="A10"] [data-request-act]');
    expect(requestOpens.take(DAEMON)).toBe('A10');
    await click(root, '[data-ask="A7"] [data-request-act]');
    expect(opened.asks).toEqual(['ferret-1/A7']);
    await interact(() => publishRequestCards(DAEMON, []));
    expect(calledOn(world, 'POST /v1/requests/:id/later')).toEqual([]);
  });

  it('says which ferret a Request is for when the machine raised it ABOUT that ferret and named no other', async () => {
    const about = { kind: 'ferret', ref: 'ferret-1' } as const;
    const { root } = await draw({
      open: [
        row(7, { title: 'Use the secret once?', raisedBy: 'daemon', from: undefined, about, request: 'own' }),
        row(8, { title: 'A note about it', type: 'agenda', raisedBy: 'daemon', from: undefined, about }),
      ],
    });
    expect(root.querySelector('[data-ask="A7"] [data-request-clock]')?.textContent).toMatch(
      /^Ferret-1 · (now|\d+[smhd])$/u,
    );
    expect(root.querySelector('[data-ask="A8"] .fy-ask-row__from')?.textContent).toBe('Ferret-1');
  });

  it('puts one off, takes it back and puts it away by its own doors, whatever kind of ask it is', async () => {
    const ended = row(7, { title: 'Sign in Work again', type: 'notice', request: 'own', putAway: true });
    const lists = { open: [ended] as readonly AskRow[] };
    const { root, world } = await draw(lists);
    const sent: unknown[] = [];
    const door = (route: string) => (call: { params?: unknown; body?: unknown }) => {
      sent.push([
        route,
        call.params,
        (call.body as { until?: string | null } | undefined)?.until === null ? 'back' : 'set',
      ]);
      return {};
    };
    world.daemon.routes = {
      'POST /v1/requests/:id/later': door('later'),
      'POST /v1/requests/:id/put-away': door('put-away'),
    };
    const choose = async (label: RegExp) => {
      await click(root, '[data-ask="A7"] .fy-ask-row__more');
      const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(each =>
        label.test(each.textContent ?? ''),
      );
      expect(item, String(label)).toBeDefined();
      await interact(() => item?.click());
      await spin();
    };
    await choose(/^Later: /u);
    lists.open = [{ ...ended, waiting: 'snoozed', snoozedUntil: '2026-12-20T17:00:00.000Z' }];
    await interact(() => world.changed());
    await spin();
    // A Request that is put off stands in the fold under Later.
    await click(root, '[data-inbox-filter="later"]');
    await choose(/^Bring back now/u);
    await choose(/^Put away/u);
    expect(sent).toEqual([
      ['later', { id: 'A7' }, 'set'],
      ['later', { id: 'A7' }, 'back'],
      ['put-away', { id: 'A7' }, 'set'],
    ]);
  });

  it('says so when the Requests could not be read, and never “All done” then', async () => {
    const { root } = await draw({ open: [] }, world => {
      const pages = world.daemon.pagesFor;
      world.daemon.pagesFor = query => {
        if (query.requests === 'only') throw new Error('down');
        return pages?.(query) as never;
      };
    });
    expect(root.querySelector('[data-requests-failed]')?.textContent).toContain('Could not read your requests.');
    expect(root.querySelector('[data-asks-empty]')?.textContent).toBe('Nothing else needs an answer.');
    expect(root.querySelector('[data-empty-ferret]')).toBeNull();
  });

  it('draws no Requests group at all when nothing is stopped', async () => {
    const { root } = await draw({ open: [row(1)] });
    expect(root.querySelector('[data-place-group="requests"]')).toBeNull();
    expect(root.querySelector('.fy-requests-group')).toBeNull();
  });

  it('keeps the ones put off in a closed fold, out of the count and out of the items', async () => {
    const { root } = await draw({
      open: [
        row(1),
        row(7, {
          title: 'Sign in Work again',
          type: 'notice',
          request: 'own',
          waiting: 'snoozed',
          snoozedUntil: '2026-12-20T17:00:00.000Z',
        }),
      ],
    });
    expect(root.querySelector('[data-place-group="requests"]')).toBeNull();
    expect(root.querySelector('.fy-places__heading')).toBeNull();
    // The ones put off belong to Later, not to Needs you.
    expect(root.querySelector('[data-requests-later]')).toBeNull();
    await click(root, '[data-inbox-filter="later"]');
    const fold = root.querySelector<HTMLDetailsElement>('[data-requests-later]');
    expect(fold?.open).toBe(false);
    expect(fold?.querySelector('summary')?.textContent).toBe('Requests for later (1)');
    expect(fold?.querySelector('[data-ask="A7"]')).not.toBeNull();
    expect(fold?.querySelector('[data-ask="A7"] [data-request-clock]')?.textContent).toMatch(/(^|· )Back \d/u);
    expect(titles(root, 'inbox')).toEqual([]);
    // Later's number counts it, and the list under it does not say nothing is put away while it is.
    expect(root.querySelector('[data-inbox-filter="later"]')?.textContent).toBe('Later 1');
    expect(root.textContent).not.toContain('Nothing is put away for later.');
  });
});

describe('the Inbox', () => {
  it('shows the open rows that are not Requests under Needs you, and each filter holds its own', async () => {
    const { root } = await draw({ open: OPEN });
    expect(titles(root, 'inbox')).toEqual(['Approve the spec', 'Pick a colour']);
    await click(root, '[data-inbox-filter="updates"]');
    expect(titles(root, 'inbox')).toEqual(['Build is running', 'Release went out']);
    await click(root, '[data-inbox-filter="later"]');
    expect(titles(root, 'inbox')).toEqual(['Look at it later']);
    expect(root.querySelector('[data-inbox-filter="needs"]')?.textContent).toBe('Needs you 3');
  });

  it('reads Done from the closed list, newest first, with no answer on a row', async () => {
    const closed = [
      row(11, { state: 'answered', title: 'Older', at: '2026-12-09T09:00:00.000Z' }),
      row(12, { state: 'dismissed', title: 'Newer', at: '2026-12-09T10:00:00.000Z' }),
    ];
    const { root, opened } = await draw({ open: OPEN, closed });
    await click(root, '[data-inbox-filter="done"]');
    expect(titles(root, 'inbox')).toEqual(['Newer', 'Older']);
    expect(root.querySelector('[data-row-answer]')).toBeNull();
    // A Done row opens the item's own page, where "Answered by <name>" is said (the row itself says only its state).
    await click(root, '[data-ask="A12"] .fy-ask-row__open');
    expect(opened.asks).toEqual(['ferret-1/A12']);
  });

  describe('an item that was joined into another, which the closed list does not hold', () => {
    const TIDY = 'GET /v1/tidy';
    const line = (id: number, over: Record<string, unknown> = {}) => ({
      id,
      ask: `A${String(id)}`,
      title: 'Which bed first?',
      kind: 'joined',
      what: 'item',
      into: 'A3',
      byName: 'Zeus',
      why: 'the same bed',
      at: '2026-12-09T10:00:00.000Z',
      until: '2027-01-08T20:00:00.000Z',
      live: true,
      ...over,
    });
    const drawJoined = async (lines: readonly unknown[]) => {
      const left = [...lines];
      return await draw({ open: OPEN, closed: [] }, world => {
        world.daemon.asks.A7 = full(7, { state: 'archived' } as never);
        world.daemon.routes = {
          [TIDY]: () => ({ lines: left }),
          'POST /v1/agendas/:id/unmerge': () => {
            left.length = 0;
            return { id: 'A7', from: 'A3', notes: [] };
          },
        };
      });
    };

    it('says under Done where it went, who joined it and why, opens it, and takes the join back', async () => {
      const { root, world, opened } = await drawJoined([
        line(7),
        line(8, { what: 'topic' }),
        line(9, { kind: 'closed' }),
        line(10, { live: false }),
      ]);
      expect(calledOn(world, TIDY)).toHaveLength(0);
      expect(root.querySelector('[data-joined-items]')).toBeNull();
      await click(root, '[data-inbox-filter="done"]');
      await spin();
      expect(root.querySelector('[data-joined-items]')?.textContent).toBe('Joined into another item (1)');
      expect(root.querySelector('[data-asks-empty]')).toBeNull();
      expect(root.querySelector('[data-joined-item]')).toBeNull();
      await click(root, '[data-joined-items] .fy-ask-row__open');
      expect(root.querySelector('[data-joined-item="A7"]')?.textContent).toContain(
        '^A7 Which bed first?: joined into ^A3 by Zeus (the same bed). Undo until Jan 8.',
      );
      expect(root.querySelectorAll('[data-joined-item]')).toHaveLength(1);
      await click(root, '[data-joined-item="A7"] button');
      await spin();
      expect(opened.asks).toEqual(['ferret-1/A7']);
      await click(root, '[data-joined-undo]');
      await spin();
      expect(calledOn(world, 'POST /v1/agendas/:id/unmerge')[0]?.params).toEqual({ id: 'A7' });
      expect(root.querySelector('[data-joined-items]')).toBeNull();
      expect(root.querySelector('[data-asks-empty]')?.textContent).toBe('Nothing is done yet.');
    });

    it('says why an Undo was not taken, and the line stays', async () => {
      const { root, world } = await drawJoined([line(7, { into: undefined, why: undefined })]);
      world.daemon.routes = {
        ...world.daemon.routes,
        'POST /v1/agendas/:id/unmerge': () => Object.assign(new Error('It was written since.'), { status: 409 }),
      };
      await click(root, '[data-inbox-filter="done"]');
      await spin();
      await click(root, '[data-joined-items] .fy-ask-row__open');
      await click(root, '[data-joined-undo]');
      await spin();
      const said = root.querySelector('[data-joined-item="A7"]');
      expect(said?.textContent).toContain('joined into another item by Zeus. Undo until');
      expect(said?.querySelector('[role="alert"]')?.textContent).toContain('It was written since.');
    });
  });

  it('says “All done” on a clear screen, a different sentence for each empty filter', async () => {
    const { root } = await draw({ open: [] });
    expect(root.querySelector('[data-asks-empty]')?.textContent).toBe('All done. Nothing needs an answer.');
    expect(root.querySelector('[data-empty-ferret]')?.getAttribute('data-empty-ferret')).toBe('cheer');
    await click(root, '[data-inbox-filter="updates"]');
    expect(root.querySelector('[data-asks-empty]')?.textContent).toBe('All done. No updates.');
    expect(root.querySelector('[data-empty-ferret]')?.getAttribute('data-empty-ferret')).toBe('sit');
    await mounted?.unmount();
    // An open Request waits on the owner beside this empty Inbox: no ferret cheers.
    const waiting = await draw({ open: [row(2, { type: 'input', request: 'own' })] });
    expect(waiting.root.querySelector('[data-asks-empty]')).not.toBeNull();
    expect(waiting.root.querySelector('[data-empty-ferret]')).toBeNull();
    // And it does not say "All done" either: only that the agenda holds nothing more.
    expect(waiting.root.querySelector('[data-asks-empty]')?.textContent).toBe('Nothing else needs an answer.');
  });

  describe('a move the owner picked', () => {
    const ACT = 'POST /v1/ferrets/:ferretId/agenda';
    const card = (n: number, over: Partial<AskRow> = {}) =>
      row(n, {
        title: 'Where should Fern go?',
        type: 'choice',
        raisedBy: 'daemon',
        raiser: 'warden',
        from: undefined,
        about: { kind: 'ferret', ref: 'f1' },
        urgency: 2,
        ...over,
      });
    const pick = (choice: string) =>
      ({
        route: 'act',
        body: { action: 'resolve', id: 'A4', response: { kind: 'multiple-choice', choice } },
      }) as const;
    /** The question among two others, picked; the machine answers when the test says so. */
    const picked = async (
      choice: string,
      lists: PlacesLists = { open: [row(6, { urgency: 2 }), card(4), row(3)] },
      over: Partial<AskRow> = {},
      ferrets = [{ id: 'f1', name: 'fern' }],
    ) => {
      let yes: (answer: unknown) => void = () => undefined;
      let no: (failure: unknown) => void = () => undefined;
      const setup = (world: ReturnType<typeof placesWorld>) => {
        world.daemon.routes = {
          ...world.daemon.routes,
          [ACT]: () =>
            new Promise((resolve, reject) => {
              yes = resolve;
              no = reject;
            }),
        };
      };
      const drawn = await draw(lists, setup, undefined, ferrets);
      await drawn.table.answers.post(DAEMON as never, card(4, over), pick(choice));
      await spin();
      const ended = async (end: () => void) => {
        await interact(end);
        await spin();
      };
      return {
        ...drawn,
        lists,
        yes: async () => await ended(() => yes({ ok: true })),
        no: async (message: string) =>
          await ended(() => no(Object.assign(new Error(message), { status: 409, code: 'source_refused' }))),
      };
    };
    const moving = (root: ParentNode) => root.querySelector('[data-moving]');
    const empty = (root: ParentNode) => root.querySelector('[data-asks-empty]')?.textContent;

    it('stays in the place of its question with nothing to press, in no count, until the computer has answered', async () => {
      const { root, yes } = await picked('spare-login');
      expect(titles(root, 'inbox')).toEqual(['Ask 6', 'Moving Fern to spare-login…', 'Ask 3']);
      expect(moving(root)?.querySelector('button')).toBeNull();
      expect(root.querySelector('[data-inbox-filter="needs"]')?.textContent).toBe('Needs you 2');
      await yes();
      expect(titles(root, 'inbox')[1]).toBe('Your pick is taken: Fern goes to spare-login.');
    });

    it('never says an id for the name: while the list of ferrets has not named it, it is this ferret', async () => {
      const { root, yes } = await picked('spare-login', { open: [card(4)] }, {}, []);
      expect(titles(root, 'inbox')).toEqual(['Moving this ferret to spare-login…']);
      await yes();
      expect(titles(root, 'inbox')).toEqual(['Your pick is taken: this ferret goes to spare-login.']);
    });

    it('never stands under “All done”: not while it is made, and not when it was just made', async () => {
      const lists: PlacesLists = { open: [card(4)] };
      const { root, yes } = await picked('spare-login', lists);
      expect(moving(root)).not.toBeNull();
      expect(empty(root)).toBeUndefined();
      lists.open = [];
      await yes();
      expect(moving(root)).not.toBeNull();
      expect(empty(root)).toBeUndefined();
    });

    it('goes at once for a new question about the same ferret, and comes back as its question with the reason when it is refused', async () => {
      const lists: PlacesLists = { open: [card(4)] };
      const { root, yes, world } = await picked('spare-login', lists);
      lists.open = [card(7, { title: 'Fern did not start there. Where now?' })];
      await yes();
      await interact(() => world.changed());
      await interact(() => clock.advance(1_000));
      await spin();
      expect(titles(root, 'inbox')).toEqual(['Fern did not start there. Where now?']);
      await mounted?.unmount();
      const refused = await picked('spare-login');
      await refused.no('That login is full.');
      expect(moving(refused.root)).toBeNull();
      expect(titles(refused.root, 'inbox')).toContain('Where should Fern go?');
      expect(refused.root.textContent).toContain('That login is full.');
    });

    it('stands there too when the question was put off and is answered from Later', async () => {
      const later = { waiting: 'snoozed', snoozedUntil: '2099-01-01T10:00:00.000Z' } as const;
      const { root } = await picked('spare-login', { open: [card(4, later)] }, later);
      expect(titles(root, 'inbox')).toEqual([expect.stringMatching(/^Moving .+ to spare-login…$/u)]);
      expect(empty(root)).toBeUndefined();
    });

    it('picked on two devices, the later one is told what counted', async () => {
      const lists: PlacesLists = { open: [card(4)] };
      const { root, no, world } = await picked('spare-login', lists);
      lists.open = [];
      world.daemon.asks.A4 = full(4, {
        ...card(4),
        state: 'answered',
        answer: { effect: 'choose', choice: 'third-login' },
        answeredBy: 'device:phone',
      } as never);
      await no('that ask is closed');
      await interact(() => world.changed());
      await interact(() => clock.advance(1_000));
      await spin();
      expect(root.querySelector('[data-refused-answer="A4"]')?.textContent).toContain(
        'Your answer to “Where should Fern go?” was not taken. Fern goes to third-login, picked on another device.',
      );
      expect(moving(root)).toBeNull();
    });

    it('a pick that moves nothing leaves at the press, as every other answer does', async () => {
      const { root } = await picked('Leave it here');
      expect(moving(root)).toBeNull();
      expect(titles(root, 'inbox')).toEqual(['Ask 6', 'Ask 3']);
    });
  });

  it('says under “All done” what is put off, with the press that shows it', async () => {
    const { root } = await draw({ open: [row(5, { waiting: 'snoozed', snoozedUntil: '2099-01-01T10:00:00.000Z' })] });
    expect(root.querySelector('[data-asks-empty]')?.textContent).toBe('All done. Nothing needs an answer.');
    expect(root.querySelector('[data-put-off]')?.textContent).toMatch(/^1 is put off\. It comes back at .*\.Show it$/u);
    await click(root, '[data-put-off-show]');
    expect(titles(root, 'inbox')).toEqual(['Ask 5']);
    expect(root.querySelector('[data-put-off]')).toBeNull();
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
      mounted = await mountShell(<PlacesPage onOpen={nothing} onOpenCard={nothing} runtime={table.runtime} />);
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

  it('has no button on an approval with a card of its own: a press opens the page and sends nothing', async () => {
    const { root, world, opened } = await draw({
      open: [
        row(1, {
          title: 'Approve 3 commands in app',
          type: 'permission',
          raiser: 'mcp',
          raisedBy: 'daemon',
          from: 'ferret-1',
        }),
      ],
    });
    expect(root.querySelector('[data-ask="A1"] [data-row-answer]')).toBeNull();
    await click(root, '[data-ask="A1"] .fy-ask-row__open');
    expect(opened.asks).toEqual(['ferret-1/A1']);
    expect(world.daemon.asked.filter(each => each.route.startsWith('POST'))).toEqual([]);
    expect(root.querySelector('[data-ask="A1"]')).not.toBeNull();
  });

  it('answers in place with ONE tap: the agenda’s one answer path is called once, however often the button is pressed', async () => {
    const { root, world } = await draw({ open: OPEN });
    await click(root, '[data-inbox-filter="updates"]');
    const button = root.querySelector<HTMLElement>('[data-ask="A4"] [data-row-answer]');
    expect(button?.textContent).toBe('Got it');
    await interact(() => {
      button?.click();
      button?.click();
    });
    await spin();
    expect(calledOn(world, 'POST /v1/ferrets/:ferretId/agenda')).toHaveLength(1);
    expect(calledOn(world, 'POST /v1/ferrets/:ferretId/agenda')[0]?.body).toMatchObject({
      action: 'resolve',
      id: 'A4',
    });
    // It leaves the list at once.
    expect(titles(root, 'inbox')).not.toContain('Release went out');
  });

  it('puts the row back with the machine’s own words when the answer is refused', async () => {
    const { root } = await draw({ open: OPEN }, world => {
      world.daemon.answer = { status: 409, message: 'The ask changed.' };
    });
    await click(root, '[data-inbox-filter="updates"]');
    await click(root, '[data-ask="A4"] [data-row-answer]');
    expect(root.querySelector('[data-row-refused]')?.textContent).toBe('The ask changed.');
    expect(titles(root, 'inbox')).toContain('Release went out');
  });

  it('gives no answer on a held row, which is read-only until the machine has answered', async () => {
    const world = placesWorld({ open: OPEN });
    await draw({ open: OPEN }, () => undefined, world);
    await mounted?.unmount();
    world.daemon.hang = true;
    const { root } = await draw({ open: OPEN }, () => undefined, world);
    expect(root.querySelector('[data-asks-held]')).not.toBeNull();
    expect(titles(root, 'inbox')).toContain('Approve the spec');
    expect(root.querySelector('[data-row-answer]')).toBeNull();
  });

  it('shows each row’s topic as a chip that opens the topic, and no chip for a row on no known topic', async () => {
    const topic = row(40, { type: 'topic', title: 'Phone file speed', from: 'lead' });
    const { root, opened } = await draw({ open: OPEN, topics: [topic] }, world => {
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
    // Beside its ferret's chat, never on a page by itself.
    expect(here()).toEndWith('/ferrets/lead/chat?topic=A40');
    expect(opened.asks).toEqual([]);
  });

  it('leaves the topic out of the quiet line when it is the item’s own title, and still reaches it from the row’s menu', async () => {
    const topic = row(40, { type: 'topic', title: 'Approve the spec', from: 'lead' });
    const { root, opened } = await draw({ open: OPEN, topics: [topic] }, world => {
      world.daemon.routes = {
        'GET /v1/topics/:id': init => ({ id: init.params?.id, agendas: [{ id: 'A1', state: 'open' }] }),
      };
    });
    // A1 is titled "Approve the spec" too: the row would say it twice.
    expect(root.querySelector('[data-ask="A1"] [data-topic-chip]')).toBeNull();
    await click(root, '[data-ask="A1"] [data-row-more]');
    await click(document, '[data-menu-key="topic"]');
    expect(here()).toEndWith('/ferrets/lead/chat?topic=A40');
    expect(opened.asks).toEqual([]);
  });

  it('says only "Open topic" in the menu of a row that has a topic (the row says its name), and nowhere else', async () => {
    const topic = row(40, { type: 'topic', title: 'Phone file speed', from: 'lead' });
    const { root } = await draw({ open: OPEN, topics: [topic] }, world => {
      world.daemon.routes = {
        'GET /v1/topics/:id': init => ({ id: init.params?.id, agendas: [{ id: 'A1', state: 'open' }] }),
      };
    });
    await click(root, '[data-ask="A1"] [data-row-more]');
    expect(document.querySelector('[data-menu-key="topic"]')?.textContent).toBe('Open topic');
    await click(document, '[data-menu-key="open"]');
    await click(root, '[data-ask="A6"] [data-row-more]');
    expect(document.querySelector('[data-menu-key="topic"]')).toBeNull();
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
    await typeInto(await searchBox(root), text);
    await interact(() => clock.advance(DEBOUNCE_PASSES_MS));
    await spin();
  };

  it('replaces the list with the daemon’s answer, one debounced request, and opens a result', async () => {
    let calls = 0;
    const { root, opened, world } = await draw({ open: OPEN }, world => {
      world.daemon.routes = {
        'GET /v1/search': () => {
          calls += 1;
          return answer([hit('A9'), hit('A10')]);
        },
      };
    });
    await typeInto(await searchBox(root), 'sp');
    await typeInto(await searchBox(root), 'spec');
    await interact(() => clock.advance(DEBOUNCE_PASSES_MS));
    await spin();
    expect(calls).toBe(1);
    expect(calledOn(world, 'GET /v1/search')[0]?.query).toMatchObject({ q: 'spec', v: '2', kind: 'ask' });
    expect(
      [...root.querySelectorAll('[data-search-results] .fy-ask-row__title')].map(each => each.textContent),
    ).toEqual(['Result A9', 'Result A10']);
    expect(root.querySelector('[data-place-body="inbox"]')).toBeNull();
    await click(root, '[data-hit="ask:A9"] button');
    expect(opened.asks).toEqual(['ferret-1/A9']);
    expect(opened.cards).toEqual([]);
  });

  it('finds a topic that has no open item (the list of topics is gone), and opens it', async () => {
    const { root, opened, world } = await draw({ open: OPEN }, world => {
      world.daemon.routes = {
        'GET /v1/search': () => answer([hit('A40', { title: 'Phone file speed', ferret: 'lead' })]),
      };
    });
    await search(root, 'phone');
    expect(calledOn(world, 'GET /v1/search')[0]?.query).toMatchObject({ q: 'phone' });
    expect(
      [...root.querySelectorAll('[data-search-results] .fy-ask-row__title')].map(each => each.textContent),
    ).toEqual(['Phone file speed']);
    await click(root, '[data-hit="ask:A40"] button');
    expect(opened.asks).toEqual(['lead/A40']);
  });

  it('a topic the search finds opens beside its ferret’s chat', async () => {
    const topic = row(40, { type: 'topic', title: 'Phone file speed', from: 'lead' });
    const { root, opened } = await draw({ open: OPEN, topics: [topic] }, world => {
      world.daemon.routes = {
        'GET /v1/topics/:id': init => ({ id: init.params?.id, agendas: [] }),
        'GET /v1/search': () => answer([hit('A40', { title: 'Phone file speed', ferret: 'lead' })]),
      };
    });
    await search(root, 'phone');
    await click(root, '[data-hit="ask:A40"] button');
    expect(here()).toEndWith('/ferrets/lead/chat?topic=A40');
    expect(opened.asks).toEqual([]);
  });

  it('finds an archived topic once the closed filter is on, and opens it', async () => {
    const { root, opened, world } = await draw({ open: OPEN }, world => {
      world.daemon.routes = {
        'GET /v1/search': init =>
          init.query?.state === 'closed'
            ? answer([hit('A41', { title: 'Garden path', ferret: 'lead', state: 'closed', standing: 'closed' })])
            : answer([]),
      };
    });
    await search(root, 'garden');
    await click(root, '[data-search-filter="state:closed"]');
    await interact(() => clock.advance(DEBOUNCE_PASSES_MS));
    await spin();
    expect(calledOn(world, 'GET /v1/search').at(-1)?.query).toMatchObject({ q: 'garden', state: 'closed' });
    expect(
      [...root.querySelectorAll('[data-search-results] .fy-ask-row__title')].map(each => each.textContent),
    ).toEqual(['Garden path']);
    await click(root, '[data-hit="ask:A41"] button');
    expect(opened.asks).toEqual(['lead/A41']);
  });

  it('narrows by state and topic (agendas only), and brings the list back when the box is emptied', async () => {
    const { root, world } = await draw(
      { open: OPEN, topics: [row(40, { type: 'topic', title: 'Phone file speed' })] },
      world => {
        world.daemon.routes = {
          'GET /v1/topics/:id': () => ({ id: 'A40', agendas: [] }),
          'GET /v1/search': () => answer([hit('A9')]),
        };
      },
    );
    await search(root, 'spec');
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
      kind: 'ask',
      state: 'closed',
      topic: 'A40',
    });
    await typeInto(await searchBox(root), '');
    expect(root.querySelector('[data-search-results]')).toBeNull();
    expect(root.querySelector('[data-place-body="inbox"]')).not.toBeNull();
  });

  it('shows “Show more” for the daemon’s `more`, and a machine that cannot search says so', async () => {
    const { root, world } = await draw({ open: OPEN }, world => {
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
    const old = await draw({ open: OPEN }, world => {
      world.daemon.routes = { 'GET /v1/search': () => Object.assign(new Error('no route'), { status: 404 }) };
    });
    await search(old.root, 'spec');
    expect(old.root.querySelector('[data-search-unavailable]')).not.toBeNull();
  });

  it('holds the box at the daemon’s 200 characters, so a long paste is never a refusal', async () => {
    const { root, world } = await draw({ open: OPEN }, world => {
      world.daemon.routes = { 'GET /v1/search': () => answer([hit('A9')]) };
    });
    const input = await searchBox(root);
    expect(input.maxLength).toBe(200);
    // A device that lets 201 characters through still never sends more than the daemon takes.
    await search(root, 'x'.repeat(201));
    expect(String(calledOn(world, 'GET /v1/search')[0]?.query?.q)).toHaveLength(200);
  });

  it('tells a machine that cannot search to update only for a missing route, and shows any other 400 as the daemon said it', async () => {
    const { root } = await draw({ open: OPEN }, world => {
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
    const older = await draw({ open: OPEN }, world => {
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

  it('offers “Show more” on the Inbox once the idle walk is spent, and a tap reads one more page', async () => {
    const world = placesWorld();
    long(world);
    const { root } = await draw({}, () => undefined, world);
    const before = calledOn(world, 'GET /v1/agenda/asks').length;
    await click(root, '[data-asks-more]');
    expect(calledOn(world, 'GET /v1/agenda/asks').length).toBe(before + 1);
    await mounted?.unmount();
  });

  it('says it could not reach the machine, on a place that has nothing', async () => {
    const { root } = await draw({ open: OPEN }, world => {
      world.daemon.refuse = 500;
    });
    expect(root.querySelector('[data-asks-failed]')?.textContent).toBe('Couldn’t reach this machine.');
  });

  it('says a search did not go through, or matched nothing', async () => {
    const { root } = await draw({ open: OPEN }, world => {
      world.daemon.routes = { 'GET /v1/search': () => Object.assign(new Error('boom'), { status: 500 }) };
    });
    await typeInto(await searchBox(root), 'spec');
    await interact(() => clock.advance(DEBOUNCE_PASSES_MS));
    await spin();
    expect(root.querySelector('[data-search-failed]')).not.toBeNull();
    await mounted?.unmount();
    const none = await draw({ open: OPEN }, world => {
      world.daemon.routes = { 'GET /v1/search': () => ({ hits: [], total: 0, indexed: { cards: 0, asks: 0 } }) };
    });
    await typeInto(await searchBox(none.root), 'spec');
    await interact(() => clock.advance(DEBOUNCE_PASSES_MS));
    await spin();
    expect(none.root.querySelector('[data-search-empty]')?.textContent).toBe('Nothing matches.');
  });

  it('still draws when the browser refuses its storage', async () => {
    const saved = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get: () => {
        throw new Error('blocked');
      },
    });
    try {
      const { root } = await draw({ open: OPEN });
      expect(titles(root, 'inbox')).toContain('Approve the spec');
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
  /** A2 is a got-it too: for the tests that press two buttons (a choice has none). */
  const twoGotIts = (): Record<string, Round> => ({ ...rounds(), A2: { etag: 'A2.v1', action: { type: 'got-it' } } });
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

  it('offers Got it for a got-it, and no button for a choice or a form (more than one answer: a press opens it)', async () => {
    const { root } = await draw({ open: AGENDAS, topics: [TOPIC] }, serve);
    expect(root.querySelector('[data-ask="A1"] [data-row-answer]')?.textContent).toBe('Got it');
    expect(root.querySelector('[data-ask="A2"] [data-row-answer]')).toBeNull();
    expect(root.querySelector('[data-ask="A3"] [data-row-answer]')).toBeNull();
  });

  it('has no button on a plan of the Board: a press opens the item and sends no answer', async () => {
    const plan = row(2, { type: 'agenda', title: 'Approve the plan: Seed list', raiser: 'board', raisedBy: 'daemon' });
    const { root, world, opened } = await draw({ open: [plan], topics: [TOPIC] }, serve);
    expect(root.querySelector('[data-ask="A2"] [data-row-answer]')).toBeNull();
    await click(root, '[data-ask="A2"] .fy-ask-row__open');
    expect(opened.asks).toEqual(['ferret-1/A2']);
    expect(calledOn(world, 'POST /v1/agendas/:id/answer')).toHaveLength(0);
    expect(root.querySelector('[data-ask="A2"]')).not.toBeNull();
  });

  it('has no button on a to-do or a form: a press opens the item and sends no answer; a Got it item keeps its button', async () => {
    const now = {
      A1: { etag: 'A1.v1', action: { type: 'got-it' }, page: { type: 'todo' } },
      A2: { etag: 'A2.v1', action: { type: 'got-it' }, page: { type: 'got-it' } },
      A3: { etag: 'A3.v1', action: { type: 'form' }, page: { type: 'form' } },
    };
    const { root, world, opened } = await draw({ open: AGENDAS, topics: [TOPIC] }, world => serve(world, now));
    expect(root.querySelector('[data-ask="A1"] [data-row-answer]')).toBeNull();
    expect(root.querySelector('[data-ask="A2"] [data-row-answer]')?.textContent).toBe('Got it');
    expect(root.querySelector('[data-ask="A3"] [data-row-answer]')).toBeNull();
    await click(root, '[data-ask="A1"] .fy-ask-row__open');
    await click(root, '[data-ask="A3"] .fy-ask-row__open');
    expect(opened.asks).toEqual(['ferret-1/A1', 'ferret-1/A3']);
    expect(calledOn(world, 'POST /v1/agendas/:id/answer')).toHaveLength(0);
    expect(root.querySelector('[data-ask="A1"]')).not.toBeNull();
  });

  it('draws the button’s slot only where there is a button, so a row with none has its words at full width', async () => {
    const { root } = await draw(
      { open: [...AGENDAS, row(4, { type: 'agenda', title: 'On no topic' })], topics: [TOPIC] },
      serve,
    );
    expect(root.querySelector('[data-ask="A1"] [data-row-slot] [data-row-answer]')).not.toBeNull();
    expect(root.querySelector('[data-ask="A3"] [data-row-slot]')).toBeNull();
    expect(root.querySelector('[data-ask="A4"] [data-row-slot]')).toBeNull();
  });

  it('holds no slot on a Done row, where nothing can be answered', async () => {
    const { root } = await draw({ closed: [row(6, { type: 'agenda', title: 'Old', state: 'answered' })] }, serve);
    await click(root, '[data-inbox-filter="done"]');
    expect(titles(root, 'inbox')).toEqual(['Old']);
    expect(root.querySelector('[data-ask="A6"] [data-row-slot]')).toBeNull();
  });

  it('replies once on a tap, with the etag of the read that drew the button, and the row leaves', async () => {
    const lists = { open: [...AGENDAS] as AskRow[], topics: [TOPIC] };
    const { root, world } = await draw(lists, serve);
    const answer = world.daemon.routes?.['POST /v1/agendas/:id/answer'];
    world.daemon.routes = {
      ...world.daemon.routes,
      'POST /v1/agendas/:id/answer': init => {
        lists.open = lists.open.filter(each => each.id !== init.params?.id);
        return answer?.(init);
      },
    };
    const button = root.querySelector<HTMLElement>('[data-ask="A1"] [data-row-answer]');
    await interact(() => {
      button?.click();
      button?.click();
    });
    await spin();
    const posts = calledOn(world, 'POST /v1/agendas/:id/answer');
    expect(posts).toHaveLength(1);
    expect(posts[0]?.body).toMatchObject({ etag: 'A1.v1', reply: { type: 'got-it' } });
    expect(titles(root, 'inbox')).not.toContain('Approve the spec');
  });

  it('is gone in the frame of the tap, while the machine still thinks, and stays gone', async () => {
    let open!: () => void;
    const held = new Promise<void>(resolve => {
      open = resolve;
    });
    const { root } = await draw({ open: AGENDAS, topics: [TOPIC] }, world => {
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
    const { root, world } = await draw({ open: [row(1, { type: 'permission' }), row(2, { type: 'permission' })] });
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
      const { root } = await draw({ open: AGENDAS, topics: [TOPIC] }, world => {
        serve(world, twoGotIts());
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
    const { root, table } = await draw({ open: AGENDAS, topics: [TOPIC] }, world => {
      serve(world, twoGotIts());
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
    const now = twoGotIts();
    const { root, world } = await draw({ open: AGENDAS, topics: [TOPIC] }, world => serve(world, now));
    expect(root.querySelector('[data-ask="A1"] [data-row-answer]')?.textContent).toBe('Got it');
    // The writer rewrote the round after the row was drawn: now a choice whose default is to merge.
    now.A1 = { etag: 'A1.v2', action: { type: 'choice', recommended: 'merge-now' } };
    await click(root, '[data-ask="A1"] [data-row-answer]');
    // Sent under the etag of the round he saw, so the machine refuses it.
    expect(calledOn(world, 'POST /v1/agendas/:id/answer')[0]?.body).toMatchObject({ etag: 'A1.v1' });
    expect(root.querySelector('[data-ask="A1"] [data-row-refused]')?.textContent).toBe(
      'Your answer did not count: this changed in the meantime. Look at it again.',
    );
    // The row is back, and with a choice there is more than one answer: no button, a press opens it.
    expect(titles(root, 'inbox')).toContain('Approve the spec');
    expect(root.querySelector('[data-ask="A1"] [data-row-answer]')).toBeNull();
  });

  it('puts the row back with the machine’s words when the reply is refused', async () => {
    const { root } = await draw({ open: AGENDAS, topics: [TOPIC] }, world => {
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
