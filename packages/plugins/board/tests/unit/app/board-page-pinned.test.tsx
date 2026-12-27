/**
 * A project's own Board tab is the board PINNED to that project: its query names the project from the first render
 * whatever the address bar says, and nothing on the page can widen it. The REAL `BoardPage` over a scripted daemon port.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { interact, type Mounted, mount, must, settleUntil } from '@ferretry/app/testing';
import { useWayBack } from '../../../app/hooks/use-way-back.ts';
import { DaemonBoardStore } from '../../../app/lib/board-store.ts';
import { THIS_MACHINE } from '../../../app/lib/machine.ts';
import { BoardPage } from '../../../app/views/board-page.tsx';
import {
  boardAnswer,
  boardTask,
  fakeEnvironment,
  fakePort,
  kanbanMemory,
  PROJECT,
  servedBoard,
} from './board-support.ts';

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const NOW = Date.parse('2026-08-01T12:00:00.000Z');
const OTHER = '00000000-0000-4000-8000-000000000002';
const projects = [
  { id: PROJECT, name: 'ferretry', path: '/work/ferretry' },
  { id: OTHER, name: 'elsewhere', path: '/work/elsewhere' },
] as never;

const draw = async (search: string, searches: string[], phone = false, empty = false) => {
  const queries: unknown[] = [];
  const store = new DaemonBoardStore(
    fakePort({
      ...servedBoard(async (_daemon, query) => {
        queries.push(query);
        return boardAnswer(empty ? [] : [boardTask('F1', { laneId: 'new', lane: 'new', title: 'One' })], {
          projectId: PROJECT,
        });
      }),
      projects: async () => (empty ? [] : projects),
    }),
    fakeEnvironment(),
  );
  view = await mount(
    <BoardPage
      viewMemory={kanbanMemory()}
      callsigns={new Map()}
      machines={[{ connection: THIS_MACHINE, name: 'This machine' }]}
      now={NOW}
      onNavigate={() => undefined}
      onSearch={next => searches.push(next)}
      phone={phone}
      pinProject={empty ? undefined : (PROJECT as never)}
      search={search}
      store={store}
    />,
  );
  await settleUntil(() => queries.length > 0, 'the first read', interact);
  return { root: view.container, queries };
};

describe('the way out of a card', () => {
  it('is the Board where no router is mounted (a harness): a new address, never a step of a history it does not know', async () => {
    const WayOut = () => (
      <button onClick={useWayBack()} type="button">
        Out
      </button>
    );
    window.history.pushState(null, '', '/d/box/task/F1');
    const before = window.history.length;
    view = await mount(<WayOut />);
    await interact(() => must(view?.container.querySelector('button'), 'the button').click());
    expect(window.location.pathname).toBe('/d/box/board');
    expect(window.history.length).toBe(before + 1);
  });
});

describe('a board with nothing on it', () => {
  it('has a thinking ferret above its line', async () => {
    const { root } = await draw('', [], false, true);
    await settleUntil(() => root.querySelector('.fy-board__empty-state') !== null, 'the empty board', interact);
    expect(root.querySelector('.fy-board__empty-state [data-empty-ferret="think"]')).not.toBeNull();
  });
});

describe('a project’s board, pinned', () => {
  it('reads this project from the first render, even when the address names another or none', async () => {
    for (const search of ['', `project=${OTHER}`, 'project=']) {
      const { queries } = await draw(search, []);
      expect(JSON.stringify(queries[0])).toContain(PROJECT);
      expect(JSON.stringify(queries[0])).not.toContain(OTHER);
      await view?.unmount();
      view = null;
    }
  });

  it('draws no project picker and no control that would widen it, and Clear keeps the pin', async () => {
    const searches: string[] = [];
    const { root } = await draw(`ferret=someone&project=${PROJECT}`, searches);
    await settleUntil(
      () => root.querySelector('[data-project-focus], .fy-board-project') !== null,
      'the board',
      interact,
    );
    expect(root.querySelector('[data-project-focus]')).toBeNull();
    await interact(() =>
      must(root.querySelector<HTMLElement>('.fy-board-filters__toggle'), 'the filters button').click(),
    );
    expect(root.querySelector('[data-filter="project"]')).toBeNull();
    expect(root.querySelector('.fy-board-filters__n')?.textContent).toBe('1');
    await interact(() => must(root.querySelector<HTMLElement>('.fy-board-filters__clear'), 'Clear').click());
    expect(searches.at(-1)).toContain(`project=${PROJECT}`);
    expect(searches.at(-1)).not.toContain('ferret=');
  });

  it('on a phone draws the sheet without a project picker too', async () => {
    const { root } = await draw('', [], true);
    await interact(() =>
      must(root.querySelector<HTMLElement>('.fy-board-filters__toggle'), 'the filters button').click(),
    );
    expect(root.querySelector('[data-filter="project"]')).toBeNull();
    expect(root.querySelector('.fy-board-filters__n')).toBeNull();
  });
});
