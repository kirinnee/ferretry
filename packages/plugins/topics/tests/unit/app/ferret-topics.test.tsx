/** THE TOPIC TAB BESIDE A CHAT: whose topics it shows, when it opens one at once, the way to the others, and that it rests while hidden. */
import { afterEach, describe, expect, it } from 'bun:test';
import { announcePanelReveal, FerretWorkspace, showTopicHere } from '@ferretry/app';
import { ensureDom, interact, type Mounted, noteClientDaemon } from '@ferretry/app/testing';
import { WorkspaceInstancesProvider } from '@ferretry/app/testing/shell';
import type { PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { type ComponentProps, type FunctionComponent, useState } from 'react';
import { FerretTopics } from '../../../app/features/ferret-topics.tsx';
import { quietClient } from '../../../app/lib/quiet-client.ts';
import { readTopicsOf } from '../../../app/lib/topic-list.ts';
import { createFerretTopicPanel } from '../../../app/views/ferret-topic-panel.tsx';
import { click, mountShell, spin } from '../../support/app/topic-mount.tsx';
import { TopicShell } from '../../support/app/topic-shell.tsx';
import { DAEMON, topicRead, topicWorld } from '../../support/app/topic-world.ts';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  // The next test is a new visit of the page, not Back to this one.
  window.history.replaceState(null, '');
});

const NOW = Date.parse('2026-01-02T12:00:00.000Z');
const row = (n: number, over: Record<string, unknown> = {}) => ({
  id: `A${n}`,
  title: `Topic ${n}`,
  at: '2026-01-02T09:00:00.000Z',
  from: 'zoe',
  ...over,
});

/** A machine with these topics; every other read is the scripted topic world's. */
const machine = (open: readonly unknown[], archived: readonly unknown[] = []) => {
  const topics = topicWorld();
  const world = {
    open,
    archived,
    asked: [] as string[],
    refuse: false,
    refuseEarlier: false,
    pages: 1,
    cards: undefined as unknown,
    /** Topics joined into another: the number joined, the number it leads to. */
    joined: {} as Record<string, string>,
  };
  const client = {
    call: async (route: string, init?: { query?: Record<string, string>; params?: Record<string, string> }) => {
      const earlier = init?.query?.state === 'archived';
      world.asked.push(earlier ? `${route} archived` : route);
      if (route === 'GET /v1/tidy')
        return {
          lines: Object.entries(world.joined).map(([id, into], at) => ({
            id: at + 1,
            ask: id,
            title: `Topic ${id}`,
            kind: 'joined',
            what: 'topic',
            into,
            byName: 'Zeus',
            at: '2026-01-02T09:00:00.000Z',
            until: '2026-02-01T09:00:00.000Z',
            live: true,
          })),
        };
      if (route === 'GET /v1/topics/:id') {
        const id = init?.params?.id as string;
        const into = world.joined[id];
        return topicRead({
          id: id as never,
          ...(into === undefined ? {} : { state: 'archived' as const, joinedInto: into as never }),
        });
      }
      if (route === 'POST /v1/topics/:id/close') {
        world.asked.push(`${route} ${init?.params?.id}`);
        return { closed: true };
      }
      if (route === 'GET /v1/topic-overview') {
        if (world.refuse) throw Object.assign(new Error('busy'), { status: 503 });
        if (world.cards !== undefined) return world.cards;
        throw Object.assign(new Error('no such address'), { status: 404 });
      }
      if (route !== 'GET /v1/topics') return topics.client.call(route as never, init as never);
      if (earlier ? world.refuseEarlier : world.refuse) throw Object.assign(new Error('busy'), { status: 503 });
      const at = Number(init?.query?.cursor ?? 0);
      return {
        rows: at > 0 ? [] : earlier ? world.archived : world.open,
        next: at + 1 < world.pages ? String(at + 1) : null,
      };
    },
    subscribe: topics.client.subscribe,
  };
  noteClientDaemon(client as never, DAEMON);
  return { world, client: client as unknown as PluginClient, changed: topics.changed };
};

