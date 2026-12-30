/**
 * THE WATCHES TAB (Work E16): which tasks of a topic are watches, each one's stored watch read through Loops' own route, the quiet line, and
 * what the panel says while reading, when the topic cannot be read, and when no watch runs.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { ScreenHrefProvider, viewerMoment } from '@ferretry/app';
import {
  ensureDom,
  installManualClock,
  interact,
  type ManualClock,
  type Mounted,
  mount,
  noteClientDaemon,
} from '@ferretry/app/testing';
import { RouterProvider } from '@ferretry/app/testing/router';
import type { PanelProps } from '@ferretry/kernel/manifest';
import type { ReactNode } from 'react';
import { joinTopicWatches, topicWatchesState } from '../../app/lib/topic-share.ts';
import { MAX_TOPIC_CHECKS, quietLine, readTopicWatches, topicChecks } from '../../app/lib/topic-watches.ts';
import { topicChecksPanel } from '../../app/views/topic-checks.tsx';
import { topicWatches } from '../../app/views/topic-watches.tsx';
import { createSurfaces } from '../../app/views/surfaces.tsx';
import { spec } from '../support/watch-rig.ts';

ensureDom();

let mounted: Mounted | null = null;
let clock: ManualClock | undefined;
afterEach(async () => {
  clock?.restore();
  clock = undefined;
  await mounted?.unmount();
  mounted = null;
});

const task = (id: string, kind: string | undefined) => ({
  id,
  title: `Task ${id}`,
  parent: null,
  lane: 'doing',
  stage: kind === undefined ? null : 'work',
  kind: kind ?? null,
  owner: 'lead',
  assignee: null,
  open: true,
  waits: [],
  children: [],
});

const row = (id: string, over: Record<string, unknown> = {}) => ({
  task: id,
  state: 'active',
  approval: 'approved',
  digest: 'a'.repeat(64),
  lead: 'fy-lead',
  creator: 'fy-lead',
  spec: spec(),
  stats: {
    checks: 120,
    wakes: 1,
    quietRun: 119,
    quietSince: '2026-12-18T17:02:00.000Z',
    startedAt: '2026-12-18T17:00:00.000Z',
    failuresInARow: 0,
  },
  brokenReported: false,
  window: { state: 'running', canProve: false },
  recent: [{ tickAt: '2026-12-18T19:00:00.000Z', at: '2026-12-18T19:00:01.000Z', outcome: 'quiet', reason: 'quiet' }],
  ...over,
});

/** A daemon over a table: the topic's tasks, and a watch (or a status to refuse with) per task. */
const daemon = (tasks: ReturnType<typeof task>[], watches: Record<string, unknown>) => {
  const asked: string[] = [];
  return {
    asked,
    client: {
      call: async (route: string, init?: { params?: Record<string, string> }) => {
        asked.push(route);
        if (route === 'GET /v1/board/topics/:ask')
          return {
            topic: { id: 'A7', title: 'A topic', state: 'open' },
            top: tasks.map(each => each.id),
            tasks,
            lanes: {},
            counts: { total: tasks.length, open: tasks.length, closed: 0 },
            todo: [],
            truncated: false,
          };
        const answer = watches[init?.params?.task ?? ''];
        if (typeof answer === 'number') throw Object.assign(new Error('refused'), { status: answer });
        if (answer === 'dropped') throw 'the session dropped';
        return answer;
      },
    },
  };
};

