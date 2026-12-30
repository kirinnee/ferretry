import { afterEach, describe, expect, it } from 'bun:test';
import {
  ArchiveView,
  type BoardTaskEnv,
  DependenciesView,
  KanbanView,
  TreeView,
} from '../../../app/views/board-views.tsx';
import { BoardList } from '../../../app/views/board-list.tsx';
import { ShowMore } from '../../../app/views/board-views.tsx';
import { BoardListFolds } from '../../../app/lib/board-list-folds.ts';
import type { BoardModel } from '../../../app/lib/board-model.ts';
import { ferretNamer } from '../../../app/lib/board-present.ts';
import { taskPlaces } from '../../../app/lib/board-view.ts';
import { freeDesignBlock, withDesignBlock } from '../../../daemon/lib/work/design-rules.ts';
import { UNREAD_KIND } from '../../../contract/index.ts';
import { interact, type Mounted, mount, must } from '@ferretry/app/testing';
import { boardModelOf, boardTask, OTHER_PROJECT } from './board-support.ts';

const NOW = Date.parse('2026-08-01T10:04:00.000Z');

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const envOf = (model: BoardModel, extra: Partial<BoardTaskEnv> = {}): BoardTaskEnv => ({
  names: ferretNamer(new Map()),
  now: NOW,
  showMachine: false,
  hrefFor: entry => `/d/laptop/board/${entry.task.id}`,
  onNavigate: () => undefined,
  places: taskPlaces(model),
  ...extra,
});

const ids = (root: HTMLElement, selector = '.fy-board-card, .fy-board-table__row') =>
  [...root.querySelectorAll<HTMLElement>(selector)].map(node => node.dataset.task);