const draw = async (client: PluginClient): Promise<HTMLElement> => {
  mounted = await mountShell(
    <TopicShell>
      <FerretTopics ferret="zoe" now={NOW} runtime={{ client: client as never, daemon: DAEMON }} />
    </TopicShell>,
  );
  return mounted.container as HTMLElement;
};
const rowsOf = (root: ParentNode): (string | null)[] =>
  [...root.querySelectorAll('[data-topic-row]')].map(each => each.getAttribute('data-topic-row'));

describe('whose topics', () => {
  it('are the ones the ferret leads or raised, never another ferret’s', async () => {
    const { client } = machine([
      row(1),
      row(2, { from: 'kai', raiser: 'zoe' }),
      row(3, { from: 'kai', raiser: 'kai' }),
      row(4, { from: undefined }),
    ]);
    expect((await readTopicsOf(client as never, 'zoe')).rows.map(each => String(each.id))).toEqual(['A1', 'A2']);
  });
});

describe('the tab', () => {
  it('opens the one topic at once, as a part of the chat’s page: no Back, no second main part', async () => {
    const { client } = machine([row(1), row(3, { from: 'kai' })]);
    const root = await draw(client);
    expect(root.querySelector('[data-topic="A1"]')?.tagName).toBe('DIV');
    expect(root.querySelector('main')).toBeNull();
    expect([...root.querySelectorAll('button')].map(each => each.textContent)).not.toContain('Back');
    expect(root.querySelector('[data-tab="now"]')?.getAttribute('aria-selected')).toBe('true');
    expect(root.querySelector('[data-tab="page:status"]')?.textContent).toBe('Status');
  });

  it('keeps the one topic on show, its page too, when the ferret starts another or ends this one', async () => {
    const { world, client, changed } = machine([row(1)]);
    const root = await draw(client);
    await click(root, '[data-tab="page:status"]');
    world.open = [row(2), row(1)];
    await interact(() => changed());
    await spin();
    expect(rowsOf(root)).toEqual([]);
    expect(root.querySelector('[data-topic="A1"]')).not.toBeNull();
    expect(root.querySelector('[data-tab="page:status"]')?.getAttribute('aria-selected')).toBe('true');
    world.open = [row(2)];
    world.archived = [row(1)];
    await interact(() => changed());
    await spin();
    expect(root.querySelector('[data-topic="A1"]')).not.toBeNull();
    await click(root, '[data-ferret-topics-list]');
    expect(rowsOf(root)).toEqual(['A2', 'A1']);
  });

  it('stands on the page the reader left when Back draws it anew, and on Now on a new visit', async () => {
    const { client } = machine([row(1), row(2)]);
    const root = await draw(client);
    await click(root, '[data-topic-row="A2"]');
    await click(root, '[data-tab="page:status"]');
    await mounted?.unmount();
    const back = await draw(client);
    expect(back.querySelector('[data-topic="A2"] [data-tab="page:status"]')?.getAttribute('aria-selected')).toBe(
      'true',
    );
    await mounted?.unmount();
    window.history.pushState(null, '', window.location.href);
    expect(rowsOf(await draw(client))).toEqual(['A1', 'A2']);
  });

  it('lists more than one first, opens the one pressed, and goes back to the list', async () => {
    const { client } = machine([row(1), row(2)]);
    const root = await draw(client);
    expect(rowsOf(root)).toEqual(['A1', 'A2']);
    expect(root.querySelector('[data-topic]')).toBeNull();
    await click(root, '[data-topic-row="A2"]');
    expect(root.querySelector('[data-topic="A2"]')).not.toBeNull();
    await click(root, '[data-ferret-topics-list]');
    expect(rowsOf(root)).toEqual(['A1', 'A2']);
  });

  it('has the list with one topic too, a row with its mark, its words and one quiet line, and no heading over it', async () => {
    const root = await draw(machine([row(1, { summary: 'What it is about' })]).client);
    expect(root.querySelector('[data-topic="A1"]')).not.toBeNull();
    await click(root, '[data-ferret-topics-list]');
    const line = must(root.querySelector('[data-topic-row="A1"]'));
    expect(line.textContent).toBe('Topic 1#T1A topic. Where it stands: Open.started 3 h ago');
    expect(line.querySelector('[data-topic-mark]')?.getAttribute('width')).toBe('16');
    // The tab says Topics already: nothing says it a second time.
    expect(root.querySelector('h1, h2')).toBeNull();
    expect(root.textContent).not.toContain('Topics of this ferret');
  });

  it('a topic joined into another leads there: the link on its page opens the other topic, in this tab', async () => {
    const { client, world } = machine([row(1)], [row(9, { title: 'Joined work' })]);
    world.joined['A9'] = 'A4';
    const root = await draw(client);
    await click(root, '[data-ferret-topics-list]');
    await click(root, '[data-topic-row="A9"]');
    expect(root.querySelector('[data-topic="A9"]')).not.toBeNull();
    await click(root, '.fy-topic__tidyLink');
    expect(root.querySelector('[data-topic="A4"]')).not.toBeNull();
    expect(root.querySelector('[data-topic="A9"]')).toBeNull();
  });

  it('puts an archived one under Earlier', async () => {
    const alone = await draw(machine([row(1)]).client);
    expect(alone.querySelector('[data-topic="A1"]')).not.toBeNull();
    await mounted?.unmount();
    const { client } = machine([row(1)], [row(8, { title: 'Old work' }), row(9, { from: 'kai' })]);
    const root = await draw(client);
    // Only the arrow, on the title's own line: the tab above says Topics already.
    const back = must(root.querySelector('[data-ferret-topics-list]'));
    expect([back.textContent, back.getAttribute('aria-label')]).toEqual(['←', 'Back to the topics']);
    expect(back.parentElement?.querySelector('h1')?.textContent).toBe('Ship the topic page');
    await click(root, '[data-ferret-topics-list]');
    expect(rowsOf(must(root.querySelector('[data-earlier-topics]')))).toEqual(['A8']);
    await click(root, '[data-topic-row="A8"]');
    expect(root.querySelector('[data-topic="A8"]')).not.toBeNull();
  });

  it('shows the topic a press in the chat named, whoever leads it, again on each press', async () => {
    const { client } = machine([row(1), row(2)]);
    const Panel = createFerretTopicPanel(client) as FunctionComponent<PanelProps>;
    let ask: (intent: PanelProps['intent']) => void = () => undefined;
    const Host = () => {
      const [intent, setIntent] = useState<PanelProps['intent']>({ id: 1, action: 'show-topic', target: 'A7' });
      ask = setIntent;
      return (
        <TopicShell>
          <Panel intent={intent} subject="zoe" />
        </TopicShell>
      );
    };
    mounted = await mountShell(<Host />);
    const root = mounted.container as HTMLElement;
    expect(root.querySelector('[data-topic="A7"]')).not.toBeNull();
    await click(root, '[data-ferret-topics-list]');
    expect(rowsOf(root)).toEqual(['A1', 'A2']);
    await interact(() => ask({ id: 2, action: 'show-topic', target: 'A7' }));
    expect(root.querySelector('[data-topic="A7"]')).not.toBeNull();
    // On the page that was asked for, and on Now again when none is.
    const tab = (): string | null | undefined =>
      root.querySelector('[role="tab"][aria-selected="true"]')?.getAttribute('data-tab');
    expect(tab()).toBe('now');
    await interact(() => ask({ id: 4, action: 'show-topic', target: 'A7/status' }));
    expect(tab()).toBe('page:status');
    await interact(() => ask({ id: 5, action: 'show-topic', target: 'A7' }));
    expect(tab()).toBe('now');
    // Another act of the host's is not a topic.
    await interact(() => ask({ id: 3, action: 'new', target: 'A2' }));
    expect(root.querySelector('[data-topic="A7"]')).not.toBeNull();
  });

  it('beside the browser: a page a ferret opened is no topic, and a topic pressed in the chat is no page', async () => {
    const { client } = machine([row(1)]);
    const pages: string[] = [];
    // Hears what the real Browser panel hears, and takes a page the way it does.
    const Browser = ({ intent }: Record<string, unknown>) => {
      const asked = intent as PanelProps['intent'];
      if (asked?.action === 'show-page' && asked.target !== undefined) pages.push(asked.target);
      return <p data-browser="">browser</p>;
    };
    const panels = {
      'ferret.side': [
        { plugin: 'topics', id: 'topic', view: createFerretTopicPanel(client) as never },
        { plugin: 'browsers', id: 'browser', view: Browser },
      ],
    };
    mounted = await mountShell(
      <TopicShell panels={panels}>
        <FerretWorkspace chat={<p>the chat</p>} daemon={DAEMON} subject="zoe" />
      </TopicShell>,
    );
    const root = mounted.container as HTMLElement;
    await interact(() => announcePanelReveal({ daemon: DAEMON, ferret: 'zoe', panel: 'browsers.browser', page: 'p7' }));
    await spin();
    expect(new Set(pages)).toEqual(new Set(['p7']));
    await click(root, '[data-phone-chip="topics.topic"]');
    expect(root.querySelector('[data-topic]')?.getAttribute('data-topic')).toBe('A1');
    pages.length = 0;
    await interact(() => void showTopicHere({ daemon: DAEMON, ferret: 'zoe', topic: 'A7' }));
    await spin();
    expect(root.querySelector('[data-topic]')?.getAttribute('data-topic')).toBe('A7');
    expect(pages).toEqual([]);
  });

  it('says plainly that the ferret has none, and that earlier ones could not be read', async () => {
    const { client, world } = machine([row(3, { from: 'kai' })]);
    world.refuseEarlier = true;
    const root = await draw(client);
    expect(root.querySelector('[data-ferret-topics-none]')?.textContent).toContain('No topic is open.');
    expect(root.textContent).toContain('The earlier topics could not be read.');
    expect(root.querySelector('[data-earlier-topics]')).toBeNull();
  });

  it('says when it could not be read, and reads again on a press', async () => {
    const { client, world } = machine([row(1)]);
    world.refuse = true;
    const root = await draw(client);
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('could not be read');
    world.refuse = false;
    await click(root, '[role="alert"] button');
    expect(root.querySelector('[data-topic="A1"]')).not.toBeNull();
  });

  it('says when the machine has more topics than were looked through', async () => {
    const { client, world } = machine([row(1), row(2)]);
    world.pages = 12;
    const root = await draw(client);
    expect(root.textContent).toContain('one may be missing here');
  });
});

