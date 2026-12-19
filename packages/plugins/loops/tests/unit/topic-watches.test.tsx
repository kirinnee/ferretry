/**
 * THE WATCHES TAB (Work E16): which tasks of a topic are watches, each one's stored watch read through Loops' own route, the quiet line, and
 * what the panel says while reading, when the topic cannot be read, and when no watch runs.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount } from '@ferretry/app/testing';
import { RouterProvider } from '@ferretry/app/testing/router';
import type { PanelProps } from '@ferretry/kernel/manifest';
import type { ReactNode } from 'react';
import { quietLine, readTopicWatches } from '../../app/lib/topic-watches.ts';
import { topicWatches } from '../../app/views/topic-watches.tsx';
import { createSurfaces } from '../../app/views/surfaces.tsx';
import { spec } from '../support/watch-rig.ts';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const task = (id: string, kind: string | undefined) => ({
  ...(kind === undefined ? {} : { work: { kind, stage: 'work' } }),
  id,
  title: `Task ${id}`,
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
        if (route === 'GET /v1/board/topics/:ask') return { ask: 'A7', tasks, more: false };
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

const draw = async (client: unknown): Promise<HTMLElement> => {
  const Panel = topicWatches(client as never) as (props: PanelProps) => ReactNode;
  mounted = await mount(
    <RouterProvider>
      <Panel {...({ subject: 'A7' } as PanelProps)} />
    </RouterProvider>,
  );
  for (let turn = 0; turn < 10; turn += 1) await interact(() => new Promise(resolve => setTimeout(resolve, 0)));
  return mounted.container as HTMLElement;
};

describe('the Watches panel', () => {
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
      'Checked 120 times, 1 wake. 119 quiet in a row since Dec 18',
    );
    expect(first.querySelector('[data-last]')?.textContent).toContain('quiet.');
    expect(first.querySelector('a')?.getAttribute('href')).toContain('/task/F1');
    const second = root.querySelector('[data-watch="F2"]') as HTMLElement;
    expect(second.textContent).toContain('Ended, waiting for approval. The window passed, with wakes.');
    expect(second.querySelector('[data-last]')?.textContent).toContain('woke the lead');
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
  it('builds the one panel over the machine’s client', () => {
    expect(Object.keys(createSurfaces({ call: async () => ({}) } as never).panels)).toEqual(['topic-watches']);
  });
});
