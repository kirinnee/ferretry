import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { ShellContext } from '@ferretry/app';
import { ensureDom, interact, mount, type Mounted, WithViewPlace } from '@ferretry/app/testing';
import { forgetFoldStores, revealFold } from '@ferretry/app/ui';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { AskRowSchema } from '@ferretry/core-asks/contract/v2';
import { z } from 'zod';
import { createAskToMergedPanel } from '../../../rounds/app/features/ask-to-merged/view.tsx';
import { ferretSummary } from '@ferretry/core-ferrets/contract/testing';
import { taskView as boardTask } from '../support/task-view.ts';

ensureDom();
let mounted: Mounted | null = null;
beforeEach(() => {
  window.localStorage.clear();
  forgetFoldStores();
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});
const flush = async () => {
  for (let n = 0; n < 12; n++) await Promise.resolve();
};
const refused = (status: number) => Object.assign(new Error('refused'), { status });

/** A daemon that answers the task and its history, and refuses or fails what `broken` names. */
const daemon = (broken: Readonly<Record<string, number>> = {}, answers: Readonly<Record<string, unknown>> = {}) => {
  const asked: string[] = [];
  const client: Pick<PluginClient, 'call'> = {
    call: async <T,>(route: string) => {
      asked.push(route);
      const status = broken[route];
      if (status !== undefined) throw refused(status);
      if (route in answers) return answers[route] as T;
      if (route === 'GET /v1/board/tasks/:taskId') return { task: boardTask('F7') } as T;
      if (route === 'GET /v1/board/tasks/:taskId/history')
        return { events: boardTask('F7').history, before: null } as T;
      throw refused(404);
    },
  };
  return { client, asked };
};

const open = async (root: HTMLElement) => {
  await interact(() => (root.querySelector('[data-fold-toggle]') as HTMLElement).click());
  await flush();
};

describe('the "From ask to merge" section', () => {
  test('is closed and asks the daemon nothing until it is opened', async () => {
    const { client, asked } = daemon();
    const Panel = createAskToMergedPanel(client);
    mounted = await mount(<Panel subject="F7" />);
    await flush();
    expect(asked).toEqual([]);
    expect(mounted.container.textContent).toContain('From ask to merge');
    await open(mounted.container);
    expect(asked).toContain('GET /v1/board/tasks/:taskId');
  });

  test('gives way where the machine runs DORA, whose section answers the same, and stands where it does not', async () => {
    const shell = (listed: boolean) => {
      const surfaces = [{ id: 'dora', manifest: {} }];
      const runtime = {
        surfaces,
        listedSurfaces: () => (listed ? surfaces : []),
        standing: () => (listed ? { state: 'allowed' } : { state: 'blocked', reason: 'off' }),
        subscribe: () => () => undefined,
      };
      return { runtime } as never;
    };
    const Panel = createAskToMergedPanel(daemon().client);
    for (const listed of [true, false]) {
      mounted = await mount(
        <ShellContext.Provider value={shell(listed)}>
          <WithViewPlace place={{ daemon: 'd1', machine: 'd1', online: true } as never}>
            <Panel subject="F7" />
          </WithViewPlace>
        </ShellContext.Provider>,
      );
      expect((mounted.container.textContent ?? '').includes('From ask to merge')).toBe(!listed);
      await mounted.unmount();
      mounted = null;
    }
  });

  test('a jump into the section opens it, and a closed one has no line (its figure is only known by reading)', async () => {
    const { client, asked } = daemon();
    const Panel = createAskToMergedPanel(client);
    mounted = await mount(<Panel subject="F7" />);
    expect(mounted.container.querySelector('[data-fold-summary]')).toBeNull();
    await interact(() => revealFold('task-detail', 'ask-to-merged'));
    await flush();
    expect(asked).toContain('GET /v1/board/tasks/:taskId');
  });

  test('draws what was read and names a lane it may not read, instead of an empty one', async () => {
    const { client } = daemon({ 'GET /v1/rounds/:task': 403, 'GET /v1/agenda/asks': 500 });
    const Panel = createAskToMergedPanel(client);
    mounted = await mount(<Panel subject="F7" />);
    await open(mounted.container);
    const text = mounted.container.textContent ?? '';
    expect(text).toContain('Open for');
    expect(text).toContain('Reviews: not available to you.');
    expect(text).toContain('Waiting for you: could not be read.');
    expect(text).toContain('Pull request: none linked.');
  });

  test('reads its questions beside an open notice about the task, which carries what only the Agenda says of it', async () => {
    const asked = {
      id: 'A7',
      ref: '^A7',
      type: 'yesno',
      state: 'open',
      title: 'Paint the shed today?',
      urgency: 1,
      waiting: 'owner',
      about: { kind: 'task', ref: 'F7' },
      raisedBy: 'agent',
      from: 'f1',
      at: '2026-12-20T09:00:00.000Z',
    };
    const notice = { ...asked, id: 'A8', ref: '^A8', type: 'notice', title: 'The shed is painted', version: 1 };
    expect(z.array(AskRowSchema).safeParse([asked, notice]).error).toBeUndefined();
    const { client } = daemon(
      {},
      { 'GET /v1/agenda/asks': { rows: [asked, { ...notice, noticeAs: 'counts' }], next: null } },
    );
    const Panel = createAskToMergedPanel(client);
    mounted = await mount(<Panel subject="F7" />);
    await open(mounted.container);
    const text = mounted.container.textContent ?? '';
    expect(text).not.toContain('Waiting for you: could not be read.');
    expect(text).toContain('Paint the shed today?');
    expect(text).not.toContain('The shed is painted');
  });

  test('a task nobody may read says so', async () => {
    const { client } = daemon({ 'GET /v1/board/tasks/:taskId': 403 });
    const Panel = createAskToMergedPanel(client);
    mounted = await mount(<Panel subject="F7" />);
    await open(mounted.container);
    expect(mounted.container.textContent).toContain('Not available to you.');
  });
  test('a ferret held the task with no assigned event: its REAL summary (every field a daemon serves) is read and it is drawn', async () => {
    const actor = { kind: 'owner' } as const;
    const events = [
      { seq: 1, at: '2026-12-20T09:00:00.000Z', actor, type: 'created', laneId: 'new' },
      {
        seq: 2,
        at: '2026-12-20T10:00:00.000Z',
        actor,
        type: 'staged',
        from: 'triage',
        to: 'work',
        reason: null,
        lane: 'doing',
      },
    ];
    const client: Pick<PluginClient, 'call'> = {
      call: async <T,>(route: string) => {
        if (route === 'GET /v1/board/tasks/:taskId')
          return {
            card: boardTask('F7', { assignee: 'mara', history: events, work: { kind: 'make', stage: 'work' } }),
          } as T;
        if (route === 'GET /v1/board/tasks/:taskId/history') return { events, before: null } as T;
        if (route === 'GET /v1/ferrets/:ferretId')
          return ferretSummary({ id: 'mara', name: 'Mara', createdAt: '2026-12-20T09:55:00.000Z' }) as T;
        throw refused(404);
      },
    };
    const Panel = createAskToMergedPanel(client);
    mounted = await mount(<Panel subject="F7" />);
    await open(mounted.container);
    const text = mounted.container.textContent ?? '';
    expect(text).toContain("Helpers are in each ferret's Pack.");
    expect(text).toContain('Mara');
  });
});
