/** THE LIST OF TOPICS (`/topics`): what it reads, what a row says and opens, and what it says when there is nothing or no answer. */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount } from '@ferretry/app/testing';
import { TopicsPage } from '../../../app/features/topics-page.tsx';
import { readTopics } from '../../../app/lib/topic-list.ts';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const NOW = Date.parse('2026-01-02T12:00:00.000Z');
const row = (n: number, over: Record<string, unknown> = {}) => ({
  id: `A${n}`,
  title: `Topic ${n}`,
  at: '2026-01-02T09:00:00.000Z',
  ...over,
});

/** A machine that answers the list with `pages` in turn (a cursor is the number of the page), or refuses. */
const machine = (pages: readonly (readonly unknown[])[], refuse = false) => {
  const asked: Record<string, string>[] = [];
  const world = {
    pages,
    refuse,
    asked,
    cards: undefined as unknown,
    archived: [] as unknown[],
    archivedMore: false,
    archivedReads: [] as string[],
    posts: [] as string[],
    closeAnswer: true,
    openAnswer: true,
    failPost: false,
    listeners: [] as ((...args: never[]) => void)[],
    ferrets: [{ id: 'zoe-1', name: 'zoe' }] as unknown[],
  };
  const client = {
    call: async (
      route: string,
      init?: { readonly query?: Record<string, string>; readonly params?: Record<string, string> },
    ) => {
      if (route === 'GET /v1/topic-overview') {
        if (world.refuse) throw Object.assign(new Error('busy'), { status: 503 });
        if (world.cards !== undefined) return world.cards;
        throw Object.assign(new Error('no such address'), { status: 404 });
      }
      if (route === 'POST /v1/topics/:id/close' || route === 'POST /v1/topics/:id/open') {
        world.posts.push(
          `${route.endsWith('close') ? 'close' : 'open'} ${(init as { params?: { id?: string } } | undefined)?.params?.id}`,
        );
        if (world.failPost) throw Object.assign(new Error('busy'), { status: 503 });
        return route.endsWith('close') ? { closed: world.closeAnswer } : { opened: world.openAnswer };
      }
      if (route === 'GET /v1/topics' && init?.query?.state === 'archived') {
        const cursor = init.query.cursor;
        world.archivedReads.push(cursor ?? 'first');
        if (cursor !== undefined) return { rows: [], next: null };
        return { rows: world.archived, next: world.archivedMore ? 'more' : null };
      }
      if (route === 'GET /v1/ferrets') return { ferrets: world.ferrets };
      if (route !== 'GET /v1/topics') throw new Error(`not asked for here: ${route}`);
      asked.push({ ...init?.query });
      if (world.refuse) throw Object.assign(new Error('busy'), { status: 503 });
      const at = Number(init?.query?.cursor ?? 0);
      return { rows: world.pages[at] ?? [], next: at + 1 < world.pages.length ? String(at + 1) : null };
    },
    subscribe: (_event: unknown, listener: (...args: never[]) => void) => {
      world.listeners.push(listener);
      return () => undefined;
    },
  };
  return { world, client };
};

const draw = async (
  client: ReturnType<typeof machine>['client'],
  onOpen: (topic: string) => void = () => undefined,
) => {
  mounted = await mount(<TopicsPage now={NOW} onOpen={onOpen} runtime={{ client, daemon: 'd' }} />);
  await interact(() => undefined);
  return mounted.container as HTMLElement;
};

describe('the read', () => {
  it('walks every page and holds a topic that moved between two pages once', async () => {
    const { client, world } = machine([
      [row(1), row(2)],
      [row(2, { title: 'Topic 2, moved' }), row(3)],
    ]);
    const list = await readTopics(client);
    expect(list.rows.map(each => each.title)).toEqual(['Topic 1', 'Topic 2, moved', 'Topic 3']);
    expect(list.cut).toBe(false);
    expect(world.asked).toEqual([{ limit: '100' }, { limit: '100', cursor: '1' }]);
  });

  it('stops after ten pages and says that it is cut', async () => {
    const { client, world } = machine(Array.from({ length: 12 }, (_, at) => [row(at + 1)]));
    const list = await readTopics(client);
    expect(list.rows).toHaveLength(10);
    expect(list.cut).toBe(true);
    expect(world.asked).toHaveLength(10);
  });
});

