/**
 * THE TOPIC PAGE (Work E16): the header, the five tabs, Now's document, the slots with nothing installed and with a panel in them, and
 * the address. The daemon is scripted (`support/app/topic-world.ts`). What the Decisions and Log tabs SAY is the Agenda's, in its tests.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted } from '@ferretry/app/testing';
import { type ReactNode, useState } from 'react';
import { TopicPage } from '../../../app/features/topic-page.tsx';
import { click, mountShell, spin } from '../../support/app/topic-mount.tsx';
import { HOLDS_ALL, TopicShell } from '../../support/app/topic-shell.tsx';
import { summary, topicRead, topicWorld } from '../../support/app/topic-world.ts';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const NOW = Date.parse('2026-12-18T12:00:00.000Z');

const draw = async (world: ReturnType<typeof topicWorld>, props: Partial<Parameters<typeof TopicPage>[0]> = {}) => {
  mounted = await mountShell(
    <TopicPage now={NOW} onBack={() => undefined} runtime={world.runtime} topic="A1" {...props} />,
  );
  return mounted.container as HTMLElement;
};

const tab = (root: HTMLElement, id: string): HTMLElement =>
  root.querySelector<HTMLElement>(`[data-tab="${id}"]`) as HTMLElement;

describe('the goal of a topic', () => {
  it('stands under the title, and a topic without one shows no empty line', async () => {
    const world = topicWorld();
    world.topic = topicRead({ goal: 'Beans all summer.' });
    const root = await draw(world);
    const goal = root.querySelector('[data-topic-goal]');
    expect(goal?.textContent).toBe('Goal: Beans all summer.');
    expect(root.querySelector('.fy-topic__head')?.contains(goal as Node)).toBe(true);
    await mounted?.unmount();
    mounted = null;
    expect((await draw(topicWorld())).querySelector('[data-topic-goal]')).toBeNull();
  });
});

describe('reading the topic', () => {
  it('says Reading, then draws the topic with its title and how long ago it moved, and not its number', async () => {
    const world = topicWorld();
    world.topic = topicRead({
      agendas: [summary(2, { state: 'answered', at: '2026-12-01T09:00:00.000Z' })],
      updatedAt: '2026-12-18T09:00:00.000Z',
    });
    const root = await draw(world);
    expect(root.querySelector('h1')?.textContent).toBe('Ship the topic page');
    expect(root.textContent).not.toContain('A1');
    expect(root.textContent).toContain('Updated 3 h ago');
    expect(world.asked[0]).toMatchObject({ route: 'GET /v1/topics/:id', init: { params: { id: 'A1' } } });
  });

  it('says how long ago an EMPTY topic moved, from the topic itself', async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: [], updatedAt: '2026-12-17T12:00:00.000Z' });
    expect((await draw(world)).textContent).toContain('Updated 1 d ago');
  });

  it('says so when the topic is not there, or could not be read', async () => {
    const gone = topicWorld();
    gone.topic = { status: 404 };
    expect((await draw(gone)).textContent).toContain('There is no topic A1.');
    await mounted?.unmount();
    const broken = topicWorld();
    broken.topic = { status: 500 };
    const root = await draw(broken);
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('Topic A1 could not be read.');
  });

  it('a call that never got an answer is a failed read too', async () => {
    const world = topicWorld();
    world.topic = { status: 0 };
    const root = await draw(world);
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('Topic A1 could not be read.');
  });

  it('Back goes back', async () => {
    const world = topicWorld();
    world.topic = { status: 404 };
    let backs = 0;
    const root = await draw(world, {
      onBack: () => {
        backs += 1;
      },
    });
    await click(root, { text: 'Back' });
    expect(backs).toBe(1);
  });

  it('reads again when Asks says something moved', async () => {
    const world = topicWorld();
    await draw(world);
    const before = world.asked.length;
    await interact(() => world.changed());
    await spin();
    expect(world.asked.length).toBeGreaterThan(before);
  });
});

const tabsOf = (root: HTMLElement): (string | null)[] =>
  [...root.querySelectorAll('[role="tab"]')].map(each => each.getAttribute('data-tab'));

describe('the tabs', () => {
  it('has every tab that holds something, opens on Now, and a pick tells the address', async () => {
    const world = topicWorld();
    // a topic with no pages of its own (the pages are tested in topic-pages-tabs.test.tsx)
    world.topic = topicRead({
      topic: { ...topicRead().topic, tabs: [] },
      agendas: [summary(2), summary(3, { state: 'answered' })],
    });
    const picked: string[] = [];
    mounted = await mountShell(
      <TopicShell panels={HOLDS_ALL}>
        <TopicPage
          now={NOW}
          onBack={() => undefined}
          onTab={next => void picked.push(next)}
          runtime={world.runtime}
          topic="A1"
        />
      </TopicShell>,
    );
    const root = mounted.container as HTMLElement;
    expect(tabsOf(root)).toEqual(['now', 'tasks', 'decisions', 'watches', 'log']);
    expect(tab(root, 'now').getAttribute('aria-selected')).toBe('true');
    await click(root, '[data-tab="log"]');
    expect(tab(root, 'log').getAttribute('aria-selected')).toBe('true');
    expect(picked).toEqual(['log']);
  });

  it('has no tab for what the topic has none of, keeps an empty one that a link opened until it is left, and says no code', async () => {
    const world = topicWorld();
    const root = await draw(world, { tab: 'log' });
    expect(tabsOf(root)).toEqual(['now', 'page:status', 'log']);
    await click(root, '[data-tab="now"]');
    expect(tabsOf(root)).toEqual(['now', 'page:status']);
    expect(root.querySelector('.fy-topic__meta')?.textContent).not.toContain('A1');
  });

  it('opens on the tab the address names', async () => {
    const root = await draw(topicWorld(), { tab: 'decisions' });
    expect(tab(root, 'decisions').getAttribute('aria-selected')).toBe('true');
  });

  it('counts what waits on the owner on the Decisions tab', async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: [summary(2), summary(3), summary(4, { state: 'answered' })] });
    const root = await draw(world);
    expect(tab(root, 'decisions').querySelector('[data-count]')?.textContent).toBe('2');
  });
});

describe('Now', () => {
  it("draws what is wanted and the context; the topic's own tabs are pages beside it, never stacked under it (changes the E16 rule that Now stacked every tab)", async () => {
    const root = await draw(topicWorld());
    expect(root.textContent).toContain('The owner reads one topic on one page.');
    expect(root.textContent).toContain('Work wiring E16.');
    expect(root.querySelector('[data-topic-tab]')).toBeNull();
    expect(root.textContent).not.toContain('Building.');
  });

  it('leaves out an empty context and says when the topic is archived', async () => {
    const world = topicWorld();
    world.topic = topicRead({ state: 'archived', topic: { ...topicRead().topic, context: '', tabs: [] } });
    const root = await draw(world);
    expect(root.textContent).not.toContain('Context');
    expect(root.querySelector('[data-topic-archived]')).not.toBeNull();
  });
});

describe('Tasks and Watches with no plugin to draw them', () => {
  it('say what is missing instead of an empty tab', async () => {
    const board = await draw(topicWorld(), { tab: 'tasks' });
    expect(board.querySelector('[data-empty="agenda.topic-tasks"]')?.textContent).toContain('no board');
    await mounted?.unmount();
    const root = await draw(topicWorld(), { tab: 'watches' });
    expect(root.querySelector('[data-empty="agenda.topic-watches"]')?.textContent).toContain('No watch is running');
  });
});

type Holds = (holds: { readonly tasks: boolean; readonly watches: boolean }) => void;
const probe =
  (name: string, drawn: Record<string, unknown>[]) =>
  (props: Record<string, unknown>): ReactNode => {
    drawn.push({ name, ...props });
    return <div data-probe={name} />;
  };

describe('the slots other plugins fill', () => {
  const placed = (drawn: Record<string, unknown>[]) => ({
    'agenda.topic-tasks': [{ plugin: 'board', id: 'topic-tasks', view: probe('tasks', drawn) }],
    'agenda.topic-health': [{ plugin: 'board', id: 'topic-health', view: probe('health', drawn) }],
    'agenda.topic-watches': [{ plugin: 'loops', id: 'topic-watches', view: probe('watches', drawn) }],
  });

  it('hands the topic to the health line, the Tasks tab and the Watches tab', async () => {
    const drawn: Record<string, unknown>[] = [];
    const world = topicWorld();
    mounted = await mountShell(
      <TopicShell panels={placed(drawn)}>
        <TopicPage now={NOW} onBack={() => undefined} runtime={world.runtime} tab="tasks" topic="A1" />
      </TopicShell>,
    );
    await spin();
    const root = mounted.container as HTMLElement;
    expect(root.querySelector('[data-slot="agenda.topic-health"] [data-probe="health"]')).not.toBeNull();
    expect(root.querySelector('[data-slot="agenda.topic-tasks"] [data-probe="tasks"]')).not.toBeNull();
    const health = drawn.find(each => each.name === 'health') as unknown as { readonly onHolds: Holds };
    await interact(() => health.onHolds({ tasks: true, watches: true }));
    await click(root, '[data-tab="watches"]');
    expect(root.querySelector('[data-slot="agenda.topic-watches"] [data-probe="watches"]')).not.toBeNull();
    expect(drawn.every(each => each.topic === 'A1' && each.subject === 'A1')).toBe(true);
  });

  it('where the machine says the Agenda is off there is no Decisions tab and the Log is the watches’ checks alone', async () => {
    const drawn: Record<string, unknown>[] = [];
    const world = topicWorld();
    mounted = await mountShell(
      <TopicShell
        off={['agenda']}
        panels={{ 'agenda.topic-checks': [{ plugin: 'loops', id: 'topic-checks', view: probe('checks', drawn) }] }}
      >
        <TopicPage now={NOW} onBack={() => undefined} runtime={world.runtime} tab="log" topic="A1" />
      </TopicShell>,
    );
    await spin();
    const root = mounted.container as HTMLElement;
    expect(root.querySelector('[data-tab="decisions"]')).toBeNull();
    expect(root.querySelector('[data-slot="agenda.topic-checks"] [data-probe="checks"]')).not.toBeNull();
    expect(root.querySelector('[data-slot="topics.log"]')).toBeNull();
  });
});

describe('the notes slot under the facts at the head', () => {
  it('places a panel under the goal and the health line, handing it the topic and the stamp, and draws nothing where none is placed', async () => {
    const drawn: Record<string, unknown>[] = [];
    const world = topicWorld();
    world.topic = topicRead({ goal: 'Beans all summer.' });
    mounted = await mountShell(
      <TopicShell panels={{ 'topics.notes': [{ plugin: 'any', id: 'note', view: probe('note', drawn) }] }}>
        <TopicPage now={NOW} onBack={() => undefined} runtime={world.runtime} topic="A1" />
      </TopicShell>,
    );
    await spin();
    const root = mounted.container as HTMLElement;
    const head = root.querySelector('.fy-topic__head') as HTMLElement;
    const note = head.querySelector('[data-slot="topics.notes"] [data-probe="note"]');
    expect(note).not.toBeNull();
    const after = (first: Element | null, second: Element | null): boolean =>
      ((first?.compareDocumentPosition(second as Node) ?? 0) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    expect(after(head.querySelector('[data-topic-goal]'), note)).toBe(true);
    expect(after(head.querySelector('.fy-topic__meta'), note)).toBe(true);
    expect(drawn[0]).toMatchObject({ subject: 'A1' });
    expect(typeof drawn[0]?.stamp).toBe('string');
    await mounted.unmount();
    mounted = null;
    expect((await draw(topicWorld())).querySelector('[data-slot="topics.notes"]')).toBeNull();
  });
});

describe('the tab follows the address on the same mount, and the page stays live without events', () => {
  it('moves to another `?tab=` when the address moves', async () => {
    const world = topicWorld();
    let setTab: (next: string | null) => void = () => undefined;
    const Moving = () => {
      const [tab, set] = useState<string | null>('tasks');
      setTab = set;
      return <TopicPage now={NOW} onBack={() => undefined} runtime={world.runtime} tab={tab} topic="A1" />;
    };
    mounted = await mountShell(<Moving />);
    const root = mounted.container as HTMLElement;
    expect(tab(root, 'tasks').getAttribute('aria-selected')).toBe('true');
    await interact(() => setTab('log'));
    expect(tab(root, 'log').getAttribute('aria-selected')).toBe('true');
    await interact(() => setTab(null));
    expect(tab(root, 'now').getAttribute('aria-selected')).toBe('true');
  });

  it('reads again on focus when the client has no event stream', async () => {
    const world = topicWorld({ noSubscribe: true });
    await draw(world);
    const before = world.asked.length;
    await interact(() => void globalThis.dispatchEvent(new Event('focus')));
    await spin();
    expect(world.asked.length).toBeGreaterThan(before);
    await mounted?.unmount();
    mounted = null;
    const after = world.asked.length;
    await interact(() => void globalThis.dispatchEvent(new Event('focus')));
    expect(world.asked.length).toBe(after);
  });
});