const must = <T,>(value: T | null): T => {
  if (value === null) throw new Error('not on the page');
  return value;
};

/** The tabs of one ferret's workspace, as far as the panel reads them: which one is on show, and who hears that it changed. */
const tabs = (active: string) => {
  const heard = new Set<() => void>();
  const store = {
    active: () => active,
    subscribe: (listener: () => void) => {
      heard.add(listener);
      return () => void heard.delete(listener);
    },
  };
  const show = (key: string): void => {
    active = key;
    for (const listener of [...heard]) listener();
  };
  return { store, show, heard };
};

describe('while another tab is on show', () => {
  it('what moved is not read, and is read once when the tab is shown again', async () => {
    const { client, world, changed } = machine([row(1)]);
    const { store, show } = tabs('topics.topic');
    const Panel = createFerretTopicPanel(client) as FunctionComponent<PanelProps>;
    mounted = await mountShell(
      <TopicShell>
        <WorkspaceInstancesProvider
          store={store as unknown as ComponentProps<typeof WorkspaceInstancesProvider>['store']}
        >
          <Panel subject="zoe" />
        </WorkspaceInstancesProvider>
      </TopicShell>,
    );
    const lists = (): number => world.asked.filter(route => route === 'GET /v1/topics').length;
    expect(lists()).toBe(1);
    show('chat');
    changed();
    changed();
    await spin();
    expect(lists()).toBe(1);
    show('topics.topic');
    await spin();
    expect(lists()).toBe(2);
    changed();
    await spin();
    expect(lists()).toBe(3);
    expect(mounted.container.querySelector('[data-topic="A1"]')).not.toBeNull();
  });

  it('draws nothing without a ferret, and reads at once where there are no tabs', async () => {
    const { client, world } = machine([row(1)]);
    const Panel = createFerretTopicPanel(client) as FunctionComponent<PanelProps>;
    mounted = await mountShell(
      <TopicShell>
        <Panel />
      </TopicShell>,
    );
    expect(world.asked).toEqual([]);
    await mounted.unmount();
    mounted = await mountShell(
      <TopicShell>
        <Panel subject="zoe" />
      </TopicShell>,
    );
    expect(mounted.container.querySelector('[data-topic="A1"]')).not.toBeNull();
  });

  it('leaves both listeners when the view goes, and a client with no events stays one', () => {
    const { store, heard } = tabs('chat');
    const events = new Set<() => void>();
    const client = {
      call: async () => ({}),
      subscribe: (_event: unknown, listener: () => void) => {
        events.add(listener);
        return () => void events.delete(listener);
      },
    };
    const shown = { now: () => store.active() === 'topics.topic', subscribe: store.subscribe };
    const off = quietClient(client as never, shown).subscribe?.({ name: 'x' } as never, () => undefined);
    expect([events.size, heard.size]).toEqual([1, 1]);
    (off as () => void)();
    expect([events.size, heard.size]).toEqual([0, 0]);
    expect(quietClient({ call: async () => ({}) }, shown).subscribe).toBeUndefined();
  });

  it('hears that the event stream came back only once it is shown, however often it went meanwhile', () => {
    const { store, show, heard } = tabs('chat');
    const lines = new Set<(live: boolean) => void>();
    const client = {
      call: async () => ({}),
      subscribe: () => () => undefined,
      feed: {
        isLive: () => true,
        subscribeLive: (listener: (live: boolean) => void) => {
          lines.add(listener);
          return () => void lines.delete(listener);
        },
      },
    };
    const shown = { now: () => store.active() === 'topics.topic', subscribe: store.subscribe };
    const { feed } = quietClient(client as never, shown);
    const told: boolean[] = [];
    const off = feed?.subscribeLive(live => told.push(live)) as () => void;
    const say = (live: boolean) => {
      for (const line of [...lines]) line(live);
    };
    for (const live of [false, true, false, true]) say(live);
    expect([feed?.isLive(), told]).toEqual([true, []]);
    show('topics.topic');
    expect(told).toEqual([true]);
    say(false);
    expect(told).toEqual([true, false]);
    off();
    expect([lines.size, heard.size]).toEqual([0, 0]);
  });
});

