/**
 * THE BOARD'S PANELS ON THE TOPIC PAGE (Work E16): the tree of one topic in the nine lanes, the health line, the ONE read behind
 * both (shared, debounced) and what each says while reading, when the read failed and when the topic holds nothing.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, installManualClock, type ManualClock } from '@ferretry/app/testing';
import { RouterProvider } from '@ferretry/app/testing/router';
import type { PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import type { ReactNode } from 'react';
import type { TopicTask } from '../../../contract/index.ts';
import { fetchTopicTree, TOPIC_TREE } from '../../../app/lib/topic-client.ts';
import { laneGroups, topicHealth } from '../../../app/lib/topic-lanes.ts';
import {
  joinTopicRead,
  TOPIC_READ_DEBOUNCE_MS,
  TOPIC_READ_REFRESH_MS,
  topicReadState,
} from '../../../app/lib/topic-share.ts';
import { type BoardRuntime, boardRuntimeOf } from '../../../app/views/runtime.ts';
import { topicHealthLine, topicTasks } from '../../../app/views/topic-tasks.tsx';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const task = (id: string, lane: TopicTask['lane'], extra: Partial<TopicTask> = {}): TopicTask => ({
  id,
  title: `Task ${id}`,
  parent: null,
  lane,
  stage: 'work',
  kind: 'make',
  owner: 'ferret-1',
  assignee: null,
  open: lane !== 'done',
  waits: [],
  children: [],
  ...extra,
});

const response = (tasks: TopicTask[], truncated = false) => ({
  topic: { id: 'A7', title: 'A topic', state: 'open' as const },
  top: tasks.filter(each => each.parent === null).map(each => each.id),
  tasks,
  lanes: {},
  counts: { total: tasks.length, open: tasks.filter(each => each.open).length, closed: 0 },
  todo: [],
  truncated,
});

describe('the topic tree in the nine lanes', () => {
  it('groups by lane in board order, oldest id first, numbers in order, and leaves empty lanes out', () => {
    const groups = laneGroups([task('F10', 'doing'), task('F3', 'doing'), task('F2', 'new'), task('F4', 'done')]);
    expect(groups.map(group => [group.lane.id, group.rows.map(row => row.task.id)])).toEqual([
      ['new', ['F2']],
      ['doing', ['F3', 'F10']],
      ['done', ['F4']],
    ]);
    expect(laneGroups([])).toEqual([]);
  });

  it('draws a child right after its parent in the same lane, even when the parent has the higher id', () => {
    const rows = laneGroups([
      task('F2', 'doing', { parent: 'F9' }),
      task('F9', 'doing', { children: ['F2', 'F12'] }),
      task('F12', 'doing', { parent: 'F9' }),
      task('F3', 'doing'),
      task('F20', 'new', { parent: 'F9' }),
    ]);
    expect(rows.map(group => [group.lane.id, group.rows.map(row => `${row.task.id}@${row.depth}`)])).toEqual([
      ['new', ['F20@1']],
      ['doing', ['F3@0', 'F9@0', 'F2@1', 'F12@1']],
    ]);
  });

  it('shows the tree: a child is one step in under its parent and names it; depth stops at three; a cycle stops', () => {
    const rows = laneGroups([
      task('F1', 'doing', { children: ['F2'] }),
      task('F2', 'doing', { parent: 'F1' }),
      task('F3', 'doing', { parent: 'F2' }),
      task('F4', 'doing', { parent: 'F3' }),
      task('F5', 'doing', { parent: 'F4' }),
      task('F6', 'doing', { parent: 'F99' }),
    ])[0]!.rows;
    expect(rows.map(row => [row.task.id, row.depth, row.under])).toEqual([
      ['F1', 0, null],
      ['F2', 1, 'Task F1'],
      ['F3', 2, 'Task F2'],
      ['F4', 3, 'Task F3'],
      ['F5', 3, 'Task F4'],
      ['F6', 0, null],
    ]);
    const cycle = laneGroups([task('F1', 'doing', { parent: 'F2' }), task('F2', 'doing', { parent: 'F1' })])[0]!.rows;
    expect(cycle.map(row => row.depth)).toEqual([1, 1]);
  });
});

describe('the health line', () => {
  it('treats approval-only waits as ordinary progress, retaining risk from any other wait', () => {
    expect(topicHealth([task('F1', 'spec', { waits: [{ kind: 'approval' }] })])?.id).toBe('on-track');
    expect(topicHealth([task('F1', 'spec', { waits: [{ kind: 'approval' }, { kind: 'access' }] })])?.id).toBe(
      'at-risk',
    );
    expect(topicHealth([task('F1', 'spec', { stage: 'stalled', waits: [{ kind: 'approval' }] })])?.why).toBe(
      '1 stalled',
    );
  });
  it('has none for a topic with no task', () => {
    expect(topicHealth([])).toBeNull();
  });

  it('is On track when nothing is held back, and a finished task waits on nothing', () => {
    expect(topicHealth([task('F1', 'doing'), task('F2', 'done', { waits: [{ kind: 'decision' }] })])).toEqual({
      id: 'on-track',
      label: 'On track',
      why: '',
    });
  });

  it('is At risk for a blocked, stalled or owner-waiting open task, with the counts', () => {
    const health = topicHealth([
      task('F1', 'ready', { waits: [{ kind: 'build-after', on: 'F9' }] }),
      task('F2', 'ready', { waits: [{ kind: 'someone-else', note: 'Bo' }] }),
      task('F3', 'ready', { stage: 'stalled' }),
      task('F4', 'ready', { waits: [{ kind: 'decision' }, { kind: 'access' }] }),
    ]);
    expect([health?.id, health?.label, health?.why]).toEqual([
      'at-risk',
      'At risk',
      '2 blocked, 1 stalled, 1 need you',
    ]);
  });

  it('is Off track when a task failed, whatever else holds work back', () => {
    const health = topicHealth([
      task('F1', 'done', { stage: 'failed' }),
      task('F2', 'ready', { waits: [{ kind: 'build-after', on: 'F1' }] }),
    ]);
    expect([health?.id, health?.why]).toEqual(['off-track', '1 failed, 1 blocked']);
  });
});

interface Fake {
  readonly runtime: BoardRuntime;
  answer: () => Promise<unknown>;
  changed: () => void;
  reads: number;
  readonly asked: unknown[];
  subscribers: () => number;
}

const fake = (answer: () => Promise<unknown>): Fake => {
  const listeners = new Set<() => void>();
  const state = { reads: 0, answer, asked: [] as unknown[] } as Fake;
  const runtime = {
    client: {
      call: async (route: string, init: unknown) => {
        state.reads += 1;
        state.asked.push([route, init]);
        return await state.answer();
      },
    },
    onChanged: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    ferrets: async () => [{ id: 'ferret-1', name: 'Denisha' }],
  } as unknown as BoardRuntime;
  return Object.assign(state, {
    runtime,
    changed: () => {
      for (const listener of listeners) listener();
    },
    subscribers: () => listeners.size,
  });
};

/** The page's timers are a manual clock in every test of this file: `pause(ms)` moves it in short steps with a turn of the loop between them, so no real time passes. */
let pageClock: ManualClock | null = null;
beforeEach(() => {
  pageClock = installManualClock();
});
afterEach(() => {
  pageClock?.restore();
  pageClock = null;
});
const pause = async (ms: number): Promise<void> => {
  await new Promise<void>(resolve => setImmediate(resolve));
  for (let left = ms; left > 0; left -= 20) {
    pageClock?.advance(Math.min(20, left));
    await new Promise<void>(resolve => setImmediate(resolve));
  }
};
const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) await interact(() => pause(0));
};