describe('the page', () => {
  it('shows each topic with its words and when it moved, and a row opens its topic', async () => {
    const opened: string[] = [];
    const { client } = machine([[row(4, { summary: 'Six people, one lake.' }), row(5, { summary: 'Topic 5' })]]);
    const root = await draw(client, topic => opened.push(topic));
    const rows = [...root.querySelectorAll<HTMLButtonElement>('[data-topic-row]')];
    expect(rows.map(each => [...each.children].map(part => part.textContent))).toEqual([
      ['', 'Topic 4#T4A topic. Where it stands: Open.', 'started 3 h ago'],
      ['', 'Topic 5#T5A topic. Where it stands: Open.', 'started 3 h ago'],
    ]);
    await interact(() => rows[1]?.click());
    expect(opened).toEqual(['A5']);
  });

  it('says so when no topic is open', async () => {
    const root = await draw(machine([[]]).client);
    expect(root.querySelector('[role="status"]')?.textContent).toContain('No topic is open.');
    expect(root.querySelector('[data-topic-row]')).toBeNull();
  });

  it('says when it could not be read, and reads again on a press', async () => {
    const { client, world } = machine([[row(6)]], true);
    const root = await draw(client);
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('The topics could not be read.');
    world.refuse = false;
    await interact(() => root.querySelector<HTMLButtonElement>('[role="alert"] button')?.click());
    expect(root.querySelector('[role="alert"]')).toBeNull();
    expect(root.querySelector('[data-topic-row="A6"]')).not.toBeNull();
  });

  it('says when more topics are open than it shows', async () => {
    const root = await draw(machine(Array.from({ length: 12 }, (_, at) => [row(at + 1)])).client);
    expect(root.textContent).toContain('More topics are open than are shown here.');
  });
});

const card = (n: number, over: Record<string, unknown> = {}) => ({
  id: `A${n}`,
  title: `Topic ${n}`,
  line: { text: `Topic ${n} stands here.`, kind: 'status' },
  waiting: 0,
  decisions: 0,
  changedAt: '2026-01-02T11:48:00.000Z',
  lead: null,
  ...over,
});
const cardsOf = (cards: readonly unknown[], over: Record<string, unknown> = {}) => ({
  cards,
  more: false,
  total: cards.length,
  asOf: '2026-01-02T12:00:00.000Z',
  ...over,
});

describe('the cards', () => {
  it('draws a card for each topic in the order given, and a card opens its topic', async () => {
    const opened: string[] = [];
    const { client, world } = machine([[]]);
    world.cards = cardsOf([
      card(7, { waiting: 2, decisions: 4, lead: { id: 'zoe-1' } }),
      card(8, { waiting: 1 }),
      card(9, { line: { text: 'The lake is the plan.', kind: 'premise' } }),
    ]);
    const root = await draw(client, topic => opened.push(topic));
    const cards = [...root.querySelectorAll<HTMLButtonElement>('[data-topic-card]')];
    expect(cards.map(each => each.getAttribute('data-topic-card'))).toEqual(['A7', 'A8', 'A9']);
    expect(cards[0]?.textContent).toContain('#T7');
    expect(cards[0]?.querySelector('[data-card-waits]')?.textContent).toContain('2 wait for you');
    expect(cards[1]?.querySelector('[data-card-waits]')?.textContent).toContain('1 waits for you');
    expect(cards[0]?.textContent).toContain('4 decisions');
    expect(cards[0]?.textContent).toContain('Changed 12 min ago');
    expect(cards[0]?.textContent).toContain('Zoe');
    expect(cards[0]?.hasAttribute('data-waiting')).toBe(true);
    expect(cards[2]?.hasAttribute('data-waiting')).toBe(false);
    expect(cards[2]?.querySelector('[data-line="premise"]')?.textContent).toBe('The lake is the plan.');
    await interact(() => cards[1]?.click());
    expect(opened).toEqual(['A8']);
  });

  it('gives a lead that started after the first read its name when the page reads again', async () => {
    const { client, world } = machine([[]]);
    world.ferrets = [{ id: 'zoe-1', name: 'zoe' }];
    world.cards = cardsOf([card(5, { lead: { id: 'kai-2' } })]);
    const root = await draw(client);
    expect(root.querySelector('[data-topic-card="A5"]')?.textContent).not.toContain('Kai');
    // A minute later a ferret has started and leads the topic; the daemon says something changed.
    world.ferrets = [
      { id: 'zoe-1', name: 'zoe' },
      { id: 'kai-2', name: 'kai' },
    ];
    const real = Date.now;
    Date.now = () => real() + 120_000;
    try {
      await interact(() => {
        for (const listener of world.listeners) listener();
      });
      await interact(() => undefined);
      await interact(() => undefined);
    } finally {
      Date.now = real;
    }
    expect(root.querySelector('[data-topic-card="A5"]')?.textContent).toContain('Kai');
  });

  it('says nothing for a zero and never shows the raw id of a lead it does not know', async () => {
    const { client, world } = machine([[]]);
    world.cards = cardsOf([card(3, { lead: { id: 'gone-9' } })]);
    const root = await draw(client);
    const text = root.querySelector('[data-topic-card="A3"]')?.textContent ?? '';
    expect(text).not.toContain('wait');
    expect(text).not.toContain('decision');
    expect(text).not.toContain('gone-9');
    expect(root.querySelector('[data-card-waits]')).toBeNull();
  });

  it('says the true number in the head and the cut sentence when more are open', async () => {
    const { client, world } = machine([[]]);
    world.cards = cardsOf([card(1)], { more: true, total: 350 });
    const root = await draw(client);
    expect(root.querySelector('[data-topics-total]')?.textContent?.trim()).toBe('350');
    expect(root.textContent).toContain('More topics are open than are shown here.');
  });

  it('says so when no card is there, and a failed read is an error, never an empty list', async () => {
    const empty = machine([[]]);
    empty.world.cards = cardsOf([]);
    expect((await draw(empty.client)).querySelector('[role="status"]')?.textContent).toContain('No topic is open.');
    await mounted?.unmount();
    const failing = machine([[row(1)]], true);
    failing.world.cards = cardsOf([card(1)]);
    const root = await draw(failing.client);
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('The topics could not be read.');
    expect(root.querySelector('[data-topic-card]')).toBeNull();
  });
});

