/**
 * THE BOARD'S PANELS ON THE TOPIC PAGE (Work E16): the nine lanes of one topic's tasks, the health line, the read behind both and what
 * each says while reading, when the read failed and when the topic holds nothing.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount } from '@ferretry/app/testing';
import { RouterProvider } from '@ferretry/app/testing/router';
import type { PanelProps } from '@ferretry/kernel/manifest';
import type { ReactNode } from 'react';
import { readTopicTasks, TOPIC_TASKS } from '../../../app/lib/topic-client.ts';
import { laneGroups, topicHealth } from '../../../app/lib/topic-lanes.ts';
import { topicTasks, topicHealthLine } from '../../../app/views/topic-tasks.tsx';
import type { BoardRuntime } from '../../../app/views/runtime.ts';
import { boardTask } from './board-support.ts';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const task = (id: string, lane: string | undefined, extra: Record<string, unknown> = {}) =>
  boardTask(id, { ...(lane === undefined ? {} : { lane }), badges: [], effectiveTopic: null, ...extra });

describe('the topic’s tasks in the nine lanes', () => {
  it('groups by the lane the daemon said, in board order, oldest id first, and leaves empty lanes out', () => {
    const groups = laneGroups([
      task('F3', 'doing'),
      task('F1', 'doing'),
      task('F2', 'new'),
      task('F9', undefined),
      task('F4', 'done'),
    ]);
    expect(groups.map(group => [group.lane.id, group.tasks.map(each => each.id)])).toEqual([
      ['new', ['F2', 'F9']],
      ['doing', ['F1', 'F3']],
      ['done', ['F4']],
    ]);
    expect(laneGroups([])).toEqual([]);
  });
});

describe('the health line', () => {
  it('has none for a topic with no task', () => {
    expect(topicHealth([])).toBeNull();
  });

  it('is On track when nothing is held back, and says when a task last moved', () => {
    const health = topicHealth([
      task('F1', 'doing', { lastTouchedAt: '2026-12-18T10:00:00.000Z' }),
      task('F2', 'doing', { lastTouchedAt: '2026-12-18T11:00:00.000Z' }),
      task('F3', 'done', { lastTouchedAt: null }),
    ]);
    expect(health).toEqual({
      id: 'on-track',
      label: 'On track',
      why: '',
      touchedAt: Date.parse('2026-12-18T11:00:00.000Z'),
    });
  });

  it('has no time when no task says when it moved', () => {
    expect(topicHealth([task('F1', 'doing', { lastTouchedAt: null })])?.touchedAt).toBeNull();
  });

  it('is At risk for a blocked, stalled or waiting task, with the counts', () => {
    const health = topicHealth([
      task('F1', 'ready', { badges: ['blocked', 'needs-you'] }),
      task('F2', 'ready', { badges: ['blocked'] }),
      task('F3', 'spec', { badges: ['stalled', 'dangling'] }),
    ]);
    expect([health?.id, health?.label, health?.why]).toEqual([
      'at-risk',
      'At risk',
      '2 blocked, 1 waiting on a gone task, 1 stalled, 1 need you',
    ]);
  });

  it('is Off track when a task failed, whatever else holds work back', () => {
    const health = topicHealth([
      task('F1', 'done', { badges: ['failed'] }),
      task('F2', 'ready', { badges: ['blocked'] }),
    ]);
    expect([health?.id, health?.why]).toEqual(['off-track', '1 failed, 1 blocked']);
  });
});

const response = (tasks: ReturnType<typeof task>[], more = false) => ({ ask: 'A7', tasks, more });

describe('the read behind the panels', () => {
  it('asks the topic route by ask id and parses the answer', async () => {
    const asked: unknown[] = [];
    const client = {
      call: async (route: string, init: unknown) => {
        asked.push([route, init]);
        return response([task('F1', 'doing')]);
      },
    };
    const read = await readTopicTasks(client as never, 'A7');
    expect(asked).toEqual([[TOPIC_TASKS, { params: { ask: 'A7' } }]]);
    expect(read.tasks.map(each => each.id)).toEqual(['F1']);
  });
});

interface Fake {
  readonly runtime: BoardRuntime;
  answer: () => Promise<unknown>;
  changed: () => void;
  reads: number;
}

const fake = (answer: () => Promise<unknown>): Fake => {
  const listeners = new Set<() => void>();
  const state = { reads: 0, answer } as Fake;
  const runtime = {
    client: {
      call: async () => {
        state.reads += 1;
        return await state.answer();
      },
    },
    store: {
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
    },
    ferrets: async () => [{ id: 'ferret-1', name: 'Denisha' }],
  } as unknown as BoardRuntime;
  return Object.assign(state, {
    runtime,
    changed: () => {
      for (const listener of listeners) listener();
    },
  });
};

const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) await interact(() => new Promise(resolve => setTimeout(resolve, 0)));
};

const draw = async (view: ReturnType<typeof topicTasks>): Promise<HTMLElement> => {
  const Panel = view as (props: PanelProps) => ReactNode;
  mounted = await mount(
    <RouterProvider>
      <Panel {...({ subject: 'A7' } as PanelProps)} />
    </RouterProvider>,
  );
  await settle();
  return mounted.container as HTMLElement;
};

describe('the Tasks tab panel', () => {
  it('says it is reading, then draws a lane for each stage a task stands in, each task linked to its page', async () => {
    const world = fake(async () => response([task('F1', 'doing'), task('F2', 'spec'), task('F3', 'spec')]));
    const root = await draw(topicTasks(world.runtime));
    expect(root.querySelector('[data-topic-tasks="A7"]')).not.toBeNull();
    expect([...root.querySelectorAll('section[aria-label]')].map(each => each.getAttribute('aria-label'))).toEqual([
      'Spec, 2 tasks',
      'Doing, 1 task',
    ]);
    expect(root.querySelector('[data-task="F1"] a')?.getAttribute('href')).toContain('/task/F1');
  });

  it('says so while reading, when the read failed and when the topic holds no task', async () => {
    const hanging = fake(() => new Promise(() => undefined));
    const reading = await draw(topicTasks(hanging.runtime));
    expect(reading.querySelector('[role="status"]')?.textContent).toBe('Reading the tasks…');
    await mounted?.unmount();
    const failed = fake(async () => {
      throw new Error('nope');
    });
    expect((await draw(topicTasks(failed.runtime))).querySelector('[role="alert"]')?.textContent).toBe(
      'The tasks of this topic could not be read.',
    );
    await mounted?.unmount();
    const empty = fake(async () => response([]));
    expect((await draw(topicTasks(empty.runtime))).querySelector('[data-empty="topic-tasks"]')).not.toBeNull();
  });

  it('says when the topic holds more tasks than were listed, and reads again when the board moves', async () => {
    const world = fake(async () => response([task('F1', 'doing')], true));
    const root = await draw(topicTasks(world.runtime));
    expect(root.textContent).toContain('holds more tasks than are listed here');
    const before = world.reads;
    await interact(() => world.changed());
    await settle();
    expect(world.reads).toBeGreaterThan(before);
  });
});

describe('the health line panel', () => {
  const NOW_ISH = new Date(Date.now() - 3 * 3_600_000).toISOString();

  it('draws the label, why and when a task last moved', async () => {
    const world = fake(async () =>
      response([task('F1', 'ready', { badges: ['blocked'], lastTouchedAt: NOW_ISH }), task('F2', 'doing')]),
    );
    const root = await draw(topicHealthLine(world.runtime));
    const line = root.querySelector('[data-health]') as HTMLElement;
    expect(line.getAttribute('data-health')).toBe('at-risk');
    expect(line.textContent).toContain('At risk');
    expect(line.textContent).toContain('1 blocked');
    expect(line.textContent).toContain('tasks moved 3 h ago');
  });

  it('words minutes and days, draws On track with no reason and a failed topic in red', async () => {
    const minutes = fake(async () =>
      response([task('F1', 'doing', { lastTouchedAt: new Date(Date.now() - 5 * 60_000 - 30_000).toISOString() })]),
    );
    const quiet = await draw(topicHealthLine(minutes.runtime));
    expect(quiet.querySelector('[data-health="on-track"] .kt-badge')?.getAttribute('data-tone')).toBe('ok');
    expect(quiet.textContent).toContain('tasks moved 5 min ago');
    await mounted?.unmount();
    const days = fake(async () =>
      response([
        task('F1', 'done', { badges: ['failed'], lastTouchedAt: new Date(Date.now() - 50 * 3_600_000).toISOString() }),
      ]),
    );
    const bad = await draw(topicHealthLine(days.runtime));
    expect(bad.querySelector('.kt-badge')?.getAttribute('data-tone')).toBe('err');
    expect(bad.textContent).toContain('tasks moved 2 d ago');
  });

  it('draws nothing while reading, when the read failed or when the topic has no task', async () => {
    const hanging = fake(() => new Promise(() => undefined));
    expect((await draw(topicHealthLine(hanging.runtime))).querySelector('[data-health]')).toBeNull();
    await mounted?.unmount();
    const empty = fake(async () => response([]));
    expect((await draw(topicHealthLine(empty.runtime))).querySelector('[data-health]')).toBeNull();
    await mounted?.unmount();
    const task1 = fake(async () => response([task('F1', 'doing', { lastTouchedAt: null })]));
    expect((await draw(topicHealthLine(task1.runtime))).textContent).not.toContain('moved');
  });
});