describe('the read behind the panels', () => {
  it('asks the board’s topic route by ask id and parses the tree', async () => {
    const world = fake(async () => response([task('F1', 'doing')]));
    const read = await fetchTopicTree(world.runtime.client, 'A7');
    expect(world.asked).toEqual([[TOPIC_TREE, { params: { ask: 'A7' } }]]);
    expect(read.tasks.map(each => each.id)).toEqual(['F1']);
  });

  it('refuses an answer that is not the tree', async () => {
    const world = fake(async () => ({ ask: 'A7', tasks: [], more: false }));
    await expect(fetchTopicTree(world.runtime.client, 'A7')).rejects.toThrow();
  });

  it('is ONE read for any number of panels, and a burst of board events is one re-read', async () => {
    const world = fake(async () => response([task('F1', 'doing')]));
    const seen: string[] = [];
    const leaveA = joinTopicRead(world.runtime, 'A7', () => seen.push('a'));
    const leaveB = joinTopicRead(world.runtime, 'A7', () => seen.push('b'));
    expect(world.reads).toBe(1);
    expect(world.subscribers()).toBe(1);
    expect(topicReadState(world.runtime, 'A7').kind).toBe('reading');
    await pause(5);
    expect(topicReadState(world.runtime, 'A7').kind).toBe('ready');
    expect(seen).toEqual(['a', 'b']);
    for (let event = 0; event < 20; event += 1) world.changed();
    await pause(TOPIC_READ_DEBOUNCE_MS + 60);
    expect(world.reads).toBe(2);
    leaveA();
    expect(world.subscribers()).toBe(1);
    leaveB();
    expect(world.subscribers()).toBe(0);
    expect(topicReadState(world.runtime, 'A7').kind).toBe('reading');
  });

  it('is read again when `board.changed` arrives through the REAL runtime and store, though the page watches no board view or task', async () => {
    const heard = new Map<string, Set<(payload: unknown) => void>>();
    let reads = 0;
    const client = {
      call: async () => {
        reads += 1;
        return response([task('F1', 'doing')]);
      },
      subscribe: (event: { readonly name: string }, listener: (payload: unknown) => void) => {
        const set = heard.get(event.name) ?? new Set();
        set.add(listener);
        heard.set(event.name, set);
        return () => void set.delete(listener);
      },
    };
    const runtime = boardRuntimeOf(client as unknown as PluginClient);
    let storeCalls = 0;
    runtime.store.subscribe(() => {
      storeCalls += 1;
    });
    const leave = joinTopicRead(runtime, 'A7', () => undefined);
    await pause(5);
    expect(reads).toBe(1);
    const emit = (): void => {
      for (const listener of heard.get('board.changed') ?? []) listener({ projectId: 'unfiled', taskIds: ['F1'] });
    };
    emit();
    emit();
    emit();
    // The store publishes nothing for a task nobody watches: the read must not hang on it.
    expect(storeCalls).toBe(0);
    await pause(TOPIC_READ_DEBOUNCE_MS + 80);
    expect(reads).toBe(2);
    leave();
    emit();
    await pause(TOPIC_READ_DEBOUNCE_MS + 80);
    expect(reads).toBe(2);
  });

  it('is read again when the window gets focus and every 30 s, and both stop with the last panel', async () => {
    const world = fake(async () => response([task('F1', 'doing')]));
    const real = globalThis.setInterval;
    const ticks: [() => void, number][] = [];
    const cleared: unknown[] = [];
    const realClear = globalThis.clearInterval;
    globalThis.setInterval = ((fn: () => void, ms: number) => {
      ticks.push([fn, ms]);
      return real(() => undefined, 1_000_000);
    }) as unknown as typeof setInterval;
    globalThis.clearInterval = ((handle: never) => {
      cleared.push(handle);
      realClear(handle);
    }) as unknown as typeof clearInterval;
    try {
      const leave = joinTopicRead(world.runtime, 'A7', () => undefined);
      await pause(5);
      expect(ticks.map(([, ms]) => ms)).toEqual([TOPIC_READ_REFRESH_MS]);
      ticks[0]?.[0]();
      await pause(TOPIC_READ_DEBOUNCE_MS + 80);
      expect(world.reads).toBe(2);
      globalThis.dispatchEvent(new Event('focus'));
      await pause(TOPIC_READ_DEBOUNCE_MS + 80);
      expect(world.reads).toBe(3);
      leave();
      expect(cleared).toHaveLength(1);
      globalThis.dispatchEvent(new Event('focus'));
      await pause(TOPIC_READ_DEBOUNCE_MS + 80);
      expect(world.reads).toBe(3);
    } finally {
      globalThis.setInterval = real;
      globalThis.clearInterval = realClear;
    }
  });

  it('stops with the last panel: a read still in flight, or an event still waiting, changes nothing', async () => {
    const world = fake(async () => response([task('F1', 'doing')]));
    const seen: string[] = [];
    const leave = joinTopicRead(world.runtime, 'A7', () => seen.push('x'));
    world.changed();
    leave();
    await pause(TOPIC_READ_DEBOUNCE_MS + 60);
    expect(world.reads).toBe(1);
    expect(seen).toEqual([]);
  });

  it('says failed when the read failed, and an older answer never overwrites a newer one', async () => {
    const failing = fake(async () => {
      throw new Error('nope');
    });
    const leave = joinTopicRead(failing.runtime, 'A7', () => undefined);
    await pause(5);
    expect(topicReadState(failing.runtime, 'A7').kind).toBe('failed');
    leave();
    const slow = fake(() => new Promise(resolve => setTimeout(() => resolve(response([task('F1', 'new')])), 120)));
    const leaveSlow = joinTopicRead(slow.runtime, 'A7', () => undefined);
    slow.answer = async () => response([task('F1', 'new'), task('F2', 'new')]);
    slow.changed();
    await pause(TOPIC_READ_DEBOUNCE_MS + 200);
    const state = topicReadState(slow.runtime, 'A7');
    expect(state.kind === 'ready' ? state.read.tasks.length : -1).toBe(2);
    leaveSlow();
  });
});

