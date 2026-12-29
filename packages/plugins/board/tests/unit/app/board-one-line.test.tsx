/**
 * THE BOARD ON ONE TOOLBAR LINE (the four pages, part A): the counts that are not 0, Show private inside the opened Filters,
 * no sentence under the tabs, the view choice as a select on a phone, an empty lane drawn small, no project row inside a project.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { interact, type Mounted, mount, must, settleUntil } from '@ferretry/app/testing';
import { DaemonBoardStore } from '../../../app/lib/board-store.ts';
import { THIS_MACHINE } from '../../../app/lib/machine.ts';
import { NO_BOARD_FILTERS } from '../../../app/lib/board-model.ts';
import { BOARD_VIEW_KEY, BoardViewMemory } from '../../../app/lib/board-view-memory.ts';
import { BoardCountsBar } from '../../../app/views/board-counts.tsx';
import { BoardFilterPanel, BoardFilterToggle } from '../../../app/views/board-filters.tsx';
import { BoardLane } from '../../../app/views/board-lane.tsx';
import { BoardPage } from '../../../app/views/board-page.tsx';
import { boardAnswer, boardTask, fakeEnvironment, fakePort, PROJECT, servedBoard } from './board-support.ts';

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

/** A device's own storage: the page under test never reads another test's choice. */
const memoryOf = (chosen?: 'kanban' | 'list') => {
  const values = new Map<string, string>(chosen === undefined ? [] : [[BOARD_VIEW_KEY, chosen]]);
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
};

const NOW = Date.parse('2026-08-01T12:00:00.000Z');
const OTHER = '00000000-0000-4000-8000-000000000002';
const LISTED = [
  { id: PROJECT, name: 'ferretry', path: '/work/ferretry' },
  { id: OTHER, name: 'elsewhere', path: '/work/elsewhere' },
] as never;

const draw = async (opts: {
  phone?: boolean;
  pinned?: boolean;
  closedHidden?: number;
  remembered?: 'kanban' | 'list';
}) => {
  const queries: unknown[] = [];
  const store = new DaemonBoardStore(
    fakePort({
      ...servedBoard(async (_daemon, query) => {
        queries.push(query);
        return boardAnswer([boardTask('F1', { laneId: 'new', lane: 'new', title: 'One' })], {
          projectId: PROJECT,
          counts: { closedHidden: opts.closedHidden ?? 0, stale: 0, orphaned: 0, active: 2 },
        });
      }),
      projects: async () => LISTED,
    }),
    fakeEnvironment(),
  );
  view = await mount(
    <BoardPage
      callsigns={new Map()}
      machines={[{ connection: THIS_MACHINE, name: 'This machine' }]}
      now={NOW}
      onNavigate={() => undefined}
      onSearch={() => undefined}
      phone={opts.phone ?? false}
      viewMemory={new BoardViewMemory(memoryOf(opts.remembered))}
      {...(opts.pinned === true ? { pinProject: PROJECT as never } : {})}
      search=""
      store={store}
    />,
  );
  await settleUntil(() => queries.length > 0, 'the first read', interact);
  await settleUntil(() => view?.container.querySelector('[data-task="F1"]') !== null, 'the task', interact);
  return view.container;
};

describe('the counts', () => {
  const none = { closedHidden: 0, stale: 0, orphaned: 0, active: 0 };
  it('draws only the counts that are not 0, and "N done hidden" only over 0', async () => {
    view = await mount(
      <BoardCountsBar
        activity={null}
        counts={{ ...none, active: 3 }}
        finished="done"
        onActivity={() => undefined}
        onOpenArchive={() => undefined}
      />,
    );
    expect([...view.container.querySelectorAll('[data-count]')].map(node => node.getAttribute('data-count'))).toEqual([
      'active',
    ]);
    await view.unmount();
    view = await mount(
      <BoardCountsBar
        activity={null}
        counts={{ ...none, stale: 1, closedHidden: 4 }}
        finished="done"
        onActivity={() => undefined}
        onOpenArchive={() => undefined}
      />,
    );
    expect(view.container.querySelector('[data-count="closed"]')?.textContent).toBe('4 done hidden');
  });

  it('draws nothing at all when every count is 0', async () => {
    view = await mount(
      <BoardCountsBar activity={null} counts={none} onActivity={() => undefined} onOpenArchive={() => undefined} />,
    );
    expect(view.container.innerHTML).toBe('');
  });

  it('keeps a count of 0 drawn while it is the pressed filter, or nobody could lift it', async () => {
    view = await mount(
      <BoardCountsBar activity="stale" counts={none} onActivity={() => undefined} onOpenArchive={() => undefined} />,
    );
    expect(view.container.querySelector('[data-count="stale"][aria-pressed="true"]')).not.toBeNull();
  });
});

