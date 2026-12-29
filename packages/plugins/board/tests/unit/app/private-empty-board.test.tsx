import { afterEach, expect, it } from 'bun:test';
import { interact, type Mounted, mount, must, settleUntil } from '@ferretry/app/testing';
import { boardPrivate } from '../../../app/lib/board-private-preference.ts';
import { DaemonBoardStore } from '../../../app/lib/board-store.ts';
import { THIS_MACHINE } from '../../../app/lib/machine.ts';
import { BoardPage } from '../../../app/views/board-page.tsx';
import {
  boardTask,
  fakeDaemon,
  fakeEnvironment,
  fakePort,
  kanbanMemory,
  laptop,
  PROJECT,
  workstation,
} from './board-support.ts';

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
  boardPrivate.set(false);
});

it('offers private tasks only in an empty filtered view, including Archive, and restores the normal empty state after Show', async () => {
  for (const phone of [false, true])
    for (const kind of ['kanban', 'archive']) {
      const searches: string[] = [];
      const page = (search: string, tasks: ReturnType<typeof boardTask>[] = []) => (
        <BoardPage
          viewMemory={kanbanMemory()}
          callsigns={new Map()}
          machines={[{ connection: THIS_MACHINE, name: 'This machine' }]}
          now={0}
          onNavigate={() => undefined}
          onSearch={next => searches.push(next)}
          phone={phone}
          search={search}
          store={new DaemonBoardStore(fakePort(fakeDaemon(tasks).port), fakeEnvironment())}
        />
      );
      const search = `project=${PROJECT}&view=${kind}&agents=0`;
      view = await mount(page(search));
      const root = view.container;
      await settleUntil(() => root.querySelector('[data-private-empty]') !== null, 'public empty state', interact);
      expect(root.querySelector('[data-private-empty]')?.textContent).toBe(
        'No public tasks in this view. Show private tasks',
      );
      if (kind === 'kanban') expect(root.querySelectorAll('.fy-board-lane')).toHaveLength(phone ? 0 : 8);
      await interact(() =>
        must(root.querySelector<HTMLButtonElement>('[data-private-empty] button'), 'Show private tasks').click(),
      );
      expect(searches.at(-1)).toContain('agents=1');
      await view.render(page(must(searches.at(-1), 'the changed filter')));
      const normal = kind === 'archive' ? 'Nothing closed yet.' : 'No tasks match.';
      await settleUntil(() => root.textContent?.includes(normal) === true, 'normal empty state', interact);
      expect(root.querySelector('[data-private-empty]')).toBeNull();
      const lane = kind === 'archive' ? 'done' : 'new';
      await view.render(
        page(search, [
          boardTask('F1', {
            visibility: 'public',
            lane,
            laneId: lane,
            work: { kind: 'make', stage: kind === 'archive' ? 'done' : 'triage' },
          }),
        ]),
      );
      await settleUntil(() => root.querySelector('[data-task="F1"]') !== null, 'visible public task', interact);
      expect(root.querySelector('[data-private-empty]')).toBeNull();
      await view.unmount();
      view = null;
    }
});

it('keeps its own words when public tasks exist but none are linked or match the search', async () => {
  const page = (search: string, tasks: ReturnType<typeof boardTask>[]) => (
    <BoardPage
      viewMemory={kanbanMemory()}
      callsigns={new Map()}
      machines={[{ connection: THIS_MACHINE, name: 'This machine' }]}
      now={0}
      onNavigate={() => undefined}
      onSearch={() => undefined}
      phone={false}
      search={search}
      store={new DaemonBoardStore(fakePort(fakeDaemon(tasks).port), fakeEnvironment())}
    />
  );
  const base = `project=${PROJECT}&agents=0`;
  const pub = (lane: string, stage: string) =>
    boardTask('F1', { visibility: 'public', lane, laneId: lane, work: { kind: 'make', stage } });
  const cases = [
    { search: `${base}&view=dependencies`, task: pub('new', 'triage'), words: 'No task depends on another.' },
    { search: `${base}&view=archive`, task: pub('done', 'done'), words: 'No archived task matches.' },
  ];
  for (const { search, task, words } of cases) {
    view = await mount(page(search, [task]));
    const root = view.container;
    if (search.endsWith('archive')) {
      await settleUntil(() => root.querySelector('[data-task="F1"]') !== null, 'the archived task', interact);
      const box = must(root.querySelector<HTMLInputElement>('input[aria-label="Search the archive"]'), 'the search');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(box, 'zzz-no-such-task');
      await interact(() => box.dispatchEvent(new Event('input', { bubbles: true })));
    }
    await settleUntil(() => root.textContent?.includes(words) === true, words, interact);
    expect(root.querySelector('[data-private-empty]')).toBeNull();
    expect(root.textContent).not.toContain('No public tasks in this view');
    await view.unmount();
    view = null;
  }
});