describe('reading a topic’s watches', () => {
  it('lists the watch tasks only, in task id order, each with its watch', async () => {
    const world = daemon([task('F3', 'watch'), task('F1', 'make'), task('F2', 'watch'), task('F9', undefined)], {
      F2: row('F2'),
      F3: row('F3', { state: 'stopped' }),
    });
    const read = await readTopicWatches(world.client as never, 'A7');
    expect(read.map(each => [each.task.id, each.kind])).toEqual([
      ['F2', 'running'],
      ['F3', 'running'],
    ]);
    expect(world.asked).toEqual(['GET /v1/board/topics/:ask', 'GET /v1/watches/:task', 'GET /v1/watches/:task']);
  });

  it('says a watch task with no stored watch has not started, and a watch it cannot read is unreadable', async () => {
    const world = daemon([task('F1', 'watch'), task('F2', 'watch'), task('F3', 'watch'), task('F4', 'watch')], {
      F1: 404,
      F2: 500,
      F3: 'dropped',
      F4: { not: 'a watch' },
    });
    const read = await readTopicWatches(world.client as never, 'A7');
    expect(read.map(each => each.kind)).toEqual(['unstarted', 'unreadable', 'unreadable', 'unreadable']);
  });

  it('fails when the topic’s tasks cannot be read', async () => {
    const client = {
      call: async () => {
        throw new Error('no board');
      },
    };
    await expect(readTopicWatches(client as never, 'A7')).rejects.toThrow('no board');
  });
});

describe('the quiet line', () => {
  const pacific = (instant: string): string => `<${instant}>`;
  const stats = (over: Record<string, unknown>) => row('F1', { stats: { ...row('F1').stats, ...over } }) as never;

  it('says when nothing was checked yet', () => {
    expect(quietLine(stats({ checks: 0, wakes: 0, quietRun: 0, quietSince: undefined }), pacific)).toBe(
      'Not checked yet.',
    );
  });

  it('counts the checks, the wakes and the quiet run since it began', () => {
    expect(quietLine(stats({}), pacific)).toBe(
      'Checked 120 times, 1 wake. 119 quiet in a row since <2026-12-18T17:02:00.000Z>.',
    );
    expect(quietLine(stats({ checks: 1, wakes: 2, quietRun: 0, quietSince: undefined }), pacific)).toBe(
      'Checked 1 time, 2 wakes.',
    );
  });
});

const DAEMON = 'fy_daemon_loops';
/** The shell's route table, as far as a task link needs it: Board's `task` screen under a machine. */
const hrefOf = (daemon: string, plugin: string, screen: string, params?: Readonly<Record<string, string>>) =>
  plugin === 'board' && screen === 'task' ? `/d/${daemon}/task/${params?.id ?? ''}` : undefined;

const draw = async (client: unknown): Promise<HTMLElement> => {
  noteClientDaemon(client as object, DAEMON);
  const Panel = topicWatches(client as never) as (props: PanelProps) => ReactNode;
  mounted = await mount(
    <RouterProvider>
      <ScreenHrefProvider href={hrefOf}>
        <Panel {...({ subject: 'A7' } as PanelProps)} />
      </ScreenHrefProvider>
    </RouterProvider>,
  );
  for (let turn = 0; turn < 10; turn += 1) await interact(() => new Promise(resolve => setImmediate(resolve)));
  return mounted.container as HTMLElement;
};

const drawChecks = async (client: unknown): Promise<HTMLElement> => {
  noteClientDaemon(client as object, DAEMON);
  const Panel = topicChecksPanel(client as never) as (props: PanelProps) => ReactNode;
  mounted = await mount(
    <RouterProvider>
      <ScreenHrefProvider href={hrefOf}>
        <Panel {...({ subject: 'A7' } as PanelProps)} />
      </ScreenHrefProvider>
    </RouterProvider>,
  );
  for (let turn = 0; turn < 10; turn += 1) await interact(() => new Promise(resolve => setImmediate(resolve)));
  return mounted.container as HTMLElement;
};