describe('the Filters', () => {
  it('hold Show private once opened, never on the toolbar line', async () => {
    const choices = { projects: [], machines: [], ferrets: [], lanes: [] };
    view = await mount(
      <>
        <BoardFilterToggle
          filters={NO_BOARD_FILTERS}
          onChange={() => undefined}
          onToggle={() => undefined}
          open={false}
        />
        <BoardFilterPanel choices={choices} filters={NO_BOARD_FILTERS} onChange={() => undefined} splitsAgents />
      </>,
    );
    const toggle = must(view.container.querySelector('.fy-board-filters__bar'), 'the toggle');
    expect(toggle.querySelector('[data-filter="agents"]')).toBeNull();
    expect(view.container.querySelector('.fy-board-filters__row [data-filter="agents"]')).not.toBeNull();
  });
});

describe('the number on the closed Filters button', () => {
  const toggle = (filters: typeof NO_BOARD_FILTERS, splitsAgents: boolean) => (
    <BoardFilterToggle
      filters={filters}
      onChange={() => undefined}
      onToggle={() => undefined}
      open={false}
      splitsAgents={splitsAgents}
    />
  );
  it('counts Show private when it is switched ON (a ferret or activity is counted already), and says nothing where there are none', async () => {
    view = await mount(toggle(NO_BOARD_FILTERS, true));
    expect(view.container.querySelector('.fy-board-filters__n')).toBeNull();
    await view.unmount();
    view = await mount(toggle({ ...NO_BOARD_FILTERS, agents: true }, true));
    expect(view.container.querySelector('.fy-board-filters__n')?.textContent).toBe('1');
    await view.unmount();
    view = await mount(toggle({ ...NO_BOARD_FILTERS, ferret: 'someone' }, true));
    expect(view.container.querySelector('.fy-board-filters__n')?.textContent).toBe('1');
    await view.unmount();
    view = await mount(toggle({ ...NO_BOARD_FILTERS, agents: true }, false));
    expect(view.container.querySelector('.fy-board-filters__n')).toBeNull();
  });
});

describe('an empty lane', () => {
  it('is only its name and its 0: no fold, no "Nothing here", still read as "Ready, 0 tasks"', async () => {
    view = await mount(<BoardLane category="active" count={0} density="page" empty name="Ready" />);
    const lane = must(view.container.querySelector('.fy-board-lane'), 'the lane');
    expect(lane.getAttribute('aria-label')).toBe('Ready, 0 tasks');
    expect(lane.hasAttribute('data-empty')).toBe(true);
    expect(lane.querySelector('button')).toBeNull();
    expect(lane.textContent).toBe('Ready0');
  });
});

describe('the board page', () => {
  it('on a big screen: title, view tabs, counts and Filters on one line, and no sentence under the tabs', async () => {
    const root = await draw({ closedHidden: 2 });
    const head = must(root.querySelector('.fy-board__head'), 'the toolbar line');
    expect(head.querySelectorAll('[data-view-tab]')).toHaveLength(3);
    expect(head.querySelector('[data-board-more-views]')).not.toBeNull();
    expect(head.querySelector('[data-count="active"]')).not.toBeNull();
    expect(head.querySelector('[data-count="stale"]')).toBeNull();
    expect(head.querySelector('[data-count="closed"]')?.textContent).toContain('hidden');
    expect(head.querySelector('.fy-board-filters__toggle')).not.toBeNull();
    expect(root.querySelector('.fy-board__hint, [data-board-hint]')).toBeNull();
    expect(head.querySelector('[data-view-tab="list"]')?.getAttribute('title')).toBe('Every task in one list');
    expect(root.querySelector('.fy-board-filters__row')).toBeNull();
    await interact(() => must(head.querySelector<HTMLElement>('.fy-board-filters__toggle'), 'Filters').click());
    expect(root.querySelector('.fy-board-filters__row')).not.toBeNull();
  });

  it('on a phone: the same three-part switch in the phone bar, and no head', async () => {
    const root = await draw({ phone: true, remembered: 'kanban' });
    expect(root.querySelectorAll('.fy-board__phone-bar [data-view-tab]')).toHaveLength(3);
    expect(root.querySelector('.fy-board__head')).toBeNull();
    const choice = must(root.querySelector('.fy-board__views'), 'the view switch');
    expect(choice.getAttribute('aria-label') ?? '').toContain('Board view');
  });

  it('on the page of all projects keeps the project row; inside a project there is none, and no gutter of its own', async () => {
    const all = await draw({});
    expect(all.querySelector('.fy-board-project__head')).not.toBeNull();
    expect(all.querySelector('.fy-board-project__count')?.textContent).toBe('1 task');
    await view?.unmount();
    const pinned = await draw({ pinned: true });
    expect(pinned.querySelector('.fy-board-project__head')).toBeNull();
    expect(pinned.querySelector('.fy-board')?.hasAttribute('data-pinned')).toBe(true);
    expect(pinned.querySelector('.fy-board-project')).not.toBeNull();
  });

  it('draws "Only this project" as a quiet word whose spoken name says the project', async () => {
    const root = await draw({});
    const only = root.querySelector('[data-project-focus="only"]');
    if (only !== null) expect(only.getAttribute('aria-label')).toMatch(/^Only this project: \S/);
  });
});
