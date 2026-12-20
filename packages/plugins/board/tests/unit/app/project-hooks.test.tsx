import { afterEach, describe, expect, test } from 'bun:test';
import { ScreenHrefProvider } from '@ferretry/app';
import { interact, type Mounted, mount } from '@ferretry/app/testing';
import { DaemonBoardStore } from '../../../app/lib/board-store.ts';
import { projectHooks } from '../../../app/views/project-hooks.tsx';
import type { BoardRuntime } from '../../../app/views/runtime.ts';
import {
  agendaOf,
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

interface Served {
  /** Each ferret's agenda (by ferret id), or an error to throw. */
  readonly agendas?: Readonly<Record<string, unknown>>;
  readonly roster?: unknown;
}

const runtimeWith = (tasks: ReturnType<typeof boardTask>[], served: Served = {}): BoardRuntime => {
  const port = fakePort({
    ...servedBoard(async () => boardAnswer(tasks, { projectId: PROJECT, laneSet: laneSetFor() })),
    projects: async () => [{ id: PROJECT, name: 'ferretry', path: null, laneSet: laneSetFor() }],
  });
  const answer = (value: unknown): unknown => {
    if (value instanceof Error) throw value;
    return value;
  };
  return {
    client: {
      call: (async (route: string, init?: { params?: { ferretId?: string } }) => {
        if (route === 'GET /v1/ferrets/:ferretId/agenda')
          return answer(served.agendas?.[init?.params?.ferretId ?? ''] ?? agendaOf());
        if (route === 'GET /v1/ferrets') return answer(served.roster ?? []);
        return null;
      }) as never,
    },
    store: new DaemonBoardStore(port, fakeEnvironment()),
    ferrets: async () => [{ id: 'ferret-1', name: 'hayden' }],
  };
};

const waiting = (id: string, extra: Record<string, unknown> = {}) => boardTask(id, { laneId: 'tested', ...extra });

const href = (_daemon: string, plugin: string, screen: string, params: Readonly<Record<string, string>> = {}) =>
  `/d/box/${plugin}/${screen}${params.ask === undefined ? '' : `/${params.ferret}/${params.ask}`}`;

const asking = (...ids: string[]) => ({ 'ferret-1': agendaOf(...ids.map(id => ({ id }))) });
const OWN_ROSTER = [
  { id: 'ferret-1', projectId: PROJECT },
  { id: 'ferret-2', projectId: 'elsewhere' },
];

describe('what Board gives a project’s page: what waits on the owner', () => {
  const reportsOf = async (tasks: ReturnType<typeof boardTask>[], served: Served = {}): Promise<unknown[]> => {
    const seen: unknown[] = [];
    const { source: Source } = projectHooks(runtimeWith(tasks, served)).needsAsks;
    view = await mount(
      <ScreenHrefProvider href={href}>
        <Source daemon="box" project={PROJECT} report={need => seen.push(need)} />
      </ScreenHrefProvider>,
    );
    await interact(() => flush());
    await interact(() => flush());
    return seen;
  };

  test('starts as loading, then says ready and zero when no task waits and no ask does', async () => {
    const seen = await reportsOf([boardTask('F1')]);
    expect(seen[0]).toEqual({ state: 'loading' });
    expect(seen.at(-1)).toMatchObject({ state: 'ready', need: { count: 0 } });
  });

  test('counts a task waiting to be tested, and a tap opens that task when it is the only one', async () => {
    const seen = await reportsOf([waiting('F1'), boardTask('F2')]);
    expect(seen.at(-1)).toEqual({ state: 'ready', need: { count: 1, to: '/d/box/task/F1' } });
  });

  test('sends a tap to the project’s board, at that lane, when several wait', async () => {
    const seen = await reportsOf([waiting('F1'), waiting('F2')]);
    expect(seen.at(-1)).toEqual({ state: 'ready', need: { count: 2, to: `/d/box/board/${PROJECT}?lane=tested` } });
  });

  test('counts an open owner ask of this project’s ferrets, and a tap opens that ask', async () => {
    const seen = await reportsOf([boardTask('F1')], { agendas: asking('A1'), roster: OWN_ROSTER });
    expect(seen.at(-1)).toEqual({ state: 'ready', need: { count: 1, to: '/d/box/agenda/agenda-ask/ferret-1/A1' } });
  });

  test('leaves out an ask of another project’s ferret, and counts an ask a waiting task stands for once', async () => {
    const standing = waiting('F1', { openAsks: [{ ferret: 'ferret-1', id: 'A1' }] });
    const seen = await reportsOf([standing], {
      agendas: { ...asking('A1'), 'ferret-2': agendaOf({ id: 'A2' }) },
      roster: OWN_ROSTER,
    });
    expect(seen.at(-1)).toEqual({ state: 'ready', need: { count: 1, to: '/d/box/task/F1' } });
  });

  test('opens the Agenda when several things wait and one is an ask', async () => {
    const seen = await reportsOf([waiting('F1')], { agendas: asking('A1'), roster: OWN_ROSTER });
    expect(seen.at(-1)).toEqual({ state: 'ready', need: { count: 2, to: '/d/box/agenda/agenda' } });
  });

  test('says failed, never zero, when the asks could not be read; keeps counting the tasks as off when refused', async () => {
    const broken = await reportsOf([waiting('F1')], { roster: new Error('unreachable') });
    expect(broken.at(-1)).toEqual({ state: 'failed' });
    await view?.unmount();
    const refused = await reportsOf([waiting('F1')], { roster: Object.assign(new Error('no'), { status: 403 }) });
    expect(refused.at(-1)).toEqual({ state: 'ready', need: { count: 1, to: '/d/box/task/F1' } });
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