it('makes no offer where it cannot know: one phone lane, or a machine that failed or has not answered', async () => {
  const mount1 = async (
    search: string,
    phone: boolean,
    tasks: ReturnType<typeof boardTask>[],
    second?: 'fail' | 'wait',
  ) => {
    const daemon = fakeDaemon(tasks);
    const port = { ...daemon.port };
    const away = async <T,>(id: string, read: () => Promise<T>): Promise<T> =>
      id !== workstation.daemonId || second === undefined
        ? read()
        : second === 'fail'
          ? Promise.reject(new Error('offline'))
          : new Promise<T>(() => undefined);
    const { find, changes, counts } = daemon.port;
    if (second !== undefined) {
      port.find = (d, q, u, c) => away(d.daemonId, () => find!(d, q, u, c));
      port.changes = (d, q, s) => away(d.daemonId, () => changes!(d, q, s));
      port.counts = (d, q) => away(d.daemonId, () => counts!(d, q));
    }
    view = await mount(
      <BoardPage
        viewMemory={kanbanMemory()}
        callsigns={new Map()}
        machines={
          second === undefined
            ? [{ connection: THIS_MACHINE, name: 'This machine' }]
            : [
                { connection: laptop, name: 'Laptop' },
                { connection: workstation, name: 'Workstation' },
              ]
        }
        now={0}
        onNavigate={() => undefined}
        onSearch={() => undefined}
        phone={phone}
        search={search}
        store={new DaemonBoardStore(fakePort(port), fakeEnvironment())}
      />,
    );
    return view.container;
  };
  const base = `project=${PROJECT}&agents=0`;

  // A phone narrowed to the empty Spec lane: the project holds a public task in Triage, so only the lane is said to be empty.
  let root = await mount1(`${base}&view=kanban&at=spec`, true, [boardTask('F1', { visibility: 'public' })]);
  await settleUntil(() => root.textContent?.includes('Nothing in Spec') === true, 'the lane’s own words', interact);
  expect(root.querySelector('[data-private-empty]')).toBeNull();
  await view?.unmount();

  for (const second of ['fail', 'wait'] as const) {
    root = await mount1(`${base}&view=kanban`, false, [], second);
    // The laptop answered with nothing: its eight open lanes are drawn, but the workstation is unknown, never "0 tasks".
    await settleUntil(
      () => root.querySelectorAll('.fy-board-lane').length === 8,
      'the laptop’s eight open lanes',
      interact,
    );
    await interact(async () => undefined);
    expect(root.querySelector('[data-private-empty]')).toBeNull();
    expect(root.querySelectorAll('.fy-board-lane')).toHaveLength(8);
    await view?.unmount();
  }
  view = null;
});

it('draws no Done column in an open view, even where the only public task is Done', async () => {
  const done = boardTask('F1', {
    visibility: 'public',
    lane: 'done',
    laneId: 'done',
    work: { kind: 'make', stage: 'done' },
  });
  view = await mount(
    <BoardPage
      viewMemory={kanbanMemory()}
      callsigns={new Map()}
      machines={[{ connection: THIS_MACHINE, name: 'This machine' }]}
      now={0}
      onNavigate={() => undefined}
      onSearch={() => undefined}
      phone={false}
      search={`project=${PROJECT}&view=kanban&agents=0`}
      store={new DaemonBoardStore(fakePort(fakeDaemon([done]).port), fakeEnvironment())}
    />,
  );
  const root = view.container;
  await settleUntil(() => root.querySelectorAll('.fy-board-lane').length === 8, 'the eight open lanes', interact);
  expect([...root.querySelectorAll('.fy-board-lane')].some(lane => lane.textContent?.startsWith('Done'))).toBe(false);
});