const draw = async (view: ReturnType<typeof topicTasks>, given: Record<string, unknown> = {}): Promise<HTMLElement> => {
  const Panel = view as (props: PanelProps) => ReactNode;
  mounted = await mount(
    <RouterProvider>
      <Panel {...({ subject: 'A7', ...given } as PanelProps)} />
    </RouterProvider>,
  );
  await settle();
  return mounted.container as HTMLElement;
};

describe('the Tasks tab panel', () => {
  it('draws a lane for each stage a task stands in, each task linked, with its facts, parent and waits', async () => {
    const world = fake(async () =>
      response([
        task('F1', 'doing', { assignee: 'ferret-1', children: ['F2'] }),
        task('F2', 'spec', { parent: 'F1', waits: [{ kind: 'build-after', on: 'F1' }, { kind: 'access' }] }),
        task('F3', 'done', { waits: [{ kind: 'decision' }], kind: null, stage: null }),
      ]),
    );
    const root = await draw(topicTasks(world.runtime));
    expect(root.querySelector('[data-topic-tasks="A7"]')).not.toBeNull();
    expect([...root.querySelectorAll('section[aria-label]')].map(each => each.getAttribute('aria-label'))).toEqual([
      'Spec, 1 task',
      'Doing, 1 task',
      'Done, 1 task',
    ]);
    expect(root.querySelector('[data-task="F1"] a')?.getAttribute('href')).toContain('/task/F1');
    expect(root.querySelector('[data-task="F1"]')?.textContent).toContain('Denisha');
    const child = root.querySelector('[data-task="F2"]') as HTMLElement;
    expect(child.getAttribute('data-depth')).toBe('1');
    expect(child.querySelector('[data-under]')?.textContent).toBe('under Task F1');
    expect(child.textContent).toContain('waits: build-after F1');
    expect(child.textContent).toContain('waits: access');
    const closed = root.querySelector('[data-task="F3"]') as HTMLElement;
    expect(closed.hasAttribute('data-open')).toBe(false);
    expect(closed.textContent).not.toContain('waits:');
  });

  it('opens a task’s page on an ordinary click, under the machine the address is on (the shell router moves the page)', async () => {
    globalThis.history.pushState(null, '', '/d/my-machine/topic/A7');
    const world = fake(async () => response([task('F2', 'doing')]));
    const root = await draw(topicTasks(world.runtime));
    const link = root.querySelector('[data-task="F2"] a') as HTMLElement;
    expect(link.getAttribute('href')).toBe('/d/my-machine/task/F2');
    await interact(() => link.click());
    expect(globalThis.location.pathname).toBe('/d/my-machine/task/F2');
  });

  it('pushes the address itself when no shell router is mounted', async () => {
    globalThis.history.pushState(null, '', '/d/my-machine/topic/A7');
    const world = fake(async () => response([task('F2', 'doing')]));
    const Panel = topicTasks(world.runtime) as (props: PanelProps) => ReactNode;
    const bare = await mount(<Panel {...({ subject: 'A7' } as PanelProps)} />);
    mounted = bare;
    await settle();
    await interact(() => (bare.container.querySelector('[data-task="F2"] a') as HTMLElement).click());
    expect(globalThis.location.pathname).toBe('/d/my-machine/task/F2');
  });

  it('reads the tree ONCE for the lanes and the health line together', async () => {
    const world = fake(async () => response([task('F1', 'doing')]));
    const Lanes = topicTasks(world.runtime) as (props: PanelProps) => ReactNode;
    const Line = topicHealthLine(world.runtime) as (props: PanelProps) => ReactNode;
    mounted = await mount(
      <RouterProvider>
        <Line {...({ subject: 'A7' } as PanelProps)} />
        <Lanes {...({ subject: 'A7' } as PanelProps)} />
      </RouterProvider>,
    );
    await settle();
    expect(world.reads).toBe(1);
    expect(mounted.container.querySelector('[data-health]')).not.toBeNull();
    expect(mounted.container.querySelector('[data-task="F1"]')).not.toBeNull();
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

  it('says when the topic holds more tasks than were listed, and reads again (once) when the board moves', async () => {
    const world = fake(async () => response([task('F1', 'doing')], true));
    const root = await draw(topicTasks(world.runtime));
    expect(root.textContent).toContain('holds more tasks than are listed here');
    await interact(() => {
      world.changed();
      world.changed();
      world.changed();
    });
    await interact(() => pause(TOPIC_READ_DEBOUNCE_MS + 60));
    await settle();
    expect(world.reads).toBe(2);
  });
});

describe('the health line panel', () => {
  it('draws the label, why and how many tasks are open', async () => {
    const world = fake(async () =>
      response([task('F1', 'ready', { waits: [{ kind: 'build-after', on: 'F2' }] }), task('F2', 'doing')]),
    );
    const root = await draw(topicHealthLine(world.runtime));
    const line = root.querySelector('[data-health]') as HTMLElement;
    expect(line.getAttribute('data-health')).toBe('at-risk');
    expect(line.textContent).toContain('At risk');
    expect(line.textContent).toContain('1 blocked');
    expect(line.textContent).toContain('2 of 2 open');
  });

  it('draws On track with no reason and a failed topic in red', async () => {
    const quiet = await draw(topicHealthLine(fake(async () => response([task('F1', 'doing')])).runtime));
    expect(quiet.querySelector('[data-health="on-track"] .kt-badge')?.getAttribute('data-tone')).toBe('ok');
    await mounted?.unmount();
    const bad = await draw(
      topicHealthLine(fake(async () => response([task('F1', 'done', { stage: 'failed' })])).runtime),
    );
    expect(bad.querySelector('.kt-badge')?.getAttribute('data-tone')).toBe('err');
  });

  it('tells the page whether the topic holds tasks and watches: once it is known, and yes where it cannot be read', async () => {
    const watch = task('F2', 'doing', { kind: 'watch' });
    for (const [answer, told] of [
      [() => new Promise(() => undefined), []],
      [async () => response([]), [{ tasks: false, watches: false }]],
      [async () => response([task('F1', 'doing')]), [{ tasks: true, watches: false }]],
      [async () => response([task('F1', 'doing'), watch]), [{ tasks: true, watches: true }]],
      [async () => response([task('F1', 'doing')], true), [{ tasks: true, watches: true }]],
      [async () => Promise.reject(new Error('nope')), [{ tasks: true, watches: true }]],
    ] as const) {
      const heard: unknown[] = [];
      await draw(topicHealthLine(fake(answer).runtime), { onHolds: (holds: unknown) => void heard.push(holds) });
      expect(heard).toEqual([...told]);
      await mounted?.unmount();
    }
    mounted = null;
  });

  it('draws nothing while reading, when the read failed or when the topic has no task', async () => {
    const hanging = fake(() => new Promise(() => undefined));
    expect((await draw(topicHealthLine(hanging.runtime))).querySelector('[data-health]')).toBeNull();
    await mounted?.unmount();
    const empty = fake(async () => response([]));
    expect((await draw(topicHealthLine(empty.runtime))).querySelector('[data-health]')).toBeNull();
  });
});