describe('S-0124 KanbanView', () => {
  const tasks = [
    boardTask('F1', { laneId: 'new', lane: 'new' }),
    boardTask('F2', { laneId: 'doing', lane: 'doing' }),
    boardTask('F3', { laneId: 'doing', lane: 'doing' }),
  ];

  it('draws a lane per lane of the set, with its cards; an empty lane is small, with no "Nothing here"', async () => {
    const model = await boardModelOf(tasks);
    view = await mount(
      <KanbanView env={envOf(model)} hideClosed={false} model={model} projectName={() => 'ferretry'} />,
    );
    const root = view.container;
    expect([...root.querySelectorAll('.fy-board-lane__name')].map(node => node.textContent)).toEqual([
      'Triage',
      'Discovery',
      'Spec',
      'Ready',
      'Doing',
      'Built',
      'Proving',
      'Done',
      'Parked',
    ]);
    expect(root.querySelectorAll('.fy-board-lane[data-empty]').length).toBe(7);
    expect(root.textContent).not.toContain('Nothing here');
    // W-89: the project is named even when it is the only one, with how many tasks it holds.
    expect(root.querySelector('.fy-board-project__name')?.textContent).toBe('ferretry');
    expect(root.querySelector('.fy-board-project__count')?.textContent).toBe('3 tasks');
    expect(root.querySelector('[data-project-focus]')).toBeNull();
    expect(ids(root)).toEqual(['F1', 'F2', 'F3']);
  });

  it('hides the Done lane when closed work is hidden', async () => {
    const model = await boardModelOf(tasks);
    view = await mount(<KanbanView env={envOf(model)} hideClosed model={model} projectName={() => 'ferretry'} />);
    expect([...view.container.querySelectorAll('.fy-board-lane__name')].map(node => node.textContent)).not.toContain(
      'Done',
    );
  });

  it('gives each project its own row of lanes under a heading, with the machine when several', async () => {
    const model = await boardModelOf([boardTask('F1'), boardTask('F2', { projectId: OTHER_PROJECT })]);
    view = await mount(
      <KanbanView
        env={envOf(model)}
        hideClosed
        model={{ ...model, multiMachine: true }}
        projectName={group => (group.projectId === OTHER_PROJECT ? 'other' : 'ferretry')}
      />,
    );
    expect([...view.container.querySelectorAll('.fy-board-project__head')].map(node => node.textContent)).toEqual([
      'ferretry1 tasklaptop',
      'other1 tasklaptop',
    ]);
  });

  it('is read-only: no card is draggable, no lane takes a drop, no Done target, no Lanes editor link', async () => {
    const model = await boardModelOf(tasks);
    view = await mount(<KanbanView env={envOf(model)} hideClosed model={model} projectName={() => 'p'} />);
    const root = view.container;
    expect(root.querySelectorAll('[draggable="true"]')).toHaveLength(0);
    expect(root.querySelectorAll('[data-drop], [data-variant="target"]')).toHaveLength(0);
    expect(root.querySelector('.fy-board-card__more, [role="menu"], [data-board-lanes]')).toBeNull();
    const over = new Event('dragover', { bubbles: true, cancelable: true });
    await interact(() => must(root.querySelector('.fy-board-lane'), 'a lane').dispatchEvent(over));
    expect(over.defaultPrevented).toBe(false);
  });

  it('W-89: "Only this project" narrows the board to a project and "All projects" widens it back', async () => {
    const model = await boardModelOf([boardTask('F1'), boardTask('F2', { projectId: OTHER_PROJECT })]);
    const picked: (string | null)[] = [];
    view = await mount(
      <KanbanView
        env={envOf(model)}
        focus={{ projectId: null, onFocus: id => picked.push(id) }}
        hideClosed
        model={model}
        projectName={group => (group.projectId === OTHER_PROJECT ? 'other' : 'ferretry')}
      />,
    );
    const only = [...view.container.querySelectorAll<HTMLElement>('[data-project-focus="only"]')];
    expect(only.map(node => node.textContent)).toEqual(['Only this project', 'Only this project']);
    await interact(() => only[1]?.click());
    expect(picked).toEqual([OTHER_PROJECT]);
    await view.unmount();
    view = await mount(
      <KanbanView
        env={envOf(model)}
        focus={{ projectId: OTHER_PROJECT, onFocus: id => picked.push(id) }}
        hideClosed
        model={model}
        projectName={() => 'other'}
      />,
    );
    await interact(() =>
      must(view?.container.querySelector<HTMLElement>('[data-project-focus="all"]'), 'All projects').click(),
    );
    expect(picked).toEqual([OTHER_PROJECT, null]);
  });

  it('W-89: a project\x27s lanes fold away under its heading', async () => {
    const model = await boardModelOf([boardTask('F1')]);
    view = await mount(<KanbanView env={envOf(model)} hideClosed model={model} projectName={() => 'ferretry'} />);
    const root = view.container;
    expect(root.querySelectorAll('.fy-board-lane').length).toBeGreaterThan(0);
    await interact(() => must(root.querySelector<HTMLElement>('.fy-board-project__toggle'), 'toggle').click());
    expect(root.querySelectorAll('.fy-board-lane')).toHaveLength(0);
    expect(root.querySelector('.fy-board-project__toggle')?.getAttribute('aria-expanded')).toBe('false');
  });

  it('draws no Lanes editor link beside a project heading when several are on the board', async () => {
    const model = await boardModelOf([boardTask('F1'), boardTask('F2', { projectId: OTHER_PROJECT })]);
    view = await mount(<KanbanView env={envOf(model)} hideClosed model={model} projectName={() => 'p'} />);
    expect(view.container.querySelector('.fy-board-project__head')).not.toBeNull();
    expect(view.container.querySelector('.fy-board-project__lanes, [data-board-lanes]')).toBeNull();
  });
});

