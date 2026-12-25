/**
 * An empty lane on the REAL `BoardPage`. A phone reads the one lane under its strip; when that lane holds nothing the projects, their
 * strips and their numbers stay, also when the page is opened again with the lane in the address.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { interact, type Mounted, mount, must, settleUntil } from '@ferretry/app/testing';
import type { TaskView } from '../../../contract/index.ts';
import type { BoardPort } from '../../../app/lib/board-client.ts';
import { DaemonBoardStore } from '../../../app/lib/board-store.ts';
import { THIS_MACHINE } from '../../../app/lib/machine.ts';
import { BoardPage } from '../../../app/views/board-page.tsx';
import { boardTask, COUNTS, deferred, fakeDaemon, fakeEnvironment, fakePort, OTHER_PROJECT, PROJECT } from './board-support.ts';

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const LISTED = [
  { id: PROJECT, name: 'atlas', path: '/a' },
  { id: OTHER_PROJECT, name: 'shed', path: '/b' },
];
const inLane = (id: string, lane: string, projectId = PROJECT): TaskView =>
  boardTask(id, { lane, laneId: lane, projectId, visibility: 'public' });

/** The numbers of each project's lanes, as the machine says them. */
const lanesOf = (tasks: readonly TaskView[]): Record<string, Record<string, number>> => {
  const lanes: Record<string, Record<string, number>> = {};
  for (const task of tasks) {
    const own = (lanes[task.projectId] ??= {});
    own[task.laneId] = (own[task.laneId] ?? 0) + 1;
  }
  return lanes;
};

/** The page on a machine with `tasks`; the search is the address, so a chip pressed opens its lane as in the app. */
const open = async (
  input: { readonly phone: boolean; readonly search: string; readonly tasks?: readonly TaskView[]; readonly listed?: unknown },
  over: Partial<BoardPort> = {},
) => {
  const tasks = input.tasks ?? [];
  const store = new DaemonBoardStore(
    fakePort({
      ...fakeDaemon(tasks).port,
      projects: async () => (input.listed ?? LISTED) as never,
      counts: async () => ({ counts: COUNTS, lanes: lanesOf(tasks), version: 1, quarantined: [] }) as never,
      ...over,
    }),
    fakeEnvironment(),
  );
  let search = input.search;
  const page = () => (
    <BoardPage
      callsigns={new Map()}
      machines={[{ connection: THIS_MACHINE, name: 'Laptop' }]}
      now={0}
      onNavigate={() => undefined}
      onSearch={next => {
        search = next;
      }}
      phone={input.phone}
      search={search}
      store={store}
    />
  );
  view = await mount(page());
  const root = view.container;
  const strips = () => [...root.querySelectorAll('[role="tablist"]')];
  const chip = (lane: string, at = 0) =>
    must(strips()[at]?.querySelector<HTMLButtonElement>(`[data-lane="${lane}"]`), `the ${lane} chip`);
  const press = async (lane: string) => {
    await interact(() => chip(lane).click());
    await must(view, 'the page').render(page());
  };
  const says = (words: string) => settleUntil(() => root.textContent?.includes(words) === true, words, interact);
  return { root, strips, chip, press, says };
};

describe('an empty lane on a phone', () => {
  it('opened again with the lane in the address, keeps the strip and its numbers, and the way to the tasks', async () => {
    const page = await open({
      phone: true,
      search: 'at=built',
      listed: [LISTED[0]],
      tasks: [inLane('F1', 'doing'), inLane('F2', 'doing')],
    });
    await page.says('Nothing in Built');
    expect(page.root.textContent).not.toContain('No project has a board yet.');
    expect(page.root.textContent).not.toContain('No tasks match.');
    expect(page.chip('doing').textContent).toContain('2');
    expect(page.chip('built').textContent).toContain('0');
    await page.press('doing');
    await settleUntil(() => page.root.querySelector('[data-task="F1"]') !== null, 'the task of the other lane', interact);
    expect(page.root.textContent).not.toContain('Nothing in');
  });

  it('with several projects, keeps every one in the same order whichever lane is read', async () => {
    const page = await open({
      phone: true,
      search: 'at=built',
      tasks: [inLane('F1', 'doing'), inLane('F2', 'built', OTHER_PROJECT)],
    });
    await settleUntil(() => page.root.querySelector('[data-task="F2"]') !== null, 'the built task', interact);
    expect(page.strips()).toHaveLength(2);
    const order = () => {
      const text = page.root.textContent ?? '';
      return text.indexOf('atlas') < text.indexOf('shed');
    };
    expect(order()).toBe(true);
    expect(page.root.textContent).toContain('Nothing in Built');
    expect(page.chip('doing').textContent).toContain('1');
    await page.press('doing');
    await settleUntil(() => page.root.querySelector('[data-task="F1"]') !== null, 'the doing task', interact);
    expect(page.strips()).toHaveLength(2);
    expect(order()).toBe(true);
    expect(page.root.textContent).toContain('Nothing in Doing');
  });

  it('a lane the board does not show, or does not have, is not stood on: the first lane with a task is', async () => {
    for (const at of ['done', 'no-such-lane']) {
      const page = await open({ phone: true, search: `at=${at}`, listed: [LISTED[0]], tasks: [inLane('F1', 'doing')] });
      await settleUntil(() => page.root.querySelector('[data-task="F1"]') !== null, `the task, from at=${at}`, interact);
      await view?.unmount();
      view = null;
    }
  });

  it('of a machine that is away, keeps the strip and says which tasks are not here', async () => {
    const silent = deferred<never>();
    const away = async () => await silent.promise;
    const page = await open(
      { phone: true, search: 'at=built' },
      {
        projects: away,
        version: away,
        counts: away,
        find: away,
        peekCounts: async () => ({
          body: { counts: COUNTS, lanes: { [PROJECT]: { doing: 2, spec: 1 } }, version: 1, quarantined: [] },
          savedAt: -3_600_000,
        }),
      },
    );
    await page.says('Nothing in Built');
    expect(page.root.textContent).toContain('A project on Laptop');
    expect(page.root.textContent).not.toContain('No project has a board yet.');
    await page.press('spec');
    await page.says('1 task in Spec, not here yet');
    await page.press('doing');
    await page.says('2 tasks in Doing, not here yet');
  });
});

describe('an empty lane on a desktop', () => {
  it('keeps the lanes of the board beside the one with a task', async () => {
    const page = await open({ phone: false, search: '', listed: [LISTED[0]], tasks: [inLane('F1', 'doing')] });
    await settleUntil(() => page.root.querySelector('[data-task="F1"]') !== null, 'the task', interact);
    expect(page.root.querySelectorAll('.fy-board-lane')).toHaveLength(8);
    expect(page.root.textContent).toContain('Nothing here');
    expect(page.root.textContent).not.toContain('No project has a board yet.');
  });
});

for (const phone of [false, true])
  it(`a machine with no project at all still says so (${phone ? 'phone' : 'desktop'})`, async () => {
    const page = await open({ phone, search: phone ? 'agents=1&at=built' : 'agents=1', listed: [] });
    await page.says('No project has a board yet.');
    expect(page.strips()).toHaveLength(0);
  });