describe('the cards of one ferret', () => {
  it('asks for its own cards and draws them without a ferret name', async () => {
    const { client, world } = machine([]);
    world.cards = {
      cards: [
        {
          id: 'A5',
          title: 'Topic 5',
          line: null,
          waiting: 2,
          decisions: 0,
          changedAt: '2026-01-02T11:48:00.000Z',
          lead: { id: 'zoe' },
        },
        {
          id: 'A6',
          title: 'Topic 6',
          line: null,
          waiting: 0,
          decisions: 1,
          changedAt: '2026-01-02T11:48:00.000Z',
          lead: null,
        },
      ],
      more: false,
      total: 2,
      asOf: '2026-01-02T12:00:00.000Z',
    };
    const root = await draw(client);
    const cards = [...root.querySelectorAll('[data-topic-card]')];
    expect(cards.map(each => each.getAttribute('data-topic-card'))).toEqual(['A5', 'A6']);
    expect(root.querySelector('[data-topic-row]')).toBeNull();
    expect(cards[0]?.textContent).toContain('2 wait for you');
    expect(cards[0]?.textContent).not.toContain('zoe');
  });

  it('closes a topic from the "..." of its card and says what was done', async () => {
    const { client, world } = machine([]);
    world.cards = {
      cards: [
        {
          id: 'A5',
          title: 'Topic 5',
          line: null,
          waiting: 1,
          decisions: 0,
          changedAt: '2026-01-02T11:48:00.000Z',
          lead: null,
        },
        {
          id: 'A6',
          title: 'Topic 6',
          line: null,
          waiting: 0,
          decisions: 0,
          changedAt: '2026-01-02T11:48:00.000Z',
          lead: null,
        },
      ],
      more: false,
      total: 2,
      asOf: '2026-01-02T12:00:00.000Z',
    };
    const root = await draw(client);
    await click(root, '[data-topic-more="A5"]');
    await click(root, '[data-topic-close="A5"]');
    await spin();
    expect(world.asked).toContain('POST /v1/topics/:id/close A5');
    expect(root.querySelector('[data-topic-closing]')?.textContent).toContain(
      '#T5 is closed. 1 question stays open in the Inbox.',
    );
  });
});
