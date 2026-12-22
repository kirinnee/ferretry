import { afterEach, describe, expect, test } from 'bun:test';
import { ensureDom, interact, mount, type Mounted } from '@ferretry/app/testing';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { createAskToMergedPanel } from '../../app/features/ask-to-merged/view.tsx';
import { CardViewSchema } from '@ferretry/plugin-board/contract';

const AT = '2026-12-20T09:00:00.000Z';
const LEAD = 'mvudnuly-ec442385';
const actor = { kind: 'ferret', name: LEAD, ferret: LEAD } as const;
/** A valid task as a daemon serves it. */
const boardTask = (id: string) =>
  CardViewSchema.parse({
    format: 1,
    id,
    machineId: 'box',
    projectId: '00000000-0000-4000-8000-000000000001',
    laneId: 'doing',
    lane: 'doing',
    work: { kind: 'make', stage: 'work' },
    badges: [],
    kind: 'feature',
    title: id,
    summary: '',
    ask: { text: 'do it', source: `session:${LEAD}` },
    clarifications: [],
    premise: '',
    context: '',
    terms: [],
    brief: '',
    owner: LEAD,
    assignee: null,
    parent: null,
    dependsOn: [],
    blocked: null,
    dropped: null,
    links: { prs: [], branch: null, commits: [], docs: [] },
    files: [],
    order: null,
    createdAt: AT,
    createdBy: actor,
    history: [{ seq: 1, at: AT, actor, type: 'created', laneId: 'new' }],
    lastTouchedAt: AT,
    touchedBy: LEAD,
    activity: 'active',
    rollup: {
      children: 0,
      byCategory: { backlog: 0, active: 0, shipped: 0, verify: 0, closed: 0 },
      active: 0,
      lastTouchedAt: null,
    },
    openAsks: [],
    blockedBy: [],
    blocks: [],
    shippedIn: null,
    askedBy: 'person',
  });

ensureDom();
let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});
const flush = async () => {
  for (let n = 0; n < 12; n++) await Promise.resolve();
};
const refused = (status: number) => Object.assign(new Error('refused'), { status });

/** A daemon that answers the task and its history, and refuses or fails what `broken` names. */
const daemon = (broken: Readonly<Record<string, number>> = {}) => {
  const asked: string[] = [];
  const client: Pick<PluginClient, 'call'> = {
    call: async <T,>(route: string) => {
      asked.push(route);
      const status = broken[route];
      if (status !== undefined) throw refused(status);
      if (route === 'GET /v1/board/tasks/:taskId') return { task: boardTask('F7') } as T;
      if (route === 'GET /v1/board/tasks/:taskId/history')
        return { events: boardTask('F7').history, before: null } as T;
      throw refused(404);
    },
  };
  return { client, asked };
};

const open = async (root: HTMLElement) => {
  const details = root.querySelector('details') as HTMLDetailsElement;
  await interact(() => {
    details.open = true;
    details.dispatchEvent(new Event('toggle'));
  });
  await flush();
};

describe('the Ask to merged section', () => {
  test('is closed and asks the daemon nothing until it is opened', async () => {
    const { client, asked } = daemon();
    const Panel = createAskToMergedPanel(client);
    mounted = await mount(<Panel subject="F7" />);
    await flush();
    expect(asked).toEqual([]);
    await open(mounted.container);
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

  test('a task nobody may read says so', async () => {
    const { client } = daemon({ 'GET /v1/board/tasks/:taskId': 403 });
    const Panel = createAskToMergedPanel(client);
    mounted = await mount(<Panel subject="F7" />);
    await open(mounted.container);
    expect(mounted.container.textContent).toContain('Not available to you.');
  });
});
