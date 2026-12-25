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
  const world = { pages, refuse, asked };
  const client = {
    call: async (route: string, init?: { readonly query?: Record<string, string> }) => {
      if (route !== 'GET /v1/topics') throw new Error(`not asked for here: ${route}`);
      asked.push({ ...init?.query });
      if (world.refuse) throw Object.assign(new Error('busy'), { status: 503 });
      const at = Number(init?.query?.cursor ?? 0);
      return { rows: world.pages[at] ?? [], next: at + 1 < world.pages.length ? String(at + 1) : null };
    },
    subscribe: () => () => undefined,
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
      ['Topic 4', 'Six people, one lake.', 'Started 3 h ago'],
      ['Topic 5', 'Started 3 h ago'],
    ]);
    await interact(() => rows[1]?.click());
    expect(opened).toEqual(['A5']);
  });

  it('says so when no topic is open', async () => {
    const root = await draw(machine([[]]).client);
    expect(root.querySelector('[role="status"]')?.textContent).toBe('No topic is open.');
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