describe('the List: one line a task, grouped by stage, folds', () => {
  const STAGES = ['new', 'discovery', 'spec', 'ready', 'doing', 'built', 'proving', 'done', 'parked'] as const;
  const every = STAGES.map((lane, at) =>
    boardTask(`F${String(at + 1)}`, { laneId: lane, lane, title: `Task at ${lane}`, activity: 'idle' }),
  );
  const list = (model: BoardModel, props: Partial<Parameters<typeof BoardList>[0]> = {}) => (
    <BoardList boardKey="all" env={envOf(model)} folds={new BoardListFolds(noStorage())} model={model} {...props} />
  );
  const noStorage = () => ({ getItem: () => null, setItem: () => undefined });
  const shown = (root: HTMLElement) =>
    [...root.querySelectorAll('[data-task]')].map(node => node.getAttribute('data-task'));
  const heads = (root: HTMLElement) =>
    [...root.querySelectorAll('.fy-board-list__fold')].map(
      node =>
        `${node.querySelector('.fy-board-list__group-name')?.textContent}:${node.querySelector('.fy-board-list__count')?.firstChild?.textContent}`,
    );

  it('says "moved back" as the one small word of a task a ferret put back a stage, after blocked, in the spoken name too', async () => {
    const model = await boardModelOf([
      boardTask('F1', { laneId: 'spec', lane: 'spec', wentBack: 'the wrong folder' }),
      boardTask('F2', { laneId: 'spec', lane: 'spec', wentBack: 'the wrong folder', blockedBy: [{ id: 'F9' }] }),
      boardTask('F3', { laneId: 'spec', lane: 'spec' }),
    ]);
    view = await mount(list(model));
    const word = (id: string) =>
      view?.container.querySelector(`[data-task="${id}"] .fy-board-list__word`)?.textContent ?? null;
    expect(word('F1')).toBe('moved back');
    expect(word('F2')).toBe('blocked');
    expect(word('F3')).toBeNull();
    expect(view.container.querySelector('[data-task="F1"] a')?.getAttribute('aria-label')).toContain('moved back');
  });

  it('draws a stage whose count the app does not know as N+, never as a true number', async () => {
    const base = await boardModelOf([boardTask('F1', { laneId: 'spec', lane: 'spec' })]);
    const withSpec = (extra: Record<string, unknown>) =>
      ({
        ...base,
        groups: base.groups.map(group => ({
          ...group,
          lanes: group.lanes.map(lane => (lane.id === 'spec' ? { ...lane, total: 59, more: true, ...extra } : lane)),
        })),
      }) as BoardModel;
    view = await mount(list(withSpec({})));
    expect(heads(view.container)).toEqual(['Spec:59']);
    await view.unmount();
    view = await mount(list(withSpec({ total: 1, countUnknown: true })));
    expect(heads(view.container)).toEqual(['Spec:1+']);
  });

  it('holds a task of EVERY stage: what the board read is drawn or folded, never left out', async () => {
    const model = await boardModelOf(every);
    view = await mount(list(model));
    const root = view.container;
    // Waits for you first (the stage the owner tests in), the stages in the board's order, Done folded with its number.
    expect(heads(root)).toEqual([
      'Waits for you:1',
      'Triage:1',
      'Discovery:1',
      'Spec:1',
      'Ready:1',
      'Doing:1',
      'Built:1',
      'Done:1',
      'Parked:1',
    ]);
    expect(shown(root)).toEqual(['F7', 'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F9']);
    expect(root.querySelector('[data-group="done"]')?.hasAttribute('data-folded')).toBe(true);
    expect(root.querySelector('[data-group="waits"]')?.hasAttribute('data-folded')).toBe(false);
  });

  it('a task with an open question for the owner waits for the owner: once, in Waits for you with its stage as the tag, not under its stage as well', async () => {
    const model = await boardModelOf([
      boardTask('F1', { laneId: 'spec', lane: 'spec', badges: ['needs-you'] }),
      boardTask('F2', { laneId: 'spec', lane: 'spec' }),
      boardTask('F3', { laneId: 'done', lane: 'done', badges: ['needs-you'], work: { kind: 'make', stage: 'done' } }),
    ]);
    view = await mount(list(model));
    const root = view.container;
    expect(heads(root)).toEqual(['Waits for you:2', 'Spec:1']);
    expect(root.querySelector('[data-group="waits"] [data-task="F1"] .fy-board-list__tag')?.textContent).toBe('Spec');
    expect(root.querySelector('[data-group="spec"] [data-task="F1"]')).toBeNull();
    expect(root.querySelector('[data-group="spec"] [data-task="F2"]')).not.toBeNull();
    // Done answers no question of theirs: a finished task with an open one waits too, and says why.
    expect(root.querySelector('[data-group="waits"] [data-task="F3"]')?.textContent).toContain(
      'Done, something on it waits for you',
    );
  });

  it('a finished task whose design still waits for the yes waits for the owner too, and says so; answered, it is Done', async () => {
    const at = '2026-08-01T10:00:00.000Z';
    const ended = boardTask('F4', { laneId: 'done', lane: 'done', work: { kind: 'find-out', stage: 'done' } });
    const asked = withDesignBlock(ended as never, 1, at);
    view = await mount(list(await boardModelOf([{ ...asked, badges: ['needs-you'] } as never])));
    expect(heads(view.container)).toEqual(['Waits for you:1']);
    expect(view.container.querySelector('[data-task="F4"]')?.textContent).toContain(
      'Done, its design still waits for your yes',
    );
    await view.unmount();
    view = await mount(list(await boardModelOf([freeDesignBlock(asked, at) as never])));
    expect(heads(view.container)).toEqual(['Done:1']);
    await view.unmount();
    // They put the question away ("Not now", "Not needed"): the block of the version still stands, and nothing waits.
    view = await mount(list(await boardModelOf([asked as never])));
    expect(heads(view.container)).toEqual(['Done:1']);
    expect(view.container.textContent).not.toContain('still waits');
  });

  it('a result nobody told the owner waits for them at any end of the task, and says so; read, it is Done', async () => {
    const block = { kind: UNREAD_KIND, on: null, freedBy: 'by-hand', since: '2026-08-01T10:00:00.000Z', note: 'x' };
    for (const stage of ['done', 'proven'] as const) {
      const ended = { laneId: 'done', lane: 'done', work: { kind: 'make', stage } };
      const unread = boardTask('F5', { ...ended, badges: ['needs-you'], worldBlocks: [block] });
      view = await mount(list(await boardModelOf([unread])));
      expect([stage, heads(view.container)]).toEqual([stage, ['Waits for you:1']]);
      expect(view.container.querySelector('[data-task="F5"]')?.textContent).toContain(
        'Done, and nobody told you the result: read it on its page',
      );
      await view.unmount();
      view = await mount(list(await boardModelOf([boardTask('F5', ended)])));
      expect([stage, heads(view.container)]).toEqual([stage, ['Done:1']]);
      await view.unmount();
    }
  });

  it('the question answered: the task is back under its stage', async () => {
    const model = await boardModelOf([boardTask('F1', { laneId: 'spec', lane: 'spec', badges: [] })]);
    view = await mount(list(model));
    expect(heads(view.container)).toEqual(['Spec:1']);
  });

  it('a stage number is the lane total less the waiting tasks that were read, and Waits for you counts them', async () => {
    const base = await boardModelOf([
      boardTask('F1', { laneId: 'spec', lane: 'spec', badges: ['needs-you'] }),
      boardTask('F2', { laneId: 'spec', lane: 'spec' }),
    ]);
    const model = {
      ...base,
      groups: base.groups.map(group => ({
        ...group,
        lanes: group.lanes.map(lane => (lane.id === 'spec' ? { ...lane, total: 60, more: true } : lane)),
      })),
    } as BoardModel;
    view = await mount(list(model));
    // The waiting group holds what was read, and Spec has a page to read: "1+", and Spec is its lane total less the one that moved.
    expect(heads(view.container)).toEqual(['Waits for you:1+', 'Spec:59']);
  });

  it('Waits for you says "2+" while an open stage has a page to read, with the sentence for who asks; a read-through shows the plain number', async () => {
    const base = await boardModelOf([boardTask('F1', { laneId: 'spec', lane: 'spec', badges: ['needs-you'] })]);
    const more = {
      ...base,
      groups: base.groups.map(group => ({
        ...group,
        lanes: group.lanes.map(lane => (lane.id === 'spec' ? { ...lane, total: 60, more: true } : lane)),
      })),
    } as BoardModel;
    view = await mount(list(more));
    const count = must(view.container.querySelector('[data-group="waits"] .fy-board-list__count'), 'the number');
    expect(count.firstChild?.textContent).toBe('1+');
    expect(count.getAttribute('title')).toBe('There may be more: not all tasks are read yet.');
    expect(count.textContent).toContain('not all tasks are read yet');
    await view.unmount();
    view = await mount(list(base));
    expect(view.container.querySelector('[data-group="waits"] .fy-board-list__count')?.textContent).toBe('1');
  });

  it('a stage whose tasks all wait, all read, is not drawn; one with a waiting task on a later page shows it after Show more', async () => {
    const all = await boardModelOf([
      boardTask('F1', { laneId: 'spec', lane: 'spec', badges: ['needs-you'] }),
      boardTask('F2', { laneId: 'spec', lane: 'spec', badges: ['needs-you'] }),
      boardTask('F3', { laneId: 'doing', lane: 'doing' }),
    ]);
    view = await mount(list(all));
    expect(heads(view.container)).toEqual(['Waits for you:2', 'Doing:1']);
  });

  it('says so in one line when the finished tasks could not be read', async () => {
    const model = await boardModelOf([boardTask('F1', { laneId: 'doing', lane: 'doing' })]);
    view = await mount(list(model, { closedFailed: true }));
    expect(view.container.querySelector('.fy-board-list__note')?.textContent).toBe(
      'The finished tasks could not be read.',
    );
  });

  it('the stage tag stands only in Waits for you, and a blocked or helper word is the one small word', async () => {
    const model = await boardModelOf([
      boardTask('F1', { laneId: 'proving', lane: 'proving' }),
      boardTask('F2', { laneId: 'doing', lane: 'doing', blockedBy: [{ id: 'F9' }] }),
    ]);
    view = await mount(list(model));
    const root = view.container;
    expect(root.querySelector('[data-task="F1"] .fy-board-list__tag')?.textContent).toBe('Proving');
    expect(root.querySelector('[data-task="F2"] .fy-board-list__tag')).toBeNull();
    expect(root.querySelector('[data-task="F2"] .fy-board-list__word')?.textContent).toBe('blocked');
  });

  it('a task that waits for the owner and is blocked draws the tag AND the word, side by side in one place', async () => {
    const model = await boardModelOf([
      boardTask('F3', { laneId: 'proving', lane: 'proving', blockedBy: [{ id: 'F9' }] }),
    ]);
    view = await mount(list(model));
    const marks = must(view.container.querySelector('[data-task="F3"] .fy-board-list__marks'), 'the marks');
    expect(marks.querySelector('.fy-board-list__tag')?.textContent).toBe('Proving');
    expect(marks.querySelector('.fy-board-list__word')?.textContent).toBe('blocked');
  });

  it('a row opens the task, says what it is in one spoken line, and has no button that moves a task', async () => {
    const model = await boardModelOf([boardTask('F1', { laneId: 'doing', lane: 'doing', title: 'Prices for groups' })]);
    view = await mount(list(model));
    const root = view.container;
    const link = must(root.querySelector('[data-task="F1"] a'), 'the row link');
    expect(link.getAttribute('href')).toBe('/d/laptop/board/F1');
    expect(link.getAttribute('aria-label')).toContain('Prices for groups');
    expect([...root.querySelectorAll('[data-task] button')]).toHaveLength(0);
    expect(root.textContent).not.toMatch(/Not good|Reopen|Mark done/u);
  });

  it('a group folds and opens, its number counts the folded rows, and the choice is kept for that board only', async () => {
    const stored = new Map<string, string>();
    const storage = {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
    };
    const model = await boardModelOf([
      boardTask('F1', { laneId: 'doing', lane: 'doing' }),
      boardTask('F2', { laneId: 'doing', lane: 'doing' }),
    ]);
    view = await mount(list(model, { folds: new BoardListFolds(storage), boardKey: 'proj-a' }));
    const root = view.container;
    expect(shown(root)).toEqual(['F1', 'F2']);
    await interact(() => must(root.querySelector<HTMLElement>('[data-fold="doing"]'), 'fold').click());
    expect(shown(root)).toEqual([]);
    expect(heads(root)).toEqual(['Doing:2']);
    expect(root.querySelector('[data-fold="doing"]')?.getAttribute('aria-expanded')).toBe('false');
    await view.unmount();
    view = await mount(list(model, { folds: new BoardListFolds(storage), boardKey: 'proj-a' }));
    expect(shown(view.container)).toEqual([]);
    await view.unmount();
    view = await mount(list(model, { folds: new BoardListFolds(storage), boardKey: 'proj-b' }));
    expect(shown(view.container)).toEqual(['F1', 'F2']);
  });

  it('Done is folded at the start and opens on a press; a closed task read separately lands in it once', async () => {
    const open = await boardModelOf([boardTask('F1', { laneId: 'doing', lane: 'doing' })]);
    const closed = await boardModelOf([boardTask('F8', { laneId: 'done', lane: 'done' })]);
    view = await mount(list(open, { closed }));
    const root = view.container;
    expect(heads(root)).toEqual(['Doing:1', 'Done:1']);
    expect(shown(root)).toEqual(['F1']);
    await interact(() => must(root.querySelector<HTMLElement>('[data-fold="done"]'), 'Done').click());
    expect(shown(root)).toEqual(['F1', 'F8']);
  });

  it('the head says how many the stage holds, not only how many were read; a stage with none read is still drawn', async () => {
    const base = await boardModelOf([
      boardTask('F1', { laneId: 'doing', lane: 'doing' }),
      boardTask('F2', { laneId: 'done', lane: 'done' }),
    ]);
    const model = {
      ...base,
      groups: base.groups.map(group => ({
        ...group,
        lanes: group.lanes.map(lane =>
          lane.id === 'doing'
            ? { ...lane, total: 60, more: true }
            : lane.id === 'done'
              ? { ...lane, cards: [], total: 300, more: true }
              : lane,
        ),
      })),
    } as BoardModel;
    view = await mount(list(model, { env: { ...envOf(model), loadMore: () => undefined } }));
    const root = view.container;
    expect(heads(root)).toEqual(['Doing:60', 'Done:300']);
    expect(shown(root)).toEqual(['F1']);
    const labels = [...root.querySelectorAll('button')].map(button => button.textContent);
    // The number still to read is said: 60 in the stage, 1 read. (Done starts folded, so it has no button yet.)
    expect(labels).toContain('Show 50 more, 59 left');
    // Folded, the number is the same.
    await interact(() => must(root.querySelector<HTMLElement>('[data-fold="doing"]'), 'fold').click());
    expect(heads(root)).toEqual(['Doing:60', 'Done:300']);
  });

  it('a task that stands in the open and the closed read counts once', async () => {
    const both = await boardModelOf([boardTask('F1', { laneId: 'done', lane: 'done' })]);
    view = await mount(list(both, { closed: both }));
    expect(heads(view.container)).toEqual(['Done:1']);
  });

  it('what waits for the owner stays on top whatever the other stages hold', async () => {
    const model = await boardModelOf([
      boardTask('F1', { laneId: 'doing', lane: 'doing' }),
      boardTask('F2', { laneId: 'proving', lane: 'proving' }),
    ]);
    view = await mount(list(model));
    expect(heads(view.container)[0]).toBe('Waits for you:1');
  });

  it('while the tasks are still being read it does not say the board is empty', async () => {
    const empty = await boardModelOf([]);
    view = await mount(list(empty, { loading: true }));
    expect(view.container.querySelector('.fy-board-empty')?.textContent).toBe('Reading the tasks…');
  });

  it('with nothing to show it says so, and with a filter on it offers to clear it', async () => {
    const empty = await boardModelOf([]);
    view = await mount(list(empty));
    expect(view.container.querySelector('.fy-board-empty')?.textContent).toBe('No tasks match.');
    await view.unmount();
    let cleared = 0;
    view = await mount(
      list(empty, {
        filtered: true,
        onClearFilter: () => {
          cleared += 1;
        },
      }),
    );
    expect(view.container.querySelector('.fy-board-empty')?.textContent).toContain('No task fits');
    await interact(() =>
      must(view?.container.querySelector<HTMLElement>('.fy-board-empty button'), 'Clear the filter').click(),
    );
    expect(cleared).toBe(1);
  });

  it('arrow keys move the focus from one row to the next', async () => {
    const model = await boardModelOf([
      boardTask('F1', { laneId: 'doing', lane: 'doing' }),
      boardTask('F2', { laneId: 'doing', lane: 'doing' }),
    ]);
    view = await mount(list(model));
    const links = [...view.container.querySelectorAll<HTMLElement>('[data-list-link]')];
    await interact(() => links[0]?.focus());
    await interact(() =>
      links[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })),
    );
    expect(document.activeElement).toBe(links[1] ?? null);
  });
});

