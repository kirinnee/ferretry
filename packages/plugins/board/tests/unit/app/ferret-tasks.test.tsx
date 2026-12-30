/**
 * A TASK BESIDE THE CHAT IS A TAB: the real Tasks panel over a scripted daemon, in a workspace that hands it requests as the shell does.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, must, settleUntil } from '@ferretry/app/testing';
import { RouterProvider, WorkspaceInstances, WorkspaceInstancesProvider } from '@ferretry/app/testing';
import type { PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import type { FunctionComponent } from 'react';
import { inTableOrder } from '../../../app/lib/task-table.ts';
import { createSurfaces } from '../../../app/views/surfaces.tsx';
import { boardTask, COUNTS, PROJECT } from './board-support.ts';
import { specTask } from './work-detail-support.ts';

ensureDom();
const PANEL = 'board.cards-of-ferret';
const cards = [
  boardTask('F1', { title: 'Paint the garden door', owner: 'ferret-1' }),
  boardTask('F2', { title: 'Buy the paint', owner: 'ferret-1' }),
  specTask({ id: 'F3', title: 'Sand the door' }, { spec: { version: 1, bytes: 9, markdown: '# Sanding' } }),
];
const client = {
  call: async (route: string, asked: { params?: Record<string, string>; query?: Record<string, string> } = {}) => {
    switch (route) {
      case 'GET /v1/ferrets':
        return [{ id: 'ferret-1', name: 'work-talk' }];
      case 'GET /v1/board/projects':
        return { projects: [{ id: PROJECT, name: 'Garden shed', path: '/work/garden-shed' }], current: null };
      case 'GET /v1/board/ids':
        return { ids: cards.map(card => card.id) };
      case 'GET /v1/board/counts':
        return { counts: COUNTS, lanes: {}, version: 1, quarantined: [] };
      case 'GET /v1/board/find':
        return asked.query?.parent === undefined
          ? { v: 1, tasks: cards, next: null, version: 1, category: null }
          : { v: 1, tasks: [], next: null, version: 1, category: null };
      case 'GET /v1/board/tasks/:taskId':
        return { card: cards.find(card => card.id === asked.params?.taskId) };
      default:
        throw Object.assign(new Error(route), { status: 404 });
    }
  },
  subscribe: () => () => undefined,
} as unknown as PluginClient;

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const Tasks = createSurfaces(client).panels['cards-of-ferret'] as FunctionComponent<PanelProps>;
const draw = async (store: WorkspaceInstances, standing?: PanelProps['intent']) => {
  let asked = 0;
  const scene = (intent?: PanelProps['intent']) => (
    <WorkspaceInstancesProvider store={store}>
      <div data-column="" style={{ overflowY: 'auto' }}>
        <Tasks subject="ferret-1" {...(intent === undefined ? {} : { intent })} />
      </div>
    </WorkspaceInstancesProvider>
  );
  const mounted = await mount(scene(standing));
  view = mounted;
  return {
    root: mounted.container,
    /** What the shell does for a pressed task: its tab becomes the one on show, and the panel is asked for it. */
    show: async (target: string, action = 'show-task') => {
      asked += 1;
      const id = asked;
      if (action === 'show-task') await interact(() => store.select(`${PANEL}:${target.split('/')[0]}`));
      await mounted.render(scene({ id, action, target }));
    },
  };
};
const until = async (ready: () => boolean, what: string): Promise<void> => await settleUntil(ready, what, interact);
const shownTask = (root: ParentNode): string | null | undefined =>
  root.querySelector('.fy-board-detail__id')?.textContent;
const labels = (store: WorkspaceInstances): string[] => store.list().map(tab => tab.label);

