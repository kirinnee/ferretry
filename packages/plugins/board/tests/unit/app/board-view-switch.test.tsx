/**
 * THE BOARD | LIST SWITCH on the board page: remembered per device, an address wins and writes nothing, the phone starts on
 * the List, Tree / Dependencies / Archive are visits under "More views" with a way back.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { interact, type Mounted, mount, must, settleUntil } from '@ferretry/app/testing';
import { BOARD_VIEW_KEY, BoardViewMemory } from '../../../app/lib/board-view-memory.ts';
import { DaemonBoardStore } from '../../../app/lib/board-store.ts';
import { THIS_MACHINE } from '../../../app/lib/machine.ts';
import { BoardPage } from '../../../app/views/board-page.tsx';
import { boardAnswer, boardTask, fakeEnvironment, fakePort, PROJECT, servedBoard } from './board-support.ts';

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const NOW = Date.parse('2026-08-01T12:00:00.000Z');

const storageOf = (chosen?: string) => {
  const values = new Map<string, string>(chosen === undefined ? [] : [[BOARD_VIEW_KEY, chosen]]);
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
};

const draw = async (opts: { phone?: boolean; search?: string; chosen?: string }) => {
  const storage = storageOf(opts.chosen);
  const writes: string[] = [];
  const queries: unknown[] = [];
  const store = new DaemonBoardStore(
    fakePort(
      servedBoard(async (_daemon, query) => {
        queries.push(query);
        return boardAnswer([boardTask('F1', { laneId: 'new', lane: 'new', title: 'One' })], { projectId: PROJECT });
      }),
    ),
    fakeEnvironment(),
  );
  view = await mount(
    <BoardPage
      callsigns={new Map()}
      machines={[{ connection: THIS_MACHINE, name: 'This machine' }]}
      now={NOW}
      onNavigate={() => undefined}
      onSearch={next => void writes.push(next)}
      phone={opts.phone ?? false}
      search={opts.search ?? ''}
      store={store}
      viewMemory={new BoardViewMemory(storage)}
    />,
  );
  await settleUntil(() => queries.length > 0, 'the first read', interact);
  return { root: view.container, storage, writes };
};

const page = (root: HTMLElement) => must(root.querySelector('.fy-board'), 'the board page');
const pressed = (root: HTMLElement) =>
  [...root.querySelectorAll('[data-view-tab]')]
    .filter(button => button.getAttribute('aria-pressed') === 'true')
    .map(button => button.getAttribute('data-view-tab'));
const press = async (root: HTMLElement, selector: string) =>
  await interact(() => must(root.querySelector<HTMLElement>(selector), selector).click());

describe('Board | List', () => {
  it('a wide screen that never chose starts on the Board, with the two halves named Board and List', async () => {
    const { root } = await draw({});
    expect(page(root).getAttribute('data-view')).toBe('kanban');
    expect(pressed(root)).toEqual(['kanban']);
    expect(must(root.querySelector('[data-view-tab="kanban"]'), 'Board').textContent).toBe('Board');
    expect(must(root.querySelector('[data-view-tab="list"]'), 'List').textContent).toBe('List');
    expect(root.querySelector('[data-view-tab="tree"]')).toBeNull();
  });

  it('a phone that never chose starts on the List', async () => {
    const { root } = await draw({ phone: true });
    expect(page(root).getAttribute('data-view')).toBe('list');
    expect(pressed(root)).toEqual(['list']);
  });

  it('what a device chose is kept and wins on either screen size', async () => {
    const phone = await draw({ phone: true, chosen: 'kanban' });
    expect(page(phone.root).getAttribute('data-view')).toBe('kanban');
    await view?.unmount();
    const wide = await draw({ chosen: 'list' });
    expect(page(wide.root).getAttribute('data-view')).toBe('list');
  });

  it('choosing a half remembers it on the device and drops the address’s own view', async () => {
    const { root, storage, writes } = await draw({ search: 'view=tree' });
    await press(root, '[data-view-tab="list"]');
    expect(storage.values.get(BOARD_VIEW_KEY)).toBe('list');
    expect(writes.at(-1)).toBe('');
  });

  it('an address names the view and changes nothing that is remembered', async () => {
    const { root, storage } = await draw({ search: 'view=list', chosen: 'kanban' });
    expect(page(root).getAttribute('data-view')).toBe('list');
    expect(storage.values.get(BOARD_VIEW_KEY)).toBe('kanban');
    const tree = await draw({ search: 'view=tree' });
    expect(tree.storage.values.has(BOARD_VIEW_KEY)).toBe(false);
  });

  it('Tree, Dependencies and Archive are visits: opened from More views, written to the address only', async () => {
    const { root, storage, writes } = await draw({ chosen: 'list' });
    await press(root, '[data-board-more-views]');
    const names = [...document.querySelectorAll('[role="menuitem"], [role="menuitemcheckbox"]')].map(
      item => item.textContent ?? '',
    );
    expect(names.join(' ')).toContain('Tree');
    expect(names.join(' ')).toContain('Dependencies');
    expect(names.join(' ')).toContain('Archive');
    await interact(() =>
      must(
        [...document.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemcheckbox"]')].find(item =>
          (item.textContent ?? '').includes('Tree'),
        ),
        'the Tree item',
      ).click(),
    );
    expect(writes.at(-1)).toBe('view=tree');
    expect(storage.values.get(BOARD_VIEW_KEY)).toBe('list');
  });

  it('while another view is open neither half is chosen, its name stands beside the switch, and a cross goes back', async () => {
    const { root, storage, writes } = await draw({ search: 'view=archive', chosen: 'list' });
    expect(pressed(root)).toEqual([]);
    expect(must(root.querySelector('[data-board-other-view]'), 'the open view').textContent).toContain('Archive');
    const back = must(root.querySelector('[data-board-view-back]'), 'the way back');
    expect(back.getAttribute('aria-label')).toBe('Back to List');
    await interact(() => (back as HTMLElement).click());
    expect(writes.at(-1)).toBe('');
    expect(storage.values.get(BOARD_VIEW_KEY)).toBe('list');
  });

  it('is reachable by name: a labelled group, buttons that say whether they are pressed, a labelled menu button', async () => {
    const { root } = await draw({});
    expect(must(root.querySelector('.fy-board__views'), 'the switch').getAttribute('aria-label')).toBe('Board view');
    expect(root.querySelector('[data-view-tab="kanban"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(root.querySelector('[data-view-tab="list"]')?.getAttribute('aria-pressed')).toBe('false');
    const more = must(root.querySelector('[data-board-more-views]'), 'More views');
    expect(more.getAttribute('aria-label')).toBe('More views');
    expect(more.getAttribute('aria-haspopup')).toBe('menu');
  });

  it('the same two-part switch in the phone bar', async () => {
    const { root } = await draw({ phone: true });
    expect(root.querySelectorAll('.fy-board__phone-bar [data-view-tab]')).toHaveLength(2);
  });
});
