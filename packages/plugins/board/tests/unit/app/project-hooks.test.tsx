import { afterEach, describe, expect, test } from 'bun:test';
import { interact, type Mounted, mount } from '@ferretry/app/testing';
import { DaemonBoardStore } from '../../../app/lib/board-store.ts';
import { projectHooks } from '../../../app/views/project-hooks.tsx';
import type { BoardRuntime } from '../../../app/views/runtime.ts';
import {
  boardAnswer,
  boardTask,
  fakeEnvironment,
  fakePort,
  flush,
  laneSetFor,
  PROJECT,
  servedBoard,
} from './board-support.ts';

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const runtimeWith = (tasks: ReturnType<typeof boardTask>[]): BoardRuntime => {
  const port = fakePort({
    ...servedBoard(async () => boardAnswer(tasks, { projectId: PROJECT, laneSet: laneSetFor() })),
    projects: async () => [{ id: PROJECT, name: 'ferretry', path: null, laneSet: laneSetFor() }],
  });
  return {
    client: { call: (async () => null) as never },
    store: new DaemonBoardStore(port, fakeEnvironment()),
    ferrets: async () => [{ id: 'ferret-1', name: 'hayden' }],
  };
};

const waiting = (id: string) => boardTask(id, { laneId: 'tested' });

describe('what Board gives a project’s page: the asks waiting on the owner', () => {
  const reportsOf = async (tasks: ReturnType<typeof boardTask>[]): Promise<unknown[]> => {
    const seen: unknown[] = [];
    const { source: Source } = projectHooks(runtimeWith(tasks)).needsAsks;
    view = await mount(<Source daemon="box" project={PROJECT} report={need => seen.push(need)} />);
    await interact(() => flush());
    await interact(() => flush());
    return seen;
  };

  test('says nothing needs the owner when no task waits in the owner’s lane', async () => {
    const seen = await reportsOf([boardTask('F1')]);
    expect(seen.at(-1)).toBeNull();
  });

  test('counts a task waiting to be tested, and a tap opens that task when it is the only one', async () => {
    const seen = await reportsOf([waiting('F1'), boardTask('F2')]);
    expect(seen.at(-1)).toEqual({ count: 1, to: '/d/box/task/F1' });
  });

  test('sends a tap to the project’s board, at that lane, when several wait', async () => {
    const seen = await reportsOf([waiting('F1'), waiting('F2')]);
    expect(seen.at(-1)).toEqual({ count: 2, to: `/d/box/board/${PROJECT}?lane=tested` });
  });
});

describe('what Board gives a project’s page: the Board tab', () => {
  test('draws the board narrowed to the project and leaves the address bar to the project page', async () => {
    window.history.replaceState(null, '', `/d/box/projects/${PROJECT}?tab=board`);
    const { panel: Panel } = projectHooks(runtimeWith([boardTask('F1')])).board;
    view = await mount(<Panel daemon="box" project={PROJECT} />);
    await interact(() => flush());
    await interact(() => flush());
    expect(view.container.querySelector('[class*="fy-board"]')).not.toBeNull();
    expect(window.location.search).toBe('?tab=board');
    // The tab names its project again when the page moves to another project on the same daemon.
    await view.render(<Panel daemon="box" project="00000000-0000-4000-8000-000000000002" />);
    await interact(() => flush());
    expect(view.container.querySelector('[class*="fy-board"]')).not.toBeNull();
  });
});