describe('the Watches panel', () => {
  it('never says that a watch looks while it waits for the yes', async () => {
    const root = await draw(
      daemon([task('F1', 'watch')], {
        F1: row('F1', {
          approval: 'pending',
          stats: { ...row('F1').stats, checks: 0, wakes: 0, quietRun: 0 },
          recent: [],
        }),
      }).client,
    );
    const line = root.querySelector('[data-watch="F1"] .fy-watch__line')?.textContent;
    expect(line).toBe('Not watching yet: it waits for your yes.');
  });

  it('draws each watch: its state, the window, the quiet line and the last check, the task linked to its page', async () => {
    const root = await draw(
      daemon([task('F1', 'watch'), task('F2', 'watch')], {
        F1: row('F1'),
        F2: row('F2', {
          state: 'ended',
          approval: 'pending',
          window: { state: 'passed-with-wakes', canProve: false },
          recent: [
            { tickAt: '2026-12-18T19:00:00.000Z', at: '2026-12-18T19:00:01.000Z', outcome: 'wake', reason: 'ERROR' },
          ],
        }),
      }).client,
    );
    const first = root.querySelector('[data-watch="F1"]') as HTMLElement;
    expect(first.getAttribute('data-state')).toBe('active');
    expect(first.textContent).toContain('Active. The window is open.');
    expect(first.querySelector('[data-quiet]')?.textContent).toContain(
      `Checked 120 times, 1 wake. 119 quiet in a row since ${viewerMoment('2026-12-18T17:02:00.000Z')}`,
    );
    expect(first.querySelector('[data-last]')?.textContent).toContain('quiet.');
    expect(first.querySelector('a')?.getAttribute('href')).toBe(`/d/${DAEMON}/task/F1`);
    const second = root.querySelector('[data-watch="F2"]') as HTMLElement;
    expect(second.textContent).toContain('Ended. The window passed, with wakes.');
    expect(second.querySelector('[data-last]')?.textContent).toContain('found something');
  });

  it('words a stopped watch and one with no check on record', async () => {
    const root = await draw(
      daemon([task('F1', 'watch')], {
        F1: row('F1', { state: 'stopped', window: { state: 'stopped', canProve: false }, recent: [] }),
      }).client,
    );
    expect(root.querySelector('[data-watch="F1"]')?.textContent).toContain('Stopped. Stopped.');
    expect(root.querySelector('[data-last]')?.textContent).toBe('No check on record.');
  });

  it('says a watch task has none started, and one it could not read', async () => {
    const root = await draw(daemon([task('F1', 'watch'), task('F2', 'watch')], { F1: 404, F2: 500 }).client);
    expect(root.querySelector('[data-watch="F1"]')?.textContent).toContain('No watch has been started on this task.');
    expect(root.querySelector('[data-watch="F2"]')?.textContent).toContain('This watch could not be read.');
  });

  it('says it is reading, that none runs, and that the topic could not be read', async () => {
    const hanging = { call: () => new Promise(() => undefined) };
    expect((await draw(hanging)).querySelector('[role="status"]')?.textContent).toBe('Reading the watches…');
    await mounted?.unmount();
    expect(
      (await draw(daemon([task('F1', 'make')], {}).client)).querySelector('[data-empty="topic-watches"]'),
    ).not.toBeNull();
    await mounted?.unmount();
    const failing = {
      call: async () => {
        throw new Error('no board');
      },
    };
    expect((await draw(failing)).querySelector('[role="alert"]')?.textContent).toBe(
      'The watches of this topic could not be read.',
    );
  });
});

describe('the half', () => {
  it('builds the panels over the machine’s client', () => {
    expect(Object.keys(createSurfaces({ call: async () => ({}) } as never).panels)).toEqual([
      'topic-watches',
      'topic-checks',
      'task-watch',
    ]);
  });
});

const checkRow = (at: string, outcome: 'quiet' | 'wake' = 'quiet') => ({
  tickAt: at,
  at,
  outcome,
  reason: 'quiet',
});