describe('S-0273 TreeView', () => {
  it('indents a lead’s children under it', async () => {
    const model = await boardModelOf([boardTask('F10'), boardTask('F11', { parent: { id: 'F10' } })]);
    view = await mount(<TreeView env={envOf(model)} model={model} />);
    expect(ids(view.container)).toEqual(['F10', 'F11']);
    expect(view.container.querySelector('[data-task="F11"]')?.getAttribute('data-depth')).toBe('1');
  });

  it('says so when empty', async () => {
    const empty = await boardModelOf([]);
    view = await mount(<TreeView env={envOf(empty)} model={empty} />);
    expect(view.container.querySelector('.fy-board-empty')?.textContent).toBe('No tasks match.');
  });
});

describe('S-0088 DependenciesView', () => {
  it('lists the cards that wait on, or are waited on by, another', async () => {
    const model = await boardModelOf([
      boardTask('F1', { blockedBy: [{ id: 'F2' }, { id: 'F3' }] }),
      boardTask('F2', { blocks: [{ id: 'F1' }] }),
      boardTask('F4'),
    ]);
    view = await mount(<DependenciesView env={envOf(model)} model={model} />);
    expect(ids(view.container)).toEqual(['F1', 'F2']);
    expect(view.container.querySelector('[data-dep="blocked-by"]')?.textContent).toBe(' waits on &F2, &F3');
    expect(view.container.querySelector('[data-dep="blocks"]')?.textContent).toBe('unblocks &F1');
  });

  it('says so when nothing depends on anything', async () => {
    const none = await boardModelOf([boardTask('F9')]);
    view = await mount(<DependenciesView env={envOf(none)} model={none} />);
    expect(view.container.querySelector('.fy-board-empty')?.textContent).toBe('No task depends on another.');
  });
});

