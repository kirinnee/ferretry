/**
 * An empty lane on the REAL `BoardPage`. A phone reads the one lane under its strip; when that lane holds nothing the projects, their
 * strips and their numbers stay, also when the page is opened again with the lane in the address.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { interact, type Mounted, mount, must, settleUntil } from '@ferretry/app/testing';
import type { TaskView } from '../../../contract/index.ts';
import type { BoardPort } from '../../../app/lib/board-client.ts';
import { BOARD_DERIVE_MS, DaemonBoardStore } from '../../../app/lib/board-store.ts';
import { THIS_MACHINE } from '../../../app/lib/machine.ts';
import { BoardPage } from '../../../app/views/board-page.tsx';
import {
  boardTask,
  COUNTS,
  deferred,
  fakeDaemon,
  fakeEnvironment,
  fakePort,
  kanbanMemory,
  OTHER_PROJECT,
  PROJECT,
} from './board-support.ts';
import { staleMarkGrace } from '@ferretry/app/ui';
// The mark waits for a computer to be silent a while before it says so (staleMarkGrace); these rows are about what it says, so it does not wait.
beforeAll(() => {
  staleMarkGrace.ms = 0;
});
afterAll(() => {
  staleMarkGrace.ms = 8_000;
});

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
    const own = lanes[task.projectId] ?? {};
    own[task.laneId] = (own[task.laneId] ?? 0) + 1;
    lanes[task.projectId] = own;
  }
  return lanes;
};

/** The page on a machine with `tasks`; the search is the address, so a chip pressed opens its lane as in the app. */
const open = async (
  input: {
    readonly phone: boolean;
    readonly search: string;
    readonly tasks?: readonly TaskView[];
    readonly listed?: unknown;
  },
  over: Partial<BoardPort> = {},
) => {
  const daemon = fakeDaemon(input.tasks ?? []);
  const machine = daemon.on(THIS_MACHINE);
  const clock = fakeEnvironment();
  const store = new DaemonBoardStore(
    fakePort({
      ...daemon.port,
      projects: async () => (input.listed ?? LISTED) as never,
      counts: async () =>
        ({
          counts: COUNTS,
          lanes: lanesOf([...machine.tasks.values()]),
          version: machine.log.length,
          quarantined: [],
        }) as never,
      ...over,
    }),
    clock,
  );
  let search = input.search;
  const page = () => (
    <BoardPage
      viewMemory={kanbanMemory()}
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
  /** A finger drawn to the left across the lane: the next one. */
  const swipe = async () => {
    const panel = must(root.querySelector('[role="tabpanel"]'), 'the lane');
    const at = (type: string, clientX: number) =>
      new PointerEvent(type, { bubbles: true, pointerId: 1, clientX, clientY: 300 });
    await interact(() => {
      panel.dispatchEvent(at('pointerdown', 300));
      panel.dispatchEvent(at('pointerup', 120));
    });
    await must(view, 'the page').render(page());
  };
  /** The page's next look at the machine. */
  const beat = async () =>
    await interact(() => {
      clock.advance(BOARD_DERIVE_MS);
      clock.fire();
    });
  const says = (words: string) => settleUntil(() => root.textContent?.includes(words) === true, words, interact);
  return { root, strips, chip, press, swipe, beat, machine, says };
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
    await settleUntil(
      () => page.root.querySelector('[data-task="F1"]') !== null,
      'the task of the other lane',
      interact,
    );
    expect(page.root.textContent).not.toContain('Nothing in');
  });

  for (const way of ['tap', 'swipe'] as const)
    it(`reached by a ${way}, keeps the strip and the way back`, async () => {
      const page = await open({ phone: true, search: 'at=doing', listed: [LISTED[0]], tasks: [inLane('F1', 'doing')] });
      await settleUntil(() => page.root.querySelector('[data-task="F1"]') !== null, 'the task', interact);
      await (way === 'tap' ? page.press('built') : page.swipe());
      await page.says('Nothing in Built');
      expect(page.chip('doing').textContent).toContain('1');
      await page.press('doing');
      await settleUntil(() => page.root.querySelector('[data-task="F1"]') !== null, 'the task again', interact);
    });

  it('emptied while it is looked at, says so and keeps the strip: with a task elsewhere, and with none left at all', async () => {
    for (const elsewhere of [true, false]) {
      const page = await open({
        phone: true,
        search: 'at=doing',
        listed: [LISTED[0]],
        tasks: [inLane('F1', 'doing'), ...(elsewhere ? [inLane('F2', 'spec')] : [])],
      });
      await settleUntil(() => page.root.querySelector('[data-task="F1"]') !== null, 'the last task', interact);
      page.machine.remove('F1');
      await page.beat();
      await page.says('Nothing in Doing');
      expect(page.chip('doing').textContent).toContain('0');
      expect(page.chip('spec').textContent).toContain(elsewhere ? '1' : '0');
      expect(page.root.textContent).not.toContain('No project has a board yet.');
      await view?.unmount();
      view = null;
    }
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
      await settleUntil(
        () => page.root.querySelector('[data-task="F1"]') !== null,
        `the task, from at=${at}`,
        interact,
      );
      await view?.unmount();
      view = null;
    }
  });

  for (const refuses of [false, true])
    it(`of a machine that is away (${refuses ? 'the read fails' : 'no answer'}), keeps the strip and says which tasks are not here`, async () => {
      const silent = deferred<never>();
      const away = async () => {
        if (refuses) throw new Error('the connection was lost');
        return await silent.promise;
      };
      const page = await open(
        { phone: true, search: 'at=built' },
        {
          projects: away,
          version: async () => (refuses ? null : await silent.promise),
          counts: away,
          find: away,
          changes: away,
          peekCounts: async () => ({
            body: { counts: COUNTS, lanes: { [PROJECT]: { doing: 2, spec: 1 } }, version: 1, quarantined: [] },
            savedAt: -3_600_000,
          }),
        },
      );
      if (refuses) await page.says('The board could not be read.');
      await page.says('Nothing in Built');
      expect(page.root.textContent).toContain('A project on Laptop');
      expect(page.root.textContent).not.toContain('No project has a board yet.');
      await page.press('spec');
      await page.says('1 task in Spec, not here yet');
      await page.press('doing');
      if (refuses) await page.says('The board could not be read.');
      await page.says('2 tasks in Doing, not here yet');
      expect(page.root.textContent?.includes('Try again')).toBe(refuses);
    });

  it('of a machine that is away, stands under the name this device kept; a project with none keeps the plain words', async () => {
    const silent = deferred<never>();
    const away = async () => await silent.promise;
    const page = await open(
      { phone: true, search: 'at=built' },
      {
        projects: away,
        version: away,
        counts: away,
        find: away,
        changes: away,
        peekCounts: async () => ({
          body: {
            counts: COUNTS,
            lanes: { [PROJECT]: { doing: 2 }, [OTHER_PROJECT]: { doing: 1 } },
            version: 1,
            quarantined: [],
          },
          savedAt: -3_600_000,
        }),
        peekProjectNames: async () => [{ id: PROJECT, name: 'atlas' }],
      },
    );
    await page.says('Nothing in Built');
    await page.says('atlas');
    expect(page.strips()).toHaveLength(2);
    expect(page.root.textContent).toContain('A project on Laptop');
    expect(page.root.textContent).not.toContain('shed');
    expect(page.root.textContent).toContain('Some project names were not kept on this device.');
  });
});

describe('an empty lane on a desktop', () => {
  it('keeps the lanes of the board beside the one with a task', async () => {
    const page = await open({ phone: false, search: '', listed: [LISTED[0]], tasks: [inLane('F1', 'doing')] });
    await settleUntil(() => page.root.querySelector('[data-task="F1"]') !== null, 'the task', interact);
    expect(page.root.querySelectorAll('.fy-board-lane')).toHaveLength(8);
    expect(page.root.querySelectorAll('.fy-board-lane[data-empty]')).toHaveLength(7);
    expect(page.root.textContent).not.toContain('Nothing here');
    expect(page.root.textContent).not.toContain('No project has a board yet.');
  });
});

for (const phone of [false, true])
  it(`a machine with no project at all still says so (${phone ? 'phone' : 'desktop'})`, async () => {
    const page = await open({ phone, search: phone ? 'agents=1&at=built' : 'agents=1', listed: [] });
    await page.says('No project has a board yet.');
    expect(page.strips()).toHaveLength(0);
  });