describe('the checks of the topic’s watches (the Log tab)', () => {
  it('lists every watch’s recent checks newest first, a tie by task id, and leaves out a watch that never ran', async () => {
    const world = daemon([task('F1', 'watch'), task('F2', 'watch'), task('F3', 'watch'), task('F10', 'watch')], {
      F1: row('F1', { recent: [checkRow('2026-12-18T10:00:00.000Z'), checkRow('2026-12-18T08:00:00.000Z', 'wake')] }),
      F2: row('F2', { recent: [checkRow('2026-12-18T09:00:00.000Z')] }),
      F3: 404,
      F10: row('F10', { recent: [checkRow('2026-12-18T10:00:00.000Z')] }),
    });
    const { checks, more } = topicChecks(await readTopicWatches(world.client as never, 'A7'));
    expect(checks.map(each => [each.task.id, each.check.at])).toEqual([
      ['F1', '2026-12-18T10:00:00.000Z'],
      ['F10', '2026-12-18T10:00:00.000Z'],
      ['F2', '2026-12-18T09:00:00.000Z'],
      ['F1', '2026-12-18T08:00:00.000Z'],
    ]);
    expect(more).toBe(false);
  });

  it('cuts the list at a bound and says so', async () => {
    const recent = Array.from({ length: 20 }, (_, n) => checkRow(new Date(Date.UTC(2026, 11, 18, 0, n)).toISOString()));
    const ids = ['F1', 'F2', 'F3'];
    const world = daemon(
      ids.map(id => task(id, 'watch')),
      Object.fromEntries(ids.map(id => [id, row(id, { recent })])),
    );
    const { checks, more } = topicChecks(await readTopicWatches(world.client as never, 'A7'));
    expect(checks.length).toBe(MAX_TOPIC_CHECKS);
    expect(more).toBe(true);
  });

  it('draws each check with its task, when and what it said', async () => {
    const root = await drawChecks(
      daemon([task('F1', 'watch')], {
        F1: row('F1', { recent: [checkRow('2026-12-18T19:00:00.000Z', 'wake'), checkRow('2026-12-18T18:00:00.000Z')] }),
      }).client,
    );
    const rows = [...root.querySelectorAll('[data-check]')];
    expect(rows.map(each => each.getAttribute('data-outcome'))).toEqual(['wake', 'quiet']);
    expect(rows[0]?.textContent).toContain('found something');
    expect(rows[1]?.textContent).toContain('quiet');
    expect(rows[0]?.querySelector('a')?.getAttribute('href')).toBe(`/d/${DAEMON}/task/F1`);
    expect(root.querySelector('.fy-watch__more')).toBeNull();
  });

  it('says older checks are left out when the list was cut', async () => {
    const recent = Array.from({ length: 20 }, (_, n) => checkRow(new Date(Date.UTC(2026, 11, 18, 0, n)).toISOString()));
    const ids = ['F1', 'F2', 'F3'];
    const root = await drawChecks(
      daemon(
        ids.map(id => task(id, 'watch')),
        Object.fromEntries(ids.map(id => [id, row(id, { recent })])),
      ).client,
    );
    expect(root.querySelector('.fy-watch__more')?.textContent).toBe('Older checks are not listed here.');
  });

  it('draws nothing while reading, when the read failed, or when no watch has checked', async () => {
    expect(
      (await drawChecks({ call: () => new Promise(() => undefined) })).querySelector('[data-topic-checks]'),
    ).toBeNull();
    await mounted?.unmount();
    const failing = {
      call: async () => {
        throw new Error('no board');
      },
    };
    expect((await drawChecks(failing)).querySelector('[data-topic-checks]')).toBeNull();
    await mounted?.unmount();
    expect(
      (await drawChecks(daemon([task('F1', 'watch')], { F1: row('F1', { recent: [] }) }).client)).querySelector(
        '[data-topic-checks]',
      ),
    ).toBeNull();
  });
});