describe('a task opened beside the chat', () => {
  it('is a tab named by its title, with no Back of its own and nothing laid over the page; another one stands beside it', async () => {
    const store = new WorkspaceInstances();
    const { root, show } = await draw(store);
    await show('F1');
    await until(() => labels(store).includes('Paint the garden door'), 'the title on the tab');
    expect(store.list().map(tab => tab.key)).toEqual([`${PANEL}:F1`]);
    expect(shownTask(root)).toBe('&F1');
    expect(root.querySelector('.fy-board-detail')?.getAttribute('data-mode')).toBe('tab');
    expect(root.querySelector('.fy-board-detail__close')).toBeNull();
    expect(document.querySelector('.fy-board-detail__scrim')).toBeNull();

    await show('F2');
    await until(() => shownTask(root) === '&F2', 'the second task');
    await until(() => labels(store).length === 2, 'two tabs');
    // The same task asked for again is the same tab.
    await show('F1');
    await until(() => shownTask(root) === '&F1', 'the first task again');
    expect(store.list().map(tab => tab.key)).toEqual([`${PANEL}:F1`, `${PANEL}:F2`]);
  });

  it('opens on the tab a press asks for, each time, and on its own choice for one it has not got', async () => {
    const store = new WorkspaceInstances();
    const { root, show } = await draw(store);
    const on = (): string | null | undefined => root.querySelector('[data-task-page]')?.getAttribute('data-task-page');
    await show('F3/history');
    await until(() => shownTask(root) === '&F3', 'the task');
    expect(on()).toBe('history');
    await show('F3/spec');
    await until(() => on() === 'spec', 'its spec');
    expect(store.list().map(tab => tab.key)).toEqual([`${PANEL}:F3`]);
    await interact(() => must(root.querySelector<HTMLElement>('[data-task-tab="history"]'), 'History').click());
    expect(on()).toBe('history');
    await show('F3/spec');
    await until(() => on() === 'spec', 'its spec again');
    await show('F3');
    expect(on()).toBe('spec');
    // Drawn anew (another tab and back) it opens on the task's own choice: the press was taken, and is not taken again.
    await show('F3/history');
    await until(() => on() === 'history', 'its history');
    await show('F1');
    await until(() => shownTask(root) === '&F1', 'another task');
    await show('F3');
    await until(() => shownTask(root) === '&F3', 'the task again');
    expect(on()).toBe('spec');
    await show('F1/nothing');
    await until(() => shownTask(root) === '&F1', 'the other task');
    expect(on()).not.toBe('nothing');
    expect(on()).toBeTruthy();
  });

  it('closes by its tab, and the list is there on the panel’s own tab', async () => {
    const store = new WorkspaceInstances();
    const { root, show } = await draw(store);
    await show('F1');
    await until(() => shownTask(root) === '&F1', 'the task');
    await interact(() => void store.close(`${PANEL}:F1`));
    await until(() => store.list().length === 0, 'no tab');
    expect(shownTask(root)).toBeUndefined();
    await interact(() => store.select(PANEL));
    expect(must(root.querySelector<HTMLElement>('[data-board-side]')?.parentElement, 'the list').style.display).toBe(
      '',
    );
  });

  it('draws the same tasks as Board, List and Table; the Table has the Board page’s lines, and is remembered for this tab alone', async () => {
    const { root } = await draw(new WorkspaceInstances());
    await until(() => root.querySelector('[data-board-side] [data-task]') !== null, 'the list');
    const options = [...root.querySelectorAll<HTMLButtonElement>('[data-board-side-views] button')];
    expect(options.map(option => option.textContent)).toEqual(['Board', 'List', 'Table']);
    const drawn = (): string[] =>
      [...root.querySelectorAll('[data-board-side] [data-task]')].map(each => each.getAttribute('data-task') ?? '');
    const listed = new Set(drawn());
    try {
      await interact(() => must(options[2], 'Table').click());
      expect(options.map(option => option.getAttribute('aria-pressed'))).toEqual(['false', 'false', 'true']);
      expect(new Set(drawn())).toEqual(listed);
      const inOrder = cards.filter(card => listed.has(card.id)).sort(inTableOrder);
      expect(drawn()).toEqual(inOrder.map(card => card.id));
      const line = must(root.querySelector('[data-board-side-table] [data-task="F1"] a'), 'its line');
      expect(line.querySelector('.fy-table__name')?.textContent).toBe('Paint the garden door');
      expect(line.querySelector('.fy-table__facts')?.textContent).not.toBe('');
      expect(line.getAttribute('href')).toContain('/task/F1');
      expect(root.querySelector('.fy-table__choices')).toBeNull();
      // Drawn anew it is the Table still; the key it is kept under, apart from the Board page's, is `board-side-view.test.ts`'s. Read there and
      // not here: the page's own store finds the browser's storage when its module loads, which is before this file has made a window.
      await view?.unmount();
      const { root: again } = await draw(new WorkspaceInstances());
      await until(() => again.querySelector('[data-board-side-table]') !== null, 'the Table again');
      options.splice(0, 3, ...again.querySelectorAll<HTMLButtonElement>('[data-board-side-views] button'));
    } finally {
      await interact(() => must(options[1], 'List').click());
    }
  });

  it('leaves the list at its place: the column a short task shared with it scrolls back when the list is on show again', async () => {
    const store = new WorkspaceInstances();
    const { root, show } = await draw(store);
    await interact(() => store.open({ key: PANEL, panel: PANEL, label: 'Tasks' }));
    await interact(() => store.select(PANEL));
    const column = must(root.querySelector<HTMLElement>('[data-column]'), 'the column');
    const scroll = (top: number): void => {
      column.scrollTop = top;
      column.dispatchEvent(new Event('scroll'));
    };
    scroll(300);
    await show('F1');
    await until(() => shownTask(root) === '&F1', 'the task');
    scroll(0);
    await interact(() => store.select(PANEL));
    expect(column.scrollTop).toBe(300);
  });

  it('keeps "Show private" for Back from a task’s own page, and starts without it on a new visit', async () => {
    const tick = (): HTMLInputElement =>
      must(document.querySelector<HTMLInputElement>('[data-board-side-bar] input[type="checkbox"]'), 'Show private');
    const visit = async (): Promise<void> => {
      await view?.unmount();
      view = await mount(
        <RouterProvider>
          <Tasks subject="ferret-1" />
        </RouterProvider>,
      );
      await until(() => document.querySelector('[data-board-side-bar] input[type="checkbox"]') !== null, 'the bar');
    };
    await visit();
    expect(tick().checked).toBe(false);
    await interact(() => tick().click());
    await visit();
    expect(tick().checked).toBe(true);
    window.history.pushState(null, '', window.location.href);
    await visit();
    expect(tick().checked).toBe(false);
  });

  it('stays closed when the panel is drawn anew while the last request still stands', async () => {
    const store = new WorkspaceInstances();
    const { root, show } = await draw(store);
    await show('F1');
    await until(() => shownTask(root) === '&F1', 'the task');
    await interact(() => void store.close(`${PANEL}:F1`));
    await view?.unmount();
    await draw(store, { id: 1, action: 'show-task', target: 'F1' });
    await until(() => document.querySelector('[data-board-side]') !== null, 'the list');
    expect(store.list()).toEqual([]);
  });

  it('is kept with the ferret’s workspace when the panel is drawn again, and another panel’s request opens nothing', async () => {
    const store = new WorkspaceInstances();
    const first = await draw(store);
    await first.show('F1');
    await until(() => shownTask(first.root) === '&F1', 'the task');
    await view?.unmount();
    const again = await draw(store);
    await until(() => shownTask(again.root) === '&F1', 'the task after the panel is drawn again');
    await again.show('A12', 'show-topic');
    expect(store.list().map(tab => tab.key)).toEqual([`${PANEL}:F1`]);
  });
});
