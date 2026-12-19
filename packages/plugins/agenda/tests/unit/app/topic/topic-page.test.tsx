/**
 * THE TOPIC PAGE (Work E16): the header, the five tabs, Now's document, the decisions answered in place, the log and its Earlier
 * page, and the slots with nothing installed. The daemon is scripted (`support/app/topic-world.ts`).
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, ShellContext } from '@ferretry/app/testing';
import { RouterProvider } from '@ferretry/app/testing/router';
import type { ReactNode } from 'react';
import { TopicPage } from '../../../../app/features/agenda/topic-page.tsx';
import { click, mountShell, spin } from '../../../support/app/agenda-mount.tsx';
import { openAgenda, summary, topicRead, topicWorld } from '../../../support/app/topic-world.ts';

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

describe('reading the topic', () => {
  it('says Reading, then draws the topic with its title, id and how long ago it moved', async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: [summary(2, { state: 'answered', at: '2026-12-18T09:00:00.000Z' })] });
    const root = await draw(world);
    expect(root.querySelector('h1')?.textContent).toBe('Ship the topic page');
    expect(root.textContent).toContain('A1');
    expect(root.textContent).toContain('Updated 3 h ago');
    expect(world.asked[0]).toMatchObject({ route: 'GET /v1/topics/:id', init: { params: { id: 'A1' } } });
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

describe('the tabs', () => {
  it('shows the five tabs, opens on Now, and a pick tells the address', async () => {
    const world = topicWorld();
    const picked: string[] = [];
    const root = await draw(world, { onTab: next => void picked.push(next) });
    expect([...root.querySelectorAll('[role="tab"]')].map(each => each.getAttribute('data-tab'))).toEqual([
      'now',
      'tasks',
      'decisions',
      'watches',
      'log',
    ]);
    expect(tab(root, 'now').getAttribute('aria-selected')).toBe('true');
    await click(root, '[data-tab="log"]');
    expect(tab(root, 'log').getAttribute('aria-selected')).toBe('true');
    expect(picked).toEqual(['log']);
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
  it('draws what is wanted, the context and each tab of the topic', async () => {
    const root = await draw(topicWorld());
    expect(root.textContent).toContain('The owner reads one topic on one page.');
    expect(root.textContent).toContain('Work wiring E16.');
    expect(root.querySelector('[data-topic-tab="status"]')?.textContent).toContain('Building.');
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
    const root = await draw(topicWorld(), { tab: 'tasks' });
    expect(root.querySelector('[data-empty="agenda.topic-tasks"]')?.textContent).toContain('no board');
    await click(root, '[data-tab="watches"]');
    expect(root.querySelector('[data-empty="agenda.topic-watches"]')?.textContent).toContain('No watch is running');
  });
});

describe('Decisions', () => {
  it('says nothing waits when nothing does', async () => {
    const root = await draw(topicWorld(), { tab: 'decisions' });
    expect(root.querySelector('[data-empty="decisions"]')).not.toBeNull();
  });

  it('draws each waiting agenda with where it stands, the recommendation and its reason', async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: [summary(2, { urgency: 3 }), summary(3)] });
    world.agendas = { A2: openAgenda(2), A3: openAgenda(3) };
    const root = await draw(world, { tab: 'decisions' });
    expect([...root.querySelectorAll('[data-agenda]')].map(each => each.getAttribute('data-agenda'))).toEqual([
      'A2',
      'A3',
    ]);
    const first = root.querySelector('[data-agenda="A2"]') as HTMLElement;
    expect(first.textContent).toContain('Where we are on 2.');
    expect(first.querySelector('[data-why]')?.textContent).toBe('Recommended: Yes. It is cheaper.');
    expect([...first.querySelectorAll('button')].map(each => each.textContent)).toEqual(['Yes', 'No', 'Later']);
    expect(first.querySelector('button[data-recommended]')?.textContent).toBe('Yes');
  });

  it('sends the pressed option with the etag it read, says Sent and reads the topic again', async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: [summary(2)] });
    world.agendas = { A2: openAgenda(2) };
    const root = await draw(world, { tab: 'decisions' });
    const before = world.asked.filter(each => each.route === 'GET /v1/topics/:id').length;
    await click(root, { text: 'No' });
    const post = world.asked.find(each => each.route === 'POST /v1/agendas/:id/answer');
    expect(post?.init).toMatchObject({
      params: { id: 'A2' },
      body: { etag: 'etag-2', reply: { type: 'choice', choice: 'no' } },
    });
    expect(root.querySelector('[role="status"]')?.textContent).toBe('Sent.');
    expect(world.asked.filter(each => each.route === 'GET /v1/topics/:id').length).toBeGreaterThan(before);
  });

  it('sends Later as the snooze', async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: [summary(2)] });
    world.agendas = { A2: openAgenda(2) };
    const root = await draw(world, { tab: 'decisions' });
    await click(root, { text: 'Later' });
    expect(world.asked.find(each => each.route === 'POST /v1/agendas/:id/answer')?.init).toMatchObject({
      body: { reply: { type: 'later' } },
    });
  });

  it("says the machine's own words when it refuses, and reads the agenda again", async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: [summary(2)] });
    world.agendas = { A2: openAgenda(2) };
    world.answer = { status: 409, message: 'that round was rewritten' };
    const root = await draw(world, { tab: 'decisions' });
    const reads = (): number => world.asked.filter(each => each.route === 'GET /v1/agendas/:id').length;
    const before = reads();
    await click(root, { text: 'Yes' });
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('that round was rewritten');
    expect(reads()).toBeGreaterThan(before);
  });

  it('words a call that never got an answer', async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: [summary(2)] });
    world.agendas = { A2: openAgenda(2) };
    world.answer = { status: 0 };
    const root = await draw(world, { tab: 'decisions' });
    await click(root, { text: 'Yes' });
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('The machine did not take that answer.');
  });

  it('draws a form as a note to answer it with the CLI, and a got-it as its button', async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: [summary(2, { action: 'form' }), summary(3, { action: 'got-it' })] });
    world.agendas = {
      A2: openAgenda(2, { action: { type: 'form', fields: [{ id: 'x', type: 'text', label: 'X' }] } as never }),
      A3: openAgenda(3, { action: { type: 'got-it' } }),
    };
    const root = await draw(world, { tab: 'decisions' });
    expect(root.querySelector('[data-agenda="A2"] [data-form-note]')?.textContent).toContain(
      'fy topic agenda answer A2',
    );
    expect(
      [...(root.querySelector('[data-agenda="A3"]') as HTMLElement).querySelectorAll('button')].map(b => b.textContent),
    ).toEqual(['Got it', 'Later']);
  });

  it('draws the agenda with no buttons while it cannot be read', async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: [summary(2)] });
    const root = await draw(world, { tab: 'decisions' });
    expect(root.querySelectorAll('[data-agenda="A2"] button').length).toBe(0);
  });
});

describe('Log', () => {
  it('says nothing has ended when nothing has', async () => {
    const root = await draw(topicWorld(), { tab: 'log' });
    expect(root.querySelector('[data-empty="log"]')).not.toBeNull();
  });

  it('lists the ended agendas newest first and pages the earlier ones', async () => {
    const world = topicWorld();
    world.topic = topicRead({
      agendas: [summary(2, { state: 'answered', at: '2026-12-18T09:00:00.000Z' }), summary(3)],
      moreClosed: 'A2' as never,
    });
    world.closed = {
      agendas: [summary(1, { state: 'dismissed', at: '2026-12-10T09:00:00.000Z' }), summary(2, { state: 'answered' })],
    };
    const root = await draw(world, { tab: 'log' });
    expect(
      [...root.querySelectorAll('[data-log] [data-agenda]')].map(each => each.getAttribute('data-agenda')),
    ).toEqual(['A2']);
    await click(root, { text: 'Earlier' });
    expect(
      [...root.querySelectorAll('[data-log] [data-agenda]')].map(each => each.getAttribute('data-agenda')),
    ).toEqual(['A2', 'A1']);
    expect(world.asked.find(each => each.route === 'GET /v1/agendas')?.init).toMatchObject({
      query: { topic: 'A1', state: 'closed', before: 'A2' },
    });
    expect([...root.querySelectorAll('button')].some(each => each.textContent === 'Earlier')).toBe(false);
  });

  it('says so when the earlier agendas cannot be read, and lets the owner try again', async () => {
    const world = topicWorld();
    world.topic = topicRead({ agendas: [summary(2, { state: 'answered' })], moreClosed: 'A2' as never });
    world.closed = { status: 500 };
    const root = await draw(world, { tab: 'log' });
    await click(root, { text: 'Earlier' });
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('The earlier agendas could not be read.');
    world.closed = { agendas: [summary(1, { state: 'answered' })] };
    await click(root, { text: 'Earlier' });
    expect(root.querySelector('[role="alert"]')).toBeNull();
  });
});

/** A shell that places one probe panel in each of the page's three slots, as Board and Loops do. */
const shellWithPanels = (drawn: Record<string, unknown>[]) => {
  const probe =
    (name: string) =>
    (props: Record<string, unknown>): ReactNode => {
      drawn.push({ name, ...props });
      return <div data-probe={name} />;
    };
  return {
    runtime: {
      surfaces: [],
      appHook: (): unknown => undefined,
      subscribe: () => () => undefined,
      version: () => 0,
      titleOf: (plugin: string) => plugin,
      blockedLine: () => undefined,
      waiting: () => false,
      connection: () => ({ kind: 'connected' }),
      reach: () => ({}),
      place: () => null,
      half: () => ({
        kind: 'ready',
        panels: { 'topic-tasks': probe('tasks'), 'topic-health': probe('health'), 'topic-watches': probe('watches') },
      }),
    },
    views: { screens: new Map() },
    routes: { href: () => undefined },
    plan: {
      named: () => undefined,
      panels: (slot: string) =>
        slot === 'agenda.topic-tasks'
          ? [{ plugin: 'board', id: 'topic-tasks', order: 1 }]
          : slot === 'agenda.topic-health'
            ? [{ plugin: 'board', id: 'topic-health', order: 1 }]
            : slot === 'agenda.topic-watches'
              ? [{ plugin: 'loops', id: 'topic-watches', order: 1 }]
              : [],
    },
  } as never;
};

describe('the slots other plugins fill', () => {
  it('hands the topic to the health line, the Tasks tab and the Watches tab', async () => {
    const drawn: Record<string, unknown>[] = [];
    const world = topicWorld();
    mounted = await mount(
      <ShellContext.Provider value={shellWithPanels(drawn)}>
        <RouterProvider>
          <TopicPage now={NOW} onBack={() => undefined} runtime={world.runtime} tab="tasks" topic="A1" />
        </RouterProvider>
      </ShellContext.Provider>,
    );
    await spin();
    const root = mounted.container as HTMLElement;
    expect(root.querySelector('[data-slot="agenda.topic-health"] [data-probe="health"]')).not.toBeNull();
    expect(root.querySelector('[data-slot="agenda.topic-tasks"] [data-probe="tasks"]')).not.toBeNull();
    await click(root, '[data-tab="watches"]');
    expect(root.querySelector('[data-slot="agenda.topic-watches"] [data-probe="watches"]')).not.toBeNull();
    expect(drawn.every(each => each.topic === 'A1' && each.subject === 'A1')).toBe(true);
  });
});