describe('one read for both panels, read again while the page is open', () => {
  it('reads the topic once for any number of panels, again on focus, and stops with the last one', async () => {
    const world = daemon([task('F1', 'watch')], { F1: row('F1') });
    const Watches = topicWatches(world.client as never) as (props: PanelProps) => ReactNode;
    const Checks = topicChecksPanel(world.client as never) as (props: PanelProps) => ReactNode;
    mounted = await mount(
      <RouterProvider>
        <Watches {...({ subject: 'A7' } as PanelProps)} />
        <Checks {...({ subject: 'A7' } as PanelProps)} />
      </RouterProvider>,
    );
    for (let turn = 0; turn < 10; turn += 1) await interact(() => new Promise(resolve => setImmediate(resolve)));
    const topicReads = (): number => world.asked.filter(route => route === 'GET /v1/board/topics/:ask').length;
    expect(topicReads()).toBe(1);
    await interact(() => void globalThis.dispatchEvent(new Event('focus')));
    for (let turn = 0; turn < 10; turn += 1) await interact(() => new Promise(resolve => setImmediate(resolve)));
    expect(topicReads()).toBe(2);
    await mounted.unmount();
    mounted = null;
    await interact(() => void globalThis.dispatchEvent(new Event('focus')));
    expect(topicReads()).toBe(2);
  });

  it('never lets an older answer overwrite a newer one, and says reading for a topic nobody reads', async () => {
    clock = installManualClock();
    let slow = true;
    const client = {
      call: async (route: string, init?: { params?: Record<string, string> }) => {
        if (route === 'GET /v1/board/topics/:ask') {
          const first = slow;
          slow = false;
          if (first) await new Promise(resolve => setTimeout(resolve, 60));
          return {
            topic: { id: 'A7', title: 'A', state: 'open' },
            top: [],
            tasks: first ? [task('F1', 'watch')] : [task('F1', 'watch'), task('F2', 'watch')],
            lanes: {},
            counts: { total: 1, open: 1, closed: 0 },
            todo: [],
            truncated: false,
          };
        }
        return row(init?.params?.task ?? 'F1');
      },
    };
    expect(topicWatchesState(client as never, 'A7').kind).toBe('reading');
    const leave = joinTopicWatches(client as never, 'A7', () => undefined);
    await interact(() => void globalThis.dispatchEvent(new Event('focus')));
    await interact(() => clock?.advance(150));
    const state = topicWatchesState(client as never, 'A7');
    expect(state.kind === 'ready' ? state.watches.length : -1).toBe(2);
    leave();
    expect(topicWatchesState(client as never, 'A7').kind).toBe('reading');
  });
});

describe('a task link', () => {
  const watchesOf = () =>
    daemon([task('F1', 'watch')], { F1: row('F1', { recent: [checkRow('2026-12-18T19:00:00.000Z')] }) });

  it('opens the task’s page, under this machine, on an ordinary click in both panels (the shell router moves the page)', async () => {
    globalThis.history.pushState(null, '', `/d/${DAEMON}/topic/A7`);
    const client = watchesOf().client;
    const watches = await draw(client);
    await interact(() => (watches.querySelector('[data-watch="F1"] a') as HTMLElement).click());
    expect(globalThis.location.pathname).toBe(`/d/${DAEMON}/task/F1`);
    await mounted?.unmount();
    globalThis.history.pushState(null, '', `/d/${DAEMON}/topic/A7`);
    const checks = await drawChecks(watchesOf().client);
    await interact(() => (checks.querySelector('[data-check="F1"] a') as HTMLElement).click());
    expect(globalThis.location.pathname).toBe(`/d/${DAEMON}/task/F1`);
  });

  it('is plain text, never a link to a made-up address, where the shell has no address for the task', async () => {
    const client = watchesOf().client;
    const Panel = topicWatches(client as never) as (props: PanelProps) => ReactNode;
    mounted = await mount(
      <RouterProvider>
        <Panel {...({ subject: 'A7' } as PanelProps)} />
      </RouterProvider>,
    );
    for (let turn = 0; turn < 10; turn += 1) await interact(() => new Promise(resolve => setImmediate(resolve)));
    const root = mounted.container as HTMLElement;
    expect(root.querySelector('[data-watch="F1"] a')).toBeNull();
    expect(root.querySelector('[data-watch="F1"] h3')?.textContent).toContain('F1');
  });
});