describe('closing a topic', () => {
  const press = async (root: HTMLElement, id: string) => {
    await interact(() => root.querySelector<HTMLButtonElement>(`[data-topic-more="${id}"]`)?.click());
    await interact(() => root.querySelector<HTMLButtonElement>(`[data-topic-close="${id}"]`)?.click());
    await interact(() => undefined);
  };

  it('closes from the "..." of a card without opening it, says what stays open, and Undo opens it again', async () => {
    const opened: string[] = [];
    const { client, world } = machine([[]]);
    world.cards = cardsOf([card(7, { waiting: 2 }), card(8)]);
    const root = await draw(client, topic => opened.push(topic));
    await press(root, 'A7');
    expect(world.posts).toEqual(['close A7']);
    expect(opened).toEqual([]);
    const line = root.querySelector('[data-topic-closing]');
    expect(line?.textContent).toContain('#T7 is closed. 2 questions stay open in the Inbox.');
    await interact(() => line?.querySelector<HTMLButtonElement>('button')?.click());
    await interact(() => undefined);
    expect(world.posts).toEqual(['close A7', 'open A7']);
    expect(root.querySelector('[data-topic-closing]')?.textContent).toContain('#T7 is open again.');
  });

  it('says nothing about questions when none wait', async () => {
    const { client, world } = machine([[]]);
    world.cards = cardsOf([card(8)]);
    const root = await draw(client);
    await press(root, 'A8');
    expect(root.querySelector('[data-topic-closing]')?.textContent).toContain('#T8 is closed.');
    expect(root.querySelector('[data-topic-closing]')?.textContent).not.toContain('question');
  });

  it('puts the line in the place of the closed card, in the same list, and says it to a screen reader', async () => {
    const { client, world } = machine([[]]);
    const all = [1, 2, 3, 4, 5].map(n => card(n, n === 3 ? { waiting: 1 } : {}));
    world.cards = cardsOf(all);
    const root = await draw(client);
    // The daemon's list no longer holds the closed card by the time the page reads again.
    world.cards = cardsOf(all.filter(each => each.id !== 'A3'));
    await press(root, 'A3');
    const items = [...root.querySelectorAll('.fy-topic-cards > li')];
    expect(items).toHaveLength(5);
    expect(items[2]?.hasAttribute('data-topic-closing')).toBe(true);
    expect(items[2]?.textContent).toContain('#T3 is closed. 1 question stays open in the Inbox.');
    expect(items.filter(each => each.hasAttribute('data-topic-closing'))).toHaveLength(1);
    expect(root.querySelector('[data-topic-spoken]')?.textContent).toBe(
      '#T3 is closed. 1 question stays open in the Inbox.',
    );
    expect(root.querySelector('[data-topic-spoken]')?.getAttribute('role')).toBe('status');
  });

  it('starts the ten seconds of Undo when the line is first SEEN, not before', async () => {
    const watching: { callback: IntersectionObserverCallback; disconnected: boolean }[] = [];
    const real = globalThis.IntersectionObserver;
    globalThis.IntersectionObserver = class {
      readonly watched = { callback: undefined as unknown as IntersectionObserverCallback, disconnected: false };
      constructor(callback: IntersectionObserverCallback) {
        this.watched.callback = callback;
        watching.push(this.watched);
      }
      observe(): void {}
      disconnect(): void {
        this.watched.disconnected = true;
      }
    } as never;
    try {
      const { client, world } = machine([[]]);
      world.cards = cardsOf([card(7), card(8)]);
      const root = await draw(client);
      world.cards = cardsOf([card(8)]);
      await press(root, 'A7');
      expect(watching).toHaveLength(1);
      expect(watching[0]?.disconnected).toBe(false);
      await interact(() =>
        watching[0]?.callback([{ isIntersecting: false } as IntersectionObserverEntry], {} as never),
      );
      expect(watching[0]?.disconnected).toBe(false);
      await interact(() => watching[0]?.callback([{ isIntersecting: true } as IntersectionObserverEntry], {} as never));
      expect(watching[0]?.disconnected).toBe(true);
    } finally {
      globalThis.IntersectionObserver = real;
    }
  });

  it('a close that is refused says so under the list: there is no closed card to stand in the place of', async () => {
    const { client, world } = machine([[]]);
    world.cards = cardsOf([card(8)]);
    world.failPost = true;
    const root = await draw(client);
    await press(root, 'A8');
    expect(root.querySelector('.fy-topic-cards > li[data-topic-closing]')).toBeNull();
    expect(root.querySelector('p[data-topic-closing]')?.textContent).toContain('could not be closed');
    // The screen reader hears it too, though the line stands under the list.
    expect(root.querySelector('[data-topic-spoken]')?.textContent).toContain('#T8 could not be closed. Try again.');
  });

  it('the last card closed leaves no list to stand in: the line is under the page', async () => {
    const { client, world } = machine([[]]);
    world.cards = cardsOf([card(8)]);
    const root = await draw(client);
    world.cards = cardsOf([]);
    await press(root, 'A8');
    expect(root.querySelector('.fy-topic-cards')).toBeNull();
    expect(root.querySelector('p[data-topic-closing]')?.textContent).toContain('#T8 is closed.');
  });

  it('says so when it was not open, and when the close failed', async () => {
    const { client, world } = machine([[]]);
    world.cards = cardsOf([card(8)]);
    const root = await draw(client);
    world.closeAnswer = false;
    await press(root, 'A8');
    expect(root.querySelector('[data-topic-closing]')?.textContent).toContain('#T8 was not open.');
    world.failPost = true;
    await press(root, 'A8');
    expect(root.querySelector('[data-topic-closing]')?.textContent).toContain('#T8 could not be closed. Try again.');
  });

  it('keeps the closed ones in a shut foot, and Open again says when it was not closed by the owner', async () => {
    const { client, world } = machine([[]]);
    world.cards = cardsOf([card(1)]);
    world.archived = [row(40), row(41)];
    const root = await draw(client);
    const head = root.querySelector<HTMLButtonElement>('.fy-topic-closed__head');
    expect(head?.textContent).toBe('Closed (2)');
    expect(root.querySelector('.fy-topic-closed')).toBeNull();
    await interact(() => head?.click());
    expect(root.querySelectorAll('.fy-topic-closed__item')).toHaveLength(2);
    world.openAnswer = false;
    const again = [...root.querySelectorAll<HTMLButtonElement>('.fy-topic-closed__item button')].find(
      each => each.textContent === 'Open again',
    );
    await interact(() => again?.click());
    await interact(() => undefined);
    expect(world.posts).toEqual(['open A40']);
    expect(root.querySelector('[data-topic-closing]')?.textContent).toContain('is already open.');
  });

  it('reads one page for the number while the foot is shut, and the whole list only when it is opened', async () => {
    const { client, world } = machine([[]]);
    world.cards = cardsOf([card(1)]);
    world.archived = [row(40), row(41)];
    world.archivedMore = true;
    const root = await draw(client);
    expect(root.querySelector('.fy-topic-closed__head')?.textContent).toBe('Closed (2+)');
    expect(world.archivedReads).toEqual(['first']);
    await interact(() => root.querySelector<HTMLButtonElement>('.fy-topic-closed__head')?.click());
    await interact(() => undefined);
    expect(world.archivedReads).toContain('more');
    expect(root.querySelectorAll('.fy-topic-closed__item')).toHaveLength(2);
  });

  it('has no foot while nothing is closed', async () => {
    const { client, world } = machine([[]]);
    world.cards = cardsOf([card(1)]);
    const root = await draw(client);
    expect(root.querySelector('[data-closed-topics]')).toBeNull();
  });
});