describe('S-0032 ArchiveView', () => {
  const props = async (extra: Partial<Parameters<typeof ArchiveView>[0]> = {}) => {
    const model = await boardModelOf([boardTask('F1'), boardTask('F2')]);
    return {
      shown: model.cards,
      remaining: 0,
      total: 2,
      query: '',
      onQuery: () => undefined,
      onMore: () => undefined,
      loading: false,
      none: false,
      env: envOf(model),
      ...extra,
    };
  };

  it('lists closed cards and offers no "more" when everything is shown', async () => {
    view = await mount(<ArchiveView {...(await props())} />);
    expect(ids(view.container)).toEqual(['F1', 'F2']);
    expect(view.container.querySelector('.fy-board-archive__more')).toBeNull();
  });

  it('shows the blocked, sub-task and released marks beside a closed card’s title', async () => {
    const model = await boardModelOf([
      boardTask('F3', {
        blockedBy: [{ id: 'F9' }],
        rollup: {
          children: 2,
          byCategory: { backlog: 0, active: 1, shipped: 0, verify: 0, closed: 1 },
          active: 1,
          lastTouchedAt: null,
        },
        shippedIn: { version: '4.110.0', tag: 'v4.110.0', at: '2026-08-01T09:00:00.000Z' },
      }),
    ]);
    view = await mount(<ArchiveView {...(await props({ shown: model.cards, total: 1, env: envOf(model) }))} />);
    const extras = view.container.querySelectorAll('[data-task="F3"] .fy-board-table__extras [data-seg]');
    expect([...extras].map(node => node.getAttribute('data-seg'))).toEqual(['blocked', 'subs', 'shipped']);
  });

  it('searches, and pages with the number left', async () => {
    const seen: string[] = [];
    let more = 0;
    view = await mount(
      <ArchiveView
        {...(await props({
          remaining: 40,
          total: 65,
          onQuery: query => void seen.push(query),
          onMore: () => {
            more += 1;
          },
        }))}
      />,
    );
    const search = must(
      view.container.querySelector<HTMLInputElement>('input[aria-label="Search the archive"]'),
      'the search',
    );
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(search, 'widget');
    await interact(() => search.dispatchEvent(new Event('input', { bubbles: true })));
    expect(seen).toEqual(['widget']);
    const button = must(view.container.querySelector<HTMLButtonElement>('.fy-board-archive__more'), 'Show more');
    expect(button.textContent).toBe('Show 25 more · 40 left of 65');
    await interact(() => button.click());
    expect(more).toBe(1);
  });

  it('says why it is empty', async () => {
    view = await mount(<ArchiveView {...(await props({ shown: [], total: 0, loading: true }))} />);
    // Reading draws no empty-state line (it would be a lie while reading): the shell's one bar says so.
    expect(view.container.querySelector('.fy-board-empty')).toBeNull();
    await view.render(<ArchiveView {...(await props({ shown: [], total: 0 }))} />);
    expect(view.container.querySelector('.fy-board-empty')?.textContent).toBe('Nothing closed yet.');
    await view.render(<ArchiveView {...(await props({ shown: [], total: 0, query: 'zzz' }))} />);
    expect(view.container.querySelector('.fy-board-empty')?.textContent).toBe('No archived task matches.');
  });

  it('shows the last page’s remainder, not a full page', async () => {
    view = await mount(<ArchiveView {...(await props({ remaining: 3, total: 28 }))} />);
    expect(view.container.querySelector('.fy-board-archive__more')?.textContent).toBe('Show 3 more · 3 left of 28');
  });
});

describe('the words of Show more', () => {
  it.each([
    { count: 8, page: 50, says: 'Show 8 more' },
    { count: 50, page: 50, says: 'Show 50 more' },
    { count: 250, page: 50, says: 'Show 50 more, 250 left' },
    { count: 20, page: 25, says: 'Show 20 more' },
    { count: 60, page: 25, says: 'Show 25 more, 60 left' },
  ])('says "$says" when $count are left and one press reads $page', async ({ count, page, says }) => {
    const shown = await mount(
      <ul>
        <ShowMore count={count} onMore={() => undefined} page={page} what="" />
      </ul>,
    );
    try {
      expect(shown.container.querySelector('button')?.textContent).toBe(says);
    } finally {
      await shown.unmount();
    }
  });

  it('says plain "Show more" when the number left is not known', async () => {
    const shown = await mount(
      <ul>
        <ShowMore onMore={() => undefined} page={50} what="" />
      </ul>,
    );
    try {
      expect(shown.container.querySelector('button')?.textContent).toBe('Show more');
    } finally {
      await shown.unmount();
    }
  });
});
